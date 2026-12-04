import { useEffect, useState } from 'react'
import { t } from '../i18n'

/** 离线翻译页：用已加载的本地模型，支持流式输出与复制 */
export default function TranslatePage(): React.ReactElement {
  const [langs, setLangs] = useState<{ code: string; label: string }[]>([])
  const [target, setTarget] = useState('en')
  const [source, setSource] = useState<'auto' | string>('auto')
  const [text, setText] = useState('')
  const [out, setOut] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    void window.tern.translate.langs().then(setLangs)
    return window.tern.translate.onDelta((d) => setOut((cur) => cur + d))
  }, [])

  const run = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy(true)
    setOut('')
    setMsg('')
    try {
      const res = await window.tern.translate.run({ text, target, source })
      setOut(res)
    } catch (e) {
      setMsg(`翻译失败：${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const copy = async (s: string): Promise<void> => {
    await window.tern.quick.copy(s)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  return (
    <main className="page-main glass">
      <header className="page-head">
        <div className="page-title">
          <h2>{t('离线翻译')}</h2>
          <p className="page-sub">{t('使用本地模型翻译，文字不会离开本机')}</p>
        </div>
        <div className="page-actions">
          <button className="btn tiny" disabled={!out} onClick={() => void copy(out)}>
            {copied ? t('已复制') : t('复制结果')}
          </button>
        </div>
      </header>

      <div className="page-body">
        <div className="translate-toolbar">
          <label className="kv" style={{ flex: 1 }}>
            <span>{t('源语言')}</span>
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="auto">{t('自动')}</option>
              {langs.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="kv" style={{ flex: 1 }}>
            <span>{t('目标语言')}</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              {langs.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="translate-layout">
          <section className="translate-source">
            <h4>{t('原文')}</h4>
            <textarea
              className="kb-paste translate-text"
              rows={14}
              value={text}
              placeholder={t('粘贴或输入要翻译的文字…')}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="row">
              <button className="btn tiny primary" disabled={busy || !text.trim()} onClick={() => void run()}>
                {busy ? t('翻译中…') : t('翻译')}
              </button>
              <button className="btn tiny" disabled={!out} onClick={() => void copy(out)}>
                {copied ? t('已复制') : t('复制结果')}
              </button>
              <button className="btn tiny" disabled={!out} onClick={() => void copy(out).then(() => setText(out))}>
                {t('用作原文')}
              </button>
            </div>
          </section>

          <section className="translate-result">
            <h4>{t('译文')}</h4>
            <div className="quick-answer translate-answer" aria-live="polite">
              {out || (busy ? '…' : '')}
            </div>
            {msg && <div className="status" role="status">{msg}</div>}
            <div className="dim tiny-text" style={{ marginTop: 8 }}>
              {t('使用本地模型翻译，文字不会离开本机')}
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}
