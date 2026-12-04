import { useEffect, useState } from 'react'
import type {
  BackendChoice,
  DownloadProgress,
  EngineState,
  GpuInfo,
  LlamaInstall,
  LoraEntry,
  ModelEntry
} from '../../../shared/types'
import Icon from './Icon'
import ModelMarket from './ModelMarket'
import EngineManagerPanel from './EngineManagerPanel'
import { t } from '../i18n'

interface Props {
  gpu: GpuInfo | null
  choice: BackendChoice | null
  install: LlamaInstall | null
  engine: EngineState | null
  models: ModelEntry[]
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
  /** 下载完成后刷新 App 中的模型列表 */
  onRefreshModels: () => Promise<void>
  /** 引擎安装完成后同步 App 的已安装引擎状态 */
  onInstalled: (install: LlamaInstall) => void
}

type Tab = 'installed' | 'market' | 'engine'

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

/** 模型页：已安装 / 模型下载 / 推理引擎 */
export default function ModelsPage(props: Props): React.ReactElement {
  const {
    gpu,
    choice,
    install,
    engine,
    models,
    selected,
    onSelect,
    downloads,
    dlStatus,
    onCancelDownload,
    onImport,
    onLoad,
    onUnload,
    onDelete,
    onRefreshModels,
    onInstalled
  } = props
  const [tab, setTab] = useState<Tab>('installed')
  const [projectors, setProjectors] = useState<ModelEntry[]>([])
  const [loras, setLoras] = useState<ModelEntry[]>([])
  const [mmproj, setMmproj] = useState('')
  const [mountedLoras, setMountedLoras] = useState<LoraEntry[]>([])
  const [autoProj, setAutoProj] = useState<string | null>(null)
  const active = downloads.filter((d) => !d.done && d.id.startsWith('model-'))
  const current = models.find((m) => m.path === selected)
  const busy = engine?.status === 'loading' || engine?.status === 'starting'
  const loaded = engine?.status === 'ready'

  // 读取可用的投影器 / LoRA
  useEffect(() => {
    void window.tern.models.projectors().then(setProjectors)
    void window.tern.models.loras().then(setLoras)
  }, [])

  // 切换模型时读取当前挂载配置
  useEffect(() => {
    if (!selected) return
    let cancelled = false
    void window.tern.models.mounts(selected).then((m) => {
      if (cancelled) return
      setMmproj(m.mmproj)
      setMountedLoras(m.loras)
    })
    void window.tern.models.autoMmproj(selected).then((p) => {
      if (!cancelled) setAutoProj(p)
    })
    return () => {
      cancelled = true
    }
  }, [selected])

  const saveMounts = (patch: { mmproj?: string; loras?: LoraEntry[] }): void => {
    if (!selected) return
    const nextLoras = patch.loras ?? mountedLoras
    void window.tern.models.setMounts(selected, { mmproj: patch.mmproj ?? mmproj, loras: nextLoras })
  }

  return (
    <main className="page-main glass">
      <header className="page-head">
        <div className="page-title">
          <h2>{t('模型')}</h2>
          <p className="page-sub">
            {models.length} {t('个本地模型')}
            {gpu ? ` · ${gpu.name} · ${gpu.vramMB} MB` : ` · ${t('未检测到 NVIDIA')}`}
            {choice ? ` · ${choice.backend.toUpperCase()}` : ''}
            {install ? ` · llama.cpp ${install.tag}` : ` · ${t('引擎未安装')}`}
          </p>
        </div>
        <div className="page-actions">
          <button className="btn tiny" onClick={onImport}>
            <Icon name="plus" size={13} strokeWidth={2.2} />
            {t('导入 GGUF')}
          </button>
          <button className="btn tiny" title={t('打开模型目录')} onClick={() => void window.tern.models.openFolder()}>
            <Icon name="folder" size={13} /> {t('打开目录')}
          </button>
        </div>
      </header>

      <div className="page-body">
        <div className="tabs-row page-tabs">
          <div className="seg">
            <button className={tab === 'installed' ? 'on' : ''} onClick={() => setTab('installed')}>
              {t('已安装')} {models.length}
            </button>
            <button className={tab === 'market' ? 'on' : ''} onClick={() => setTab('market')}>
              {t('模型下载')}
            </button>
            <button className={tab === 'engine' ? 'on' : ''} onClick={() => setTab('engine')}>
              {t('推理引擎')}
            </button>
          </div>
          <span className="sp" />
          <span className="dim tiny-text">
            {engine?.status === 'ready' ? t('引擎运行中') : busy ? t('加载中…') : t('引擎空闲')}
          </span>
        </div>

        {tab === 'installed' && (
          <div className="models-layout page-models-layout">
            <div>
              <div className="models-list page-models-list">
                {models.length === 0 && (
                  <div className="dim" style={{ padding: 12 }}>
                    {t('还没有模型 —— 去「模型下载」或导入本地 GGUF')}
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
                {active.map((p) => (
                  <div key={p.id} className="prog" style={{ padding: '4px 8px' }}>
                    <div className="prog-label">
                      {p.label} · {fmtBytes(p.received)}
                      {p.total ? ` / ${fmtBytes(p.total)}` : ''} · {fmtSpeed(p.speedBps)}
                    </div>
                    <div className="bar">
                      <div className="bar-fill" style={{ width: p.total ? `${(p.received / p.total) * 100}%` : '8%' }} />
                    </div>
                    <button className="btn tiny" onClick={() => onCancelDownload(p.groupId || p.id)}>
                      {t('取消')}
                    </button>
                  </div>
                ))}
              </div>
              <div className="models-dir dim tiny-text">
                {t('模型目录')}：{models[0]?.path ? models[0].path.replace(/[\\/][^\\/]+$/, '') : '—'}
              </div>
            </div>

            <div className="detail-card page-model-detail">
              <h4 style={{ marginTop: 0 }}>{t('详情')}</h4>
              {current ? (
                <>
                  <div className="mc2" style={{ marginBottom: 4 }}>
                    <span>文件</span>
                    <span style={{ maxWidth: 220, textAlign: 'right' }}>{current.name}</span>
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
                    <span>
                      {[current.ternary ? t('三值量化') : '', current.moe ? 'MoE' : ''].filter(Boolean).join(' · ') || '—'}
                    </span>
                  </div>
                  {gpu && current.sizeBytes > gpu.vramMB * 1e6 * 0.85 && (
                    <div className="status" style={{ color: 'var(--amber)' }}>
                      {t('模型大小接近或超过显存；请在 设置 → 推理 降低 GPU 层数与上下文长度。')}
                    </div>
                  )}
                  <div className="kv" style={{ alignItems: 'flex-start' }}>
                    <span>{t('视觉投影器')}</span>
                    <select
                      style={{ maxWidth: 220 }}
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
                      {t('将使用')}：{autoProj.split(/[\\/]/).pop()}
                    </div>
                  )}

                  <div className="kv" style={{ alignItems: 'flex-start', marginTop: 6 }}>
                    <span>LoRA</span>
                    <span className="dim tiny-text">
                      {loras.length ? `${mountedLoras.length}/${loras.length}` : t('未发现 LoRA')}
                    </span>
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
              {dlStatus && <div className="status" role="status">{dlStatus}</div>}
              {engine && engine.logTail.length > 0 && (
                <pre className="log" style={{ marginTop: 10 }}>
                  {engine.logTail.slice(-6).join('\n')}
                </pre>
              )}
            </div>
          </div>
        )}

        {tab === 'market' && <ModelMarket models={models} onRefreshModels={onRefreshModels} />}

        {tab === 'engine' && (
          <EngineManagerPanel
            choice={choice}
            engine={engine}
            onInstalled={onInstalled}
          />
        )}
      </div>
    </main>
  )
}
