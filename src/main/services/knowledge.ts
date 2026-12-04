/**
 * 本地知识库（RAG）：文档 → 分块 → embedding → 余弦检索。
 *
 * 存储：userData/knowledge/
 *   docs/<id>.<ext>      原始文档（复制进来，便于重建索引）
 *   index.json           分块文本 + 向量（Float32 定量为 number[]，规模到几千块没问题）
 *
 * 与安卓版的差异：桌面版不做 PDF 解析（后续可用 pdf-parse 补），
 * 检索用纯 JS 余弦（避免 sqlite-vec 等原生模块），几千块规模足够快。
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { cosine, embed } from './embedding'

export interface KbChunk {
  text: string
  vec?: number[]
}

export interface KbDoc {
  id: string
  name: string
  sizeBytes: number
  addedAt: number
  chunks: KbChunk[]
  indexed: boolean
}

export interface Retrieved {
  docName: string
  text: string
  score: number
}

interface IndexFile {
  version: 1
  docs: KbDoc[]
}

const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.json', '.csv', '.log', '.html', '.htm', '.xml', '.yaml', '.yml', '.ini', '.srt', '.tsv'])

function root(): string {
  return path.join(app.getPath('userData'), 'knowledge')
}
function docsDir(): string {
  return path.join(root(), 'docs')
}
function indexPath(): string {
  return path.join(root(), 'index.json')
}

let cache: IndexFile | null = null
const listeners = new Set<() => void>()

export function onKbChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function notify(): void {
  for (const l of listeners) l()
}

function loadIndex(): IndexFile {
  if (cache) return cache
  fs.mkdirSync(docsDir(), { recursive: true })
  try {
    cache = JSON.parse(fs.readFileSync(indexPath(), 'utf-8')) as IndexFile
    if (!Array.isArray(cache.docs)) cache = { version: 1, docs: [] }
  } catch {
    cache = { version: 1, docs: [] }
  }
  return cache
}

function saveIndex(): void {
  const idx = loadIndex()
  fs.mkdirSync(root(), { recursive: true })
  const tmp = indexPath() + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(idx), 'utf-8')
  fs.renameSync(tmp, indexPath())
  notify()
}

/** 按段落/句子分块，带重叠，目标 ~700 字/块 */
export function chunkText(text: string, target = 700, overlap = 120): string[] {
  if (!Number.isInteger(target) || target <= 0) throw new RangeError('分块长度必须是正整数')
  const overlapSize = Number.isFinite(overlap) ? Math.min(target - 1, Math.max(0, Math.floor(overlap))) : 0
  const clean = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!clean) return []
  const paras = clean.split(/\n\n+/)
  const chunks: string[] = []
  let cur = ''
  for (const p of paras) {
    if ((cur ? `${cur}\n\n${p}` : p).length <= target) {
      cur = cur ? `${cur}\n\n${p}` : p
      continue
    }
    if (cur) chunks.push(cur)
    if (p.length <= target) {
      cur = p
      continue
    }
    // 优先按句切分，超长句按剩余容量持续切分，重叠也计入块长度。
    const sentences = p.split(/(?<=[。！？.!?])\s*/)
    cur = ''
    for (const s of sentences) {
      if (cur.length + s.length > target && cur) {
        chunks.push(cur)
        cur = overlapSize ? cur.slice(-overlapSize) : ''
      }
      let remaining = s
      while (cur.length + remaining.length > target) {
        const capacity = target - cur.length
        const chunk = cur + remaining.slice(0, capacity)
        chunks.push(chunk)
        cur = overlapSize ? chunk.slice(-overlapSize) : ''
        remaining = remaining.slice(capacity)
      }
      cur += remaining
    }
  }
  if (cur) chunks.push(cur)
  return chunks.filter((c) => c.trim().length > 0)
}

function decodeText(buf: Buffer): string {
  // BOM / UTF-8 优先，失败回落 GB18030（中文文本常见）
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf-8')
  }
  const utf8 = buf.toString('utf-8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    const dec = new TextDecoder('gb18030')
    return dec.decode(buf)
  } catch {
    return utf8
  }
}

export function listDocs(): KbDoc[] {
  return loadIndex().docs.map((d) => ({ ...d, chunks: d.chunks.map((c) => ({ text: c.text })) }))
}

export function isSupportedText(file: string): boolean {
  return TEXT_EXT.has(path.extname(file).toLowerCase())
}

/** 导入一个文本文件到知识库（复制原文件 + 分块） */
export function addFile(srcPath: string): KbDoc {
  if (!isSupportedText(srcPath)) throw new Error('暂只支持文本类文档（txt/md/json/csv/html 等）')
  const buf = fs.readFileSync(srcPath)
  if (buf.length > 20 * 1024 * 1024) throw new Error('文档超过 20 MB')
  return addText(path.basename(srcPath), decodeText(buf), buf.length)
}

/** 粘贴文本 */
export function addText(name: string, content: string, sizeBytes?: number): KbDoc {
  const idx = loadIndex()
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const safeName = (name || 'paste.txt').replace(/[\\/:*?"<>|]/g, '_')
  fs.mkdirSync(docsDir(), { recursive: true })
  fs.writeFileSync(path.join(docsDir(), `${id}-${safeName}`), content, 'utf-8')
  const doc: KbDoc = {
    id,
    name: safeName,
    sizeBytes: sizeBytes ?? Buffer.byteLength(content),
    addedAt: Date.now(),
    chunks: chunkText(content).map((text) => ({ text })),
    indexed: false
  }
  idx.docs.push(doc)
  saveIndex()
  return doc
}

export function removeDoc(id: string): void {
  const idx = loadIndex()
  const doc = idx.docs.find((d) => d.id === id)
  idx.docs = idx.docs.filter((d) => d.id !== id)
  if (doc) {
    try {
      for (const f of fs.readdirSync(docsDir())) {
        if (f.startsWith(doc.id)) fs.rmSync(path.join(docsDir(), f), { force: true })
      }
    } catch {
      /* 文件可能已删 */
    }
  }
  saveIndex()
}

export interface IndexProgress {
  done: number
  total: number
  docName: string
}

/** 为所有未索引的分块生成向量 */
export async function indexAll(onProgress?: (p: IndexProgress) => void): Promise<{ docs: number; chunks: number }> {
  const idx = loadIndex()
  let totalChunks = 0
  const pending: { doc: KbDoc; chunk: KbChunk }[] = []
  for (const doc of idx.docs) {
    for (const chunk of doc.chunks) {
      if (!chunk.vec?.length) pending.push({ doc, chunk })
    }
    if (doc.chunks.length) totalChunks += doc.chunks.length
  }
  // 按文档分批
  let done = 0
  const byDoc = new Map<KbDoc, KbChunk[]>()
  for (const { doc, chunk } of pending) {
    const arr = byDoc.get(doc) ?? []
    arr.push(chunk)
    byDoc.set(doc, arr)
  }
  for (const [doc, chunks] of byDoc) {
    // 每文档内部分批嵌入
    const texts = chunks.map((c) => c.text)
    const vecs = await embed(texts, 'doc')
    chunks.forEach((c, i) => {
      c.vec = vecs[i]
    })
    doc.indexed = doc.chunks.every((c) => !!c.vec?.length)
    done += chunks.length
    onProgress?.({ done, total: pending.length, docName: doc.name })
    saveIndex() // 增量保存，长任务中断也不丢进度
  }
  saveIndex()
  return { docs: idx.docs.length, chunks: totalChunks }
}

/** 是否已有可检索内容 */
export function hasIndex(): boolean {
  return loadIndex().docs.some((d) => d.chunks.some((c) => c.vec?.length))
}

/** 中文友好分词：拉丁词 + 中文二元组（无需词典，检索够用） */
export function tokens(text: string): Set<string> {
  const out = new Set<string>()
  const lower = text.toLowerCase()
  for (const m of lower.matchAll(/[a-z0-9_]{2,}/g)) out.add(m[0])
  const cjk = lower.replace(/[^一-鿿]/g, ' ')
  for (const seg of cjk.split(/\s+/)) {
    for (let i = 0; i + 2 <= seg.length; i++) out.add(seg.slice(i, i + 2))
  }
  return out
}

/** 关键词覆盖率：查询里的词元有多少出现在块里 */
function keywordScore(queryTokens: Set<string>, text: string): number {
  if (queryTokens.size === 0) return 0
  const chunkTokens = tokens(text)
  let hit = 0
  for (const t of queryTokens) if (chunkTokens.has(t)) hit++
  return hit / queryTokens.size
}

/**
 * 检索：语义（余弦）+ 关键词混合打分。
 * 语义分数在长块/短查询时会被稀释，关键词覆盖率能补上（沿用安卓版 的「关键词 + 向量」双路思路）。
 */
export async function retrieve(query: string, topK = 4, minScore = 0.22): Promise<Retrieved[]> {
  const idx = loadIndex()
  const qvec = (await embed([query], 'query'))[0]
  if (!qvec?.length) return []
  const qt = tokens(query)
  const hits: Retrieved[] = []
  for (const doc of idx.docs) {
    for (const chunk of doc.chunks) {
      if (!chunk.vec?.length) continue
      const cos = cosine(qvec, chunk.vec)
      const kw = keywordScore(qt, chunk.text)
      const score = cos + 0.25 * kw
      if (score >= minScore) hits.push({ docName: doc.name, text: chunk.text, score })
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, topK)
}

/** 组装注入到系统提示的知识上下文 */
export async function buildKbContext(query: string, topK = 4): Promise<string | null> {
  if (!hasIndex()) return null
  let hits: Retrieved[] = []
  try {
    hits = await retrieve(query, topK)
  } catch {
    return null // embedding 服务不可用时不阻塞对话
  }
  if (!hits.length) return null
  const body = hits
    .map((h, i) => `[${i + 1}] (${h.docName})\n${h.text}`)
    .join('\n\n')
  return `以下是知识库中与问题相关的摘录，回答时优先依据这些内容，并在用到时标注来源编号：\n\n${body}`
}
