/**
 * GGUF 头部扫描器（移植自安卓版 `engine/GgufQuant.kt`）。
 *
 * 只读文件头与张量表（不碰张量数据），用于加载前判定：
 *  - 三值量化：TQ1_0(34) / TQ2_0(35) 张量类型；或架构 `bitnet`/`bitnet-b1.58`（微软官方 BitNetForCausalLM）
 *  - 低比特：Q1_0(41) / Q2_0(42)（PrismML Bonsai 系）
 *  - 私有类型：PQ2_0(142) / PTQ1_0(143)（PrismML 分支，主线 ggml 不认识，需明确报错）
 *  - MoE / MTP(NextN) / 视觉投影器
 * 纯 Node（fs 读取 + 小缓冲区），可单测。
 */
import * as fs from 'fs'

/** ggml 张量类型（与 llama.cpp ggml.h 对齐） */
export const GgmlType = {
  F32: 0,
  F16: 1,
  Q4_0: 2,
  Q4_1: 3,
  Q5_0: 6,
  Q5_1: 7,
  Q8_0: 8,
  Q8_1: 9,
  Q2_K: 10,
  Q3_K: 11,
  Q4_K: 12,
  Q5_K: 13,
  Q6_K: 14,
  Q8_K: 15,
  IQ2_XXS: 16,
  IQ2_XS: 17,
  IQ3_XXS: 18,
  IQ1_S: 19,
  IQ4_NL: 20,
  IQ3_S: 21,
  IQ2_S: 22,
  IQ4_XS: 23,
  I8: 24,
  I16: 25,
  I32: 26,
  I64: 27,
  F64: 28,
  IQ1_M: 29,
  BF16: 30,
  TQ1_0: 34,
  TQ2_0: 35,
  IQ4_NL_4_4: 36,
  IQ4_NL_4_8: 37,
  IQ4_NL_8_8: 38,
  MXFP4: 39,
  /** PrismML Bonsai 1-bit（IQ1/TQ 之外的私有 1-bit 格式） */
  Q1_0: 41,
  Q2_0: 42,
  /** PrismML 分支私有类型：主线 ggml 不认识 */
  PQ2_0: 142,
  PTQ1_0: 143
} as const

const TYPE_NAMES: Record<number, string> = {
  2: 'Q4_0',
  3: 'Q4_1',
  6: 'Q5_0',
  7: 'Q5_1',
  8: 'Q8_0',
  10: 'Q2_K',
  11: 'Q3_K',
  12: 'Q4_K',
  13: 'Q5_K',
  14: 'Q6_K',
  15: 'Q8_K',
  16: 'IQ2_XXS',
  17: 'IQ2_XS',
  18: 'IQ3_XXS',
  19: 'IQ1_S',
  20: 'IQ4_NL',
  21: 'IQ3_S',
  22: 'IQ2_S',
  23: 'IQ4_XS',
  29: 'IQ1_M',
  30: 'BF16',
  34: 'TQ1_0',
  35: 'TQ2_0',
  39: 'MXFP4',
  41: 'Q1_0',
  42: 'Q2_0',
  142: 'PQ2_0',
  143: 'PTQ1_0'
}

export interface GgufInfo {
  version: number
  architecture: string
  /** 出现过的张量类型 */
  types: number[]
  /** 张量数量 */
  tensorCount: number
  fileSize: number
  nextnLayers: number
  expertCount: number
  expertUsedCount: number
  /** 三值：TQ1_0/TQ2_0 张量，或 bitnet 架构 */
  ternary: boolean
  /** 三值来源：tq 张量 / bitnet 架构 */
  ternaryKind: 'tq' | 'bitnet' | null
  lowBit: boolean
  /** 主线 ggml 不认识的私有类型 */
  unsupportedTypes: number[]
  /** 需要的引擎分支（PQ2_0/PTQ1_0 只能由 PrismML 分支加载） */
  requiredEngine?: 'stock' | 'prism'
  /** 最低 llama.cpp 构建号（Q2_0 需要 b11556+） */
  minBuild?: number
  moe: boolean
  mtp: boolean
  /** 视觉投影器（mmproj）文件 */
  projector: boolean
  /** LoRA 适配器（general.type=adapter / adapter.type=lora） */
  adapter: boolean
  /** 扩散模型（SD/SDXL/Flux 等，生图用） */
  diffusion: boolean
  /** 扩散模型里是否打包了 VAE（first_stage_model / vae 张量） */
  vae: boolean
  /** 扩散模型里是否打包了文本编码器（cond_stage_model / text_encoder / clip / t5xxl / llm 张量） */
  textEncoder: boolean
  /** 张量名种类（前两段，数字段归一为 N，上限 400）：识别扩散模型家族用 */
  tensorKinds: string[]
  /** 少数关键张量的形状（img_in / txt_in / conv_in 等）：推断 latent 通道与文本维度用 */
  shapes: Record<string, number[]>
  /** 「名.序号.」里每个前缀的最大序号（blk / transformer_blocks / input_blocks…），块数 = 值 + 1 */
  blockMax: Record<string, number>
  /** 词向量维度（<arch>.embedding_length）；LLM 文本编码器与生图模型是否匹配时参考 */
  embeddingLength: number
  /** 人类可读的量化标签，如 "Q4_K_M" 或 "TQ1_0" */
  quantLabel: string
}

/** 张量名 → 种类：去掉 model.diffusion_model 之类的前缀，只留前两段，数字段归一为 N
 *  （`model.diffusion_model.double_blocks.0.img_attn.qkv.weight` → `double_blocks.N`） */
function tensorKind(name: string): string {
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

/** 需要记形状的张量（去掉可选前缀后的尾部） */
const SHAPE_TENSOR =
  /(^|\.)(img_in|txt_in)(\.(in_layer|out_layer))?\.weight$|input_blocks\.0\.0\.weight$|decoder\.conv_in\.weight$|decoder\.conv1\.weight$|encoder\.conv1\.weight$|post_quant_conv\.weight$|encoder\.conv_out\.weight$|layers\.0\.self_attn\.(q_proj|q)\.weight$|^(model\.)?(x_embedder|patch_embedding|patch_embed\.proj)\.weight$|blocks\.0\.attn\.(to_q|q)\.weight$/

const VALUE_TYPE = {
  UINT8: 0,
  INT8: 1,
  UINT16: 2,
  INT16: 3,
  UINT32: 4,
  INT32: 5,
  FLOAT32: 6,
  BOOL: 7,
  STRING: 8,
  ARRAY: 9,
  UINT64: 10,
  INT64: 11,
  FLOAT64: 12
} as const

/** 带位置的文件读取器（只读头部区域） */
class HeaderReader {
  private buf = Buffer.alloc(0)
  private pos = 0
  private fd: number
  private filePos = 0
  private readonly CHUNK = 1 << 20
  /** 已从文件读出的字节数（用于粗略估算头部大小） */
  bytesRead = 0

  constructor(filePath: string) {
    this.fd = fs.openSync(filePath, 'r')
  }

  close(): void {
    try {
      fs.closeSync(this.fd)
    } catch {
      /* 已关闭 */
    }
  }

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return
    // 丢弃已消费部分，避免缓冲区无限增长
    if (this.pos > 0) {
      this.buf = this.buf.subarray(this.pos)
      this.pos = 0
    }
    const need = Math.max(this.CHUNK, n)
    const chunk = Buffer.alloc(need)
    const got = fs.readSync(this.fd, chunk, 0, need, this.filePos)
    this.filePos += got
    this.bytesRead += got
    this.buf = Buffer.concat([this.buf, chunk.subarray(0, got)])
    if (this.buf.length < n) throw new Error('文件提前结束')
  }

  u8(): number {
    this.ensure(1)
    return this.buf[this.pos++]
  }

  u32(): number {
    this.ensure(4)
    const v = this.buf.readUInt32LE(this.pos)
    this.pos += 4
    return v
  }

  i32(): number {
    this.ensure(4)
    const v = this.buf.readInt32LE(this.pos)
    this.pos += 4
    return v
  }

  u64(): number {
    this.ensure(8)
    const v = Number(this.buf.readBigUInt64LE(this.pos))
    this.pos += 8
    return v
  }

  i64(): number {
    this.ensure(8)
    const v = Number(this.buf.readBigInt64LE(this.pos))
    this.pos += 8
    return v
  }

  f32(): number {
    this.ensure(4)
    const v = this.buf.readFloatLE(this.pos)
    this.pos += 4
    return v
  }

  f64(): number {
    this.ensure(8)
    const v = this.buf.readDoubleLE(this.pos)
    this.pos += 8
    return v
  }

  bytes(n: number): Buffer {
    if (n > 64 * 1024 * 1024) throw new Error(`字符串过长：${n}`)
    this.ensure(n)
    const v = this.buf.subarray(this.pos, this.pos + n)
    this.pos += n
    return v
  }

  str(): string {
    const len = this.u64()
    return this.bytes(len).toString('utf8')
  }

  skip(n: number): void {
    // 大跳直接移动文件指针
    if (n > this.CHUNK) {
      const available = this.buf.length - this.pos
      if (n > available) {
        const seek = n - available
        this.pos = this.buf.length
        this.filePos += seek
        this.bytesRead += seek
        return
      }
    }
    let left = n
    while (left > 0) {
      const step = Math.min(left, this.CHUNK)
      this.ensure(step)
      this.pos += step
      left -= step
    }
  }

  /** 读取一个元数据值（类型已读） */
  value(type: number): string | number | boolean | null {
    switch (type) {
      case VALUE_TYPE.UINT8:
        return this.u8()
      case VALUE_TYPE.INT8:
        return (this.u8() << 24) >> 24
      case VALUE_TYPE.UINT16: {
        const v = this.u8() | (this.u8() << 8)
        return v
      }
      case VALUE_TYPE.INT16: {
        const v = this.u8() | (this.u8() << 8)
        return (v << 16) >> 16
      }
      case VALUE_TYPE.UINT32:
        return this.u32()
      case VALUE_TYPE.INT32:
        return this.i32()
      case VALUE_TYPE.FLOAT32:
        return this.f32()
      case VALUE_TYPE.BOOL:
        return this.u8() !== 0
      case VALUE_TYPE.STRING:
        return this.str()
      case VALUE_TYPE.UINT64:
        return this.u64()
      case VALUE_TYPE.INT64:
        return this.i64()
      case VALUE_TYPE.FLOAT64:
        return this.f64()
      case VALUE_TYPE.ARRAY: {
        const itemType = this.u32()
        const n = this.u64()
        for (let i = 0; i < n; i++) this.value(itemType)
        return null
      }
      default:
        throw new Error(`未知元数据类型 ${type}`)
    }
  }
}

const QUANT_FROM_LABEL: Record<string, string> = {
  TQ1_0: 'TQ1_0',
  TQ2_0: 'TQ2_0',
  Q1_0: 'Q1_0',
  Q2_0: 'Q2_0'
}

/** 从文件名推测常见量化标签（头部里没有直接的 "Q4_K_M" 字段） */
export function quantFromFileName(name: string): string | null {
  // PTQ1_0/PQ2_0 必须排在 TQ1_0/Q2_0 前面，否则会被当成主线三值类型。
  const m = /(PTQ\d_\d|PQ\d_\d|TQ\d_\d|IQ\d_[A-Z]+|Q\d_K_[SML]|Q\d_K|Q\d_\d|Q\d|F16|BF16|F32|MXFP4)/i.exec(
    name
  )
  return m ? m[1].toUpperCase() : null
}

/**
 * 扫描 GGUF。无法解析时抛错（调用方决定是否降级为文件名启发式）。
 */
export function scanGguf(filePath: string): GgufInfo {
  const reader = new HeaderReader(filePath)
  try {
    const magic = reader.u32()
    if (magic !== 0x46554747) throw new Error('不是 GGUF 文件（magic 不符）')
    const version = reader.u32()
    if (version < 2) throw new Error(`不支持的 GGUF 版本 ${version}`)
    const tensorCount = reader.u64()
    const kvCount = reader.u64()

    let architecture = ''
    let nextnLayers = 0
    let expertCount = 0
    let expertUsedCount = 0
    let projector = false
    let adapter = false
    let diffusion = false
    let diffusionVae = false
    let diffusionTextEncoder = false
    let embeddingLength = 0

    // 扩散模型常见张量名；无元数据的 SD1.5 GGUF 也能靠它识别。
    const DIFFUSION_TENSOR =
      /diffusion_model|first_stage_model|cond_stage_model|double_blocks|single_blocks|joint_blocks|input_blocks|output_blocks|down_blocks|up_blocks|mid_block|time_embed|img_in\.weight|txt_in\.weight/i
    const VAE_TENSOR = /first_stage_model|(^|[._])vae[._]/i
    const TEXT_ENCODER_TENSOR =
      /cond_stage_model|text_encoder|text_encoders|(^|[._])(clip_l|clip_g|t5xxl|llm)[._]/i

    for (let i = 0; i < kvCount; i++) {
      const key = reader.str()
      const type = reader.u32()
      if (key === 'general.architecture') {
        const v = reader.value(type)
        architecture = typeof v === 'string' ? v : ''
        continue
      }
      if (key.endsWith('.nextn_predict_layers')) {
        const v = reader.value(type)
        if (typeof v === 'number') nextnLayers = v
        continue
      }
      if (key.endsWith('.expert_count')) {
        const v = reader.value(type)
        if (typeof v === 'number') expertCount = v
        continue
      }
      if (key.endsWith('.expert_used_count')) {
        const v = reader.value(type)
        if (typeof v === 'number') expertUsedCount = v
        continue
      }
      if (key === 'clip.has_vision_encoder' || key === 'clip.has_text_encoder') {
        const v = reader.value(type)
        if (v === true) projector = true
        continue
      }
      if (key === 'general.type') {
        const v = reader.value(type)
        if (v === 'mmproj') projector = true
        if (v === 'adapter') adapter = true
        continue
      }
      if (key === 'adapter.type') {
        const v = reader.value(type)
        if (v === 'lora') adapter = true
        continue
      }
      if (key.endsWith('.embedding_length')) {
        const v = reader.value(type)
        if (typeof v === 'number') embeddingLength = v
        continue
      }
      reader.value(type)
    }

    const types = new Set<number>()
    const typeCounts = new Map<number, number>()
    const tensorKinds = new Set<string>()
    const shapes: Record<string, number[]> = {}
    const blockMax: Record<string, number> = {}
    for (let i = 0; i < tensorCount; i++) {
      const tensorName = reader.str() // name
      if (!diffusion && DIFFUSION_TENSOR.test(tensorName)) diffusion = true
      if (!diffusionVae && VAE_TENSOR.test(tensorName)) diffusionVae = true
      if (!diffusionTextEncoder && TEXT_ENCODER_TENSOR.test(tensorName)) diffusionTextEncoder = true
      if (tensorKinds.size < 400) tensorKinds.add(tensorKind(tensorName))
      // 「前缀.序号.xxx」记下最大序号（取第一个数字段，如 model.diffusion_model.input_blocks.3.0.weight → input_blocks）
      const m = /(?:^|\.)([^.]+)\.(\d+)\./.exec(tensorName)
      if (m && (blockMax[m[1]] ?? -1) < Number(m[2])) blockMax[m[1]] = Number(m[2])
      const nDims = reader.u32()
      if (Object.keys(shapes).length < 24 && SHAPE_TENSOR.test(tensorName)) {
        const shape: number[] = []
        for (let d = 0; d < nDims; d++) shape.push(reader.u64())
        shapes[tensorName] = shape
      } else {
        for (let d = 0; d < nDims; d++) reader.u64()
      }
      const t = reader.u32()
      reader.u64() // offset
      types.add(t)
      typeCounts.set(t, (typeCounts.get(t) ?? 0) + 1)
    }

    const typeArr = [...types].sort((a, b) => a - b)
    const archLower = architecture.toLowerCase()
    const bitnetArch = archLower.includes('bitnet')
    const diffusionArch =
      /stable[-_ ]?diffusion|sdxl|sd3|flux|qwen[-_ ]?image|chroma|kolors|pixart|hunyuan|hidream|lumina|wan|ltx|auraflow|sana|cascade|playground/i.test(
        archLower
      )
    const hasTq = types.has(GgmlType.TQ1_0) || types.has(GgmlType.TQ2_0)
    const unsupported = typeArr.filter((t) => t === GgmlType.PQ2_0 || t === GgmlType.PTQ1_0)
    const hasQ2_0 = types.has(GgmlType.Q2_0)

    // 量化标签优先级：头部三值 > BitNet > 文件名（如 Q4_K_M，比张量统计更贴近用户认知）> 主导张量类型
    const dominant = [...typeCounts.entries()]
      .filter(([t]) => t !== GgmlType.F16 && t !== GgmlType.F32 && t !== GgmlType.BF16)
      .sort((a, b) => b[1] - a[1])[0]?.[0]
    const labelFromType = dominant != null ? (TYPE_NAMES[dominant] ?? '') : ''
    const labelFromName = quantFromFileName(filePath)
    const label = hasTq
      ? types.has(GgmlType.TQ1_0)
        ? 'TQ1_0'
        : 'TQ2_0'
      : bitnetArch
        ? 'BitNet'
        : QUANT_FROM_LABEL[labelFromType] ?? labelFromName ?? labelFromType

    return {
      version,
      architecture,
      types: typeArr,
      tensorCount,
      fileSize: fs.statSync(filePath).size,
      nextnLayers,
      expertCount,
      expertUsedCount,
      ternary: hasTq || bitnetArch,
      ternaryKind: hasTq ? 'tq' : bitnetArch ? 'bitnet' : null,
      lowBit: types.has(GgmlType.Q1_0) || types.has(GgmlType.Q2_0),
      unsupportedTypes: unsupported,
      ...(unsupported.length ? { requiredEngine: 'prism' as const } : {}),
      ...(hasQ2_0 ? { minBuild: 11556 } : {}),
      moe: expertCount > 1,
      mtp: nextnLayers > 0,
      projector,
      adapter,
      diffusion: diffusion || diffusionArch,
      vae: diffusionVae,
      textEncoder: diffusionTextEncoder,
      tensorKinds: [...tensorKinds],
      shapes,
      blockMax,
      embeddingLength,
      quantLabel: label || quantFromFileName(filePath) || ''
    }
  } finally {
    reader.close()
  }
}

/** 扫描并兜底：解析失败时按文件名启发式返回（保证列表页可用） */
export function scanGgufSafe(filePath: string): GgufInfo {
  try {
    return scanGguf(filePath)
  } catch {
    const name = filePath.split(/[\\/]/).pop() ?? ''
    const tqByName = /(^|[^A-Za-z0-9])TQ[12]_0/i.test(name)
    const bitnetByName = /bitnet/i.test(name)
    const ternaryByName = tqByName || bitnetByName
    const unsupportedTypes: number[] = []
    if (/PTQ1_0/i.test(name)) unsupportedTypes.push(GgmlType.PTQ1_0)
    if (/PQ2_0/i.test(name)) unsupportedTypes.push(GgmlType.PQ2_0)
    // TQ2_0 / PTQ1_0 / PQ2_0 都包含 Q2_0/Q1_0 子串，必须用 token 边界判断。
    const q2ByName = /(^|[^A-Za-z0-9])Q2_0\b/i.test(name)
    const q1ByName = /(^|[^A-Za-z0-9])Q1_0\b/i.test(name)
    return {
      version: 0,
      architecture: '',
      types: [],
      tensorCount: 0,
      fileSize: fs.existsSync(filePath) ? fs.statSync(filePath).size : 0,
      nextnLayers: 0,
      expertCount: 0,
      expertUsedCount: 0,
      ternary: ternaryByName,
      ternaryKind: tqByName ? 'tq' : bitnetByName ? 'bitnet' : null,
      lowBit: q1ByName || q2ByName,
      unsupportedTypes,
      ...(unsupportedTypes.length ? { requiredEngine: 'prism' as const } : {}),
      ...(q2ByName ? { minBuild: 11556 } : {}),
      moe: false,
      mtp: false,
      projector: /mmproj|projector/i.test(name),
      adapter: false,
      diffusion: false,
      vae: false,
      textEncoder: false,
      tensorKinds: [],
      shapes: {},
      blockMax: {},
      embeddingLength: 0,
      quantLabel: quantFromFileName(name) ?? ''
    }
  }
}
