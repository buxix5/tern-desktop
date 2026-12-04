/**
 * 智能体工具集（桌面版）：文件读写/编辑/移动/删除、目录、搜索、计算器、联网搜索、
 * 网页读取、HTTP 请求、长期记忆、任务计划、历史回忆、知识库检索、时间、系统信息、
 * 剪贴板、本地生图、工作区命令执行。
 *
 * 安全设计（对齐安卓版 agent/workspace）：
 *  - 文件工具只能访问工作区沙箱（userData/workspace），拒绝 `..`、绝对路径逃逸、NUL
 *  - 写/删/移动前快照到 userData/agent-undo，可「撤销上次修改」
 *  - 联网工具拒绝回环/内网地址（防 SSRF）
 *  - 命令执行默认关闭，需在设置里显式允许；工作区为 cwd、30 秒超时、输出截断
 */
import { app, BrowserWindow, clipboard, dialog } from 'electron'
import { execFile, spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import * as http from 'node:http'
import * as https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { createBrotliDecompress, createUnzip } from 'node:zlib'
import { conversations } from '../conversationStore'
import { getEngineState } from '../engineManager'
import { generateImage, listSdModelInfos } from '../imagegen'
import { hasIndex, retrieve } from '../knowledge'
import { settings } from '../settings'

export interface ToolResult {
  ok: boolean
  output: string
  /** 卡片标题（给人看的，如「读取 a.txt」） */
  title?: string
}

export interface ToolEnv {
  /** 当前用户消息（用于记忆/默认上下文） */
  userText?: string
  /** 当前会话 id（计划/回忆按会话隔离） */
  conversationId?: string
}

export interface AgentTool {
  name: string
  /** 中文一句话说明（界面用） */
  label: string
  /** 英文一行提示（给模型的系统提示用，省 token） */
  promptLine: string
  description: string
  risk: 'safe' | 'read' | 'write' | 'network' | 'memory' | 'exec'
  defaultEnabled: boolean
  run: (args: Record<string, unknown>, env: ToolEnv) => Promise<ToolResult>
}

// ---------------- 工作区沙箱 ----------------

export function workspaceRoot(): string {
  const root = path.join(app.getPath('userData'), 'workspace')
  fs.mkdirSync(root, { recursive: true })
  return root
}

export function resolveInWorkspace(rel: string): string {
  if (!rel || typeof rel !== 'string') throw new Error('缺少路径')
  if (rel.includes('\0')) throw new Error('非法路径字符')
  const root = workspaceRoot()
  const p = path.resolve(root, rel)
  const norm = path.normalize(p)
  if (!norm.startsWith(root + path.sep) && norm !== root) {
    throw new Error(`路径越界：只能访问工作区内的文件（${rel}）`)
  }
  // Resolve existing ancestors too, so writes to new files cannot traverse an
  // out-of-workspace symlink/junction. lstat also catches dangling links.
  const realRoot = fs.realpathSync(root)
  let ancestor = norm
  for (;;) {
    try {
      fs.lstatSync(ancestor)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      ancestor = path.dirname(ancestor)
    }
  }
  const realAncestor = fs.realpathSync(ancestor)
  const relative = path.relative(realRoot, realAncestor)
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error(`路径越界：只能访问工作区内的文件（${rel}）`)
  }
  return norm
}

/** 工作区相对路径（给界面显示） */
export function relToWorkspace(abs: string): string {
  const root = workspaceRoot()
  return abs.startsWith(root + path.sep) ? abs.slice(root.length + 1) : abs
}

// ---------------- 撤销 ----------------

interface UndoMeta {
  time: number
  action: 'write' | 'delete' | 'move'
  /** 写/删的目标文件，或移动的目的地 */
  path: string
  /** 写/删前是否已存在 */
  existed?: boolean
  /** ≤2 MB 文本快照（写/删，便于直接恢复原文） */
  content?: string
  /** 二进制/大文件备份文件名（delete/move） */
  backup?: string
  /** 移动源（相对路径） */
  from?: string
  /** 移动时被覆盖的旧目标备份 */
  backupTarget?: string
  hadTarget?: boolean
}

function undoDir(): string {
  const d = path.join(app.getPath('userData'), 'agent-undo')
  fs.mkdirSync(d, { recursive: true })
  return d
}

function backupDir(): string {
  const d = path.join(undoDir(), 'backups')
  fs.mkdirSync(d, { recursive: true })
  return d
}

/** 把文件字节复制到备份区（≤20 MB），返回备份文件名 */
function backupCopy(absPath: string): string | null {
  try {
    const st = fs.statSync(absPath)
    if (!st.isFile() || st.size > 20 * 1024 * 1024) return null
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.bin`
    fs.copyFileSync(absPath, path.join(backupDir(), name))
    return name
  } catch {
    return null
  }
}

/** 记一条撤销记录；只保留最近 20 条，淘汰时一并清理备份文件 */
function record(meta: Omit<UndoMeta, 'time'>): void {
  try {
    const entry: UndoMeta = { ...meta, time: Date.now() }
    const file = path.join(undoDir(), `${entry.time}-${Math.random().toString(36).slice(2, 6)}.json`)
    fs.writeFileSync(file, JSON.stringify(entry), 'utf-8')
    const all = fs.readdirSync(undoDir()).filter((f) => f.endsWith('.json')).sort()
    while (all.length > 20) {
      const old = all.shift()
      if (!old) continue
      try {
        const m = JSON.parse(fs.readFileSync(path.join(undoDir(), old), 'utf-8')) as UndoMeta
        for (const b of [m.backup, m.backupTarget]) if (b) fs.rmSync(path.join(backupDir(), b), { force: true })
      } catch {
        /* 坏记录直接删 */
      }
      fs.rmSync(path.join(undoDir(), old), { force: true })
    }
  } catch {
    /* 撤销快照失败不影响主操作 */
  }
}

function snapshotWrite(absPath: string): void {
  try {
    const existed = fs.existsSync(absPath)
    const st = existed ? fs.statSync(absPath) : null
    const content =
      st && st.isFile() && st.size <= 2 * 1024 * 1024 ? fs.readFileSync(absPath, 'utf-8') : undefined
    record({ action: 'write', path: absPath, existed, content })
  } catch {
    /* 忽略 */
  }
}

function dropUndo(file: string): void {
  try {
    const meta = JSON.parse(fs.readFileSync(file, 'utf-8')) as UndoMeta
    for (const b of [meta.backup, meta.backupTarget]) if (b) fs.rmSync(path.join(backupDir(), b), { force: true })
  } catch {
    /* 忽略 */
  }
  fs.rmSync(file, { force: true })
}

function restoreBackup(name: string | undefined, target: string): boolean {
  if (!name) return false
  const src = path.join(backupDir(), name)
  if (!fs.existsSync(src)) return false
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(src, target)
  return true
}

/** 撤销最近一次写/删/移，返回给用户看的说明 */
export function undoLast(): string {
  const dir = undoDir()
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
  const last = files[0]
  if (!last) return '没有可撤销的修改'
  const file = path.join(dir, last)
  const meta = JSON.parse(fs.readFileSync(file, 'utf-8')) as UndoMeta
  try {
    if (meta.action === 'move') {
      const to = resolveInWorkspace(meta.path)
      const from = resolveInWorkspace(meta.from ?? '')
      if (!restoreBackup(meta.backup, from)) return '移动前未留下快照，无法恢复原文件'
      if (meta.hadTarget && meta.backupTarget) {
        restoreBackup(meta.backupTarget, to)
      } else {
        fs.rmSync(to, { force: true })
      }
      dropUndo(file)
      return `已撤销移动：${relToWorkspace(to)} → ${relToWorkspace(from)}`
    }
    const target = resolveInWorkspace(meta.path)
    if (meta.existed) {
      if (!restoreBackup(meta.backup, target)) {
        if (meta.content === undefined) return '该文件过大，无法恢复（只快照 2 MB 内文本）'
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, meta.content, 'utf-8')
      }
    } else {
      fs.rmSync(target, { force: true })
    }
    dropUndo(file)
    return `已撤销：${relToWorkspace(target)}`
  } catch (e) {
    return `撤销失败：${(e as Error).message}`
  }
}

// ---------------- 计算器 ----------------

/** 递归下降求值（+ - * / % ^ !、函数、常量），限制长度与深度 */
export class Calc {
  private pos = 0
  constructor(private s: string) {}

  static eval(input: string): number {
    const norm = input
      .replace(/[×✕]/g, '*')
      .replace(/[÷／]/g, '/')
      .replace(/[（]/g, '(')
      .replace(/[）]/g, ')')
      .replace(/π/g, 'pi')
      .replace(/，/g, ',')
      .replace(/\s+/g, '')
    if (norm.length > 200) throw new Error('表达式过长')
    const c = new Calc(norm)
    const v = c.expr(0)
    if (c.pos < norm.length) throw new Error(`无法解析位置 ${c.pos}「${norm.slice(c.pos)}」`)
    if (!Number.isFinite(v)) throw new Error('结果不是有限数')
    return v
  }

  private expr(depth: number): number {
    if (depth > 64) throw new Error('嵌套过深')
    let v = this.term(depth)
    for (;;) {
      if (this.take('+')) v += this.term(depth)
      else if (this.take('-')) v -= this.term(depth)
      else return v
    }
  }

  private term(depth: number): number {
    let v = this.power(depth)
    for (;;) {
      if (this.take('*')) v *= this.power(depth)
      else if (this.take('/')) {
        const d = this.power(depth)
        if (d === 0) throw new Error('除以零')
        v /= d
      } else if (this.take('%')) {
        const d = this.power(depth)
        if (d === 0) throw new Error('模零')
        v %= d
      } else return v
    }
  }

  private power(depth: number): number {
    const base = this.unary(depth)
    if (this.take('^')) {
      const exp = this.power(depth) // 右结合
      return Math.pow(base, exp)
    }
    return base
  }

  private unary(depth: number): number {
    if (this.take('-')) return -this.unary(depth)
    if (this.take('+')) return this.unary(depth)
    return this.postfix(depth)
  }

  private postfix(depth: number): number {
    let v = this.primary(depth)
    // 阶乘（≤ 170 防溢出）
    while (this.take('!')) {
      if (v < 0 || v > 170 || !Number.isInteger(v)) throw new Error('阶乘只支持 0–170 的整数')
      let r = 1
      for (let i = 2; i <= v; i++) r *= i
      v = r
    }
    return v
  }

  private primary(depth: number): number {
    if (this.take('(')) {
      const v = this.expr(depth + 1)
      if (!this.take(')')) throw new Error('缺少右括号')
      return v
    }
    const num = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(this.s.slice(this.pos))
    if (num) {
      this.pos += num[0].length
      return parseFloat(num[0])
    }
    const id = /^[a-z]+/.exec(this.s.slice(this.pos))
    if (id) {
      const name = id[0]
      this.pos += name.length
      const fnArg = (): number => {
        const withParen = this.take('(')
        const v = this.expr(depth + 1)
        if (withParen && !this.take(')')) throw new Error('缺少右括号')
        return v
      }
      switch (name) {
        case 'pi':
          return Math.PI
        case 'e':
          return Math.E
        case 'tau':
          return Math.PI * 2
        case 'sqrt':
          return Math.sqrt(fnArg())
        case 'cbrt':
          return Math.cbrt(fnArg())
        case 'abs':
          return Math.abs(fnArg())
        case 'floor':
          return Math.floor(fnArg())
        case 'ceil':
          return Math.ceil(fnArg())
        case 'round':
          return Math.round(fnArg())
        case 'ln':
          return Math.log(fnArg())
        case 'log':
          return Math.log10(fnArg())
        case 'exp':
          return Math.exp(fnArg())
        case 'sin':
          return Math.sin(fnArg())
        case 'cos':
          return Math.cos(fnArg())
        case 'tan':
          return Math.tan(fnArg())
        case 'pow':
          return Math.pow(fnArg(), fnArg())
        case 'min':
          return Math.min(fnArg(), fnArg())
        case 'max':
          return Math.max(fnArg(), fnArg())
        default:
          throw new Error(`未知函数 ${name}`)
      }
    }
    throw new Error(`无法解析「${this.s.slice(this.pos, this.pos + 12)}」`)
  }

  private take(tok: string): boolean {
    if (this.s.startsWith(tok, this.pos)) {
      this.pos += tok.length
      return true
    }
    return false
  }
}

// ---------------- 联网 ----------------

// BlockList also normalizes IPv4-mapped IPv6 addresses before checking IPv4 ranges.
const privateAddresses = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  privateAddresses.addSubnet(address, prefix, 'ipv4')
}
for (const [address, prefix] of [
  ['::', 96], // Unspecified, loopback and deprecated IPv4-compatible addresses.
  ['64:ff9b:1::', 48], // Local-use NAT64 can translate to private IPv4 addresses.
  ['100::', 64],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
] as const) {
  privateAddresses.addSubnet(address, prefix, 'ipv6')
}

/** Validate every hop and return the DNS answers that the connection must use. */
async function assertPublicUrl(raw: string): Promise<{ url: URL; addresses: LookupAddress[] }> {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new Error('URL 不合法')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只支持 http/https')
  if (u.username || u.password) throw new Error('URL 不支持用户名或密码')
  // URL.hostname retains brackets around IPv6 literals; dns.lookup does not accept them.
  const hostname = u.hostname.replace(/^\[|\]$/g, '')
  const family = isIP(hostname)
  let addresses: LookupAddress[]
  try {
    addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true })
  } catch {
    throw new Error(`域名无法解析：${u.hostname}`)
  }
  if (!addresses.length) throw new Error(`域名无法解析：${u.hostname}`)
  for (const { address } of addresses) {
    const version = isIP(address)
    if (!version || privateAddresses.check(address, version === 4 ? 'ipv4' : 'ipv6')) {
      throw new Error('拒绝访问内网地址')
    }
    // Well-known NAT64 embeds IPv4 in its final 32 bits. Validate that destination too.
    if (version === 6) {
      const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1)
      if (normalized.startsWith('64:ff9b::')) {
        const words = normalized.slice('64:ff9b::'.length).split(':')
        const low = parseInt(words.pop() || '0', 16)
        const high = parseInt(words.pop() || '0', 16)
        const ipv4 = `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
        if (privateAddresses.check(ipv4, 'ipv4')) throw new Error('拒绝访问内网地址')
      }
    }
  }
  return { url: u, addresses }
}

const MAX_PAGE_BYTES = 512 * 1024
const MAX_REDIRECTS = 20

function requestPublicPage(url: URL, addresses: LookupAddress[], signal: AbortSignal): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http
    const req = client.request(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,text/plain,*/*', 'Accept-Encoding': 'gzip, deflate, br' },
      signal,
      // Avoid pooled sockets and resolve only from the checked snapshot. Keep the URL
      // hostname intact for Host, TLS SNI and normal certificate verification.
      agent: false,
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, addresses)
        else callback(null, addresses[0].address, addresses[0].family)
      }
    }, resolve)
    req.on('error', reject)
    req.end()
  })
}

async function fetchPublicPage(raw: string): Promise<{ url: URL; status: number; body: Buffer }> {
  const signal = AbortSignal.timeout(20_000)
  let target = raw
  for (let redirects = 0; ; redirects++) {
    const { url, addresses } = await assertPublicUrl(target)
    signal.throwIfAborted()
    const res = await requestPublicPage(url, addresses, signal)
    const status = res.statusCode ?? 0
    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.destroy()
      if (redirects >= MAX_REDIRECTS) throw new Error('重定向次数过多')
      target = new URL(res.headers.location, url).href
      continue
    }
    if (status < 200 || status >= 300) {
      res.destroy()
      return { url, status, body: Buffer.alloc(0) }
    }
    const encoding = res.headers['content-encoding']?.trim().toLowerCase()
    const decoder = encoding === 'br' ? createBrotliDecompress()
      : encoding === 'gzip' || encoding === 'deflate' ? createUnzip() : undefined
    // Propagate transport errors to a decoder so a truncated response cannot hang.
    const onError = (error: Error): void => { decoder?.destroy(error) }
    res.on('error', onError)
    const stream = decoder ? res.pipe(decoder) : res
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buffer.length
        if (size > MAX_PAGE_BYTES) throw new Error('页面过大（>512 KB）')
        chunks.push(buffer)
      }
      return { url, status, body: Buffer.concat(chunks, size) }
    } finally {
      res.destroy()
      decoder?.destroy()
    }
  }
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36'

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

/** 必应 RSS（无需 key）→ DuckDuckGo lite 兜底 */
async function webSearch(query: string, count: number): Promise<SearchHit[]> {
  const hits: SearchHit[] = []
  try {
    const res = await fetch(`https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(12_000)
    })
    if (res.ok) {
      const xml = await res.text()
      for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const item = m[1]
        const title = /<title>([\s\S]*?)<\/title>/i.exec(item)?.[1] ?? ''
        const link = /<link>([\s\S]*?)<\/link>/i.exec(item)?.[1] ?? ''
        const desc = /<description>([\s\S]*?)<\/description>/i.exec(item)?.[1] ?? ''
        if (link) {
          hits.push({
            title: stripHtml(title),
            url: link.trim(),
            snippet: stripHtml(desc).slice(0, 200)
          })
        }
        if (hits.length >= count) break
      }
    }
  } catch {
    /* 换 DuckDuckGo */
  }
  if (hits.length === 0) {
    try {
      const res = await fetch(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(12_000)
      })
      if (res.ok) {
        const html = await res.text()
        const links = [...html.matchAll(/<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
        for (const l of links.slice(0, count)) {
          hits.push({ title: stripHtml(l[2]), url: l[1], snippet: '' })
        }
      }
    } catch {
      /* 都失败时返回空 */
    }
  }
  return hits
}

// ---------------- 长期记忆 ----------------
function memoryFile(target: 'user' | 'memory'): string {
  const dir = path.join(app.getPath('userData'), 'memory')
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, target === 'user' ? 'USER.md' : 'MEMORY.md')
}

export function readMemory(target: 'user' | 'memory'): string {
  try {
    return fs.readFileSync(memoryFile(target), 'utf-8')
  } catch {
    return ''
  }
}

const MEM_CAP = 200

/** add/replace/remove 一条记忆（每行一条 `- xxx`） */
export function memoryOp(action: 'add' | 'replace' | 'remove', target: 'user' | 'memory', content?: string, old?: string): string {
  const file = memoryFile(target)
  const lines = readMemory(target)
    .split('\n')
    .filter((l) => l.trim())
  if (action === 'add') {
    if (!content?.trim()) throw new Error('缺少 content')
    if (lines.length >= MEM_CAP) throw new Error(`记忆条数已达上限 ${MEM_CAP}，请先删减`)
    lines.push(`- ${content.trim()}`)
  } else if (action === 'replace') {
    if (!old?.trim() || !content?.trim()) throw new Error('replace 需要 old 与 content')
    const i = lines.findIndex((l) => l.includes(old.trim()))
    if (i < 0) throw new Error(`没有找到包含「${old}」的记忆`)
    lines[i] = `- ${content.trim()}`
  } else {
    if (!old?.trim()) throw new Error('remove 需要 old')
    const before = lines.length
    const kept = lines.filter((l) => !l.includes(old.trim()))
    if (kept.length === before) throw new Error(`没有找到包含「${old}」的记忆`)
    fs.writeFileSync(file, kept.join('\n') + (kept.length ? '\n' : ''), 'utf-8')
    return `已删除 ${before - kept.length} 条记忆`
  }
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf-8')
  return `记忆已更新（${lines.length} 条）`
}

// ---------------- 任务计划（plan） ----------------

export type PlanStatus = 'todo' | 'doing' | 'done' | 'skipped'

export interface PlanStep {
  text: string
  status: PlanStatus
}

export interface Plan {
  title: string
  steps: PlanStep[]
  updatedAt: number
}

const PLAN_MAX_STEPS = 12
const PLAN_MARK: Record<PlanStatus, string> = { todo: ' ', doing: '~', done: 'x', skipped: '-' }

let plans: Record<string, Plan> | null = null

function plansFile(): string {
  return path.join(app.getPath('userData'), 'plans.json')
}

function loadPlans(): Record<string, Plan> {
  if (plans) return plans
  try {
    const raw = JSON.parse(fs.readFileSync(plansFile(), 'utf-8')) as Record<string, Plan>
    plans = raw && typeof raw === 'object' ? raw : {}
  } catch {
    plans = {}
  }
  return plans
}

function savePlans(): void {
  try {
    fs.mkdirSync(path.dirname(plansFile()), { recursive: true })
    const file = plansFile()
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(loadPlans(), null, 1), 'utf-8')
    fs.renameSync(tmp, file)
  } catch {
    /* 计划落盘失败不影响本次运行 */
  }
}

export function getPlan(conversationId: string | undefined): Plan | null {
  if (!conversationId) return null
  return loadPlans()[conversationId] ?? null
}

export function clearPlan(conversationId: string | undefined): void {
  if (!conversationId) return
  const map = loadPlans()
  if (!(conversationId in map)) return
  delete map[conversationId]
  savePlans()
}

function putPlan(conversationId: string, plan: Plan | null): void {
  const map = loadPlans()
  if (!plan || plan.steps.length === 0) delete map[conversationId]
  else map[conversationId] = plan
  // 最多保留 40 个会话的计划，最旧的先淘汰
  const ids = Object.keys(map)
  if (ids.length > 40) {
    for (const id of ids.sort((a, b) => (map[a].updatedAt || 0) - (map[b].updatedAt || 0)).slice(0, ids.length - 40)) {
      delete map[id]
    }
  }
  savePlans()
}

/** 计划块（写进系统提示，滚动摘要不会把它折掉） */
export function planPromptBlock(conversationId: string | undefined): string {
  const plan = getPlan(conversationId)
  if (!plan) return ''
  const done = plan.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
  const lines = plan.steps.map((s, i) => `${i + 1}. [${PLAN_MARK[s.status]}] ${s.text}`)
  const current = plan.steps.findIndex((s) => s.status === 'doing')
  const nextTodo = plan.steps.findIndex((s) => s.status === 'todo')
  const idx = current >= 0 ? current : nextTodo
  const tip =
    done < plan.steps.length && idx >= 0
      ? `Continue with step ${idx + 1}. Mark it done with plan(action: done, step: ${idx + 1}).`
      : 'All steps done.'
  return `# Current plan${plan.title ? ` — ${plan.title}` : ''} (kept until done; update it with plan)\n${lines.join('\n')}\n${tip}`
}

function planView(plan: Plan): string {
  const done = plan.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
  return `Plan${plan.title ? ` — ${plan.title}` : ''} (${done}/${plan.steps.length}):\n${plan.steps
    .map((s, i) => `${i + 1}. [${PLAN_MARK[s.status]}] ${s.text}`)
    .join('\n')}`
}

function parsePlanSteps(v: unknown): string[] {
  const out: string[] = []
  const push = (s: unknown): void => {
    const text = str(s).trim().replace(/^[-*]\s*/, '').replace(/^\d+[.)、]\s*/, '')
    if (text) out.push(text.slice(0, 160))
  }
  if (Array.isArray(v)) {
    for (const item of v) {
      if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>
        push(o.text ?? o.step ?? o.title ?? o.content)
      } else push(item)
    }
  } else if (typeof v === 'string') {
    for (const line of v.split(/\n|;|；/)) push(line)
  }
  return out.slice(0, PLAN_MAX_STEPS)
}

// ---------------- 历史回忆（recall） ----------------

interface RecallHit {
  conversationId: string
  title: string
  role: string
  time: number
  snippet: string
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 跨会话检索历史消息（标题优先，其次正文关键词），返回按时间倒序的片段 */
function recallHistory(query: string, scope: 'chat' | 'all', conversationId: string | undefined, limit: number): RecallHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const hits: RecallHit[] = []
  const ids = scope === 'all' || !conversationId ? conversations.list().map((s) => s.id) : [conversationId]
  const re = new RegExp(escapeRegExp(needle), 'i')
  for (const id of ids) {
    const conv = conversations.load(id)
    if (!conv) continue
    const convHit = re.test(conv.title)
    for (const m of conv.messages) {
      if (!m.content) continue
      const idx = m.content.toLowerCase().indexOf(needle)
      if (idx < 0 && !(convHit && m.role === 'user')) continue
      const start = Math.max(0, idx - 60)
      const snippet =
        idx >= 0
          ? `${m.content.slice(start, start + 200).replace(/\s+/g, ' ')}`
          : m.content.slice(0, 160).replace(/\s+/g, ' ')
      hits.push({
        conversationId: id,
        title: conv.title,
        role: m.role,
        time: m.createdAt,
        snippet
      })
      if (hits.length >= 400) break
    }
    if (hits.length >= 400) break
  }
  return hits.sort((a, b) => b.time - a.time).slice(0, limit)
}

function fmtTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// ---------------- 剪贴板 ----------------

function clipRead(): string {
  try {
    return clipboard.readText()
  } catch {
    return ''
  }
}

// ---------------- 工作区命令执行 ----------------

const SHELL_TIMEOUT_MS = 30_000
const SHELL_MAX_OUTPUT = 12_000

/** 弹窗确认（自动化/无窗口时放行，由调用方用 agentShellAutoApprove 控制） */
async function confirmShell(command: string): Promise<boolean> {
  // 无界面（--selftest / 无窗口）不阻塞
  if (process.argv.includes('--selftest')) return true
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => w.isVisible())
  if (!win) return true
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    title: '智能体请求运行命令',
    message: '是否允许智能体在工作区运行这条命令？',
    detail: command.length > 1200 ? `${command.slice(0, 1200)}…` : command,
    buttons: ['允许', '拒绝'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  })
  return response === 0
}
function runShell(command: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      env: { ...process.env, TERN_AGENT: '1' }
    })
    let out = ''
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      try {
        if (child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      } catch {
        /* 已退出 */
      }
    }, SHELL_TIMEOUT_MS)
    const collect = (d: Buffer): void => {
      if (out.length < SHELL_MAX_OUTPUT * 2) out += d.toString()
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const body = out.length > SHELL_MAX_OUTPUT ? `${out.slice(0, SHELL_MAX_OUTPUT)}\n[输出已截断]` : out
      if (killed) resolve(`${body}\n[命令超时（30 秒）已终止]`)
      else if (code !== 0 && !body.trim()) resolve(`命令退出码 ${code}（无输出）`)
      else resolve(body.trimEnd() || `命令完成（退出码 ${code}，无输出）`)
    })
  })
}

// ---------------- 系统信息 ----------------

async function gpuSummary(): Promise<string> {
  try {
    const out = await new Promise<string>((resolve, reject) => {
      execFile(
        'nvidia-smi',
        ['--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
        { timeout: 4000, windowsHide: true },
        (err, stdout) => (err ? reject(err) : resolve(stdout))
      )
    })
    const line = out.trim().split(/\r?\n/)[0]
    if (!line) return 'GPU：未检测到 NVIDIA GPU'
    const [name, used, total, util, temp] = line.split(',').map((s) => s.trim())
    return `GPU：${name}，显存 ${used}/${total} MiB，利用率 ${util}%，温度 ${temp}°C`
  } catch {
    return 'GPU：未检测到 NVIDIA GPU（nvidia-smi 不可用）'
  }
}

function fmtBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${n} B`
}

// ---------------- 时间 / 日期计算 ----------------

function timeNow(timeZone?: string): string {
  const now = new Date()
  if (!timeZone) {
    const local = now.toString()
    return `${local}（本地时区 ${Intl.DateTimeFormat().resolvedOptions().timeZone}）`
  }
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone,
      dateStyle: 'full',
      timeStyle: 'long'
    }).format(now)
  } catch {
    return `未知时区：${timeZone}`
  }
}


function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}
function num(v: unknown, d: number): number {
  const n = typeof v === 'number' ? v : parseFloat(str(v))
  return Number.isFinite(n) ? n : d
}

export const TOOLS: AgentTool[] = [
  {
    name: 'read_file',
    label: '读取文件',
    promptLine: 'read_file(path, offset?, limit?) — read a text file in the workspace',
    description: '读取工作区内的文本文件，可按行偏移/条数截取。',
    risk: 'read',
    defaultEnabled: true,
    async run(args) {
      const abs = resolveInWorkspace(str(args.path ?? args.file))
      if (!fs.existsSync(abs)) return { ok: false, output: `文件不存在：${relToWorkspace(abs)}`, title: '文件不存在' }
      const st = fs.statSync(abs)
      if (st.isDirectory()) return { ok: false, output: '这是一个目录，请用 list_dir' }
      if (st.size > 1024 * 1024) return { ok: false, output: `文件过大（${(st.size / 1024 / 1024).toFixed(1)} MB），上限 1 MB` }
      const buf = fs.readFileSync(abs)
      if (buf.includes(0)) return { ok: false, output: '二进制文件，无法作为文本读取' }
      const allLines = buf.toString('utf-8').split('\n')
      const offset = Math.max(0, num(args.offset, 0))
      const limit = Math.min(2000, Math.max(1, num(args.limit, 200)))
      const slice = allLines.slice(offset, offset + limit)
      const more = offset + limit < allLines.length
      const body = slice.join('\n')
      return {
        ok: true,
        title: `读取 ${relToWorkspace(abs)}（${slice.length} 行）`,
        output:
          body +
          (more ? `\n\n[已截断：共 ${allLines.length} 行，继续读取请用 offset=${offset + limit}]` : '')
      }
    }
  },
  {
    name: 'write_file',
    label: '写入文件',
    promptLine: 'write_file(path, content, append?) — create/overwrite/append a text file (snapshot for undo)',
    description: '在工作区创建或覆盖文本文件（append=true 追加）。写入前自动快照，可撤销。',
    risk: 'write',
    defaultEnabled: true,
    async run(args) {
      const abs = resolveInWorkspace(str(args.path ?? args.file))
      const content = str(args.content ?? args.text)
      if (!content) return { ok: false, output: '缺少 content' }
      if (content.length > 200_000) return { ok: false, output: '内容过长（上限 20 万字符）' }
      const append = args.append === true || str(args.append) === 'true'
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      snapshotWrite(abs)
      fs.writeFileSync(abs, content, { encoding: 'utf-8', flag: append ? 'a' : 'w' })
      return {
        ok: true,
        title: `${append ? '追加' : '写入'} ${relToWorkspace(abs)}（${content.length} 字符）`,
        output: `已${append ? '追加' : '写入'} ${relToWorkspace(abs)}，共 ${Buffer.byteLength(content)} 字节`
      }
    }
  },
  {
    name: 'edit_file',
    label: '精确编辑',
    promptLine:
      'edit_file(path, old_string, new_string, replace_all?) — replace exact text in a file (old_string must match once unless replace_all)',
    description:
      '在工作区文件里做精确替换（比整文件覆盖更安全）：old_string 必须唯一匹配，否则报错要求提供更多上下文。',
    risk: 'write',
    defaultEnabled: true,
    async run(args) {
      const abs = resolveInWorkspace(str(args.path ?? args.file))
      const oldStr = str(args.old_string ?? args.old)
      const newStr = str(args.new_string ?? args.new ?? args.replacement)
      if (!oldStr) return { ok: false, output: '缺少 old_string' }
      if (!fs.existsSync(abs)) return { ok: false, output: `文件不存在：${relToWorkspace(abs)}` }
      const st = fs.statSync(abs)
      if (st.isDirectory()) return { ok: false, output: '这是一个目录' }
      if (st.size > 1024 * 1024) return { ok: false, output: '文件过大（上限 1 MB）' }
      const before = fs.readFileSync(abs, 'utf-8')
      const occurrences = before.split(oldStr).length - 1
      const all = args.replace_all === true || str(args.replace_all) === 'true'
      if (occurrences === 0) {
        return {
          ok: false,
          output:
            '没有找到 old_string。请先用 read_file 查看原文（注意空格/缩进/换行必须完全一致），或改用 write_file 整文件覆盖。'
        }
      }
      if (occurrences > 1 && !all) {
        return {
          ok: false,
          output: `old_string 匹配到 ${occurrences} 处，请在 old_string 里带上更多上下文使其唯一，或设置 replace_all=true。`
        }
      }
      const after = all ? before.split(oldStr).join(newStr) : before.replace(oldStr, newStr)
      snapshotWrite(abs)
      fs.writeFileSync(abs, after, 'utf-8')
      return {
        ok: true,
        title: `编辑 ${relToWorkspace(abs)}（${occurrences} 处）`,
        output: `已替换 ${all ? occurrences : 1} 处（${oldStr.length} → ${newStr.length} 字符）。`
      }
    }
  },
  {
    name: 'delete_file',
    label: '删除文件',
    promptLine: 'delete_file(path) — delete a file in the workspace (backed up for undo)',
    description: '删除工作区内的文件（删除前备份，可撤销；目录请用 move_file 或手动处理）。',
    risk: 'write',
    defaultEnabled: true,
    async run(args) {
      const abs = resolveInWorkspace(str(args.path ?? args.file))
      if (!fs.existsSync(abs)) return { ok: false, output: `文件不存在：${relToWorkspace(abs)}` }
      const st = fs.statSync(abs)
      if (st.isDirectory()) return { ok: false, output: '这是目录，暂不支持整目录删除' }
      record({ action: 'delete', path: abs, existed: true, backup: backupCopy(abs) ?? undefined })
      fs.rmSync(abs, { force: true })
      return { ok: true, title: `删除 ${relToWorkspace(abs)}`, output: `已删除 ${relToWorkspace(abs)}（可撤销）` }
    }
  },
  {
    name: 'move_file',
    label: '移动/重命名',
    promptLine: 'move_file(from, to) — move or rename a file in the workspace (undoable)',
    description: '移动或重命名工作区内的文件（覆盖前备份目标，可撤销）。',
    risk: 'write',
    defaultEnabled: true,
    async run(args) {
      const from = resolveInWorkspace(str(args.from ?? args.src ?? args.source ?? args.path))
      const to = resolveInWorkspace(str(args.to ?? args.dst ?? args.dest ?? args.target))
      if (from === to) return { ok: false, output: '源和目标相同' }
      if (!fs.existsSync(from)) return { ok: false, output: `文件不存在：${relToWorkspace(from)}` }
      if (fs.existsSync(to)) return { ok: false, output: `目标已存在：${relToWorkspace(to)}（请先删除或换个名字）` }
      const st = fs.statSync(from)
      if (st.isDirectory()) return { ok: false, output: '暂不支持移动目录' }
      fs.mkdirSync(path.dirname(to), { recursive: true })
      record({ action: 'move', path: to, from, backup: backupCopy(from) ?? undefined })
      fs.renameSync(from, to)
      return {
        ok: true,
        title: `移动 ${relToWorkspace(from)} → ${relToWorkspace(to)}`,
        output: `已移动：${relToWorkspace(from)} → ${relToWorkspace(to)}`
      }
    }
  },
  {
    name: 'list_dir',
    label: '列出目录',
    promptLine: 'list_dir(path?) — list files and folders in the workspace',
    description: '列出工作区（或其中的子目录）的文件与子目录。',
    risk: 'read',
    defaultEnabled: true,
    async run(args) {
      const abs = resolveInWorkspace(str(args.path) || '.')
      if (!fs.existsSync(abs)) return { ok: false, output: '目录不存在' }
      const entries = fs.readdirSync(abs, { withFileTypes: true })
      const lines = entries
        .slice(0, 300)
        .map((e) => {
          if (e.isDirectory()) return `📁 ${e.name}/`
          if (e.isSymbolicLink()) return `${e.name}（符号链接）`
          const size = fs.statSync(path.join(abs, e.name)).size
          return `📄 ${e.name} (${size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KB`})`
        })
      return {
        ok: true,
        title: `列出 ${relToWorkspace(abs) || '工作区'}（${entries.length} 项）`,
        output: lines.join('\n') || '（空目录）'
      }
    }
  },
  {
    name: 'search_local',
    label: '搜索工作区',
    promptLine: 'search_local(query, glob?) — search file names and contents in the workspace',
    description: '按文件名或内容检索工作区文本文件（最多 40 条）。',
    risk: 'read',
    defaultEnabled: true,
    async run(args) {
      const q = str(args.query ?? args.pattern).toLowerCase()
      if (!q) return { ok: false, output: '缺少 query' }
      const root = workspaceRoot()
      const hits: string[] = []
      const walk = (dir: string): void => {
        if (hits.length >= 40) return
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (hits.length >= 40) return
          const p = path.join(dir, e.name)
          if (e.isDirectory()) {
            if (e.name === 'node_modules' || e.name.startsWith('.')) continue
            walk(p)
          } else if (e.isFile()) {
            const rel = relToWorkspace(p)
            if (e.name.toLowerCase().includes(q)) {
              hits.push(`${rel}（文件名匹配）`)
              continue
            }
            try {
              const size = fs.statSync(p).size
              if (size > 512 * 1024) continue
              const text = fs.readFileSync(p, 'utf-8')
              const idx = text.toLowerCase().indexOf(q)
              if (idx >= 0) {
                const line = text.slice(0, idx).split('\n').length
                const snippet = text.slice(Math.max(0, idx - 40), idx + q.length + 60).replace(/\n/g, ' ')
                hits.push(`${rel}:${line}  …${snippet}…`)
              }
            } catch {
              /* 跳过不可读文件 */
            }
          }
        }
      }
      walk(root)
      return {
        ok: true,
        title: `搜索「${q}」（${hits.length} 条）`,
        output: hits.join('\n') || '没有匹配结果'
      }
    }
  },
  {
    name: 'calculator',
    label: '计算器',
    promptLine: 'calculator(expression) — evaluate a math expression (supports sqrt/sin/log/pi/^/! etc.)',
    description: '计算数学表达式，支持 + - * / % ^ ! 与 sqrt/sin/cos/log/ln/abs/round/min/max、常量 pi/e。',
    risk: 'safe',
    defaultEnabled: true,
    async run(args) {
      const expr = str(args.expression ?? args.expr)
      if (!expr) return { ok: false, output: '缺少 expression' }
      try {
        const v = Calc.eval(expr)
        return { ok: true, title: `计算 ${expr}`, output: `${expr} = ${v}` }
      } catch (e) {
        return { ok: false, output: `计算失败：${(e as Error).message}` }
      }
    }
  },
  {
    name: 'web_search',
    label: '联网搜索',
    promptLine: 'web_search(query, count?) — search the web (Bing/DDG), returns titles+urls+snippets',
    description: '联网搜索（必应 RSS，失败回落 DuckDuckGo），返回标题、链接与摘要。',
    risk: 'network',
    defaultEnabled: true,
    async run(args) {
      const q = str(args.query ?? args.q)
      if (!q) return { ok: false, output: '缺少 query' }
      const count = Math.min(8, Math.max(1, num(args.count, 5)))
      const hits = await webSearch(q, count)
      if (!hits.length) return { ok: false, output: '没有搜索到结果（或网络不可用）', title: `搜索「${q}」` }
      return {
        ok: true,
        title: `搜索「${q}」（${hits.length} 条）`,
        output: hits
          .map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}${h.snippet ? `\n   ${h.snippet}` : ''}`)
          .join('\n')
      }
    }
  },
  {
    name: 'web_fetch',
    label: '读取网页',
    promptLine: 'web_fetch(url) — fetch a web page and return its readable text (max 8k chars)',
    description: '抓取网页正文（去脚本/样式，最多 8000 字符）。',
    risk: 'network',
    defaultEnabled: true,
    async run(args) {
      const raw = str(args.url)
      if (!raw) return { ok: false, output: '缺少 url' }
      const { url, status, body } = await fetchPublicPage(raw)
      if (status < 200 || status >= 300) return { ok: false, output: `HTTP ${status}` }
      const text = stripHtml(body.toString('utf-8')).slice(0, 8000)
      return { ok: true, title: `读取 ${url.hostname}`, output: text || '（页面没有可读文本）' }
    }
  },
  {
    name: 'memory',
    label: '长期记忆',
    promptLine:
      'memory(action=add|replace|remove, target=user|memory, content?, old?) — remember durable facts about the user',
    description: '读写长期记忆（USER.md 关于用户 / MEMORY.md 关于项目）。',
    risk: 'memory',
    defaultEnabled: true,
    async run(args) {
      const action = str(args.action) as 'add' | 'replace' | 'remove'
      const target = (str(args.target) || 'memory') as 'user' | 'memory'
      if (!['add', 'replace', 'remove'].includes(action)) return { ok: false, output: 'action 必须是 add/replace/remove' }
      try {
        const msg = memoryOp(action, target, str(args.content), str(args.old))
        return { ok: true, title: `记住：${action}`, output: msg }
      } catch (e) {
        return { ok: false, output: (e as Error).message }
      }
    }
  },
  {
    name: 'plan',
    label: '任务计划',
    promptLine:
      'plan(action=set|add|done|skip|doing|show|clear, steps?, step?, title?) — track a multi-step task; the plan stays in the system prompt',
    description:
      '多步任务先列计划（界面卡片显示，滚动摘要后仍保留）：set 新计划、done/skip/doing 标记步骤、show 查看、clear 清除。',
    risk: 'safe',
    defaultEnabled: true,
    async run(args, env) {
      const id = env.conversationId
      if (!id) return { ok: false, output: '当前没有会话上下文，无法保存计划' }
      const cur = getPlan(id)
      const steps = parsePlanSteps(args.steps ?? args.items ?? args.todos)
      const action = (
        str(args.action ?? args.op) ||
        (steps.length ? 'set' : args.done !== undefined ? 'done' : 'show')
      )
        .trim()
        .toLowerCase()
      const stepNo = parseInt(str(args.step ?? args.n ?? args.index ?? args.done), 10)
      const mark = (status: PlanStatus): ToolResult => {
        if (!cur) return { ok: false, output: '还没有计划。先调用 plan(action: "set", steps: [...]) 列出步骤。' }
        const doing = cur.steps.findIndex((s) => s.status === 'doing')
        const todo = cur.steps.findIndex((s) => s.status === 'todo')
        const i = (Number.isFinite(stepNo) && stepNo > 0 ? stepNo : (doing >= 0 ? doing : todo) + 1) - 1
        if (i < 0 || i >= cur.steps.length) return { ok: false, output: `step 必须是 1..${cur.steps.length}` }
        let list = cur.steps.map((s, k) => {
          if (k === i) return { ...s, status }
          // 同时只允许一个 doing：标记新的进行中时，旧的回退为待办
          if (status === 'doing' && s.status === 'doing') return { ...s, status: 'todo' as PlanStatus }
          return s
        })
        // 完成/跳过后自动把下一个待办置为进行中
        if ((status === 'done' || status === 'skipped') && !list.some((s) => s.status === 'doing')) {
          const next = list.findIndex((s) => s.status === 'todo')
          if (next >= 0) list = list.map((s, k) => (k === next ? { ...s, status: 'doing' as PlanStatus } : s))
        }
        const plan: Plan = { ...cur, steps: list, updatedAt: Date.now() }
        putPlan(id, plan)
        const view = planView(plan)
        return { ok: true, title: `计划 ${plan.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length}/${plan.steps.length}`, output: view }
      }
      const show = (plan: Plan): ToolResult => {
        const view = planView(plan)
        return {
          ok: true,
          title: `计划 ${plan.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length}/${plan.steps.length}`,
          output: `${view}${plan.steps.every((s) => s.status === 'done' || s.status === 'skipped') ? '\nAll steps done.' : ''}`
        }
      }
      switch (action) {
        case 'set':
        case 'new':
        case 'create':
        case 'replace': {
          if (!steps.length) return { ok: false, output: '缺少参数 steps（字符串数组，最多 12 条）' }
          const plan: Plan = {
            title: str(args.title ?? args.goal ?? args.name).slice(0, 80),
            steps: steps.map((text, i) => ({ text, status: i === 0 ? ('doing' as PlanStatus) : ('todo' as PlanStatus) })),
            updatedAt: Date.now()
          }
          putPlan(id, plan)
          return show(plan)
        }
        case 'add':
        case 'append': {
          const base = cur ?? { title: str(args.title), steps: [], updatedAt: Date.now() }
          const more = steps.length ? steps : parsePlanSteps(args.text ?? args.item)
          if (!more.length) return { ok: false, output: '缺少要追加的步骤' }
          const plan: Plan = {
            ...base,
            steps: [...base.steps, ...more.map((text) => ({ text, status: 'todo' as PlanStatus }))].slice(0, PLAN_MAX_STEPS),
            updatedAt: Date.now()
          }
          putPlan(id, plan)
          return show(plan)
        }
        case 'done':
        case 'check':
        case 'complete':
        case 'tick':
          return mark('done')
        case 'doing':
        case 'start':
        case 'progress':
          return mark('doing')
        case 'skip':
        case 'skipped':
          return mark('skipped')
        case 'clear':
        case 'reset':
        case 'delete':
          putPlan(id, null)
          return { ok: true, title: '已清除计划', output: 'Plan cleared.' }
        default:
          return cur ? show(cur) : { ok: true, title: '暂无计划', output: 'No plan yet. Use plan(action: "set", steps: [...]) to create one.' }
      }
    }
  },
  {
    name: 'recall',
    label: '回忆历史',
    promptLine: 'recall(query, scope?: chat|all, limit?) — search earlier messages in this or all conversations',
    description: '检索本对话（scope=all 时含全部会话）里较早的消息，返回时间、角色与片段。',
    risk: 'read',
    defaultEnabled: true,
    async run(args, env) {
      const q = str(args.query ?? args.q ?? args.text)
      if (!q.trim()) return { ok: false, output: '缺少 query' }
      const scope = str(args.scope ?? args.in ?? args.where).toLowerCase() === 'all' ? 'all' : 'chat'
      const limit = Math.min(10, Math.max(1, num(args.limit ?? args.n ?? args.count, 5)))
      const hits = recallHistory(q, scope, env.conversationId, limit)
      const where = scope === 'all' ? '全部会话' : '本对话'
      if (!hits.length) return { ok: true, title: '没有回忆', output: `${where}里没有匹配「${q}」的较早消息。` }
      const body = hits
        .map((h, i) => {
          const other = scope === 'all' && h.conversationId !== env.conversationId ? `，会话「${h.title}」` : ''
          return `${i + 1}. [${h.role} · ${fmtTime(h.time)}${other}] ${h.snippet}`
        })
        .join('\n')
      return { ok: true, title: `回忆「${q}」（${hits.length} 条）`, output: `${where}找到 ${hits.length} 条：\n${body}` }
    }
  },
  {
    name: 'kb_search',
    label: '知识库检索',
    promptLine: "kb_search(query, top_k?) — search the user's knowledge base documents",
    description: '检索用户知识库里已建索引的文档，返回最相关的摘录与来源文件名。',
    risk: 'read',
    defaultEnabled: true,
    async run(args) {
      const q = str(args.query ?? args.q ?? args.text)
      if (!q.trim()) return { ok: false, output: '缺少 query' }
      if (!hasIndex()) return { ok: false, output: '知识库还没有索引（先在「知识库」页导入文档并建立索引）。', title: '知识库为空' }
      const topK = Math.min(8, Math.max(1, num(args.top_k ?? args.topK ?? args.k, 4)))
      try {
        const hits = await retrieve(q, topK)
        if (!hits.length) return { ok: true, title: '知识库无匹配', output: `知识库里没有匹配「${q}」的内容。` }
        const body = hits
          .map((h, i) => `[${i + 1}] (${h.docName}, 相关度 ${h.score.toFixed(2)})\n${h.text.slice(0, 900)}`)
          .join('\n\n')
        return {
          ok: true,
          title: `知识库「${q}」（${hits.length} 段）`,
          output: `知识库中最相关的内容：\n\n${body}`
        }
      } catch (e) {
        return { ok: false, output: `知识库检索失败：${(e as Error).message}` }
      }
    }
  },
  {
    name: 'time',
    label: '当前时间',
    promptLine: 'time(time_zone?) — current date and time (optional IANA time zone like Asia/Shanghai)',
    description: '获取当前日期时间（可指定 IANA 时区，如 Asia/Shanghai、UTC）。',
    risk: 'safe',
    defaultEnabled: true,
    async run(args) {
      const tz = str(args.time_zone ?? args.timezone ?? args.zone).trim()
      const out = timeNow(tz || undefined)
      return { ok: true, title: '当前时间', output: out }
    }
  },
  {
    name: 'system_info',
    label: '系统信息',
    promptLine: 'system_info() — OS/CPU/RAM/GPU and current model state',
    description: '操作系统、CPU、内存、GPU 显存与当前加载模型等运行环境信息。',
    risk: 'safe',
    defaultEnabled: true,
    async run() {
      const engine = getEngineState()
      const free = os.freemem()
      const total = os.totalmem()
      const lines = [
        `系统：${os.type()} ${os.release()}（${process.arch}）`,
        `主机名：${os.hostname()}`,
        `CPU：${os.cpus()[0]?.model ?? '未知'} × ${os.cpus().length}`,
        `内存：可用 ${fmtBytes(free)} / 共 ${fmtBytes(total)}`,
        `工作区：${workspaceRoot()}`,
        `模型目录：${settings.get().modelsDir}`,
        await gpuSummary(),
        `推理引擎：${engine.status === 'ready' ? '已就绪' : engine.status}${
          engine.modelFile ? `，模型 ${engine.modelFile}` : ''
        }${engine.ngl ? `，GPU 层 ${engine.ngl}` : ''}${engine.port ? `，端口 ${engine.port}` : ''}`
      ]
      return { ok: true, title: '系统信息', output: lines.join('\n') }
    }
  },
  {
    name: 'http_request',
    label: 'HTTP 请求',
    promptLine:
      'http_request(url, method?, headers?, body?) — call a JSON/web API (GET/POST/PUT/DELETE, public hosts only)',
    description: '发送 HTTP 请求（GET/POST/PUT/PATCH/DELETE），返回状态码与响应文本（最多 8000 字符）。',
    risk: 'network',
    defaultEnabled: true,
    async run(args) {
      const raw = str(args.url)
      if (!raw) return { ok: false, output: '缺少 url' }
      const method = (str(args.method) || 'GET').toUpperCase()
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) {
        return { ok: false, output: `不支持的 method：${method}` }
      }
      let headers: Record<string, string> = {}
      const rawHeaders = args.headers
      if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
        headers = Object.fromEntries(
          Object.entries(rawHeaders as Record<string, unknown>).map(([k, v]) => [k, str(v)])
        )
      } else if (typeof rawHeaders === 'string' && rawHeaders.trim()) {
        try {
          const parsed = JSON.parse(rawHeaders) as Record<string, unknown>
          headers = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, str(v)]))
        } catch {
          return { ok: false, output: 'headers 必须是 JSON 对象' }
        }
      }
      const body = str(args.body ?? args.data)
      if (body && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json'
      }
      if (body.length > MAX_PAGE_BYTES) return { ok: false, output: '请求体过大（上限 512 KB）' }
      const signal = AbortSignal.timeout(30_000)
      let target = raw
      // GET/HEAD 跟随重定向（每跳都重新做 SSRF 校验），POST 等不跟随以免丢请求体
      for (let redirects = 0; ; redirects++) {
        const { url, addresses } = await assertPublicUrl(target)
        const result = await new Promise<{ status: number; location?: string; text: string }>((resolve, reject) => {
          const client = url.protocol === 'https:' ? https : http
          const req = client.request(
            url,
            {
              method,
              headers: { 'User-Agent': UA, Accept: '*/*', ...headers },
              signal,
              agent: false,
              lookup: (_host, options, callback) => {
                if (options.all) callback(null, addresses)
                else callback(null, addresses[0].address, addresses[0].family)
              }
            },
            (res) => {
              const status = res.statusCode ?? 0
              const location = str(res.headers.location) || undefined
              if ([301, 302, 303, 307, 308].includes(status) && location) {
                res.destroy()
                resolve({ status, location, text: '' })
                return
              }
              const chunks: Buffer[] = []
              let size = 0
              let truncated = false
              res.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (size > MAX_PAGE_BYTES) {
                  truncated = true
                  res.destroy()
                  return
                }
                chunks.push(chunk)
              })
              const finish = (): void => {
                const bodyText = Buffer.concat(chunks).toString('utf-8')
                const contentType = str(res.headers['content-type'])
                const shown = /json|text|xml|javascript|event-stream/i.test(contentType)
                  ? bodyText
                  : `（二进制响应 ${contentType || '未知类型'}，${size} 字节，未解析）`
                resolve({
                  status,
                  text: `HTTP ${status}${truncated ? '（响应超过 512 KB 已截断）' : ''}\n${shown.slice(0, 8000)}`
                })
              }
              res.on('end', finish)
              // destroy() 后可能只触发 close 不触发 end：兜底一次（finish 幂等性靠 resolve 语义）
              res.on('close', () => {
                if (truncated) finish()
              })
              res.on('error', (e) => (truncated ? finish() : reject(e)))
            }
          )
          req.on('error', reject)
          if (body && method !== 'GET' && method !== 'HEAD') req.write(body)
          req.end()
        })
        if (result.location && (method === 'GET' || method === 'HEAD')) {
          if (redirects >= MAX_REDIRECTS) return { ok: false, output: '重定向次数过多' }
          target = new URL(result.location, target).href
          continue
        }
        return { ok: true, title: `${method} ${new URL(target).hostname}`, output: result.text }
      }
    }
  },
  {
    name: 'clipboard',
    label: '剪贴板',
    promptLine: 'clipboard(action=read|write, text?) — read the current clipboard or copy text to it',
    description: '读取系统剪贴板文本，或把文本写入剪贴板（写前请确认是要给用户复制的内容）。',
    risk: 'write',
    defaultEnabled: false,
    async run(args) {
      const hasText = str(args.text ?? args.content).length > 0
      const action = (str(args.action) || (hasText ? 'write' : 'read')).toLowerCase()
      if (action === 'read') {
        const text = clipRead()
        if (!text.trim()) return { ok: true, title: '剪贴板', output: '剪贴板是空的（或不是文本）' }
        return { ok: true, title: `读取剪贴板（${text.length} 字符）`, output: text.slice(0, 8000) }
      }
      if (action === 'write' || action === 'copy') {
        const text = str(args.text ?? args.content)
        if (!text) return { ok: false, output: '缺少 text' }
        clipboard.writeText(text)
        return { ok: true, title: `复制到剪贴板（${text.length} 字符）`, output: `已写入剪贴板（${text.length} 字符）。` }
      }
      return { ok: false, output: 'action 必须是 read 或 write' }
    }
  },
  {
    name: 'generate_image',
    label: '本地生图',
    promptLine: 'generate_image(prompt, negative?, width?, height?, steps?) — local Stable Diffusion image',
    description: '用本地 stable-diffusion.cpp 生成图片（512×512 约需数十秒），返回图片文件名。',
    risk: 'write',
    defaultEnabled: false,
    async run(args) {
      const prompt = str(args.prompt ?? args.text)
      if (!prompt.trim()) return { ok: false, output: '缺少 prompt' }
      const models = listSdModelInfos()
      if (!models.length) return { ok: false, output: '没有可用的生图模型（在「生图」页安装 SD 模型）', title: '未安装生图模型' }
      // 优先自带 VAE / 文本编码器的完整模型；分离模型的组件只在生图页里配
      const model = models.find((m) => !m.diffusionOnly && m.family !== 'other') ?? models[0]
      const width = Math.min(1024, Math.max(128, num(args.width ?? args.w, 512)))
      const height = Math.min(1024, Math.max(128, num(args.height ?? args.h, 512)))
      const steps = Math.min(50, Math.max(1, num(args.steps, 20)))
      try {
        const out = await generateImage({
          modelPath: model.path,
          prompt,
          negative: str(args.negative ?? args.neg),
          width: Math.round(width / 64) * 64,
          height: Math.round(height / 64) * 64,
          steps,
          cfgScale: num(args.cfg_scale ?? args.cfg, 7),
          seed: num(args.seed, -1)
        })
        const name = path.basename(out)
        return {
          ok: true,
          title: `生成图片 ${name}`,
          output: `已生成图片：${name}\n{image: ${name}}\n提示词：${prompt}`
        }
      } catch (e) {
        return { ok: false, output: `生图失败：${(e as Error).message}` }
      }
    }
  },
  {
    name: 'run_command',
    label: '运行命令',
    promptLine:
      'run_command(command, cwd?) — run a shell command in the workspace (opt-in in settings; 30s timeout)',
    description:
      '在工作区里运行 shell 命令（默认关闭，需在设置里显式启用）。cwd 只能是工作区内目录，30 秒超时。',
    risk: 'exec',
    defaultEnabled: false,
    async run(args) {
      const command = str(args.command ?? args.cmd ?? args.script)
      if (!command.trim()) return { ok: false, output: '缺少 command' }
      if (command.length > 2000) return { ok: false, output: '命令过长（上限 2000 字符）' }
      const cwd = args.cwd ? resolveInWorkspace(str(args.cwd)) : workspaceRoot()
      if (fs.existsSync(cwd) && !fs.statSync(cwd).isDirectory()) return { ok: false, output: 'cwd 不是目录' }
      fs.mkdirSync(cwd, { recursive: true })
      // 默认每条命令都弹窗确认；用户可在设置里关掉确认（agentShellAutoApprove）
      const autoApprove = settings.get().agentShellAutoApprove === true
      if (!autoApprove) {
        const allowed = await confirmShell(command)
        if (!allowed) return { ok: false, title: '命令被拒绝', output: '用户拒绝了这条命令，请换一种做法或直接说明需要用户手动执行。' }
      }
      const output = await runShell(command, cwd)
      return {
        ok: true,
        title: `运行 ${command.slice(0, 60)}`,
        output: `$ ${command}\n${output}`
      }
    }
  }
]

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]))
