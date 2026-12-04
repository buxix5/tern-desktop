import { useEffect, useState } from 'react'
import type {
  BackendChoice,
  LoraEntry,
  DownloadProgress,
  EngineState,
  GpuInfo,
  LlamaInstall,
  ModelEntry
} from '../../../shared/types'
import type { CatalogItem } from '../catalog'
import Icon from './Icon'
import Modal from './Modal'
import { t } from '../i18n'

interface Props {
  open: boolean
  onClose: () => void
  gpu: GpuInfo | null
  choice: BackendChoice | null
  install: LlamaInstall | null
  engine: EngineState | null
  models: ModelEntry[]
  catalog: CatalogItem[]
  selected: string
  onSelect: (path: string) => void
  installStatus: string
  onInstall: () => void
  downloads: DownloadProgress[]
  dlStatus: string
  onDownload: (url: string) => void
  onCancelDownload: (id: string) => void
  onImport: () => void
  onLoad: (path: string) => void
  onUnload: () => void
  onDelete: (path: string) => void
}

function fmtBytes(n: number): string {
  if (!n) return '—'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} MB`
  return `${(n / 1e3).toFixed(0)} KB`
}

function fmtSpeed(bps: number): string {
  if (!bps) return ''
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} MB/s`
  return `${(bps / 1e3).toFixed(0)} KB/s`
}

/** 模型页：已安装 / 推荐下载（含三值专区），右侧为所选模型详情 */
export default function ModelsModal(props: Props): React.ReactElement | null {
  const {
    open,
    onClose,
    gpu,
    choice,
    install,
    engine,
    models,
    catalog,
    selected,
    onSelect,
    installStatus,
    onInstall,
    downloads,
    dlStatus,
    onDownload,
    onCancelDownload,
    onImport,
    onLoad,
    onUnload,
    onDelete
  } = props
  const [tab, setTab] = useState<'installed' | 'catalog'>('installed')
  const [projectors, setProjectors] = useState<ModelEntry[]>([])
  const [loras, setLoras] = useState<ModelEntry[]>([])
  const [mmproj, setMmproj] = useState('')
  const [mountedLoras, setMountedLoras] = useState<LoraEntry[]>([])
  const [autoProj, setAutoProj] = useState<string | null>(null)
  const active = downloads.filter((d) => !d.done)
  const current = models.find((m) => m.path === selected)
  const busy = engine?.status === 'loading' || engine?.status === 'starting'
  const loaded = engine?.status === 'ready'

  // 打开或切换模型时，读取可用的投影器 / LoRA 与当前挂载配置
  useEffect(() => {
    if (!open) return
    void window.tern.models.projectors().then(setProjectors)
    void window.tern.models.loras().then(setLoras)
  }, [open])

  useEffect(() => {
    if (!open || !selected) return
    void window.tern.models.mounts(selected).then((m) => {
      setMmproj(m.mmproj)
      setMountedLoras(m.loras)
    })
    void window.tern.models.autoMmproj(selected).then(setAutoProj)
  }, [open, selected])

  const saveMounts = (patch: { mmproj?: string; loras?: LoraEntry[] }): void => {
    if (!selected) return
    const nextLoras = patch.loras ?? mountedLoras
    void window.tern.models.setMounts(selected, { mmproj: patch.mmproj ?? mmproj, loras: nextLoras })
  }

  if (!open) return null

  return (
    <Modal
      title={t('模型')}
      onClose={onClose}
      className="wide"
      headerActions={
        <>
          <button className="btn tiny" onClick={onImport}>
            <Icon name="plus" size={13} strokeWidth={2.2} />
            {t('导入 GGUF')}
          </button>
          <button className="btn tiny" title={t('打开模型目录')} onClick={() => void window.tern.models.openFolder()}>
            <Icon name="folder" size={13} />
          </button>
        </>
      }
    >

      <div className="modal-body">
        <div className="tabs-row">
          <div className="seg">
            <button className={tab === 'installed' ? 'on' : ''} onClick={() => setTab('installed')}>
              {t('已安装')} {models.length}
            </button>
            <button className={tab === 'catalog' ? 'on' : ''} onClick={() => setTab('catalog')}>
              {t('推荐下载')}
            </button>
          </div>
          <span className="sp" />
          <span className="dim tiny-text">
            {gpu ? `${gpu.name} · ${gpu.vramMB} MB` : t('未检测到 NVIDIA')}
            {choice ? ` · ${choice.backend.toUpperCase()}` : ''}
          </span>
        </div>

        <div className="models-layout" style={{ marginTop: 12 }}>
          <div>
            {tab === 'installed' && (
              <div className="models-list">
                {models.length === 0 && (
                  <div className="dim" style={{ padding: 12 }}>
                    {t('还没有模型 —— 去「推荐下载」或导入本地 GGUF')}
                  </div>
                )}
                {models.map((m) => (
                  <button
                    key={m.path}
                    className={`mrow${selected === m.path ? ' sel' : ''}`}
                    onClick={() => onSelect(m.path)}
                  >
                    {loaded && engine?.modelPath === m.path && <span className="dot" />}
                    <span style={{ minWidth: 0 }}>
                      <b>{m.name}</b>
                      <span className="mrow-tags">
                        {m.ternary && <span className="tag tq">{t('三值')} {m.quant}</span>}
                        {!m.ternary && m.quant && <span className="tag">{m.quant}</span>}
                        {m.moe && <span className="tag">MoE</span>}
                      </span>
                    </span>
                    <span className="dim">{fmtBytes(m.sizeBytes)}</span>
                  </button>
                ))}
                {active
                  .filter((d) => d.id.startsWith('model-'))
                  .map((p) => (
                    <div key={p.id} className="prog" style={{ padding: '4px 8px' }}>
                      <div className="prog-label">
                        {p.label} · {fmtBytes(p.received)}
                        {p.total ? ` / ${fmtBytes(p.total)}` : ''} · {fmtSpeed(p.speedBps)}
                      </div>
                      <div className="bar">
                        <div className="bar-fill" style={{ width: p.total ? `${(p.received / p.total) * 100}%` : '8%' }} />
                      </div>
                      <button className="btn tiny" onClick={() => onCancelDownload(p.id)}>
                        {t('取消')}
                      </button>
                    </div>
                  ))}
              </div>
            )}

            {tab === 'catalog' && (
              <div className="models-list">
                {catalog.map((item) => {
                  const file = item.url.split('/').pop() ?? ''
                  const installed = models.some((m) => m.path.endsWith(file))
                  const dl = active.find((d) => d.id === `model-${file}`)
                  return (
                    <div key={item.id} className="mrow" style={{ cursor: 'default' }}>
                      <span style={{ minWidth: 0, flex: 1 }}>
                        <b>{item.name}</b>
                        <span className="mrow-tags">
                          {item.ternary && <span className="tag tq">{t('三值')}</span>}
                          {item.needBitnet && <span className="tag bn">BitNet</span>}
                          <span className="tag">{item.quant}</span>
                        </span>
                        <span className="dim" style={{ display: 'block', marginTop: 2 }}>
                          {item.purpose}
                        </span>
                      </span>
                      <span className="dim">{fmtBytes(item.sizeBytes)}</span>
                      {dl ? (
                        <button className="btn tiny" onClick={() => onCancelDownload(dl.id)}>
                          {t('取消')}
                        </button>
                      ) : (
                        <button className="btn tiny primary" disabled={installed} onClick={() => onDownload(item.url)}>
                          {installed ? t('已下载') : t('下载')}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            {/* 引擎状态 */}
            <div className="detail-card" style={{ marginTop: 12 }}>
              <div className="mc2" style={{ marginBottom: 4 }}>
                <span>llama.cpp</span>
                <span>{install ? install.tag : t('未安装')}</span>
              </div>
              <div className="mc2">
                <span>{t('后端')}</span>
                <span>{choice ? `${choice.backend.toUpperCase()} · ${choice.note}` : '…'}</span>
              </div>
              {!install && (
                <button className="btn primary full" onClick={onInstall}>
                  {t('安装引擎（自动选后端）')}
                </button>
              )}
              {installStatus && <div className="status">{installStatus}</div>}
              {active
                .filter((d) => d.id.startsWith('llama-'))
                .map((p) => (
                  <div key={p.id} className="prog">
                    <div className="prog-label">
                      {p.label} · {fmtSpeed(p.speedBps)}
                    </div>
                    <div className="bar">
                      <div className="bar-fill" style={{ width: p.total ? `${(p.received / p.total) * 100}%` : '8%' }} />
                    </div>
                  </div>
                ))}
            </div>
          </div>

          {/* 右侧详情 */}
          <div className="detail-card">
            <h4 style={{ marginTop: 0 }}>{t('详情')}</h4>
            {current ? (
              <>
                <div className="mc2" style={{ marginBottom: 4 }}>
                  <span>文件</span>
                  <span style={{ maxWidth: 200, textAlign: 'right' }}>{current.name}</span>
                </div>
                <div className="mc2" style={{ marginBottom: 4 }}>
                  <span>{t('量化')}</span>
                  <span>{current.quant || '—'}</span>
                </div>
                <div className="mc2" style={{ marginBottom: 4 }}>
                  <span>{t('架构')}</span>
                  <span>{current.architecture || '—'}</span>
                </div>
                <div className="mc2" style={{ marginBottom: 4 }}>
                  <span>{t('大小')}</span>
                  <span>{fmtBytes(current.sizeBytes)}</span>
                </div>
                <div className="mc2" style={{ marginBottom: 10 }}>
                  <span>{t('特性')}</span>
                  <span>{[current.ternary ? t('三值量化') : '', current.moe ? 'MoE' : ''].filter(Boolean).join(' · ') || '—'}</span>
                </div>
                <div className="kv" style={{ alignItems: 'flex-start' }}>
                  <span>{t('视觉投影器')}</span>
                  <select
                    style={{ maxWidth: 200 }}
                    value={mmproj}
                    onChange={(e) => {
                      const v = e.target.value
                      setMmproj(v)
                      saveMounts({ mmproj: v })
                    }}
                    title={t('附加 mmproj 后模型可读图')}
                  >
                    <option value="">{autoProj ? t('自动（找到同级 mmproj）') : t('不启用')}</option>
                    {projectors.map((p) => (
                      <option key={p.path} value={p.path}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                {autoProj && !mmproj && (
                  <div className="dim tiny-text" style={{ textAlign: 'right' }}>
                    {t('将使用')}：{autoProj.split(/[\/]/).pop()}
                  </div>
                )}

                <div className="kv" style={{ alignItems: 'flex-start', marginTop: 6 }}>
                  <span>LoRA</span>
                  <span className="dim tiny-text">{loras.length ? `${mountedLoras.length}/${loras.length}` : t('未发现 LoRA')}</span>
                </div>
                {loras.length > 0 && (
                  <div className="lora-list">
                    {loras.map((l) => {
                      const cur = mountedLoras.find((x) => x.path === l.path)
                      return (
                        <label key={l.path} className={`lora-item${cur ? ' on' : ''}`}>
                          <input
                            type="checkbox"
                            checked={!!cur}
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...mountedLoras, { path: l.path, scale: 1 }]
                                : mountedLoras.filter((x) => x.path !== l.path)
                              setMountedLoras(next)
                              saveMounts({ loras: next })
                            }}
                          />
                          <span className="lora-name" title={l.name}>
                            {l.name}
                          </span>
                          <input
                            className="lora-scale"
                            type="number"
                            min={0.05}
                            max={2}
                            step={0.05}
                            value={cur?.scale ?? 1}
                            disabled={!cur}
                            onChange={(e) => {
                              const v = parseFloat(e.target.value) || 1
                              const next = mountedLoras.map((x) => (x.path === l.path ? { ...x, scale: v } : x))
                              setMountedLoras(next)
                              saveMounts({ loras: next })
                            }}
                          />
                        </label>
                      )
                    })}
                  </div>
                )}
                <div className="dim tiny-text" style={{ marginTop: 4 }}>
                  {t('挂载设置在下一次加载模型时生效')}
                </div>

                <div className="row" style={{ marginTop: 10 }}>
                  <button
                    className="btn primary sm"
                    disabled={busy || !current}
                    onClick={() => onLoad(current.path)}
                  >
                    <Icon name="play" size={13} strokeWidth={2.2} />
                    {t('加载')}
                  </button>
                  <button className="btn sm" disabled={!loaded} onClick={onUnload}>
                    {t('卸载')}
                  </button>
                  <button className="btn danger sm" onClick={() => onDelete(current.path)}>
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              </>
            ) : (
              <div className="dim" style={{ fontSize: 12.5 }}>
                {t('左侧选择一个模型查看详情')}
              </div>
            )}
            {engine?.status === 'ready' && (
              <div className="status" style={{ color: 'var(--ok)' }}>
                {t('已加载')} · ngl {engine.ngl} · {engine.ngl > 0 ? 'GPU' : 'CPU'}
              </div>
            )}
            {engine?.error && <div className="status" style={{ color: 'var(--rose)' }}>{engine.error}</div>}
            {engine?.note && <div className="dim tiny-text">{engine.note}</div>}
            {dlStatus && <div className="status">{dlStatus}</div>}
            {engine && engine.logTail.length > 0 && (
              <pre className="log" style={{ marginTop: 10 }}>
                {engine.logTail.slice(-6).join('\n')}
              </pre>
            )}
          </div>
        </div>
      </div>

      <div className="modal-foot">
        <span className="dim tiny-text" style={{ marginRight: 'auto' }}>
          {t('模型目录')}：{models[0]?.path ? models[0].path.replace(/[\\/][^\\/]+$/, '') : ''}
        </span>
        <button className="btn" onClick={onClose}>
          {t('关闭')}
        </button>
      </div>
    </Modal>
  )
}
