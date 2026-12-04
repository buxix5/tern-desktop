import * as fs from 'fs'
import * as path from 'path'
import type {
  MarketSourceChoice,
  ModelDownloadFile,
  ModelDownloadFilesOptions
} from '../../shared/types'
import { downloadFile } from './engineInstall'
import { settings } from './settings'

const HF_OFFICIAL = 'https://huggingface.co'
const HF_MIRROR = 'https://hf-mirror.com'

export interface HfRef {
  repo: string
  revision: string
  file: string
}

/** 解析 HF/hf-mirror 的 resolve URL：https://huggingface.co/<owner>/<name>/resolve/<rev>/<path> */
export function parseHfUrl(url: string): HfRef | null {
  const m = /^https:\/\/(?:huggingface\.co|hf-mirror\.com)\/([^/]+\/[^/]+)\/resolve\/([^/]+)\/(.+)$/.exec(
    url.split('#')[0].trim()
  )
  if (!m) return null
  return { repo: m[1], revision: m[2], file: m[3] }
}

export interface FileMeta {
  size: number
  sha256?: string
}

/**
 * 用 HF 的文件树 API 查精确大小与 LFS sha256，用于下载后完整性校验。
 * 拿不到（gated / 镜像不支持）就返回 null，退化为只按 Range 续传。
 */
export async function resolveHfFileMeta(base: string, ref: HfRef): Promise<FileMeta | null> {
  const url = `${base}/api/models/${ref.repo}/tree/${ref.revision}?recursive=true`
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) })
    if (!res.ok) return null
    const items = (await res.json()) as {
      type?: string
      path?: string
      size?: number
      lfs?: { oid?: string; size?: number }
    }[]
    if (!Array.isArray(items)) return null
    const hit =
      items.find((i) => i.path === ref.file) ??
      items.find((i) => i.path?.endsWith('/' + ref.file.split('/').pop()))
    if (!hit) return null
    const size = hit.lfs?.size ?? hit.size
    if (!size) return null
    const sha256 = hit.lfs?.oid && /^[0-9a-f]{64}$/i.test(hit.lfs.oid) ? hit.lfs.oid : undefined
    return { size, sha256 }
  } catch {
    return null
  }
}

/**
 * 探测各源可达性（3s 超时），按「可达且最快优先」排序。
 * 只用一个小请求测延迟，避免下载时才发现源不可用。
 */
async function probeSources(): Promise<{ base: string; label: string }[]> {
  const candidates = [
    { base: HF_MIRROR, label: 'hf-mirror' },
    { base: HF_OFFICIAL, label: 'HuggingFace' }
  ]
  const results = await Promise.all(
    candidates.map(async (c) => {
      const t0 = Date.now()
      try {
        const res = await fetch(`${c.base}/api/models/Qwen/Qwen3-0.6B`, {
          signal: AbortSignal.timeout(3000)
        })
        return { ...c, ok: res.ok, latency: Date.now() - t0 }
      } catch {
        return { ...c, ok: false, latency: Number.POSITIVE_INFINITY }
      }
    })
  )
  const ok = results.filter((r) => r.ok).sort((a, b) => a.latency - b.latency)
  const bad = results.filter((r) => !r.ok)
  return [...ok, ...bad].map(({ base, label }) => ({ base, label }))
}

/** 只取 URL 最后一段，并解码百分号转义；用于缺省文件名 */
export function fileNameFromUrl(url: string): string {
  const clean = (url || '').split('#')[0].split('?')[0]
  const segment = clean.split('/').filter(Boolean).pop() ?? ''
  try {
    return decodeURIComponent(segment) || 'model.gguf'
  } catch {
    return segment || 'model.gguf'
  }
}

/**
 * 取纯文件名（basename），拒绝路径分隔符/上级目录/Windows 非法字符，
 * 防止市场返回值或调用方传入 `..\..\evil` 写到模型目录之外。
 */
function sanitizeFileName(name: string): string {
  const cleaned = (name || '').replace(/\\/g, '/')
  const base = cleaned.split('/').filter(Boolean).pop() ?? ''
  if (!base || base === '.' || base === '..') throw new Error('非法的模型文件名')
  if (/[\0<>:"|?*\u0000-\u001f]/.test(base)) {
    throw new Error(`模型文件名包含非法字符：${base}`)
  }
  return base
}

/** 把文件名安全地拼到 modelsDir 内，并再次确认没有逃逸 */
function resolveModelDest(modelsDir: string, fileName: string): string {
  const root = path.resolve(modelsDir)
  const dest = path.resolve(root, sanitizeFileName(fileName))
  const rel = path.relative(root, dest)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('非法的模型文件路径')
  }
  return dest
}

export interface DownloadModelOptions {
  /** HF resolve URL、hf-mirror URL、ModelScope resolve URL 或任意直链 */
  url: string
  /** 保存文件名；缺省取 URL 最后一段（只保留 basename） */
  fileName?: string
  /** 下载源；auto 时自动探测 HF 官方/镜像，modelscope 直连给定 URL */
  source?: MarketSourceChoice
  /** 调用方已知的文件大小（HF 文件树查不到/ModelScope 直链时使用） */
  expectedSize?: number
  /** 调用方已知的 SHA-256（可选） */
  sha256?: string
  /** 下载进度（file 为保存文件名） */
  onProgress?: (received: number, total: number, file: string) => void
  signal?: AbortSignal
}

/** 下载一个 GGUF 模型（自动选源 + 断点续传 + 大小/哈希校验） */
export async function downloadModel(
  opts: DownloadModelOptions,
  onStatus: (s: string) => void
): Promise<string> {
  const cfg = settings.get()
  const source: MarketSourceChoice = opts.source ?? cfg.modelSource ?? 'auto'
  // ModelScope（以及任意非 HF 直链）不做 HF URL 解析，按调用方给的 URL 直接下载。
  const ref = source === 'modelscope' ? null : parseHfUrl(opts.url)
  const fallbackName = ref
    ? (ref.file.split('/').pop() ?? 'model.gguf')
    : fileNameFromUrl(opts.url)
  const requestedName = typeof opts.fileName === 'string' ? opts.fileName.trim() : ''
  const fileName = sanitizeFileName(requestedName || fallbackName)
  const dest = resolveModelDest(cfg.modelsDir, fileName)

  if (fs.existsSync(dest)) {
    onStatus(`已存在：${fileName}`)
    return dest
  }

  // 组候选 URL
  let bases: (string | null)[] = [null]
  if (ref) {
    if (source === 'auto') {
      bases = (await probeSources()).map((s) => s.base)
    } else if (source === 'hf-mirror') {
      bases = [HF_MIRROR]
    } else if (source === 'huggingface') {
      bases = [HF_OFFICIAL]
    } else {
      // 兜底（例如旧配置）；modelscope 分支已在上方跳过 HF 解析
      bases = [HF_MIRROR]
    }
  }

  fs.mkdirSync(cfg.modelsDir, { recursive: true })
  let lastErr: Error | null = null

  for (const base of bases) {
    try {
      // 精确大小 + sha256（仅 HF 源）；始终使用当前尝试的 base
      let meta: FileMeta | null = null
      if (ref && base) meta = await resolveHfFileMeta(base, ref)

      const expectedSize = meta?.size ?? opts.expectedSize
      const sha256 = meta?.sha256 ?? opts.sha256
      if (expectedSize) {
        onStatus(
          `${fileName}：${(expectedSize / 1e6).toFixed(0)} MB${sha256 ? '（含 SHA-256 校验）' : ''}`
        )
      }

      const url = ref && base ? `${base}/${ref.repo}/resolve/${ref.revision}/${ref.file}` : opts.url
      onStatus(`下载 ${fileName}…`)
      await downloadFile({
        url,
        dest,
        expectedSize,
        sha256,
        signal: opts.signal,
        onProgress: opts.onProgress
          ? (received, total) => opts.onProgress!(received, total, fileName)
          : undefined
      })
      return dest
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
      lastErr = e as Error
      onStatus(`来源失败，尝试下一个：${(e as Error).message}`)
    }
  }
  throw lastErr ?? new Error('下载失败')
}

/**
 * 顺序下载市场详情里的多个文件（分片模型 / 主模型 + mmproj）。
 * - 已存在的文件直接跳过；
 * - 逐个文件上报 status/progress；
 * - ModelScope URL 按给定 URL 直下，HF URL 按 source 选官方或镜像。
 */
export async function downloadModelFiles(
  opts: ModelDownloadFilesOptions & { signal?: AbortSignal },
  hooks: {
    onStatus?: (s: string) => void
    onProgress?: (file: string, received: number, total: number) => void
  }
): Promise<string[]> {
  const files: ModelDownloadFile[] = Array.isArray(opts?.files) ? opts.files : []
  const dests: string[] = []
  if (!files.length) return dests

  const cfg = settings.get()
  for (const file of files) {
    if (!file || typeof file.url !== 'string' || !file.url.trim()) {
      throw new Error('下载文件缺少 URL')
    }
    const requestedName = typeof file.name === 'string' ? file.name.trim() : ''
    const name = sanitizeFileName(requestedName || fileNameFromUrl(file.url))
    const dest = resolveModelDest(cfg.modelsDir, name)
    if (fs.existsSync(dest)) {
      hooks?.onStatus?.(`已存在：${name}`)
      dests.push(dest)
      continue
    }

    const downloaded = await downloadModel(
      {
        url: file.url,
        fileName: name,
        source: opts.source,
        signal: opts.signal,
        expectedSize:
          typeof file.size === 'number' && Number.isFinite(file.size) && file.size > 0
            ? file.size
            : undefined,
        onProgress: hooks?.onProgress
          ? (received, total, fileName) => hooks.onProgress!(fileName, received, total)
          : undefined
      },
      (s) => hooks?.onStatus?.(s)
    )
    dests.push(downloaded)
  }
  return dests
}
