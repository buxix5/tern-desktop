/**
 * 局域网 API（对齐安卓版 docs/API.md 的语义）：
 *   GET  /health                     当前模型，无需鉴权
 *   GET  /v1/models                  OpenAI 模型列表
 *   POST /v1/chat/completions        OpenAI 兼容（SSE 流式透传 llama-server）
 *   GET  /api/tags                   Ollama 模型列表
 *   POST /api/chat                   Ollama 兼容（NDJSON 流式）
 *
 * 实现：把请求转发给本机在跑的 llama-server，只做鉴权、CORS、Ollama 格式转换。
 * 好处：零额外依赖，且 llama-server 自身就支持 stop/stream_options/logprobs 等细节。
 */
import * as http from 'http'
import * as os from 'os'
import type { IncomingMessage, ServerResponse } from 'http'
import { once } from 'events'
import type { ApiState } from '../../shared/types'
import { beginInference, getEngineState } from './engineManager'
import { settings } from './settings'

const state: ApiState = {
  running: false,
  port: 0,
  url: '',
  lan: false,
  requests: 0,
  lastError: null
}

let server: http.Server | null = null
let activeRequests = new Set<AbortController>()
const listeners = new Set<(s: ApiState) => void>()

export function onApiState(fn: (s: ApiState) => void): () => void {
  listeners.add(fn)
  fn({ ...state })
  return () => listeners.delete(fn)
}

export function getApiState(): ApiState {
  return { ...state }
}

function publish(): void {
  for (const l of listeners) l({ ...state })
}

/** 首个可用的局域网 IPv4；没有则回环。 */
function lanAddress(): string {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address
    }
  }
  return '127.0.0.1'
}

function json(res: ServerResponse, code: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Connection: 'close'
  })
  res.end(text)
}

function err(res: ServerResponse, code: number, message: string, type = 'invalid_request_error'): void {
  json(res, code, { error: { message, type } })
}

function readBody(req: IncomingMessage, limit = 8 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new Error('请求体超过 8 MB'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    req.on('aborted', () => reject(new Error('请求已断开')))
    req.on('error', reject)
  })
}

function cors(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
}

function authorized(req: IncomingMessage): boolean {
  const key = settings.get().apiKey?.trim()
  // 局域网暴露时必须带 Key（与安卓版 一致）；本机回环可不设
  if (!key) return !state.lan
  const h = req.headers['authorization'] ?? ''
  const token = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7).trim() : ''
  return token === key || req.headers['x-api-key'] === key
}

/** 慢客户端背压时也能响应断开和 API 停止。 */
async function writeChunk(res: ServerResponse, chunk: string | Buffer, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  if (!res.write(chunk)) await once(res, 'drain', { signal })
}

/** Ollama 请求体 → OpenAI 请求体 */
function ollamaToOpenAI(body: Record<string, unknown>): Record<string, unknown> {
  const options = (body.options ?? {}) as Record<string, unknown>
  return {
    messages: body.messages,
    stream: body.stream !== false,
    temperature: options.temperature,
    top_p: options.top_p,
    seed: options.seed,
    stop: body.stop ?? options.stop,
    max_tokens: options.num_predict
  }
}

/** Ollama 流式分片（NDJSON） */
function ollamaChunk(content: string, done: boolean, model: string): string {
  return (
    JSON.stringify({
      model,
      created_at: new Date().toISOString(),
      message: done ? { role: 'assistant', content: '' } : { role: 'assistant', content },
      done
    }) + '\n'
  )
}

async function handleOllamaChat(res: ServerResponse, raw: string, signal: AbortSignal): Promise<void> {
  const st = getEngineState()
  if (st.status !== 'ready' || !st.port) {
    json(res, 503, { error: '没有可用模型' })
    return
  }
  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw) as Record<string, unknown>
  } catch {
    json(res, 400, { error: '请求体不是合法 JSON' })
    return
  }
  if (!body || !Array.isArray(body.messages)) {
    json(res, 400, { error: '缺少 messages' })
    return
  }
  const modelName = st.modelFile ?? 'tern'
  const payload = ollamaToOpenAI(body)
  const release = beginInference()
  try {
    const upstream = await fetch(`http://127.0.0.1:${st.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal
    })
    if (!upstream.ok) {
      const detail = await upstream.text()
      json(res, upstream.status, { error: detail.slice(0, 800) || '上游推理失败' })
      return
    }
    if (payload.stream === false) {
      const j = (await upstream.json()) as { choices?: { message?: { content?: string } }[] }
      const content = j?.choices?.[0]?.message?.content ?? ''
      json(res, 200, {
        model: modelName,
        created_at: new Date().toISOString(),
        message: { role: 'assistant', content },
        done: true
      })
      return
    }
    if (!upstream.body) {
      json(res, 502, { error: '上游推理失败' })
      return
    }
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'close',
      'Access-Control-Allow-Origin': '*'
    })
    const reader = upstream.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    try {
      for (;;) {
        const r = await reader.read()
        if (r.done) break
        buf += dec.decode(r.value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          const t = line.trim()
          if (!t.startsWith('data:')) continue
          const p = t.slice(5).trim()
          if (p === '[DONE]') continue
          let content: string | undefined
          try {
            const j = JSON.parse(p) as { choices?: { delta?: { content?: string } }[] }
            content = j.choices?.[0]?.delta?.content
          } catch {
            /* 忽略坏分片 */
          }
          if (content) await writeChunk(res, ollamaChunk(content, false, modelName), signal)
        }
      }
      await writeChunk(res, ollamaChunk('', true, modelName), signal)
      res.end()
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } finally {
    release()
  }
}

async function route(req: IncomingMessage, res: ServerResponse, signal: AbortSignal): Promise<void> {
  const url = (req.url ?? '/').split('?')[0]
  if (req.method === 'OPTIONS') {
    cors(res)
    res.writeHead(204).end()
    return
  }
  state.requests++
  publish()

  if (url === '/health') {
    const st = getEngineState()
    json(res, 200, { status: st.status === 'ready' ? 'ok' : 'loading', model: st.modelFile })
    return
  }
  if (!authorized(req)) {
    err(res, 401, 'API Key 缺失或错误')
    return
  }

  const st = getEngineState()

  if (req.method === 'GET' && url === '/v1/models') {
    json(res, 200, {
      object: 'list',
      data: st.modelFile
        ? [{ id: st.modelFile, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: 'tern' }]
        : []
    })
    return
  }
  if (req.method === 'GET' && url === '/api/tags') {
    json(res, 200, {
      models: st.modelFile ? [{ name: st.modelFile, model: st.modelFile, modified_at: new Date().toISOString(), size: 0 }] : []
    })
    return
  }
  if (req.method === 'POST' && url === '/v1/chat/completions') {
    const raw = await readBody(req)
    if (st.status !== 'ready' || !st.port) {
      err(res, 503, '没有可用模型：请先在应用中加载模型', 'server_error')
      return
    }
    const release = beginInference()
    try {
      const upstream = await fetch(`http://127.0.0.1:${st.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
        signal
      })
      let isStream = false
      try {
        isStream = (JSON.parse(raw) as { stream?: boolean })?.stream === true
      } catch {
        /* 交给上游报错 */
      }
      if (isStream && upstream.ok && upstream.body) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'close',
          'Access-Control-Allow-Origin': '*'
        })
        const reader = upstream.body.getReader()
        try {
          for (;;) {
            const r = await reader.read()
            if (r.done) break
            await writeChunk(res, Buffer.from(r.value), signal)
          }
          res.end()
        } finally {
          await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
        return
      }
      const text = await upstream.text()
      res.writeHead(upstream.status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        Connection: 'close'
      })
      res.end(text)
    } finally {
      release()
    }
    return
  }
  if (req.method === 'POST' && url === '/api/chat') {
    const raw = await readBody(req)
    await handleOllamaChat(res, raw, signal)
    return
  }
  err(res, 404, `未找到路径 ${url}`)
}

export interface ApiConfig {
  port: number
  allowLan: boolean
  apiKey?: string
}

export async function startApi(cfg: ApiConfig): Promise<ApiState> {
  await stopApi()
  state.lan = cfg.allowLan
  if (cfg.allowLan && !cfg.apiKey?.trim()) {
    state.lastError = '允许局域网访问时必须设置 API Key'
    publish()
    throw new Error(state.lastError)
  }
  return new Promise((resolve, reject) => {
    const requests = new Set<AbortController>()
    const srv = http.createServer((req, res) => {
      const controller = new AbortController()
      requests.add(controller)
      const abort = (): void => controller.abort()
      req.once('aborted', abort)
      res.once('close', abort)
      res.once('error', abort)
      void route(req, res, controller.signal).catch((e: Error) => {
        if (controller.signal.aborted) return
        state.lastError = e.message
        publish()
        if (res.headersSent) res.destroy()
        else if (!res.destroyed) err(res, 500, e.message, 'server_error')
      }).finally(() => {
        requests.delete(controller)
        req.off('aborted', abort)
        res.off('close', abort)
        res.off('error', abort)
      })
    })
    srv.on('error', (e) => {
      state.lastError = e.message
      state.running = false
      publish()
      reject(e)
    })
    srv.listen(cfg.port, cfg.allowLan ? '0.0.0.0' : '127.0.0.1', () => {
      server = srv
      activeRequests = requests
      state.running = true
      state.port = cfg.port
      state.url = `http://${cfg.allowLan ? lanAddress() : '127.0.0.1'}:${cfg.port}`
      state.lastError = null
      publish()
      resolve({ ...state })
    })
  })
}

export async function stopApi(): Promise<void> {
  const srv = server
  server = null
  if (srv) {
    for (const controller of activeRequests) controller.abort()
    activeRequests.clear()
    await new Promise<void>((resolve) => {
      srv.close(() => resolve())
      srv.closeAllConnections()
    })
  }
  state.running = false
  publish()
}
