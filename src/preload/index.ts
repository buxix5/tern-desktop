import { contextBridge, ipcRenderer } from 'electron'

const api = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch: Record<string, unknown>) => ipcRenderer.invoke('settings:update', patch)
  },
  storage: {
    info: () => ipcRenderer.invoke('storage:info'),
    openData: () => ipcRenderer.invoke('storage:open-data')
  },
  engine: {
    installed: () => ipcRenderer.invoke('engine:installed'),
    installedList: () => ipcRenderer.invoke('engine:list'),
    releases: (refresh?: boolean) => ipcRenderer.invoke('engine:releases', refresh),
    installRelease: (opts: { provider: 'stock' | 'prism'; tag: string; backend: 'cuda' | 'vulkan' | 'cpu' }) =>
      ipcRenderer.invoke('engine:install-release', opts),
    install: () => ipcRenderer.invoke('engine:install'),
    installCancel: () => ipcRenderer.invoke('engine:install-cancel'),
    onInstallStatus: (fn: (s: string) => void) => {
      const l = (_e: unknown, s: string): void => fn(s)
      ipcRenderer.on('engine:install-status', l)
      return () => ipcRenderer.removeListener('engine:install-status', l)
    },
    onInstallProgress: (fn: (p: { received: number; total: number }) => void) => {
      const l = (_e: unknown, p: { received: number; total: number }): void => fn(p)
      ipcRenderer.on('engine:install-progress', l)
      return () => ipcRenderer.removeListener('engine:install-progress', l)
    },
    state: () => ipcRenderer.invoke('engine:state'),
    load: (opts: { modelPath: string; backend: string; contextLength?: number; gpuLayers?: number }) =>
      ipcRenderer.invoke('engine:load', opts),
    stop: () => ipcRenderer.invoke('engine:stop'),
    onState: (fn: (s: unknown) => void) => {
      const l = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on('engine:state', l)
      return () => ipcRenderer.removeListener('engine:state', l)
    }
  },
  models: {
    list: () => ipcRenderer.invoke('models:list'),
    download: (opts: { url: string; fileName?: string }) => ipcRenderer.invoke('models:download', opts),
    downloadFiles: (opts: unknown) => ipcRenderer.invoke('models:download-files', opts),
    marketSearch: (opts: unknown) => ipcRenderer.invoke('models:market-search', opts),
    marketDetail: (source: string, id: string) => ipcRenderer.invoke('models:market-detail', source, id),
    import: (srcPath: string) => ipcRenderer.invoke('models:import', srcPath),
    remove: (modelPath: string) => ipcRenderer.invoke('models:delete', modelPath),
    projectors: () => ipcRenderer.invoke('models:projectors'),
    loras: () => ipcRenderer.invoke('models:loras'),
    autoMmproj: (modelPath: string) => ipcRenderer.invoke('models:auto-mmproj', modelPath),
    mounts: (modelPath: string) => ipcRenderer.invoke('models:mounts', modelPath),
    setMounts: (modelPath: string, mounts: { mmproj?: string; loras?: { path: string; scale: number }[] }) =>
      ipcRenderer.invoke('models:set-mounts', modelPath, mounts),
    openFolder: () => ipcRenderer.invoke('models:open-folder'),
    onImportProgress: (fn: (p: { name: string; copied: number; total: number }) => void) => {
      const l = (_e: unknown, p: { name: string; copied: number; total: number }): void => fn(p)
      ipcRenderer.on('models:import-progress', l)
      return () => ipcRenderer.removeListener('models:import-progress', l)
    },
    onDownloadStatus: (fn: (s: string) => void) => {
      const l = (_e: unknown, s: string): void => fn(s)
      ipcRenderer.on('model:download-status', l)
      return () => ipcRenderer.removeListener('model:download-status', l)
    },
    onDownloadProgress: (fn: (p: { file: string; received: number; total: number }) => void) => {
      const l = (_e: unknown, p: { file: string; received: number; total: number }): void => fn(p)
      ipcRenderer.on('model:download-progress', l)
      return () => ipcRenderer.removeListener('model:download-progress', l)
    }
  },
  downloads: {
    cancel: (id: string) => ipcRenderer.invoke('download:cancel', id),
    pause: (id: string) => ipcRenderer.invoke('download:pause', id),
    resume: (id: string) => ipcRenderer.invoke('download:resume', id),
    onProgress: (fn: (p: unknown) => void) => {
      const l = (_e: unknown, p: unknown): void => fn(p)
      ipcRenderer.on('download:progress', l)
      return () => ipcRenderer.removeListener('download:progress', l)
    }
  },
  dialog: {
    pickDirectory: () => ipcRenderer.invoke('dialog:pick-directory'),
    pickGguf: () => ipcRenderer.invoke('dialog:pick-gguf'),
    pickImages: () => ipcRenderer.invoke('dialog:pick-images'),
    pickFile: (opts: { filters: { name: string; extensions: string[] }[] }) =>
      ipcRenderer.invoke('dialog:pick-file', opts)
  },
  gpu: {
    info: () => ipcRenderer.invoke('gpu:info'),
    onStats: (fn: (s: unknown) => void) => {
      const l = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on('gpu:stats', l)
      return () => ipcRenderer.removeListener('gpu:stats', l)
    }
  },
  quick: {
    begin: () => ipcRenderer.invoke('quick:begin'),
    end: (id: string) => ipcRenderer.invoke('quick:end', id),
    hide: () => ipcRenderer.invoke('quick:hide'),
    copy: (text: string) => ipcRenderer.invoke('quick:copy', text)
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url)
  },
  file: {
    imageDataUrl: (p: string) => ipcRenderer.invoke('file:image-dataurl', p)
  },
  bitnet: {
    detect: () => ipcRenderer.invoke('bitnet:detect'),
    state: () => ipcRenderer.invoke('bitnet:state'),
    server: () => ipcRenderer.invoke('bitnet:server'),
    build: (modelDir: string) => ipcRenderer.invoke('bitnet:build', modelDir),
    cancel: () => ipcRenderer.invoke('bitnet:cancel'),
    onState: (fn: (s: unknown) => void) => {
      const l = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on('bitnet:state', l)
      return () => ipcRenderer.removeListener('bitnet:state', l)
    }
  },
  img: {
    models: () => ipcRenderer.invoke('img:models'),
    catalog: () => ipcRenderer.invoke('img:catalog'),
    check: (input: unknown) => ipcRenderer.invoke('img:check', input),
    loras: () => ipcRenderer.invoke('img:loras'),
    importLora: () => ipcRenderer.invoke('img:import-lora'),
    adoptLoras: () => ipcRenderer.invoke('img:adopt-loras'),
    openLoraFolder: () => ipcRenderer.invoke('img:open-lora-folder'),
    installed: () => ipcRenderer.invoke('img:installed'),
    state: () => ipcRenderer.invoke('img:state'),
    generate: (opts: unknown) => ipcRenderer.invoke('img:generate', opts),
    stop: () => ipcRenderer.invoke('img:stop'),
    list: () => ipcRenderer.invoke('img:list'),
    openFolder: () => ipcRenderer.invoke('img:open-folder'),
    onState: (fn: (s: unknown) => void) => {
      const l = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on('img:state', l)
      return () => ipcRenderer.removeListener('img:state', l)
    }
  },
  translate: {
    langs: () => ipcRenderer.invoke('translate:langs'),
    run: (opts: { text: string; target: string; source?: string }) => ipcRenderer.invoke('translate:run', opts),
    onDelta: (fn: (d: string) => void) => {
      const l = (_e: unknown, d: string): void => fn(d)
      ipcRenderer.on('translate:delta', l)
      return () => ipcRenderer.removeListener('translate:delta', l)
    }
  },
  agent: {
    undo: () => ipcRenderer.invoke('agent:undo'),
    openWorkspace: () => ipcRenderer.invoke('agent:open-workspace'),
    tools: () => ipcRenderer.invoke('agent:tools')
  },
  mcp: {
    state: () => ipcRenderer.invoke('mcp:state'),
    upsert: (cfg: unknown) => ipcRenderer.invoke('mcp:upsert', cfg),
    remove: (id: string) => ipcRenderer.invoke('mcp:remove', id),
    connect: (id: string) => ipcRenderer.invoke('mcp:connect', id),
    disconnect: (id: string) => ipcRenderer.invoke('mcp:disconnect', id),
    call: (id: string, tool: string, args: Record<string, unknown>) =>
      ipcRenderer.invoke('mcp:call', id, tool, args),
    onStatus: (fn: (list: unknown) => void) => {
      const l = (_e: unknown, list: unknown): void => fn(list)
      ipcRenderer.on('mcp:status', l)
      return () => ipcRenderer.removeListener('mcp:status', l)
    }
  },
  char: {
    list: () => ipcRenderer.invoke('char:list'),
    import: () => ipcRenderer.invoke('char:import'),
    remove: (id: string) => ipcRenderer.invoke('char:remove', id),
    export: (id: string) => ipcRenderer.invoke('char:export', id)
  },
  kb: {
    list: () => ipcRenderer.invoke('kb:list'),
    hasIndex: () => ipcRenderer.invoke('kb:has-index'),
    pickAdd: () => ipcRenderer.invoke('kb:pick-add'),
    addText: (name: string, content: string) => ipcRenderer.invoke('kb:add-text', name, content),
    remove: (id: string) => ipcRenderer.invoke('kb:remove', id),
    index: () => ipcRenderer.invoke('kb:index'),
    embedState: () => ipcRenderer.invoke('kb:embed-state'),
    onEmbedState: (fn: (s: unknown) => void) => {
      const l = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on('kb:embed-state', l)
      return () => ipcRenderer.removeListener('kb:embed-state', l)
    },
    onIndexProgress: (fn: (p: { done: number; total: number; docName: string }) => void) => {
      const l = (_e: unknown, p: { done: number; total: number; docName: string }): void => fn(p)
      ipcRenderer.on('kb:index-progress', l)
      return () => ipcRenderer.removeListener('kb:index-progress', l)
    }
  },
  api: {
    start: () => ipcRenderer.invoke('api:start'),
    stop: () => ipcRenderer.invoke('api:stop'),
    state: () => ipcRenderer.invoke('api:state'),
    onState: (fn: (s: unknown) => void) => {
      const l = (_e: unknown, s: unknown): void => fn(s)
      ipcRenderer.on('api:state', l)
      return () => ipcRenderer.removeListener('api:state', l)
    }
  },
  conv: {
    list: () => ipcRenderer.invoke('conv:list'),
    load: (id: string) => ipcRenderer.invoke('conv:load', id),
    create: (opts?: { title?: string; modelFile?: string; systemPrompt?: string }) =>
      ipcRenderer.invoke('conv:create', opts),
    rename: (id: string, title: string) => ipcRenderer.invoke('conv:rename', id, title),
    pin: (id: string, pinned: boolean) => ipcRenderer.invoke('conv:pin', id, pinned),
    remove: (id: string) => ipcRenderer.invoke('conv:remove', id),
    restore: (id: string) => ipcRenderer.invoke('conv:restore', id),
    trash: () => ipcRenderer.invoke('conv:trash'),
    search: (q: string) => ipcRenderer.invoke('conv:search', q),
    save: (c: unknown) => ipcRenderer.invoke('conv:save', c)
  },
  chat: {
    send: (opts: {
      conversationId: string
      text: string
      regenerateOf?: string
      temperature?: number
      topP?: number
      maxTokens?: number
      enableThinking?: boolean
      agentMode?: boolean
      webSearch?: boolean
      images?: string[]
    }) => ipcRenderer.invoke('chat:send', opts),
    stop: () => ipcRenderer.invoke('chat:stop'),
    busy: () => ipcRenderer.invoke('chat:busy'),
    onEvent: (fn: (e: unknown) => void) => {
      const l = (_e: unknown, ev: unknown): void => fn(ev)
      ipcRenderer.on('chat:event', l)
      return () => ipcRenderer.removeListener('chat:event', l)
    }
  }
}

contextBridge.exposeInMainWorld('tern', api)

export type TernApi = typeof api
