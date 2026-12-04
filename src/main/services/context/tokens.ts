/**
 * 保守 token 估算。
 *
 * 不依赖模型 tokenizer：中文按 1 token/字、拉丁按约 3.5 字符/token 估算，
 * 图片按 1024 token/张预留。服务端返回 usage.prompt_tokens 后可用
 * observePromptTokens() 做 EWMA 校准；估算始终乘安全系数，宁可高估。
 */
export interface TokenMessage {
  content: string
  images?: string[]
}

export type WireLikeContent =
  | string
  | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[]

let safety = 1.08

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  )
}

function charWeight(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0
  if (cp > 0xffff) return 1.5
  if (isCjk(cp)) return 1
  return 1 / 3.5
}

/** 原始估算（未乘安全系数） */
export function rawTextTokens(text: string): number {
  if (!text) return 0
  let sum = 0
  for (const ch of text) sum += charWeight(ch)
  return Math.ceil(sum)
}

/** 估算文本 token（含安全系数） */
export function estimateTextTokens(text: string): number {
  return Math.ceil(rawTextTokens(text) * safety)
}

export function estimateImageTokens(count = 1): number {
  return Math.max(0, count) * 1024
}

function wireContentTokens(content: WireLikeContent): number {
  if (typeof content === 'string') return estimateTextTokens(content)
  let sum = 0
  for (const part of content) {
    if (part.type === 'text') sum += estimateTextTokens(part.text)
    else sum += estimateImageTokens(1)
  }
  return sum
}

export function estimateMessageTokens(message: TokenMessage): number {
  return 4 + estimateTextTokens(message.content) + estimateImageTokens(message.images?.length ?? 0)
}

export function estimateWireMessageTokens(message: { role: string; content: WireLikeContent }): number {
  return 4 + estimateTextTokens(message.role) + wireContentTokens(message.content)
}

export function estimateWireMessagesTokens(messages: { role: string; content: WireLikeContent }[]): number {
  let sum = 0
  for (const m of messages) sum += estimateWireMessageTokens(m)
  return sum + 8
}

/**
 * 用服务端真实 prompt_tokens 校准估算系数。
 * 只在误差超过 12% 时缓慢调整，避免抖动。
 */
export function observePromptTokens(rawEstimate: number, actualPromptTokens: number): void {
  if (!Number.isFinite(rawEstimate) || !Number.isFinite(actualPromptTokens)) return
  if (rawEstimate < 64 || actualPromptTokens < 64) return
  const ratio = actualPromptTokens / rawEstimate
  if (ratio < 0.88 || ratio > 1.12) {
    safety = Math.min(1.4, Math.max(0.95, safety * 0.9 + ratio * 0.1))
  }
}

export function currentSafetyFactor(): number {
  return safety
}

/** 按估算 token 截断文本，保留首尾，避免一刀切丢失结论。 */
export function truncateToTokens(text: string, maxTokens: number): string {
  if (!text) return ''
  if (maxTokens <= 0) return ''
  const estimated = estimateTextTokens(text)
  if (estimated <= maxTokens) return text
  const chars = [...text]
  let used = 0
  let headEnd = 0
  while (headEnd < chars.length) {
    const w = charWeight(chars[headEnd]) * safety
    if (used + w > maxTokens * 0.7) break
    used += w
    headEnd++
  }
  let tailStart = chars.length
  let tailUsed = 0
  while (tailStart > headEnd) {
    const w = charWeight(chars[tailStart - 1]) * safety
    if (used + tailUsed + w > maxTokens) break
    tailUsed += w
    tailStart--
  }
  const head = chars.slice(0, headEnd).join('')
  const tail = chars.slice(tailStart).join('')
  return tail ? `${head}\n…（已截断）…\n${tail}` : `${head}\n…（已截断）…`
}
