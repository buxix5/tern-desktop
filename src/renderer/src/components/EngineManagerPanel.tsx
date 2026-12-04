import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BackendChoice, EngineRelease, EngineState, LlamaInstall } from '../../../shared/types'
import Icon from './Icon'
import { t } from '../i18n'

interface Props {
  choice: BackendChoice | null
  engine: EngineState | null
  onInstalled: (install: LlamaInstall) => void
}

type Backend = 'cuda' | 'vulkan' | 'cpu'
type Provider = 'stock' | 'prism'

const BACKENDS: Backend[] = ['cuda', 'vulkan', 'cpu']

function fmtBytes(n: number): string {
  if (!n) return '—'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} MB`
  return `${(n / 1e3).toFixed(0)} KB`
}

function fmtDate(value: string): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function providerOf(install: LlamaInstall): Provider {
  return install.provider ?? 'stock'
}

function providerLabel(provider: Provider | undefined): string {
  return provider === 'prism' ? 'PrismML' : t('官方 llama.cpp')
}

/** 推理引擎管理：已安装引擎、版本市场、后端选择与安装进度 */
export default function EngineManagerPanel({ choice, engine, onInstalled }: Props): React.ReactElement {
  const [installed, setInstalled] = useState<LlamaInstall[]>([])
  const [releases, setReleases] = useState<EngineRelease[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [provider, setProvider] = useState<Provider>('stock')
  const [backend, setBackend] = useState<Backend>(choice?.backend ?? 'cpu')
  const [liveEngine, setLiveEngine] = useState<EngineState | null>(engine)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState<{ received: number; total: number } | null>(null)
  const [installing, setInstalling] = useState(false)
  const backendTouched = useRef(false)

  useEffect(() => {
    if (!backendTouched.current && choice?.backend) setBackend(choice.backend)
  }, [choice?.backend])

  useEffect(() => {
    setLiveEngine(engine)
  }, [engine])

  const loadInstalled = useCallback(async (): Promise<void> => {
    try {
      setInstalled(await window.tern.engine.installedList())
    } catch (e) {
      setError(`读取已安装引擎失败：${(e as Error).message}`)
    }
  }, [])

  const loadReleases = useCallback(async (refresh: boolean): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      setReleases(await window.tern.engine.releases(refresh))
    } catch (e) {
      setError(`获取引擎版本失败：${(e as Error).message}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadInstalled()
    void loadReleases(true)
  }, [loadInstalled, loadReleases])

  useEffect(() => {
    const offStatus = window.tern.engine.onInstallStatus((s) => {
      setStatus(s)
      if (s.startsWith('就绪') || s.startsWith('已安装')) void loadInstalled()
    })
    const offProgress = window.tern.engine.onInstallProgress(setProgress)
    const offState = window.tern.engine.onState(setLiveEngine)
    return () => {
      offStatus()
      offProgress()
      offState()
    }
  }, [loadInstalled])

  const engineBusy = liveEngine?.status === 'loading' || liveEngine?.status === 'starting'
  const engineRunning = engineBusy || liveEngine?.status === 'ready'
  const installDisabled = installing || engineRunning

  const visibleReleases = useMemo(
    () =>
      releases
        .filter((r) => r.provider === provider && r.assets.some((a) => a.backend === backend))
        .slice()
        .sort((a, b) => {
          const am = a.name && a.name !== a.tag ? 0 : 1
          const bm = b.name && b.name !== b.tag ? 0 : 1
          return am - bm || (b.build || 0) - (a.build || 0)
        }),
    [releases, provider, backend]
  )

  const installRelease = async (release: EngineRelease): Promise<void> => {
    if (installDisabled) return
    setInstalling(true)
    setError('')
    setProgress(null)
    setStatus(`准备安装 ${release.tag}（${backend.toUpperCase()}）…`)
    try {
      const result = await window.tern.engine.installRelease({
        provider: release.provider,
        tag: release.tag,
        backend
      })
      setStatus(`已安装：${result.tag}（${result.backend.toUpperCase()}）`)
      const current = await window.tern.engine.installed().catch(() => null)
      if (current) onInstalled(current)
      await loadInstalled()
    } catch (e) {
      const err = e as Error
      setError(
        err.name === 'AbortError' || err.name === 'CancelledError'
          ? '安装已取消'
          : `安装失败：${err.message}`
      )
    } finally {
      setInstalling(false)
      setProgress(null)
    }
  }

  const cancelInstall = async (): Promise<void> => {
    try {
      setStatus('正在取消安装…')
      await window.tern.engine.installCancel()
    } catch (e) {
      setError(`取消失败：${(e as Error).message}`)
    }
  }

  return (
    <div className="engine-page">
      <div className="engine-toolbar">
        <div className="seg" aria-label={t('引擎分支')}>
          <button className={provider === 'stock' ? 'on' : ''} onClick={() => setProvider('stock')}>
            {t('官方 llama.cpp')}
          </button>
          <button className={provider === 'prism' ? 'on' : ''} onClick={() => setProvider('prism')}>
            PrismML
          </button>
        </div>
        <label className="market-source" title={t('安装后端')}>
          <span>{t('后端')}</span>
          <select
            value={backend}
            onChange={(e) => {
              backendTouched.current = true
              setBackend(e.target.value as Backend)
            }}
          >
            {BACKENDS.map((b) => (
              <option key={b} value={b}>
                {b.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        <span className="sp" />
        <button className="btn tiny" disabled={loading || installing} onClick={() => void loadReleases(true)}>
          {loading ? t('加载中…') : t('刷新版本')}
        </button>
      </div>

      <div className="engine-current detail-card">
        <div className="engine-current-main">
          <span className={`dot${liveEngine?.status === 'ready' ? '' : ' off'}`} />
          <div>
            <b>{liveEngine?.modelFile ?? t('当前未加载模型')}</b>
            <div className="dim tiny-text">
              {liveEngine?.status === 'ready'
                ? `${t('推理引擎已就绪')} · ${liveEngine.backend.toUpperCase()} · ngl ${liveEngine.ngl}`
                : liveEngine?.status === 'loading' || liveEngine?.status === 'starting'
                  ? t('模型加载中…')
                  : liveEngine?.error ?? t('选择模型后即可开始推理')}
            </div>
          </div>
        </div>
        {liveEngine?.status === 'ready' && <span className="tag acc">{liveEngine.ngl > 0 ? 'GPU' : 'CPU'}</span>}
        {choice && <span className="dim tiny-text">{choice.note}</span>}
      </div>

      <div className="engine-note detail-card">
        <div className="engine-note-title">
          <Icon name="warn" size={14} /> {t('引擎与量化格式兼容')}
        </div>
        <div className="engine-note-line">
          {t('PrismML 分支：')} <code>PTQ1_0</code> / <code>PQ2_0</code>{' '}
          {t('是私有张量格式，必须使用 PrismML 引擎。')}
        </div>
        <div className="engine-note-line">
          {t('官方主线：')} <code>Q2_0</code> {t('需要 b11556 及以上的构建。')}
        </div>
      </div>

      {engineRunning && !installing && (
        <div className="status">
          {t('引擎正在运行，安装会被禁用。可先卸载当前模型再安装新引擎。')}
        </div>
      )}

      <h4>{t('已安装引擎')}（{installed.length}）</h4>
      <div className="engine-installed">
        {installed.length === 0 && <div className="dim">{t('还没有安装任何推理引擎')}</div>}
        {installed.map((item) => (
          <div key={`${providerOf(item)}:${item.tag}:${item.backend}:${item.dir}`} className="engine-installed-row">
            <span className="engine-installed-name">
              <b>{item.tag}</b>
              <span className={`tag${providerOf(item) === 'prism' ? ' bn' : ''}`}>
                {providerLabel(item.provider)}
              </span>
              <span className="tag acc">{item.backend.toUpperCase()}</span>
              {item.build ? <span className="tag">b{item.build}</span> : null}
            </span>
            <span className="dim tiny-text">
              {item.backendNote || ''}
              {item.formats?.length ? ` · ${item.formats.join(' / ')}` : ''}
            </span>
          </div>
        ))}
      </div>

      <div className="engine-releases-head">
        <h4>
          {provider === 'prism' ? 'PrismML' : t('官方 llama.cpp')} {t('可用版本')}
          {!loading && `（${visibleReleases.length}）`}
        </h4>
        <span className="dim tiny-text">{t('安装使用所选后端')}：{backend.toUpperCase()}</span>
      </div>

      {error && <div className="market-error" role="alert">{error}</div>}
      {loading && visibleReleases.length === 0 && <div className="dim">{t('正在获取引擎版本…')}</div>}
      {!loading && visibleReleases.length === 0 && !error && (
        <div className="dim">{t('没有可用的引擎版本')}</div>
      )}

      <div className="engine-grid">
        {visibleReleases.map((release) => {
          const asset = release.assets.find((a) => a.backend === backend)
          const sameTag = (item: LlamaInstall): boolean =>
            item.tag === release.tag ||
            item.tag.startsWith(`${release.tag}-`) ||
            (!!release.build && item.build === release.build)
          const exact = installed.some(
            (item) => providerOf(item) === release.provider && item.backend === backend && sameTag(item)
          )
          const previous = installed.some(
            (item) => providerOf(item) === release.provider && item.backend === backend
          )
          return (
            <div key={`${release.provider}:${release.tag}`} className={`engine-card${exact ? ' installed' : ''}`}>
              <div className="engine-card-head">
                <b>{release.tag}</b>
                <span className={`tag${release.provider === 'prism' ? ' bn' : ''}`}>
                  {providerLabel(release.provider)}
                </span>
                {release.name && release.name !== release.tag && (
                  <span className="tag acc">{t('镜像')}</span>
                )}
              </div>
              <div className="dim tiny-text">
                {t('构建')} {release.build || '—'} · {t('发布')} {fmtDate(release.publishedAt)}
              </div>
              <div className="engine-assets">
                {BACKENDS.map((b) => {
                  const a = release.assets.find((x) => x.backend === b)
                  return (
                    <span key={b} className={`engine-asset${b === backend ? ' sel' : ''}`}>
                      {b.toUpperCase()} {a ? fmtBytes(a.size) : '—'}
                    </span>
                  )
                })}
              </div>
              <div className="row">
                <button
                  className={`btn tiny${exact ? '' : ' primary'}`}
                  disabled={installDisabled || exact || !asset}
                  title={
                    !asset
                      ? `${t('这个版本没有')} ${backend.toUpperCase()} ${t('包')}`
                      : engineRunning
                        ? t('引擎运行中，无法安装')
                        : release.tag
                  }
                  onClick={() => void installRelease(release)}
                >
                  {exact ? t('已安装') : previous ? t('升级') : t('安装')}
                </button>
                {!asset && <span className="dim tiny-text">{t('此版本无该后端包')}</span>}
              </div>
            </div>
          )
        })}
      </div>

      {(installing || progress) && (
        <div className="engine-progress">
          {status && <div className="status" role="status">{status}</div>}
          {progress && (
            <div className="prog">
              <div className="prog-label">
                {fmtBytes(progress.received)} / {progress.total ? fmtBytes(progress.total) : '—'}
              </div>
              <div className="bar">
                <div
                  className="bar-fill"
                  style={{
                    width: progress.total
                      ? `${Math.min(100, (progress.received / progress.total) * 100)}%`
                      : '8%'
                  }}
                />
              </div>
            </div>
          )}
          {installing && (
            <button className="btn tiny danger" onClick={() => void cancelInstall()}>
              {t('取消安装')}
            </button>
          )}
        </div>
      )}
      {!installing && !progress && status && <div className="status">{status}</div>}
    </div>
  )
}
