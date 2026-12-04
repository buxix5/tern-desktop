/**
 * 轻量 i18n（7 语言文案 + 桌面版专用词典）
 *
 * 两层查表：
 *   1. locales/desktop.json —— 桌面版自有的界面文案（键=简体中文原文）
 *   2. locales/<lang>.json  —— 从安卓版 strings.xml 提取的全量文案（键=哈希 key），
 *      运行时用「中文原文 → key」反查，命中即翻译
 * 都找不到就回落中文原文。
 */
type Dict = Record<string, string>

export const LANGS = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
  { code: 'de', label: 'Deutsch' },
  { code: 'es', label: 'Español' },
  { code: 'hi', label: 'हिन्दी' }
] as const

let lang = 'zh-CN'
let baseZh: Dict = {}
let zhReverse: Record<string, string> = {}
let baseCur: Dict = {}
let desktopAll: Record<string, Dict> = {}
let initSeq = 0
const listeners = new Set<() => void>()

function buildReverse(d: Dict): void {
  zhReverse = {}
  for (const [k, v] of Object.entries(d)) {
    if (!(v in zhReverse)) zhReverse[v] = k
  }
}

export async function initI18n(code: string): Promise<void> {
  // 连续快速切换时，只让最后一次生效，避免旧语言的异步加载把新语言覆盖掉
  const seq = ++initSeq
  if (Object.keys(baseZh).length === 0) {
    baseZh = ((await import('./locales/zh-CN.json')).default ?? {}) as Dict
    buildReverse(baseZh)
    desktopAll = ((await import('./locales/desktop.json')).default ?? {}) as unknown as Record<string, Dict>
  }
  let current = baseZh
  if (code !== 'zh-CN') {
    try {
      const mod = await import(`./locales/${code}.json`)
      current = (mod.default ?? {}) as Dict
    } catch {
      current = baseZh
    }
  }
  if (seq !== initSeq) return
  lang = code
  baseCur = current
  for (const l of listeners) l()
}

export function getLang(): string {
  return lang
}

export function onLangChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** 翻译一条中文原文 */
export function t(zhText: string): string {
  if (lang === 'zh-CN' || !zhText) return zhText
  const own = desktopAll[lang]?.[zhText]
  if (own) return own
  const key = zhReverse[zhText]
  if (!key) return zhText
  return baseCur[key] ?? zhText
}
