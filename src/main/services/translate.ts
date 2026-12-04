/**
 * 离线翻译：用当前加载的本地模型完成（零额外依赖，数据不出电脑）。
 *
 * 与安卓版 一致支持「当前模型」路径；Bergamot 离线包（WASM）作为后续可选加速方案。
 */
import { beginInference, getEngineState, touch } from './engineManager'
import { settings } from './settings'

export const LANGS = [
  { code: 'zh', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'de', label: 'Deutsch' },
  { code: 'fr', label: 'Français' },
  { code: 'es', label: 'Español' },
  { code: 'ru', label: 'Русский' }
] as const

const NAME: Record<string, string> = {
  zh: 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  ru: 'Russian'
}

export interface TranslateOptions {
  text: string
  target: string
  /** 源语言（auto 时让模型自己判断） */
  source?: string
  signal?: AbortSignal
  onDelta?: (s: string) => void
}

function buildPrompt(text: string, target: string, source?: string): { role: string; content: string }[] {
  const to = NAME[target] ?? target
  const toNative = LANGS.find((l) => l.code === target)?.label ?? target
  const from = source && source !== 'auto' ? `（源语言：${NAME[source] ?? source}）` : ''
  // 说明放用户消息里：小模型（0.6B 级）对 system 里的指令跟随较弱，
  // 且明确「只输出译文」能避免原样回显。
  return [
    { role: 'system', content: 'You are a professional translator. Reply with the translation only.' },
    {
      role: 'user',
      content: `请把下面这段文字翻译成${toNative}（${to}）${from}。只输出译文，不要解释、不要加引号：

${text}`
    }
  ]
}

/** 翻译一段文本（流式回调可选） */
export async function translate(opts: TranslateOptions): Promise<string> {
  const st = getEngineState()
  if (st.status !== 'ready' || !st.port) throw new Error('请先加载一个模型（翻译使用本地模型）')
  if (!opts.text.trim()) return ''
  const cfg = settings.get()

  const releaseInference = beginInference()
  try {
    const res = await fetch(`http://127.0.0.1:${st.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: opts.signal,
      body: JSON.stringify({
        model: 'default',
        messages: buildPrompt(opts.text, opts.target, opts.source),
        stream: true,
        temperature: 0.2,
        max_tokens: Math.min(cfg.maxTokens, 4096),
        chat_template_kwargs: { enable_thinking: false }
      })
    })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let acc = ''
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
        try {
          const j = JSON.parse(p) as { choices?: { delta?: { content?: string } }[] }
          const c = j.choices?.[0]?.delta?.content
          if (c) {
            acc += c
            opts.onDelta?.(c)
            touch()
          }
        } catch {
          /* 忽略坏分片 */
        }
      }
    }
    return acc.trim()
  } finally {
    releaseInference()
  }
}
