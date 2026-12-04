import type { ChatMessage, Conversation } from '../../../shared/types'
import { buildContext } from './contextBuilder'
import { planSummary } from './summarizer'
import { estimateWireMessagesTokens } from './tokens'

interface Check {
  name: string
  ok: boolean
  detail: string
}

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message)
}

function wireText(messages: ReturnType<typeof buildContext>['messages']): string {
  return messages
    .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '[img]')).join('\n')))
    .join('\n')
}

function conversation(messages: ChatMessage[]): Conversation {
  const now = Date.now()
  return {
    id: 'selftest-context',
    title: 'context selftest',
    createdAt: now - 1_000_000,
    updatedAt: now,
    messages
  }
}

function filler(count: number, start: number): ChatMessage[] {
  const out: ChatMessage[] = []
  for (let i = 0; i < count; i++) {
    out.push({
      id: `f-${start + i}-u`,
      role: 'user',
      content: `第 ${start + i} 轮闲聊：今天继续测试本地模型和长对话。`,
      createdAt: Date.now() - (count - i) * 10_000
    })
    out.push({
      id: `f-${start + i}-a`,
      role: 'assistant',
      content: `收到第 ${start + i} 轮，我们继续。`,
      createdAt: Date.now() - (count - i) * 10_000 + 1000
    })
  }
  return out
}

function run(name: string, fn: () => string): Check {
  try {
    return { name, ok: true, detail: fn() }
  } catch (error) {
    return { name, ok: false, detail: (error as Error).message }
  }
}

export function runContextSelfTest(): { ok: boolean; checks: Check[] } {
  const checks: Check[] = []

  checks.push(
    run('long-history-retrieval', () => {
      const messages: ChatMessage[] = [
        {
          id: 'early-fact',
          role: 'user',
          content: '请记住：项目代号是 TERN-42，API 端口是 8686，禁止删除 data 目录。',
          createdAt: Date.now() - 900_000
        },
        { id: 'early-ack', role: 'assistant', content: '已记住。', createdAt: Date.now() - 899_000 },
        ...filler(150, 1),
        {
          id: 'current',
          role: 'user',
          content: '项目代号是什么？API 端口是多少？',
          createdAt: Date.now()
        }
      ]
      const built = buildContext(conversation(messages), {
        contextLength: 2048,
        userText: '项目代号是什么？API 端口是多少？',
        beforeMessageId: 'assistant-placeholder',
        systemPrompt: '你是 TERN 本地助手。',
        retrievalTopK: 3
      })
      const total = estimateWireMessagesTokens(built.messages)
      const text = wireText(built.messages)
      assert(total <= built.stats.budget, `estimated ${total} > budget ${built.stats.budget}`)
      assert(/TERN-42/.test(text), '早期项目代号未被检索进上下文')
      assert(/8686/.test(text), '早期端口未被检索进上下文')
      assert(built.stats.retrievedMessages >= 1, 'retrievedMessages 应至少为 1')
      assert(built.stats.droppedMessages > 0, '长历史应发生裁剪')
      return JSON.stringify({ budget: built.stats.budget, estimated: total, retrieved: built.stats.retrievedMessages, dropped: built.stats.droppedMessages })
    })
  )

  checks.push(
    run('stable-prefix-tail-injection', () => {
      const built = buildContext(
        conversation([
          { id: 'old', role: 'user', content: '旧话题', createdAt: Date.now() - 3000 },
          { id: 'old-a', role: 'assistant', content: '旧回复', createdAt: Date.now() - 2000 },
          { id: 'current', role: 'user', content: '当前问题', createdAt: Date.now() - 1000 },
          { id: 'future', role: 'user', content: '不应进入上下文', createdAt: Date.now() }
        ]),
        {
          contextLength: 4096,
          userText: '当前问题',
          beforeMessageId: 'future',
          systemPrompt: 'STABLE-PERSONA',
          lore: 'LORE-TRIGGERED',
          kbContext: 'KB-SNIPPET',
          retrievalTopK: 0
        }
      )
      const system = built.messages[0]
      const systemText = typeof system?.content === 'string' ? system.content : ''
      const last = built.messages[built.messages.length - 1]
      const lastText =
        typeof last?.content === 'string'
          ? last.content
          : (last?.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('\n')
      assert(system?.role === 'system', '第一条应为稳定 system')
      assert(systemText.includes('STABLE-PERSONA'), 'system 应包含稳定人设')
      assert(!systemText.includes('LORE-TRIGGERED') && !systemText.includes('KB-SNIPPET'), '动态内容不应进入 system')
      assert(last?.role === 'user', '最后一条应为当前用户消息')
      assert(lastText.includes('LORE-TRIGGERED'), '世界书应注入尾部')
      assert(lastText.includes('KB-SNIPPET'), 'KB 应注入尾部')
      assert(!lastText.includes('不应进入上下文'), 'beforeMessageId 之后的消息不应进入上下文')
      assert(!JSON.stringify(built.messages).includes('不应进入上下文'), '未来消息泄漏进上下文')
      return JSON.stringify({ systemChars: systemText.length, tailChars: lastText.length })
    })
  )

  checks.push(
    run('window-anchor-stability', () => {
      const base = filler(80, 400)
      const first = buildContext(
        conversation(base.concat([{ id: 'current-1', role: 'user', content: '继续聊', createdAt: Date.now() }])),
        {
          contextLength: 4096,
          userText: '继续聊',
          beforeMessageId: 'assistant-placeholder',
          systemPrompt: '你是 TERN 本地助手。',
          retrievalTopK: 2
        }
      )
      assert(first.windowAnchorId, '应产生最近窗口锚点')
      const second = buildContext(
        conversation(
          base.concat([
            { id: 'current-1', role: 'user', content: '继续聊', createdAt: Date.now() - 1000 },
            { id: 'a-1', role: 'assistant', content: '好的。', createdAt: Date.now() - 500 },
            { id: 'current-2', role: 'user', content: '继续', createdAt: Date.now() }
          ])
        ),
        {
          contextLength: 4096,
          userText: '继续',
          beforeMessageId: 'assistant-placeholder',
          systemPrompt: '你是 TERN 本地助手。',
          retrievalTopK: 2,
          windowAnchorId: first.windowAnchorId
        }
      )
      assert(
        second.windowAnchorId === first.windowAnchorId,
        `小幅追加不应移动锚点：${first.windowAnchorId} -> ${second.windowAnchorId}`
      )
      return JSON.stringify({ anchor: first.windowAnchorId, stable: true })
    })
  )

  checks.push(
    run('generic-followup-facts', () => {
      const messages: ChatMessage[] = [
        {
          id: 'early-fact-2',
          role: 'user',
          content: '请记住：项目代号 TERN-42，API 端口 8686，不要删除 data 目录。',
          createdAt: Date.now() - 900_000
        },
        { id: 'early-ack-2', role: 'assistant', content: '已记住。', createdAt: Date.now() - 899_000 },
        ...filler(80, 700),
        { id: 'current-3', role: 'user', content: '继续', createdAt: Date.now() }
      ]
      const built = buildContext(conversation(messages), {
        contextLength: 4096,
        userText: '继续',
        beforeMessageId: 'assistant-placeholder',
        systemPrompt: '你是 TERN 本地助手。',
        retrievalTopK: 3
      })
      const text = wireText(built.messages)
      assert(built.stats.factsCount >= 1, '应提取出至少一条历史要点')
      assert(/TERN-42/.test(text), '提取式要点应保留早期项目代号')
      assert(/8686/.test(text), '提取式要点应保留早期端口')
      return JSON.stringify({ facts: built.stats.factsCount, retrieved: built.stats.retrievedMessages })
    })
  )

  checks.push(
    run('summary-plan-and-apply', () => {
      const messages: ChatMessage[] = [
        { id: 'summary-early', role: 'user', content: 'EARLY-SUMMARY-MARKER 项目代号 TERN-99，端口 9999。', createdAt: Date.now() - 900_000 },
        ...filler(80, 900),
        { id: 'current-summary', role: 'user', content: '继续', createdAt: Date.now() }
      ]
      const convo = conversation(messages)
      const plan = planSummary(convo, 'assistant-placeholder', null, 8192, true)
      assert(plan, '8K 长历史应产生摘要计划')
      assert(plan!.messages.length > 0 && plan!.messages.length <= 12, '摘要批次应受 12 条上限约束')
      assert(planSummary(convo, 'assistant-placeholder', null, 4096, true) === null, '4K 不应触发摘要')
      const summary = 'SUMMARY-FACT：项目代号 TERN-99，端口 9999。'
      const built = buildContext(convo, {
        contextLength: 8192,
        userText: '继续',
        beforeMessageId: 'assistant-placeholder',
        systemPrompt: 'STABLE-PERSONA',
        summary,
        summaryCoversUntilId: plan!.coversUntilMessageId,
        retrievalTopK: 0
      })
      const text = wireText(built.messages)
      assert(built.stats.summaryApplied, '摘要应被应用')
      assert(text.includes('SUMMARY-FACT'), '摘要应进入稳定 system')
      assert(!text.includes('EARLY-SUMMARY-MARKER'), '被摘要覆盖的消息不应再逐字发送')
      return JSON.stringify({ batch: plan!.messages.length, covers: plan!.coversUntilMessageId, summaryApplied: built.stats.summaryApplied })
    })
  )

  checks.push(
    run('image-eviction', () => {
      const messages: ChatMessage[] = []
      for (let i = 0; i < 6; i++) {
        messages.push({
          id: `img-${i}`,
          role: 'user',
          content: `这是第 ${i} 张图`,
          images: [`data:image/png;base64,AAAA${i}`],
          createdAt: Date.now() - (6 - i) * 10_000
        })
        messages.push({ id: `img-${i}-a`, role: 'assistant', content: '看到了。', createdAt: Date.now() - (6 - i) * 10_000 + 1000 })
      }
      messages.push({ id: 'current-img', role: 'user', content: '最后一张图是什么？', createdAt: Date.now() })
      const built = buildContext(conversation(messages), {
        contextLength: 4096,
        userText: '最后一张图是什么？',
        beforeMessageId: 'assistant-placeholder',
        systemPrompt: '你是视觉助手。',
        maxImageMessages: 1,
        retrievalTopK: 0
      })
      assert(built.stats.evictedImages >= 5, `应淘汰至少 5 张旧图，实际 ${built.stats.evictedImages}`)
      assert(built.stats.imageTokens <= 1024, `保留图片 token 应 <= 1024，实际 ${built.stats.imageTokens}`)
      return JSON.stringify({ evicted: built.stats.evictedImages, imageTokens: built.stats.imageTokens })
    })
  )

  checks.push(
    run('hard-clamp-huge-message', () => {
      const huge = '长文本测试。'.repeat(8000)
      const built = buildContext(
        conversation([
          { id: 'older', role: 'user', content: '旧消息', createdAt: Date.now() - 1000 },
          { id: 'current', role: 'user', content: huge, createdAt: Date.now() }
        ]),
        {
          contextLength: 2048,
          userText: '长文本测试',
          beforeMessageId: 'assistant-placeholder',
          systemPrompt: '你是 TERN 本地助手。',
          retrievalTopK: 2
        }
      )
      const total = estimateWireMessagesTokens(built.messages)
      assert(total <= built.stats.budget, `estimated ${total} > budget ${built.stats.budget}`)
      assert(built.stats.clamped, '超长消息应触发硬裁剪')
      return JSON.stringify({ budget: built.stats.budget, estimated: total, clamped: built.stats.clamped })
    })
  )

  checks.push(
    run('agent-reserve', () => {
      const built = buildContext(conversation(filler(20, 200).concat([{ id: 'current', role: 'user', content: '继续', createdAt: Date.now() }])), {
        contextLength: 4096,
        reserveTokens: 1200,
        userText: '继续',
        beforeMessageId: 'assistant-placeholder',
        systemPrompt: '你是 TERN 智能体。',
        agentMode: true,
        retrievalTopK: 2
      })
      const total = estimateWireMessagesTokens(built.messages)
      assert(total <= built.stats.budget, `estimated ${total} > budget ${built.stats.budget}`)
      assert(built.stats.budget > 0, '智能体预算应大于 0')
      return JSON.stringify({ budget: built.stats.budget, estimated: total })
    })
  )

  return { ok: checks.every((c) => c.ok), checks }
}
