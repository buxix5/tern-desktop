/**
 * llama.cpp 引擎包安装（纯 Node，不依赖 electron，可被 CLI 脚本复用/单测）。
 *
 * 设计要点：
 *  - 多源注册表：国内优先走 Hugging Face 镜像仓库（带 sha256 清单、实测 2 MB/s），
 *    官方 GitHub 作为标准来源（国外网络/需要最新版时）。
 *  - CUDA 构建需要 cudart/cuBLAS 运行时（NVIDIA EULA，镜像不重发布）：
 *    自动复用本机已有的 cublas64_12.dll / cublasLt64_12.dll / cudart64_12.dll
 *    （如 PyTorch、CUDA Toolkit 安装目录），找不到则降级 Vulkan。
 *  - 每个文件落地前校验 sha256（有清单时），`.part` 断点续传由调用方 downloader 负责。
 */
import { spawn } from 'child_process'
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import type { EngineRelease, EngineReleaseAsset } from '../../shared/types'

export type EngineBackend = 'cuda' | 'vulkan' | 'cpu'
export type EngineProvider = 'stock' | 'prism'

export interface ManifestFile {
  filename: string
  size: number
  sha256: string
}

export interface EngineManifest {
  schema: string
  upstream: string
  version: string
  platform: string
  files: ManifestFile[]
}

export interface EngineSource {
  id: string
  label: string
  kind: 'manifest' | 'github'
  /** manifest: 仓库的 resolve 前缀（含镜像）；github: API 基址前缀 */
  base: string
  repo?: string
}

/** 内置源（按顺序尝试） */
export const ENGINE_SOURCES: EngineSource[] = [
  {
    id: 'hf-mirror',
    label: 'Hugging Face 镜像（快）',
    kind: 'manifest',
    base: 'https://hf-mirror.com',
    repo: 'limnmn/llama.cpp-b9637-Windows-Runtime'
  },
  {
    id: 'hf',
    label: 'Hugging Face（快）',
    kind: 'manifest',
    base: 'https://huggingface.co',
    repo: 'limnmn/llama.cpp-b9637-Windows-Runtime'
  },
  {
    id: 'github',
    label: 'GitHub 官方（最新版）',
    kind: 'github',
    base: 'https://github.com'
  }
]

/** 候选 CUDA 运行时 DLL（按文件名匹配） */
export const CUDA_RUNTIME_DLLS = ['cublas64_12.dll', 'cublasLt64_12.dll', 'cudart64_12.dll']

// ---- GitHub 发行版列表 / 精确安装 ----

export const ENGINE_REPOS: Record<EngineProvider, string> = {
  stock: 'ggml-org/llama.cpp',
  prism: 'PrismML-Eng/llama.cpp'
}

const GITHUB_API = 'https://api.github.com'
const RELEASE_CACHE_TTL_MS = 10 * 60_000

interface RawGithubAsset {
  name?: string
  browser_download_url?: string
  size?: number
}

interface RawGithubRelease {
  tag_name?: string
  name?: string
  published_at?: string
  assets?: RawGithubAsset[]
}

interface CachedEngineRelease extends EngineRelease {
  /** 同一发行版附带的 CUDA 12.4 运行时包（cudart-llama...zip） */
  cudart?: EngineReleaseAsset
}

interface ProviderReleaseCache {
  at: number
  releases: CachedEngineRelease[]
}

const releaseCache: Partial<Record<EngineProvider, ProviderReleaseCache>> = {}
const releaseFetchInFlight: Partial<Record<EngineProvider, Promise<CachedEngineRelease[]>>> = {}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'tern-desktop',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

async function fetchGithubJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(url, {
    headers: githubHeaders(),
    signal: signal ?? AbortSignal.timeout(20_000),
    redirect: 'follow'
  })
  if (!res.ok) {
    await res.body?.cancel()
    const hint = res.status === 403 ? '（可能触发 GitHub API 限流，请稍后重试）' : ''
    throw new Error(`GitHub API HTTP ${res.status}${hint}`)
  }
  return res.json()
}

/**
 * 从发行标签中解析 llama.cpp 构建号：`b12924`、`prism-b12232-f702476`、
 * 以及本地目录名 `b12924-cuda` / `prism-b12232-f702476-vulkan` 均可。
 */
export function parseEngineBuild(tag: string, provider?: EngineProvider): number | null {
  const value = String(tag ?? '').trim()
  if (!value) return null
  // 仅作一致性校验；未知提供方时同样按 bNNNNN 解析。
  if (provider === 'prism' && !/^prism-/i.test(value)) return null
  if (provider === 'stock' && /^prism-/i.test(value)) return null
  const m = /b(\d+)/i.exec(value)
  if (!m) return null
  const build = Number(m[1])
  return Number.isFinite(build) && build > 0 ? build : null
}

/** 把 GitHub 资产下载地址套上用户配置的加速前缀（如 https://gh-proxy.com） */
export function applyGithubMirror(url: string, mirror?: string): string {
  if (!/^https?:\/\/github\.com\//i.test(url)) return url
  const base = (mirror ?? '').trim().replace(/\/+$/, '')
  if (!base) return url
  if (url.startsWith(`${base}/`)) return url
  return `${base}/${url}`
}

/** ModelScope 上的官方 llama.cpp Windows 运行时镜像（比当前网络的 GitHub 快）。 */
const MODELSCOPE_ENGINE_MIRRORS: CachedEngineRelease[] = [
  {
    provider: 'stock',
  tag: 'b12271',
  build: 12271,
  name: 'b12271（ModelScope 镜像）',
  publishedAt: '',
  assets: [
    {
      backend: 'cuda',
      filename: 'llama-b12271-bin-win-cuda-12.4-x64.zip',
      url: 'https://modelscope.cn/models/roomylee/llama-runtime/resolve/master/llama-b12271-bin-win-cuda-12.4-x64.zip',
      size: 288969928
    },
    {
      backend: 'cpu',
      filename: 'llama-b12271-bin-win-cpu-x64.zip',
      url: 'https://modelscope.cn/models/roomylee/llama-runtime/resolve/master/llama-b12271-bin-win-cpu-x64.zip',
      size: 25054872
    }
  ],
  cudart: {
    backend: 'cuda',
    filename: 'cudart-llama-bin-win-cuda-12.4-x64.zip',
    url: 'https://modelscope.cn/models/roomylee/llama-runtime/resolve/master/cudart-llama-bin-win-cuda-12.4-x64.zip',
    size: 391443627
  }
  },
  {
    provider: 'stock',
    tag: 'b12000',
    build: 12000,
    name: 'b12000（ModelScope 镜像）',
    publishedAt: '',
    assets: [
      {
        backend: 'vulkan',
        filename: 'llama-b12000-bin-win-vulkan-x64.zip',
        url: 'https://modelscope.cn/models/AlanYan1021/llama.cpp-b12000-win-cuda13.4/resolve/master/llama-b12000-bin-win-vulkan-x64.zip',
        size: 37490081
      }
    ]
  }
]

/** Windows x64 主包 → 后端；cudart 由单独字段处理 */
function releaseAssetBackend(name: string): EngineBackend | null {
  const n = name.toLowerCase()
  if (!n.endsWith('.zip')) return null
  if (n.startsWith('cudart-')) return null
  if (/win-cuda-12\.4-x64\.zip$/.test(n)) return 'cuda'
  if (/win-vulkan-x64\.zip$/.test(n)) return 'vulkan'
  if (/win-cpu-x64\.zip$/.test(n)) return 'cpu'
  return null
}

function parseGithubRelease(provider: EngineProvider, raw: RawGithubRelease): CachedEngineRelease | null {
  const tag = typeof raw.tag_name === 'string' ? raw.tag_name.trim() : ''
  if (!tag) return null
  const build = parseEngineBuild(tag, provider)
  if (build == null) return null
  const byBackend = new Map<EngineBackend, EngineReleaseAsset>()
  let cudart: EngineReleaseAsset | undefined
  for (const asset of raw.assets ?? []) {
    const name = typeof asset?.name === 'string' ? asset.name : ''
    const url = typeof asset?.browser_download_url === 'string' ? asset.browser_download_url : ''
    if (!name || !url) continue
    if (path.basename(name) !== name || /[\\/]/.test(name)) continue
    const size = Number(asset.size) || 0
    if (/^cudart-.*win-cuda-12\.4-x64\.zip$/i.test(name)) {
      if (!cudart) cudart = { backend: 'cuda', filename: name, url, size }
      continue
    }
    const backend = releaseAssetBackend(name)
    if (!backend || byBackend.has(backend)) continue
    byBackend.set(backend, { backend, filename: name, url, size })
  }
  const assets = [...byBackend.values()]
  if (!assets.length) return null
  return {
    provider,
    tag,
    build,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : tag,
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : '',
    assets,
    ...(cudart ? { cudart } : {})
  }
}

function sortEngineReleases<T extends EngineRelease>(releases: T[]): T[] {
  return [...releases].sort(
    (a, b) =>
      b.build - a.build ||
      (b.publishedAt || '').localeCompare(a.publishedAt || '') ||
      a.provider.localeCompare(b.provider) ||
      a.tag.localeCompare(b.tag)
  )
}

function publicRelease(release: CachedEngineRelease): EngineRelease {
  return {
    provider: release.provider,
    tag: release.tag,
    build: release.build,
    name: release.name,
    publishedAt: release.publishedAt,
    assets: release.assets.map((a) => ({ ...a }))
  }
}

async function fetchProviderReleasesInternal(provider: EngineProvider): Promise<CachedEngineRelease[]> {
  const byTag = new Map<string, CachedEngineRelease>()
  let githubError: unknown = null
  try {
    const url = `${GITHUB_API}/repos/${ENGINE_REPOS[provider]}/releases?per_page=10`
    const raw = await fetchGithubJson(url)
    if (!Array.isArray(raw)) throw new Error('GitHub 发行版响应格式异常')
    for (const item of raw) {
      const release = parseGithubRelease(provider, item as RawGithubRelease)
      if (release && !byTag.has(release.tag)) byTag.set(release.tag, release)
    }
  } catch (error) {
    githubError = error
  }
  if (provider === 'stock') {
    for (const mirror of MODELSCOPE_ENGINE_MIRRORS) {
      if (!byTag.has(mirror.tag)) byTag.set(mirror.tag, mirror)
    }
  }
  if (!byTag.size) throw githubError instanceof Error ? githubError : new Error(String(githubError))
  const releases = sortEngineReleases([...byTag.values()])
  releaseCache[provider] = { at: Date.now(), releases }
  return releases
}

function fetchProviderReleases(provider: EngineProvider): Promise<CachedEngineRelease[]> {
  const inFlight = releaseFetchInFlight[provider]
  if (inFlight) return inFlight
  const task = fetchProviderReleasesInternal(provider)
  releaseFetchInFlight[provider] = task
  void task
    .finally(() => {
      if (releaseFetchInFlight[provider] === task) delete releaseFetchInFlight[provider]
    })
    .catch(() => undefined)
  return task
}

/**
 * 列出两个引擎分支的 Windows 发行版（缓存 10 分钟）。
 * 单个来源失败时使用旧缓存；两个来源都没有数据时才抛错。
 */
export async function listEngineReleases(refresh = false): Promise<EngineRelease[]> {
  const providers: EngineProvider[] = ['stock', 'prism']
  const now = Date.now()
  const results = await Promise.allSettled(
    providers.map(async (provider) => {
      const cached = releaseCache[provider]
      if (!refresh && cached && now - cached.at < RELEASE_CACHE_TTL_MS) return cached.releases
      try {
        return await fetchProviderReleases(provider)
      } catch (e) {
        if (cached) return cached.releases
        throw e
      }
    })
  )
  const releases: CachedEngineRelease[] = []
  let firstError: unknown = null
  let succeeded = 0
  for (const result of results) {
    if (result.status === 'fulfilled') {
      succeeded++
      releases.push(...result.value)
    } else if (!firstError) {
      firstError = result.reason
    }
  }
  if (!succeeded && firstError) {
    throw firstError instanceof Error ? firstError : new Error(String(firstError))
  }
  return sortEngineReleases(releases).map(publicRelease)
}

function cachedRelease(provider: EngineProvider, tag: string): CachedEngineRelease | undefined {
  return releaseCache[provider]?.releases.find((r) => r.tag === tag)
}

/** 先查缓存；缓存里没有该后端资产时按精确 tag 请求一次 GitHub API。 */
async function resolveReleaseDetails(
  provider: EngineProvider,
  tag: string,
  backend: EngineBackend,
  signal?: AbortSignal
): Promise<CachedEngineRelease | null> {
  const cached = cachedRelease(provider, tag)
  if (cached && cached.assets.some((a) => a.backend === backend)) return cached
  const url = `${GITHUB_API}/repos/${ENGINE_REPOS[provider]}/releases/tags/${encodeURIComponent(tag)}`
  let raw: unknown
  try {
    raw = await fetchGithubJson(url, signal)
  } catch (e) {
    if (cached) return cached
    throw e
  }
  const release = parseGithubRelease(provider, raw as RawGithubRelease)
  if (!release) return cached ?? null
  const cache = releaseCache[provider]
  const releases = (cache?.releases ?? []).filter((r) => r.tag !== release.tag)
  releases.push(release)
  releaseCache[provider] = { at: Date.now(), releases: sortEngineReleases(releases) }
  return release
}

/** 定位引擎根目录：显式参数 > 环境变量 > 应用设置（延迟导入，保持本模块可单测） */
async function resolveEnginesRoot(explicit?: string): Promise<string> {
  const value = (explicit ?? '').trim() || (process.env.TERN_ENGINES_DIR ?? '').trim()
  if (value) return path.resolve(value)
  try {
    const mod = await import('./settings')
    const dir = mod.settings.get().engineDir
    if (dir) return dir
  } catch {
    /* 非 Electron 环境（单测/CLI）走环境变量或显式参数 */
  }
  throw new Error('未配置引擎目录（请传入 enginesRoot 或设置 TERN_ENGINES_DIR）')
}

function installAbortError(): Error {
  const err = new Error('引擎安装已取消')
  err.name = 'AbortError'
  return err
}

function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'AbortError' || e.name === 'CanceledError')
}

export interface InstallEngineReleaseOptions {
  provider: 'stock' | 'prism'
  tag: string
  backend: EngineBackend
  onStatus: (s: string) => void
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
  /** 引擎根目录；缺省读取设置（CLI/单测可显式传入） */
  enginesRoot?: string
  /** GitHub 加速前缀（仅作用于发行版资产下载，API 仍直连） */
  githubMirror?: string
}

interface ActiveReleaseInstall {
  key: string
  controller: AbortController
  promise: Promise<InstallResult>
  statusListeners: Set<(s: string) => void>
  progressListeners: Set<(received: number, total: number) => void>
  waiters: number
  settled: boolean
}

const activeReleaseInstalls = new Map<string, ActiveReleaseInstall>()

/** 取消全部进行中的 `installEngineRelease`（不会影响镜像安装） */
export function cancelEngineReleaseInstalls(): void {
  // 不立即清空注册表：让 finally 在底层流/临时目录清理完成后再移除，
  // 避免同一 key 的第二次安装与正在收尾的第一次安装并发写同一目录。
  for (const entry of activeReleaseInstalls.values()) {
    try {
      entry.controller.abort()
    } catch {
      /* 忽略 */
    }
  }
}

function safeFilename(name: string): string {
  if (!name || path.basename(name) !== name || /[\\/]/.test(name) || !/^[a-zA-Z0-9._-]+$/.test(name)) {
    throw new Error(`发行版资产文件名无效：${name}`)
  }
  return name
}

function findFileRecursive(dir: string, filename: string): string | null {
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const p = path.join(current, entry.name)
      if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) return p
      if (entry.isDirectory()) stack.push(p)
    }
  }
  return null
}

function copyRuntimeDlls(fromDir: string, toDir: string): void {
  for (const dll of CUDA_RUNTIME_DLLS) {
    const from = path.join(fromDir, dll)
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(toDir, dll))
  }
}

/**
 * CUDA 运行时：优先复用本机已安装的 cuBLAS/cudart；否则下载同一发行版的
 * `cudart-llama-bin-win-cuda-12.4-x64.zip` 并放到 llama-server.exe 同目录。
 */
async function ensureCudaRuntime(opts: {
  release: CachedEngineRelease
  serverDir: string
  downloadsDir: string
  onStatus: (s: string) => void
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
  githubMirror?: string
}): Promise<{ localFrom: string | null; bundled: boolean }> {
  const { release, serverDir, downloadsDir, onStatus, onProgress, signal } = opts
  const hasRuntime = (dir: string): boolean =>
    CUDA_RUNTIME_DLLS.every((dll) => fs.existsSync(path.join(dir, dll)))
  // 安装包自带运行时或已有引擎目录已就位时无需再下载。
  if (hasRuntime(serverDir)) return { localFrom: serverDir, bundled: false }
  const local = findCudaRuntimeDlls()
  if (local) {
    onStatus(`复用本机 CUDA 运行时：${local}`)
    copyRuntimeDlls(local, serverDir)
    return { localFrom: local, bundled: false }
  }
  const cudart = release.cudart
  if (!cudart) {
    throw new Error(
      `本机未找到 CUDA 12 运行时（cublas/cudart），且发行版 ${release.tag} 未提供 cudart 包。` +
        '请安装 CUDA 12 运行时，或改用 Vulkan/CPU 引擎。'
    )
  }
  const filename = safeFilename(cudart.filename)
  fs.mkdirSync(downloadsDir, { recursive: true })
  const zipPath = path.join(downloadsDir, filename)
  if (fs.existsSync(zipPath) && cudart.size > 0 && fs.statSync(zipPath).size !== cudart.size) {
    fs.rmSync(zipPath, { force: true })
  }
  if (!fs.existsSync(zipPath)) {
    onStatus(`下载 CUDA 运行时 ${filename}（${(cudart.size / 1e6).toFixed(0)} MB）`)
    await downloadFile({
      url: applyGithubMirror(cudart.url, opts.githubMirror),
      dest: zipPath,
      expectedSize: cudart.size || undefined,
      onProgress,
      signal
    })
  }
  signal?.throwIfAborted()
  const extractDir = path.join(downloadsDir, 'cudart-extract')
  fs.rmSync(extractDir, { recursive: true, force: true })
  fs.mkdirSync(extractDir, { recursive: true })
  try {
    onStatus('解压 CUDA 运行时…')
    await unzip(zipPath, extractDir)
    signal?.throwIfAborted()
    for (const dll of CUDA_RUNTIME_DLLS) {
      const found = findFileRecursive(extractDir, dll)
      if (found) fs.copyFileSync(found, path.join(serverDir, dll))
    }
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true })
  }
  const missing = CUDA_RUNTIME_DLLS.filter((dll) => !fs.existsSync(path.join(serverDir, dll)))
  if (missing.length) throw new Error(`CUDA 运行时包缺少：${missing.join('、')}`)
  return { localFrom: null, bundled: true }
}

async function runEngineReleaseInstall(opts: {
  provider: EngineProvider
  tag: string
  backend: EngineBackend
  enginesRoot: string
  githubMirror?: string
  signal: AbortSignal
  onStatus: (s: string) => void
  onProgress?: (received: number, total: number) => void
}): Promise<InstallResult> {
  const { provider, tag, backend, enginesRoot, signal, onStatus, onProgress } = opts
  const providerLabel = provider === 'prism' ? 'PrismML' : '官方'
  signal.throwIfAborted()
  onStatus(`查询 ${providerLabel} 发行版 ${tag}…`)
  const release = await resolveReleaseDetails(provider, tag, backend, signal)
  if (!release) throw new Error(`未找到 ${providerLabel} 发行版 ${tag}`)
  const asset = release.assets.find((a) => a.backend === backend)
  if (!asset) {
    throw new Error(`发行版 ${tag} 没有可用的 ${backend.toUpperCase()} Windows x64 安装包`)
  }
  const filename = safeFilename(asset.filename)
  const build = release.build
  const root = path.join(enginesRoot, 'llama.cpp')
  const destDir = path.join(root, `${tag}-${backend}`)
  const downloadsDir = path.join(enginesRoot, '.downloads', `${tag}-${backend}`)

  const existing = findLlamaServer(destDir)
  if (existing) {
    let note = '已安装，复用现有引擎'
    let cudaRuntimeFrom: string | null = null
    if (backend === 'cuda') {
      const serverDir = path.dirname(existing)
      const runtime = await ensureCudaRuntime({
        release,
        serverDir,
        downloadsDir,
        onStatus,
        onProgress,
        signal,
        githubMirror: opts.githubMirror
      })
      cudaRuntimeFrom = runtime.localFrom ?? serverDir
      note = runtime.bundled ? '已安装；CUDA 运行时已内置' : '已安装；CUDA 运行时已就位'
    }
    signal.throwIfAborted()
    onStatus(`已安装 ${tag}（${backend.toUpperCase()}），复用现有文件`)
    return {
      version: tag,
      dir: destDir,
      serverPath: existing,
      backend,
      source: 'github',
      cudaRuntimeFrom,
      note,
      provider,
      build
    }
  }

  fs.mkdirSync(downloadsDir, { recursive: true })
  const zipPath = path.join(downloadsDir, filename)
  if (fs.existsSync(zipPath) && asset.size > 0 && fs.statSync(zipPath).size !== asset.size) {
    fs.rmSync(zipPath, { force: true })
  }
  if (!fs.existsSync(zipPath)) {
    onStatus(`下载 ${filename}（${(asset.size / 1e6).toFixed(0)} MB）`)
    await downloadFile({
      url: applyGithubMirror(asset.url, opts.githubMirror),
      dest: zipPath,
      expectedSize: asset.size || undefined,
      onProgress,
      signal
    })
  }
  signal.throwIfAborted()

  fs.mkdirSync(root, { recursive: true })
  const staging = fs.mkdtempSync(path.join(enginesRoot, '.llama-install-'))
  let cudaRuntimeFrom: string | null = null
  let bundledCuda = false
  try {
    onStatus('解压引擎…')
    await unzip(zipPath, staging)
    signal.throwIfAborted()
    const stagedServer = findLlamaServer(staging)
    if (!stagedServer) throw new Error('解压后未找到 llama-server.exe')
    const stagedServerDir = path.dirname(stagedServer)
    if (backend === 'cuda') {
      const runtime = await ensureCudaRuntime({
        release,
        serverDir: stagedServerDir,
        downloadsDir,
        onStatus,
        onProgress,
        signal,
        githubMirror: opts.githubMirror
      })
      cudaRuntimeFrom = runtime.localFrom
      bundledCuda = runtime.bundled
      // staging 目录发布前会被重命名，不能把它作为最终运行时来源。
      if (cudaRuntimeFrom && path.resolve(cudaRuntimeFrom) === path.resolve(stagedServerDir)) {
        cudaRuntimeFrom = null
      }
    }
    signal.throwIfAborted()
    if (fs.existsSync(destDir)) {
      if (findLlamaServer(destDir)) {
        onStatus(`已安装 ${tag}（${backend.toUpperCase()}），复用现有文件`)
        return {
          version: tag,
          dir: destDir,
          serverPath: findLlamaServer(destDir)!,
          backend,
          source: 'github',
          cudaRuntimeFrom,
          note: '已安装，复用现有引擎',
          provider,
          build
        }
      }
      fs.rmSync(destDir, { recursive: true, force: true })
    }
    fs.renameSync(staging, destDir)
    const serverPath = path.join(destDir, path.relative(staging, stagedServer))
    if (backend === 'cuda' && (bundledCuda || !cudaRuntimeFrom)) cudaRuntimeFrom = path.dirname(serverPath)
    const note = backend === 'cuda' ? (bundledCuda ? 'CUDA 运行时已内置' : 'CUDA 运行时已就位') : ''
    onStatus(`就绪：${providerLabel} llama.cpp ${tag}（${backend.toUpperCase()}）`)
    return {
      version: tag,
      dir: destDir,
      serverPath,
      backend,
      source: 'github',
      cudaRuntimeFrom,
      note,
      provider,
      build
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

/**
 * 安装指定 GitHub 发行版（stock = ggml-org/llama.cpp，prism = PrismML-Eng/llama.cpp）。
 * 相同 provider/tag/backend/根目录的并发安装会合并为一个任务；调用方各自的
 * AbortSignal 只取消自己，所有调用方都取消时才终止底层下载。
 */
export async function installEngineRelease(opts: InstallEngineReleaseOptions): Promise<InstallResult> {
  const provider = opts.provider
  if (provider !== 'stock' && provider !== 'prism') throw new Error(`未知的引擎提供方：${String(provider)}`)
  const backend = opts.backend
  if (backend !== 'cuda' && backend !== 'vulkan' && backend !== 'cpu') {
    throw new Error(`未知的引擎后端：${String(backend)}`)
  }
  const tag = String(opts.tag ?? '').trim()
  if (!tag || !/^[a-zA-Z0-9._-]+$/.test(tag) || tag === '.' || tag === '..') {
    throw new Error(`发行版标签无效：${tag}`)
  }
  if (typeof opts.onStatus !== 'function') throw new Error('onStatus 必须为函数')
  if (opts.signal?.aborted) throw installAbortError()

  const enginesRoot = await resolveEnginesRoot(opts.enginesRoot)
  const key = `${provider}:${tag}:${backend}:${path.resolve(enginesRoot).toLowerCase()}`

  let entry = activeReleaseInstalls.get(key)
  if (!entry) {
    const controller = new AbortController()
    const statusListeners = new Set<(s: string) => void>()
    const progressListeners = new Set<(received: number, total: number) => void>()
    const promise = runEngineReleaseInstall({
      provider,
      tag,
      backend,
      enginesRoot,
      githubMirror: opts.githubMirror,
      signal: controller.signal,
      onStatus: (s) => {
        for (const listener of [...statusListeners]) {
          try {
            listener(s)
          } catch {
            /* 单个监听器异常不影响安装 */
          }
        }
      },
      onProgress: (received, total) => {
        for (const listener of [...progressListeners]) {
          try {
            listener(received, total)
          } catch {
            /* 忽略 */
          }
        }
      }
    })
    const created: ActiveReleaseInstall = {
      key,
      controller,
      promise,
      statusListeners,
      progressListeners,
      waiters: 0,
      settled: false
    }
    activeReleaseInstalls.set(key, created)
    entry = created
    const finish = (): void => {
      created.settled = true
      if (activeReleaseInstalls.get(key) === created) activeReleaseInstalls.delete(key)
    }
    void promise.then(finish, finish)
  }

  const current = entry
  current.waiters++
  const statusListener = (s: string): void => {
    try {
      opts.onStatus(s)
    } catch {
      /* 忽略 */
    }
  }
  current.statusListeners.add(statusListener)
  const progressListener = opts.onProgress
    ? (received: number, total: number): void => {
        try {
          opts.onProgress?.(received, total)
        } catch {
          /* 忽略 */
        }
      }
    : null
  if (progressListener) current.progressListeners.add(progressListener)

  return new Promise<InstallResult>((resolve, reject) => {
    let done = false
    const cleanup = (): void => {
      opts.signal?.removeEventListener('abort', onAbort)
      current.statusListeners.delete(statusListener)
      if (progressListener) current.progressListeners.delete(progressListener)
    }
    const onAbort = (): void => {
      if (done) return
      done = true
      cleanup()
      current.waiters = Math.max(0, current.waiters - 1)
      if (current.waiters === 0 && !current.settled) {
        // 注册表由安装 Promise 的 finally 清理，防止收尾期间同 key 重入。
        current.controller.abort()
      }
      reject(installAbortError())
    }
    if (opts.signal?.aborted) {
      onAbort()
      return
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    current.promise.then(
      (result) => {
        if (done) return
        done = true
        cleanup()
        resolve(result)
      },
      (err) => {
        if (done) return
        done = true
        cleanup()
        reject(isAbortError(err) ? installAbortError() : err)
      }
    )
  })
}


/**
 * 常见包含 CUDA 12 运行时的目录：PyTorch / CUDA Toolkit / 系统目录。
 * 返回第一个三个 DLL 齐全的目录；否则 null。
 */
export function findCudaRuntimeDlls(extraDirs: string[] = []): string | null {
  const envDirs = [
    ...(process.env.CUDA_PATH ? [path.join(process.env.CUDA_PATH, 'bin')] : []),
    ...(process.env.CUDA_HOME ? [path.join(process.env.CUDA_HOME, 'bin')] : [])
  ]
  const candidates = [
    ...extraDirs,
    ...envDirs,
    'D:\\python\\Lib\\site-packages\\torch\\lib',
    'C:\\python\\Lib\\site-packages\\torch\\lib',
    ...['C:\\', 'D:\\', 'E:\\'].flatMap((d) => {
      const out: string[] = []
      for (const py of ['python', 'Python311', 'Python312', 'Python313']) {
        out.push(path.join(d, py, 'Lib', 'site-packages', 'torch', 'lib'))
      }
      return out
    }),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', 'Python313', 'Lib', 'site-packages', 'torch', 'lib'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', 'Python312', 'Lib', 'site-packages', 'torch', 'lib'),
    'C:\\Windows\\System32'
  ]
  for (const dir of candidates) {
    if (!dir) continue
    try {
      if (CUDA_RUNTIME_DLLS.every((d) => fs.existsSync(path.join(dir, d)))) return dir
    } catch {
      /* 忽略不可读目录 */
    }
  }
  return null
}

/** 从清单里挑出指定后端的压缩包 */
export function pickManifestFile(manifest: EngineManifest, backend: EngineBackend): ManifestFile | null {
  const patterns: Record<EngineBackend, RegExp> = {
    cuda: /^llama-.*-bin-win-cuda-12\.4-x64\.zip$/,
    vulkan: /^llama-.*-bin-win-vulkan-x64\.zip$/,
    cpu: /^llama-.*-bin-win-cpu-x64\.zip$/
  }
  return manifest.files.find((f) => patterns[backend].test(f.filename)) ?? null
}

export function manifestUrl(source: EngineSource): string | null {
  if (source.kind !== 'manifest') return null
  return `${source.base}/${source.repo}/resolve/main/runtime-manifest.json`
}

export function assetUrl(source: EngineSource, filename: string): string {
  return `${source.base}/${source.repo}/resolve/main/${filename}`
}

/** GitHub 官方源：按 API 找能匹配后端的 bNNNNN 发行版资产 */
async function resolveGithubAsset(
  source: EngineSource,
  backend: EngineBackend
): Promise<{ filename: string; url: string; size: number; sha256?: string; version: string } | null> {
  const api = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=15'
  const res = await fetch(api, {
    headers: { 'User-Agent': 'tern-desktop', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(15_000)
  })
  if (!res.ok) return null
  const rels = (await res.json()) as {
    tag_name?: string
    assets?: { name: string; browser_download_url: string; size: number }[]
  }[]
  const patterns: Record<EngineBackend, RegExp> = {
    cuda: /^llama-.*-bin-win-cuda-12\.4-x64\.zip$/,
    vulkan: /^llama-.*-bin-win-vulkan-x64\.zip$/,
    cpu: /^llama-.*-bin-win-cpu-x64\.zip$/
  }
  for (const pass of [0, 1]) {
    for (const rel of rels) {
      const tag = rel.tag_name ?? ''
      if (pass === 0 && !/^b\d+$/.test(tag)) continue
      const asset = rel.assets?.find((a) => patterns[backend].test(a.name))
      if (asset) {
        return {
          filename: asset.name,
          url: asset.browser_download_url,
          size: asset.size,
          version: tag
        }
      }
    }
  }
  void source
  return null
}

/**
 * 流式下载到 `<dest>.part`，完成后校验大小与 sha256（若有），再改名。
 * 带断线重试：每次失败后从 .part 大小续传（Range），最多 maxTries 次；
 * 45s 无数据视为断流，主动断开以触发续传。
 */
export async function downloadFile(opts: {
  url: string
  dest: string
  expectedSize?: number
  sha256?: string
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
  /** 断线重试次数（默认 5 次，每次续传） */
  maxTries?: number
}): Promise<void> {
  const maxTries = opts.maxTries ?? 5
  let lastErr: Error | null = null
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    try {
      await downloadOnce(opts)
      return
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
      lastErr = e as Error
      if (attempt >= maxTries) break
      await new Promise((r) => setTimeout(r, 1200 * attempt))
    }
  }
  throw lastErr ?? new Error('下载失败')
}

async function downloadOnce(opts: {
  url: string
  dest: string
  expectedSize?: number
  sha256?: string
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
}): Promise<void> {
  const part = opts.dest + '.part'
  fs.mkdirSync(path.dirname(opts.dest), { recursive: true })
  let received = fs.existsSync(part) ? fs.statSync(part).size : 0
  let total = opts.expectedSize ?? 0
  opts.signal?.throwIfAborted()
  if (total > 0 && received === total) {
    finishPart(part, opts.dest, opts.sha256)
    opts.onProgress?.(received, total)
    return
  }
  if (total > 0 && received > total) {
    fs.rmSync(part, { force: true })
    received = 0
  }

  const res = await fetch(opts.url, {
    headers: received > 0 ? { Range: `bytes=${received}-` } : {},
    signal: opts.signal,
    redirect: 'follow'
  })
  if (res.status === 416) {
    const size = Number(/bytes\s+\*\/(\d+)/i.exec(res.headers.get('content-range') ?? '')?.[1])
    await res.body?.cancel()
    if (received > 0 && received === size && (!opts.expectedSize || size === opts.expectedSize)) {
      finishPart(part, opts.dest, opts.sha256)
      opts.onProgress?.(received, size)
      return
    }
    fs.rmSync(part, { force: true })
    throw new Error('续传文件大小不符，已重置下载')
  }
  if (!res.ok) {
    await res.body?.cancel()
    throw new Error(`HTTP ${res.status} ${res.statusText}`)
  }
  if (res.status === 200 && received > 0) {
    // 服务器忽略了 Range → 从头来，丢弃旧 .part
    received = 0
    fs.rmSync(part, { force: true })
  }
  const cr = res.headers.get('content-range')
  if (cr) {
    const m = /bytes\s+(\d+)-\d+\/(\d+)/.exec(cr)
    if (!m || Number(m[1]) !== received) {
      await res.body?.cancel()
      fs.rmSync(part, { force: true })
      throw new Error('续传响应范围不符，已重置下载')
    }
    total = Number(m[2])
  } else if (res.headers.get('content-length')) {
    total = received + parseInt(res.headers.get('content-length')!, 10)
  }
  if (total > 0 && received === total) {
    await res.body?.cancel()
    finishPart(part, opts.dest, opts.sha256)
    return
  }

  const body = res.body
  if (!body) throw new Error('响应体为空')
  // 4 MB 写缓冲：16 KB 默认值在 Windows 用户目录下会被杀软逐次扫描拖到 ~0.3 MB/s，
  // 实测 4 MB 可恢复到 ~3.4 MB/s（同一网络条件下）。
  const out = fs.createWriteStream(part, { flags: received > 0 ? 'a' : 'w', highWaterMark: 4 * 1024 * 1024 })
  const stream = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
  let lastReport = 0
  let lastByteAt = Date.now()
  const watchdog = setInterval(() => {
    if (Date.now() - lastByteAt > 45_000) stream.destroy(new Error('下载停滞（45s 无数据）'))
  }, 5_000)
  watchdog.unref()

  stream.on('data', (chunk: Buffer) => {
    received += chunk.length
    lastByteAt = Date.now()
    if (opts.onProgress && Date.now() - lastReport > 300) {
      lastReport = Date.now()
      opts.onProgress(received, total)
    }
  })
  try {
    await pipeline(stream, out, { signal: opts.signal })
  } finally {
    clearInterval(watchdog)
  }

  if (opts.expectedSize && received !== opts.expectedSize) {
    throw new Error(`大小不符：${received} != ${opts.expectedSize}`)
  }
  finishPart(part, opts.dest, opts.sha256)
}

/** 校验 sha256（块读，避免整文件进内存）后改名 */
function finishPart(part: string, dest: string, sha256?: string): void {
  if (sha256) {
    const hash = crypto.createHash('sha256')
    const fd = fs.openSync(part, 'r')
    try {
      const buf = Buffer.alloc(4 * 1024 * 1024)
      let n: number
      while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n))
    } finally {
      fs.closeSync(fd)
    }
    const got = hash.digest('hex')
    if (got.toLowerCase() !== sha256.toLowerCase()) {
      fs.rmSync(part, { force: true })
      throw new Error(`SHA-256 校验失败：${got}`)
    }
  }
  fs.renameSync(part, dest)
}

/** 用 PowerShell Expand-Archive 解压（Windows 自带，避免额外依赖） */
export function unzip(zipPath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
      ],
      { windowsHide: true }
    )
      .on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`解压失败 code=${code}`))))
      .on('error', reject)
  })
}

export function findLlamaServer(dir: string): string | null {
  const stack = [dir]
  while (stack.length) {
    const d = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (e.isFile() && e.name.toLowerCase() === 'llama-server.exe') return p
      if (e.isDirectory()) stack.push(p)
    }
  }
  return null
}

export interface InstallResult {
  version: string
  dir: string
  serverPath: string
  backend: EngineBackend
  source: string
  /** CUDA 运行时来源目录（null = 非 CUDA 或系统已可解析） */
  cudaRuntimeFrom: string | null
  note: string
  /** 引擎分支（镜像安装时通常为 stock；PrismML 发行版为 prism） */
  provider?: 'stock' | 'prism'
  /** llama.cpp 构建号 */
  build?: number
}

/**
 * 从镜像源安装 llama.cpp。
 * @param enginesRoot 引擎根目录（版本子目录建在 `llama.cpp/<version>`）
 */
export async function installFromMirror(opts: {
  enginesRoot: string
  backend: EngineBackend
  onStatus: (s: string) => void
  onProgress?: (received: number, total: number) => void
  signal?: AbortSignal
  sourceIndex?: number
}): Promise<InstallResult> {
  const { enginesRoot, onStatus, onProgress, signal } = opts
  let backend = opts.backend
  let cudaRuntimeFrom: string | null = null
  let note = ''

  if (backend === 'cuda') {
    cudaRuntimeFrom = findCudaRuntimeDlls()
    if (!cudaRuntimeFrom) {
      note = '本机未找到 CUDA 12 运行时（cublas/cudart），已降级 Vulkan'
      backend = 'vulkan'
      onStatus(note)
    } else {
      onStatus(`复用本机 CUDA 运行时：${cudaRuntimeFrom}`)
    }
  }

  const sources = opts.sourceIndex != null ? ENGINE_SOURCES.slice(opts.sourceIndex) : ENGINE_SOURCES
  let lastErr: Error | null = null
  for (const source of sources) {
    try {
      let version: string
      let filename: string
      let url: string
      let size = 0
      let sha256: string | undefined

      if (source.kind === 'manifest') {
        onStatus(`获取清单：${source.label}`)
        const murl = manifestUrl(source)
        if (!murl) throw new Error('清单地址为空')
        const mres = await fetch(murl, { signal, redirect: 'follow' })
        if (!mres.ok) throw new Error(`HTTP ${mres.status}`)
        const manifest = (await mres.json()) as EngineManifest
        const file = pickManifestFile(manifest, backend)
        if (!file) throw new Error(`${backend} 包不在该源中`)
        version = manifest.version || 'unknown'
        filename = file.filename
        url = assetUrl(source, file.filename)
        size = file.size
        sha256 = file.sha256
      } else {
        onStatus(`查询官方发行版：${source.label}`)
        const asset = await resolveGithubAsset(source, backend)
        if (!asset) throw new Error(`官方发行版中没有 ${backend} 包`)
        version = asset.version
        filename = asset.filename
        url = asset.url
        size = asset.size
      }

      if (!/^[a-zA-Z0-9._-]+$/.test(version) || path.basename(filename) !== filename || /[\\/]/.test(filename)) {
        throw new Error('引擎清单版本或文件名无效')
      }
      const root = path.join(enginesRoot, 'llama.cpp')
      const destDir = path.join(root, `${version}-${backend}`)
      const existing = findLlamaServer(destDir)
      if (existing) {
        return {
          version,
          dir: destDir,
          serverPath: existing,
          backend,
          source: source.id,
          cudaRuntimeFrom,
          note
        }
      }

      const downloadDir = path.join(enginesRoot, '.downloads', `${version}-${backend}`)
      fs.mkdirSync(downloadDir, { recursive: true })
      const zipPath = path.join(downloadDir, filename)
      if (!fs.existsSync(zipPath)) {
        onStatus(`下载 ${filename}（${(size / 1e6).toFixed(0)} MB）`)
        await downloadFile({ url, dest: zipPath, expectedSize: size || undefined, sha256, onProgress, signal })
      }
      fs.mkdirSync(root, { recursive: true })
      const staging = fs.mkdtempSync(path.join(enginesRoot, '.llama-install-'))
      try {
        onStatus('解压…')
        await unzip(zipPath, staging)
        signal?.throwIfAborted()
        const stagedServer = findLlamaServer(staging)
        if (!stagedServer) throw new Error('解压后未找到 llama-server.exe')
        if (backend === 'cuda' && cudaRuntimeFrom) {
          for (const dll of CUDA_RUNTIME_DLLS) {
            const from = path.join(cudaRuntimeFrom, dll)
            if (fs.existsSync(from)) fs.copyFileSync(from, path.join(path.dirname(stagedServer), dll))
          }
        }
        fs.renameSync(staging, destDir)
        const serverPath = path.join(destDir, path.relative(staging, stagedServer))
        onStatus(`就绪：llama.cpp ${version}（${backend.toUpperCase()}）`)
        return { version, dir: destDir, serverPath, backend, source: source.id, cudaRuntimeFrom, note }
      } finally {
        fs.rmSync(staging, { recursive: true, force: true })
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e
      lastErr = e as Error
      onStatus(`源失败（${source.label}）：${lastErr.message}，尝试下一个…`)
    }
  }
  throw lastErr ?? new Error('所有源均不可用')
}
