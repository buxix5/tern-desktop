import { useId } from 'react'
import { t } from '../i18n'

/**
 * 保守 token 估算（与主进程 context/tokens.ts 同一算法）：
 * 中文 1 token/字，拉丁约 3.5 字符/token，再乘 1.08 安全系数。
 * 渲染端只用于「用量环」的即时预览，实际预算以主进程为准。
 */
function isCjk(cp: number): boolean {
  return (
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  )
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  let sum = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp > 0xffff) sum += 1.5
    else if (isCjk(cp)) sum += 1
    else sum += 1 / 3.5
  }
  return Math.ceil(sum * 1.08)
}

interface Props {
  /** 已用 token（当前会话上下文 + 草稿） */
  used: number
  /** 上下文预算，用于计算占比（不在提示里展示绝对上限） */
  total: number
  /** 悬停提示的附加说明 */
  detail?: string
}

const R = 9
const CIRC = 2 * Math.PI * R

/**
 * 上下文用量环：圆环显示已用占比，颜色随占用变化。
 * 悬停/聚焦显示应用风格的气泡卡片，只展示用量与分项，不展示物理上限。
 */
export default function ContextRing({ used, total, detail }: Props): React.ReactElement {
  const tipId = useId()
  const budget = Math.max(1, total)
  const ratio = Math.max(0, Math.min(1, used / budget))
  const pct = Math.round(ratio * 100)
  const tone = ratio >= 0.9 ? 'danger' : ratio >= 0.7 ? 'warn' : 'ok'
  const lines = [
    `${t('上下文用量')}：${used.toLocaleString()} token（${pct}%）`,
    detail ?? ''
  ].filter(Boolean)
  const label = lines.join('，')

  return (
    <span
      className={`ctx-ring ${tone}`}
      tabIndex={0}
      role="img"
      aria-label={label}
      aria-describedby={tipId}
    >
      <svg viewBox="0 0 24 24" width={24} height={24} aria-hidden="true">
        <circle cx="12" cy="12" r={R} className="ctx-ring-bg" />
        <circle
          cx="12"
          cy="12"
          r={R}
          className="ctx-ring-fg"
          strokeDasharray={`${CIRC}`}
          strokeDashoffset={`${CIRC * (1 - ratio)}`}
          transform="rotate(-90 12 12)"
        />
      </svg>
      <span className="ctx-ring-text">{pct >= 100 ? '!' : pct}</span>
      <span className="ctx-ring-tip glass" id={tipId} role="tooltip">
        {lines.map((line, i) => (
          <span key={line} className={`ctx-ring-tip-line${i === 0 ? ' main' : ''}`}>{line}</span>
        ))}
      </span>
    </span>
  )
}
