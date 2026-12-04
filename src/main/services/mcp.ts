/**
 * MCP（Model Context Protocol）客户端 —— 让智能体能调用外部工具服务。
 *
 * 两种传输：
 *  - stdio：spawn 本地进程（如 `npx -y @modelcontextprotocol/server-filesystem C:\docs`），
 *    JSON-RPC 走 stdin/stdout（按行）
 *  - http：Streamable HTTP（POST JSON-RPC，Accept: application/json, text/event-stream；
 *    SSE 响应按 data: 行解析，会话 id 走 mcp-session-id 头）
 *
 * 只实现智能体需要的三件事：initialize → tools/list → tools/call。
 */
import { spawn, type ChildProcess } from 'child_process'
import type { McpServerConfig, McpServerStatus, McpToolInfo } from '../../shared/types'
import { settings } from './settings'

interface JsonRpcResponse {
  jsonrpc?: string
  id?: number | string
  result?: unknown
  error?: { code?: number; message?: string }
}

/** 简单分词：支持引号包裹的参数 */
export function splitArgs(s: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  for (const ch of s.trim()) {
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur)
        cur = ''
      }
      continue
    }
    cur += ch
  }
  if (cur) out.push(cur)
  return out
}

function parseHeaders(raw?: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of (raw ?? '').split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

class StdioTransport {
  private proc: ChildProcess | null = null
  private buf = ''
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private ready: Promise<void>
  private rejectReady: ((error: Error) => void) | null = null
  private closed = false
  onLog: (s: string) => void = () => {}

  constructor(cmd: string, args: string[]) {
    this.ready = new Promise((resolve, reject) => {
      this.rejectReady = reject
      const isWin = process.platform === 'win32'
      const child = spawn(cmd, args, {
        shell: isWin || /\.(cmd|bat)$/i.test(cmd),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      })
      this.proc = child
      child.on('error', (e) => reject(e))
      child.on('spawn', () => resolve())
      child.on('exit', (code) => {
        const error = new Error(`MCP 进程退出（code=${code}）`)
        this.closed = true
        this.rejectReady?.(error)
        for (const [, p] of this.pending) p.reject(error)
        this.pending.clear()
        this.proc = null
      })
      child.stdout?.on('data', (d: Buffer) => this.onData(d.toString()))
      child.stderr?.on('data', (d: Buffer) => this.onLog(d.toString().trim()))
    })
    void this.ready.catch(() => undefined)
  }

  private onData(text: string): void {
    this.buf += text
    let idx = this.buf.indexOf('\n')
    while (idx >= 0) {
      const line = this.buf.slice(0, idx).trim()
      this.buf = this.buf.slice(idx + 1)
      idx = this.buf.indexOf('\n')
      if (!line) continue
      let msg: JsonRpcResponse
      try {
        msg = JSON.parse(line) as JsonRpcResponse
      } catch {
        this.onLog(line)
        continue
      }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id)
        if (p) {
          this.pending.delete(msg.id)
          if (msg.error) p.reject(new Error(msg.error.message ?? 'MCP 调用失败'))
          else p.resolve(msg.result)
        }
      }
    }
  }

  async request(method: string, params: unknown): Promise<unknown> {
    await this.ready
    const stdin = this.proc?.stdin
    if (this.closed || !stdin) throw new Error('MCP 连接已关闭')
    const id = this.nextId++
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject })
        timeout = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`MCP 请求超时：${method}`))
        }, 30_000)
        stdin.write(payload + '\n')
      })
    } finally {
      clearTimeout(timeout)
      this.pending.delete(id)
    }
  }

  notify(method: string, params: unknown): void {
    this.proc?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const error = new Error('MCP 连接已关闭')
    this.rejectReady?.(error)
    for (const [, pending] of this.pending) pending.reject(error)
    this.pending.clear()
    const p = this.proc
    this.proc = null
    if (!p?.pid) return
    // Windows 下 shell:true 时 kill() 只杀 cmd 外壳，node 子进程会残留 → 整树结束
    if (process.platform === 'win32') {
      try {
        spawn('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
      } catch {
        /* 已退出 */
      }
      return
    }
    try {
      p.kill()
    } catch {
      /* 已退出 */
    }
  }
}

class HttpTransport {
  private nextId = 1
  private sessionId: string | null = null
  private abortController = new AbortController()
  onLog: (s: string) => void = () => {}

  constructor(
    private url: string,
    private headers: Record<string, string>
  ) {}

  async request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
        ...this.headers
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.any([this.abortController.signal, AbortSignal.timeout(30_000)])
    })
    const sid = res.headers.get('mcp-session-id')
    if (sid) this.sessionId = sid
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      throw new Error(`MCP HTTP ${res.status} ${t.slice(0, 200)}`)
    }
    const ct = res.headers.get('content-type') ?? ''
    const text = await res.text()
    if (ct.includes('text/event-stream')) {
      // SSE：取 id 匹配的那条 data:
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim()
        if (!t.startsWith('data:')) continue
        try {
          const msg = JSON.parse(t.slice(5).trim()) as JsonRpcResponse
          if (msg.id === id) {
            if (msg.error) throw new Error(msg.error.message ?? 'MCP 调用失败')
            return msg.result
          }
        } catch {
          /* 跳过无法解析的行 */
        }
      }
      throw new Error('MCP SSE 响应中没有对应结果')
    }
    const msg = JSON.parse(text) as JsonRpcResponse | JsonRpcResponse[]
    const one = Array.isArray(msg) ? msg.find((m) => m.id === id) ?? msg[0] : msg
    if (!one) throw new Error('MCP 响应为空')
    if (one.error) throw new Error(one.error.message ?? 'MCP 调用失败')
    return one.result
  }

  notify(method: string, params: unknown): void {
    void fetch(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
        ...this.headers
      },
      body: JSON.stringify({ jsonrpc: '2.0', method, params }),
      signal: AbortSignal.any([this.abortController.signal, AbortSignal.timeout(30_000)])
    }).catch(() => undefined)
  }

  close(): void {
    this.abortController.abort()
  }
}

export interface McpConnection {
  config: McpServerConfig
  status: McpServerStatus
  transport: StdioTransport | HttpTransport | null
}

const connections = new Map<string, McpConnection>()
const listeners = new Set<(list: McpServerStatus[]) => void>()

export function onMcpStatus(fn: (list: McpServerStatus[]) => void): () => void {
  listeners.add(fn)
  fn(listStatus())
  return () => listeners.delete(fn)
}

function publish(): void {
  const list = listStatus()
  for (const l of listeners) l(list)
}

export function listStatus(): McpServerStatus[] {
  const cfg = settings.get().mcpServers
  return cfg.map((c) => {
    const conn = connections.get(c.id)
    return (
      conn?.status ?? {
        id: c.id,
        state: 'idle',
        tools: []
      }
    )
  })
}

function setStatus(config: McpServerConfig, patch: Partial<McpServerStatus>): void {
  const conn = connections.get(config.id) ?? {
    config,
    status: { id: config.id, state: 'idle' as const, tools: [] },
    transport: null
  }
  conn.config = config
  conn.status = { ...conn.status, ...patch, id: config.id }
  connections.set(config.id, conn)
  publish()
}

/** 建立连接并拉取工具列表 */
export async function connect(config: McpServerConfig): Promise<McpServerStatus> {
  connections.get(config.id)?.transport?.close()
  const conn: McpConnection = {
    config,
    status: { id: config.id, state: 'connecting', tools: [] },
    transport: null
  }
  connections.set(config.id, conn)
  const ensureCurrent = (): void => {
    if (connections.get(config.id) !== conn) throw new Error('MCP 连接已取消')
  }
  const logs: string[] = []
  try {
    const transport =
      config.transport === 'stdio'
        ? new StdioTransport(config.command ?? '', splitArgs(config.args ?? ''))
        : new HttpTransport(config.url ?? '', parseHeaders(config.headers))
    conn.transport = transport
    transport.onLog = (s) => {
      logs.push(s)
      if (logs.length > 40) logs.shift()
    }
    publish()
    ensureCurrent()

    await transport.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      clientInfo: { name: 'TERN', version: '0.1.0' }
    })
    ensureCurrent()
    transport.notify('notifications/initialized', {})

    // tools/list（带游标分页）
    const tools: McpToolInfo[] = []
    let cursor: string | undefined
    for (let page = 0; page < 10; page++) {
      const r = (await transport.request('tools/list', cursor ? { cursor } : {})) as {
        tools?: { name?: string; description?: string }[]
        nextCursor?: string
      }
      ensureCurrent()
      for (const t of r.tools ?? []) {
        if (t.name) tools.push({ name: t.name, description: t.description })
      }
      if (!r.nextCursor) break
      cursor = r.nextCursor
    }

    conn.status = { id: config.id, state: 'ready', tools }
    publish()
    ensureCurrent()
    return conn.status
  } catch (e) {
    const msg = `${(e as Error).message}${logs.length ? `\n${logs.slice(-3).join('\n')}` : ''}`
    conn.transport?.close()
    if (connections.get(config.id) === conn) {
      conn.transport = null
      conn.status = { id: config.id, state: 'error', tools: [], error: msg }
      publish()
    }
    throw new Error(msg)
  }
}

export function disconnect(id: string): void {
  const conn = connections.get(id)
  if (conn?.transport) conn.transport.close()
  connections.delete(id)
  const cfg = settings.get().mcpServers.find((c) => c.id === id)
  if (cfg) setStatus(cfg, { state: 'idle', tools: [], error: undefined })
  else publish()
}

/** 调用某个服务的工具，返回文本结果 */
export async function callTool(serverId: string, toolName: string, args: Record<string, unknown>): Promise<string> {
  const conn = connections.get(serverId)
  if (!conn || conn.status.state !== 'ready' || !conn.transport) throw new Error('MCP 服务未连接')
  const r = (await conn.transport.request('tools/call', { name: toolName, arguments: args })) as {
    content?: { type?: string; text?: string }[]
    isError?: boolean
  }
  const text = (r.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
  if (r.isError) throw new Error(text || 'MCP 工具返回错误')
  return text || '（工具没有返回文本内容）'
}

/** 断开所有连接（应用退出时调用，避免残留 stdio 子进程） */
export function disconnectAll(): void {
  for (const id of [...connections.keys()]) disconnect(id)
}

/** 连接所有已启用的服务（应用启动时调用） */
export async function connectEnabled(): Promise<void> {
  for (const c of settings.get().mcpServers) {
    if (!c.enabled) continue
    try {
      await connect(c)
    } catch {
      /* 失败状态已记录，界面可见 */
    }
  }
}

/** 已连接服务的工具，转成智能体工具 */
export function agentTools(): {
  serverId: string
  serverName: string
  tool: McpToolInfo
}[] {
  const out: { serverId: string; serverName: string; tool: McpToolInfo }[] = []
  for (const [id, conn] of connections) {
    if (conn.status.state !== 'ready') continue
    for (const t of conn.status.tools) out.push({ serverId: id, serverName: conn.config.name, tool: t })
  }
  return out
}
