/**
 * 模型市场（Hugging Face / hf-mirror / ModelScope）搜索与详情。
 *
 * 纯 Node 实现：只依赖全局 fetch，不依赖 electron，便于脚本/单测复用。
 * - 搜索：30 条/页，10 分钟内存缓存，20 秒超时，无需 API Key。
 * - auto：并发查询 hf-mirror + ModelScope，单源失败不影响另一源。
 * - 详情：只列出 .gguf；合并 split 分片、标记 mmproj、排除 LoRA/adapter。
 */
import type {
  MarketSearchOptions,
  MarketSort,
  MarketSource,
  MarketSourceChoice,
  ModelMarketDetail,
  ModelMarketFile,
  ModelMarketFilePart,
  ModelMarketItem
} from '../../shared/types'

const HF_OFFICIAL = 'https://huggingface.co'
const HF_MIRROR = 'https://hf-mirror.com'
const MODELSCOPE = 'https://modelscope.cn'

const PAGE_SIZE = 30
const REQUEST_TIMEOUT_MS = 20_000
const CACHE_TTL_MS = 10 * 60 * 1000
const CACHE_MAX_ENTRIES = 120

/** HTTP 错误（带状态码，便于把 gated/private/404 翻译成明确提示） */
class MarketHttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'MarketHttpError'
    this.status = status
  }
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function asIdentifier(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return undefined
}

function asNumber(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

function asPositiveNumber(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

function baseName(p: string): string {
  const idx = p.lastIndexOf('/')
  return idx >= 0 ? p.slice(idx + 1) : p
}

function dirName(p: string): string {
  const idx = p.lastIndexOf('/')
  return idx >= 0 ? p.slice(0, idx) : ''
}

function encodeRepoId(id: string): string {
  return id
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

function encodeFilePath(p: string): string {
  return p
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/')
}

function hfBase(source: MarketSource): string {
  return source === 'hf-mirror' ? HF_MIRROR : HF_OFFICIAL
}

function sourceLabel(source: MarketSource): string {
  return source === 'modelscope' ? 'ModelScope' : source === 'hf-mirror' ? 'hf-mirror' : 'Hugging Face'
}

/** 带 20s 超时的 JSON 请求；失败消息里带上服务名与 HTTP 状态 */
async function fetchJson(url: string, label: string): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { Accept: 'application/json' }
    })
  } catch (e) {
    const name = (e as Error)?.name
    const msg = (e as Error)?.message || String(e)
    if (name === 'TimeoutError' || /timeout|timed out/i.test(msg)) {
      throw new Error(`${label}超时（20 秒）`)
    }
    throw new Error(`${label}失败：${msg}`)
  }
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.text()).trim().slice(0, 300)
    } catch {
      /* 忽略错误响应体读取失败 */
    }
    if (detail) {
      try {
        const parsed = JSON.parse(detail) as unknown
        if (isRecord(parsed)) {
          const msg = asString(parsed.error) ?? asString(parsed.message) ?? asString(parsed.Message)
          if (msg) detail = msg
        }
      } catch {
        /* 非 JSON 错误体，保留原文 */
      }
    }
    throw new MarketHttpError(
      res.status,
      `${label}失败：HTTP ${res.status}${detail ? `（${detail}）` : ''}`
    )
  }
  try {
    return await res.json()
  } catch {
    throw new Error(`${label}失败：响应不是有效 JSON`)
  }
}

// ---------------------------------------------------------------------------
// 搜索缓存
// ---------------------------------------------------------------------------

interface SearchCacheEntry {
  at: number
  items: ModelMarketItem[]
}

const searchCache = new Map<string, SearchCacheEntry>()

function searchCacheKey(source: MarketSourceChoice, opts: MarketSearchOptions): string {
  return `${source}\u0000${(opts.query ?? '').trim().toLowerCase()}\u0000${opts.sort}\u0000${opts.page ?? 1}`
}

function getCachedSearch(key: string): ModelMarketItem[] | null {
  const hit = searchCache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at >= CACHE_TTL_MS) {
    searchCache.delete(key)
    return null
  }
  return hit.items
}

function putCachedSearch(key: string, items: ModelMarketItem[]): void {
  if (searchCache.size >= CACHE_MAX_ENTRIES) {
    const now = Date.now()
    for (const [k, v] of searchCache) {
      if (now - v.at >= CACHE_TTL_MS) searchCache.delete(k)
    }
    // 仍然过多时删最早的一批
    while (searchCache.size >= CACHE_MAX_ENTRIES) {
      const oldest = searchCache.keys().next().value
      if (oldest === undefined) break
      searchCache.delete(oldest)
    }
  }
  searchCache.set(key, { at: Date.now(), items })
}

// ---------------------------------------------------------------------------
// 搜索
// ---------------------------------------------------------------------------

function normalizeSort(sort: unknown): MarketSort {
  return sort === 'latest' ? 'latest' : 'hot'
}

function normalizeSource(source: unknown): MarketSourceChoice {
  return source === 'modelscope' || source === 'huggingface' || source === 'hf-mirror' || source === 'auto'
    ? source
    : 'auto'
}

export async function searchMarket(opts: MarketSearchOptions): Promise<ModelMarketItem[]> {
  const source = normalizeSource(opts?.source)
  const normalized: MarketSearchOptions = {
    source,
    query: typeof opts?.query === 'string' ? opts.query.trim() : '',
    sort: normalizeSort(opts?.sort),
    page: Math.max(1, Math.floor(Number(opts?.page) || 1))
  }
  const key = searchCacheKey(source, normalized)
  const cached = getCachedSearch(key)
  if (cached) return cached

  const items =
    source === 'auto' ? await searchAuto(normalized) : await searchSource(source, normalized)
  putCachedSearch(key, items)
  return items
}

/** 单源搜索（带缓存，供 auto 复用） */
async function searchSource(source: MarketSource, opts: MarketSearchOptions): Promise<ModelMarketItem[]> {
  const key = searchCacheKey(source, opts)
  const cached = getCachedSearch(key)
  if (cached) return cached

  const items =
    source === 'modelscope' ? await searchModelScope(opts) : await searchHuggingFace(source, opts)
  putCachedSearch(key, items)
  return items
}

async function searchAuto(opts: MarketSearchOptions): Promise<ModelMarketItem[]> {
  const settled = await Promise.allSettled([
    searchSource('hf-mirror', { ...opts, source: 'hf-mirror' }),
    searchSource('modelscope', { ...opts, source: 'modelscope' })
  ])

  const groups: ModelMarketItem[][] = []
  const errors: string[] = []
  for (const r of settled) {
    if (r.status === 'fulfilled') groups.push(r.value)
    else errors.push(r.reason instanceof Error ? r.reason.message : String(r.reason))
  }
  if (!groups.length) {
    throw new Error(`模型市场搜索失败：${errors.join('；') || '所有来源均不可用'}`)
  }

  // 不同来源交错排列，再按热度/时间统一排序
  const merged: ModelMarketItem[] = []
  const seen = new Set<string>()
  const max = Math.max(...groups.map((g) => g.length))
  for (let i = 0; i < max; i++) {
    for (const group of groups) {
      const item = group[i]
      if (!item) continue
      const key = `${item.source}:${item.id}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(item)
    }
  }
  return sortMarketItems(merged, opts.sort)
}

function sortMarketItems(items: ModelMarketItem[], sort: MarketSort): ModelMarketItem[] {
  const out = [...items]
  if (sort === 'latest') {
    out.sort((a, b) => timestampOf(b) - timestampOf(a))
  } else {
    out.sort((a, b) => b.downloads - a.downloads || b.likes - a.likes)
  }
  return out
}

function timestampOf(item: ModelMarketItem): number {
  const t = Date.parse(item.updatedAt || item.createdAt || '')
  return Number.isFinite(t) ? t : 0
}

// ---------------------------------------------------------------------------
// Hugging Face 搜索
// ---------------------------------------------------------------------------

interface HfModelInfo {
  id?: string
  modelId?: string
  author?: string
  downloads?: number
  likes?: number
  createdAt?: string
  created_at?: string
  lastModified?: string
  last_modified?: string
  tags?: unknown
  pipeline_tag?: string
  private?: boolean
  gated?: boolean | string
  description?: string
  cardData?: { description?: unknown }
  usedStorage?: number
  gguf?: { total?: number }
}

async function searchHuggingFace(
  source: MarketSource,
  opts: MarketSearchOptions
): Promise<ModelMarketItem[]> {
  const base = hfBase(source)
  const params = new URLSearchParams({
    filter: 'gguf',
    limit: String(PAGE_SIZE),
    sort: opts.sort === 'latest' ? 'createdAt' : 'downloads',
    direction: '-1'
  })
  if (opts.query) params.set('search', opts.query)

  const data = await fetchJson(`${base}/api/models?${params.toString()}`, `${sourceLabel(source)} 模型搜索`)
  if (!Array.isArray(data)) {
    if (isRecord(data)) {
      const err = asString(data.error) ?? asString(data.message)
      if (err) throw new Error(`${sourceLabel(source)} 模型搜索失败：${err}`)
    }
    throw new Error(`${sourceLabel(source)} 模型搜索失败：响应格式异常`)
  }

  return (data as HfModelInfo[])
    .map((raw) => mapHfItem(source, raw))
    .filter((item) => item.id)
}

function mapHfItem(source: MarketSource, raw: HfModelInfo): ModelMarketItem {
  const id = asString(raw.id) ?? asString(raw.modelId) ?? ''
  const parts = id.split('/')
  const fallbackAuthor = parts.length > 1 ? parts[0] : ''
  const fallbackName = parts.length > 1 ? parts.slice(1).join('/') : id || '未知模型'
  const tags = normalizeTags(raw.tags)
  const pipeline = asString(raw.pipeline_tag)
  if (pipeline && !tags.includes(pipeline)) tags.push(pipeline)

  return {
    id,
    name: fallbackName,
    // 市场里的 owner 以仓库 ID 前半段为准；只有 ID 不含 / 时才用 API 的 author
    author: fallbackAuthor || asString(raw.author) || '',
    source,
    downloads: asNumber(raw.downloads),
    likes: asNumber(raw.likes),
    updatedAt:
      asString(raw.lastModified) ??
      asString(raw.last_modified) ??
      asString(raw.createdAt) ??
      asString(raw.created_at) ??
      '',
    createdAt:
      asString(raw.createdAt) ??
      asString(raw.created_at) ??
      asString(raw.lastModified) ??
      asString(raw.last_modified) ??
      '',
    tags,
    description:
      asString(raw.description) ??
      (isRecord(raw.cardData) ? asString(raw.cardData.description) : undefined),
    sizeBytes: asPositiveNumber(raw.usedStorage) ?? asPositiveNumber(raw.gguf?.total)
  }
}

function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const out: string[] = []
  for (const tag of tags) {
    if (typeof tag === 'string' && tag.trim()) {
      out.push(tag.trim())
    } else if (Array.isArray(tag) && typeof tag[0] === 'string') {
      out.push(tag[0])
    } else if (isRecord(tag)) {
      const name = asString(tag.name) ?? asString(tag.label)
      if (name) out.push(name)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// ModelScope 搜索
// ---------------------------------------------------------------------------

interface MsModelInfo {
  id?: string | number
  model_id?: string
  modelId?: string
  path?: string
  name?: string
  display_name?: string
  displayName?: string
  owner?: string
  author?: string
  namespace?: string
  downloads?: number
  likes?: number
  stars?: number
  favorites?: number
  created_at?: string
  last_modified?: string
  tags?: unknown
  description?: string
  file_size?: number
  fileSize?: number
  private?: boolean
  gated?: boolean | string
}

async function searchModelScope(opts: MarketSearchOptions): Promise<ModelMarketItem[]> {
  const q = opts.query.trim()
  const params = new URLSearchParams({
    page_size: String(PAGE_SIZE),
    page_number: String(opts.page ?? 1),
    sort: opts.sort === 'latest' ? 'last_modified' : 'downloads',
    search: q ? `${q} GGUF` : 'GGUF'
  })

  const data = await fetchJson(
    `${MODELSCOPE}/openapi/v1/models?${params.toString()}`,
    'ModelScope 模型搜索'
  )
  const models = extractMsModels(data)
  if (!models) {
    const msg = isRecord(data)
      ? asString(data.message) ?? asString(data.Message) ?? asString(data.error)
      : undefined
    throw new Error(`ModelScope 模型搜索失败：${msg ?? '响应格式异常'}`)
  }

  return models
    .filter((raw) => looksLikeGguf(raw))
    .map((raw) => mapMsItem(raw))
    .filter((item) => item.id)
}

function extractMsModels(data: unknown): MsModelInfo[] | null {
  if (!isRecord(data)) return null
  const ok = data.success ?? data.Success
  if (ok === false) return null
  const payload = isRecord(data.data) ? data.data : isRecord(data.Data) ? data.Data : data
  if (!isRecord(payload)) return null
  const list = payload.models ?? payload.Models
  if (Array.isArray(list)) return list as MsModelInfo[]
  const top = data.models ?? data.Models
  return Array.isArray(top) ? (top as MsModelInfo[]) : null
}

function looksLikeGguf(raw: MsModelInfo): boolean {
  const candidates = [
    raw.id,
    raw.model_id,
    raw.modelId,
    raw.path,
    raw.name,
    raw.display_name,
    raw.displayName
  ].filter((v): v is string => typeof v === 'string' && v.length > 0)
  const tags = normalizeTags(raw.tags)
  return tags.some((t) => /gguf/i.test(t)) || candidates.some((v) => /gguf/i.test(v))
}

function mapMsItem(raw: MsModelInfo): ModelMarketItem {
  const id =
    asString(raw.model_id) ??
    asString(raw.modelId) ??
    asString(raw.path) ??
    asIdentifier(raw.id) ??
    asString(raw.name) ??
    ''
  const parts = id.split('/')
  const fallbackAuthor = parts.length > 1 ? parts[0] : ''
  const fallbackName = parts.length > 1 ? parts.slice(1).join('/') : id || '未知模型'
  const name = asString(raw.display_name) ?? asString(raw.displayName) ?? asString(raw.name) ?? fallbackName

  return {
    id,
    name,
    author: asString(raw.author) ?? asString(raw.owner) ?? asString(raw.namespace) ?? fallbackAuthor,
    source: 'modelscope',
    downloads: asNumber(raw.downloads),
    likes: asNumber(raw.likes) || asNumber(raw.stars) || asNumber(raw.favorites),
    updatedAt: asString(raw.last_modified) ?? asString(raw.created_at) ?? '',
    createdAt: asString(raw.created_at) ?? asString(raw.last_modified) ?? '',
    tags: normalizeTags(raw.tags),
    description: asString(raw.description),
    sizeBytes: asPositiveNumber(raw.file_size) ?? asPositiveNumber(raw.fileSize)
  }
}

// ---------------------------------------------------------------------------
// 详情
// ---------------------------------------------------------------------------

interface RawMarketFile {
  path: string
  name: string
  size: number
}

interface SplitGroup {
  split: boolean
  base: string
  parts: { shard: number; raw: RawMarketFile }[]
}

interface HfTreeEntry {
  type?: string
  path?: string
  size?: number
  lfs?: { size?: number; oid?: string }
}

interface MsFileEntry {
  Name?: string
  name?: string
  Path?: string
  path?: string
  Size?: number | string
  size?: number | string
  Type?: string
  type?: string
}

export async function getMarketDetail(source: MarketSource, id: string): Promise<ModelMarketDetail> {
  const cleanId = typeof id === 'string' ? id.trim().replace(/^\/+|\/+$/g, '') : ''
  if (!cleanId) throw new Error('模型 ID 不能为空')

  if (source === 'modelscope') return getModelScopeDetail(cleanId)
  if (source !== 'huggingface' && source !== 'hf-mirror') {
    throw new Error(`不支持的模型来源：${String(source)}`)
  }
  return getHuggingFaceDetail(source, cleanId)
}

async function getHuggingFaceDetail(source: MarketSource, id: string): Promise<ModelMarketDetail> {
  const base = hfBase(source)
  const encodedId = encodeRepoId(id)
  const label = sourceLabel(source)

  const [treeResult, infoResult] = await Promise.allSettled([
    fetchJson(`${base}/api/models/${encodedId}/tree/main?recursive=true`, `${label} 文件列表`),
    fetchJson(`${base}/api/models/${encodedId}`, `${label} 模型信息`)
  ])

  if (treeResult.status === 'rejected') {
    throw mapHfAccessError(treeResult.reason, id)
  }

  const info = infoResult.status === 'fulfilled' && isRecord(infoResult.value)
    ? (infoResult.value as HfModelInfo)
    : null
  assertMarketAccess(info, id, 'Hugging Face')

  const allFiles = parseHfTree(treeResult.value)
  if (!allFiles.length) throw new Error('模型仓库为空（没有任何文件）')

  const grouped = groupGgufFiles(
    allFiles.filter((f) => /\.gguf$/i.test(f.path)),
    source,
    id
  )
  if (!grouped.files.length && !grouped.mmproj.length) {
    throw new Error('该仓库中没有可用的 GGUF 模型文件')
  }

  const meta = mapHfItem(source, info ?? { id })
  return {
    ...meta,
    id,
    files: grouped.files,
    mmproj: grouped.mmproj,
    htmlUrl: `${base}/${encodedId}`
  }
}

function assertMarketAccess(info: { private?: boolean; gated?: boolean | string } | null, id: string, label: string): void {
  if (!info) return
  if (info.private === true) {
    throw new Error(`该模型仓库为私有（private），无法查看文件：${id}`)
  }
  if (info.gated) {
    throw new Error(`该模型为 gated 模型，需先在 ${label} 页面接受许可后才能下载：${id}`)
  }
}

function mapHfAccessError(err: unknown, id: string): Error {
  if (err instanceof MarketHttpError) {
    if (err.status === 401 || err.status === 403) {
      return new Error(`仓库需要授权访问（gated/private），无法获取文件列表：${id}`)
    }
    if (err.status === 404) {
      return new Error(`模型仓库不存在或为私有（gated/private）：${id}`)
    }
    if (err.status === 429) {
      return new Error('请求过于频繁（HTTP 429），请稍后再试')
    }
  }
  return err instanceof Error ? err : new Error(String(err))
}

function parseHfTree(data: unknown): RawMarketFile[] {
  if (!Array.isArray(data)) {
    if (isRecord(data)) {
      const msg = asString(data.error) ?? asString(data.message)
      if (msg) throw new Error(`Hugging Face 文件列表失败：${msg}`)
    }
    throw new Error('Hugging Face 文件列表响应格式异常')
  }
  const out: RawMarketFile[] = []
  for (const item of data) {
    if (!isRecord(item)) continue
    const entry = item as HfTreeEntry
    if (typeof entry.type === 'string' && entry.type !== 'file') continue
    const filePath = asString(entry.path)
    if (!filePath) continue
    const lfsSize = isRecord(entry.lfs) ? asNumber(entry.lfs.size) : 0
    out.push({
      path: filePath,
      name: baseName(filePath),
      size: lfsSize || asNumber(entry.size)
    })
  }
  return out
}

async function getModelScopeDetail(id: string): Promise<ModelMarketDetail> {
  const encodedId = encodeRepoId(id)

  const [filesResult, infoResult] = await Promise.allSettled([
    listModelScopeFiles(encodedId),
    fetchJson(`${MODELSCOPE}/openapi/v1/models/${encodedId}`, 'ModelScope 模型信息')
  ])

  if (filesResult.status === 'rejected') {
    throw mapModelScopeError(filesResult.reason, id)
  }

  const info =
    infoResult.status === 'fulfilled' &&
    isRecord(infoResult.value) &&
    isRecord(infoResult.value.data)
      ? (infoResult.value.data as MsModelInfo)
      : null
  assertMarketAccess(info, id, 'ModelScope')

  const allFiles = filesResult.value
  if (!allFiles.length) throw new Error('模型仓库为空（没有任何文件）')

  const grouped = groupGgufFiles(
    allFiles.filter((f) => /\.gguf$/i.test(f.path)),
    'modelscope',
    id
  )
  if (!grouped.files.length && !grouped.mmproj.length) {
    throw new Error('该仓库中没有可用的 GGUF 模型文件')
  }

  const meta = mapMsItem(info ?? { id })
  return {
    ...meta,
    id,
    files: grouped.files,
    mmproj: grouped.mmproj,
    htmlUrl: `${MODELSCOPE}/models/${encodedId}`
  }
}

function mapModelScopeError(err: unknown, id: string): Error {
  if (err instanceof MarketHttpError) {
    if (err.status === 401 || err.status === 403) {
      return new Error(`模型仓库为私有或无访问权限：${id}`)
    }
    if (err.status === 404) {
      return new Error(`模型仓库不存在或为私有（private）：${id}`)
    }
    if (err.status === 429) {
      return new Error('请求过于频繁（HTTP 429），请稍后再试')
    }
  }
  return err instanceof Error ? err : new Error(String(err))
}

/**
 * 列出 ModelScope 仓库内的所有文件。
 * ModelScope 的 repo/files 默认只返回 Root 下一层；遇到 tree 目录时逐层展开，
 * 避免只看到仓库根目录而漏掉子目录里的 GGUF。
 */
async function listModelScopeFiles(encodedId: string): Promise<RawMarketFile[]> {
  const files: RawMarketFile[] = []
  const seenDirs = new Set<string>()
  let queue = ['']
  let depth = 0
  let rootError: unknown = null
  const MAX_DEPTH = 6
  const MAX_DIRS = 100

  while (queue.length && depth <= MAX_DEPTH && seenDirs.size < MAX_DIRS) {
    const current = queue
    queue = []
    const results = await Promise.allSettled(
      current.map((root) => fetchMsRepoFiles(encodedId, root))
    )
    for (let i = 0; i < results.length; i++) {
      const root = current[i]
      const result = results[i]
      if (result.status === 'rejected') {
        if (root === '') rootError = result.reason
        continue
      }
      const parsed = parseMsFiles(result.value)
      files.push(...parsed.files)
      for (const dir of parsed.dirs) {
        if (!seenDirs.has(dir) && seenDirs.size < MAX_DIRS) {
          seenDirs.add(dir)
          queue.push(dir)
        }
      }
    }
    depth++
  }

  if (!files.length && rootError) throw rootError
  return files
}

function fetchMsRepoFiles(encodedId: string, root: string): Promise<unknown> {
  const rootParam = root ? encodeFilePath(root) : ''
  return fetchJson(
    `${MODELSCOPE}/api/v1/models/${encodedId}/repo/files?Revision=master&Root=${rootParam}`,
    'ModelScope 文件列表'
  )
}

function parseMsFiles(data: unknown): { files: RawMarketFile[]; dirs: string[] } {
  const files: RawMarketFile[] = []
  const dirs: string[] = []
  if (!isRecord(data)) return { files, dirs }

  const ok = data.Success ?? data.success
  if (ok === false) {
    const msg = asString(data.Message) ?? asString(data.message) ?? '未知错误'
    if (/not found|record not found|不存在/i.test(msg)) {
      throw new Error(`模型仓库不存在或为私有：${msg}`)
    }
    throw new Error(`ModelScope 文件列表失败：${msg}`)
  }

  const payload = isRecord(data.Data) ? data.Data : isRecord(data.data) ? data.data : null
  if (!payload) return { files, dirs }
  const list = payload.Files ?? payload.files
  if (!Array.isArray(list)) return { files, dirs }

  for (const item of list) {
    if (!isRecord(item)) continue
    const entry = item as MsFileEntry
    const type = (asString(entry.Type) ?? asString(entry.type) ?? '').toLowerCase()
    const filePath = asString(entry.Path) ?? asString(entry.path) ?? asString(entry.Name) ?? asString(entry.name)
    if (!filePath) continue
    if (type === 'tree' || type === 'directory' || type === 'dir') {
      dirs.push(filePath)
      continue
    }
    files.push({
      path: filePath,
      name: asString(entry.Name) ?? asString(entry.name) ?? baseName(filePath),
      size: asNumber(entry.Size ?? entry.size)
    })
  }
  return { files, dirs }
}

// ---------------------------------------------------------------------------
// GGUF 文件分组 / 量化识别
// ---------------------------------------------------------------------------

const SPLIT_RE = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i
const QUANT_RE =
  /(?:^|[^A-Z0-9])((?:PTQ|PQ|TQ|IQ|Q)[0-9]+(?:_[A-Z0-9]+)*|BF16|F16|F32)(?=$|[^A-Z0-9])/i

/** 从文件名/路径里识别量化类型；识别不到返回 UNKNOWN */
export function detectQuant(input: string): string {
  const m = QUANT_RE.exec(input)
  if (!m) return 'UNKNOWN'
  return m[1].toUpperCase().replace(/-/g, '_')
}

function isAdapterOrLora(p: string): boolean {
  const lower = p.toLowerCase()
  if (/(^|\/)(lora|loras|adapter|adapters)(\/|$)/.test(lower)) return true
  const name = baseName(lower)
  return /(?:^|[-_. ])(lora|adapter)(?:[-_. ]|$)/.test(name)
}

function isMmproj(p: string): boolean {
  return /mmproj/i.test(p)
}

function buildFileUrl(source: MarketSource, id: string, filePath: string): string {
  const encodedId = encodeRepoId(id)
  const encodedPath = encodeFilePath(filePath)
  return source === 'modelscope'
    ? `${MODELSCOPE}/models/${encodedId}/resolve/master/${encodedPath}`
    : `${hfBase(source)}/${encodedId}/resolve/main/${encodedPath}`
}

/**
 * 把 GGUF 文件列表整理成市场文件：
 * - `*-00001-of-00005.gguf` 合并为一个条目，parts 按序号排序；
 * - mmproj 单独放到 mmproj 列表；
 * - LoRA / adapter 排除。
 */
function groupGgufFiles(
  rawFiles: RawMarketFile[],
  source: MarketSource,
  id: string
): { files: ModelMarketFile[]; mmproj: ModelMarketFile[] } {
  const groups = new Map<string, SplitGroup>()
  const seenPaths = new Set<string>()

  for (const raw of rawFiles) {
    const filePath = raw.path.replace(/\\/g, '/')
    if (seenPaths.has(filePath.toLowerCase())) continue
    seenPaths.add(filePath.toLowerCase())
    if (!/\.gguf$/i.test(filePath)) continue
    if (isAdapterOrLora(filePath)) continue

    const name = baseName(filePath)
    const split = SPLIT_RE.exec(name)
    if (split) {
      const base = split[1]
      const dir = dirName(filePath)
      const key = `split:${dir.toLowerCase()}/${base.toLowerCase()}`
      let group = groups.get(key)
      if (!group) {
        group = { split: true, base, parts: [] }
        groups.set(key, group)
      }
      group.parts.push({ shard: Number(split[2]), raw })
    } else {
      const key = `file:${filePath.toLowerCase()}`
      if (!groups.has(key)) {
        groups.set(key, {
          split: false,
          base: name.replace(/\.gguf$/i, ''),
          parts: [{ shard: 0, raw }]
        })
      }
    }
  }

  const files: ModelMarketFile[] = []
  const mmproj: ModelMarketFile[] = []
  for (const group of groups.values()) {
    const parts = group.parts
      .slice()
      .sort((a, b) => a.shard - b.shard)
      .map((p) => p.raw)
    const first = parts[0]
    if (!first) continue

    const name = group.split ? `${group.base}.gguf` : baseName(first.path)
    const size = parts.reduce((sum, p) => sum + (Number.isFinite(p.size) ? p.size : 0), 0)
    const quant = detectQuant(name) !== 'UNKNOWN' ? detectQuant(name) : detectQuant(first.path)
    const fileParts: ModelMarketFilePart[] = parts.map((p) => ({
      name: baseName(p.path),
      path: p.path,
      size: Number.isFinite(p.size) ? p.size : 0,
      url: buildFileUrl(source, id, p.path)
    }))
    const entry: ModelMarketFile = {
      name,
      path: first.path,
      quant,
      size,
      url: buildFileUrl(source, id, first.path),
      parts: fileParts,
      kind: isMmproj(first.path) || isMmproj(name) ? 'mmproj' : 'model'
    }
    if (entry.kind === 'mmproj') mmproj.push(entry)
    else files.push(entry)
  }

  const byName = (a: ModelMarketFile, b: ModelMarketFile): number =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  files.sort(byName)
  mmproj.sort(byName)
  return { files, mmproj }
}
