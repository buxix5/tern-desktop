/**
 * 生图模型 / 组件识别。
 *
 * 只读 GGUF 头或 safetensors 的 JSON 头（不读权重），判断：
 *  - 家族（SD1.5 / SDXL / SD3 / FLUX / Qwen-Image / Z-Image…）与小版本
 *  - 文件里是否自带 VAE / 文本编码器（自带就不用再选组件）
 *  - 量化方式、latent 通道数、文本输入维度、块数（用于判断组件是否匹配）
 *  - 单独一个文件能当什么组件用（--vae / --clip_l / --clip_g / --t5xxl / --llm / --llm_vision）
 *
 * 结果按「路径 + mtime + 大小」缓存，列表页反复切换模型不会重复读盘。
 */
import * as fs from 'fs'
import * as path from 'path'
import type {
  SdCheckInput,
  SdCheckResult,
  SdComponent,
  SdComponentFile,
  SdIssue,
  SdModelFamily,
  SdModelInfo
} from '../../shared/types'
import { SD_COMPONENT_LABEL, SD_COMPONENTS, SD_FAMILIES, sdLatentChannels } from '../../shared/sdFamilies'
import { scanGgufSafe } from './ggufScanner'

/** 读文件头得到的原始证据 */
export interface SdFileInspect {
  format: 'gguf' | 'safetensors' | 'ckpt'
  arch: string
  /** 归一化的张量种类（`transformer_blocks.N`、`first_stage_model.decoder`…） */
  kinds: Set<string>
  /** 关键张量形状 */
  shapes: Record<string, number[]>
  /** 每个块前缀的最大序号 */
  blockMax: Record<string, number>
  /** GGUF 词向量维度 */
  embeddingLength: number
  /** GGUF 量化标签（F16/BF16/Q4_K_M…） */
  quantLabel: string
  /** 量化权重（GGUF 非 F16/BF16/F32，或 safetensors 带 weight_scale / I8） */
  quantized: boolean
  /** LoRA / 视觉投影器 */
  adapter: boolean
  projector: boolean
  /** 看起来是扩散模型 */
  diffusion: boolean
  /** 标题里打包了 VAE / 文本编码器 */
  vae: boolean
  textEncoder: boolean
  /** 头部元数据（safetensors 的 __metadata__，LoRA 的 ss_base_model_version 在这） */
  metadata: Record<string, unknown>
}

const SAFETENSORS_LIMIT = 32 * 1024 * 1024

/** 只读 safetensors 的 JSON 头：键名、关键形状与元数据。 */
export function readSafetensorsHeader(file: string): {
  keys: string[]
  shapes: Record<string, number[]>
  metadata: Record<string, unknown>
  quantized: boolean
} | null {
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(8)
    if (fs.readSync(fd, head, 0, 8, 0) < 8) return null
    const len = Number(head.readBigUInt64LE(0))
    if (!len || len > SAFETENSORS_LIMIT) return null
    const buf = Buffer.alloc(len)
    if (fs.readSync(fd, buf, 0, len, 8) < len) return null
    const json = JSON.parse(buf.toString('utf8')) as Record<string, Record<string, unknown> | unknown>
    const keys: string[] = []
    const shapes: Record<string, number[]> = {}
    let quantized = false
    for (const [k, v] of Object.entries(json)) {
      if (k === '__metadata__') continue
      keys.push(k)
      const t = v as { shape?: unknown; dtype?: unknown }
      if (/\.weight_scale$/i.test(k) || t.dtype === 'I8' || t.dtype === 'U8') quantized = true
      if (Array.isArray(t.shape) && SHAPE_TENSOR.test(k)) shapes[k] = t.shape.map(Number)
    }
    const metadata = (json.__metadata__ as Record<string, unknown>) ?? {}
    return { keys, shapes, metadata, quantized }
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 忽略 */
      }
    }
  }
}

/** 需要记形状的张量（去掉可选前缀后的尾部） */
const SHAPE_TENSOR =
  /(^|\.)(img_in|txt_in)(\.(in_layer|out_layer))?\.weight$|(^|\.)(input_blocks\.0\.0|conv_in)\.weight$|(^|\.)(decoder\.conv_in|decoder\.conv_out|encoder\.conv_in|encoder\.conv_out|decoder\.conv1|encoder\.conv1)\.weight$|(^|\.)(post_quant_conv|quant_conv)\.weight$|(^|\.)(x_embedder|patch_embedding)\.weight$|(^|\.)layers\.0\.self_attn\.(q_proj|q)\.weight$|(^|\.)blocks\.0\.attn\.(to_q|q)\.weight$/i

/** 张量名 → 种类（与 ggufScanner 的归一化规则一致） */
function kindOf(name: string): string {
  let s = name
  for (const p of ['model.diffusion_model.', 'diffusion_model.', 'model.']) {
    if (s.startsWith(p)) {
      s = s.slice(p.length)
      break
    }
  }
  const dot = s.indexOf('.')
  const head = dot < 0 ? s : s.slice(0, dot)
  if (dot < 0) return head
  const rest = s.slice(dot + 1)
  const dot2 = rest.indexOf('.')
  const second = dot2 < 0 ? rest : rest.slice(0, dot2)
  if (second === 'weight' || second === 'bias') return head
  return `${head}.${/^\d+$/.test(second) ? 'N' : second}`
}

const cache = new Map<string, { stamp: string; inspect: SdFileInspect | null }>()

function stampOf(file: string): string {
  const st = fs.statSync(file)
  return `${st.size}:${st.mtimeMs}`
}

/** 读取一个文件的头部证据（带缓存；ckpt 是 pickle，返回 ckpt 占位） */
export function inspectSdFile(file: string): SdFileInspect | null {
  const ext = path.extname(file).toLowerCase()
  let stamp = ''
  try {
    stamp = stampOf(file)
  } catch {
    return null
  }
  const hit = cache.get(file)
  if (hit && hit.stamp === stamp) return hit.inspect

  let inspect: SdFileInspect | null = null
  if (ext === '.ckpt' || ext === '.pt' || ext === '.bin' || ext === '.pth') {
    inspect = {
      format: 'ckpt',
      arch: '',
      kinds: new Set(),
      shapes: {},
      blockMax: {},
      embeddingLength: 0,
      quantLabel: '',
      quantized: false,
      adapter: false,
      projector: false,
      diffusion: false,
      vae: false,
      textEncoder: false,
      metadata: {}
    }
  } else if (ext === '.gguf') {
    const g = scanGgufSafe(file)
    inspect = {
      format: 'gguf',
      arch: g.architecture,
      kinds: new Set(g.tensorKinds),
      shapes: g.shapes,
      blockMax: g.blockMax,
      embeddingLength: g.embeddingLength,
      quantLabel: g.quantLabel,
      quantized: !!g.quantLabel && !/^(F16|BF16|F32)$/i.test(g.quantLabel),
      adapter: g.adapter,
      projector: g.projector,
      diffusion: g.diffusion,
      vae: g.vae,
      textEncoder: g.textEncoder,
      metadata: {}
    }
  } else if (ext === '.safetensors') {
    const h = readSafetensorsHeader(file)
    if (h) {
      const kinds = new Set<string>()
      const blockMax: Record<string, number> = {}
      for (const k of h.keys) {
        if (kinds.size < 400) kinds.add(kindOf(k))
        // 块序号：取第一个数字段（model.diffusion_model.input_blocks.3.0 → input_blocks）
        const m = /(?:^|\.)([^.]+)\.(\d+)\./.exec(k)
        if (m && (blockMax[m[1]] ?? -1) < Number(m[2])) blockMax[m[1]] = Number(m[2])
      }
      const keyList = h.keys
      inspect = {
        format: 'safetensors',
        arch: '',
        kinds,
        shapes: h.shapes,
        blockMax,
        embeddingLength: 0,
        quantLabel: '',
        quantized: h.quantized,
        adapter: keyList.some((k) => /lora_down|lora_up|lora_A|lora_B|lora\.(?:down|up)|lokr_|hada_/i.test(k)),
        projector: false,
        diffusion: keyList.some((k) =>
          /diffusion_model|first_stage_model|cond_stage_model|double_blocks|single_blocks|joint_blocks|input_blocks|output_blocks|down_blocks|up_blocks|mid_block|time_embed|img_in\.weight|txt_in\.weight/i.test(
            k
          )
        ),
        vae: keyList.some((k) => /first_stage_model|(^|\.)vae[._]/i.test(k)),
        textEncoder: keyList.some((k) =>
          /cond_stage_model|text_encoder|text_encoders|(^|\.)(clip_l|clip_g|t5xxl|llm)[._]/i.test(k)
        ),
        metadata: h.metadata
      }
    }
  }
  cache.set(file, { stamp, inspect })
  return inspect
}

function hasKind(inspect: SdFileInspect, prefix: string): boolean {
  for (const k of inspect.kinds) {
    if (k === prefix || k.startsWith(`${prefix}.`)) return true
  }
  return false
}

/** 4/5 维卷积权重里的输入通道数（GGUF 是 [kW,kH,(T),in,out]，safetensors 是 [out,in,(T),kW,kH]） */
function convChannels(shape: number[]): number | null {
  if (shape.length === 4) {
    if (shape[0] === 3 && shape[1] === 3) return shape[2]
    if (shape[2] === 3 && shape[3] === 3) return shape[1]
    return null
  }
  if (shape.length === 5) {
    if (shape[0] === 3 && shape[1] === 3) return shape[3]
    if (shape[3] === 3 && shape[4] === 3) return shape[1]
  }
  return null
}

function firstShape(inspect: SdFileInspect, suffixes: string[]): number[] | null {
  for (const [k, v] of Object.entries(inspect.shapes)) {
    if (suffixes.some((s) => k === s || k.endsWith(`.${s}`))) return v
  }
  return null
}

/** 从文件名猜家族（只作内容识别的兜底） */
export function sdFamilyFromName(name: string): SdModelFamily | null {
  if (/qwen[-_ ]?image/i.test(name)) return 'qwen-image'
  if (/z[-_ ]?image/i.test(name)) return 'z-image'
  if (/flux[-_. ]?2/i.test(name)) return 'flux'
  if (/flux|kontext/i.test(name)) return 'flux'
  if (/sd[-_ ]?3|stable[-_ ]?diffusion[-_ ]?3/i.test(name)) return 'sd3'
  if (/sdxl|sd[-_ ]?xl|stable[-_ ]?diffusion[-_ ]?xl|illustrious|pony|noobai/i.test(name)) return 'sdxl'
  if (/stable[-_ ]?diffusion|sd[-_ ]?1|sd15|dreamshaper|realistic[-_ ]?vision|juggernaut/i.test(name)) return 'sd15'
  return null
}

function detectFamily(name: string, inspect: SdFileInspect): { family: SdModelFamily; variant: string } {
  const kinds = inspect.kinds
  const arch = inspect.arch.toLowerCase()
  const blocks = inspect.blockMax
  const hidden = (() => {
    const imgIn = firstShape(inspect, ['img_in.weight'])
    if (imgIn && imgIn.length === 2) return imgIn[0]
    const x = firstShape(inspect, ['x_embedder.weight', 'patch_embedding.weight'])
    if (x && x.length === 2) return x[1] ?? x[0]
    return null
  })()
  const qwen = hasKind(inspect, 'txt_in') && (hasKind(inspect, 'img_in') || hasKind(inspect, 'transformer_blocks'))
  if (qwen) {
    const v21 =
      /qwen_image_2_1/i.test(arch) ||
      [...kinds].some((k) => k.startsWith('qwen_image_2_1')) ||
      /qwen[-_ ]?image[-_ ]?2[._-]?1/i.test(name) ||
      ((blocks.transformer_blocks ?? 0) >= 30 && (hidden ?? 0) >= 4096)
    return { family: 'qwen-image', variant: v21 ? '2.1' : '1' }
  }
  if (/flux2|flux[-_. ]?2/i.test(arch) || /flux2_klein/i.test(arch) || hasKind(inspect, 'flux2')) {
    return { family: 'flux', variant: '2' }
  }
  if (hasKind(inspect, 'double_blocks') || hasKind(inspect, 'single_blocks') || /flux/.test(arch)) {
    return { family: 'flux', variant: /flux[-_. ]?2/i.test(name) ? '2' : '1' }
  }
  if (hasKind(inspect, 'joint_blocks') || /sd3|mmdit/i.test(arch)) return { family: 'sd3', variant: '' }
  if (hasKind(inspect, 'noise_refiner') || hasKind(inspect, 'context_refiner') || /z[-_]?image/i.test(arch)) {
    return { family: 'z-image', variant: '' }
  }
  if (
    hasKind(inspect, 'input_blocks') ||
    hasKind(inspect, 'down_blocks') ||
    hasKind(inspect, 'mid_block') ||
    /stable[-_]?diffusion|sdxl|sd1|sd2/.test(arch)
  ) {
    const sdxl =
      hasKind(inspect, 'label_emb') ||
      hasKind(inspect, 'add_embedding') ||
      hasKind(inspect, 'text_encoder_2') ||
      /sdxl|sd[-_]?xl/i.test(name)
    return { family: sdxl ? 'sdxl' : 'sd15', variant: '' }
  }
  const byName = sdFamilyFromName(name)
  return byName ? { family: byName, variant: '' } : { family: 'other', variant: '' }
}

/** 标题里打包了哪些组件（sd.cpp 的完整检查点命名） */
function detectBundled(inspect: SdFileInspect, family: SdModelFamily): SdComponent[] {
  const out: SdComponent[] = []
  const add = (c: SdComponent): void => {
    if (!out.includes(c)) out.push(c)
  }
  if (inspect.vae || hasKind(inspect, 'first_stage_model') || hasKind(inspect, 'vae.decoder')) add('vae')
  // SD1.x/SD2.x：cond_stage_model.transformer；SDXL：cond_stage_model.1（第二路）
  if (
    hasKind(inspect, 'cond_stage_model.transformer') ||
    hasKind(inspect, 'text_encoder.text_model') ||
    hasKind(inspect, 'text_encoders.clip_l') ||
    hasKind(inspect, 'conditioner.embedders')
  ) {
    add('clipL')
  }
  if (
    hasKind(inspect, 'cond_stage_model.N') ||
    hasKind(inspect, 'cond_stage_model.transformer_2') ||
    hasKind(inspect, 'text_encoder_2.text_model') ||
    hasKind(inspect, 'text_encoders.clip_g') ||
    (family === 'sdxl' && hasKind(inspect, 'conditioner.embedders'))
  ) {
    add('clipG')
  }
  if (hasKind(inspect, 'text_encoders.t5xxl') || hasKind(inspect, 't5xxl')) add('t5xxl')
  if (hasKind(inspect, 'text_encoders.llm') || hasKind(inspect, 'text_encoders.qwen')) add('llm')
  return out
}

function latentFromModel(inspect: SdFileInspect, family: SdModelFamily, variant: string): number | null {
  const conv = firstShape(inspect, [
    'input_blocks.0.0.weight',
    'conv_in.weight',
    'decoder.conv1.weight',
    'decoder.conv_in.weight'
  ])
  const c = conv ? convChannels(conv) : null
  if (c) return c
  const imgIn = firstShape(inspect, ['img_in.weight'])
  // DiT 的 img_in 形状 [hidden, latent × patch²]；Qwen-Image 2.1 用 patch=1 + 64 通道 VAE
  if (imgIn && imgIn.length === 2) {
    if (family === 'qwen-image' && variant === '2.1') return imgIn[1]
    const v = imgIn[1] / 4
    if ([4, 8, 16, 32].includes(v)) return v
  }
  return null
}

function textDimOf(inspect: SdFileInspect, hidden: number | null): number | null {
  const t = firstShape(inspect, ['txt_in.in_layer.weight', 'txt_in.weight'])
  if (!t || t.length !== 2) return null
  if (hidden && (t[0] === hidden || t[1] === hidden)) return t[0] === hidden ? t[1] : t[0]
  return t[1] || null
}

/** 判断一个文件是不是生图模型；不是则返回 null */
export function sdModelInfo(file: string): SdModelInfo | null {
  const inspect = inspectSdFile(file)
  const name = path.basename(file)
  const ext = path.extname(file).toLowerCase()
  const format: SdModelInfo['format'] = ext === '.gguf' ? 'gguf' : ext === '.safetensors' ? 'safetensors' : 'ckpt'
  if (!inspect) return null
  if (inspect.adapter) return null
  if (inspect.projector) return null
  if (format === 'ckpt') {
    // ckpt 读不了头，只能靠文件名
    const family = sdFamilyFromName(name)
    if (!family) return null
    return {
      path: file,
      name,
      format,
      family,
      variant: /qwen[-_ ]?image[-_ ]?2[._-]?1/i.test(name) ? '2.1' : '',
      edit: /kontext|edit|fill|inpaint|klein/i.test(name),
      bundled: [],
      diffusionOnly: false,
      inspectable: false,
      quantized: false,
      latentChannels: null,
      inpainting: false,
      blocks: null,
      hidden: null,
      textDim: null,
      sizeBytes: fs.statSync(file).size
    }
  }
  const { family, variant } = detectFamily(name, inspect)
  if (family === 'other' && !inspect.diffusion && !sdFamilyFromName(name)) return null
  const bundled = detectBundled(inspect, family)
  const latentChannels = latentFromModel(inspect, family, variant)
  const imgIn = firstShape(inspect, ['img_in.weight'])
  const hidden = imgIn && imgIn.length === 2 ? imgIn[0] : null
  const blocks =
    inspect.blockMax.transformer_blocks != null
      ? inspect.blockMax.transformer_blocks + 1
      : inspect.blockMax.joint_blocks != null
        ? inspect.blockMax.joint_blocks + 1
        : inspect.blockMax.double_blocks != null
          ? inspect.blockMax.double_blocks + 1
          : inspect.blockMax.input_blocks != null
            ? inspect.blockMax.input_blocks + 1
            : null
  const quantized = inspect.quantized
  return {
    path: file,
    name,
    format,
    family,
    variant,
    edit: /kontext|edit|fill|inpaint|klein|layered/i.test(name) || hasKind(inspect, 'qwen_image_layered'),
    bundled,
    diffusionOnly: !bundled.some((c) => c === 'clipL' || c === 'clipG' || c === 't5xxl' || c === 'llm'),
    inspectable: true,
    quantized,
    latentChannels,
    inpainting: latentChannels === 9 || latentChannels === 5,
    blocks,
    hidden,
    textDim: textDimOf(inspect, hidden),
    sizeBytes: fs.statSync(file).size
  }
}

/** 判断一个文件能当什么组件；什么都不是则返回 null */
export function sdComponentInfo(file: string): SdComponentFile | null {
  const inspect = inspectSdFile(file)
  if (!inspect) return null
  const name = path.basename(file)
  if (inspect.adapter) return null
  const roles: SdComponent[] = []
  const add = (c: SdComponent): void => {
    if (!roles.includes(c)) roles.push(c)
  }
  const kinds = inspect.kinds
  const isDiffusion =
    inspect.diffusion ||
    hasKind(inspect, 'double_blocks') ||
    hasKind(inspect, 'joint_blocks') ||
    hasKind(inspect, 'transformer_blocks') ||
    hasKind(inspect, 'noise_refiner')
  const vaeShape = firstShape(inspect, [
    'decoder.conv_in.weight',
    'encoder.conv_out.weight',
    'decoder.conv1.weight',
    'encoder.conv1.weight'
  ])
  const latentChannels = vaeShape ? convChannels(vaeShape) : null
  const looksVae =
    !isDiffusion &&
    (inspect.vae ||
      latentChannels != null ||
      hasKind(inspect, 'vae.decoder') ||
      /(^|[-_.])vae([-_.]|$)/i.test(name))
  if (looksVae) add('vae')

  const textModel = hasKind(inspect, 'text_model.encoder') || hasKind(inspect, 'text_model')
  const t5 = hasKind(inspect, 'encoder.block') || hasKind(inspect, 'shared')
  const llmArch = /qwen|llama|mistral|gemma|deepseek|phi|internlm|glm/i.test(inspect.arch)
  const llmName = /qwen|mistral|llm|text[-_]?encoder|umt5|t5|clip[-_]?[lg]?/i.test(name)
  const vision = inspect.projector || hasKind(inspect, 'visual') || hasKind(inspect, 'v.blk') || hasKind(inspect, 'mm')

  if (!isDiffusion && !looksVae) {
    if (/clip[-_]?l\b/i.test(name) || (textModel && inspect.embeddingLength === 768)) add('clipL')
    if (/clip[-_]?g\b/i.test(name) || (textModel && inspect.embeddingLength === 1280)) add('clipG')
    if (textModel && !roles.includes('clipL') && !roles.includes('clipG')) add('clipL')
    if (/t5|umt5/i.test(name) || t5) add('t5xxl')
    // Qwen2.5-VL / Qwen3-VL / Mistral 等：sd.cpp 用 --llm 挂载
    if (llmArch && !inspect.projector && (llmName || /vl/i.test(name) || /qwen|mistral/i.test(inspect.arch))) add('llm')
    if (inspect.projector || vision) add('llmVision')
  }
  if (roles.length === 0) return null
  return {
    path: file,
    name,
    roles,
    latentChannels,
    arch: inspect.arch,
    embeddingLength: inspect.embeddingLength,
    sizeBytes: fs.statSync(file).size
  }
}

// ---------------- 生成前自检 ----------------

function issue(
  code: SdIssue['code'],
  blocking: boolean,
  extra: Partial<SdIssue> = {}
): SdIssue {
  return { code, blocking, ...extra }
}

function sameFamily(a: SdModelFamily, b: SdModelFamily): boolean {
  return a === b
}

export interface SdCheckDeps {
  /** 已安装 sd-cli.exe */
  engineInstalled: boolean
  /** 可选的模型信息（已缓存时传入，避免重复读盘） */
  model?: SdModelInfo | null
  components?: Record<string, SdComponentFile | null>
  loras?: { name: string; base?: string; sizeBytes: number }[]
  vramMB?: number | null
  ramMB?: number
}

/** 生成前自检：返回会失败的问题（blockers）与提醒（warnings）。 */
export function checkSdInput(input: SdCheckInput, deps: SdCheckDeps): SdCheckResult {
  const blockers: SdIssue[] = []
  const warnings: SdIssue[] = []
  const push = (i: SdIssue): void => {
    ;(i.blocking ? blockers : warnings).push(i)
  }
  if (!deps.engineInstalled) push(issue('engine_missing', true))

  const info = deps.model
  const sel = input.components ?? {}
  const has = (c: SdComponent): boolean => !!sel[c]
  const component = (c: SdComponent): SdComponentFile | null | undefined => deps.components?.[c]

  if (info) {
    const profile = SD_FAMILIES[info.family]
    if (!info.inspectable) {
      push(issue('unknown_family', false, { name: info.name }))
    } else if (info.diffusionOnly) {
      if (!input.diffusionMode) push(issue('need_diffusion_mode', false, { name: info.name }))
      if (profile) {
        for (const c of ['vae' as SdComponent, ...profile.textEncoders]) {
          if (!info.bundled.includes(c) && !has(c)) push(issue('missing_component', true, { component: c }))
        }
        for (const c of profile.optional) {
          // 视觉编码器只在参考图/编辑时才需要，平时不提示
          if (c === 'llmVision' && !input.refImagePath) continue
          if (!info.bundled.includes(c) && !has(c)) push(issue('optional_component', false, { component: c }))
        }
      } else {
        // 家族不认识，但纯扩散权重必然要外挂 VAE + 文本编码器
        const bundledText = info.bundled.some((c) => c === 'clipL' || c === 'clipG' || c === 't5xxl' || c === 'llm')
        const anyText = SD_COMPONENTS.some((c) => c !== 'vae' && c !== 'llmVision' && has(c))
        if (!has('vae') && !info.bundled.includes('vae')) push(issue('missing_component', true, { component: 'vae' }))
        if (!anyText && !bundledText) push(issue('missing_component', true, { component: 'llm' }))
        push(issue('unknown_family', false, { name: info.name }))
      }
    } else if (input.diffusionMode) {
      // 完整检查点却按 --diffusion-model 加载：多半是选错了
      push(issue('diffusion_mode_mismatch', false, { name: info.name }))
    } else if (profile) {
      // 完整模型：内置组件识别不全只提醒，不阻止（检查点里可能用了我们没覆盖的命名）
      for (const c of ['vae' as SdComponent, ...profile.textEncoders]) {
        if (!info.bundled.includes(c) && !has(c)) push(issue('missing_component', false, { component: c }))
      }
    }

    // 选了的组件文件是否存在
    for (const c of SD_COMPONENTS) {
      const p = sel[c]
      if (!p) continue
      if (!fs.existsSync(p)) push(issue('component_file_missing', true, { component: c, name: path.basename(p) }))
    }

    // VAE latent 通道 / 文本维度匹配
    const vae = component('vae')
    const expected = sdLatentChannels(info.family, info.variant) ?? info.latentChannels
    if (vae?.latentChannels && expected && vae.latentChannels !== expected) {
      push(
        issue('vae_channels_mismatch', true, {
          name: vae.name,
          expect: String(expected),
          actual: String(vae.latentChannels)
        })
      )
    }
    const llm = component('llm')
    if (llm?.embeddingLength && info.textDim && llm.embeddingLength !== info.textDim) {
      push(
        issue('llm_dim_mismatch', false, {
          name: llm.name,
          expect: String(info.textDim),
          actual: String(llm.embeddingLength)
        })
      )
    }
    // Qwen-Image 的文本编码器必须是 Qwen-VL（带视觉/DeepStack），纯文本 LLM 不行
    if (
      info.family === 'qwen-image' &&
      llm?.arch &&
      !/qwen.*vl|vl.*qwen/i.test(llm.arch) &&
      !llm.roles.includes('llmVision')
    ) {
      push(issue('llm_arch_mismatch', false, { name: llm.name, expect: 'Qwen-VL', actual: llm.arch }))
    }

    // 参考图
    if (input.refImagePath) {
      const ref = profile?.ref ?? 'no'
      const llmHasVision =
        !!llm?.roles.includes('llmVision') ||
        !!component('llmVision')?.roles.includes('llmVision') ||
        info.bundled.includes('llm')
      if (ref === 'vision' && !llmHasVision) {
        push(issue('ref_needs_vision', info.family === 'qwen-image', { component: 'llmVision' }))
      } else if (ref === 'edit' && !info.edit) {
        push(issue('ref_needs_edit_model', false, { name: info.name }))
      } else if (ref === 'no') {
        push(issue('ref_unsupported', false, { name: info.name }))
      }
    }
    if (info.inpainting && !input.initImagePath && !input.refImagePath) {
      push(issue('inpaint_needs_image', false, { name: info.name }))
    }

    // 尺寸 / CFG 建议
    const maxSide = Math.max(input.width, input.height)
    const minSide = Math.min(input.width, input.height)
    if (info.family === 'sd15' && maxSide > 832) push(issue('size_mismatch', false, { expect: '<=768' }))
    if (info.family === 'sdxl' && minSide < 768) push(issue('size_mismatch', false, { expect: '>=768' }))
    if ((info.family === 'flux' || info.family === 'qwen-image' || info.family === 'sd3') && maxSide < 768) {
      push(issue('size_mismatch', false, { expect: '>=1024' }))
    }
    if (info.family === 'flux' && input.cfgScale > 1.5) push(issue('cfg_mismatch', false, { expect: '1', actual: String(input.cfgScale) }))
  }

  // LoRA：文件在不在、底模是否匹配
  const loras = deps.loras ?? []
  for (const l of input.loras ?? []) {
    const found = loras.find((x) => x.name === l.name)
    if (!found) {
      push(issue('lora_missing', true, { name: l.name }))
      continue
    }
    const baseFamily = found.base ? sdFamilyFromName(found.base) : null
    if (info && baseFamily && !sameFamily(baseFamily, info.family)) {
      push(issue('lora_base_mismatch', false, { name: l.name, expect: info.family, actual: baseFamily }))
    }
  }

  // 显存 / 内存粗估（模型 + 组件 + LoRA，再留 20% 给计算图）
  if (info) {
    let bytes = info.sizeBytes
    for (const p of Object.values(sel)) {
      if (!p) continue
      try {
        bytes += fs.statSync(p).size
      } catch {
        /* 不存在已单独提示 */
      }
    }
    for (const l of input.loras ?? []) bytes += loras.find((x) => x.name === l.name)?.sizeBytes ?? 0
    const needMB = Math.round((bytes / 1024 / 1024) * 1.2)
    if (deps.vramMB && needMB > deps.vramMB * 1.02) {
      push(issue('vram_over', false, { expect: String(deps.vramMB), actual: String(needMB) }))
    } else if (!deps.vramMB && deps.ramMB && needMB > deps.ramMB * 0.85) {
      push(issue('ram_over', false, { expect: String(deps.ramMB), actual: String(needMB) }))
    }
  }

  return { blockers, warnings }
}

/** 主进程兜底文案（渲染端按 code 自行翻译；这里给智能体工具/日志用） */
export function describeSdIssueZh(i: SdIssue): string {
  const c = i.component ? SD_COMPONENT_LABEL[i.component] : ''
  switch (i.code) {
    case 'engine_missing':
      return '尚未安装生图引擎（stable-diffusion.cpp），请把 sd-cli.exe 放到 engines/sd 目录'
    case 'need_diffusion_mode':
      return `${i.name ?? '该模型'} 只有扩散权重，将按 --diffusion-model 方式加载`
    case 'diffusion_mode_mismatch':
      return `${i.name ?? '该文件'} 是完整模型，建议把加载方式改回「完整模型（-m）」`
    case 'missing_component':
      return `缺少 ${c || '必需组件'}：请在「高级组件」里选择`
    case 'optional_component':
      return `可选组件未选择：${c || ''}（不影响出图，选了效果更好）`
    case 'component_file_missing':
      return `${c || '组件'} 文件不存在：${i.name ?? ''}`
    case 'vae_channels_mismatch':
      return `VAE 通道数不匹配（需要 ${i.expect}，所选 ${i.actual}）：${i.name ?? ''}`
    case 'llm_dim_mismatch':
      return `文本编码器维度不匹配（模型需要 ${i.expect}，所选 ${i.actual}）：${i.name ?? ''}`
    case 'llm_arch_mismatch':
      return `文本编码器架构可能不匹配（需要 ${i.expect}，所选 ${i.actual}）：${i.name ?? ''}`
    case 'ref_needs_vision':
      return '参考图模式需要视觉编码器（--llm_vision），或使用自带视觉的合并编码器'
    case 'ref_needs_edit_model':
      return `${i.name ?? '当前模型'} 不是编辑版模型，可能忽略参考图；请改用图生图，或换 Kontext / 编辑版模型`
    case 'ref_unsupported':
      return `${i.name ?? '该模型'} 不支持参考图（-r），请改用图生图（重绘）`
    case 'inpaint_needs_image':
      return '这是局部重绘模型，需要上传参考图和蒙版；当前不支持蒙版，建议换普通模型'
    case 'size_mismatch':
      return `当前尺寸不适合该模型（建议 ${i.expect}）`
    case 'cfg_mismatch':
      return `该模型建议 CFG ${i.expect}（当前 ${i.actual}）`
    case 'lora_base_mismatch':
      return `LoRA「${i.name}」的底模是 ${i.actual}，与当前模型（${i.expect}）不匹配`
    case 'lora_missing':
      return `LoRA 不存在：${i.name}`
    case 'vram_over':
      return `预计需要约 ${i.actual} MB 显存，超过可用 ${i.expect} MB；可勾选「生图前卸载文本模型」或降低尺寸`
    case 'ram_over':
      return `预计需要约 ${i.actual} MB 内存，接近本机 ${i.expect} MB；建议降低尺寸或换更小的量化`
    case 'unknown_family':
      return `无法识别模型家族（${i.name ?? ''}），组件需求无法确认；请确认 VAE / 文本编码器与模型配套`
    default:
      return i.code
  }
}
