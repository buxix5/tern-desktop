import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  MarketSort,
  MarketSource,
  MarketSourceChoice,
  ModelDownloadFile,
  ModelEntry,
  ModelMarketDetail,
  ModelMarketFile,
  ModelMarketItem
} from '../../../shared/types'
import Icon from './Icon'
import { t } from '../i18n'

interface Props {
  models: ModelEntry[]
  /** 下载完成后让 App 刷新已安装模型列表 */
  onRefreshModels: () => Promise<void>
}

const SOURCE_LABELS: Record<MarketSourceChoice, string> = {
  auto: '自动',
  modelscope: '魔搭',
  huggingface: 'HuggingFace 官方',
  'hf-mirror': 'hf-mirror.com 镜像'
}

const SOURCE_BADGE: Record<MarketSource, string> = {
  modelscope: '魔搭',
  huggingface: 'HuggingFace',
  'hf-mirror': 'hf-mirror'
}

function fmtBytes(n: number): string {
  if (!n) return '—'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} MB`
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`
  return `${n} B`
}

function fmtCount(n: number): string {
  if (!n) return '0'
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return String(n)
}

function fmtDate(value: string): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function itemKey(item: ModelMarketItem): string {
  return `${item.source}:${item.id}`
}

function fileSize(f: ModelMarketFile): number {
  if (f.size) return f.size
  return f.parts.reduce((sum, p) => sum + (p.size || 0), 0)
}

/** 一个逻辑文件（可能由多个分片组成）对应的下载任务 */
function downloadFilesOf(f: ModelMarketFile): ModelDownloadFile[] {
  if (!f.parts.length) return [{ url: f.url, name: f.name, size: f.size || undefined }]
  return f.parts
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((p) => ({ url: p.url, name: p.name, size: p.size || undefined }))
}

/** 已安装判定：分片模型在模型列表里只登记第一片 */
function installedNameOf(f: ModelMarketFile): string {
  return (f.parts.length ? f.parts[0].name : f.name).toLowerCase()
}

/** 模型市场：搜索 → 详情 → 分片下载 */
export default function ModelMarket({ models, onRefreshModels }: Props): React.ReactElement {
  const [source, setSource] = useState<MarketSourceChoice>('auto')
  const [sort, setSort] = useState<MarketSort>('hot')
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<ModelMarketItem[]>([])
  const [lastBatch, setLastBatch] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  const [selected, setSelected] = useState<ModelMarketItem | null>(null)
  const [detail, setDetail] = useState<ModelMarketDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const detailRequest = useRef(0)
  const detailRef = useRef<HTMLElement>(null)

  const [downloading, setDownloading] = useState('')
  const [progress, setProgress] = useState<{ file: string; received: number; total: number } | null>(null)
  const [dlStatus, setDlStatus] = useState('')
  const [dlError, setDlError] = useState('')
  const activeDownload = useRef('')

  // 搜索框防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(query.trim())
      setPage(1)
    }, 350)
    return () => window.clearTimeout(timer)
  }, [query])

  // 市场搜索
  useEffect(() => {
    let cancelled = false
    const first = page === 1
    if (first) setLoading(true)
    else setLoadingMore(true)
    setError('')
    window.tern.models
      .marketSearch({ source, query: debounced, sort, page })
      .then(
        (list) => {
          if (cancelled) return
          setLastBatch(list.length)
          setItems((prev) => {
            if (first) return list
            const seen = new Set(prev.map(itemKey))
            return [...prev, ...list.filter((item) => !seen.has(itemKey(item)))]
          })
          setLoading(false)
          setLoadingMore(false)
        },
        (e: Error) => {
          if (cancelled) return
          setError(`搜索失败：${e.message}`)
          setLastBatch(0)
          if (first) setItems([])
          setLoading(false)
          setLoadingMore(false)
        }
      )
    return () => {
      cancelled = true
    }
  }, [source, sort, debounced, page, retry])

  // 下载进度 / 状态
  useEffect(() => {
    const offProgress = window.tern.models.onDownloadProgress(setProgress)
    const offStatus = window.tern.models.onDownloadStatus((s) => {
      if (activeDownload.current) setDlStatus(s)
    })
    return () => {
      offProgress()
      offStatus()
    }
  }, [])

  useEffect(() => () => {
    detailRequest.current++
  }, [])

  // 窄屏下详情位于列表下方，打开后滚动到详情
  useEffect(() => {
    if (!selected) return
    if (!window.matchMedia?.('(max-width: 1100px)').matches) return
    detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [selected])

  const installedNames = useMemo(() => {
    const set = new Set<string>()
    for (const m of models) {
      set.add(m.name.toLowerCase())
      const base = m.path.split(/[\\/]/).pop()
      if (base) set.add(base.toLowerCase())
    }
    return set
  }, [models])

  const isInstalled = (f: ModelMarketFile): boolean => installedNames.has(installedNameOf(f))

  const openDetail = (item: ModelMarketItem): void => {
    setSelected(item)
    setDetail(null)
    setDetailError('')
    setDetailLoading(true)
    const request = ++detailRequest.current
    window.tern.models.marketDetail(item.source, item.id).then(
      (d) => {
        if (request !== detailRequest.current) return
        setDetail(d)
        setDetailLoading(false)
      },
      (e: Error) => {
        if (request !== detailRequest.current) return
        setDetailError(`加载详情失败：${e.message}`)
        setDetailLoading(false)
      }
    )
  }

  const closeDetail = (): void => {
    detailRequest.current++
    setSelected(null)
    setDetail(null)
    setDetailError('')
    setDetailLoading(false)
  }

  const startDownload = async (files: ModelDownloadFile[], label: string): Promise<void> => {
    if (!files.length || downloading) return
    const key = files[0]?.url ?? label
    activeDownload.current = key
    setDownloading(key)
    setProgress(null)
    setDlStatus(`准备下载 ${label}…`)
    setDlError('')
    try {
      const saved = await window.tern.models.downloadFiles({ files, source })
      setDlStatus(saved.length ? `已保存 ${saved.length} 个文件` : '下载完成')
      setProgress(null)
      try {
        await onRefreshModels()
      } catch {
        /* 刷新模型列表失败不影响下载结果 */
      }
    } catch (e) {
      // IPC 会把主进程的报错包成 "Error invoking remote method '…': PausedError: 已暂停"，只能按文本判断
      const msg = String((e as Error).message || e)
      setDlError(
        msg.includes('已暂停')
          ? '下载已暂停，可从下载条继续'
          : msg.includes('CancelledError') || msg.includes('AbortError') || msg.includes('已取消')
            ? '下载已取消'
            : `下载失败：${msg.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')}`
      )
      setProgress(null)
    } finally {
      activeDownload.current = ''
      setDownloading('')
    }
  }

  const groups = useMemo(() => {
    if (!detail) return [] as [string, ModelMarketFile[]][]
    const map = new Map<string, ModelMarketFile[]>()
    for (const f of detail.files) {
      if (f.kind === 'mmproj') continue
      const key = f.quant || t('默认量化')
      const list = map.get(key) ?? []
      list.push(f)
      map.set(key, list)
    }
    return [...map.entries()]
  }, [detail])

  const changeSource = (value: MarketSourceChoice): void => {
    setSource(value)
    setPage(1)
    closeDetail()
  }

  const changeSort = (value: MarketSort): void => {
    setSort(value)
    setPage(1)
  }

  const hasMore = lastBatch >= 30

  return (
    <div className="market-page">
      <div className="market-toolbar">
        <label className="market-search" role="search">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={query}
            placeholder={t('搜索模型（名称 / 作者 / 关键词）…')}
            aria-label={t('搜索模型')}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              className="icon-btn tiny-btn"
              title={t('清除搜索')}
              aria-label={t('清除搜索')}
              onClick={() => setQuery('')}
            >
              <Icon name="x" size={12} />
            </button>
          )}
        </label>

        <label className="market-source" title={t('模型下载源')}>
          <span>{t('来源')}</span>
          <select value={source} onChange={(e) => changeSource(e.target.value as MarketSourceChoice)}>
            {Object.entries(SOURCE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>

        <div className="seg" aria-label={t('排序')}>
          <button className={sort === 'hot' ? 'on' : ''} onClick={() => changeSort('hot')}>
            {t('热门')}
          </button>
          <button className={sort === 'latest' ? 'on' : ''} onClick={() => changeSort('latest')}>
            {t('最新')}
          </button>
        </div>
      </div>

      <div className={`market-layout${selected ? '' : ' single'}`}>
        <div className="market-results" aria-busy={loading}>
          <div className="market-results-head">
            <span className="dim tiny-text">
              {loading ? t('搜索中…') : `${items.length} ${t('个模型')}`}
              {debounced ? ` · “${debounced}”` : ''}
            </span>
            {source !== 'auto' && <span className="tag">{SOURCE_BADGE[source]}</span>}
          </div>

          {error && (
            <div className="market-error" role="alert">
              <span>{error}</span>
              <button className="btn tiny" onClick={() => setRetry((n) => n + 1)}>
                {t('重试')}
              </button>
            </div>
          )}

          {loading ? (
            <div className="market-empty dim" role="status">
              {t('正在从模型市场获取模型…')}
            </div>
          ) : items.length === 0 && !error ? (
            <div className="market-empty dim">{t('没有找到匹配的模型')}</div>
          ) : (
            <div className="market-grid">
              {items.map((item) => (
                <button
                  key={itemKey(item)}
                  className={`market-card${selected && itemKey(selected) === itemKey(item) ? ' sel' : ''}`}
                  onClick={() => openDetail(item)}
                >
                  <span className="market-card-top">
                    <b className="market-card-name">{item.name}</b>
                    <span
                      className={`tag ${item.source === 'modelscope' ? 'ms' : item.source === 'hf-mirror' ? 'hfm' : 'hf'}`}
                    >
                      {SOURCE_BADGE[item.source]}
                    </span>
                  </span>
                  <span className="market-card-author">{item.author || '—'}</span>
                  {item.description && <span className="market-card-desc">{item.description}</span>}
                  {item.tags.length > 0 && (
                    <span className="market-card-tags">
                      {item.tags.slice(0, 4).map((tag) => (
                        <span key={tag} className="tag">
                          {tag}
                        </span>
                      ))}
                    </span>
                  )}
                  <span className="market-card-meta">
                    <span>
                      <Icon name="dl" size={11} style={{ display: 'inline-block', verticalAlign: '-1px' }} />{' '}
                      {fmtCount(item.downloads)}
                    </span>
                    <span>{t('更新')} {fmtDate(item.updatedAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="market-foot">
            {loadingMore && <span className="dim tiny-text">{t('加载中…')}</span>}
            {!loading && hasMore && !loadingMore && (
              <button className="btn tiny" onClick={() => setPage((p) => p + 1)}>
                {t('加载更多')}
              </button>
            )}
          </div>
        </div>

        <aside ref={detailRef} className="market-detail detail-card" aria-label={t('模型详情')}>
          {selected ? (
            <>
              <div className="market-detail-head">
                <div>
                  <b className="market-detail-name">{selected.name}</b>
                  <div className="dim tiny-text">
                    {selected.author || '—'} · {SOURCE_LABELS[selected.source]}
                  </div>
                </div>
                <button className="icon-btn" title={t('关闭详情')} aria-label={t('关闭详情')} onClick={closeDetail}>
                  <Icon name="x" size={15} />
                </button>
              </div>

              {detailLoading && <div className="dim" role="status">{t('加载详情…')}</div>}
              {detailError && <div className="market-error" role="alert">{detailError}</div>}

              {detail && !detailLoading && (
                <>
                  <div className="market-detail-meta">
                    <span>
                      <Icon name="dl" size={12} /> {fmtCount(detail.downloads)}
                    </span>
                    <span>
                      <Icon name="star" size={12} /> {fmtCount(detail.likes)}
                    </span>
                    <span>{t('更新')} {fmtDate(detail.updatedAt)}</span>
                  </div>
                  {detail.description && <p className="market-detail-desc">{detail.description}</p>}
                  {detail.tags.length > 0 && (
                    <div className="market-card-tags">
                      {detail.tags.slice(0, 8).map((tag) => (
                        <span key={tag} className="tag">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {detail.htmlUrl && (
                    <button
                      className="mc-link"
                      onClick={() => void window.tern.shell.openExternal(detail.htmlUrl)}
                    >
                      {t('在浏览器中打开')} <Icon name="right" size={12} />
                    </button>
                  )}

                  {groups.length === 0 && detail.mmproj.length === 0 && (
                    <div className="dim" style={{ marginTop: 12 }}>
                      {t('这个仓库里没有找到 GGUF 文件')}
                    </div>
                  )}

                  {groups.map(([quant, files]) => (
                    <div key={quant} className="market-quant-group">
                      <div className="market-quant-head">
                        <span>{quant}</span>
                        <span className="dim tiny-text">{files.length} {t('个文件')}</span>
                      </div>
                      {files.map((f) => {
                        const parts = downloadFilesOf(f)
                        const installed = isInstalled(f)
                        const key = parts[0]?.url ?? f.url
                        const percent = progress?.total ? Math.round((progress.received / progress.total) * 100) : 0
                        return (
                          <div key={key} className="market-file-row">
                            <div className="market-file-main">
                              <span className="market-file-name" title={f.name}>{f.name}</span>
                              <span className="dim tiny-text">
                                {fmtBytes(fileSize(f))}
                                {f.parts.length > 1 ? ` · ${f.parts.length} ${t('个分片')}` : ''}
                                {installed ? ` · ${t('已安装')}` : ''}
                              </span>
                              {downloading === key && (
                                <div className="prog market-file-prog">
                                  <div className="prog-label">
                                    {progress
                                      ? `${progress.file} · ${fmtBytes(progress.received)} / ${progress.total ? fmtBytes(progress.total) : '—'} · ${percent}%`
                                      : t('准备下载…')}
                                  </div>
                                  <div className="bar">
                                    <div
                                      className="bar-fill"
                                      style={{ width: progress?.total ? `${percent}%` : '8%' }}
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                            <button
                              className="btn tiny primary"
                              disabled={installed || !!downloading}
                              title={
                                f.parts.length > 1
                                  ? `${t('下载全部分片')}（${f.parts.length}）`
                                  : t('下载')
                              }
                              onClick={() => void startDownload(parts, f.name)}
                            >
                              {installed ? t('已安装') : downloading === key ? t('下载中…') : t('下载')}
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  ))}

                  {detail.mmproj.length > 0 && (
                    <details className="market-mmproj">
                      <summary>
                        {t('视觉投影器 mmproj')}（{detail.mmproj.length}）
                      </summary>
                      {detail.mmproj.map((f) => {
                        const parts = downloadFilesOf(f)
                        const installed = isInstalled(f)
                        const key = parts[0]?.url ?? f.url
                        return (
                          <div key={key} className="market-file-row">
                            <div className="market-file-main">
                              <span className="market-file-name" title={f.name}>{f.name}</span>
                              <span className="dim tiny-text">{fmtBytes(fileSize(f))}</span>
                            </div>
                            <button
                              className="btn tiny"
                              disabled={installed || !!downloading}
                              onClick={() => void startDownload(parts, f.name)}
                            >
                              {installed ? t('已安装') : downloading === key ? t('下载中…') : t('下载')}
                            </button>
                          </div>
                        )
                      })}
                    </details>
                  )}

                  {dlStatus && <div className="status" role="status">{dlStatus}</div>}
                  {dlError && <div className="market-error" role="alert">{dlError}</div>}
                </>
              )}
            </>
          ) : (
            <div className="market-detail-empty dim">
              <Icon name="layers" size={26} />
              <span>{t('选择一个模型查看量化文件与下载选项')}</span>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
