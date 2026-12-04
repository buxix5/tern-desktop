import type {
  ApiState,
  AppSettings,
  BackendChoice,
  ChatEvent,
  Conversation,
  ConversationSummary,
  DownloadProgress,
  EngineState,
  GpuInfo,
  GpuStats,
  ImageGenState,
  ImageGenOptions,
  SdCatalog,
  SdCheckInput,
  SdCheckResult,
  SdLoraInfo,
  SdModelInfo,
  ToolCheck,
  BuildState,
  CharacterCard,
  KbDoc,
  EmbedState,
  EngineRelease,
  AgentToolInfo,
  LlamaInstall,
  LoraEntry,
  MarketSearchOptions,
  MarketSource,
  McpServerConfig,
  McpServerStatus,
  ModelDownloadFilesOptions,
  ModelDownloadProgressPayload,
  ModelEntry,
  ModelMarketDetail,
  ModelMarketItem
} from '../shared/types'

declare global {
  interface Window {
    tern: {
      settings: {
        get: () => Promise<AppSettings>
        update: (patch: Partial<AppSettings>) => Promise<AppSettings>
      }
      storage: {
        info: () => Promise<{ dataDir: string; appDir: string }>
        openData: () => Promise<void>
      }
      gpu: {
        info: () => Promise<{ gpu: GpuInfo | null; choice: BackendChoice }>
        onStats: (fn: (s: GpuStats) => void) => () => void
      }
      quick: {
        begin: () => Promise<{ id: string; port: number } | null>
        end: (id: string) => Promise<boolean>
        hide: () => Promise<boolean>
        copy: (text: string) => Promise<boolean>
      }
      shell: {
        openExternal: (url: string) => Promise<boolean>
      }
      file: {
        imageDataUrl: (p: string) => Promise<string>
      }
      engine: {
        installed: () => Promise<LlamaInstall | null>
        installedList: () => Promise<LlamaInstall[]>
        releases: (refresh?: boolean) => Promise<EngineRelease[]>
        installRelease: (opts: { provider: 'stock' | 'prism'; tag: string; backend: 'cuda' | 'vulkan' | 'cpu' }) => Promise<LlamaInstall>
        install: () => Promise<LlamaInstall>
        installCancel: () => Promise<void>
        onInstallStatus: (fn: (s: string) => void) => () => void
        onInstallProgress: (fn: (p: { received: number; total: number }) => void) => () => void
        state: () => Promise<EngineState>
        load: (opts: { modelPath: string; backend: string; contextLength?: number; gpuLayers?: number }) => Promise<EngineState>
        stop: () => Promise<void>
        onState: (fn: (s: EngineState) => void) => () => void
      }
      models: {
        list: () => Promise<ModelEntry[]>
        download: (opts: { url: string; fileName?: string }) => Promise<string>
        downloadFiles: (opts: ModelDownloadFilesOptions) => Promise<string[]>
        marketSearch: (opts: MarketSearchOptions) => Promise<ModelMarketItem[]>
        marketDetail: (source: MarketSource, id: string) => Promise<ModelMarketDetail>
        import: (srcPath: string) => Promise<string>
        remove: (modelPath: string) => Promise<boolean>
        projectors: () => Promise<ModelEntry[]>
        loras: () => Promise<ModelEntry[]>
        autoMmproj: (modelPath: string) => Promise<string | null>
        mounts: (modelPath: string) => Promise<{ mmproj: string; loras: LoraEntry[] }>
        setMounts: (
          modelPath: string,
          mounts: { mmproj?: string; loras?: LoraEntry[] }
        ) => Promise<boolean>
        openFolder: () => Promise<boolean>
        onImportProgress: (fn: (p: { name: string; copied: number; total: number }) => void) => () => void
        onDownloadStatus: (fn: (s: string) => void) => () => void
        onDownloadProgress: (fn: (p: ModelDownloadProgressPayload) => void) => () => void
      }
      downloads: {
        cancel: (id: string) => Promise<void>
        pause: (id: string) => Promise<void>
        resume: (id: string) => Promise<void>
        onProgress: (fn: (p: DownloadProgress) => void) => () => void
      }
      dialog: {
        pickDirectory: () => Promise<string | null>
        pickGguf: () => Promise<string | null>
        pickImages: () => Promise<string[]>
        pickFile: (opts: { filters: { name: string; extensions: string[] }[] }) => Promise<string | null>
      }
      bitnet: {
        detect: () => Promise<ToolCheck[]>
        state: () => Promise<BuildState>
        server: () => Promise<string | null>
        build: (modelDir: string) => Promise<string>
        cancel: () => Promise<void>
        onState: (fn: (s: BuildState) => void) => () => void
      }
      img: {
        models: () => Promise<SdModelInfo[]>
        catalog: () => Promise<SdCatalog>
        check: (input: SdCheckInput) => Promise<SdCheckResult>
        loras: () => Promise<SdLoraInfo[]>
        importLora: () => Promise<SdLoraInfo[]>
        adoptLoras: () => Promise<SdLoraInfo[]>
        openLoraFolder: () => Promise<boolean>
        installed: () => Promise<boolean>
        state: () => Promise<ImageGenState>
        generate: (opts: ImageGenOptions) => Promise<string>
        stop: () => Promise<void>
        list: () => Promise<{ name: string; path: string; sizeBytes: number; createdAt: number }[]>
        openFolder: () => Promise<boolean>
        onState: (fn: (s: ImageGenState) => void) => () => void
      }
      translate: {
        langs: () => Promise<{ code: string; label: string }[]>
        run: (opts: { text: string; target: string; source?: string }) => Promise<string>
        onDelta: (fn: (d: string) => void) => () => void
      }
      agent: {
        undo: () => Promise<string>
        openWorkspace: () => Promise<boolean>
        tools: () => Promise<AgentToolInfo[]>
      }
      mcp: {
        state: () => Promise<{ servers: McpServerConfig[]; status: McpServerStatus[] }>
        upsert: (cfg: McpServerConfig) => Promise<boolean>
        remove: (id: string) => Promise<boolean>
        connect: (id: string) => Promise<McpServerStatus>
        disconnect: (id: string) => Promise<void>
        call: (id: string, tool: string, args: Record<string, unknown>) => Promise<string>
        onStatus: (fn: (list: McpServerStatus[]) => void) => () => void
      }
      char: {
        list: () => Promise<CharacterCard[]>
        import: () => Promise<CharacterCard[] | null>
        remove: (id: string) => Promise<void>
        export: (id: string) => Promise<boolean>
      }
      kb: {
        list: () => Promise<KbDoc[]>
        hasIndex: () => Promise<boolean>
        pickAdd: () => Promise<KbDoc[] | null>
        addText: (name: string, content: string) => Promise<KbDoc>
        remove: (id: string) => Promise<void>
        index: () => Promise<{ docs: number; chunks: number }>
        embedState: () => Promise<EmbedState>
        onEmbedState: (fn: (s: EmbedState) => void) => () => void
        onIndexProgress: (fn: (p: { done: number; total: number; docName: string }) => void) => () => void
      }
      api: {
        start: () => Promise<ApiState>
        stop: () => Promise<void>
        state: () => Promise<ApiState>
        onState: (fn: (s: ApiState) => void) => () => void
      }
      conv: {
        list: () => Promise<ConversationSummary[]>
        load: (id: string) => Promise<Conversation | null>
        create: (opts?: { title?: string; modelFile?: string; systemPrompt?: string }) => Promise<Conversation>
        rename: (id: string, title: string) => Promise<Conversation | null>
        pin: (id: string, pinned: boolean) => Promise<Conversation | null>
        remove: (id: string) => Promise<void>
        restore: (id: string) => Promise<Conversation | null>
        trash: () => Promise<ConversationSummary[]>
        search: (q: string) => Promise<ConversationSummary[]>
        save: (c: Conversation) => Promise<Conversation>
      }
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
        }) => Promise<void>
        stop: () => Promise<void>
        busy: () => Promise<boolean>
        onEvent: (fn: (e: ChatEvent) => void) => () => void
      }
    }
  }
}

export {}
