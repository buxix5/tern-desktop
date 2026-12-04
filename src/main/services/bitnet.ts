/**
 * BitNet（微软官方 bitnet.cpp）按需构建向导。
 *
 * 背景：microsoft/bitnet-b1.58-2B-4T 等模型的 i2_s 格式用 ggml 张量类型 36，
 * 主线 llama.cpp 已移除该类型，所以必须用 bitnet.cpp（它自带一行 llama.cpp fork）。
 * 它**没有官方 Windows 预编译包**，只能源码构建，硬性要求 clang ≥ 18。
 *
 * 本模块：
 *  1. detectToolchain() 逐项检查 cmake / clang / git / python / VS
 *  2. build() 克隆 → 装依赖 → setup_env.py 构建 → 记录生成的 llama-server.exe
 */
import { spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import type { BuildState, ToolCheck } from '../../shared/types'
import { settings } from './settings'

export type { BuildState, ToolCheck }

const state: BuildState = {
  phase: 'idle',
  message: '',
  log: [],
  serverPath: null,
  error: null
}

let listeners = new Set<(s: BuildState) => void>()
let current: ReturnType<typeof spawn> | null = null

export function onBuildState(fn: (s: BuildState) => void): () => void {
  listeners.add(fn)
  fn({ ...state, log: [...state.log] })
  return () => listeners.delete(fn)
}

export function getBuildState(): BuildState {
  return { ...state, log: [...state.log] }
}

function publish(): void {
  for (const l of listeners) l({ ...state, log: [...state.log] })
}

function logLine(s: string): void {
  state.log.push(s)
  if (state.log.length > 300) state.log.shift()
  state.message = s
  publish()
}

/** 跑一条命令并收集输出（用于探测） */
function probe(cmd: string, args: string[], timeoutMs = 8000): Promise<string | null> {
  return new Promise((resolve) => {
    let out = ''
    try {
      const p = spawn(cmd, args, { windowsHide: true })
      const timer = setTimeout(() => {
        try {
          p.kill()
        } catch {
          /* 已退出 */
        }
        resolve(out.trim() || null)
      }, timeoutMs)
      p.stdout?.on('data', (d: Buffer) => {
        out += d.toString()
      })
      p.stderr?.on('data', (d: Buffer) => {
        out += d.toString()
      })
      p.on('error', () => {
        clearTimeout(timer)
        resolve(null)
      })
      p.on('exit', () => {
        clearTimeout(timer)
        resolve(out.trim() || null)
      })
    } catch {
      resolve(null)
    }
  })
}

const CLANG_CANDIDATES = [
  'clang',
  'C:\\Program Files\\LLVM\\bin\\clang.exe',
  'C:\\Program Files (x86)\\LLVM\\bin\\clang.exe',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Tools\\Llvm\\x64\\bin\\clang.exe',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Tools\\Llvm\\x64\\bin\\clang.exe',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Tools\\Llvm\\x64\\bin\\clang.exe'
]

/** 逐项检查构建先决条件 */
export async function detectToolchain(): Promise<ToolCheck[]> {
  const checks: ToolCheck[] = []

  const cmakeV = await probe('cmake', ['--version'])
  checks.push({
    name: 'CMake',
    ok: !!cmakeV,
    detail: cmakeV?.split('\n')[0] ?? '未找到',
    fix: '安装 CMake 并加入 PATH'
  })

  let clangDetail = ''
  let clangOk = false
  for (const c of CLANG_CANDIDATES) {
    const v = await probe(c, ['--version'])
    if (v) {
      clangOk = true
      clangDetail = `${c} · ${v.split('\n')[0]}`
      const major = parseInt(/clang version (\d+)/.exec(v)?.[1] ?? '0', 10)
      if (major > 0 && major < 18) {
        clangOk = false
        clangDetail += `（版本过低，需 ≥ 18）`
      }
      break
    }
  }
  checks.push({
    name: 'Clang ≥ 18',
    ok: clangOk,
    detail: clangDetail || '未找到',
    fix: '安装 LLVM（https://github.com/llvm/llvm-project/releases）或在 VS Installer 勾选「C++ Clang tools for Windows」'
  })

  const gitV = await probe('git', ['--version'])
  checks.push({ name: 'Git', ok: !!gitV, detail: gitV ?? '未找到', fix: '安装 Git for Windows' })

  const pyV = await probe('python', ['--version'])
  checks.push({
    name: 'Python ≥ 3.10',
    ok: !!pyV,
    detail: pyV ?? '未找到',
    fix: '安装 Python 3.10–3.12（3.13 可能不被 setup_env.py 支持）'
  })

  return checks
}

/** 已构建的 bitnet llama-server */
export function findBitnetServer(): string | null {
  const custom = settings.get().bitnetServerPath
  if (custom && fs.existsSync(custom)) return custom
  const roots = [
    path.join(app.getPath('userData'), 'bitnet', 'src', 'build', 'bin'),
    path.join(app.getPath('userData'), 'bitnet', 'build', 'bin')
  ]
  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    for (const f of fs.readdirSync(root)) {
      if (f.toLowerCase() === 'llama-server.exe') return path.join(root, f)
    }
  }
  return null
}

function runStream(cmd: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, windowsHide: true, shell: false })
    current = p
    const onData = (d: Buffer): void => {
      for (const line of d.toString().split(/\r?\n/)) if (line.trim()) logLine(line.trim())
    }
    p.stdout?.on('data', onData)
    p.stderr?.on('data', onData)
    p.on('error', (e) => {
      logLine(`启动失败：${e.message}`)
      resolve(-1)
    })
    p.on('exit', (code) => {
      current = null
      resolve(code ?? -1)
    })
  })
}

export function cancelBuild(): void {
  if (current) {
    try {
      spawn('taskkill', ['/PID', String(current.pid), '/T', '/F'], { windowsHide: true })
    } catch {
      /* 已退出 */
    }
    logLine('已取消构建')
    state.phase = 'error'
    state.error = '已取消'
    publish()
  }
}

/**
 * 构建 bitnet.cpp 并产出 llama-server。
 * @param modelDir 已下载的 BitNet 模型目录（含 ggml-model-i2_s.gguf），用于生成 kernel 配置
 * @param quant 量化格式（i2_s / tl1 / tl2）
 */
export async function buildBitnet(modelDir: string, quant = 'i2_s'): Promise<string> {
  if (state.phase === 'building' || state.phase === 'cloning' || state.phase === 'deps') {
    throw new Error('已有构建任务在跑')
  }
  state.phase = 'checking'
  state.log = []
  state.error = null
  state.serverPath = null
  publish()

  const checks = await detectToolchain()
  for (const c of checks) logLine(`${c.ok ? '✓' : '✗'} ${c.name}：${c.detail}`)
  const blocking = checks.filter((c) => !c.ok)
  if (blocking.length) {
    state.phase = 'error'
    state.error = `缺少先决条件：${blocking.map((c) => c.name).join('、')}`
    for (const b of blocking) if (b.fix) logLine(`  → ${b.name}：${b.fix}`)
    publish()
    throw new Error(state.error)
  }

  const root = path.join(app.getPath('userData'), 'bitnet')
  const srcDir = path.join(root, 'src')
  const venvDir = path.join(root, 'venv')
  const python = process.platform === 'win32' ? path.join(venvDir, 'Scripts', 'python.exe') : path.join(venvDir, 'bin', 'python')
  fs.mkdirSync(root, { recursive: true })
  if (!fs.existsSync(python)) {
    state.phase = 'deps'
    logLine('创建独立 Python 环境（位于数据目录）…')
    const venvCode = await runStream('python', ['-m', 'venv', venvDir], root)
    if (venvCode !== 0) {
      state.phase = 'error'
      state.error = '创建 Python 虚拟环境失败（需要 Python 3.10–3.12）'
      publish()
      throw new Error(state.error)
    }
  }

  if (!fs.existsSync(path.join(srcDir, 'setup_env.py'))) {
    state.phase = 'cloning'
    logLine('克隆 bitnet.cpp（含子模块，首次约 1–2 GB）…')
    fs.mkdirSync(srcDir, { recursive: true })
    // 优先直连；失败走 gh-proxy 镜像
    let code = await runStream(
      'git',
      ['clone', '--recursive', '--depth', '1', 'https://github.com/microsoft/BitNet.git', srcDir],
      root
    )
    if (code !== 0) {
      logLine('直连克隆失败，改用镜像…')
      fs.rmSync(srcDir, { recursive: true, force: true })
      code = await runStream(
        'git',
        ['clone', '--recursive', '--depth', '1', 'https://gh-proxy.com/https://github.com/microsoft/BitNet.git', srcDir],
        root
      )
    }
    if (code !== 0) {
      state.phase = 'error'
      state.error = '克隆 bitnet.cpp 失败（网络问题）'
      publish()
      throw new Error(state.error)
    }
  } else {
    logLine('已存在源码目录，跳过克隆')
  }

  state.phase = 'deps'
  logLine('安装 Python 依赖…')
  const depCode = await runStream(python, ['-m', 'pip', 'install', '-r', 'requirements.txt'], srcDir)
  if (depCode !== 0) logLine('依赖安装返回非零（若缺包可能导致构建失败，继续尝试）')

  state.phase = 'building'
  logLine(`开始构建（setup_env.py -md "${modelDir}" -q ${quant}）… 首次需 5–15 分钟`)
  const buildCode = await runStream(python, ['setup_env.py', '-md', modelDir, '-q', quant], srcDir)
  if (buildCode !== 0) {
    state.phase = 'error'
    state.error = `构建失败（退出码 ${buildCode}），详见日志`
    publish()
    throw new Error(state.error)
  }

  const server = findBitnetServer()
  if (!server) {
    state.phase = 'error'
    state.error = '构建完成但没找到 llama-server.exe'
    publish()
    throw new Error(state.error)
  }
  // 记住路径，EngineManager 加载 bitnet 架构模型时使用
  settings.update({ bitnetServerPath: server })
  state.phase = 'done'
  state.serverPath = server
  state.message = `构建完成：${server}`
  logLine(state.message)
  publish()
  return server
}
