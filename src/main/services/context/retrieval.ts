import type { ChatMessage } from '../../../shared/types'
import { estimateTextTokens, truncateToTokens } from './tokens'

/** 中文友好分词：拉丁词 + 中文二元组（与知识库检索一致的轻量方案） */
export function queryTokens(text: string): Set<string> {
  const out = new Set<string>()
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9_]{2,}/g)) out.add(m[0])
  const cjk = lower.replace(/[^\u4e00-\u9fff]/g, ' ')
  for (const seg of cjk.split(/\s+/)) {
    for (let i = 0; i + 2 <= seg.length; i++) out.add(seg.slice(i, i + 2))
  }
  return out
}

function messageTokens(text: string): Set<string> {
  return queryTokens(text)
}

function coverage(query: Set<string>, text: string): number {
  if (query.size === 0) return 0
  const tokens = messageTokens(text)
  if (tokens.size === 0) return 0
  let hit = 0
  for (const t of query) if (tokens.has(t)) hit++
  return hit / query.size
}

export interface RetrievedMessage {
  message: ChatMessage
  score: number
  text: string
}

const ROLE_LABEL: Record<ChatMessage['role'], string> = {
  user: '用户',
  assistant: '助手',
  system: '系统'
}

function isUseful(message: ChatMessage): boolean {
  if (message.role === 'system') return false
  if (message.error) return false
  if (!message.content.trim() && !(message.images?.length ?? 0)) return false
  if (message.content.trim().startsWith('<tool_response>')) return true
  return true
}

/**
 * 从较早消息中按关键词覆盖率挑出最相关的几条。
 * 只做轻量检索，不加载 embedding 模型，避免占用显存。
 */
export function selectOlderMessages(
  messages: ChatMessage[],
  query: string,
  topK: number,
  maxSnippetTokens = 260
): RetrievedMessage[] {
  if (topK <= 0 || !query.trim() || messages.length === 0) return []
  const q = queryTokens(query)
  if (q.size === 0) return []
  const total = messages.length
  const scored: RetrievedMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (!isUseful(m)) continue
    const body = m.content.trim()
    const score = coverage(q, body) + 0.08 * (i / Math.max(1, total - 1))
    if (score <= 0) continue
    const text = truncateToTokens(body || '[图片消息]', maxSnippetTokens)
    scored.push({ message: m, score, text })
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
}

export function formatRetrievedMessages(items: RetrievedMessage[]): string {
  if (items.length === 0) return ''
  const lines = items.map((item) => {
    const when = new Date(item.message.createdAt).toLocaleString('zh-CN', { hour12: false })
    return `- (${when} ${ROLE_LABEL[item.message.role]}) ${item.text}`
  })
  return `【较早对话摘录（不是刚刚发生，回答时可参考）】\n${lines.join('\n')}`
}

/**
 * 提取式事实账本：不调用模型，从较早对话里挑出“要求/决定/数字/路径/配置”类句子。
 * 解决用户只问“继续”时关键词检索找不到早期关键约束的问题。
 */
export interface ExtractedFact {
  id: string
  role: ChatMessage['role']
  text: string
  createdAt: number
  score: number
}

const FACT_HINT =
  /(记住|请|要求|必须|不要|禁止|默认|配置|设置|端口|路径|目录|文件|版本|代号|项目|命令|安装|启动|协议|api|key|token|模型|url|http)/i
const FACT_DATA = /(\d{2,}|https?:\/\/|[A-Za-z]:\\|[\w.-]+\/[\w./-]+|[\w.-]+\\[\w.\\-]+)/
const STRONG_HINT = /(记住|必须|不要|禁止|要求|默认|决定|结论|注意|重要)/i

function normalizeFact(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '').replace(/[，。；：、,.!?！？;:]/g, '')
}

export function extractFacts(messages: ChatMessage[], maxItems = 10): ExtractedFact[] {
  const out: ExtractedFact[] = []
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.role === 'system' || message.error) continue
    if (message.content.trim().startsWith('<tool_response>')) continue
    const sentences = message.content.split(/[\n。！？!?；;]+/)
    for (const raw of sentences) {
      const sentence = raw.trim().replace(/^[-*]\s*/, '')
      if (sentence.length < 4 || sentence.length > 320) continue
      const hasHint = FACT_HINT.test(sentence)
      const hasData = FACT_DATA.test(sentence)
      if (!hasHint && !hasData) continue
      const key = normalizeFact(sentence)
      if (key.length < 4 || seen.has(key)) continue
      seen.add(key)
      let score = 0
      if (hasData) score += 3
      if (hasHint) score += 2
      if (STRONG_HINT.test(sentence)) score += 2
      if (message.role === 'user') score += 1
      out.push({
        id: message.id,
        role: message.role,
        text: truncateToTokens(sentence, 120),
        createdAt: message.createdAt,
        score
      })
    }
  }
  return out
    .sort((a, b) => b.score - a.score || b.createdAt - a.createdAt)
    .slice(0, Math.max(0, maxItems))
}

export function formatFacts(items: ExtractedFact[]): string {
  if (items.length === 0) return ''
  return `【较早历史要点（提取式，非模型生成）】\n${items
    .map((item) => `- (${ROLE_LABEL[item.role]}) ${item.text}`)
    .join('\n')}`
}

/** 估算一组消息的文本 token（不含图片） */
export function estimateMessagesTextTokens(messages: ChatMessage[]): number {
  let sum = 0
  for (const m of messages) sum += 4 + estimateTextTokens(m.content)
  return sum
}
