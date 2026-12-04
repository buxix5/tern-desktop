import { useEffect, useRef, useState } from 'react'
import Modal from './Modal'
import { t } from '../i18n'

interface Props {
  open: boolean
  onClose: () => void
}

/** 离线翻译：用已加载的本地模型，支持流式输出与复制 */
export default function TranslateModal({ open, onClose }: Props): React.ReactElement | null {
  const [langs, setLangs] = useState<{ code: string; label: string }[]>([])
  const [target, setTarget] = useState('en')
  const [source, setSource] = useState<'auto' | string>('auto')
  const [text, setText] = useState('')
  const [out, setOut] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const offRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!open) return
    void window.tern.translate.langs().then(setLangs)
    offRef.current = window.tern.translate.onDelta((d) => setOut((cur) => cur + d))
    return () => {
      offRef.current?.()
      offRef.current = null
    }
  }, [open])

  if (!open) return null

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
    <Modal title={t('离线翻译')} onClose={onClose}>
      <div className="modal-body">
        <div className="row wrap" style={{ marginTop: 0 }}>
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

        <h4>{t('原文')}</h4>
        <textarea
          className="kb-paste"
          rows={6}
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

        <h4>{t('译文')}</h4>
        <div className="quick-answer" style={{ minHeight: 80 }}>
          {out || (busy ? '…' : '')}
        </div>
        {msg && <div className="status">{msg}</div>}
        <div className="dim tiny-text">{t('使用本地模型翻译，文字不会离开本机')}</div>
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          {t('关闭')}
        </button>
      </div>
    </Modal>
  )
}
