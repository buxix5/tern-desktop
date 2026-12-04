import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as net from 'net'
import * as path from 'path'
import type { EngineState, LlamaInstall, ModelEntry } from '../../shared/types'
import { findBitnetServer } from './bitnet'
import { listInstalledEngines, selectEngineForModel } from './enginePackages'
import { scanGgufSafe } from './ggufScanner'
import { settings } from './settings'
import { stopEmbedding } from './embedding'

export type { EngineState, ModelEntry }

interface LoadedInstance {
  proc: ChildProcess
  port: number
  modelPath: string
  ngl: number
}

const state: EngineState = {
  status: 'idle',
  port: null,
  modelFile: null,
  modelPath: null,
  ngl: 0,
  backend: '',
  note: '',
  error: null,
  vision: false,
  loras: [],
  logTail: []
}

let instance: LoadedInstance | null = null
let idleTimer: NodeJS.Timeout | null = null
let loadQueue: Promise<void> = Promise.resolve()
let loadGeneration = 0
let stopping: Promise<void> | null = null
let activeInference = 0
const stateListeners = new Set<(s: EngineState) => void>()

function pushLog(line: string): void {
  state.logTail.push(line)
  if (state.logTail.length > 80) state.logTail.shift()
}

function publish(): void {
  for (const l of stateListeners) l({ ...state, logTail: [...state.logTail] })
}

export function onEngineState(fn: (s: EngineState) => void): () => void {
  stateListeners.add(fn)
  fn({ ...state, logTail: [...state.logTail] })
  return () => {
    stateListeners.delete(fn)
  }
}

export function getEngineState(): EngineState {
  return { ...state, logTail: [...state.logTail] }
}

/** 记录最近活动时间，用于空闲卸载 */
let lastActivity = Date.now()
export function touch(): void {
  lastActivity = Date.now()
}

/** Mark one inference as active and return an idempotent release function. */
export function beginInference(): () => void {
  activeInference++
  touch()
  let released = false
  return () => {
    if (released) return
    released = true
    activeInference = Math.max(0, activeInference - 1)
    touch()
  }
}

function armIdleTimer(): void {
  if (idleTimer) clearInterval(idleTimer)
  idleTimer = setInterval(() => {
    const minutes = settings.get().idleUnloadMinutes
    if (minutes <= 0 || state.status !== 'ready' || activeInference > 0) return
    if (Date.now() - lastActivity > minutes * 60_000) {
      void stopModel('空闲自动卸载')
    }
  }, 30_000)
  idleTimer.unref()
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

async function waitHealthy(proc: ChildProcess, port: number, timeoutMs = 300_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastErr = ''
  while (Date.now() < deadline) {
    if (instance?.proc !== proc) {
      const tail = state.logTail.slice(-3).join(' | ')
      throw new Error(`llama-server 加载已被取消${tail ? `：${tail}` : ''}`)
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) return
      const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
      lastErr = j.error?.message ?? ''
    } catch {
      lastErr = '等待 llama-server 启动…'
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  throw new Error(`模型加载超时 ${lastErr}`)
}

export interface LoadOptions {
  modelPath: string
  backend: string
  contextLength?: number
  /** 覆盖设置里的 GPU offload 层数（0 = CPU） */
  gpuLayers?: number
}

export async function loadModel(opts: LoadOptions): Promise<EngineState> {
  const generation = loadGeneration
  const run = loadQueue.then(() => loadModelInternal(opts, generation))
  loadQueue = run.then(() => undefined, () => undefined)
  return run
}

async function loadModelInternal(opts: LoadOptions, generation: number): Promise<EngineState> {
  if (generation !== loadGeneration) throw new Error('模型加载已被取消')
  await stopCurrentModel('切换模型')
  if (generation !== loadGeneration) throw new Error('模型加载已被取消')
  if (!fs.existsSync(opts.modelPath)) {
    const err = `模型文件不存在：${opts.modelPath}`
    state.status = 'error'
    state.error = err
    publish()
    throw new Error(err)
  }

  const cfg = settings.get()
  state.modelPath = opts.modelPath
  state.modelFile = path.basename(opts.modelPath)
  state.error = null
  state.logTail = []

  // 先读 GGUF 头，再按模型格式选择引擎（PrismML 私有格式不能交给主线）。
  const info = scanGgufSafe(opts.modelPath)
  const isBitnetArch = info.architecture.toLowerCase().includes('bitnet')
  const bitnetServer = isBitnetArch ? findBitnetServer() : null
  if (isBitnetArch && !bitnetServer) {
    const err =
      '这是微软官方 BitNet 架构（i2_s）模型，主线 llama.cpp 无法加载。' +
      '请到 设置 → BitNet 引擎 构建 bitnet.cpp（需 clang ≥ 18），或改用 TQ1_0/TQ2_0 三值 GGUF。'
    state.status = 'error'
    state.note = ''
    state.error = err
    publish()
    throw new Error(err)
  }

  let install: LlamaInstall | null = null
  let selectionError = ''
  if (bitnetServer) {
    // bitnet.cpp 自带引擎；仅用于状态展示，不强制要求 llama.cpp 安装。
    install = listInstalledEngines()[0] ?? null
  } else {
    const preferredBackend =
      opts.backend === 'cuda' || opts.backend === 'vulkan' || opts.backend === 'cpu'
        ? opts.backend
        : cfg.backend
    const selection = selectEngineForModel(info, listInstalledEngines(), preferredBackend)
    install = selection.install ?? null
    selectionError = selection.error ?? ''
  }
  if (!install && !bitnetServer) {
    const err = selectionError || '尚未安装 llama.cpp 引擎'
    state.status = 'error'
    state.note = ''
    state.error = err
    publish()
    throw new Error(err)
  }
  const serverExe = bitnetServer ?? install!.serverPath

  state.status = 'starting'
  state.backend = bitnetServer
    ? 'cpu'
    : opts.backend === 'cpu'
      ? 'cpu'
      : install && install.backend !== 'unknown'
        ? install.backend
        : opts.backend
  state.note = ''
  publish()

  // 默认有 GPU 后端就整卡 offload（三值 TQ1_0/TQ2_0 也一样；b9637 的 CUDA 已能加载 TQ 层）。
  // 分片模型的第一片可能不含 TQ 张量，所以同时看文件名。
  const ternaryByName = /(^|[^A-Za-z0-9])TQ[12]_0/i.test(path.basename(opts.modelPath))
  const isTernary = info.ternary || ternaryByName
  const gpuBackend = state.backend === 'cuda' || state.backend === 'vulkan'
  // bitnet.cpp 默认按 CPU 构建，交给它时保持 -ngl 0；CPU 后端同样 0。
  const requestedNgl = Number(opts.gpuLayers ?? cfg.gpuLayers)
  const ngl =
    bitnetServer || !gpuBackend
      ? 0
      : Number.isFinite(requestedNgl)
        ? Math.max(0, Math.floor(requestedNgl))
        : 99

  const notes: string[] = []
  if (bitnetServer) {
    notes.push('引擎：bitnet.cpp（CPU，-ngl 0）')
  } else if (install) {
    const provider = install.provider ?? (/^prism-/i.test(install.tag) ? 'prism' : 'stock')
    const engineLabel = provider === 'prism' ? 'PrismML' : '官方'
    notes.push(
      `引擎：${engineLabel} llama.cpp ${install.tag}（${state.backend.toUpperCase()}，-ngl ${ngl}）`
    )
  }
  let quantNote = ''
  if (isTernary) {
    quantNote =
      info.ternaryKind === 'bitnet'
        ? '检测到 BitNet 架构：由 bitnet.cpp 引擎加载（默认 CPU 构建）'
        : gpuBackend
          ? '三值量化模型（TQ1_0/TQ2_0）：GPU 加载'
          : '三值量化模型（TQ1_0/TQ2_0）：未检测到 GPU 后端，CPU 加载'
  }
  if (info.lowBit && !info.ternary) {
    quantNote = gpuBackend ? '低比特模型（Q1_0/Q2_0）：GPU 加载' : '低比特模型（Q1_0/Q2_0）：CPU 加载'
  }
  if (quantNote) notes.push(quantNote)
  state.note = notes.join('；')

  const port = await pickFreePort()
  if (generation !== loadGeneration) throw new Error('模型加载已被取消')
  const ctx = opts.contextLength ?? cfg.contextLength
  const args = [
    '-m',
    opts.modelPath,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '-c',
    String(ctx),
    '--jinja',
    '-ngl',
    String(ngl),
    '--parallel',
    '1'
  ]
  if (ngl > 0) args.push('--flash-attn', 'auto')
  if (cfg.kvCacheType === 'q8_0') args.push('-ctk', 'q8_0', '-ctv', 'q8_0')

  // ---- 视觉投影器（mmproj） ----
  const mmproj = cfg.mmprojByModel[opts.modelPath] === '__auto'
    ? autoMmproj(opts.modelPath)
    : cfg.mmprojByModel[opts.modelPath] || autoMmproj(opts.modelPath)
  const vision = !!mmproj && fs.existsSync(mmproj)
  if (vision) args.push('--mmproj', mmproj as string)
  else args.push('--no-mmproj')

  // ---- LoRA 适配器（可多个）----
  // 注意：不能用 --lora-scaled，它按第一个冒号切 FNAME:SCALE，Windows 盘符 "C:" 会被误判；
  // 改为 --lora 加载（逗号分隔，路径原样），服务就绪后再 POST /lora-adapters 设置权重。
  const loras = (cfg.loraByModel[opts.modelPath] ?? []).filter((l) => l.path && fs.existsSync(l.path))
  if (loras.length) {
    args.push('--lora', loras.map((l) => l.path).join(','))
  }

  let proc: ChildProcess
  try {
    // bitnet.cpp 的 llama-server 兼容同一套 CLI 参数
    proc = spawn(serverExe, args, { windowsHide: true, cwd: path.dirname(serverExe) })
  } catch (e) {
    state.status = 'error'
    state.error = `启动 llama-server 失败：${(e as Error).message}`
    publish()
    throw new Error(state.error)
  }

  instance = { proc, port, modelPath: opts.modelPath, ngl }
  if (generation !== loadGeneration) {
    try {
      proc.kill()
    } catch {
      /* 已退出 */
    }
    throw new Error('模型加载已被取消')
  }
  state.port = port
  state.ngl = ngl

  proc.stdout?.on('data', (d: Buffer) => {
    for (const line of d.toString().split(/\r?\n/)) if (line.trim()) pushLog(line.trim())
  })
  proc.stderr?.on('data', (d: Buffer) => {
    for (const line of d.toString().split(/\r?\n/)) if (line.trim()) pushLog(line.trim())
  })
  proc.on('error', (err) => {
    if (instance?.proc !== proc) return
    instance = null
    state.status = 'error'
    state.port = null
    state.error = `llama-server 进程错误：${err.message}`
    pushLog(state.error)
    publish()
  })
  proc.on('exit', (code) => {
    if (instance?.proc === proc) {
      instance = null
      state.status = 'idle'
      state.port = null
      pushLog(`llama-server 退出（code=${code ?? 'null'}）`)
      publish()
    }
  })

  state.vision = vision
  state.loras = loras.map((l) => path.basename(l.path))
  state.status = 'loading'
  publish()
  try {
    await waitHealthy(proc, port)
    if (generation !== loadGeneration || instance?.proc !== proc) throw new Error('模型加载已被取消')
    // LoRA 权重（llama-server 的 /lora-adapters：id 与 --lora 顺序一致）
    if (loras.length) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/lora-adapters`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(loras.map((l, i) => ({ id: i, scale: l.scale })))
        })
        pushLog(
          r.ok
            ? `LoRA 已挂载：${loras.map((l) => `${path.basename(l.path)}@${l.scale}`).join('，')}`
            : `LoRA 权重设置失败：HTTP ${r.status}`
        )
      } catch (e) {
        pushLog(`LoRA 权重设置失败：${(e as Error).message}`)
      }
    }
    if (generation !== loadGeneration || instance?.proc !== proc) throw new Error('模型加载已被取消')
    state.status = 'ready'
    touch()
    armIdleTimer()
    publish()
  } catch (e) {
    if (generation === loadGeneration) {
      await stopCurrentModel((e as Error).message)
      state.status = 'error'
      state.error = (e as Error).message
      publish()
    }
    throw e
  }
  return getEngineState()
}

export async function stopModel(reason = ''): Promise<void> {
  loadGeneration++
  await stopCurrentModel(reason)
}

function stopCurrentModel(reason: string): Promise<void> {
  if (stopping) return stopping
  const operation = stopCurrentProcess(reason)
  stopping = operation
  void operation.finally(() => {
    if (stopping === operation) stopping = null
  }).catch(() => undefined)
  return operation
}

async function stopCurrentProcess(reason: string): Promise<void> {
  const inst = instance
  if (!inst) {
    if (state.status !== 'idle') {
      state.status = 'idle'
      state.port = null
      publish()
    }
    return
  }
  instance = null
  const proc = inst.proc
  await new Promise<void>((resolve) => {
    const killTimer = setTimeout(() => {
      try {
        spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
      } catch {
        /* 已退出 */
      }
      resolve()
    }, 3000)
    proc.once('exit', () => {
      clearTimeout(killTimer)
      resolve()
    })
    try {
      proc.kill()
    } catch {
      clearTimeout(killTimer)
      resolve()
    }
  })
  if (reason) pushLog(`已停止模型（${reason}）`)
  state.status = 'idle'
  state.port = null
  state.vision = false
  state.loras = []
  publish()
}

export async function stopAll(): Promise<void> {
  if (idleTimer) {
    clearInterval(idleTimer)
    idleTimer = null
  }
  await Promise.all([stopModel('应用退出'), stopEmbedding()])
}

/** 扫描模型目录里的视觉投影器（mmproj / projector） */
export function listProjectors(): ModelEntry[] {
  const dir = settings.get().modelsDir
  if (!fs.existsSync(dir)) return []
  const out: ModelEntry[] = []
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!f.isFile() || !f.name.toLowerCase().endsWith('.gguf')) continue
    if (!/mmproj|projector/i.test(f.name)) continue
    const p = path.join(dir, f.name)
    const info = scanGgufSafe(p)
    // 元数据显示是普通模型（扫描成功且没有视觉标记）→ 不当作投影器
    if (!info.projector && info.architecture) continue
    out.push({
      name: f.name,
      path: p,
      sizeBytes: info.fileSize,
      ternary: false,
      quant: info.quantLabel,
      architecture: info.architecture || 'mmproj',
      moe: false
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** 扫描 LoRA 适配器（GGUF，文件名含 lora / adapter，且元数据确认是适配器） */
export function listLoras(): ModelEntry[] {
  const dir = settings.get().modelsDir
  if (!fs.existsSync(dir)) return []
  const out: ModelEntry[] = []
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!f.isFile() || !f.name.toLowerCase().endsWith('.gguf')) continue
    if (!/lora|adapter|adaptor/i.test(f.name)) continue
    if (/mmproj|projector/i.test(f.name)) continue
    const p = path.join(dir, f.name)
    const info = scanGgufSafe(p)
    // 有些完整微调模型文件名也带 lora：元数据显示是普通模型时排除
    if (!info.adapter && info.architecture) continue
    out.push({
      name: f.name,
      path: p,
      sizeBytes: info.fileSize,
      ternary: false,
      quant: info.quantLabel,
      architecture: 'lora',
      moe: false
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** 为模型自动寻找同名 mmproj（必须名字对应，否则宁可不挂：错挂会导致加载失败） */
export function autoMmproj(modelPath: string): string | null {
  const dir = path.dirname(modelPath)
  const base = path.basename(modelPath).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '')
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return null
  }
  const gguf = names.filter((n) => /\.gguf$/i.test(n) && /mmproj|projector/i.test(n))
  if (!gguf.length) return null
  const norm = (s: string): string => s.toLowerCase().replace(/\.gguf$/i, '').replace(/^mmproj[-_]?/, '')
  const lower = base.toLowerCase()
  const byModel = gguf.find((n) => {
    const nn = norm(n)
    if (!nn) return false
    return nn.includes(lower) || lower.includes(nn)
  })
  return byModel ? path.join(dir, byModel) : null
}

/**
 * 扫描模型目录里的 .gguf 文件（含头部信息）。
 * 分片模型（`xxx-00001-of-00005.gguf`）合并成一条：只列第一片，大小求和；
 * 三值判定除头部外再看整组文件名（分片可能把 TQ 张量放在后面的片里）。
 */
export function listModels(): ModelEntry[] {
  const dir = settings.get().modelsDir
  if (!fs.existsSync(dir)) return []
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.gguf'))
    .map((f) => f.name)
    // embedding / 生图 / LoRA 适配器不当作聊天模型列出（各有专门入口）
    .filter((n) => !/embed|bge|gte-|nomic/i.test(n))
    .filter((n) => !/lora|adapter|adaptor/i.test(n))
    .filter((n) => !/stable-diffusion|sd-v[0-9]|sd15|sd-turbo|sdxl|dreamshaper|anything-v|deliberate/i.test(n))

  interface Group {
    first: string
    totalSize: number
    baseName: string
    shards: string[]
  }
  const groups = new Map<string, Group>()
  const singles: string[] = []

  const SHARD = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i
  for (const name of files) {
    const m = SHARD.exec(name)
    if (!m) {
      singles.push(name)
      continue
    }
    const key = m[1]
    const idx = parseInt(m[2], 10)
    const g = groups.get(key) ?? { first: name, totalSize: 0, baseName: key, shards: [] }
    g.totalSize += fs.statSync(path.join(dir, name)).size
    g.shards.push(name)
    if (idx === 1) g.first = name
    groups.set(key, g)
  }

  const out: ModelEntry[] = []
  for (const name of singles) {
    const p = path.join(dir, name)
    const info = scanGgufSafe(p)
    if (info.projector || info.diffusion) continue // mmproj / 生图模型不单独列出
    out.push({
      name,
      path: p,
      sizeBytes: info.fileSize,
      ternary: info.ternary,
      quant: info.quantLabel,
      architecture: info.architecture,
      moe: info.moe
    })
  }
  for (const g of groups.values()) {
    const p = path.join(dir, g.first)
    const info = scanGgufSafe(p)
    if (info.diffusion) continue
    const totalShards = Math.max(...g.shards.map((s) => parseInt(SHARD.exec(s)![3], 10)))
    if (g.shards.length < totalShards) continue // 还没下全，不列出
    const ternaryByName = /TQ1_0|TQ2_0|bitnet/i.test(g.baseName)
    out.push({
      name: g.first.replace(/-00001-of-\d{5}\.gguf$/i, '') + ' (分片)',
      path: p,
      sizeBytes: g.totalSize,
      ternary: info.ternary || ternaryByName,
      quant: /tq1_0/i.test(g.baseName) ? 'TQ1_0' : /tq2_0/i.test(g.baseName) ? 'TQ2_0' : info.quantLabel,
      architecture: info.architecture,
      moe: info.moe
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}
