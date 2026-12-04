import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentToolInfo, ApiState, AppSettings, BuildState, GpuStats, ToolCheck } from '../../../shared/types'
import Icon from './Icon'
import Modal from './Modal'
import McpPanel from './McpPanel'
import Switch from './Switch'
import { initI18n, LANGS, t } from '../i18n'

interface Props {
  open: boolean
  settings: AppSettings | null
  theme: 'dark' | 'light' | 'minimal-black' | 'minimal-white'
  gpuStats: GpuStats | null
  /** 截图/深链用：直接打开某个分类 */
  initialTab?: Tab
  onClose: () => void
  onSave: (patch: Partial<AppSettings>) => Promise<void>
}

type Tab = 'general' | 'inference' | 'api' | 'mcp' | 'bitnet'

/** 风险徽标沿用现有 tag 配色（不新增 CSS） */
const RISK_TAG_CLASS: Record<AgentToolInfo['risk'], string> = {
  safe: 'tq',
  read: '',
  write: 'bn',
  network: 'acc',
  memory: 'acc',
  exec: 'rsk'
}

const RISK_LABEL: Record<AgentToolInfo['risk'], string> = {
  safe: '安全',
  read: '读取',
  write: '写入',
  network: '联网',
  memory: '记忆',
  exec: '执行'
}


/** 设置：左侧分类导航 + 右侧表单 */
export default function SettingsModal({ open, settings, theme, gpuStats, initialTab, onClose, onSave }: Props): React.ReactElement | null {
  const [patch, setPatch] = useState<Partial<AppSettings>>({})
  const draft = settings ? { ...settings, ...patch } : null
  const [tab, setTab] = useState<Tab>(initialTab ?? 'general')
  const [checks, setChecks] = useState<ToolCheck[] | null>(null)
  const [build, setBuild] = useState<BuildState | null>(null)
  const [bitnetServer, setBitnetServer] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [storageInfo, setStorageInfo] = useState<{ dataDir: string; appDir: string } | null>(null)
  const [storageError, setStorageError] = useState('')
  const [agentTools, setAgentTools] = useState<AgentToolInfo[] | null>(null)
  const [agentToolsError, setAgentToolsError] = useState('')
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({})
  const [apiState, setApiState] = useState<ApiState | null>(null)
  const [apiError, setApiError] = useState('')
  const [apiBusy, setApiBusy] = useState(false)
  const [apiToggleError, setApiToggleError] = useState('')
  const [copied, setCopied] = useState('')
  const [copyError, setCopyError] = useState('')
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toolsLoadedRef = useRef(false)
  const savingRef = useRef(false)
  const sessionRef = useRef(0)

  useLayoutEffect(() => {
    sessionRef.current += 1
    return () => { sessionRef.current += 1 }
  }, [open])

  useEffect(() => {
    setPatch({})
    setSaveError('')
  }, [open])

  useEffect(() => {
    if (!open) return
    let active = true
    setStorageError('')
    void window.tern.storage.info().then((info) => {
      if (active) setStorageInfo(info)
    }).catch((error: unknown) => {
      if (active) setStorageError(`${t('读取存储路径失败')}：${error instanceof Error ? error.message : String(error)}`)
    })
    return () => { active = false }
  }, [open])

  useEffect(() => {
    if (!open) return
    void window.tern.bitnet.server().then(setBitnetServer)
    void window.tern.bitnet.state().then(setBuild)
    return window.tern.bitnet.onState(setBuild)
  }, [open])

  // 智能体工具：打开设置时加载一次；切回「推理」tab 时重试（失败后可恢复）
  useEffect(() => {
    if (!open) {
      toolsLoadedRef.current = false
      return
    }
    if (tab !== 'inference' && toolsLoadedRef.current) return
    let active = true
    setAgentToolsError('')
    void window.tern.agent
      .tools()
      .then((list) => {
        toolsLoadedRef.current = true
        if (active) setAgentTools(list)
      })
      .catch((error: unknown) => {
        toolsLoadedRef.current = false
        if (active) {
          setAgentToolsError(`${t('读取智能体工具失败')}：${error instanceof Error ? error.message : String(error)}`)
        }
      })
    return () => {
      active = false
    }
  }, [open, tab])

  // 局域网 API：打开时拉取当前状态，并持续订阅主进程状态推送
  useEffect(() => {
    if (!open) return
    let active = true
    setApiError('')
    const off = window.tern.api.onState((state) => {
      if (!active) return
      setApiState(state)
      setApiError('')
    })
    void window.tern.api
      .state()
      .then((state) => {
        if (active) setApiState(state)
      })
      .catch((error: unknown) => {
        if (active) setApiError(`${t('读取 API 状态失败')}：${error instanceof Error ? error.message : String(error)}`)
      })
    return () => {
      active = false
      off()
    }
  }, [open])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
    }
  }, [])

  if (!open || !draft) return null

  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]): void => {
    setPatch((current) => {
      const next = { ...current, [k]: v }
      if (Object.is(v, settings?.[k])) delete next[k]
      return next
    })
  }

  const toggleAgentTool = (name: string, enabled: boolean, defaultEnabled: boolean): void => {
    if (defaultEnabled) {
      // 默认开启的工具：停用记入 agentDisabledTools
      const current = draft.agentDisabledTools ?? []
      if (enabled) {
        if (!current.includes(name)) return
        set('agentDisabledTools', current.filter((value) => value !== name))
      } else {
        if (current.includes(name)) return
        set('agentDisabledTools', [...current, name])
      }
      return
    }
    // 默认关闭的高风险工具（执行/生图/剪贴板）：启用记入 agentEnabledTools
    const current = draft.agentEnabledTools ?? []
    if (enabled) {
      if (current.includes(name)) return
      set('agentEnabledTools', [...current, name])
    } else {
      if (!current.includes(name)) return
      set('agentEnabledTools', current.filter((value) => value !== name))
    }
  }

  const setAgentToolPrompt = (name: string, value: string): void => {
    const current = { ...(draft.agentToolPrompts ?? {}) }
    // 留空即恢复内置默认说明
    if (value === '') delete current[name]
    else current[name] = value
    set('agentToolPrompts', current)
  }

  const toggleApi = async (next: boolean): Promise<void> => {
    if (apiBusy) return
    setApiBusy(true)
    setApiToggleError('')
    try {
      const state = next ? await window.tern.api.start() : await window.tern.api.stop()
      if (state) setApiState(state)
      // 启停与「随应用启动」保持一致：启动时同时勾选，停止时取消
      set('apiEnabled', next)
    } catch (error) {
      setApiToggleError(
        `${next ? t('启动失败') : t('停止失败')}：${error instanceof Error ? error.message : String(error)}`
      )
    } finally {
      setApiBusy(false)
    }
  }

  const copyToClipboard = async (key: string, text: string): Promise<void> => {
    if (!text) return
    setCopyError('')
    try {
      const ok = await window.tern.quick.copy(text)
      if (!ok) throw new Error(t('复制失败'))
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
      setCopied(key)
      copyTimerRef.current = setTimeout(() => {
        setCopied('')
        copyTimerRef.current = null
      }, 1600)
    } catch (error) {
      setCopyError(`${t('复制失败')}：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const liveBase = apiState?.running && apiState.url.trim() ? apiState.url.trim().replace(/\/+$/, '') : ''
  // 运行中显示实际监听地址；停止时回落到当前表单配置的预览地址
  const shownBase =
    liveBase || `http://127.0.0.1:${apiState?.running ? apiState.port || draft.apiPort : draft.apiPort}`
  const openaiBase = `${shownBase}/v1`
  const ollamaBase = shownBase

  const pickModelsDir = async (): Promise<void> => {
    const session = sessionRef.current
    setStorageError('')
    try {
      const directory = await window.tern.dialog.pickDirectory()
      if (directory && session === sessionRef.current) set('modelsDir', directory)
    } catch (error) {
      if (session === sessionRef.current) {
        setStorageError(`${t('选择目录失败')}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const openDataDir = async (): Promise<void> => {
    const session = sessionRef.current
    setStorageError('')
    try {
      await window.tern.storage.openData()
    } catch (error) {
      if (session === sessionRef.current) {
        setStorageError(`${t('打开数据目录失败')}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** 选择语言后立即预览；点「取消」时恢复到已保存的语言 */
  const changeLanguage = (code: AppSettings['language']): void => {
    set('language', code)
    void initI18n(code)
  }

  const cancel = (): void => {
    void initI18n(settings?.language ?? 'zh-CN')
    onClose()
  }

  const save = async (): Promise<void> => {
    if (savingRef.current) return
    const session = sessionRef.current
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      await onSave(patch)
      if (session === sessionRef.current) onClose()
    } catch (error) {
      if (session === sessionRef.current) {
        setSaveError(`${t('保存失败')}：${error instanceof Error ? error.message : String(error)}`)
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const tabs: { key: Tab; label: string; icon: string }[] = [
    { key: 'general', label: '通用', icon: 'sliders' },
    { key: 'inference', label: '推理', icon: 'zap' },
    { key: 'api', label: '局域网 API', icon: 'globe' },
    { key: 'mcp', label: 'MCP 工具', icon: 'terminal' },
    { key: 'bitnet', label: 'BitNet 引擎', icon: 'layers' }
  ]

  return (
    <Modal title={t('设置')} onClose={cancel} className="settings-modal" style={{ width: 'min(860px, 94vw)', height: 'min(760px, 90vh)' }}>

      <div className="modal-body settings-body" style={{ display: 'grid', gridTemplateColumns: '150px minmax(0, 1fr)', gap: 18, paddingTop: 14 }}>
        <div className="mnav">
          {tabs.map((x) => (
            <button key={x.key} className={tab === x.key ? 'active' : ''} onClick={() => setTab(x.key)}>
              <Icon name={x.icon} size={14} />
              {t(x.label)}
            </button>
          ))}
        </div>

        <div className="settings-pane">
          {tab === 'general' && (
            <>
              <div className="kv">
                <span>{t('界面语言')}</span>
                <select value={draft.language} onChange={(e) => changeLanguage(e.target.value as AppSettings['language'])}>
                  {LANGS.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="kv">
                <span>{t('主题')}</span>
                <select value={draft.theme} onChange={(e) => set('theme', e.target.value as AppSettings['theme'])}>
                  <option value="system">{t('跟随系统')}</option>
                  <option value="dark">{t('玻璃 · 深色')}</option>
                  <option value="light">{t('玻璃 · 浅色')}</option>
                  <option value="minimal-black">{t('简约 · 黑')}</option>
                  <option value="minimal-white">{t('简约 · 白')}</option>
                </select>
              </div>
              <div className="kv">
                <span>{t('当前外观')}</span>
                <span className="dim">
                  {theme === 'dark'
                    ? t('玻璃 · 深色')
                    : theme === 'light'
                      ? t('玻璃 · 浅色')
                      : theme === 'minimal-black'
                        ? t('简约 · 黑')
                        : t('简约 · 白')}
                </span>
              </div>
              <h4>{t('存储')}</h4>
              <div className="storage-paths">
                <div className="path-row">
                  <span>{t('应用目录')}</span>
                  <input aria-label={t('应用目录')} value={storageInfo?.appDir ?? ''} readOnly title={storageInfo?.appDir} />
                </div>
                <div className="path-row">
                  <span>{t('数据目录（设置、会话和引擎）')}</span>
                  <div className="path-field">
                    <input aria-label={t('数据目录')} value={storageInfo?.dataDir ?? ''} readOnly title={storageInfo?.dataDir} />
                    <button type="button" className="btn tiny" onClick={() => void openDataDir()}>{t('打开')}</button>
                  </div>
                </div>
                <div className="path-row">
                  <span>{t('引擎目录')}</span>
                  <input aria-label={t('引擎目录')} value={draft.engineDir} readOnly title={draft.engineDir} />
                </div>
                <div className="path-row">
                  <span>{t('模型目录（可自定义）')}</span>
                  <div className="path-field">
                    <input
                      aria-label={t('模型目录')}
                      value={draft.modelsDir}
                      placeholder={t('输入绝对路径')}
                      spellCheck={false}
                      onChange={(e) => {
                        setStorageError('')
                        set('modelsDir', e.target.value)
                      }}
                      onBlur={() => {
                        const value = draft.modelsDir.trim()
                        if (value && value !== draft.modelsDir) set('modelsDir', value)
                      }}
                    />
                    <button type="button" className="btn tiny" onClick={() => void pickModelsDir()}>{t('浏览')}</button>
                    <button type="button" className="btn tiny" onClick={() => set('modelsDir', storageInfo ? `${storageInfo.dataDir}\\models` : '')}>{t('默认')}</button>
                  </div>
                </div>
              </div>
              <div className="dim tiny-text">{t('模型可放在任意磁盘；切换目录后使用该目录已有模型，不会自动移动。')}</div>
              {storageError && <div className="status" role="alert" style={{ color: 'var(--rose)' }}>{storageError}</div>}
            </>
          )}

          {tab === 'inference' && (
            <>
              <div className="kv">
                <span>{t('后端')}</span>
                <select value={draft.backend} onChange={(e) => set('backend', e.target.value as AppSettings['backend'])}>
                  <option value="auto">{t('自动（推荐）')}</option>
                  <option value="cuda">CUDA（NVIDIA）</option>
                  <option value="vulkan">Vulkan</option>
                  <option value="cpu">CPU</option>
                </select>
              </div>
              <div className="kv">
                <span>{t('上下文长度')}</span>
                <input
                  type="number"
                  value={draft.contextLength}
                  min={512}
                  step={512}
                  onChange={(e) => set('contextLength', parseInt(e.target.value, 10) || 4096)}
                />
              </div>
              <div className="kv">
                <span>{t('KV 缓存精度')}</span>
                <select
                  value={draft.kvCacheType ?? 'f16'}
                  onChange={(e) => set('kvCacheType', e.target.value as AppSettings['kvCacheType'])}
                >
                  <option value="f16">f16（默认，质量优先）</option>
                  <option value="q8_0">q8_0（省显存，长上下文）</option>
                </select>
              </div>
              <div className="dim tiny-text" style={{ textAlign: 'right' }}>
                {t('q8_0 可降低 KV 显存占用，适合 8 GB 显存的长上下文；重新加载模型后生效。')}
              </div>
              <div className="kv">
                <span>{t('GPU 层数')}</span>
                <input
                  type="number"
                  value={draft.gpuLayers}
                  min={0}
                  max={999}
                  step={1}
                  title={t('0=CPU，99=全部；显存不足时降低')}
                  onChange={(e) => set('gpuLayers', Math.min(999, Math.max(0, parseInt(e.target.value, 10) || 0)))}
                />
              </div>
              <div className="dim tiny-text" style={{ textAlign: 'right' }}>
                {t('0=CPU，99=全部；显存不足时降低，重新加载模型后生效。')}
              </div>
              <div className="kv">
                <span>{t('空闲卸载（分钟，0=不卸载）')}</span>
                <input
                  type="number"
                  value={draft.idleUnloadMinutes}
                  min={0}
                  onChange={(e) => set('idleUnloadMinutes', parseInt(e.target.value, 10) || 0)}
                />
              </div>
              <h4>{t('采样参数')}</h4>
              <div className="kv">
                <span>temperature</span>
                <input type="number" step={0.05} min={0} max={2} value={draft.temperature} onChange={(e) => set('temperature', parseFloat(e.target.value))} />
              </div>
              <div className="kv">
                <span>top_p</span>
                <input type="number" step={0.05} min={0} max={1} value={draft.topP} onChange={(e) => set('topP', parseFloat(e.target.value))} />
              </div>
              <div className="kv">
                <span>{t('最大生成 token')}</span>
                <input type="number" value={draft.maxTokens} min={64} step={128} onChange={(e) => set('maxTokens', parseInt(e.target.value, 10) || 2048)} />
              </div>

              <h4>{t('虚拟上下文')}</h4>
              <div className="kv">
                <span>{t('启用预算与旧消息检索')}</span>
                <Switch
                  label={t('启用预算与旧消息检索')}
                  checked={draft.virtualContext !== false}
                  onChange={(v) => set('virtualContext', v)}
                />
              </div>
              <div className="kv">
                <span>{t('旧消息检索条数')}</span>
                <input
                  type="number"
                  min={0}
                  max={8}
                  value={draft.virtualContextTopK ?? 3}
                  onChange={(e) => set('virtualContextTopK', Math.min(8, Math.max(0, parseInt(e.target.value, 10) || 0)))}
                />
              </div>
              <div className="kv">
                <span>{t('保留最近图片条数')}</span>
                <input
                  type="number"
                  min={0}
                  max={4}
                  value={draft.virtualContextImages ?? 1}
                  onChange={(e) => set('virtualContextImages', Math.min(4, Math.max(0, parseInt(e.target.value, 10) || 0)))}
                />
              </div>
              <div className="kv">
                <span>{t('自动滚动摘要（≥8K 上下文）')}</span>
                <Switch
                  label={t('自动滚动摘要（≥8K 上下文）')}
                  checked={draft.autoSummary !== false}
                  onChange={(v) => set('autoSummary', v)}
                />
              </div>
              <div className="dim tiny-text">
                {t('发送前按上下文预算裁剪：优先保留系统提示与当前问题，较早消息按关键词检索，旧图片只保留占位。')}
              </div>

              <h4>{t('智能体')}</h4>
              <div className="kv">
                <span>{t('最大步数')}</span>
                <input type="number" value={draft.agentMaxSteps} min={1} max={20} onChange={(e) => set('agentMaxSteps', parseInt(e.target.value, 10) || 8)} />
              </div>
              <div className="kv">
                <span>{t('运行命令免确认')}</span>
                <Switch
                  label={t('运行命令免确认')}
                  checked={draft.agentShellAutoApprove === true}
                  onChange={(v) => set('agentShellAutoApprove', v)}
                />
              </div>
              <div className="dim tiny-text">
                {t('默认每条命令都弹窗确认；开启后不再询问（仅建议在可信环境下使用）。')}
              </div>

              <h4>{t('智能体工具')}</h4>
              <div className="dim tiny-text" style={{ marginBottom: 6 }}>
                {t('勾选模型可调用的内置工具；可自定义说明，留空使用默认。修改在点击「保存」后生效。')}
              </div>
              <div className="dim tiny-text" style={{ marginBottom: 6 }}>
                {t('高风险工具（运行命令 / 生图 / 剪贴板）默认关闭，需要在这里手动启用。')}
              </div>
              {agentToolsError && (
                <div className="status" role="alert" style={{ color: 'var(--rose)' }}>
                  {agentToolsError}
                </div>
              )}
              {!agentTools && !agentToolsError && <div className="dim tiny-text">{t('加载中…')}</div>}
              {agentTools && agentTools.length === 0 && <div className="dim tiny-text">{t('没有可用的内置工具')}</div>}
              {agentTools && agentTools.length > 0 && (
                <div className="mcp-list" style={{ maxHeight: 280, overflowY: 'auto', paddingRight: 4 }}>
                  {agentTools.map((tool) => {
                    const disabled = (draft.agentDisabledTools ?? []).includes(tool.name)
                    const explicitlyEnabled = (draft.agentEnabledTools ?? []).includes(tool.name)
                    const enabled = tool.defaultEnabled ? !disabled : explicitlyEnabled
                    const promptValue = (draft.agentToolPrompts ?? {})[tool.name] ?? ''
                    const expanded = !!expandedTools[tool.name]
                    return (
                      <div key={tool.name} className="mcp-item">
                        <div className="mcp-line">
                          <input
                            type="checkbox"
                            checked={enabled}
                            aria-label={`${tool.label} ${t('启用')}`}
                            onChange={(e) => toggleAgentTool(tool.name, e.target.checked, tool.defaultEnabled)}
                          />
                          <b>{tool.label}</b>
                          <span className="tag" title={tool.name}>
                            {tool.name}
                          </span>
                          <span
                            className={['tag', RISK_TAG_CLASS[tool.risk]].filter(Boolean).join(' ')}
                            title={`${t('风险')}：${t(RISK_LABEL[tool.risk])}`}
                          >
                            {t(RISK_LABEL[tool.risk])}
                          </span>
                          {!tool.defaultEnabled && (
                            <span className="tag bn" title={t('默认关闭，需手动启用')}>
                              {t('需手动启用')}
                            </span>
                          )}
                          <span className="sp" />
                          <span className="dim tiny-text">{enabled ? t('启用') : t('已停用')}</span>
                          <button
                            type="button"
                            className="btn tiny"
                            aria-expanded={expanded}
                            onClick={() => setExpandedTools((current) => ({ ...current, [tool.name]: !current[tool.name] }))}
                          >
                            {expanded ? t('收起') : t('详情')}
                          </button>
                        </div>
                        {expanded && (
                          <div style={{ marginTop: 6 }}>
                            <div className="dim tiny-text" style={{ lineHeight: 1.5 }}>
                              {tool.description}
                            </div>
                            <div className="kv" style={{ alignItems: 'flex-start', paddingTop: 6 }}>
                              <span>{t('工具说明')}</span>
                              <textarea
                                aria-label={`${tool.label} ${t('工具说明')}`}
                                value={promptValue}
                                placeholder={tool.promptLine}
                                rows={2}
                                spellCheck={false}
                                style={{
                                  flex: 1,
                                  maxWidth: 'none',
                                  minHeight: 46,
                                  resize: 'vertical',
                                  fontFamily: 'var(--mono)',
                                  fontSize: 11.5
                                }}
                                onChange={(e) => setAgentToolPrompt(tool.name, e.target.value)}
                              />
                            </div>
                            <div className="row wrap" style={{ marginTop: 6, alignItems: 'center' }}>
                              <button
                                type="button"
                                className="btn tiny"
                                disabled={promptValue === ''}
                                title={t('清空自定义说明，恢复内置默认')}
                                onClick={() => setAgentToolPrompt(tool.name, '')}
                              >
                                {t('恢复默认')}
                              </button>
                              <span className="dim tiny-text" style={{ flex: 1 }}>
                                {promptValue ? t('留空即恢复默认') : `${t('默认')}：${tool.promptLine}`}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}

          {tab === 'api' && (
            <>
              <div className="dim tiny-text" style={{ marginBottom: 8 }}>
                {t('OpenAI 兼容 /v1/chat/completions，Ollama 兼容 /api/chat')}
              </div>

              <h4>{t('运行状态')}</h4>
              <div className="kv">
                <span>{t('状态')}</span>
                <span>
                  <span className={`tag ${apiState?.running ? 'tq' : apiState ? 'bn' : ''}`}>
                    {apiState ? (apiState.running ? t('运行中') : t('已停止')) : t('读取中…')}
                  </span>
                  {apiState?.running && (
                    <span className="dim tiny-text">
                      {' · '}
                      {t('端口')} {apiState.port} · {apiState.lan ? t('局域网') : t('仅本机')}
                    </span>
                  )}
                </span>
              </div>
              <div className="path-row" style={{ marginTop: 6 }}>
                <span>Base URL（OpenAI）</span>
                <div className="path-field">
                  <input
                    readOnly
                    value={openaiBase}
                    aria-label={t('OpenAI Base URL')}
                    title={t('OpenAI 兼容接口的 Base URL（/v1/chat/completions）')}
                  />
                  <button
                    type="button"
                    className="btn tiny"
                    title={t('复制到剪贴板')}
                    onClick={() => void copyToClipboard('openai', openaiBase)}
                  >
                    {copied === 'openai' ? t('已复制') : t('复制')}
                  </button>
                </div>
              </div>
              {apiState?.running && (
                <div className="path-row" style={{ marginTop: 6 }}>
                  <span>Base URL（Ollama）</span>
                  <div className="path-field">
                    <input
                      readOnly
                      value={ollamaBase}
                      aria-label={t('Ollama Base URL')}
                      title={t('Ollama 客户端使用该地址（/api/chat）')}
                    />
                    <button
                      type="button"
                      className="btn tiny"
                      title={t('复制到剪贴板')}
                      onClick={() => void copyToClipboard('ollama', ollamaBase)}
                    >
                      {copied === 'ollama' ? t('已复制') : t('复制')}
                    </button>
                  </div>
                </div>
              )}
              <div className="dim tiny-text" style={{ marginTop: 6 }}>
                {apiState?.running
                  ? t('以上为实际监听地址；局域网访问需允许局域网并设置 API Key。')
                  : t('当前为配置预览，保存并启动局域网 API 后显示实际监听地址。')}
              </div>
              {apiError && (
                <div className="status" role="alert" style={{ color: 'var(--rose)' }}>
                  {apiError}
                </div>
              )}
              {copyError && (
                <div className="status" role="alert" style={{ color: 'var(--rose)' }}>
                  {copyError}
                </div>
              )}
              {apiState?.lastError && (
                <div className="status" role="alert" style={{ color: 'var(--rose)' }}>
                  {t('最近错误')}：{apiState.lastError}
                </div>
              )}

              <h4>{t('服务配置')}</h4>
              <div className="kv">
                <span>{t('随应用启动')}</span>
                <Switch
                  label={t('随应用启动')}
                  checked={draft.apiEnabled}
                  onChange={(v) => set('apiEnabled', v)}
                />
              </div>
              <div className="row wrap" style={{ marginTop: 8, gap: 8 }}>
                <button
                  type="button"
                  className={`btn tiny${apiState?.running ? '' : ' primary'}`}
                  disabled={apiBusy}
                  onClick={() => void toggleApi(!apiState?.running)}
                >
                  {apiBusy ? t('处理中…') : apiState?.running ? t('停止服务') : t('启动服务')}
                </button>
                <span className="dim tiny-text">
                  {apiState?.running
                    ? t('服务运行中；修改端口或密钥需重启服务生效。')
                    : t('点击启动即在当前会话立即生效，无需保存设置。')}
                </span>
              </div>
              {apiToggleError && (
                <div className="status" role="alert" style={{ color: 'var(--rose)' }}>
                  {apiToggleError}
                </div>
              )}
              <div className="kv">
                <span>{t('端口')}</span>
                <input type="number" value={draft.apiPort} min={1024} max={65535} onChange={(e) => set('apiPort', parseInt(e.target.value, 10) || 8686)} />
              </div>
              <div className="kv">
                <span>{t('允许局域网访问')}</span>
                <Switch
                  label={t('允许局域网访问')}
                  checked={draft.apiAllowLan}
                  onChange={(v) => set('apiAllowLan', v)}
                />
              </div>
              <div className="kv">
                <span>API Key</span>
                <input value={draft.apiKey} placeholder="sk-..." onChange={(e) => set('apiKey', e.target.value)} />
              </div>
              <div className="kv">
                <span>{t('下载源')}</span>
                <select value={draft.modelSource} onChange={(e) => set('modelSource', e.target.value as AppSettings['modelSource'])}>
                  <option value="auto">{t('自动（多源）')}</option>
                  <option value="modelscope">{t('魔搭 ModelScope')}</option>
                  <option value="hf-mirror">hf-mirror</option>
                  <option value="huggingface">HuggingFace</option>
                </select>
              </div>
              <div className="kv">
                <span>GitHub {t('镜像')}</span>
                <input value={draft.githubMirror} onChange={(e) => set('githubMirror', e.target.value)} />
              </div>
            </>
          )}

          {tab === 'mcp' && <McpPanel />}

          {tab === 'bitnet' && (
            <>
              <div className="dim tiny-text" style={{ marginBottom: 8 }}>
                {t('微软官方 BitNet（i2_s）需要 bitnet.cpp，只能源码构建（硬性要求 clang ≥ 18）')}
              </div>
              <div className="row wrap" style={{ marginTop: 0 }}>
                <button className="btn tiny" onClick={() => void window.tern.bitnet.detect().then(setChecks)}>
                  {t('检查工具链')}
                </button>
                <button
                  className="btn tiny primary"
                  disabled={build?.phase === 'building' || build?.phase === 'cloning' || build?.phase === 'deps'}
                  onClick={() => void window.tern.bitnet.build(draft.modelsDir).catch(() => undefined)}
                >
                  {t('构建 bitnet.cpp')}
                </button>
                {(build?.phase === 'building' || build?.phase === 'cloning' || build?.phase === 'deps') && (
                  <button className="btn tiny" onClick={() => void window.tern.bitnet.cancel()}>
                    {t('取消')}
                  </button>
                )}
              </div>
              {bitnetServer && (
                <div className="status" style={{ color: 'var(--ok)' }}>
                  {t('已构建')}：{bitnetServer}
                </div>
              )}
              {checks && (
                <div className="checks">
                  {checks.map((c) => (
                    <div key={c.name} className="check-line">
                      <span className={c.ok ? 'ok' : 'bad'}>{c.ok ? '✓' : '✗'}</span>
                      <span>{c.name}</span>
                      <span className="dim tiny-text">{c.detail}</span>
                    </div>
                  ))}
                  {checks.some((c) => !c.ok) && (
                    <div className="dim tiny-text" style={{ marginTop: 4 }}>
                      {checks
                        .filter((c) => !c.ok && c.fix)
                        .map((c) => `${c.name}：${c.fix}`)
                        .join('；')}
                    </div>
                  )}
                </div>
              )}
              {build && build.log.length > 0 && (
                <pre className="log" style={{ maxHeight: 140, marginTop: 8 }}>
                  {build.log.slice(-10).join('\n')}
                </pre>
              )}
            </>
          )}

          <h4>{t('关于')}</h4>
          <div className="kv">
            <span>TERN · 本地 AI</span>
            <span className="dim">v0.1.0 · Apache-2.0</span>
          </div>
          {gpuStats?.available && (
            <>
              <div className="kv">
                <span>GPU</span>
                <span>
                  {gpuStats.name} · {gpuStats.utilizationPct}% · {gpuStats.temperatureC}°C
                </span>
              </div>
              <div className="kv">
                <span>{t('显存')}</span>
                <span>
                  {gpuStats.vramUsedMB} / {gpuStats.vramTotalMB} MB
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="modal-foot">
        {saveError && <div className="status" role="alert" style={{ marginRight: 'auto', color: 'var(--rose)' }}>{saveError}</div>}
        <button className="btn" onClick={cancel}>
          {t('取消')}
        </button>
        <button
          className="btn primary"
          disabled={saving}
          aria-busy={saving}
          onClick={() => void save()}
        >
          {saving ? t('保存中…') : t('保存')}
        </button>
      </div>
    </Modal>
  )
}
