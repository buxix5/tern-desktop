/**
 * 向量嵌入服务：独立启动一个 llama-server 实例跑 embedding 模型
 * （主聊天实例只装一个模型，不能同时做嵌入）。
 *
 * 模型：EmbeddingGemma-300M（Q8_0，约 310 MB）或任意支持 embeddings 的 GGUF。
 * 接口：POST /v1/embeddings {input: string|string[], model}
 */
import { spawn, type ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as net from 'net'
import * as path from 'path'
import { installedLlama } from './enginePackages'
import { settings } from './settings'

export interface EmbedState {
  status: 'stopped' | 'starting' | 'ready' | 'error'
  modelFile: string | null
  port: number | null
  error: string | null
  dim: number
}

const state: EmbedState = {
  status: 'stopped',
  modelFile: null,
  port: null,
  error: null,
  dim: 0
}

let proc: ChildProcess | null = null
let embeddingGeneration = 0
let starting: Promise<EmbedState> | null = null
let stopping: Promise<void> | null = null
const listeners = new Set<(s: EmbedState) => void>()

export function onEmbedState(fn: (s: EmbedState) => void): () => void {
  listeners.add(fn)
  fn({ ...state })
  return () => listeners.delete(fn)
}

export function getEmbedState(): EmbedState {
  return { ...state }
}

function publish(): void {
  for (const l of listeners) l({ ...state })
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

/** 扫描模型目录里看起来是 embedding 的 GGUF（名字含 embed/bge/gte/e5/nomic/gemma-embedding） */
export function findEmbeddingModels(): string[] {
  const dir = settings.get().modelsDir
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.gguf'))
    .filter((f) => /embed|bge|gte|e5|nomic|embedding/i.test(f))
    .map((f) => path.join(dir, f))
}

async function waitHealthy(process: ChildProcess, port: number, timeoutMs = 120_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (proc !== process) return false
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) return true
    } catch {
      /* 继续等 */
    }
    await new Promise((r) => setTimeout(r, 400))
  }
  return false
}

export function startEmbedding(preferredModel?: string): Promise<EmbedState> {
  if (state.status === 'ready' && proc && !stopping) return Promise.resolve(getEmbedState())
  if (starting) return starting
  const generation = embeddingGeneration
  const operation = startEmbeddingInternal(preferredModel, generation)
  starting = operation
  void operation.finally(() => {
    if (starting === operation) starting = null
  }).catch(() => undefined)
  return operation
}

async function startEmbeddingInternal(preferredModel: string | undefined, generation: number): Promise<EmbedState> {
  await stopCurrentEmbedding()
  if (generation !== embeddingGeneration) throw new Error('embedding 服务启动已取消')
  const install = installedLlama()
  const candidates = preferredModel
    ? [preferredModel, ...findEmbeddingModels().filter((p) => p !== preferredModel)]
    : findEmbeddingModels()
  if (!install || !candidates.length) {
    state.status = 'error'
    state.error = !install ? '尚未安装 llama.cpp 引擎' : '没有可用的 embedding 模型：请先下载一个（如 EmbeddingGemma-300M GGUF）'
    publish()
    throw new Error(state.error)
  }
  for (const modelPath of candidates) {
    if (generation !== embeddingGeneration) throw new Error('embedding 服务启动已取消')
    state.status = 'starting'
    state.modelFile = path.basename(modelPath)
    state.error = null
    state.dim = 0
    publish()
    const port = await pickFreePort()
    if (generation !== embeddingGeneration) throw new Error('embedding 服务启动已取消')
    state.port = port
    const child = spawn(install.serverPath, [
      '-m', modelPath, '--host', '127.0.0.1', '--port', String(port),
      '--embeddings', '-c', '2048', '-ngl', install.backend === 'cpu' ? '0' : '99', '--parallel', '1'
    ], { windowsHide: true, cwd: path.dirname(install.serverPath) })
    proc = child
    child.stdout?.resume()
    child.stderr?.resume()
    child.on('error', (error) => {
      if (proc !== child) return
      proc = null
      state.status = 'error'
      state.port = null
      state.error = error.message
      publish()
    })
    child.on('exit', () => {
      if (proc !== child) return
      proc = null
      state.status = 'stopped'
      state.port = null
      publish()
    })
    if (await waitHealthy(child, port)) {
      if (generation !== embeddingGeneration || proc !== child) throw new Error('embedding 服务启动已取消')
      try {
        const vec = await embedTexts(['dim probe'], port)
        if (generation !== embeddingGeneration || proc !== child) throw new Error('embedding 服务启动已取消')
        state.dim = vec[0]?.length ?? 0
      } catch {
        state.dim = 0
      }
      if (generation !== embeddingGeneration || proc !== child) throw new Error('embedding 服务启动已取消')
      state.status = 'ready'
      publish()
      return getEmbedState()
    }
    if (generation !== embeddingGeneration) throw new Error('embedding 服务启动已取消')
    await stopCurrentEmbedding()
  }
  state.status = 'error'
  state.error = '所有候选 embedding 模型都无法加载'
  publish()
  throw new Error(state.error)
}

export async function stopEmbedding(): Promise<void> {
  embeddingGeneration++
  starting = null
  await stopCurrentEmbedding()
}

function stopCurrentEmbedding(): Promise<void> {
  if (stopping) return stopping
  const operation = stopEmbeddingProcess()
  stopping = operation
  void operation.finally(() => {
    if (stopping === operation) stopping = null
  }).catch(() => undefined)
  return operation
}

async function stopEmbeddingProcess(): Promise<void> {
  const child = proc
  proc = null
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
        resolve()
      }, 2500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        child.kill()
      } catch {
        clearTimeout(timer)
        resolve()
      }
    })
  }
  state.status = 'stopped'
  state.port = null
  state.dim = 0
  publish()
}

async function embedTexts(texts: string[], port: number): Promise<number[][]> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: texts, model: 'embedding' }),
    signal: AbortSignal.timeout(120_000)
  })
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error(`embeddings HTTP ${res.status} ${t.slice(0, 200)}`)
  }
  const j = (await res.json()) as { data?: { embedding?: number[] }[] }
  if (!j.data?.length) throw new Error('embeddings 返回为空')
  return j.data.map((d) => d.embedding ?? [])
}

/**
 * 不同 embedding 家族要求的指令前缀（与安卓版 KbEmbedModels 一致）：
 *  - EmbeddingGemma：查询 "task: search result | query: "，文档 "title: none | text: "
 *  - Qwen3-Embedding："Instruct: ... 
Query: "（查询侧）
 * 缺失前缀会让相似度整体偏低、检索命中率大打折扣。
 */
function withPrefix(text: string, kind: 'query' | 'doc'): string {
  const name = (state.modelFile ?? '').toLowerCase()
  if (name.includes('embeddinggemma')) {
    return kind === 'query' ? `task: search result | query: ${text}` : `title: none | text: ${text}`
  }
  if (name.includes('qwen3')) {
    return kind === 'query' ? `Instruct: Given a web search query, retrieve relevant passages that answer the query
Query: ${text}` : text
  }
  return text
}

/** 确保 embedding 服务可用后，批量计算向量（分批，避免单请求过大） */
export async function embed(texts: string[], kind: 'query' | 'doc' = 'doc'): Promise<number[][]> {
  if (state.status !== 'ready' || !state.port) await startEmbedding()
  if (state.status !== 'ready' || !state.port) throw new Error(state.error ?? 'embedding 服务不可用')
  const generation = embeddingGeneration
  const port = state.port
  const child = proc
  const out: number[][] = []
  const BATCH = 16
  for (let i = 0; i < texts.length; i += BATCH) {
    if (generation !== embeddingGeneration || proc !== child) throw new Error('embedding 服务已切换或停止')
    const part = texts.slice(i, i + BATCH).map((t) => withPrefix(t, kind))
    const vectors = await embedTexts(part, port)
    if (generation !== embeddingGeneration || proc !== child) throw new Error('embedding 服务已切换或停止')
    out.push(...vectors)
    // 每批稍作让步，避免长时间独占
    await new Promise((r) => setTimeout(r, 10))
  }
  return out
}

/** 余弦相似度（向量已归一化时等价于点积） */
export function cosine(a: number[], b: number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / Math.sqrt(na * nb)
}
