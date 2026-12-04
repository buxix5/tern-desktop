/**
 * 角色卡（SillyTavern V2/V3）：PNG tEXt 内嵌 JSON / 纯 JSON 导入导出。
 *
 * 存储：userData/characters/<id>.json（保留完整原始卡 JSON，导出时原样写回）
 * 绑定：Conversation.characterId → 发送时把角色人设 + 触发的世界书条目拼进系统提示。
 *
 * 未实现（后续）：CHARX（zip 资源包）读写、PNG 导出时的图像重嵌。
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import type { CharacterCard, LoreEntry } from '../../shared/types'

export type { CharacterCard, LoreEntry }

function root(): string {
  return path.join(app.getPath('userData'), 'characters')
}

function ensureRoot(): void {
  fs.mkdirSync(root(), { recursive: true })
}

/** 从 PNG 里读 tEXt 块的 base64 JSON（chara / ccv3） */
export function readPngCard(buf: Buffer): Record<string, unknown> | null {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return null
  let pos = 8
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const dataStart = pos + 8
    if (dataStart + len > buf.length) break
    if (type === 'tEXt' || type === 'iTXt') {
      const chunk = buf.subarray(dataStart, dataStart + len)
      const zero = chunk.indexOf(0)
      if (zero > 0) {
        const keyword = chunk.toString('latin1', 0, zero).toLowerCase()
        if (keyword === 'chara' || keyword === 'ccv3') {
          let text: string
          if (type === 'tEXt') {
            text = chunk.toString('latin1', zero + 1)
          } else {
            // iTXt: keyword\0 compressionFlag compressionMethod languageTag\0 translatedKeyword\0 text
            const rest = chunk.subarray(zero + 1)
            const compFlag = rest[0]
            let p = 3
            const l1 = rest.indexOf(0, p)
            p = l1 + 1
            const l2 = rest.indexOf(0, p)
            p = l2 + 1
            text = rest.subarray(p).toString('utf-8')
            if (compFlag === 1) continue // 压缩的罕见，跳过
          }
          try {
            const decoded = Buffer.from(text, 'base64').toString('utf-8')
            return JSON.parse(decoded) as Record<string, unknown>
          } catch {
            try {
              return JSON.parse(text) as Record<string, unknown>
            } catch {
              /* 继续找下一个块 */
            }
          }
        }
      }
    }
    pos = dataStart + len + 4 // 跳过 CRC
  }
  return null
}

interface V2Data {
  name?: string
  description?: string
  personality?: string
  scenario?: string
  first_mes?: string
  alternate_greetings?: string[]
  mes_example?: string
  system_prompt?: string
  post_history_instructions?: string
  creator_notes?: string
  tags?: string[]
  character_book?: {
    entries?: {
      keys?: string[]
      content?: string
      enabled?: boolean
      constant?: boolean
      selective?: boolean
    }[]
  }
}

/** 把 V2/V3 卡 JSON 归一化 */
export function normalizeCard(json: Record<string, unknown>, sourceName?: string): CharacterCard {
  const d = ((json.data ?? json) as V2Data) ?? {}
  const book = d.character_book
  const lore: LoreEntry[] = (book?.entries ?? []).map((e) => ({
    keys: (e.keys ?? []).map((k) => String(k).toLowerCase()),
    content: e.content ?? '',
    enabled: e.enabled !== false,
    constant: !!e.constant
  }))
  return {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: d.name?.trim() || path.basename(sourceName ?? 'character').replace(/\.[^.]+$/, ''),
    description: d.description ?? '',
    personality: d.personality ?? '',
    scenario: d.scenario ?? '',
    firstMes: d.first_mes ?? '',
    alternateGreetings: d.alternate_greetings ?? [],
    mesExample: d.mes_example ?? '',
    systemPrompt: d.system_prompt ?? '',
    postHistoryInstructions: d.post_history_instructions ?? '',
    creatorNotes: d.creator_notes,
    tags: d.tags ?? [],
    lore: lore.filter((l) => l.content.trim()),
    raw: json,
    sourceName,
    importedAt: Date.now()
  }
}

/** 导入：自动识别 PNG(内嵌卡) / JSON */
export function importCard(filePath: string): CharacterCard {
  const buf = fs.readFileSync(filePath)
  const ext = path.extname(filePath).toLowerCase()
  let json: Record<string, unknown> | null = null
  if (ext === '.png') {
    json = readPngCard(buf)
    if (!json) throw new Error('PNG 里没有角色卡数据（缺 chara/ccv3 块）')
  } else if (ext === '.json') {
    json = JSON.parse(buf.toString('utf-8')) as Record<string, unknown>
  } else if (ext === '.charx') {
    throw new Error('CHARX 暂不支持，请导出为 PNG 或 JSON 卡')
  } else {
    throw new Error('只支持 PNG / JSON 角色卡')
  }
  const card = normalizeCard(json, path.basename(filePath))
  ensureRoot()
  fs.writeFileSync(path.join(root(), `${card.id}.json`), JSON.stringify(card, null, 1), 'utf-8')
  return card
}

export function listCards(): CharacterCard[] {
  ensureRoot()
  const out: CharacterCard[] = []
  for (const f of fs.readdirSync(root())) {
    if (!f.endsWith('.json')) continue
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(root(), f), 'utf-8')) as CharacterCard)
    } catch {
      /* 跳过损坏文件 */
    }
  }
  return out.sort((a, b) => b.importedAt - a.importedAt)
}

export function getCard(id: string): CharacterCard | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(root(), `${id}.json`), 'utf-8')) as CharacterCard
  } catch {
    return null
  }
}

export function removeCard(id: string): void {
  try {
    fs.rmSync(path.join(root(), `${id}.json`), { force: true })
  } catch {
    /* 忽略 */
  }
}

/** 导出为 JSON 卡（原样 raw，保持保真） */
export function exportCardJson(id: string, destPath: string): void {
  const card = getCard(id)
  if (!card) throw new Error('角色卡不存在')
  fs.writeFileSync(destPath, JSON.stringify(card.raw, null, 2), 'utf-8')
}

/**
 * 组装角色系统提示：
 *  人设 + 场景 + 示例对话 + 系统提示 +（按用户消息关键词）触发的世界书
 * 与安卓版 character/CardPrompt.kt 的语义一致：世界书只在命中关键词时注入，常驻条目始终注入。
 */
export function buildCharacterPrompt(card: CharacterCard, userMessage: string): string {
  return [buildCharacterStable(card), buildCharacterLore(card, userMessage), buildCharacterPostHistory(card)]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * 稳定人设：与具体用户消息无关，虚拟上下文把它放在最前面的 system，
 * 不随每轮触发词变化，便于复用 KV 前缀缓存。
 */
export function buildCharacterStable(card: CharacterCard): string {
  const parts: string[] = []
  const name = card.name
  parts.push(`你现在扮演「${name}」。始终保持该角色的性格、语气与背景设定，不要跳出角色。`)
  if (card.description.trim()) parts.push(`## 角色设定\n${card.description.trim()}`)
  if (card.personality.trim()) parts.push(`## 性格\n${card.personality.trim()}`)
  if (card.scenario.trim()) parts.push(`## 场景\n${card.scenario.trim()}`)
  if (card.mesExample.trim()) parts.push(`## 对话示例\n${card.mesExample.trim()}`)
  if (card.systemPrompt.trim()) parts.push(card.systemPrompt.trim())
  return parts.join('\n\n')
}

/** 对话历史之后、当前问题之前的角色指令（原 post_history_instructions）。 */
export function buildCharacterPostHistory(card: CharacterCard): string {
  return card.postHistoryInstructions.trim()
}

/** 动态世界书：只包含本轮触发/常驻条目，放在请求尾部。 */
export function buildCharacterLore(card: CharacterCard, userMessage: string): string {
  const text = userMessage.toLowerCase()
  const triggered = card.lore.filter(
    (l) => l.enabled !== false && (l.constant || l.keys.some((k) => k && text.includes(k)))
  )
  if (!triggered.length) return ''
  return `## 世界书\n${triggered.map((l) => `- ${l.content.trim()}`).join('\n')}`
}
