/**
 * 工具调用解析（移植自安卓版 `agent/core/ToolCallParser.kt` 的核心格式）：
 *  1. 围栏代码块   ```tool / ```tool_call / ```json  + {"tool":…,"args":…}
 *  2. Qwen 风格    <tool_call>{"name":…,"arguments":…}</tool_call>
 *  3. OpenAI 风格  {"function":{"name":…,"arguments":"{…}"}}
 *  4. 裸 JSON      {"tool":…,…}（含前后说明文字）
 *
 * 解析前先去掉 <think>…</think>（思考里出现的调用不执行，与安卓版 一致）。
 */

export interface ToolCall {
  name: string
  args: Record<string, unknown>
}

export type Parsed =
  | { kind: 'call'; call: ToolCall; before: string }
  | { kind: 'final'; text: string }
  | { kind: 'malformed'; error: string; before: string }

/** 常见别名归一（模型常用简写） */
const ALIASES: Record<string, string> = {
  ls: 'list_dir',
  dir: 'list_dir',
  cat: 'read_file',
  read: 'read_file',
  open: 'read_file',
  write: 'write_file',
  save: 'write_file',
  create_file: 'write_file',
  edit: 'edit_file',
  replace: 'edit_file',
  patch: 'edit_file',
  str_replace: 'edit_file',
  rm: 'delete_file',
  del: 'delete_file',
  remove_file: 'delete_file',
  mv: 'move_file',
  move: 'move_file',
  rename: 'move_file',
  fetch: 'web_fetch',
  browse: 'web_fetch',
  http: 'http_request',
  request: 'http_request',
  curl: 'http_request',
  search: 'web_search',
  google: 'web_search',
  calc: 'calculator',
  compute: 'calculator',
  remember: 'memory',
  todo: 'plan',
  todos: 'plan',
  plan: 'plan',
  recall: 'recall',
  history: 'recall',
  kb: 'kb_search',
  kb_search: 'kb_search',
  knowledge: 'kb_search',
  now: 'time',
  date: 'time',
  clock: 'time',
  sysinfo: 'system_info',
  system: 'system_info',
  env: 'system_info',
  shell: 'run_command',
  bash: 'run_command',
  exec: 'run_command',
  command: 'run_command',
  run: 'run_command',
  image: 'generate_image',
  draw: 'generate_image',
  gen_image: 'generate_image',
  copy: 'clipboard',
  paste: 'clipboard',
  grep: 'search_local',
  find: 'search_local'
}

function canonical(name: string): string {
  const n = name.trim().toLowerCase().replace(/[\s-]/g, '_')
  return ALIASES[n] ?? n
}

/** 去掉思考段，返回可见文本 */
export function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').trim()
}

/** 宽松 JSON 修复：单引号、尾逗号、Python 字面量、全角标点 */
export function repairJson(raw: string): string {
  let s = raw
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/：/g, ':')
    .replace(/，/g, ',')
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/\bNone\b/g, 'null')
  // 单引号键/值 → 双引号（只在没有双引号的简单场景）
  if (!s.includes('"')) s = s.replace(/'/g, '"')
  // 尾逗号
  s = s.replace(/,\s*([}\]])/g, '$1')
  return s
}

function tryJson(raw: string): unknown {
  for (const cand of [raw, repairJson(raw)]) {
    try {
      return JSON.parse(cand)
    } catch {
      /* 试下一种修复 */
    }
  }
  return undefined
}

/** 从对象里提取 {name, args}；支持 {"tool":…} / {"name":…} / OpenAI function 形态 */
function toCall(obj: unknown): ToolCall | null {
  if (!obj || typeof obj !== 'object') return null
  const o = obj as Record<string, unknown>
  // OpenAI: {"function":{"name":"x","arguments":"{...}"}}
  if (o.function && typeof o.function === 'object') {
    const f = o.function as Record<string, unknown>
    if (typeof f.name === 'string') {
      let args: Record<string, unknown> = {}
      if (typeof f.arguments === 'string') {
        const parsed = tryJson(f.arguments)
        if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>
      } else if (f.arguments && typeof f.arguments === 'object') {
        args = f.arguments as Record<string, unknown>
      }
      return { name: canonical(f.name), args }
    }
  }
  const name = (o.tool ?? o.name ?? o.tool_name) as string | undefined
  if (typeof name !== 'string') return null
  let args: Record<string, unknown> = {}
  const a = o.args ?? o.arguments ?? o.parameters ?? o.input
  if (typeof a === 'string') {
    const parsed = tryJson(a)
    if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>
  } else if (a && typeof a === 'object') {
    args = a as Record<string, unknown>
  }
  // 其余顶层字段并入 args（模型常把参数平铺）
  for (const [k, v] of Object.entries(o)) {
    if (['tool', 'name', 'tool_name', 'args', 'arguments', 'parameters', 'input', 'function'].includes(k)) continue
    if (!(k in args)) args[k] = v
  }
  return { name: canonical(name), args }
}

/** 从候选文本中找第一个 JSON 对象（用括号配对，容忍前后说明文字） */
function findJsonObject(text: string): { json: string; start: number; end: number } | null {
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    let depth = 0
    let inStr = false
    let quote = ''
    let esc = false
    for (let i = start; i < text.length; i++) {
      const c = text[i]
      if (inStr) {
        if (esc) esc = false
        else if (c === '\\') esc = true
        else if (c === quote) inStr = false
        continue
      }
      if (c === '"' || c === "'") {
        inStr = true
        quote = c
      } else if (c === '{') depth++
      else if (c === '}') {
        depth--
        if (depth === 0) return { json: text.slice(start, i + 1), start, end: i + 1 }
      }
    }
  }
  return null
}

/**
 * 解析模型输出。找到调用就返回 call（以及调用之前的正文），否则视为最终答案。
 */
export function parseReply(raw: string): Parsed {
  const text = stripThinking(raw)
  if (!text) return { kind: 'final', text: '' }

  // 1) <tool_call> … </tool_call>
  const tag = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/i.exec(text)
  if (tag) {
    const body = tag[1].trim()
    const obj = tryJson(body)
    const call = toCall(obj)
    if (call) return { kind: 'call', call, before: text.slice(0, tag.index).trim() }
    // XML 风格：<function=name><parameter=k>v</parameter></function>
    const fn = /<function\s*=\s*([\w_]+)\s*>([\s\S]*?)<\/function>/i.exec(body)
    if (fn) {
      const args: Record<string, unknown> = {}
      for (const m of fn[2].matchAll(/<parameter\s*=\s*([\w_]+)\s*>([\s\S]*?)<\/parameter>/gi)) {
        args[m[1]] = m[2].trim()
      }
      return { kind: 'call', call: { name: canonical(fn[1]), args }, before: text.slice(0, tag.index).trim() }
    }
    // 裸 JSON 修复后仍失败 → 格式错误
    const obj2 = findJsonObject(repairJson(body))
    if (obj2) {
      const call2 = toCall(tryJson(obj2.json))
      if (call2) return { kind: 'call', call: call2, before: text.slice(0, tag.index).trim() }
    }
    return { kind: 'malformed', error: `工具调用格式无法解析：${body.slice(0, 200)}`, before: text.slice(0, tag.index).trim() }
  }

  // 2) 围栏代码块（tool / tool_call / json）
  const fence = /```(?:tool|tool_call|toolcall|tool_code|function|function_call|json)?\s*\n([\s\S]*?)```/gi
  for (let m = fence.exec(text); m; m = fence.exec(text)) {
    const body = m[1].trim()
    if (!body.startsWith('{')) continue
    const call = toCall(tryJson(body))
    if (call) return { kind: 'call', call, before: text.slice(0, m.index).trim() }
  }

  // 3) 裸 JSON 对象（整段就是调用，或前后带说明）
  const found = findJsonObject(text)
  if (found) {
    const call = toCall(tryJson(found.json))
    if (call && (call.name === 'read_file' || call.name === 'write_file' || Object.keys(call.args).length > 0 || true)) {
      // 只有当对象确实像调用时才认（避免把正常 JSON 回答误判）
      const obj = tryJson(found.json) as Record<string, unknown> | undefined
      const looksLikeCall =
        !!obj &&
        (typeof obj.tool === 'string' || typeof obj.name === 'string' || typeof obj.function === 'object')
      if (looksLikeCall) {
        const before = (text.slice(0, found.start) + text.slice(found.end)).trim()
        return { kind: 'call', call, before }
      }
    }
  }

  return { kind: 'final', text }
}
