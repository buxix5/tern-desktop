/**
 * 主进程 / 预加载 / 渲染端 共用的纯类型定义。
 * 只放类型，不放任何运行时代码（不 import electron / node 模块）。
 */

/** LoRA 适配器（挂在某个基座模型上） */
export interface LoraEntry {
  path: string
  scale: number
}

/** MCP 服务配置 */
export interface McpServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'http'
  /** stdio：可执行命令；http：URL */
  command?: string
  args?: string
  url?: string
  /** HTTP 自定义头，形如 `Authorization: Bearer xxx`，每行一个 */
  headers?: string
  enabled: boolean
}

export interface McpToolInfo {
  name: string
  description?: string
}

export interface McpServerStatus {
  id: string
  state: 'idle' | 'connecting' | 'ready' | 'error'
  tools: McpToolInfo[]
  error?: string
}

export interface AppSettings {
  /** 主题：玻璃深/浅 · 简约黑/白 · 跟随系统 */
  theme: 'dark' | 'light' | 'minimal-black' | 'minimal-white' | 'system'
  /** 会话侧栏是否收起 */
  sidebarCollapsed: boolean
  /** 界面语言（M0 仅占位，M1 接 i18next） */
  language: 'zh-CN' | 'zh-TW' | 'en' | 'ja' | 'de' | 'es' | 'hi'
  /** GitHub 加速镜像（引擎包、bitnet.cpp 等 GitHub 资产走这里） */
  githubMirror: string
  /** 模型下载源：auto | modelscope | hf-mirror | huggingface */
  modelSource: 'auto' | 'modelscope' | 'hf-mirror' | 'huggingface'
  /** 引擎可执行文件根目录 */
  engineDir: string
  /** 模型存放目录 */
  modelsDir: string
  /** 使用的 llama.cpp 发行 tag（null = 自动取最新） */
  llamaTag: string | null
  /** 推理后端：auto | cuda | vulkan | cpu */
  backend: 'auto' | 'cuda' | 'vulkan' | 'cpu'
  /** 默认上下文长度 */
  contextLength: number
  /** KV 缓存精度：f16 质量优先；q8_0 省显存、适合长上下文 */
  kvCacheType: 'f16' | 'q8_0'
  /** GPU offload 层数：0=CPU，99=全部 */
  gpuLayers: number
  /** 空闲自动卸载分钟数（0 = 不卸载） */
  idleUnloadMinutes: number
  /** 温度采样默认值 */
  temperature: number
  topP: number
  maxTokens: number
  /** 虚拟上下文：预算、旧消息检索、旧图片淘汰（默认开启） */
  virtualContext: boolean
  /** 旧消息检索条数（0=关闭） */
  virtualContextTopK: number
  /** 保留最近多少条带图消息的原图 */
  virtualContextImages: number
  /** 自动滚动摘要（仅 contextLength≥8192 时触发） */
  autoSummary: boolean
  /** 局域网 API 是否随应用启动 */
  apiEnabled: boolean
  apiPort: number
  /** 允许局域网访问（必须设置 API Key） */
  apiAllowLan: boolean
  apiKey: string
  /** bitnet.cpp 构建出的 llama-server.exe 路径（null = 未构建） */
  bitnetServerPath: string | null
  /** 智能体模式（工具调用） */
  agentMode: boolean
  /** 联网搜索：普通对话中也允许模型搜索网页 */
  webSearch: boolean
  /** 智能体最大步数 */
  agentMaxSteps: number
  /** 被关闭的内置工具名 */
  agentDisabledTools: string[]
  /** 显式启用的默认关闭工具（如 run_command / generate_image / clipboard） */
  agentEnabledTools: string[]
  /** run_command 不逐条弹窗确认（危险，默认 false） */
  agentShellAutoApprove: boolean
  /** 自定义内置工具说明（键=工具名） */
  agentToolPrompts: Record<string, string>
  /** 每个基座模型挂载的 LoRA（键=模型绝对路径） */
  loraByModel: Record<string, LoraEntry[]>
  /** 每个基座模型指定的 mmproj（键=模型绝对路径，值=mmproj 路径） */
  mmprojByModel: Record<string, string>
  /** MCP 服务列表 */
  mcpServers: McpServerConfig[]
  /** 生图表单记忆（模型、组件、LoRA、尺寸…） */
  imageGen?: ImageGenPrefs
}

export interface ApiState {
  running: boolean
  port: number
  url: string
  lan: boolean
  requests: number
  lastError: string | null
}

export interface GpuInfo {
  vendor: 'nvidia' | 'other'
  name: string
  vramMB: number
  driver: string
}

export interface BackendChoice {
  /** llama.cpp 资产命名里的后端段 */
  backend: 'cuda' | 'vulkan' | 'cpu'
  /** CUDA 版本偏好（cudart 资产也要对应） */
  cudaVariant?: string
  gpu: GpuInfo | null
  note: string
}

export interface GpuStats {
  available: boolean
  name?: string
  vramUsedMB?: number
  vramTotalMB?: number
  utilizationPct?: number
  temperatureC?: number
  ts: number
}

export type EngineStatus = 'idle' | 'starting' | 'loading' | 'ready' | 'error'

export interface EngineState {
  status: EngineStatus
  /** llama-server 监听端口（ready/loading 时有值） */
  port: number | null
  modelFile: string | null
  modelPath: string | null
  ngl: number
  backend: string
  note: string
  error: string | null
  /** 已加载视觉投影器（mmproj） */
  vision: boolean
  /** 已挂载的 LoRA 文件名 */
  loras: string[]
  /** 最近的原生日志（排错用） */
  logTail: string[]
}

export interface ModelEntry {
  name: string
  path: string
  sizeBytes: number
  ternary: boolean
  /** 量化标签，如 Q4_K_M / TQ1_0 / TQ2_0 / BitNet */
  quant: string
  architecture: string
  moe: boolean
}

export interface LlamaInstall {
  tag: string
  dir: string
  serverPath: string
  backend: string
  backendNote: string
  /** 引擎分支：官方 llama.cpp 或 PrismML 三值格式分支 */
  provider?: 'stock' | 'prism'
  /** 对应的 llama.cpp 构建号，用于格式兼容判断 */
  build?: number
  /** 该引擎支持的额外量化格式 */
  formats?: string[]
}

export interface EngineReleaseAsset {
  backend: 'cuda' | 'vulkan' | 'cpu'
  filename: string
  url: string
  size: number
}

export interface EngineRelease {
  provider: 'stock' | 'prism'
  tag: string
  build: number
  name: string
  publishedAt: string
  assets: EngineReleaseAsset[]
}

export type MarketSource = 'modelscope' | 'huggingface' | 'hf-mirror'
export type MarketSourceChoice = 'auto' | MarketSource
export type MarketSort = 'hot' | 'latest'

export interface ModelMarketItem {
  id: string
  name: string
  author: string
  source: MarketSource
  downloads: number
  likes: number
  updatedAt: string
  createdAt: string
  tags: string[]
  description?: string
  sizeBytes?: number
}

export interface ModelMarketFilePart {
  name: string
  path: string
  size: number
  url: string
}

export interface ModelMarketFile {
  name: string
  path: string
  quant: string
  size: number
  url: string
  /** 分片模型的全部文件（按序号排列） */
  parts: ModelMarketFilePart[]
  kind: 'model' | 'mmproj'
}

export interface ModelMarketDetail extends ModelMarketItem {
  files: ModelMarketFile[]
  mmproj: ModelMarketFile[]
  htmlUrl: string
}

export interface MarketSearchOptions {
  source: MarketSourceChoice
  query: string
  sort: MarketSort
  page?: number
}

export interface ModelDownloadFile {
  url: string
  name: string
  size?: number
}

export interface ModelDownloadFilesOptions {
  files: ModelDownloadFile[]
  source?: MarketSourceChoice
}

export interface AgentToolInfo {
  name: string
  label: string
  description: string
  promptLine: string
  risk: 'safe' | 'read' | 'write' | 'network' | 'memory' | 'exec'
  defaultEnabled: boolean
}

export interface DownloadProgress {
  id: string
  label: string
  url: string
  destPath: string
  received: number
  total: number
  speedBps: number
  done: boolean
  error?: string
  /** 本次是否从 .part 续传 */
  resumed: boolean
  /** 模型下载任务组 id（一次 download / download-files 调用）；取消/暂停/恢复按它寻址 */
  groupId?: string
  /** 已暂停（.part 已保留，可继续） */
  paused?: boolean
}

/** model:download-progress 通道载荷（模型下载任务） */
export interface ModelDownloadProgressPayload {
  /** 任务组 id */
  group: string
  /** 当前文件名（渲染端条目 id = model-<file>） */
  file: string
  received: number
  total: number
  done?: boolean
  paused?: boolean
  cancelled?: boolean
  error?: string
}

// ---- 会话与聊天（与主进程 conversationStore/chatService 对齐） ----

export interface MessageStats {
  promptTokens?: number
  generatedTokens?: number
  prefillMs?: number
  generateMs?: number
  tokensPerSecond?: number
  /** 虚拟上下文：本次输入估算 token / 预算 */
  contextTokens?: number
  contextBudget?: number
  /** 被裁掉/被检索的历史消息数 */
  contextDropped?: number
  contextRetrieved?: number
  /** 提取式要点条数 */
  contextFacts?: number
  /** 本轮使用的摘要 token 数 */
  contextSummaryTokens?: number
  /** 被省略的旧图片数 */
  contextImagesEvicted?: number
}

export interface AgentStep {
  id: string
  /** 工具名（或「格式错误」） */
  tool: string
  args: string
  result?: string
  status: 'running' | 'ok' | 'error'
  title?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  createdAt: number
  thinking?: string
  modelName?: string
  stats?: MessageStats
  interrupted?: boolean
  error?: string
  versions?: { content: string; thinking?: string; createdAt: number }[]
  /** 智能体步骤卡片 */
  agentSteps?: AgentStep[]
  /** 附带的图片（data URL，仅用户消息） */
  images?: string[]
  activeVersion?: number
  edited?: boolean
}

export interface Conversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  pinned?: boolean
  titled?: boolean
  modelFile?: string
  messages: ChatMessage[]
  systemPrompt?: string
  /** 绑定角色卡 id（发送时拼进系统提示） */
  characterId?: string
}

export interface ConversationSummary {
  id: string
  title: string
  updatedAt: number
  pinned?: boolean
  messageCount: number
}

/** 会话的滚动摘要（派生数据，单独文件存储） */
export interface ConversationContext {
  version: number
  summary: string
  updatedAt: number
  /** 摘要覆盖到的最后一条消息 id（含） */
  coversUntilMessageId: string
  summaryTokens: number
}

export type ChatEvent =
  | { type: 'start'; conversationId: string; messageId: string }
  | { type: 'step'; step: AgentStep }
  | { type: 'thinking'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; message: ChatMessage; conversation: Conversation }
  | { type: 'error'; message: string }
  | { type: 'stopped'; message: ChatMessage; conversation: Conversation }

export interface KbChunk {
  text: string
}

export interface KbDoc {
  id: string
  name: string
  sizeBytes: number
  addedAt: number
  chunks: KbChunk[]
  indexed: boolean
}

export interface EmbedState {
  status: 'stopped' | 'starting' | 'ready' | 'error'
  modelFile: string | null
  port: number | null
  error: string | null
  dim: number
}

export interface LoreEntry {
  keys: string[]
  content: string
  enabled?: boolean
  constant?: boolean
}

export interface CharacterCard {
  id: string
  name: string
  description: string
  personality: string
  scenario: string
  firstMes: string
  alternateGreetings: string[]
  mesExample: string
  systemPrompt: string
  postHistoryInstructions: string
  creatorNotes?: string
  tags: string[]
  lore: LoreEntry[]
  raw: unknown
  sourceName?: string
  importedAt: number
}

export interface ImageGenState {
  status: 'idle' | 'running' | 'error'
  progress: number
  step: number
  totalSteps: number
  prompt: string
  outputPath: string | null
  previewPath: string | null
  error: string | null
}

export interface SdLoraInfo {
  name: string
  file: string
  path: string
  sizeBytes: number
  /** 底模（safetensors 元数据 / GGUF 架构），用于与当前模型比对 */
  base?: string
}

export interface ImageGenOptions {
  modelPath: string
  prompt: string
  negative?: string
  width?: number
  height?: number
  steps?: number
  cfgScale?: number
  seed?: number
  sampler?: string
  /** 把模型文件当作扩散模型加载（--diffusion-model），用于 Flux / Qwen-Image 等分离模型 */
  diffusionMode?: boolean
  /** 分离模型组件 */
  vaePath?: string
  clipLPath?: string
  clipGPath?: string
  t5xxlPath?: string
  llmPath?: string
  llmVisionPath?: string
  /** 生图前卸载文本模型，生完自动装回（释放显存） */
  releaseTextModel?: boolean
  initImagePath?: string
  strength?: number
  refImagePath?: string
  loras?: { name: string; scale: number }[]
}

/** 生图模型可挂的独立组件（对应 sd-cli 的 --vae / --clip_l / --clip_g / --t5xxl / --llm / --llm_vision） */
export type SdComponent = 'vae' | 'clipL' | 'clipG' | 't5xxl' | 'llm' | 'llmVision'

export type SdModelFamily = 'sd15' | 'sdxl' | 'sd3' | 'flux' | 'qwen-image' | 'z-image' | 'other'

export interface SdModelInfo {
  path: string
  name: string
  format: 'gguf' | 'safetensors' | 'ckpt'
  family: SdModelFamily
  /** 家族里的小版本（Qwen-Image 的 1 / 2.1），决定文本编码器该用哪一代 */
  variant: string
  /** 文件名带 kontext / edit：编辑版模型，支持参考图 */
  edit: boolean
  /** 文件里打包好的组件 */
  bundled: SdComponent[]
  /** 只有扩散权重（没带 VAE / 文本编码器），必须外挂组件 */
  diffusionOnly: boolean
  /** 是否成功读了权重表（ckpt 是 pickle，读不了，无法预检） */
  inspectable: boolean
  /** int8 / int4 等量化权重（safetensors 里带 weight_scale） */
  quantized: boolean
  latentChannels: number | null
  /** UNet 输入 9 通道 = 局部重绘模型，必须给参考图 */
  inpainting: boolean
  /** 结构信息（块数 / 隐藏维度 / 文本输入维度），用于判断组件是否匹配 */
  blocks: number | null
  hidden: number | null
  textDim: number | null
  sizeBytes: number
}

/** 模型目录里可以当组件用的文件 */
export interface SdComponentFile {
  path: string
  name: string
  /** 能充当的组件（一个文件可能同时带 VAE + 编码器） */
  roles: SdComponent[]
  /** VAE 的 latent 通道数（未知为 null） */
  latentChannels: number | null
  /** GGUF 的架构名（qwen2vl / qwen3vl / qwen3…） */
  arch: string
  /** GGUF 词向量维度 */
  embeddingLength: number
  sizeBytes: number
}

export type SdIssueCode =
  | 'engine_missing'
  | 'need_diffusion_mode'
  | 'diffusion_mode_mismatch'
  | 'missing_component'
  | 'optional_component'
  | 'component_file_missing'
  | 'vae_channels_mismatch'
  | 'llm_dim_mismatch'
  | 'llm_arch_mismatch'
  | 'ref_needs_vision'
  | 'ref_needs_edit_model'
  | 'ref_unsupported'
  | 'inpaint_needs_image'
  | 'size_mismatch'
  | 'cfg_mismatch'
  | 'lora_base_mismatch'
  | 'lora_missing'
  | 'vram_over'
  | 'ram_over'
  | 'unknown_family'

/** 生成前自检发现的一条问题；文案由渲染端按 code 翻译 */
export interface SdIssue {
  code: SdIssueCode
  /** true = 会直接失败，阻止生成；false = 提醒 */
  blocking: boolean
  component?: SdComponent
  /** 相关的文件名 / LoRA 名 */
  name?: string
  /** 期望值 */
  expect?: string
  /** 实际值 */
  actual?: string
}

export interface SdCheckResult {
  blockers: SdIssue[]
  warnings: SdIssue[]
}

/** 生成前自检的输入（与生图表单一致） */
export interface SdCheckInput {
  modelPath: string
  /** 按扩散模型加载（--diffusion-model） */
  diffusionMode?: boolean
  components?: Partial<Record<SdComponent, string>>
  refImagePath?: string
  initImagePath?: string
  width: number
  height: number
  cfgScale: number
  loras?: { name: string; scale: number }[]
  vramMB?: number | null
  ramMB?: number
}

/** 生图表单的持久化设置（随选随存，下次打开自动恢复） */
export interface ImageGenPrefs {
  modelPath?: string
  diffusionMode?: boolean
  components?: Partial<Record<SdComponent, string>>
  /** 每个模型各自记住的组件（键=模型路径），切换模型不会串用 */
  componentsByModel?: Record<string, Partial<Record<SdComponent, string>>>
  width?: number
  height?: number
  steps?: number
  cfgScale?: number
  negative?: string
  refMode?: 'img2img' | 'ref'
  strength?: number
  releaseTextModel?: boolean
  loras?: { name: string; scale: number }[]
  seed?: number
}

export interface SdCatalog {
  models: SdModelInfo[]
  components: SdComponentFile[]
  engineInstalled: boolean
  /** sd-cli.exe 应放的目录 */
  engineDir: string
  modelsDir: string
  /** 模型目录里没放进 loras/ 的 LoRA */
  strayLoras: string[]
  vramMB: number | null
  ramMB: number
}

export interface ToolCheck {
  name: string
  ok: boolean
  detail: string
  fix?: string
}

export interface BuildState {
  phase: 'idle' | 'checking' | 'cloning' | 'deps' | 'building' | 'done' | 'error'
  message: string
  log: string[]
  serverPath: string | null
  error: string | null
}
