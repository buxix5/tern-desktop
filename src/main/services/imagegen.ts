/**
 * 本地生图：stable-diffusion.cpp 的 sd-cli.exe 子进程。
 *
 * - 每次生成启动一次 CLI（SD1.5 Q4 在 GPU/Vulkan 上加载 1~3 s，可接受）
 * - 支持实时预览（--preview tae，写 preview.png，界面轮询显示）
 * - 输出 PNG 存到 userData/images，带参数 sidecar（便于复现/回溯）
 */
import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { app } from 'electron'
import type {
  ImageGenState,
  SdCatalog,
  SdCheckInput,
  SdCheckResult,
  SdComponent,
  SdComponentFile,
  SdLoraInfo,
  SdModelInfo
} from '../../shared/types'
import { settings } from './settings'
import { scanGgufSafe } from './ggufScanner'
import {
  checkSdInput,
  describeSdIssueZh,
  inspectSdFile,
  sdComponentInfo,
  sdModelInfo
} from './sdInspect'
import { detectNvidia } from './gpuDetect'

export type { ImageGenState, SdLoraInfo }

const state: ImageGenState = {
  status: 'idle',
  progress: 0,
  step: 0,
  totalSteps: 0,
  prompt: '',
  outputPath: null,
  previewPath: null,
  error: null
}

let proc: ChildProcess | null = null
const listeners = new Set<(s: ImageGenState) => void>()

export function onImageGenState(fn: (s: ImageGenState) => void): () => void {
  listeners.add(fn)
  fn({ ...state })
  return () => listeners.delete(fn)
}

export function getImageGenState(): ImageGenState {
  return { ...state }
}

function publish(): void {
  for (const l of listeners) l({ ...state })
}

export function sdDir(): string {
  return path.join(settings.get().engineDir, 'sd')
}

export function findSdCli(): string | null {
  const dir = sdDir()
  if (!fs.existsSync(dir)) return null
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name)
    if (f.isFile() && f.name.toLowerCase() === 'sd-cli.exe') return p
    if (f.isDirectory()) {
      const nested = path.join(p, 'sd-cli.exe')
      if (fs.existsSync(nested)) return nested
    }
  }
  return null
}

/** 模型目录里可当生图 checkpoint 的文件（GGUF / safetensors / ckpt） */
export function listSdModelInfos(): SdModelInfo[] {
  const dir = settings.get().modelsDir
  if (!fs.existsSync(dir)) return []
  const out: SdModelInfo[] = []
  for (const p of walkFiles(dir, ['.gguf', '.safetensors', '.ckpt'], 0)) {
    const name = path.basename(p)
    if (NON_SD_NAME.test(name)) continue
    if (/-\d{5}-of-\d{5}\.gguf$/i.test(name) && !/-00001-of-\d{5}\.gguf$/i.test(name)) continue
    const info = sdModelInfo(p)
    if (!info) continue
    const inSdDir = /^sd[\\/]/i.test(path.relative(dir, p))
    if (info.family === 'other' && !inSdDir && !SD_NAME.test(name)) continue
    out.push(info)
  }
  const rank = (m: SdModelInfo): number => {
    // 自带 VAE + 文本编码器的模型最省事，排前面；其次是 SD1.5（快）
    const selfContained = m.diffusionOnly ? 1 : 0
    const family = /sd15/.test(m.family) ? 0 : m.family === 'sdxl' ? 1 : 2
    return selfContained * 10 + family
  }
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

/** 兼容旧调用：只要路径 */
export function listSdModels(): string[] {
  return listSdModelInfos().map((m) => m.path)
}

/** 模型目录里能当组件用的文件（VAE / CLIP / T5 / LLM 编码器） */
export function listSdComponentFiles(): SdComponentFile[] {
  const dir = settings.get().modelsDir
  if (!fs.existsSync(dir)) return []
  const out: SdComponentFile[] = []
  for (const p of walkFiles(dir, ['.gguf', '.safetensors', '.ckpt', '.pt', '.bin'], 0)) {
    const name = path.basename(p)
    if (/-\d{5}-of-\d{5}\.gguf$/i.test(name)) continue
    const info = sdComponentInfo(p)
    if (info) out.push(info)
  }
  return out.sort((a, b) => b.roles.length - a.roles.length || a.name.localeCompare(b.name))
}

/** LoRA / 组件 / 引擎 / 硬件一次取全，供生图页做提醒与下拉 */
export async function sdCatalog(): Promise<SdCatalog> {
  const cfg = settings.get()
  const models = listSdModelInfos()
  const components = listSdComponentFiles()
  const loras = new Set(listSdLoras().map((l) => path.resolve(l.path)))
  const strayLoras: string[] = []
  for (const p of walkFiles(cfg.modelsDir, ['.safetensors', '.gguf', '.pt', '.bin'], 1)) {
    if (loras.has(path.resolve(p))) continue
    const inspect = inspectSdFile(p)
    if (inspect?.adapter) strayLoras.push(p)
  }
  const gpu = await detectNvidia()
  return {
    models,
    components,
    engineInstalled: !!findSdCli(),
    engineDir: sdDir(),
    modelsDir: cfg.modelsDir,
    strayLoras,
    vramMB: gpu?.vramMB ?? null,
    ramMB: Math.round(os.totalmem() / 1024 / 1024)
  }
}

/** 生成前自检（渲染端每次改动后调用；主进程 generateImage 也会兜底再查一次） */
export function checkImageGen(input: SdCheckInput): SdCheckResult {
  const model = input.modelPath ? sdModelInfo(input.modelPath) : null
  const components: Record<string, SdComponentFile | null> = {}
  for (const [k, p] of Object.entries(input.components ?? {})) {
    if (!p) continue
    components[k] = sdComponentInfo(p)
  }
  return checkSdInput(input, {
    engineInstalled: !!findSdCli(),
    model,
    components,
    loras: listSdLoras(),
    vramMB: input.vramMB ?? null,
    ramMB: input.ramMB ?? Math.round(os.totalmem() / 1024 / 1024)
  })
}

// ---------------- LoRA ----------------

export function loraDir(): string {
  const dir = path.join(settings.get().modelsDir, 'loras')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** LoRA 底模：safetensors 元数据优先，其次 GGUF 架构；用于和当前模型比对 */
function loraBase(file: string): string | undefined {
  const inspect = inspectSdFile(file)
  if (!inspect) return undefined
  const meta = inspect.metadata
  const raw =
    meta.ss_base_model_version ??
    meta['modelspec.architecture'] ??
    meta.ss_sd_model_name ??
    ''
  if (typeof raw === 'string' && raw) return raw
  return inspect.arch || undefined
}

export function listSdLoras(): SdLoraInfo[] {
  const dir = loraDir()
  return walkFiles(dir, ['.safetensors', '.gguf', '.pt', '.bin'], 2)
    .map((p) => {
      const file = path.basename(p)
      const rel = path.relative(dir, p).replace(/\\/g, '/')
      return {
        name: rel.replace(/\.[^.]+$/, ''),
        file,
        path: p,
        sizeBytes: fs.statSync(p).size,
        base: loraBase(p)
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** 复制用户选择的 LoRA 到模型目录下的 loras/（重名时加序号）。 */
export function importSdLoras(files: string[]): SdLoraInfo[] {
  const dir = loraDir()
  for (const src of files) {
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) continue
    const ext = path.extname(src)
    const stem = path.basename(src, ext)
    let dest = path.join(dir, path.basename(src))
    let n = 2
    while (fs.existsSync(dest)) dest = path.join(dir, `${stem}_${n++}${ext}`)
    fs.copyFileSync(src, dest)
  }
  return listSdLoras()
}

const SD_NAME =
  /stable[-_ ]?diffusion|sdxl|sd[-_ ]?xl|sd[-_ ]?v?[123](?:[._-]|$)|sd[.-]?turbo|dreamshaper|anything(?:-v|_v|\d)|deliberate|flux|chroma|qwen[-_ ]?image|kolors|pixart|hunyuan[-_ ]?(?:image|dit)|hidream|lumina|playground(?:-v2)?|pony|noobai|realistic[-_ ]?vision|juggernaut|absolute[-_ ]?reality|epicrealism|meinamix|animagine|illustrious|stable[-_ ]?cascade|auraflow|sana/i
const NON_SD_NAME = /lora|lycoris|locon|adapter|mmproj|projector|embed|bge|gte-|nomic|clip[-_]|t5|vae|tokenizer|\.part$/i

function walkFiles(root: string, exts: string[], depth: number): string[] {
  if (depth > 3 || !fs.existsSync(root)) return []
  const out: string[] = []
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  for (const e of entries) {
    const p = path.join(root, e.name)
    if (e.isDirectory()) {
      if (/^loras?$/i.test(e.name) && depth === 0) continue
      out.push(...walkFiles(p, exts, depth + 1))
    } else if (e.isFile() && exts.includes(path.extname(e.name).toLowerCase())) {
      out.push(p)
    }
  }
  return out
}

export function imagesDir(): string {
  const d = path.join(app.getPath('userData'), 'images')
  fs.mkdirSync(d, { recursive: true })
  return d
}

export interface GenOptions {
  modelPath: string
  prompt: string
  negative?: string
  width?: number
  height?: number
  steps?: number
  cfgScale?: number
  seed?: number
  /** euler_a / dpm++2m 等（不传则由 sd.cpp 按模型选默认） */
  sampler?: string
  /** 把模型文件当作扩散模型加载（--diffusion-model），用于 Flux / Qwen-Image 等分离模型 */
  diffusionMode?: boolean
  /** 分离模型组件 */
  vaePath?: string
  clipLPath?: string
  clipGPath?: string
  t5xxlPath?: string
  llmPath?: string
  llmVisionPath?: string
  /** 图生图：参考图路径 + 重绘强度 */
  initImagePath?: string
  strength?: number
  /** 参考图（Flux Kontext / 编辑模型） */
  refImagePath?: string
  /** 生图 LoRA（文件在 modelsDir/loras） */
  loras?: { name: string; scale: number }[]
}

export function stopImageGen(): void {
  const p = proc
  if (!p) return
  proc = null
  try {
    spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true })
  } catch {
    /* 已退出 */
  }
  state.status = 'idle'
  state.error = '已取消'
  publish()
}

function parseProgress(line: string): void {
  // sd-cli 形如: "  |==>  │ 3/20 - 4.21s/it"
  const m = /(\d+)\s*\/\s*(\d+)\s*-\s*[\d.]+s\/it/.exec(line) ?? /step[s]?\s+(\d+)\s*\/\s*(\d+)/i.exec(line)
  if (m) {
    state.step = parseInt(m[1], 10)
    state.totalSteps = parseInt(m[2], 10)
    state.progress = state.totalSteps ? state.step / state.totalSteps : 0
    publish()
  }
}

/** 生成一张图。返回输出 PNG 路径。 */
export async function generateImage(opts: GenOptions): Promise<string> {
  if (proc) throw new Error('已有生成任务在跑')
  const exe = findSdCli()
  if (!exe) throw new Error('尚未安装生图引擎（stable-diffusion.cpp）')
  if (!fs.existsSync(opts.modelPath)) throw new Error(`模型不存在：${path.basename(opts.modelPath)}`)

  // 只有扩散权重的文件（Qwen-Image / Flux 分离权重）自动走 --diffusion-model，避免用户选错加载方式
  const info = sdModelInfo(opts.modelPath)
  if (info?.diffusionOnly && !opts.diffusionMode) opts = { ...opts, diffusionMode: true }

  const check = checkImageGen({
    modelPath: opts.modelPath,
    diffusionMode: opts.diffusionMode,
    components: {
      vae: opts.vaePath,
      clipL: opts.clipLPath,
      clipG: opts.clipGPath,
      t5xxl: opts.t5xxlPath,
      llm: opts.llmPath,
      llmVision: opts.llmVisionPath
    },
    refImagePath: opts.refImagePath,
    initImagePath: opts.initImagePath,
    width: opts.width ?? 512,
    height: opts.height ?? 512,
    cfgScale: opts.cfgScale ?? 7,
    loras: opts.loras
  })
  if (check.blockers.length) {
    throw new Error(`生成前自检未通过：\n${check.blockers.map((i) => `· ${describeSdIssueZh(i)}`).join('\n')}`)
  }

  const stamp = new Date()
  const name = `IMG_${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(
    stamp.getDate()
  ).padStart(2, '0')}_${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(
    2,
    '0'
  )}${String(stamp.getSeconds()).padStart(2, '0')}`
  const outPath = path.join(imagesDir(), `${name}.png`)
  const previewPath = path.join(imagesDir(), '.preview.png')

  const steps = opts.steps ?? 20
  let prompt = opts.prompt
  const loras = (opts.loras ?? []).filter((l) => l.name && Number.isFinite(l.scale))
  if (loras.length) {
    const available = new Set(listSdLoras().map((l) => l.name))
    const missing = loras.find((l) => !available.has(l.name))
    if (missing) throw new Error(`LoRA 不存在：${missing.name}`)
    prompt = `${prompt} ${loras.map((l) => `<lora:${l.name}:${l.scale}>`).join(' ')}`.trim()
  }

  const args = [
    ...(opts.diffusionMode ? ['--diffusion-model', opts.modelPath] : ['-m', opts.modelPath]),
    '-p',
    prompt,
    '-n',
    opts.negative ?? '',
    '-W',
    String(opts.width ?? 512),
    '-H',
    String(opts.height ?? 512),
    '--steps',
    String(steps),
    '--cfg-scale',
    String(opts.cfgScale ?? 7),
    '-s',
    String(opts.seed ?? -1),
    '-o',
    outPath,
    '--preview',
    'tae',
    '--preview-path',
    previewPath
  ]
  if (opts.sampler) args.push('--sampling-method', opts.sampler)
  if (loras.length) args.push('--lora-model-dir', loraDir())
  const components: [string, string | undefined][] = [
    ['--vae', opts.vaePath],
    ['--clip_l', opts.clipLPath],
    ['--clip_g', opts.clipGPath],
    ['--t5xxl', opts.t5xxlPath],
    ['--llm', opts.llmPath],
    ['--llm_vision', opts.llmVisionPath]
  ]
  for (const [flag, value] of components) {
    if (!value) continue
    if (!fs.existsSync(value)) throw new Error(`模型组件不存在：${path.basename(value)}`)
    args.push(flag, value)
  }
  if (opts.initImagePath) {
    if (!fs.existsSync(opts.initImagePath)) throw new Error(`参考图不存在：${path.basename(opts.initImagePath)}`)
    const strength = Math.min(1, Math.max(0.05, opts.strength ?? 0.75))
    args.push('-i', opts.initImagePath, '--strength', String(strength))
  }
  if (opts.refImagePath) {
    if (!fs.existsSync(opts.refImagePath)) throw new Error(`参考图不存在：${path.basename(opts.refImagePath)}`)
    args.push('-r', opts.refImagePath)
  }

  state.status = 'running'
  state.progress = 0
  state.step = 0
  state.totalSteps = steps
  state.prompt = opts.prompt
  state.outputPath = null
  state.previewPath = previewPath
  state.error = null
  publish()

  return new Promise<string>((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe) })
    proc = child
    let logTail = ''
    const onData = (d: Buffer): void => {
      const text = d.toString()
      logTail = (logTail + text).slice(-4000)
      for (const line of text.split(/\r?\n/)) if (line.trim()) parseProgress(line)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)

    child.on('error', (e) => {
      proc = null
      state.status = 'error'
      state.error = e.message
      publish()
      reject(e)
    })
    child.on('exit', (code) => {
      proc = null
      if (code === 0 && fs.existsSync(outPath)) {
        state.status = 'idle'
        state.progress = 1
        state.outputPath = outPath
        try {
          fs.writeFileSync(
            outPath.replace(/\.png$/, '.json'),
            JSON.stringify({ ...opts, createdAt: Date.now(), file: path.basename(outPath) }, null, 1),
            'utf-8'
          )
        } catch {
          /* sidecar 失败不影响出图 */
        }
        // 清掉预览
        try {
          fs.rmSync(previewPath, { force: true })
        } catch {
          /* 忽略 */
        }
        state.previewPath = null
        publish()
        resolve(outPath)
      } else {
        state.status = 'error'
        const tail = logTail.split(/\r?\n/).filter(Boolean).slice(-6).join('\n')
        state.error = `生图失败（code=${code}）\n${tail}`
        state.previewPath = null
        publish()
        reject(new Error(state.error))
      }
    })
  })
}

/** 历史图片（按时间倒序） */
export function listImages(): { name: string; path: string; sizeBytes: number; createdAt: number }[] {
  const dir = imagesDir()
  return fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.png') && !f.startsWith('.'))
    .map((f) => {
      const p = path.join(dir, f)
      const st = fs.statSync(p)
      return { name: f, path: p, sizeBytes: st.size, createdAt: st.mtimeMs }
    })
    .sort((a, b) => b.createdAt - a.createdAt)
}
