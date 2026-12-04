import type { ChatMessage, Conversation, ConversationContext } from '../../../shared/types'
import { estimateMessageTokens, truncateToTokens } from './tokens'

const MIN_CONTEXT_FOR_SUMMARY = 8192
const KEEP_RECENT_MESSAGES = 6
const MAX_BATCH_MESSAGES = 12
const MAX_BATCH_TOKENS = 1800
const MIN_TRIGGER_TOKENS = 1200
const SUMMARY_MAX_TOKENS = 512

export interface SummaryPlan {
  messages: ChatMessage[]
  coversUntilMessageId: string
}

function isEligible(message: ChatMessage): boolean {
  if (message.role === 'system') return false
  if (message.error) return false
  if (!message.content.trim() && !(message.images?.length ?? 0)) return false
  return true
}

/**
 * 规划一次增量摘要：
 *  - 只处理已有摘要覆盖点之后、且最近 6 条之前的消息；
 *  - 每次最多 12 条 / 1800 token，避免摘要请求本身撑爆上下文；
 *  - 4K 上下文默认不摘要，交给关键词检索 + 提取式要点，避免额外延迟。
 */
export function planSummary(
  conversation: Conversation,
  beforeMessageId: string,
  existing: ConversationContext | null,
  contextLength: number,
  enabled = true
): SummaryPlan | null {
  if (!enabled || contextLength < MIN_CONTEXT_FOR_SUMMARY) return null
  const eligible: ChatMessage[] = []
  for (const message of conversation.messages) {
    if (message.id === beforeMessageId) break
    if (isEligible(message)) eligible.push(message)
  }
  if (eligible.length <= KEEP_RECENT_MESSAGES + 4) return null

  let candidates = eligible
  if (existing) {
    const coveredIndex = eligible.findIndex((m) => m.id === existing.coversUntilMessageId)
    if (coveredIndex < 0) return null
    candidates = eligible.slice(coveredIndex + 1)
  }
  const summarizable = candidates.slice(0, Math.max(0, candidates.length - KEEP_RECENT_MESSAGES))
  if (summarizable.length < 4) return null

  const budget = Math.max(512, contextLength - 256)
  const trigger = Math.max(MIN_TRIGGER_TOKENS, Math.floor(budget * 0.3))
  const total = summarizable.reduce((sum, message) => sum + estimateMessageTokens(message), 0)
  if (total < trigger) return null

  const batch: ChatMessage[] = []
  let tokens = 0
  for (const message of summarizable) {
    const t = estimateMessageTokens(message)
    if (batch.length >= MAX_BATCH_MESSAGES || (batch.length > 0 && tokens + t > MAX_BATCH_TOKENS)) break
    batch.push(message)
    tokens += t
  }
  if (!batch.length) return null
  return { messages: batch, coversUntilMessageId: batch[batch.length - 1].id }
}

const ROLE_LABEL: Record<ChatMessage['role'], string> = {
  user: '用户',
  assistant: '助手',
  system: '系统'
}

function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
}

/** 调用当前 llama-server，把“已有摘要 + 新增对话”合并成更新摘要。 */
export async function summarizeBatch(
  port: number,
  previous: string | undefined,
  plan: SummaryPlan,
  signal: AbortSignal
): Promise<string> {
  const transcript = plan.messages
    .map((message) => `${ROLE_LABEL[message.role]}：${truncateToTokens(message.content, 220)}`)
    .join('\n')
  const prior = previous?.trim() ? truncateToTokens(previous.trim(), 800) : '（无）'
  const body = `把“已有摘要”和“新增对话”合并成一份更新后的会话摘要。

固定小节：
1. 目标与任务
2. 已确认事实与决定
3. 用户偏好与约束
4. 关键数字 / 路径 / 代码 / 名称
5. 未解决问题

要求：
- 保留关键原句时用「」标注；
- 不要编造，不要寒暄，不要输出解释；
- 不超过 ${SUMMARY_MAX_TOKENS} tokens。

已有摘要：
${prior}

新增对话：
${truncateToTokens(transcript, 2000)}`

  const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      model: 'default',
      messages: [
        {
          role: 'system',
          content: '你是 TERN 的上下文压缩器。只输出结构化摘要，不输出任何解释或工具调用。'
        },
        { role: 'user', content: body }
      ],
      stream: false,
      max_tokens: SUMMARY_MAX_TOKENS,
      temperature: 0,
      chat_template_kwargs: { enable_thinking: false }
    })
  })
  if (!res.ok) throw new Error(`摘要请求失败：HTTP ${res.status}`)
  const json = (await res.json()) as {
    choices?: { message?: { content?: string; reasoning_content?: string } }[]
  }
  const raw = json.choices?.[0]?.message?.content ?? json.choices?.[0]?.message?.reasoning_content ?? ''
  const summary = stripThinking(raw)
  if (!summary) throw new Error('摘要请求返回空内容')
  return truncateToTokens(summary, SUMMARY_MAX_TOKENS + 128)
}

export function shouldUseSummary(context: ConversationContext | null, contextLength: number): boolean {
  return !!context && context.summary.trim().length > 0 && contextLength >= MIN_CONTEXT_FOR_SUMMARY
}
