import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type {
  AppSettings,
  BackendChoice,
  CharacterCard,
  ChatEvent,
  Conversation,
  ConversationSummary,
  DownloadProgress,
  EngineState,
  GpuInfo,
  GpuStats,
  LlamaInstall,
  ModelEntry
} from '../../shared/types'
import Rail, { type ViewKey } from './components/Rail'
import ConvPanel from './components/ConvPanel'
import ChatView from './components/ChatView'
import ModelsPage from './components/ModelsPage'
import KnowledgePage from './components/KnowledgePage'
import ImagePage from './components/ImagePage'
import TranslatePage from './components/TranslatePage'
import DownloadBar from './components/DownloadBar'
import { getLang, initI18n, onLangChange, t } from './i18n'

const SettingsModal = lazy(() => import('./components/SettingsModal'))
const QuickAsk = lazy(() => import('./components/QuickAsk'))

// Keep visited modals mounted so their state and open-dependent effects are preserved.
function DeferredModal({ open, onClose, children }: {
  open: boolean
  onClose: () => void
  children: ReactNode
}): React.ReactElement | null {
  const [visited, setVisited] = useState(open)
  useEffect(() => {
    if (open) setVisited(true)
  }, [open])
  if (!open && !visited) return null

  return (
    <Suspense fallback={open ? (
      <div className="modal-mask" onClick={onClose}>
        <div className="modal glass" onClick={(e) => e.stopPropagation()}>
          <div className="modal-head">
            <span role="status">{t('加载中…')}</span>
            <button className="btn tiny" onClick={onClose}>{t('关闭')}</button>
          </div>
        </div>
      </div>
    ) : null}>
      {children}
    </Suspense>
  )
}

type AppNotice = {
  text: string
  conversationId?: string
  messageId?: string
  error?: string
}

type EffectiveTheme = Exclude<AppSettings['theme'], 'system'>

function applyTheme(theme: AppSettings['theme']): EffectiveTheme {
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? true
  const effective: EffectiveTheme = theme === 'system' ? (dark ? 'dark' : 'light') : theme
  document.documentElement.dataset.theme = effective
  return effective
}

const INITIAL_HASH = typeof window !== 'undefined' ? window.location.hash : ''

const VIEW_BY_HASH: Record<string, ViewKey> = {
  '#models': 'models',
  '#kb': 'knowledge',
  '#image': 'image',
  '#translate': 'translate'
}

const INITIAL_VIEW: ViewKey = VIEW_BY_HASH[INITIAL_HASH] ?? 'chat'

export default function App(): React.ReactElement {
  // 语言是模块级状态：订阅变化，切换后整棵 UI 用新的 t() 重新渲染
  const lang = useSyncExternalStore(onLangChange, getLang)
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [gpu, setGpu] = useState<GpuInfo | null>(null)
  const [choice, setChoice] = useState<BackendChoice | null>(null)
  const [install, setInstall] = useState<LlamaInstall | null>(null)
  const [engine, setEngine] = useState<EngineState | null>(null)
  const [models, setModels] = useState<ModelEntry[]>([])
  const [selected, setSelected] = useState('')
  const [installStatus, setInstallStatus] = useState('')
  const [installProgress, setInstallProgress] = useState<{ received: number; total: number } | null>(null)
  const [dlStatus, setDlStatus] = useState('')
  const [notice, setNotice] = useState<AppNotice | null>(null)
  const [downloads, setDownloads] = useState<DownloadProgress[]>([])
  const [gpuStats, setGpuStats] = useState<GpuStats | null>(null)

  const [summaries, setSummaries] = useState<ConversationSummary[]>([])
  const [conversation, setConversation] = useState<Conversation | null>(null)
  const [generating, setGenerating] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [streamThinking, setStreamThinking] = useState('')
  const [view, setView] = useState<ViewKey>(INITIAL_VIEW)
  const [settingsOpen, setSettingsOpen] = useState(
    INITIAL_HASH === '#settings' || INITIAL_HASH === '#mcp' || INITIAL_HASH === '#settings-inference'
  )
  const [enableThinking, setEnableThinking] = useState(false)
  const [agentMode, setAgentMode] = useState(false)
  const [webSearch, setWebSearch] = useState(false)
  const [cards, setCards] = useState<CharacterCard[]>([])
  const [theme, setThemeState] = useState<EffectiveTheme>('dark')
  const [collapsed, setCollapsed] = useState(false)
  const [streamTarget, setStreamTarget] = useState<{ conversationId: string; messageId: string } | null>(null)
  const streamRef = useRef<{ conversationId: string; messageId: string; text: string; thinking: string } | null>(null)
  const selectedConversationId = useRef<string | null>(null)
  const conversationRequest = useRef(0)
  const sendRef = useRef<{ cancelled: boolean } | null>(null)
  const summariesRequest = useRef(0)
  /** 模型下载的速度采样（id → 上次字节数与时间） */
  const modelSpeedRef = useRef(new Map<string, { received: number; at: number; bps: number }>())
  const hash = INITIAL_HASH
  const isQuick = hash === '#quickask'

  const refreshSummaries = useCallback(async (): Promise<void> => {
    const request = ++summariesRequest.current
    const current = await window.tern.conv.list()
    if (request === summariesRequest.current) setSummaries(current)
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const [list] = await Promise.all([window.tern.models.list(), refreshSummaries()])
    setModels(list)
    // 默认选中：已加载的模型 > 第一个可加载的聊天模型（排除需 bitnet.cpp 的 i2_s）> 第一个
    setSelected((cur) => {
      if (cur && list.some((m) => m.path === cur)) return cur
      const loaded = engine?.modelPath && list.find((m) => m.path === engine.modelPath)
      if (loaded) return loaded.path
      const usable = list.find((m) => !/bitnet/i.test(m.architecture) && !/i2_s/i.test(m.name))
      return usable?.path ?? list[0]?.path ?? ''
    })
  }, [refreshSummaries])

  const reloadConversation = useCallback(async (id: string): Promise<void> => {
    if (selectedConversationId.current !== id) return
    const request = ++conversationRequest.current
    try {
      const current = await window.tern.conv.load(id)
      if (request !== conversationRequest.current || selectedConversationId.current !== id) return
      selectedConversationId.current = current?.id ?? null
      setConversation(current)
    } catch (e) {
      if (request === conversationRequest.current) setNotice({ text: `加载失败：${(e as Error).message}` })
    }
  }, [])

  useEffect(() => {
    const initialRequest = conversationRequest.current
    void window.tern.settings.get().then((s) => {
      setSettings(s)
      setAgentMode(s.agentMode)
      setWebSearch(s.webSearch === true)
      setCollapsed(s.sidebarCollapsed)
      setThemeState(applyTheme(s.theme))
    })
    void window.tern.gpu.info().then((r) => {
      setGpu(r.gpu)
      setChoice(r.choice)
    })
    void window.tern.engine.installed().then(setInstall)
    void window.tern.engine.state().then(setEngine)
    void refresh().then(async () => {
      if (hash === '#chat' || hash === '') {
        const sums = await window.tern.conv.list()
        if (sums[0] && conversationRequest.current === initialRequest) {
          selectedConversationId.current = sums[0].id
          await reloadConversation(sums[0].id)
        }
      }
    })
    void window.tern.char.list().then(setCards)

    const offGpu = window.tern.gpu.onStats(setGpuStats)
    const offState = window.tern.engine.onState(setEngine)
    const offProg = window.tern.downloads.onProgress((p) =>
      setDownloads((cur) => [...cur.filter((x) => x.id !== p.id), p])
    )
    // 模型/文件下载走另一条通道（model:download-progress）：转成 DownloadProgress 供状态条显示
    const offModelProgress = window.tern.models.onDownloadProgress((p) => {
      const id = `model-${p.file}`
      // 取消/失败：移除该任务组的条目（.part 保留，重新发起下载会自动续传）
      if (p.cancelled || p.error) {
        modelSpeedRef.current.delete(id)
        setDownloads((cur) => cur.filter((x) => x.groupId !== p.group))
        return
      }
      const now = Date.now()
      const prev = modelSpeedRef.current.get(id)
      // 500ms 窗口的差分速度，方差太大时沿用上次值
      let bps = prev?.bps ?? 0
      if (p.paused) {
        modelSpeedRef.current.delete(id)
        bps = 0
      } else if (!prev) {
        modelSpeedRef.current.set(id, { received: p.received, at: now, bps: 0 })
      } else if (now - prev.at >= 500) {
        const sample = Math.max(0, Math.round(((p.received - prev.received) * 1000) / (now - prev.at)))
        bps = sample
        modelSpeedRef.current.set(id, { received: p.received, at: now, bps })
      }
      const entry: DownloadProgress = {
        id,
        label: p.file,
        url: '',
        destPath: '',
        received: p.received,
        total: p.total,
        speedBps: bps,
        done: p.done === true || (p.total > 0 && p.received >= p.total),
        resumed: false,
        groupId: p.group,
        paused: p.paused === true
      }
      setDownloads((cur) => [...cur.filter((x) => x.id !== id), entry])
      // 下载到 100% 后稍等再移除，让用户看到完成态
      if (entry.done) {
        setTimeout(() => setDownloads((cur) => cur.filter((x) => x.id !== id)), 1500)
        // 从状态条「继续」的任务没有调用方在等结果，这里负责刷新模型列表
        if (p.done === true) void refresh()
      }
    })
    const offInstall = window.tern.engine.onInstallStatus(setInstallStatus)
    const offInstallProgress = window.tern.engine.onInstallProgress(setInstallProgress)
    const offDl = window.tern.models.onDownloadStatus((s) => {
      setDlStatus(s)
      // 完成/失败/取消时把状态条里的条目收尾，避免一直显示
      const finished = /完成|失败|取消|已存在/.test(s)
      if (finished) {
        const name = s.replace(/^.*?[:：]/, '').trim()
        setDownloads((cur) => cur.filter((x) => !(x.id.startsWith('model-') && (!name || x.label === name || s.includes(x.label)))))
      }
    })

    let streamFrame: number | null = null
    const cancelStreamFrame = (): void => {
      if (streamFrame !== null) cancelAnimationFrame(streamFrame)
      streamFrame = null
    }
    const scheduleStreamFrame = (): void => {
      if (streamFrame !== null) return
      const active = streamRef.current
      streamFrame = requestAnimationFrame(() => {
        streamFrame = null
        if (!active || streamRef.current !== active) return
        setStreamText(active.text)
        setStreamThinking(active.thinking)
      })
    }

    const offChat = window.tern.chat.onEvent((e: ChatEvent) => {
      if (e.type === 'start') {
        cancelStreamFrame()
        streamRef.current = { conversationId: e.conversationId, messageId: e.messageId, text: '', thinking: '' }
        setStreamTarget({ conversationId: e.conversationId, messageId: e.messageId })
        setGenerating(true)
        setStreamText('')
        setStreamThinking('')
        void reloadConversation(e.conversationId)
        if (sendRef.current?.cancelled) void window.tern.chat.stop()
      } else if (e.type === 'delta' && streamRef.current) {
        streamRef.current.text += e.text
        scheduleStreamFrame()
      } else if (e.type === 'thinking' && streamRef.current) {
        streamRef.current.thinking += e.text
        scheduleStreamFrame()
      } else if (e.type === 'done' || e.type === 'stopped') {
        const active = streamRef.current
        if (!active || active.conversationId !== e.conversation.id || active.messageId !== e.message.id) return
        cancelStreamFrame()
        streamRef.current = null
        sendRef.current = null
        // The terminal snapshot includes deltas still waiting for the next frame.
        if (selectedConversationId.current === e.conversation.id) setConversation(e.conversation)
        setStreamTarget(null)
        setStreamText('')
        setStreamThinking('')
        setGenerating(false)
        void reloadConversation(e.conversation.id)
        void refreshSummaries()
      } else if (e.type === 'error') {
        cancelStreamFrame()
        const active = streamRef.current
        if (active) {
          setStreamText(active.text)
          setStreamThinking(active.thinking)
        }
        setNotice({
          text: `生成失败：${e.message}`,
          conversationId: active?.conversationId,
          messageId: active?.messageId,
          error: e.message
        })
      }
    })

    return () => {
      cancelStreamFrame()
      offGpu()
      offState()
      offProg()
      offModelProgress()
      offInstall()
      offInstallProgress()
      offDl()
      offChat()
      conversationRequest.current++
      summariesRequest.current++
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, refreshSummaries, reloadConversation])

  // 深链接：#models / #kb / #image / #translate 直接切到对应页面
  useEffect(() => {
    const onHashChange = (): void => {
      const next = window.location.hash
      if (next === '#settings' || next === '#mcp') {
        setSettingsOpen(true)
        return
      }
      if (VIEW_BY_HASH[next]) setView(VIEW_BY_HASH[next])
      else if (next === '#chat' || next === '') setView('chat')
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const installEngine = async (): Promise<void> => {
    setInstallStatus('开始安装…')
    setInstallProgress(null)
    try {
      const inst = await window.tern.engine.install()
      setInstall(inst)
      setInstallStatus(`就绪：${inst.tag}（${inst.backend.toUpperCase()}）`)
    } catch (e) {
      setInstallStatus(`失败：${(e as Error).message}`)
    } finally {
      setInstallProgress(null)
    }
  }

  const download = async (url: string): Promise<void> => {
    setDlStatus('开始下载…')
    try {
      await window.tern.models.download({ url })
      setDlStatus('下载完成')
      await refresh()
    } catch (e) {
      // IPC 会把主进程的报错包成 "Error invoking remote method '…': PausedError: 已暂停"，只能按文本判断
      const msg = String((e as Error).message || e)
      if (msg.includes('已暂停')) setDlStatus('已暂停，可从下载条继续')
      else if (msg.includes('CancelledError') || msg.includes('已取消')) setDlStatus('已取消')
      else setDlStatus(`下载失败：${msg.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')}`)
    }
  }

  const importModel = async (): Promise<void> => {
    const p = await window.tern.dialog.pickGguf()
    if (!p) return
    setDlStatus('正在导入…')
    try {
      const dest = await window.tern.models.import(p)
      setDlStatus(`已导入：${dest.split(/[\\/]/).pop()}`)
      await refresh()
    } catch (e) {
      setDlStatus(`导入失败：${(e as Error).message}`)
    }
  }

  const deleteModel = async (path: string): Promise<void> => {
    const name = path.split(/[\\/]/).pop() ?? path
    if (!window.confirm(`删除模型文件：${name}？`)) return
    try {
      await window.tern.models.remove(path)
      await refresh()
    } catch (e) {
      setDlStatus(`删除失败：${(e as Error).message}`)
    }
  }

  const load = async (modelPath: string): Promise<void> => {
    if (!modelPath) return
    try {
      await window.tern.engine.load({ modelPath, backend: choice?.backend ?? 'cpu' })
    } catch {
      /* 错误经 engine:state 推送 */
    }
  }

  const ensureConversation = async (): Promise<Conversation | null> => {
    const id = selectedConversationId.current
    if (id) return window.tern.conv.load(id)
    const request = ++conversationRequest.current
    const c = await window.tern.conv.create({ modelFile: engine?.modelFile ?? undefined })
    void refreshSummaries()
    if (request !== conversationRequest.current) return null
    selectedConversationId.current = c.id
    setConversation(c)
    return c
  }

  const send = async (text: string, opts?: { regenerateOf?: string; images?: string[] }): Promise<boolean> => {
    if (engine?.status !== 'ready' || sendRef.current || streamRef.current) return false
    const request = { cancelled: false }
    sendRef.current = request
    setGenerating(true)
    setStreamText('')
    setStreamThinking('')
    try {
      const c = await ensureConversation()
      if (!c || request.cancelled || selectedConversationId.current !== c.id) return false
      await window.tern.chat.send({
        conversationId: c.id,
        text,
        regenerateOf: opts?.regenerateOf,
        enableThinking,
        agentMode,
        webSearch,
        images: opts?.images
      })
      return true
    } catch (e) {
      if (sendRef.current === request) setNotice({ text: `发送失败：${(e as Error).message}` })
      return false
    } finally {
      if (sendRef.current === request) {
        sendRef.current = null
        if (!streamRef.current) setGenerating(false)
      }
    }
  }

  const stop = (): void => {
    if (sendRef.current) sendRef.current.cancelled = true
    void window.tern.chat.stop()
  }

  const newChat = async (): Promise<void> => {
    const request = ++conversationRequest.current
    selectedConversationId.current = null
    setConversation(null)
    setView('chat')
    const c = await window.tern.conv.create({ modelFile: engine?.modelFile ?? undefined })
    void refreshSummaries()
    if (request !== conversationRequest.current) return
    selectedConversationId.current = c.id
    setConversation(c)
  }

  const selectConv = async (id: string): Promise<void> => {
    selectedConversationId.current = id
    setConversation(null)
    setView('chat')
    await reloadConversation(id)
  }

  const saveSettings = async (patch: Partial<AppSettings>): Promise<void> => {
    const next = await window.tern.settings.update(patch)
    if (patch.language) await initI18n(next.language)
    setSettings(next)
    if (patch.theme) setThemeState(applyTheme(patch.theme))
  }

  const toggleTheme = (): void => {
    const next = theme === 'minimal-black' ? 'minimal-white' : theme === 'minimal-white' ? 'minimal-black' : theme === 'dark' ? 'light' : 'dark'
    setThemeState(applyTheme(next))
    void window.tern.settings.update({ theme: next }).then(setSettings)
  }

  const onNav = (k: ViewKey): void => {
    setView(k)
  }

  const noticeInMessage = Boolean(
    notice?.messageId && conversation && conversation.id === notice.conversationId &&
    conversation.messages.some((message) => message.id === notice.messageId && message.error === notice.error)
  )
  useEffect(() => {
    if (noticeInMessage) setNotice(null)
  }, [noticeInMessage])

  if (isQuick) {
    return (
      <div className="quick-root" data-lang={lang}>
        <Suspense fallback={<div role="status">{t('加载中…')}</div>}>
          <QuickAsk />
        </Suspense>
      </div>
    )
  }

  return (
    <div className={`app${collapsed ? ' collapsed' : ''}${view !== 'chat' ? ' page-mode' : ''}`} data-lang={lang}>
      <Rail
        active={view}
        theme={theme}
        onNav={onNav}
        onToggleTheme={toggleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <ConvPanel
        summaries={summaries}
        activeId={selectedConversationId.current}
        engine={engine}
        models={models}
        onSelect={(id) => void selectConv(id)}
        onNew={() => void newChat()}
        onRename={(id, title) =>
          void window.tern.conv.rename(id, title).then(() => refreshSummaries())
        }
        onPin={(id, pinned) =>
          void window.tern.conv.pin(id, pinned).then(() => refreshSummaries())
        }
        onDelete={(id) => {
          summariesRequest.current++
          setSummaries((current) => current.filter((summary) => summary.id !== id))
          if (selectedConversationId.current === id) {
            conversationRequest.current++
            selectedConversationId.current = null
            setConversation(null)
          }
          void window.tern.conv.remove(id).then(() => {
            void refreshSummaries()
          })
        }}
        onOpenModels={() => setView('models')}
        onCollapse={() => {
          setCollapsed(true)
          void window.tern.settings.update({ sidebarCollapsed: true }).then(setSettings)
        }}
      />

      <ChatView
        conversation={conversation}
        engine={engine}
        models={models}
        selectedModel={selected}
        cards={cards}
        agentMode={agentMode}
        webSearch={webSearch}
        enableThinking={enableThinking}
        generating={generating}
        streamingConversationId={streamTarget?.conversationId ?? null}
        streamingMessageId={streamTarget?.messageId ?? null}
        streamingText={streamText}
        streamingThinking={streamThinking}
        contextLength={settings?.contextLength ?? 8192}
        onSend={send}
        onStop={stop}
        onNewChat={() => void newChat()}
        onPickModel={(path) => {
          setSelected(path)
          void load(path)
        }}
        onOpenModels={() => setView('models')}
        onToggleAgent={(v) => {
          setAgentMode(v)
          void window.tern.settings.update({ agentMode: v }).then(setSettings)
        }}
        onToggleWebSearch={(v) => {
          setWebSearch(v)
          void window.tern.settings.update({ webSearch: v }).then(setSettings)
        }}
        onToggleThinking={setEnableThinking}
        onPickCard={(id) => {
          const conversationId = selectedConversationId.current
          if (!conversationId) return
          const request = ++conversationRequest.current
          void window.tern.conv.load(conversationId).then(async (current) => {
            if (!current || request !== conversationRequest.current || selectedConversationId.current !== conversationId) return
            await window.tern.conv.save({ ...current, characterId: id })
            await reloadConversation(conversationId)
          })
        }}
        onImportCard={() =>
          void window.tern.char.import().then((added) => {
            if (added?.length) void window.tern.char.list().then(setCards)
          })
        }
        onPin={(pinned) => {
          const id = selectedConversationId.current
          if (!id) return
          void window.tern.conv.pin(id, pinned).then(() => {
            void reloadConversation(id)
            void refreshSummaries()
          })
        }}
        onUndo={() => {
          void window.tern.agent.undo().then(
            (text) => setNotice({ text }),
            (e: Error) => setNotice({ text: `撤销失败：${e.message}` })
          )
        }}
        collapsed={collapsed}
        onExpandSidebar={() => {
          setCollapsed(false)
          void window.tern.settings.update({ sidebarCollapsed: false }).then(setSettings)
        }}
      />

      {notice && !noticeInMessage && (
        <div className="app-notice" role="status" aria-live="polite">
          <span>{notice.text}</span>
          <button className="icon-btn" aria-label={t('关闭')} onClick={() => setNotice(null)}>×</button>
        </div>
      )}

      <DownloadBar
        downloads={downloads}
        installStatus={installStatus}
        installProgress={installProgress}
        onCancelDownload={(id) => void window.tern.downloads.cancel(id)}
        onPauseDownload={(id) => void window.tern.downloads.pause(id)}
        onResumeDownload={(id) => void window.tern.downloads.resume(id)}
        onCancelInstall={() => void window.tern.engine.installCancel()}
      />

      {view === 'models' && (
        <ModelsPage
          gpu={gpu}
          choice={choice}
          install={install}
          engine={engine}
          models={models}
          selected={selected}
          onSelect={setSelected}
          installStatus={installStatus}
          onInstall={() => void installEngine()}
          downloads={downloads}
          dlStatus={dlStatus}
          onDownload={(url) => void download(url)}
          onCancelDownload={(id) => void window.tern.downloads.cancel(id)}
          onImport={() => void importModel()}
          onLoad={(p) => void load(p)}
          onUnload={() => void window.tern.engine.stop()}
          onDelete={(p) => void deleteModel(p)}
          onRefreshModels={refresh}
          onInstalled={setInstall}
        />
      )}
      {view === 'knowledge' && <KnowledgePage />}
      {view === 'image' && <ImagePage />}
      {view === 'translate' && <TranslatePage />}

      <DeferredModal open={settingsOpen} onClose={() => setSettingsOpen(false)}>
        <SettingsModal
          open={settingsOpen}
          settings={settings}
          theme={theme}
          gpuStats={gpuStats}
          initialTab={
            INITIAL_HASH === '#mcp' ? 'mcp' : INITIAL_HASH === '#settings-inference' ? 'inference' : undefined
          }
          onClose={() => setSettingsOpen(false)}
          onSave={saveSettings}
        />
      </DeferredModal>
    </div>
  )
}
