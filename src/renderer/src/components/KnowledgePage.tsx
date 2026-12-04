import { useEffect, useState } from 'react'
import Icon from './Icon'
import type { EmbedState, KbDoc } from '../../../shared/types'
import { t } from '../i18n'

/**
 * 知识库页：导入文档 / 粘贴文本 → 向量索引 → 对话时自动检索注入。
 * embedding 用独立 llama-server 实例（首次索引会自动启动）。
 */
export default function KnowledgePage(): React.ReactElement {
  const [docs, setDocs] = useState<KbDoc[]>([])
  const [embed, setEmbed] = useState<EmbedState | null>(null)
  const [progress, setProgress] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [pasteName, setPasteName] = useState('')
  const [pasteText, setPasteText] = useState('')
  const [msg, setMsg] = useState('')

  useEffect(() => {
    void window.tern.kb.list().then(setDocs)
    void window.tern.kb.embedState().then(setEmbed)
    const offEmbed = window.tern.kb.onEmbedState(setEmbed)
    const offProg = window.tern.kb.onIndexProgress((p) => {
      setProgress(`${p.docName} · ${p.done}/${p.total}`)
    })
    return () => {
      offEmbed()
      offProg()
    }
  }, [])

  const refresh = async (): Promise<void> => {
    setDocs(await window.tern.kb.list())
  }

  const pick = async (): Promise<void> => {
    setMsg('')
    try {
      const added = await window.tern.kb.pickAdd()
      if (added?.length) {
        setMsg(`已导入 ${added.length} 个文档`)
        await refresh()
      }
    } catch (e) {
      setMsg(`导入失败：${(e as Error).message}`)
    }
  }

  const addPaste = async (): Promise<void> => {
    if (!pasteText.trim()) return
    try {
      await window.tern.kb.addText(pasteName.trim() || '粘贴文本.txt', pasteText)
      setPasteName('')
      setPasteText('')
      setMsg('已加入知识库')
      await refresh()
    } catch (e) {
      setMsg(`失败：${(e as Error).message}`)
    }
  }

  const index = async (): Promise<void> => {
    setBusy(true)
    setMsg('')
    try {
      const r = await window.tern.kb.index()
      setMsg(`索引完成：${r.docs} 个文档 / ${r.chunks} 块`)
      await refresh()
    } catch (e) {
      setMsg(`索引失败：${(e as Error).message}`)
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  const pending = docs.some((d) => !d.indexed)

  return (
    <main className="page-main glass">
      <header className="page-head">
        <div className="page-title">
          <h2>{t('知识库')}</h2>
          <p className="page-sub">{t('对话时会自动检索相关知识并注入上下文（本地向量检索，数据不出电脑）')}</p>
        </div>
        <div className="page-actions">
          <button className="btn tiny primary" onClick={() => void pick()}>
            <Icon name="plus" size={13} strokeWidth={2.2} /> {t('导入文档')}
          </button>
          <button className="btn tiny" disabled={busy || !docs.length} onClick={() => void index()}>
            {busy ? t('索引中…') : t('建立索引')}
          </button>
        </div>
      </header>

      <div className="page-body">
        <div className="page-stack">
          <div className="kb-summary">
            <span className="pill">
              <Icon name="file" size={13} /> {docs.length} {t('个文档')}
            </span>
            <span className="pill">
              {embed
                ? embed.status === 'ready'
                  ? `${t('检索服务就绪')} · ${embed.modelFile ?? ''}`
                  : `${t('检索服务')}：${embed.status}`
                : t('检索服务未启动')}
            </span>
            {pending && <span className="tag bn">{t('有待索引文档')}</span>}
          </div>

          <h4>{t('文档')}（{docs.length}）</h4>
          <div className="kb-list page-kb-list">
            {docs.length === 0 && <div className="dim">{t('还没有文档')}</div>}
            {docs.map((d) => (
              <div key={d.id} className="kb-item">
                <div className="kb-line">
                  <span className="kb-name">{d.name}</span>
                  <span className="dim tiny-text">
                    {(d.sizeBytes / 1024).toFixed(0)} KB · {d.chunks.length} {t('块')} ·{' '}
                    {d.indexed ? t('已索引') : t('未索引')}
                  </span>
                  <button
                    className="icon-btn tiny-btn"
                    title={t('删除')}
                    onClick={() => void window.tern.kb.remove(d.id).then(refresh)}
                  >
                    <Icon name="x" size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <h4>{t('粘贴文本')}</h4>
          <div className="kv">
            <span>{t('名称')}</span>
            <input value={pasteName} placeholder="notes.txt" onChange={(e) => setPasteName(e.target.value)} />
          </div>
          <textarea
            className="kb-paste"
            rows={7}
            value={pasteText}
            placeholder={t('把要记住的文字粘到这里…')}
            onChange={(e) => setPasteText(e.target.value)}
          />
          <div className="row">
            <button className="btn tiny" disabled={!pasteText.trim()} onClick={() => void addPaste()}>
              {t('加入知识库')}
            </button>
          </div>

          <div className="status">
            {embed && (
              <>
                {t('检索服务')}：{embed.status === 'ready' ? `${t('就绪')} · ${embed.modelFile}` : embed.status}
                {embed.error ? ` · ${embed.error}` : ''}
                {embed.dim ? ` · ${embed.dim}${t('维')}` : ''}
              </>
            )}
            {pending && <div className="dim">{t('有文档尚未建立索引，索引后才能被检索')}</div>}
          </div>
          {progress && <div className="status">{progress}</div>}
          {msg && <div className="status" role="status">{msg}</div>}
        </div>
      </div>
    </main>
  )
}
