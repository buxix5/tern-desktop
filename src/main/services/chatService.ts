/**
 * 对话服务：把「历史拼装 → llama-server 流式 → 落盘」放在主进程。
 * 渲染端只发 chat:send / chat:stop，收 chat:event。
 *
 * 设计对齐安卓版：
 *  - 服务端保持单一模型持有者（llama-server 内 KV 前缀复用）
 *  - 思考内容与正文分离（reasoning_content / <think>），思考不回传历史
 *  - 助手消息允许多版本（重新生成保留旧版本）
 */
import type { AgentStep, ChatEvent, ChatMessage, Conversation, MessageStats } from '../../shared/types'
import { conversations, newId } from './conversationStore'
import { beginInference, getEngineState, touch } from './engineManager'
import { buildAgentSystemPrompt, runAgent, type ExtraTool } from './agent/agentLoop'
import { TOOLS, planPromptBlock } from './agent/tools'
import { buildCharacterLore, buildCharacterPostHistory, buildCharacterStable, getCard } from './character'
import { buildKbContext } from './knowledge'
import { agentTools as mcpAgentTools, callTool as mcpCallTool } from './mcp'
import { settings } from './settings'
import { buildContext } from './context/contextBuilder'
import { planSummary, summarizeBatch } from './context/summarizer'
import { estimateTextTokens, observePromptTokens } from './context/tokens'
import type { ContextStats } from './context/types'


interface Running {
  ctrl: AbortController
  conversationId: string
  assistantId: string
}

let running: Running | null = null
let emit: (e: ChatEvent) => void = () => {}
/** 每个会话的最近窗口锚点：稳定 KV 前缀，超过高水位才前移 */
const windowAnchors = new Map<string, string>()

export function onChatEvent(fn: (e: ChatEvent) => void): void {
  emit = fn
}

export function isGenerating(): boolean {
  return running != null
}

export function stopGeneration(): void {
  running?.ctrl.abort()
}

function newMessage(role: ChatMessage['role'], content: string): ChatMessage {
  return { id: newId(), role, content, createdAt: Date.now() }
}

function contextStatsFields(stats: ContextStats): Pick<
  MessageStats,
  | 'contextTokens'
  | 'contextBudget'
  | 'contextDropped'
  | 'contextRetrieved'
  | 'contextFacts'
  | 'contextSummaryTokens'
  | 'contextImagesEvicted'
> {
  return {
    contextTokens: stats.estimatedTokens,
    contextBudget: stats.budget,
    contextDropped: stats.droppedMessages,
    contextRetrieved: stats.retrievedMessages,
    contextFacts: stats.factsCount,
    contextSummaryTokens: stats.summaryTokens,
    contextImagesEvicted: stats.evictedImages
  }
}

export interface SendOptions {
  conversationId: string
  text: string
  /** 重新生成：替换指定助手消息的新版本 */
  regenerateOf?: string
  temperature?: number
  topP?: number
  maxTokens?: number
  enableThinking?: boolean
  /** 智能体模式（覆盖全局设置） */
  agentMode?: boolean
  /** 联网搜索（覆盖全局设置）：普通对话里也允许模型调用 web_search/web_fetch */
  webSearch?: boolean
  /** 附图（data URL） */
  images?: string[]
}

/** 发送一条用户消息（或重新生成），流式回传 */
export async function send(opts: SendOptions): Promise<void> {
  if (running) throw new Error('正在生成中，请先停止')
  const st = getEngineState()
  if (st.status !== 'ready' || !st.port) throw new Error('模型未加载')

  const convo = conversations.load(opts.conversationId)
  if (!convo) throw new Error('会话不存在')

  const cfg = settings.get()
  let assistant: ChatMessage

  if (opts.regenerateOf) {
    // 重新生成：为指定助手消息追加新版本
    const idx = convo.messages.findIndex((m) => m.id === opts.regenerateOf && m.role === 'assistant')
    if (idx < 0) throw new Error('找不到要重新生成的消息')
    assistant = convo.messages[idx]
    assistant.versions = assistant.versions ?? []
    if (assistant.content) {
      assistant.versions.push({
        content: assistant.content,
        thinking: assistant.thinking,
        createdAt: assistant.createdAt
      })
    }
    assistant.content = ''
    assistant.thinking = ''
    assistant.error = undefined
    assistant.interrupted = undefined
    assistant.agentSteps = undefined
    assistant.stats = undefined
  } else {
    if (!opts.text.trim() && !opts.images?.length) throw new Error('消息为空')
    // 若最后一条用户消息内容与要发送的相同且是编辑后的重发，替换它
    const last = convo.messages[convo.messages.length - 1]
    if (last?.role === 'user' && last.content === opts.text && !opts.images?.length && !last.images?.length) {
      // 重复内容不重复插入
    } else {
      const userMsg = newMessage('user', opts.text)
      if (opts.images?.length) userMsg.images = opts.images
      convo.messages.push(userMsg)
    }
    conversations.autoTitle(convo)
    assistant = newMessage('assistant', '')
    convo.messages.push(assistant)
  }
  const previousUser = opts.regenerateOf
    ? [...convo.messages.slice(0, convo.messages.indexOf(assistant))].reverse().find((m) => m.role === 'user')
    : undefined
  const userText = previousUser?.content ?? opts.text
  convo.modelFile = st.modelFile ?? convo.modelFile
  conversations.save(convo)

  const saveResult = (): Conversation => {
    const current = conversations.load(convo.id)
    if (!current) return convo
    const index = current.messages.findIndex((m) => m.id === assistant.id)
    if (index < 0) return current
    current.messages[index] = { ...assistant }
    return conversations.save(current)
  }

  const ctrl = new AbortController()
  const releaseInference = beginInference()
  running = { ctrl, conversationId: convo.id, assistantId: assistant.id }

  const t0 = Date.now()
  let content = ''
  let thinking = ''
  let lastEmit = 0
  let stats: ChatMessage['stats'] = {}

  const flush = (force = false): void => {
    const now = Date.now()
    if (!force && now - lastEmit < 40) return
    lastEmit = now
  }
  void flush

  try {
    emit({ type: 'start', conversationId: convo.id, messageId: assistant.id })

    // 视觉模型：附了图片但模型没挂 mmproj 时提前告知，避免模型无视图片
    if ((opts.images?.length || previousUser?.images?.length) && !st.vision) {
      assistant.error = '当前模型没有加载视觉投影器（mmproj），看不到图片。请在「模型 → 详情 → 视觉投影器」里挂载后重新加载。'
      assistant.createdAt = Date.now()
      const saved = saveResult()
      emit({ type: 'error', message: assistant.error })
      emit({ type: 'done', message: { ...assistant }, conversation: saved })
      return
    }

    // 知识库检索（未建索引或服务不可用时自动跳过，不阻塞对话）
    const kb = await buildKbContext(userText || '(继续)')
    const wantAgent = opts.agentMode ?? cfg.agentMode
    const wantWebSearch = !wantAgent && (opts.webSearch ?? cfg.webSearch)
    const card = convo.characterId ? getCard(convo.characterId) : null
    const systemPrompt = card ? buildCharacterStable(card) : (convo.systemPrompt?.trim() ?? '')
    const lore = card
      ? [buildCharacterLore(card, userText), buildCharacterPostHistory(card)].filter(Boolean).join('\n\n')
      : ''

    // 智能体的系统提示/工具 schema 也要占输入预算，先算出来再组装上下文。
    let extraTools: ExtraTool[] = []
    let enabledNames: string[] = []
    let agentSystemPrompt = ''
    let useWebOnly = false
    const disabledTools = new Set(cfg.agentDisabledTools ?? [])
    const enabledTools = new Set(cfg.agentEnabledTools ?? [])
    if (wantAgent) {
      // MCP：已连接服务的工具直接暴露给模型（名字带服务前缀避免撞名）
      extraTools = mcpAgentTools().map(({ serverId, serverName, tool }, index) => {
        const slug = tool.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'tool'
        const name = `mcp_${index + 1}_${slug}`.slice(0, 64)
        return {
          name,
          promptLine: `${name}(...) — ${serverName}: ${(tool.description ?? tool.name).slice(0, 120)}`,
          run: async (args) => ({
            ok: true,
            title: `${serverName} · ${tool.name}`,
            output: await mcpCallTool(serverId, tool.name, args)
          })
        }
      })
      // 默认关闭的工具（生图/命令/剪贴板）需要显式启用；其余默认开启，除非被停用。
      enabledNames = TOOLS.filter(
        (t) => !disabledTools.has(t.name) && (t.defaultEnabled || enabledTools.has(t.name))
      ).map((t) => t.name)
      agentSystemPrompt = buildAgentSystemPrompt(
        new Set(enabledNames),
        extraTools,
        cfg.agentToolPrompts,
        planPromptBlock(convo.id)
      )
    } else if (wantWebSearch) {
      // 「联网搜索」：不进入完整智能体，只给模型 web_search / web_fetch 两个工具。
      enabledNames = TOOLS.filter(
        (t) =>
          (t.name === 'web_search' || t.name === 'web_fetch') &&
          !disabledTools.has(t.name) &&
          (t.defaultEnabled || enabledTools.has(t.name))
      ).map((t) => t.name)
      if (enabledNames.length) {
        useWebOnly = true
        agentSystemPrompt =
          buildAgentSystemPrompt(new Set(enabledNames), [], cfg.agentToolPrompts) +
          '\n\nWeb search is enabled for this chat. Use web_search for current facts (news, weather, prices, recent events) and web_fetch to read a specific link. Cite sources inline as [1], [2].'
      }
    }
    const runTools = wantAgent || useWebOnly

    // 生成上限只由设置控制；输入不再扣除这部分预算。
    const desiredOutput = opts.maxTokens ?? cfg.maxTokens
    const reserveTokens = runTools ? estimateTextTokens(agentSystemPrompt) + 64 : 0

    // 滚动摘要：只在 ≥8K 上下文、且较早消息达到阈值时触发一次增量压缩。
    // 4K 场景不调用额外模型，交给关键词检索 + 提取式要点。
    const existingContext = conversations.loadContext(convo.id)
    let summary = existingContext?.summary ?? ''
    let summaryCovers = existingContext?.coversUntilMessageId ?? ''
    if (cfg.autoSummary !== false) {
      const plan = planSummary(convo, assistant.id, existingContext, cfg.contextLength, true)
      if (plan) {
        try {
          console.log('[context] summarizing', plan.messages.length, 'messages')
          const updated = await summarizeBatch(st.port, existingContext?.summary, plan, ctrl.signal)
          const savedContext = conversations.saveContext(convo.id, {
            version: 1,
            summary: updated,
            updatedAt: Date.now(),
            coversUntilMessageId: plan.coversUntilMessageId,
            summaryTokens: estimateTextTokens(updated)
          })
          summary = savedContext.summary
          summaryCovers = savedContext.coversUntilMessageId
        } catch (error) {
          if ((error as Error).name === 'AbortError') throw error
          console.warn('[context] summary failed', error)
        }
      }
    }

    const built = buildContext(convo, {
      contextLength: cfg.contextLength,
      reserveTokens,
      userText: userText || '(继续)',
      beforeMessageId: assistant.id,
      systemPrompt,
      lore,
      kbContext: kb,
      agentMode: runTools,
      maxImageMessages: cfg.virtualContext !== false ? Math.max(0, cfg.virtualContextImages ?? 1) : 99,
      retrievalTopK: cfg.virtualContext !== false ? Math.max(0, cfg.virtualContextTopK ?? 3) : 0,
      windowAnchorId: windowAnchors.get(convo.id),
      summary,
      summaryCoversUntilId: summaryCovers
    })
    const messages = built.messages
    const contextStats = built.stats
    // 生成预算按实际输入动态算剩余空间，保证 prompt + 输出不超过物理上下文；
    // 这不是从输入里预留，输入已经可以占满整个窗口。
    const outTokens = Math.max(
      64,
      Math.min(desiredOutput, cfg.contextLength - contextStats.estimatedTokens - reserveTokens - 64)
    )
    if (built.windowAnchorId) windowAnchors.set(convo.id, built.windowAnchorId)
    if (contextStats.clamped) {
      console.warn(
        '[context] clamped',
        JSON.stringify({
          budget: contextStats.budget,
          estimated: contextStats.estimatedTokens,
          dropped: contextStats.droppedMessages,
          images: contextStats.evictedImages
        })
      )
    }

    // ---- 智能体 / 联网工具循环 ----
    if (runTools) {
      assistant.agentSteps = []
      const t1 = Date.now()
      const result = await runAgent({
        port: st.port,
        messages,
        extraTools,
        enabled: enabledNames,
        toolPrompts: cfg.agentToolPrompts,
        maxSteps: wantAgent ? cfg.agentMaxSteps : Math.min(cfg.agentMaxSteps, 6),
        maxTokens: outTokens,
        systemPrompt: agentSystemPrompt,
        conversationId: convo.id,
        contextLimit: Math.max(1024, cfg.contextLength - 256),
        temperature: opts.temperature ?? cfg.temperature,
        signal: ctrl.signal,
        emit,
        onText: (delta) => {
          content += delta
          emit({ type: 'delta', text: delta })
          touch()
        }
      })
      assistant.content = result.text || content
      assistant.agentSteps = result.steps
      assistant.modelName = st.modelFile ?? undefined
      assistant.stats = { generateMs: Date.now() - t1, ...contextStatsFields(contextStats) }
      assistant.createdAt = Date.now()
      const saved = saveResult()
      emit({ type: 'done', message: { ...assistant }, conversation: saved })
      return
    }

    const payload = {
      model: 'default',
      messages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: opts.temperature ?? cfg.temperature,
      top_p: opts.topP ?? cfg.topP,
      max_tokens: outTokens,
      chat_template_kwargs: { enable_thinking: opts.enableThinking ?? false }
    }
    const res = await fetch(`http://127.0.0.1:${st.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    })
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '')
      throw new Error(`HTTP ${res.status} ${detail.slice(0, 400)}`)
    }
    touch()

    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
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
        let j: {
          choices?: { delta?: { content?: string; reasoning_content?: string }; finish_reason?: string }[]
          usage?: { prompt_tokens?: number; completion_tokens?: number }
          timings?: { prompt_ms?: number; predicted_ms?: number; predicted_per_second?: number }
        }
        try {
          j = JSON.parse(p)
        } catch {
          continue
        }
        const d = j.choices?.[0]?.delta
        if (d?.reasoning_content) {
          thinking += d.reasoning_content
          emit({ type: 'thinking', text: d.reasoning_content })
          touch()
        }
        if (d?.content) {
          content += d.content
          emit({ type: 'delta', text: d.content })
          touch()
        }
        if (j.usage) {
          stats = {
            ...stats,
            promptTokens: j.usage.prompt_tokens,
            generatedTokens: j.usage.completion_tokens
          }
          if (j.usage.prompt_tokens) observePromptTokens(contextStats.estimatedTokens, j.usage.prompt_tokens)
        }
        if (j.timings) {
          stats = {
            ...stats,
            prefillMs: j.timings.prompt_ms,
            generateMs: j.timings.predicted_ms,
            tokensPerSecond: j.timings.predicted_per_second
          }
        }
      }
    }

    // 思考段可能以 <think> 出现在正文里（模板未分离时）
    if (!thinking) {
      const m = /<think>([\s\S]*?)<\/think>/i.exec(content)
      if (m) {
        thinking = m[1].trim()
        content = (content.slice(0, m.index) + content.slice(m.index + m[0].length)).trim()
      }
    }

    assistant.content = content
    assistant.thinking = thinking || undefined
    assistant.modelName = st.modelFile ?? undefined
    assistant.stats = { ...stats, ...contextStatsFields(contextStats) }
    assistant.createdAt = Date.now()
    const saved = saveResult()
    emit({ type: 'done', message: { ...assistant }, conversation: saved })
  } catch (e) {
    const err = e as Error
    const cancelled = err.name === 'AbortError'
    assistant.content = content
    assistant.thinking = thinking || undefined
    assistant.interrupted = cancelled
    assistant.error = cancelled ? undefined : err.message
    assistant.createdAt = Date.now()
    const saved = saveResult()
    if (cancelled) {
      emit({ type: 'stopped', message: { ...assistant }, conversation: saved })
    } else {
      emit({ type: 'error', message: err.message })
      emit({ type: 'done', message: { ...assistant }, conversation: saved })
    }
  } finally {
    releaseInference()
    running = null
    void t0
  }
}
