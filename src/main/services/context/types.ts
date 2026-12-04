import type { ChatMessage } from '../../../shared/types'

export type WireContent =
  | string
  | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[]

export interface WireMessage {
  role: 'system' | 'user' | 'assistant'
  content: WireContent
}

export interface ContextStats {
  /** 输入预算（已扣除安全余量与额外预留，不为生成预留 token） */
  budget: number
  /** 实际估算输入 token */
  estimatedTokens: number
  systemTokens: number
  recentTokens: number
  retrievedTokens: number
  kbTokens: number
  loreTokens: number
  /** 提取式要点（事实账本）token / 条数 */
  factsTokens: number
  factsCount: number
  /** 滚动摘要 token */
  summaryTokens: number
  /** 本轮是否使用了摘要 */
  summaryApplied: boolean
  imageTokens: number
  includedMessages: number
  droppedMessages: number
  retrievedMessages: number
  evictedImages: number
  /** 是否触发了硬裁剪 */
  clamped: boolean
}

export interface BuildContextOptions {
  /** 引擎的物理上下文长度 */
  contextLength: number
  /** 智能体系统提示等额外预留 */
  reserveTokens?: number
  /** 当前用户问题（用于旧消息检索） */
  userText: string
  /** 只使用这条消息之前的历史（重新生成时传入目标助手消息 id） */
  beforeMessageId: string
  /** 基础系统提示（角色静态人设或会话 systemPrompt） */
  systemPrompt: string
  /** 触发式世界书（动态） */
  lore?: string
  /** 知识库检索结果（动态） */
  kbContext?: string | null
  /** 智能体模式：系统提示与工具 schema 会额外占 token */
  agentMode?: boolean
  /** 保留最近多少条带图消息的原图 */
  maxImageMessages?: number
  /** 旧消息检索条数，0 = 关闭 */
  retrievalTopK?: number
  /** 最近原文占可用预算的比例（0.35–0.7） */
  recentRatio?: number
  /** 上一次的最近窗口起点；用于稳定 KV 前缀，只有超过高水位才前移 */
  windowAnchorId?: string
  /** 滚动摘要（较早历史），放在稳定 system 中 */
  summary?: string
  /** 摘要覆盖到的最后一条消息 id；该消息及之前的消息不再逐字发送 */
  summaryCoversUntilId?: string
}

export interface BuiltContext {
  messages: WireMessage[]
  stats: ContextStats
  /** 参与组装的原始消息 id，便于自检/调试 */
  includedIds: string[]
  /** 被检索进动态块的历史消息 id */
  retrievedIds: string[]
  /** 下一次请求应沿用的最近窗口起点 */
  windowAnchorId: string
}
