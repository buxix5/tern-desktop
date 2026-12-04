import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import type { AppSettings } from '../../shared/types'

export type { AppSettings }

function defaults(): AppSettings {
  return {
    theme: 'system',
    sidebarCollapsed: false,
    language: 'zh-CN',
    githubMirror: 'https://gh-proxy.com',
    modelSource: 'auto',
    engineDir: path.join(app.getPath('userData'), 'engines'),
    modelsDir: path.join(app.getPath('userData'), 'models'),
    llamaTag: null,
    backend: 'auto',
    contextLength: 8192,
    kvCacheType: 'f16',
    gpuLayers: 99,
    idleUnloadMinutes: 10,
    temperature: 0.7,
    topP: 0.95,
    maxTokens: 2048,
    virtualContext: true,
    virtualContextTopK: 3,
    virtualContextImages: 1,
    autoSummary: true,
    apiEnabled: false,
    apiPort: 8686,
    apiAllowLan: false,
    apiKey: '',
    bitnetServerPath: null,
    agentMode: false,
    webSearch: false,
    agentMaxSteps: 8,
    agentDisabledTools: [],
    /** 默认关闭的工具（生图/命令等）需在这里显式启用 */
    agentEnabledTools: [],
    /** run_command 不再逐条弹窗确认（默认每条都确认） */
    agentShellAutoApprove: false,
    agentToolPrompts: {},
    loraByModel: {},
    mmprojByModel: {},
    mcpServers: [],
    imageGen: {}
  }
}

class SettingsStore {
  private file = ''
  private data: AppSettings = defaults()
  private listeners = new Set<(s: AppSettings) => void>()
  private dataRoot = ''

  init(): void {
    this.dataRoot = path.resolve(app.getPath('userData'))
    // 引擎属于应用自身文件，固定放在数据目录内；模型目录可自定义。
    const engineDir = path.join(this.dataRoot, 'engines')
    this.file = path.join(this.dataRoot, 'settings.json')
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf-8'))
        this.data = { ...defaults(), ...raw, engineDir }
        if (this.data.engineDir !== raw.engineDir) this.save()
      } else {
        this.save() // 首次启动写出默认配置，便于用户/工具查看
      }
    } catch {
      this.data = defaults()
    }
  }

  get(): AppSettings {
    return this.data
  }

  update(patch: Partial<AppSettings>): AppSettings {
    const { engineDir: _ignored, modelsDir, ...safe } = patch
    let nextModelsDir: string | undefined
    if (modelsDir !== undefined) {
      const resolved = typeof modelsDir === 'string' && modelsDir.trim() ? path.resolve(modelsDir.trim()) : ''
      if (!resolved || !path.isAbsolute(modelsDir)) throw new Error('模型目录必须是绝对路径')
      if (resolved === path.parse(resolved).root) throw new Error('不能把磁盘根目录作为模型目录')
      nextModelsDir = resolved
    }
    this.data = {
      ...this.data,
      ...safe,
      ...(nextModelsDir ? { modelsDir: nextModelsDir } : {}),
      engineDir: path.join(this.dataRoot, 'engines')
    }
    this.save()
    for (const l of this.listeners) l(this.data)
    return this.data
  }

  onChange(fn: (s: AppSettings) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf-8')
    } catch (e) {
      console.error('[settings] save failed', e)
    }
  }
}

export const settings = new SettingsStore()
