import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationSummary, EngineState, ModelEntry } from '../../../shared/types'
import Icon from './Icon'
import { t } from '../i18n'

interface Props {
  summaries: ConversationSummary[]
  activeId: string | null
  engine: EngineState | null
  models: ModelEntry[]
  onSelect: (id: string) => void
  onNew: () => void
  onRename: (id: string, title: string) => void
  onPin: (id: string, pinned: boolean) => void
  onDelete: (id: string) => void
  onOpenModels: () => void
  onCollapse: () => void
}

function dayLabel(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const startOf = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((startOf(now) - startOf(d)) / 86400000)
  if (diff <= 0) return '今天'
  if (diff === 1) return '昨天'
  if (diff < 7) return '本周'
  if (diff < 30) return '更早'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function timeLabel(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${d.getMonth() + 1}/${d.getDate()}`
}

/** 会话面板：搜索 + 按月分组列表 + 当前模型卡 */
export default function ConvPanel(props: Props): React.ReactElement {
  const { summaries, activeId, engine, models, onSelect, onNew, onRename, onPin, onDelete, onOpenModels, onCollapse } = props
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [searchResult, setSearchResult] = useState<{
    query: string
    items: ConversationSummary[]
    failed: boolean
  } | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const searchTerm = query.trim()

  useEffect(() => {
    setSearchResult(null)
    if (!searchTerm) return

    let cancelled = false
    const timer = window.setTimeout(() => {
      window.tern.conv.search(searchTerm).then(
        (items) => {
          if (!cancelled) setSearchResult({ query: searchTerm, items, failed: false })
        },
        () => {
          if (!cancelled) setSearchResult({ query: searchTerm, items: [], failed: true })
        }
      )
    }, 200)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [searchTerm, summaries])

  const currentResult = searchResult?.query === searchTerm ? searchResult : null
  const searching = !!searchTerm && !currentResult
  const searchFailed = !!searchTerm && currentResult?.failed
  const visibleSummaries = searchTerm ? currentResult?.items ?? [] : summaries

  const groups = useMemo(() => {
    const pinned = visibleSummaries.filter((s) => s.pinned)
    const rest = visibleSummaries.filter((s) => !s.pinned)
    const byDay = new Map<string, ConversationSummary[]>()
    for (const s of rest) {
      const label = dayLabel(s.updatedAt)
      const arr = byDay.get(label) ?? []
      arr.push(s)
      byDay.set(label, arr)
    }
    const out: [string, ConversationSummary[]][] = []
    if (pinned.length) out.push(['置顶', pinned])
    for (const [k, v] of byDay) out.push([k, v])
    return out
  }, [visibleSummaries])

  const model = models.find((m) => m.path === engine?.modelPath)

  return (
    <aside className="panel glass">
      <div className="p-head">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
          <span className="brand-word" title="TERN">
            TERN
          </span>
          <h1 style={{ fontSize: 13, color: 'var(--muted)', fontWeight: 500 }}>{t('对话')}</h1>
        </div>
        <div style={{ display: 'flex', gap: 2 }}>
          <button className="icon-btn" title={t('搜索会话')} onClick={() => searchInput.current?.focus()}>
            <Icon name="search" size={16} />
          </button>
          <button className="btn-ic" title={t('新对话')} onClick={onNew}>
            <Icon name="plus" size={16} strokeWidth={2.2} />
          </button>
          <button className="panel-toggle" title={t('收起侧栏')} onClick={onCollapse}>
            <Icon name="panelClose" size={16} />
          </button>
        </div>
      </div>

      <div className="search" role="search">
        <Icon name="search" size={14} />
        <input
          ref={searchInput}
          type="search"
          aria-label={t('搜索会话')}
          placeholder={t('搜索会话')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              setQuery('')
            }
          }}
        />
        {query && (
          <button
            className="icon-btn tiny-btn"
            title={t('清除搜索')}
            aria-label={t('清除搜索')}
            onClick={() => {
              setQuery('')
              searchInput.current?.focus()
            }}
          >
            <Icon name="x" size={12} />
          </button>
        )}
      </div>

      <div className="list" aria-busy={searching}>
        {(searching || searchFailed || visibleSummaries.length === 0) && (
          <div className="dim" role="status" style={{ padding: '12px 8px', fontSize: 12.5 }}>
            {searching
              ? t('搜索中…')
              : searchFailed
                ? t('搜索失败')
                : searchTerm
                  ? t('没有匹配的会话')
                  : t('还没有会话')}
          </div>
        )}
        {groups.map(([label, items]) => (
          <div key={label}>
            <div className="group">{t(label)}</div>
            {items.map((s) => (
              <div
                key={s.id}
                className={`item${s.id === activeId ? ' active' : ''}`}
                role="button"
                tabIndex={0}
                aria-label={s.title}
                aria-current={s.id === activeId ? 'true' : undefined}
                onClick={() => onSelect(s.id)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelect(s.id)
                  }
                }}
              >
                {s.pinned && (
                  <span className="pin">
                    <Icon name="pin" size={13} />
                  </span>
                )}
                {editingId === s.id ? (
                  <input
                    autoFocus
                    value={draft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => {
                      onRename(s.id, draft)
                      setEditingId(null)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        onRename(s.id, draft)
                        setEditingId(null)
                      }
                      if (e.key === 'Escape') setEditingId(null)
                    }}
                  />
                ) : (
                  <>
                    <span className="tt">{s.title}</span>
                    <span className="acts" onClick={(e) => e.stopPropagation()}>
                      <button
                        className="icon-btn tiny-btn"
                        title={t('重命名')}
                        onClick={() => {
                          setEditingId(s.id)
                          setDraft(s.title)
                        }}
                      >
                        <Icon name="file" size={12} />
                      </button>
                      <button
                        className="icon-btn tiny-btn"
                        title={s.pinned ? t('取消置顶') : t('置顶')}
                        onClick={() => onPin(s.id, !s.pinned)}
                      >
                        <Icon name="star" size={12} />
                      </button>
                      <button className="icon-btn tiny-btn" title={t('删除到回收站')} onClick={() => onDelete(s.id)}>
                        <Icon name="trash" size={12} />
                      </button>
                    </span>
                    <span className="tm">{timeLabel(s.updatedAt)}</span>
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>

      {/* 当前模型卡 */}
      <button className="model-card" onClick={onOpenModels} title={t('管理模型')}>
        <div className="mc1">
          <span className="dot" style={{ background: engine?.status === 'ready' ? undefined : 'var(--faint)', boxShadow: engine?.status === 'ready' ? undefined : 'none' }} />
          <span>{model ? model.name : engine?.modelFile ?? t('未加载模型')}</span>
          {model?.quant && <span className="tag">{model.quant}</span>}
          {engine?.status === 'ready' && (
            <span className="tag acc">{engine.ngl > 0 ? engine.backend.toUpperCase() : 'CPU'}</span>
          )}
        </div>
        <div className="mc2">
          <span>
            {engine?.status === 'ready'
              ? engine.ngl > 0
                ? t('GPU 加速')
                : t('CPU 推理')
              : engine?.status === 'loading'
                ? t('加载中…')
                : t('点击加载模型')}
          </span>
          <span>{engine?.status === 'ready' ? `ngl ${engine.ngl}` : '—'}</span>
        </div>
        <span className="mc-link">
          {t('管理模型')} <Icon name="right" size={12} />
        </span>
      </button>
    </aside>
  )
}
