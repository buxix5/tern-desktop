/**
 * 智能体循环（移植自安卓版 `agent/core/AgentLoop.kt` 的核心）：
 *   模型 → 解析工具调用 → 执行 → 回填 <tool_response> → 继续，直到给出最终答案
 *   或达到最大步数（默认 8）。
 *
 * 与安卓版的差异：桌面版不需要 SAF/SAF 权限询问，写/删文件默认直接执行
 * （可撤销），联网工具带 SSRF 防护。
 */
import type { AgentStep, ChatEvent } from '../../../shared/types'
import { newId } from '../conversationStore'
import { readMemory } from './tools'
import { parseReply } from './parser'
import { TOOLS, TOOL_MAP, type ToolResult } from './tools'
import { estimateWireMessagesTokens, truncateToTokens } from '../context/tokens'

/** 外部注入的工具（MCP 等），接口与内置工具一致的最小子集 */
export interface ExtraTool {
  name: string
  promptLine: string
  run: (args: Record<string, unknown>) => Promise<ToolResult>
}

/** 发给 llama-server 的消息内容：纯文本或多模态数组 */
export type WireContent =
  | string
  | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[]

export interface WireMessage {
  role: string
  content: WireContent
}

export interface AgentOptions {
  port: number
  messages: WireMessage[]
  maxSteps?: number
  maxTokens?: number
  temperature?: number
  /** 允许的工具名（缺省=默认启用；空数组=全部关闭） */
  enabled?: string[]
  /** 工具说明覆盖（键=工具名） */
  toolPrompts?: Record<string, string>
  /** 额外工具（MCP 服务） */
  extraTools?: ExtraTool[]
  signal: AbortSignal
  emit: (e: ChatEvent) => void
  /** 每步结束回调（用于累计 assistant 文本） */
  onText?: (delta: string) => void
  /** 已经算好的智能体系统提示（避免与上下文预算重复计算） */
  systemPrompt?: string
  /** 当前会话 id（plan/recall 按会话隔离） */
  conversationId?: string
  /** 输入 token 上限：工具循环每步都检查，超限先裁剪旧步骤 */
  contextLimit?: number
}

interface GenResult {
  text: string
  /** 是否因检测到工具调用而提前截断 */
  cut: boolean
}

/** 系统提示（≤ ~700 token；英文省 token，模型用中文回答） */
export function buildAgentSystemPrompt(
  enabledNames: Set<string>,
  extra: ExtraTool[] = [],
  toolPrompts: Record<string, string> = {},
  planBlock = ''
): string {
  const tools = TOOLS.filter((t) => enabledNames.has(t.name))
  const toolLines = [
    ...tools.map((t) => `- ${(toolPrompts[t.name] ?? '').trim() || t.promptLine}`),
    ...extra.map((t) => `- ${t.promptLine}`)
  ].join('\n')
  const toolsBlock = toolLines
    ? `Tools:\n${toolLines}`
    : 'No tools are enabled. Answer directly without attempting tool calls.'
  const mem = [readMemory('user'), readMemory('memory')]
    .map((m) => m.trim())
    .filter(Boolean)
    .join('\n')
  const memBlock = mem
    ? `\nLong-term memory (facts you already know):\n${mem.slice(0, 2000)}\n`
    : ''
  const plan = planBlock.trim() ? `\n${planBlock.trim()}\n` : ''
  return `You are TERN, a local AI assistant running on the user's Windows PC. You can use tools.

Rules:
- Use a tool only when it helps. If you already know the answer, answer directly.
- Call exactly one tool per turn. After the tool result arrives, continue.
- For multi-step tasks, call plan first and update it as you go.
- To change a file, prefer edit_file (exact replacement) over rewriting it with write_file.
- Never invent tool results. Never write fake <tool_response> blocks.
- Files live in a sandboxed workspace. Paths are relative to it.
- Answer in the user's language.

How to call a tool — output ONLY this block, nothing else in that turn:
<tool_call>
{"name": "TOOL_NAME", "arguments": {"key": "value"}}
</tool_call>

${toolsBlock}
${plan}
${memBlock}`
}

/** 流式请求，检测到完整工具调用即中断（避免模型自己编造结果） */
async function streamOnce(opts: AgentOptions, messages: WireMessage[]): Promise<GenResult> {
  // 每步按真实 prompt 估算剩余空间，避免长上下文时请求超过物理窗口。
  const promptTokens = estimateWireMessagesTokens(messages)
  const room = opts.contextLimit
    ? Math.max(64, opts.contextLimit - promptTokens - 64)
    : (opts.maxTokens ?? 2048)
  const genTokens = Math.max(64, Math.min(opts.maxTokens ?? 2048, room))
  const res = await fetch(`http://127.0.0.1:${opts.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: opts.signal,
    body: JSON.stringify({
      model: 'default',
      messages,
      stream: true,
      temperature: opts.temperature ?? 0.7,
      max_tokens: genTokens,
      chat_template_kwargs: { enable_thinking: false },
      stop: ['<tool_response>']
    })
  })
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let acc = ''
  let cut = false
  let emitted = 0

  const flush = (force = false): void => {
    // 把新增文本推给界面（工具调用之前的说明文字）
    const visible = parseReply(acc).kind === 'final' ? acc : stripForDisplay(acc)
    if (visible.length > emitted) {
      opts.onText?.(visible.slice(emitted))
      emitted = visible.length
    }
    void force
  }

  for (;;) {
    const r = await reader.read()
    if (r.done) break
    buf += dec.decode(r.value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      const t = line.trim()
      if (!t.startsWith('data:')) continue
      const p = t.slice(5).trim()
      if (p === '[DONE]') continue
      let j: { choices?: { delta?: { content?: string } }[] }
      try {
        j = JSON.parse(p)
      } catch {
        continue
      }
      const c = j.choices?.[0]?.delta?.content
      if (!c) continue
      acc += c
      flush()
      // 检测到完整调用就截断本轮
      const parsed = parseReply(acc)
      if (parsed.kind === 'call') {
        cut = true
        try {
          await reader.cancel()
        } catch {
          /* 已关闭 */
        }
        return { text: acc, cut }
      }
    }
  }
  flush(true)
  return { text: acc, cut }
}

/** 显示用：去掉工具调用片段（流式过程中可能只有半截） */
function stripForDisplay(text: string): string {
  const i = text.search(/<tool_call>|```(?:tool|tool_call)/i)
  if (i < 0) return text
  return text.slice(0, i)
}

/** 执行一个工具调用 */
async function execTool(
  name: string,
  args: Record<string, unknown>,
  extra: ExtraTool[] = [],
  enabledNames?: Set<string>,
  conversationId?: string
): Promise<{ result: ToolResult; step: AgentStep }> {
  const extraTool = extra.find((t) => t.name === name)
  if (extraTool) {
    try {
      const result = await extraTool.run(args)
      return {
        result,
        step: {
          id: newId(),
          tool: name,
          args: JSON.stringify(args),
          title: result.title ?? name,
          result: result.output.slice(0, 600),
          status: result.ok ? 'ok' : 'error'
        }
      }
    } catch (e) {
      return {
        result: { ok: false, output: (e as Error).message },
        step: { id: newId(), tool: name, args: JSON.stringify(args), title: name, status: 'error', result: (e as Error).message }
      }
    }
  }
  const tool = TOOL_MAP.get(name)
  if (!tool || (enabledNames && !enabledNames.has(name))) {
    return {
      result: { ok: false, output: `工具「${name}」不可用（未启用或不存在）。` },
      step: { id: newId(), tool: name, args: JSON.stringify(args), title: `不可用工具 ${name}`, status: 'error' }
    }
  }
  try {
    const result = await tool.run(args, { conversationId })
    return {
      result,
      step: {
        id: newId(),
        tool: name,
        args: JSON.stringify(args),
        title: result.title ?? tool.label,
        result: result.output.slice(0, 600),
        status: result.ok ? 'ok' : 'error'
      }
    }
  } catch (e) {
    return {
      result: { ok: false, output: (e as Error).message },
      step: { id: newId(), tool: name, args: JSON.stringify(args), title: tool.label, status: 'error', result: (e as Error).message }
    }
  }
}

export interface AgentRunResult {
  /** 最终回答文本 */
  text: string
  steps: AgentStep[]
}

/**
 * 工具循环的硬预算：超限时从最旧的步骤开始丢弃（保留 system、当前问题和最近步骤），
 * 绝不把超长 prompt 发给引擎。工具结果在写入时已经按比例截断，这里只做兜底。
 */
function trimToLimit(messages: WireMessage[], limit?: number): boolean {
  if (!limit || limit <= 512) return false
  let clamped = false
  const estimate = (): number => estimateWireMessagesTokens(messages)
  while (estimate() > limit && messages.length > 7) {
    // 保留所有 system（智能体提示 + 角色静态人设），从第一条非 system 开始丢。
    const start = messages.findIndex((m) => m.role !== 'system')
    if (start < 0) break
    // 当前问题永不被裁掉：最后一条非 tool_response 的 user 消息。
    let questionIndex = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('<tool_response>')) {
        questionIndex = i
        break
      }
    }
    if (questionIndex <= start) break
    const pair =
      (messages[start].role === 'user' && messages[start + 1]?.role === 'assistant') ||
      (messages[start].role === 'assistant' && messages[start + 1]?.role === 'user')
    const drop = pair ? 2 : 1
    if (start + drop > questionIndex) break
    messages.splice(start, drop)
    clamped = true
  }
  if (estimate() > limit) {
    // 仍超限时只截断工具结果/尾部消息，不碰 system 与当前问题。
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role !== 'user' || typeof m.content !== 'string') continue
      const others = estimateWireMessagesTokens(messages.filter((_, index) => index !== i))
      const room = Math.max(64, limit - others - 64)
      m.content = truncateToTokens(m.content, room)
      clamped = true
      if (estimate() <= limit) break
    }
  }
  return clamped
}

/**
 * 跑完整循环。返回最终文本与步骤列表（由调用方落盘）。
 */
export async function runAgent(opts: AgentOptions): Promise<AgentRunResult> {
  const enabledNames = new Set(
    opts.enabled !== undefined
      ? opts.enabled
      : TOOLS.filter((t) => t.defaultEnabled).map((t) => t.name)
  )
  const extra = opts.extraTools ?? []
  const messages: WireMessage[] = [
    {
      role: 'system',
      content: opts.systemPrompt ?? buildAgentSystemPrompt(enabledNames, extra, opts.toolPrompts)
    },
    ...opts.messages
  ]
  const steps: AgentStep[] = []
  const maxSteps = opts.maxSteps ?? 8
  const maxToolTokens = Math.max(256, Math.floor((opts.contextLimit ?? 8192) * 0.12))
  let lastText = ''
  let stepsWithoutAnswer = 0

  for (let step = 0; step < maxSteps; step++) {
    if (trimToLimit(messages, opts.contextLimit)) console.warn('[agent] context trimmed')
    const gen = await streamOnce(opts, messages)
    lastText = gen.text
    const parsed = parseReply(gen.text)

    if (parsed.kind === 'final') {
      return { text: parsed.text, steps }
    }

    if (parsed.kind === 'malformed') {
      stepsWithoutAnswer++
      const stepCard: AgentStep = {
        id: newId(),
        tool: '格式错误',
        args: '',
        title: '工具调用格式无法解析',
        result: parsed.error,
        status: 'error'
      }
      steps.push(stepCard)
      opts.emit({ type: 'step', step: stepCard })
      messages.push({ role: 'assistant', content: gen.text })
      messages.push({
        role: 'user',
        content: `<tool_response>\n{"ok": false, "error": "format error"}\n</tool_response>\nFix the format: output exactly one <tool_call>{"name": "...", "arguments": {...}}</tool_call> block.`
      })
      if (stepsWithoutAnswer >= 2) break
      continue
    }

    // 正常调用
    stepsWithoutAnswer = 0
    const { result, step: stepCard } = await execTool(
      parsed.call.name,
      parsed.call.args,
      extra,
      enabledNames,
      opts.conversationId
    )
    steps.push(stepCard)
    opts.emit({ type: 'step', step: stepCard })
    messages.push({ role: 'assistant', content: gen.text })
    messages.push({
      role: 'user',
      content: `<tool_response>\n{"tool": ${JSON.stringify(parsed.call.name)}, "ok": ${result.ok}}\n${truncateToTokens(result.output, maxToolTokens)}\n</tool_response>`
    })
  }

  // 步数用尽：要模型给最终答复（不带工具）
  messages.push({
    role: 'user',
    content: 'Step limit reached. Answer the user now using everything you have. Do not call more tools.'
  })
  if (trimToLimit(messages, opts.contextLimit)) console.warn('[agent] context trimmed at final step')
  const finalGen = await streamOnce(opts, messages)
  const fin = parseReply(finalGen.text)
  return { text: fin.kind === 'final' ? fin.text : lastText, steps }
}
