import type { ChatMessage, Conversation } from '../../../shared/types'
import { selectOlderMessages, formatRetrievedMessages, extractFacts, formatFacts } from './retrieval'
import {
  estimateMessageTokens,
  estimateTextTokens,
  estimateWireMessagesTokens,
  truncateToTokens
} from './tokens'
import type { BuildContextOptions, BuiltContext, ContextStats, WireMessage } from './types'

const SAFETY_RESERVE = 256
const MIN_RECENT_MESSAGES = 2

function cloneMessage(message: ChatMessage): ChatMessage {
  return { ...message, images: message.images ? [...message.images] : undefined }
}

function isEligible(message: ChatMessage): boolean {
  if (message.role === 'system') return false
  if (message.error) return false
  if (!message.content.trim() && !(message.images?.length ?? 0)) return false
  return true
}

/** 取 beforeMessageId 之前的历史；跳过系统/错误/空消息。 */
function eligibleMessages(conversation: Conversation, beforeMessageId: string): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const message of conversation.messages) {
    if (message.id === beforeMessageId) break
    if (!isEligible(message)) continue
    out.push(cloneMessage(message))
  }
  return out
}

/**
 * 图片留在会话里，但不无限发给模型：
 * 只保留最近 maxImageMessages 条带图消息的原图，更早的替换为文字占位。
 */
function evictOldImages(
  messages: ChatMessage[],
  maxImageMessages: number
): { messages: ChatMessage[]; evicted: number; imageTokens: number } {
  const imageIndexes: number[] = []
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'user' && (messages[i].images?.length ?? 0) > 0) imageIndexes.push(i)
  }
  const keep = new Set(imageIndexes.slice(-Math.max(0, maxImageMessages)))
  let evicted = 0
  let imageTokens = 0
  const out = messages.map((message, index) => {
    if (message.role !== 'user' || !(message.images?.length ?? 0)) return message
    if (keep.has(index)) {
      imageTokens += (message.images?.length ?? 0) * 1024
      return message
    }
    evicted += message.images?.length ?? 0
    const copy = cloneMessage(message)
    copy.images = undefined
    if (!copy.content.trim()) copy.content = '[较早图片已省略]'
    return copy
  })
  return { messages: out, evicted, imageTokens }
}

function contentFor(message: ChatMessage, text?: string): WireMessage['content'] {
  const body = text ?? message.content
  if (!message.images?.length) return body
  const parts: ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] = []
  if (body.trim()) parts.push({ type: 'text', text: body })
  for (const url of message.images) parts.push({ type: 'image_url', image_url: { url } })
  return parts
}

function buildWire(
  systemPrompt: string,
  recent: ChatMessage[],
  lastUserId: string,
  dynamicText: string
): WireMessage[] {
  const wire: WireMessage[] = []
  if (systemPrompt.trim()) wire.push({ role: 'system', content: systemPrompt })
  for (const message of recent) {
    const augmented =
      message.id === lastUserId && dynamicText
        ? `${dynamicText}${message.content}`
        : undefined
    wire.push({ role: message.role, content: contentFor(message, augmented) })
  }
  return wire
}

/**
 * 组装一次请求的虚拟上下文。
 *
 * 顺序：稳定 system → 最近原文 → 动态尾部（世界书/KB/旧消息摘录，附在最后一条用户消息前）。
 * 动态内容不放进 system，避免每轮把 KV 前缀缓存整段打掉。
 * 这里只做 prompt 层预算；不改引擎参数、不启动额外模型，避免显存/内存压力。
 * 不再为生成预留 token：整个上下文窗口都可用于输入，只留固定安全余量。
 */
export function buildContext(conversation: Conversation, opts: BuildContextOptions): BuiltContext {
  const contextLength = Math.max(1024, Math.floor(opts.contextLength || 8192))
  const reserve = Math.max(0, Math.floor(opts.reserveTokens ?? 0))
  const physicalMax = Math.max(256, contextLength - 64)
  const budget = Math.max(256, Math.min(physicalMax, contextLength - SAFETY_RESERVE - reserve))

  let eligible = eligibleMessages(conversation, opts.beforeMessageId)
  let summaryApplied = false
  let summarySection = ''
  if (opts.summary?.trim() && opts.summaryCoversUntilId) {
    const coveredIndex = eligible.findIndex((message) => message.id === opts.summaryCoversUntilId)
    if (coveredIndex >= 0) {
      eligible = eligible.slice(coveredIndex + 1)
      summaryApplied = true
      summarySection = `## 较早会话摘要\n${truncateToTokens(opts.summary.trim(), 700)}`
    }
  }
  const imageResult = evictOldImages(eligible, opts.maxImageMessages ?? 1)
  const messages = imageResult.messages

  // 系统提示永远保留；过长时截断，避免角色卡 + 摘要把预算吃光。
  const maxSystemTokens = Math.max(96, Math.floor(budget * 0.42))
  let systemPrompt = opts.systemPrompt?.trim() ?? ''
  if (summarySection) systemPrompt = [systemPrompt, summarySection].filter(Boolean).join('\n\n')
  if (systemPrompt && estimateTextTokens(systemPrompt) > maxSystemTokens) {
    systemPrompt = truncateToTokens(systemPrompt, maxSystemTokens)
  }
  const systemTokens = systemPrompt ? estimateTextTokens(systemPrompt) + 4 : 0

  // 最近原文窗口：从最新消息向前装，至少保留最后两条。
  const availableForHistory = Math.max(64, budget - systemTokens)
  const recentTarget = Math.max(
    64,
    Math.floor(availableForHistory * Math.min(0.7, Math.max(0.35, opts.recentRatio ?? 0.58)))
  )
  const lowTarget = Math.floor(recentTarget * 0.78)
  const tokenOf = (message: ChatMessage): number => estimateMessageTokens(message)
  let recentStart = messages.length
  let recentTokens = 0
  const anchorIndex = opts.windowAnchorId
    ? messages.findIndex((message) => message.id === opts.windowAnchorId)
    : -1
  if (anchorIndex >= 0) {
    // 沿用上次的窗口起点：新消息追加不会让前缀每轮滑动，KV 缓存可复用。
    recentStart = anchorIndex
    for (let i = recentStart; i < messages.length; i++) recentTokens += tokenOf(messages[i])
    if (recentTokens > recentTarget) {
      // 超过高水位才前移，并一次退到低水位，给后续多轮留出缓存复用空间。
      while (recentTokens > lowTarget && messages.length - recentStart > MIN_RECENT_MESSAGES) {
        recentTokens -= tokenOf(messages[recentStart])
        recentStart++
      }
    }
  } else {
    // 首次或切点变化：从最新消息向前装到高水位，再退到低水位留余量。
    for (let i = messages.length - 1; i >= 0; i--) {
      const tokens = tokenOf(messages[i])
      const count = messages.length - i
      if (recentTokens + tokens > recentTarget && count > MIN_RECENT_MESSAGES) break
      recentTokens += tokens
      recentStart = i
    }
    while (recentTokens > lowTarget && messages.length - recentStart > MIN_RECENT_MESSAGES) {
      recentTokens -= tokenOf(messages[recentStart])
      recentStart++
    }
  }
  const recent = messages.slice(recentStart)
  const windowAnchorId = recent[0]?.id ?? ''
  const older = messages.slice(0, recentStart)

  // 动态块预算：世界书 > 提取式要点 > KB > 旧消息检索。
  let dynamicLeft = Math.max(0, budget - systemTokens - recentTokens)
  const lore = opts.lore?.trim() ? truncateToTokens(opts.lore.trim(), Math.min(700, dynamicLeft)) : ''
  dynamicLeft -= lore ? estimateTextTokens(lore) : 0
  const factItems = extractFacts(older, 10)
  const factsText = factItems.length
    ? truncateToTokens(formatFacts(factItems), Math.min(480, Math.max(0, dynamicLeft)))
    : ''
  dynamicLeft -= factsText ? estimateTextTokens(factsText) : 0
  const kb = opts.kbContext?.trim()
    ? truncateToTokens(opts.kbContext.trim(), Math.min(800, Math.max(0, dynamicLeft)))
    : ''
  dynamicLeft -= kb ? estimateTextTokens(kb) : 0
  const topK = Math.max(0, Math.floor(opts.retrievalTopK ?? (opts.agentMode ? 2 : 3)))
  const retrieved = topK > 0 ? selectOlderMessages(older, opts.userText, topK, 260) : []
  const retrievedText = retrieved.length
    ? truncateToTokens(formatRetrievedMessages(retrieved), Math.min(900, Math.max(0, dynamicLeft)))
    : ''
  let includeRetrieved = Boolean(retrievedText)
  let includeKb = Boolean(kb)
  let includeLore = Boolean(lore)
  let includeFacts = Boolean(factsText)
  const composeDynamic = (): string => {
    const parts = [
      includeLore ? lore : '',
      includeFacts ? factsText : '',
      includeKb ? kb : '',
      includeRetrieved ? retrievedText : ''
    ].filter(Boolean)
    return parts.length ? `[上下文资料]\n${parts.join('\n\n')}\n[/上下文资料]\n\n` : ''
  }
  let dynamicText = composeDynamic()
  let lastUserId = ''
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i].role === 'user') {
      lastUserId = recent[i].id
      break
    }
  }
  let wire = buildWire(systemPrompt, recent, lastUserId, dynamicText)
  let estimated = estimateWireMessagesTokens(wire)
  let clamped = false

  // 硬裁剪 1：依次丢弃检索、KB、世界书，最后才丢提取式要点。
  if (estimated > budget && includeRetrieved) {
    includeRetrieved = false
    dynamicText = composeDynamic()
    wire = buildWire(systemPrompt, recent, lastUserId, dynamicText)
    estimated = estimateWireMessagesTokens(wire)
    clamped = true
  }
  if (estimated > budget && includeKb) {
    includeKb = false
    dynamicText = composeDynamic()
    wire = buildWire(systemPrompt, recent, lastUserId, dynamicText)
    estimated = estimateWireMessagesTokens(wire)
    clamped = true
  }
  if (estimated > budget && includeLore) {
    includeLore = false
    dynamicText = composeDynamic()
    wire = buildWire(systemPrompt, recent, lastUserId, dynamicText)
    estimated = estimateWireMessagesTokens(wire)
    clamped = true
  }
  if (estimated > budget && includeFacts) {
    includeFacts = false
    dynamicText = composeDynamic()
    wire = buildWire(systemPrompt, recent, lastUserId, dynamicText)
    estimated = estimateWireMessagesTokens(wire)
    clamped = true
  }

  // 硬裁剪 2：从最旧的最近消息开始丢弃，但保留最后两条。
  let keptRecent = [...recent]
  while (estimated > budget && keptRecent.length > MIN_RECENT_MESSAGES) {
    keptRecent = keptRecent.slice(1)
    wire = buildWire(systemPrompt, keptRecent, lastUserId, dynamicText)
    estimated = estimateWireMessagesTokens(wire)
    clamped = true
  }

  // 硬裁剪 3：仍超预算时截断最后一条用户消息，绝不把超长 prompt 发给引擎。
  if (estimated > budget) {
    const lastIndex = wire.length - 1
    const last = wire[lastIndex]
    if (last && last.role === 'user') {
      const others = estimateWireMessagesTokens(wire.slice(0, -1))
      const room = Math.max(64, budget - others - 64)
      const text = typeof last.content === 'string' ? last.content : last.content.find((p) => p.type === 'text')?.text ?? ''
      const images = typeof last.content === 'string' ? [] : last.content.filter((p) => p.type === 'image_url')
      const truncated = truncateToTokens(text, room)
      wire[lastIndex] = {
        role: 'user',
        content: images.length
          ? [{ type: 'text', text: truncated }, ...images]
          : truncated
      }
      estimated = estimateWireMessagesTokens(wire)
      clamped = true
    }
  }

  // 极端情况：system 本身过大，截断 system 保住当前问题。
  if (estimated > budget && wire[0]?.role === 'system') {
    const tail = wire.slice(1)
    const tailTokens = estimateWireMessagesTokens(tail)
    const room = Math.max(64, budget - tailTokens - 72)
    wire[0] = { role: 'system', content: truncateToTokens(systemPrompt, room) }
    estimated = estimateWireMessagesTokens(wire)
    clamped = true
  }

  const keptIds = new Set(keptRecent.map((m) => m.id))
  const retrievedIds = retrieved.map((r) => r.message.id).filter((id) => !keptIds.has(id))
  const includedRetrievedIds = includeRetrieved ? retrievedIds : []
  const stats: ContextStats = {
    budget,
    estimatedTokens: estimated,
    systemTokens,
    recentTokens: keptRecent.reduce((sum, m) => sum + estimateMessageTokens(m), 0),
    retrievedTokens: includeRetrieved ? estimateTextTokens(retrievedText) : 0,
    kbTokens: includeKb ? estimateTextTokens(kb) : 0,
    loreTokens: includeLore ? estimateTextTokens(lore) : 0,
    factsTokens: includeFacts ? estimateTextTokens(factsText) : 0,
    factsCount: includeFacts ? factItems.length : 0,
    summaryTokens: summaryApplied ? estimateTextTokens(summarySection) : 0,
    summaryApplied,
    imageTokens: imageResult.imageTokens,
    includedMessages: keptRecent.length,
    droppedMessages: Math.max(0, eligible.length - keptRecent.length - includedRetrievedIds.length),
    retrievedMessages: includedRetrievedIds.length,
    evictedImages: imageResult.evicted,
    clamped
  }

  return {
    messages: wire,
    stats,
    includedIds: keptRecent.map((m) => m.id),
    retrievedIds: includedRetrievedIds,
    windowAnchorId: keptRecent[0]?.id ?? windowAnchorId
  }
}
