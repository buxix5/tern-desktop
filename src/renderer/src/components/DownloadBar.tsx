import { useEffect, useRef, useState } from 'react'
import type { DownloadProgress } from '../../../shared/types'
import Icon from './Icon'
import { t } from '../i18n'

function fmtBytes(n: number): string {
  if (!n) return '0 B'
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`
  return `${n} B`
}

function fmtSpeed(bps: number): string {
  if (!bps) return ''
  return `${fmtBytes(bps)}/s`
}

function fmtEta(received: number, total: number, bps: number): string {
  if (!total || !bps) return ''
  const rest = total - received
  if (rest <= 0) return ''
  const sec = Math.round(rest / bps)
  if (sec < 60) return `剩余 ${sec}s`
  if (sec < 3600) return `剩余 ${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s`
  return `剩余 ${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m`
}

/** 拖动后的位置存 localStorage，重开状态条仍回到原地 */
const POS_KEY = 'tern.dlbar.pos'

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi))
}

function loadSavedPos(): { left: number; top: number } | null {
  try {
    const raw = localStorage.getItem(POS_KEY)
    if (!raw) return null
    const p = JSON.parse(raw) as { left?: number; top?: number }
    if (typeof p.left !== 'number' || typeof p.top !== 'number') return null
    // 窗口可能比上次小，把保存位置拉回可见范围（520 ≈ 状态条最大宽度）
    return {
      left: clamp(p.left, 8, window.innerWidth - 520 - 8),
      top: clamp(p.top, 8, window.innerHeight - 56)
    }
  } catch {
    return null
  }
}

interface Props {
  /** 模型/文件下载 */
  downloads: DownloadProgress[]
  /** 引擎安装状态文案与进度 */
  installStatus: string
  installProgress: { received: number; total: number } | null
  onCancelDownload: (id: string) => void
  onPauseDownload: (id: string) => void
  onResumeDownload: (id: string) => void
  onCancelInstall: () => void
}

/**
 * 全局下载状态条：模型下载与引擎安装在任意页面都可见，
 * 显示文件名、已下载/总量、速度、剩余时间，支持暂停/继续/取消，
 * 按住空白处可拖动（位置记忆在 localStorage）。
 */
export default function DownloadBar({
  downloads,
  installStatus,
  installProgress,
  onCancelDownload,
  onPauseDownload,
  onResumeDownload,
  onCancelInstall
}: Props): React.ReactElement | null {
  const barRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ px: number; py: number; left: number; top: number } | null>(null)
  const posRef = useRef<{ left: number; top: number } | null>(loadSavedPos())
  const [pos, setPosState] = useState(posRef.current)
  const [dragging, setDragging] = useState(false)

  const setPos = (p: { left: number; top: number } | null): void => {
    posRef.current = p
    setPosState(p)
  }

  // 窗口缩小后把状态条拉回可见范围
  useEffect(() => {
    const onResize = (): void => {
      const p = posRef.current
      const el = barRef.current
      if (!p || !el) return
      setPos({
        left: clamp(p.left, 8, window.innerWidth - el.offsetWidth - 8),
        top: clamp(p.top, 8, window.innerHeight - el.offsetHeight - 8)
      })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    // 按钮照常点击，其余区域作为拖动手柄
    if ((e.target as HTMLElement).closest('button')) return
    const el = barRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    dragRef.current = { px: e.clientX, py: e.clientY, left: r.left, top: r.top }
    setDragging(true)
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* 合成事件/指针已释放时忽略 */
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    const el = barRef.current
    if (!d || !el) return
    setPos({
      left: clamp(d.left + e.clientX - d.px, 8, window.innerWidth - el.offsetWidth - 8),
      top: clamp(d.top + e.clientY - d.py, 8, window.innerHeight - el.offsetHeight - 8)
    })
  }

  const endDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragging(false)
    try {
      barRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      /* 指针可能已释放 */
    }
    if (posRef.current) {
      try {
        localStorage.setItem(POS_KEY, JSON.stringify(posRef.current))
      } catch {
        /* 忽略存储失败 */
      }
    }
  }

  // 已完成条目由 App 在 1.5s 后移除，这里直接展示当前列表
  const active = downloads
  const installing = Boolean(installStatus) && !/^(就绪|已安装|失败|已取消)/.test(installStatus)
  if (!active.length && !installing) return null

  return (
    <div
      ref={barRef}
      className={`dl-bar${dragging ? ' dragging' : ''}`}
      role="status"
      aria-live="polite"
      title={t('按住可拖动')}
      style={pos ? { right: 'auto', bottom: 'auto', left: pos.left, top: pos.top } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      {installing && (
        <div className="dl-item">
          <Icon name="dl" size={14} />
          <span className="dl-text" title={installStatus}>
            {t('引擎安装')} · {installStatus}
          </span>
          {installProgress && (
            <span className="dl-meta">
              {installProgress.total
                ? `${Math.min(100, Math.round((installProgress.received / installProgress.total) * 100))}% · ${fmtBytes(installProgress.received)} / ${fmtBytes(installProgress.total)}`
                : fmtBytes(installProgress.received)}
            </span>
          )}
          <button className="dl-x" title={t('取消安装')} aria-label={t('取消安装')} onClick={onCancelInstall}>
            <Icon name="x" size={12} />
          </button>
          <div className="dl-track">
            <div
              className="dl-fill"
              style={{
                width: installProgress?.total
                  ? `${Math.min(100, (installProgress.received / installProgress.total) * 100)}%`
                  : '20%'
              }}
            />
          </div>
        </div>
      )}
      {active.map((d) => {
        const pct = d.total ? Math.min(100, Math.round((d.received / d.total) * 100)) : 0
        // 取消/暂停/继续按任务组寻址；通用下载中心条目回落到条目 id
        const taskRef = d.groupId || d.id
        return (
          <div key={d.id} className={`dl-item${d.done ? ' done' : ''}${d.paused ? ' paused' : ''}`}>
            <Icon name={d.done ? 'check' : d.paused ? 'pause' : 'dl'} size={14} />
            <span className="dl-text" title={`${d.label}${d.resumed ? '（续传）' : ''}`}>
              {d.label}
              {d.paused ? ` · ${t('已暂停')}` : d.resumed ? ` · ${t('续传')}` : ''}
            </span>
            <span className="dl-meta">
              {d.done
                ? t('完成')
                : `${fmtBytes(d.received)}${d.total ? ` / ${fmtBytes(d.total)}` : ''}${
                    d.paused ? '' : d.speedBps ? ` · ${fmtSpeed(d.speedBps)}` : ''
                  }${!d.paused && d.total ? ` · ${fmtEta(d.received, d.total, d.speedBps)}` : ''}`}
            </span>
            {!d.done && (
              <span className="dl-actions">
                {d.groupId &&
                  (d.paused ? (
                    <button
                      className="dl-x"
                      title={t('继续')}
                      aria-label={`${t('继续')} ${d.label}`}
                      onClick={() => onResumeDownload(taskRef)}
                    >
                      <Icon name="play" size={12} />
                    </button>
                  ) : (
                    <button
                      className="dl-x"
                      title={t('暂停')}
                      aria-label={`${t('暂停')} ${d.label}`}
                      onClick={() => onPauseDownload(taskRef)}
                    >
                      <Icon name="pause" size={12} />
                    </button>
                  ))}
                <button
                  className="dl-x"
                  title={t('取消')}
                  aria-label={`${t('取消')} ${d.label}`}
                  onClick={() => onCancelDownload(taskRef)}
                >
                  <Icon name="x" size={12} />
                </button>
              </span>
            )}
            <div className="dl-track">
              <div className="dl-fill" style={{ width: d.done ? '100%' : d.total ? `${pct}%` : '8%' }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}
