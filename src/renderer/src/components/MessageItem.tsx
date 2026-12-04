import { memo, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AgentStep, ChatMessage } from '../../../shared/types'
import Icon, { TernMark } from './Icon'
import Markdown from './Markdown'
import { getLang, onLangChange, t } from '../i18n'

/** 工具结果里的 {image: 文件名} 标记 → 内联缩略图（生图工具用） */
const IMAGE_MARK_ALL = /\{image:\s*([^}\s]+)\}/g
const IMAGE_MARK_ONE = /\{image:\s*[^}\s]+\}/

function StepImages({ text }: { text: string }): React.ReactElement | null {
  const names = [...text.matchAll(IMAGE_MARK_ALL)].map((m) => m[1]).filter(Boolean)
  if (!names.length) return null
  return (
    <div className="step-images">
      {names.map((n) => (
        <img key={n} className="step-image" src={`tern-img://images/${encodeURIComponent(n)}`} alt={n} loading="lazy" />
      ))}
    </div>
  )
}

/** 智能体步骤：默认胶囊，展开看参数/结果 */
function StepCard({ step }: { step: AgentStep }): React.ReactElement {
  const [open, setOpen] = useState(false)
  const icon = step.status === 'ok' ? 'check' : step.status === 'error' ? 'x' : 'right'
  const hasImage = IMAGE_MARK_ONE.test(step.result ?? '')
  return (
    <div className={`step-card ${step.status}`}>
      <button className="step-head" onClick={() => setOpen((v) => !v)}>
        <span className="step-icon">
          <Icon name={icon} size={13} strokeWidth={2.2} />
        </span>
        <span className="step-title">{step.title || step.tool}</span>
        <span className="dim">
          <Icon name={open ? 'down' : 'right'} size={12} />
        </span>
      </button>
      {hasImage && !open && <StepImages text={step.result ?? ''} />}
      {open && (
        <div className="step-body">
          {step.args && step.args !== '{}' && (
            <div className="step-row">
              <span>{t('参数')}</span>
              <code>{step.args}</code>
            </div>
          )}
          {step.result && (
            <div className="step-row">
              <span>{t('结果')}</span>
              <pre>{step.result}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function fmtStats(m: ChatMessage): string {
  const s = m.stats
  if (!s) return ''
  const bits: string[] = []
  if (s.tokensPerSecond) bits.push(`${s.tokensPerSecond.toFixed(1)} tok/s`)
  if (s.generatedTokens) bits.push(`${s.generatedTokens} tokens`)
  if (s.promptTokens) bits.push(`prompt ${s.promptTokens}`)
  if (s.contextTokens && s.contextBudget) {
    const k = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
    bits.push(`ctx ${k(s.contextTokens)}/${k(s.contextBudget)}`)
  }
  if (s.contextRetrieved) bits.push(`检索 ${s.contextRetrieved}`)
  if (s.contextFacts) bits.push(`要点 ${s.contextFacts}`)
  if (s.contextSummaryTokens) {
    const k = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
    bits.push(`摘要 ${k(s.contextSummaryTokens)}`)
  }
  if (s.contextDropped) bits.push(`裁剪 ${s.contextDropped}`)
  if (s.contextImagesEvicted) bits.push(`省略图 ${s.contextImagesEvicted}`)
  if (s.generateMs) bits.push(`${(s.generateMs / 1000).toFixed(1)}s`)
  return bits.join(' · ')
}

interface Props {
  msg: ChatMessage
  streaming: boolean
  onRegenerate?: () => void
  onEdit?: (newText: string) => void
}

/** Keep inline parent callbacks current without rerendering unchanged message content. */
export default function MessageItem(props: Props): React.ReactElement {
  const callbacks = useRef(props)
  useLayoutEffect(() => {
    callbacks.current = props
  })
  const regenerate = useCallback(() => callbacks.current.onRegenerate?.(), [])
  const edit = useCallback((text: string) => callbacks.current.onEdit?.(text), [])

  return (
    <MessageContent
      msg={props.msg}
      streaming={props.streaming}
      onRegenerate={props.onRegenerate ? regenerate : undefined}
      onEdit={props.onEdit ? edit : undefined}
    />
  )
}

/** 一条消息（用户 / 助手） */
const MessageContent = memo(function MessageContent({ msg, streaming, onRegenerate, onEdit }: Props): React.ReactElement {
  useSyncExternalStore(onLangChange, getLang)
  const [showThinking, setShowThinking] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(msg.content)
  const [copied, setCopied] = useState(false)

  const copy = (): void => {
    void navigator.clipboard.writeText(msg.content)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  if (msg.role === 'user') {
    return (
      <div className="msg user">
        {editing ? (
          <div className="edit-box" style={{ width: '100%' }}>
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={Math.min(12, draft.split('\n').length + 1)}
            />
            <div className="edit-actions">
              <button
                className="btn tiny"
                onClick={() => {
                  setEditing(false)
                  setDraft(msg.content)
                }}
              >
                {t('取消')}
              </button>
              <button
                className="btn tiny primary"
                onClick={() => {
                  setEditing(false)
                  onEdit?.(draft)
                }}
              >
                {t('作为新消息发送')}
              </button>
            </div>
          </div>
        ) : (
          <>
            {msg.images && msg.images.length > 0 && (
              <div className="msg-images">
                {msg.images.map((src, i) => (
                  <img key={i} src={src} alt={`图片 ${i + 1}`} />
                ))}
              </div>
            )}
            {msg.content && <div className="content">{msg.content}</div>}
            <div className="msg-actions">
              <button className="icon-btn" title={t('复制')} onClick={copy}>
                <Icon name={copied ? 'check' : 'copy'} size={13} />
              </button>
              <button className="icon-btn" title={t('编辑')} onClick={() => setEditing(true)}>
                <Icon name="file" size={13} />
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="msg ai">
      <div className="avatar" title="TERN">
        <TernMark size={18} />
      </div>
      <div className="body">
        <div className="head">
          <span className="name">TERN</span>
          <span className="meta">
            {new Date(msg.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
            {msg.modelName ? ` · ${msg.modelName.replace(/\.gguf$/i, '')}` : ''}
          </span>
        </div>

        {msg.agentSteps && msg.agentSteps.length > 0 && (
          <div className="steps">
            {msg.agentSteps.map((st) => (
              <StepCard key={st.id} step={st} />
            ))}
          </div>
        )}

        {msg.thinking && (
          <div className="thinking-box">
            <button className="thinking-toggle" onClick={() => setShowThinking((v) => !v)}>
              <Icon name={showThinking ? 'down' : 'right'} size={12} />
              {t('思考过程')}
            </button>
            {showThinking && <div className="thinking">{msg.thinking}</div>}
          </div>
        )}

        {msg.content ? (
          <Markdown text={msg.content} />
        ) : streaming ? (
          <div className="typing">
            <span />
            <span />
            <span />
          </div>
        ) : null}

        {msg.error && (
          <div className="err-text">
            {t('生成失败')}：{msg.error}
          </div>
        )}
        {msg.interrupted && <div className="dim tiny-text">（{t('已停止')}）</div>}

        <div className="msg-foot">
          <span className="dim">{fmtStats(msg)}</span>
          <div className="msg-actions">
            {msg.content && (
              <button className="icon-btn" title={t('复制')} onClick={copy}>
                <Icon name={copied ? 'check' : 'copy'} size={13} />
                {copied ? t('已复制') : t('复制')}
              </button>
            )}
            {!streaming && onRegenerate && (
              <button className="icon-btn" title={t('重新生成')} onClick={onRegenerate}>
                <Icon name="redo" size={13} />
                {t('重新生成')}
              </button>
            )}
            {msg.versions && msg.versions.length > 0 && (
              <span className="versions dim">
                {t('已有')} {msg.versions.length} {t('个旧版本')}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  )
})
