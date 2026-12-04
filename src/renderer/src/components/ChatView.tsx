import { useEffect, useRef, useState } from 'react'
import type { CharacterCard, ChatMessage, Conversation, EngineState, ModelEntry } from '../../../shared/types'
import Icon, { TernMark } from './Icon'
import MessageItem from './MessageItem'
import ContextRing, { estimateTokens } from './ContextRing'
import { t } from '../i18n'

interface Props {
  conversation: Conversation | null
  engine: EngineState | null
  models: ModelEntry[]
  selectedModel: string
  cards: CharacterCard[]
  agentMode: boolean
  webSearch: boolean
  enableThinking: boolean
  generating: boolean
  streamingConversationId: string | null
  streamingMessageId: string | null
  streamingText: string
  streamingThinking: string
  /** 物理上下文长度 */
  contextLength: number
  onSend: (text: string, opts?: { regenerateOf?: string; images?: string[] }) => Promise<boolean>
  onStop: () => void
  onNewChat: () => void
  onPickModel: (path: string) => void
  onOpenModels: () => void
  onToggleAgent: (v: boolean) => void
  onToggleWebSearch: (v: boolean) => void
  onToggleThinking: (v: boolean) => void
  onPickCard: (id: string | undefined) => void
  onImportCard: () => void
  onPin: (pinned: boolean) => void
  onUndo: () => void
  collapsed: boolean
  onExpandSidebar: () => void
}

/** 主对话区：极简顶栏 + 消息流 + 输入区（模型/智能体/思考/角色都在输入区） */
export default function ChatView(props: Props): React.ReactElement {
  const {
    conversation,
    engine,
    models,
    selectedModel,
    cards,
    agentMode,
    webSearch,
    enableThinking,
    generating,
    streamingConversationId,
    streamingMessageId,
    streamingText,
    streamingThinking,
    contextLength,
    onSend,
    onStop,
    onNewChat,
    onPickModel,
    onOpenModels,
    onToggleAgent,
    onToggleWebSearch,
    onToggleThinking,
    onPickCard,
    onImportCard,
    onPin,
    onUndo,
    collapsed,
    onExpandSidebar
  } = props
  const [input, setInput] = useState('')
  const [images, setImages] = useState<string[]>([])
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  const [attachmentError, setAttachmentError] = useState('')
  const [attaching, setAttaching] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const followStream = useRef(true)
  const draftRevision = useRef(0)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const ready = engine?.status === 'ready'
  const loading = engine?.status === 'starting' || engine?.status === 'loading'
  const picked = models.find((m) => m.path === selectedModel)

  // 上下文用量环：会话历史 + 草稿的估算 token（图片按 1024/张）。
  // 主进程会按预算裁剪，这里只做即时可视化，取「已用」而非最终发送量。
  const historyTokens = (conversation?.messages ?? []).reduce(
    (sum, m) => sum + (m.content ? estimateTokens(m.content) + 4 : 0) + (m.images?.length ?? 0) * 1024,
    0
  )
  const usedTokens = historyTokens + estimateTokens(input) + images.length * 1024
  const jumpToLatest = (): void => {
    followStream.current = true
    setAwayFromBottom(false)
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }

  useEffect(() => {
    followStream.current = true
    setAwayFromBottom(false)
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [conversation?.id])

  useEffect(() => {
    if (!followStream.current) return
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [conversation?.messages.length, streamingText, streamingThinking])

  useEffect(() => {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(200, ta.scrollHeight)}px`
  }, [input])

  const submit = (): void => {
    const text = input.trim()
    if ((!text && !images.length) || generating || !ready) return
    jumpToLatest()
    setInput('')
    const imgs = images
    const revision = ++draftRevision.current
    setImages([])
    void onSend(text, imgs.length ? { images: imgs } : undefined).then((sent) => {
      if (!sent && draftRevision.current === revision) {
        setInput(text)
        setImages(imgs)
      }
    })
  }

  const attach = async (): Promise<void> => {
    if (attaching) return
    draftRevision.current++
    setAttaching(true)
    setAttachmentError('')
    try {
      const paths = await window.tern.dialog.pickImages()
      for (const p of paths.slice(0, 4 - images.length)) {
        const url = await window.tern.file.imageDataUrl(p)
        setImages((cur) => [...cur, url].slice(0, 4))
      }
    } catch (e) {
      setAttachmentError((e as Error).message)
    } finally {
      setAttaching(false)
    }
  }

  const messages: ChatMessage[] = conversation?.messages ?? []
  const streamingHere = generating && conversation?.id === streamingConversationId
  const isStreamingMessage = (m: ChatMessage): boolean =>
    streamingHere && m.role === 'assistant' && m.id === streamingMessageId
  const shown = messages.map((m) => {
    if (isStreamingMessage(m)) {
      return { ...m, content: streamingText, thinking: streamingThinking || undefined }
    }
    return m
  })

  return (
    <main className="main">
      <div className="inner">
        <header className="top">
          {collapsed && (
            <button className="panel-toggle" title={t('展开侧栏')} onClick={onExpandSidebar}>
              <Icon name="panelOpen" size={16} />
            </button>
          )}
          <span className="ttl">{conversation?.title ?? t('新对话')}</span>
          {messages.length > 0 && (
            <span className="sub">
              · {messages.length} {t('条消息')}
            </span>
          )}
          <span className="sp" />
          {ready && <span className="engine-indicator"><span className="dot" />{engine.ngl > 0 ? engine.backend.toUpperCase() : 'CPU'}</span>}
          {conversation && (
            <button className="pill" onClick={() => onPin(!conversation.pinned)}>
              <Icon name="pin" size={13} />
              {conversation.pinned ? t('已置顶') : t('置顶')}
            </button>
          )}
          <button className="pill" title={t('撤销上次修改')} onClick={onUndo}>
            <Icon name="undo" size={13} />
          </button>
          <button className="pill" onClick={onNewChat} title={t('新对话')}>
            <Icon name="plus" size={13} strokeWidth={2.2} />
          </button>
        </header>

        <section
          className="msgs"
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget
            followStream.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
            setAwayFromBottom(!followStream.current)
          }}
        >
          {shown.length === 0 && (
            <div className="hero">
              <div className="hero-mark"><TernMark size={36} /></div>
              <h1>{t('有什么想法？')}</h1>
              <p>{ready ? t('从一个问题开始，让想法在这里展开。') : loading ? t('模型正在加载，很快就能开始对话。') : t('选择一个本地模型，开始你的第一段对话。')}</p>
              {ready ? (
                <div className="starter-actions">
                  {['整理一份项目计划', '解释一段代码', '帮我润色文字'].map((prompt) => (
                    <button key={prompt} onClick={() => { setInput(t(prompt)); taRef.current?.focus() }}>
                      {t(prompt)} <Icon name="right" size={13} />
                    </button>
                  ))}
                </div>
              ) : (
                <button className="btn primary" disabled={loading} onClick={() => picked ? onPickModel(picked.path) : onOpenModels()}>
                  <Icon name="layers" size={15} />
                  {loading ? t('加载中…') : picked ? t('加载所选模型') : t('选择模型')}
                </button>
              )}
            </div>
          )}
          {shown.map((m) => (
            <MessageItem
              key={m.id}
              msg={m}
              streaming={isStreamingMessage(m)}
              onRegenerate={
                m.role === 'assistant' && !generating ? () => onSend('', { regenerateOf: m.id }) : undefined
              }
              onEdit={(text) => onSend(text)}
            />
          ))}
          {shown.some(isStreamingMessage) && streamingText && <div className="stream-hint">{t('生成中…')}</div>}
        </section>

        {awayFromBottom && <button className="jump-latest" onClick={jumpToLatest}><Icon name="down" size={14} />{t('回到最新')}</button>}
        {!ready && messages.length > 0 && (
          <div className="model-prompt" role="status">
            <span>{loading ? t('正在加载模型…') : engine?.error || t('加载模型后即可继续对话')}</span>
            <button className="btn tiny" disabled={loading} onClick={() => picked ? onPickModel(picked.path) : onOpenModels()}>{picked ? t('加载模型') : t('选择模型')}</button>
          </div>
        )}
        {attachmentError && <div className="err-text" role="alert">{attachmentError}</div>}
        <div className="composer glass">
          <textarea
            ref={taRef}
            value={input}
            rows={1}
            aria-label={t('消息')}
            placeholder={ready ? t('输入消息…') : t('可以先写下问题，加载模型后发送')}
            onChange={(e) => { draftRevision.current++; setInput(e.target.value) }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
          />
          {images.length > 0 && (
            <div className="attach-row">
              {images.map((src, i) => (
                <div key={i} className="attach-thumb">
                  <img src={src} alt={`附件 ${i + 1}`} />
                  <button
                    className="attach-x"
                    title={t('移除')}
                    onClick={() => setImages((cur) => cur.filter((_, k) => k !== i))}
                  >
                    <Icon name="x" size={11} />
                  </button>
                </div>
              ))}
              <span className="dim tiny-text">
                {engine?.vision ? t('视觉模型将读取这些图片') : t('当前模型未挂载视觉投影器')}
              </span>
            </div>
          )}
          <div className="tools">
            <button
              className="chip icon"
              title={t('附加图片')}
              aria-label={t('附加图片')}
              disabled={attaching || images.length >= 4}
              onClick={() => void attach()}
            >
              <Icon name="clip" size={15} />
            </button>
            <label className="chip" title={t('选择模型')}>
              <Icon name="layers" size={14} />
              <select
                value={selectedModel}
                aria-label={t('选择模型')}
                disabled={loading || generating}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === '__manage') onOpenModels()
                  else onPickModel(v)
                }}
              >
                {models.length === 0 && <option value="">{t('无模型')}</option>}
                {models.map((m) => (
                  <option key={m.path} value={m.path} title={m.name}>
                    {m.name
                      .replace(/\.gguf$/i, '')
                      .replace(/-\d{5}-of-\d{5}$/, '')
                      .slice(0, 20)}
                  </option>
                ))}
                <option value="__manage">{t('管理模型…')}</option>
              </select>
            </label>
            <button
              className={`chip${agentMode ? ' on' : ''}`}
              aria-pressed={agentMode}
              onClick={() => onToggleAgent(!agentMode)}
              title={t('智能体：允许模型调用工具')}
            >
              <Icon name="zap" size={14} />
              {t('智能体')}
            </button>
            <button
              className={`chip${webSearch || agentMode ? ' on' : ''}`}
              aria-pressed={webSearch || agentMode}
              disabled={agentMode}
              onClick={() => onToggleWebSearch(!webSearch)}
              title={
                agentMode
                  ? t('智能体模式已包含联网工具')
                  : t('联网搜索：允许模型在回答时搜索网页')
              }
            >
              <Icon name="globe" size={14} />
              {t('联网')}
            </button>
            <button
              className={`chip${enableThinking ? ' on' : ''}`}
              aria-pressed={enableThinking}
              onClick={() => onToggleThinking(!enableThinking)}
              title={t('让模型输出思考过程')}
            >
              <Icon name="bulb" size={14} />
              {t('思考')}
            </button>
            <button className={`chip icon${optionsOpen ? ' on' : ''}`} title={t('对话选项')} aria-label={t('对话选项')} aria-expanded={optionsOpen} aria-controls="conversation-options" onClick={() => setOptionsOpen(!optionsOpen)}>
              <Icon name="sliders" size={14} />
            </button>
            <span className="sp" />
            <ContextRing
              used={usedTokens}
              total={contextLength}
              detail={
                conversation
                  ? `${t('历史')} ${historyTokens.toLocaleString()} · ${t('草稿')} ${estimateTokens(input).toLocaleString()} token`
                  : undefined
              }
            />
            {generating ? (
              <button className="send" title={t('停止')} onClick={onStop}>
                <Icon name="stop" size={15} strokeWidth={2} />
              </button>
            ) : (
              <button className="send" disabled={!ready || (!input.trim() && !images.length)} onClick={submit} title={t('发送')}>
                <Icon name="up" size={17} strokeWidth={2.2} />
              </button>
            )}
          </div>
          {optionsOpen && <div className="composer-options" id="conversation-options">
            <label className="chip" title={t('角色卡')}>
              <Icon name="user" size={14} />
              <select
                aria-label={t('角色卡')}
                disabled={generating}
                value={conversation?.characterId ?? ''}
                onChange={(e) => {
                  const v = e.target.value
                  if (v === '__import') onImportCard()
                  else onPickCard(v || undefined)
                }}
              >
                <option value="">{t('无角色')}</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="__import">{t('导入角色卡…')}</option>
              </select>
            </label>
          </div>}
        </div>
        <div className="composer-caption"><span>{t('本地运行 · 数据保留在你的设备')}</span><span>{t('Enter 发送 · Shift+Enter 换行')}</span></div>

      </div>
    </main>
  )
}
