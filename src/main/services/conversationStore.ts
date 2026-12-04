/**
 * 会话持久化（移植自安卓版 `data/ConversationRepository.kt` 的设计）：
 *  - 一对话一 JSON 文件 + index.json 摘要索引 + order.json 手工排序
 *  - 原子写入（先写 .tmp 再 rename），崩溃不会损坏历史
 *  - 回收站：删除的对话移到 conversations-trash/，30 天后清理
 *  - 消息多版本：assistant 消息保留 versions[] + activeVersion（编辑/重新生成不丢旧答案）
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'

import type { ChatMessage, Conversation, ConversationContext, ConversationSummary } from '../../shared/types'

export type { ChatMessage, Conversation, ConversationContext, ConversationSummary }

const TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function isSafeId(id: string): boolean {
  return /^[a-z0-9-]{6,64}$/i.test(id)
}

function atomicWrite(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, data, 'utf-8')
  fs.renameSync(tmp, file)
}

class ConversationStore {
  private dir = ''
  private trashDir = ''
  private summaries: ConversationSummary[] = []
  private order: string[] = []

  init(): void {
    const root = path.join(app.getPath('userData'), 'conversations')
    this.dir = root
    this.trashDir = path.join(path.dirname(root), 'conversations-trash')
    fs.mkdirSync(this.dir, { recursive: true })
    this.loadIndex()
    this.cleanTrash()
  }

  private indexPath(): string {
    return path.join(this.dir, 'index.json')
  }
  private orderPath(): string {
    return path.join(this.dir, 'order.json')
  }
  private fileOf(id: string): string {
    return path.join(this.dir, `${id}.json`)
  }
  private trashFileOf(id: string): string {
    return path.join(this.trashDir, `${id}.json`)
  }
  private contextFileOf(id: string): string {
    return path.join(this.dir, `${id}.context.json`)
  }
  private contextTrashFileOf(id: string): string {
    return path.join(this.trashDir, `${id}.context.json`)
  }

  private loadIndex(): void {
    try {
      const arr = JSON.parse(fs.readFileSync(this.indexPath(), 'utf-8')) as ConversationSummary[]
      this.summaries = arr.filter((s) => isSafeId(s.id) && fs.existsSync(this.fileOf(s.id)))
    } catch {
      this.rebuildIndex()
    }
    try {
      this.order = JSON.parse(fs.readFileSync(this.orderPath(), 'utf-8')) as string[]
    } catch {
      this.order = []
    }
  }

  private rebuildIndex(): void {
    const out: ConversationSummary[] = []
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json') || f === 'index.json' || f === 'order.json') continue
      try {
        const c = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf-8')) as Conversation
        out.push({
          id: c.id,
          title: c.title,
          updatedAt: c.updatedAt,
          pinned: c.pinned,
          messageCount: c.messages?.length ?? 0
        })
      } catch {
        /* 跳过损坏文件 */
      }
    }
    this.summaries = out
    this.saveIndex()
  }

  private saveIndex(): void {
    atomicWrite(this.indexPath(), JSON.stringify(this.summaries))
  }

  /** 回收站超过 30 天的条目清理 */
  private cleanTrash(): void {
    try {
      if (!fs.existsSync(this.trashDir)) return
      const now = Date.now()
      for (const f of fs.readdirSync(this.trashDir)) {
        const p = path.join(this.trashDir, f)
        if (now - fs.statSync(p).mtimeMs > TRASH_TTL_MS) fs.rmSync(p, { force: true })
      }
    } catch {
      /* 忽略 */
    }
  }

  /** 列表（置顶优先，其次手工顺序，再按更新时间） */
  list(): ConversationSummary[] {
    const rank = (s: ConversationSummary): number => {
      const i = this.order.indexOf(s.id)
      return i < 0 ? Number.MAX_SAFE_INTEGER : i
    }
    return [...this.summaries].sort((a, b) => {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1
      const ra = rank(a)
      const rb = rank(b)
      if (ra !== rb) return ra - rb
      return b.updatedAt - a.updatedAt
    })
  }

  load(id: string): Conversation | null {
    if (!isSafeId(id)) return null
    try {
      return JSON.parse(fs.readFileSync(this.fileOf(id), 'utf-8')) as Conversation
    } catch {
      return null
    }
  }

  loadContext(id: string): ConversationContext | null {
    if (!isSafeId(id)) return null
    try {
      const raw = JSON.parse(fs.readFileSync(this.contextFileOf(id), 'utf-8')) as ConversationContext
      if (!raw || typeof raw.summary !== 'string' || !raw.coversUntilMessageId) return null
      return raw
    } catch {
      return null
    }
  }

  saveContext(id: string, context: ConversationContext): ConversationContext {
    if (!isSafeId(id)) throw new Error('无效会话 id')
    atomicWrite(this.contextFileOf(id), JSON.stringify(context, null, 2))
    return context
  }

  create(opts?: { title?: string; modelFile?: string; systemPrompt?: string }): Conversation {
    const now = Date.now()
    const c: Conversation = {
      id: newId(),
      title: opts?.title ?? '新对话',
      createdAt: now,
      updatedAt: now,
      modelFile: opts?.modelFile,
      systemPrompt: opts?.systemPrompt,
      messages: []
    }
    this.save(c)
    return c
  }

  save(c: Conversation): Conversation {
    if (!isSafeId(c.id)) throw new Error('无效会话 id')
    c.updatedAt = Date.now()
    atomicWrite(this.fileOf(c.id), JSON.stringify(c, null, 1))
    const summary: ConversationSummary = {
      id: c.id,
      title: c.title,
      updatedAt: c.updatedAt,
      pinned: c.pinned,
      messageCount: c.messages.length
    }
    this.summaries = [...this.summaries.filter((s) => s.id !== c.id), summary]
    this.saveIndex()
    return c
  }

  rename(id: string, title: string): Conversation | null {
    const c = this.load(id)
    if (!c) return null
    c.title = title.trim() || c.title
    c.titled = true
    return this.save(c)
  }

  setPinned(id: string, pinned: boolean): Conversation | null {
    const c = this.load(id)
    if (!c) return null
    c.pinned = pinned
    return this.save(c)
  }

  /** 删除 = 移入回收站 */
  remove(id: string): void {
    if (!isSafeId(id)) return
    fs.mkdirSync(this.trashDir, { recursive: true })
    try {
      fs.renameSync(this.fileOf(id), this.trashFileOf(id))
    } catch {
      /* 文件不存在 */
    }
    try {
      if (fs.existsSync(this.contextFileOf(id))) {
        fs.renameSync(this.contextFileOf(id), this.contextTrashFileOf(id))
      }
    } catch {
      /* 摘要文件可能不存在 */
    }
    this.summaries = this.summaries.filter((s) => s.id !== id)
    this.saveIndex()
  }

  restore(id: string): Conversation | null {
    if (!isSafeId(id)) return null
    try {
      fs.renameSync(this.trashFileOf(id), this.fileOf(id))
    } catch {
      return null
    }
    try {
      if (fs.existsSync(this.contextTrashFileOf(id))) {
        fs.renameSync(this.contextTrashFileOf(id), this.contextFileOf(id))
      }
    } catch {
      /* 摘要恢复失败不影响会话 */
    }
    const c = this.load(id)
    if (c) this.save(c)
    return c
  }

  trash(): ConversationSummary[] {
    const out: ConversationSummary[] = []
    try {
      if (!fs.existsSync(this.trashDir)) return out
      for (const f of fs.readdirSync(this.trashDir)) {
        if (!f.endsWith('.json') || f.endsWith('.context.json')) continue
        try {
          const c = JSON.parse(fs.readFileSync(path.join(this.trashDir, f), 'utf-8')) as Conversation
          out.push({ id: c.id, title: c.title, updatedAt: c.updatedAt, messageCount: c.messages?.length ?? 0 })
        } catch {
          /* 跳过 */
        }
      }
    } catch {
      /* 忽略 */
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** 自动标题：取首条用户消息前 24 字符 */
  autoTitle(c: Conversation): void {
    if (c.titled) return
    const first = c.messages.find((m) => m.role === 'user')
    if (first) {
      const t = first.content.replace(/\s+/g, ' ').trim()
      c.title = t.length > 24 ? `${t.slice(0, 24)}…` : t || c.title
    }
  }

  /** 全文搜索（标题 + 消息内容） */
  search(q: string): ConversationSummary[] {
    const needle = q.trim().toLowerCase()
    if (!needle) return this.list()
    const hits: ConversationSummary[] = []
    for (const s of this.summaries) {
      const c = this.load(s.id)
      if (!c) continue
      const inTitle = c.title.toLowerCase().includes(needle)
      const inMsg = c.messages.some((m) => m.content.toLowerCase().includes(needle))
      if (inTitle || inMsg) hits.push(s)
    }
    return hits
  }
}

export const conversations = new ConversationStore()
export { newId }
