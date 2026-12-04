import * as fs from 'fs'
import * as path from 'path'
import type { LlamaInstall } from '../../shared/types'
import type { GgufInfo } from './ggufScanner'
import { downloads } from './downloader'
import { chooseBackend } from './gpuDetect'
import {
  ENGINE_SOURCES,
  findLlamaServer,
  installFromMirror,
  parseEngineBuild,
  type EngineBackend
} from './engineInstall'
import { settings } from './settings'

export type { LlamaInstall }
export { parseEngineBuild } from './engineInstall'

export type EngineProvider = 'stock' | 'prism'

export interface EngineSelection {
  install?: LlamaInstall
  error?: string
}

/** `prism-b12232-...` 目录属于 PrismML 分支，其余视为官方主线 */
export function engineProviderFromTag(tag: string): EngineProvider {
  return /^prism-/i.test(tag) ? 'prism' : 'stock'
}

function installProvider(install: LlamaInstall): EngineProvider {
  if (install.provider === 'stock' || install.provider === 'prism') return install.provider
  return engineProviderFromTag(install.tag ?? '')
}

function installBuild(install: LlamaInstall): number | null {
  if (typeof install.build === 'number' && Number.isFinite(install.build)) return install.build
  return parseEngineBuild(install.tag ?? '')
}

/** 按 llama-server.exe 同目录的 DLL 判定实际后端 */
function detectInstalledBackend(serverDir: string): { backend: EngineBackend; note: string } {
  const has = (name: string): boolean => {
    try {
      return fs.existsSync(path.join(serverDir, name))
    } catch {
      return false
    }
  }
  const cuda = ['cublas64_12.dll', 'cublasLt64_12.dll', 'cudart64_12.dll', 'ggml-cuda.dll'].some(has)
  const vulkan = ['ggml-vulkan.dll', 'vulkan-1.dll', 'ggml-vulkan.exe'].some(has)
  if (cuda) return { backend: 'cuda', note: 'CUDA 运行时已就位' }
  if (vulkan) return { backend: 'vulkan', note: 'Vulkan 运行时已就位' }
  return { backend: 'cpu', note: '' }
}

function backendRank(backend: string, preferred: string): number {
  if (preferred !== 'auto' && backend === preferred) return 0
  if (backend === 'cuda') return 1
  if (backend === 'vulkan') return 2
  if (backend === 'cpu') return 4
  return 3
}

/**
 * 扫描 `engines/llama.cpp/<tag>-<backend>` 下的全部可用引擎。
 * provider/build 从目录名推断（旧安装没有元数据也能识别）。
 */
export function listInstalledEngines(): LlamaInstall[] {
  const root = path.join(settings.get().engineDir, 'llama.cpp')
  if (!fs.existsSync(root)) return []
  let names: string[]
  try {
    names = fs.readdirSync(root)
  } catch {
    return []
  }
  const preferred = settings.get().backend
  const out: LlamaInstall[] = []
  const seen = new Set<string>()
  for (const name of names) {
    const dir = path.join(root, name)
    try {
      if (!fs.statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const serverPath = findLlamaServer(dir)
    if (!serverPath) continue
    const uniqueKey = serverPath.toLowerCase()
    if (seen.has(uniqueKey)) continue
    seen.add(uniqueKey)
    const provider = engineProviderFromTag(name)
    const build = parseEngineBuild(name, provider)
    const backend = detectInstalledBackend(path.dirname(serverPath))
    const formats =
      provider === 'prism'
        ? ['GGUF', 'Q2_0', 'TQ1_0', 'TQ2_0', 'PTQ1_0', 'PQ2_0']
        : build != null && build >= 11556
          ? ['GGUF', 'Q2_0', 'TQ1_0', 'TQ2_0']
          : ['GGUF', 'TQ1_0', 'TQ2_0']
    out.push({
      tag: name,
      dir,
      serverPath,
      backend: backend.backend,
      backendNote: backend.note,
      provider,
      formats,
      ...(build != null ? { build } : {})
    })
  }
  return out.sort((a, b) => {
    const ab = installBuild(a) ?? -1
    const bb = installBuild(b) ?? -1
    if (bb !== ab) return bb - ab
    const ar = backendRank(a.backend, preferred)
    const br = backendRank(b.backend, preferred)
    if (ar !== br) return ar - br
    const ap = installProvider(a) === 'stock' ? 0 : 1
    const bp = installProvider(b) === 'stock' ? 0 : 1
    if (ap !== bp) return ap - bp
    return a.tag.localeCompare(b.tag)
  })
}

/** 已安装的最新引擎（兼容旧调用方：UI 展示 / 自检 / embedding） */
export function installedLlama(): LlamaInstall | null {
  return listInstalledEngines()[0] ?? null
}

/** 当前最新引擎的构建号（供 UI 判断 Q2_0 等格式兼容性） */
export function currentEngineBuild(): number | null {
  const install = installedLlama()
  return install ? installBuild(install) : null
}

const Q2_0_MIN_BUILD = 11556
const PRISM_PRIVATE_TYPES = [142, 143] // PQ2_0 / PTQ1_0

/**
 * 为具体模型选择引擎：
 *  - PTQ1_0/PQ2_0 只能由 PrismML 分支加载；
 *  - Q2_0 需要 b11556+；
 *  - 优先 preferredBackend，其次 GPU 后端、官方主线，最后取最新构建。
 */
export function selectEngineForModel(
  info: GgufInfo,
  installs?: LlamaInstall[],
  preferredBackend?: string
): EngineSelection {
  const available = installs ?? listInstalledEngines()
  const types = Array.isArray(info?.types) ? info.types : []
  const unsupported = Array.isArray(info?.unsupportedTypes) ? info.unsupportedTypes : []
  const label = (info?.quantLabel ?? '').toUpperCase()
  const requiresPrism =
    info?.requiredEngine === 'prism' ||
    unsupported.some((t) => PRISM_PRIVATE_TYPES.includes(t)) ||
    types.some((t) => PRISM_PRIVATE_TYPES.includes(t)) ||
    /(^|[^A-Z0-9])P(?:TQ1_0|Q2_0)\b/i.test(label)
  // 注意 TQ2_0 也包含 "Q2_0" 子串，这里只认独立 token / 张量类型 42。
  const isQ2_0 = types.includes(42) || /(^|[^A-Z0-9])Q2_0\b/i.test(label)
  const minBuild = Math.max(info?.minBuild ?? 0, isQ2_0 ? Q2_0_MIN_BUILD : 0)

  const preferred =
    typeof preferredBackend === 'string' &&
    preferredBackend !== 'auto' &&
    preferredBackend !== 'unknown' &&
    preferredBackend.trim()
      ? preferredBackend.trim().toLowerCase()
      : ''

  if (!available.length) {
    if (requiresPrism) {
      return {
        error:
          '该模型使用 PrismML 私有量化（PTQ1_0/PQ2_0），需要 PrismML 分支引擎。' +
          '请到 模型 → 推理引擎 安装 PrismML 版本后重试。'
      }
    }
    if (isQ2_0) {
      return {
        error: `Q2_0 模型需要 llama.cpp b${Q2_0_MIN_BUILD} 或更新版本。请先在 模型 → 推理引擎 安装新版引擎。`
      }
    }
    return { error: '尚未安装 llama.cpp 引擎，请先在 模型 → 推理引擎 中安装。' }
  }

  const candidates: { install: LlamaInstall; build: number | null; provider: EngineProvider }[] = []
  for (const install of available) {
    const provider = installProvider(install)
    const build = installBuild(install)
    if (requiresPrism && provider !== 'prism') continue
    if (minBuild > 0 && (build == null || build < minBuild)) continue
    candidates.push({ install, build, provider })
  }

  if (!candidates.length) {
    const hasPrism = available.some((i) => installProvider(i) === 'prism')
    if (requiresPrism && !hasPrism) {
      return {
        error:
          '该模型使用 PrismML 私有量化（PTQ1_0/PQ2_0），但当前未安装 PrismML 引擎。' +
          '请到 模型 → 推理引擎 安装 PrismML 版本后重试。'
      }
    }
    if (minBuild > 0) {
      const newest = available.reduce<number | null>((max, install) => {
        const build = installBuild(install)
        if (build == null) return max
        return max == null || build > max ? build : max
      }, null)
      return {
        error:
          `Q2_0 模型需要 llama.cpp b${minBuild} 或更新版本` +
          `（当前最高 ${newest != null ? `b${newest}` : '未知'}）。请升级引擎后重试。`
      }
    }
    return { error: '没有可加载该模型的引擎安装，请检查 模型 → 推理引擎。' }
  }

  candidates.sort((a, b) => {
    const aPreferred = preferred && a.install.backend === preferred ? 0 : 1
    const bPreferred = preferred && b.install.backend === preferred ? 0 : 1
    if (aPreferred !== bPreferred) return aPreferred - bPreferred
    const aGpu = a.install.backend === 'cuda' || a.install.backend === 'vulkan' ? 0 : 1
    const bGpu = b.install.backend === 'cuda' || b.install.backend === 'vulkan' ? 0 : 1
    if (aGpu !== bGpu) return aGpu - bGpu
    const aProvider = a.provider === 'stock' ? 0 : 1
    const bProvider = b.provider === 'stock' ? 0 : 1
    if (aProvider !== bProvider) return aProvider - bProvider
    const aBuild = a.build ?? -1
    const bBuild = b.build ?? -1
    if (bBuild !== aBuild) return bBuild - aBuild
    const aBackend = a.install.backend === 'cuda' ? 0 : a.install.backend === 'vulkan' ? 1 : 2
    const bBackend = b.install.backend === 'cuda' ? 0 : b.install.backend === 'vulkan' ? 1 : 2
    if (aBackend !== bBackend) return aBackend - bBackend
    return a.install.tag.localeCompare(b.install.tag)
  })
  return { install: candidates[0].install }
}

/**
 * 安装 llama.cpp 引擎包：
 *  GPU 检测 → 选后端 → 多源（HF 镜像优先）下载 + sha256 校验 → 解压 → CUDA 运行时就位。
 *  注：安装用的是独立下载器（带校验），不走全局 downloads 的进度通道；
 *  进度通过 onStatus 文本回传，满足 M0 UI 展示需要。
 */
let installing: Promise<LlamaInstall> | null = null

export function installLlama(
  onStatus: (s: string) => void,
  signal?: AbortSignal
): Promise<LlamaInstall> {
  if (installing) return installing
  const operation = installLlamaInternal(onStatus, signal)
  installing = operation
  void operation.finally(() => {
    if (installing === operation) installing = null
  }).catch(() => undefined)
  return operation
}

async function installLlamaInternal(
  onStatus: (s: string) => void,
  signal?: AbortSignal
): Promise<LlamaInstall> {
  const cfg = settings.get()
  onStatus('检测 GPU…')
  const choice = await chooseBackend(cfg.backend)
  const backend: EngineBackend = choice.backend

  let lastLine = 0
  const result = await installFromMirror({
    enginesRoot: cfg.engineDir,
    backend,
    onStatus,
    signal,
    onProgress: (received, total) => {
      if (Date.now() - lastLine > 1000) {
        lastLine = Date.now()
        const mb = (received / 1e6).toFixed(0)
        const totalMb = total ? (total / 1e6).toFixed(0) : '?'
        onStatus(`下载中 ${mb} / ${totalMb} MB`)
      }
    }
  })
  void downloads
  void ENGINE_SOURCES
  return {
    tag: result.version,
    dir: result.dir,
    serverPath: result.serverPath,
    backend: result.backend,
    backendNote: result.note,
    provider: result.provider ?? 'stock',
    build: result.build ?? parseEngineBuild(result.version) ?? undefined
  }
}

/** 应用数据根（模型目录等） */
export function appRoot(): string {
  return settings.get().engineDir
}
