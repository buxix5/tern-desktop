/**
 * 生图模型家族画像：各自需要哪些独立组件、推荐什么参数。
 * 主进程据此做生成前自检，渲染端据此显示提醒；两边共用同一份数据。
 */
import type { SdComponent, SdModelFamily } from './types'

export interface SdFamilyProfile {
  /** 必需的文本编码器 */
  textEncoders: SdComponent[]
  /** 可选组件（不给也能出图） */
  optional: SdComponent[]
  /** VAE 的 latent 通道数 */
  latentChannels: number
  cfg: number
  steps: number
  width: number
  height: number
  /** 参考图模式（-r）：edit = 需要编辑版模型，vision = 需要视觉编码器，no = 该家族不支持 */
  ref: 'edit' | 'vision' | 'no'
}

export const SD_COMPONENT_LABEL: Record<SdComponent, string> = {
  vae: 'VAE',
  clipL: 'CLIP-L',
  clipG: 'CLIP-G',
  t5xxl: 'T5-XXL',
  llm: 'LLM 文本编码器',
  llmVision: 'LLM 视觉编码器'
}

export const SD_COMPONENT_FLAG: Record<SdComponent, string> = {
  vae: '--vae',
  clipL: '--clip_l',
  clipG: '--clip_g',
  t5xxl: '--t5xxl',
  llm: '--llm',
  llmVision: '--llm_vision'
}

export const SD_COMPONENTS: SdComponent[] = ['vae', 'clipL', 'clipG', 't5xxl', 'llm', 'llmVision']

export const SD_FAMILIES: Record<SdModelFamily, SdFamilyProfile | null> = {
  'sd15': { textEncoders: ['clipL'], optional: [], latentChannels: 4, cfg: 7, steps: 20, width: 512, height: 512, ref: 'no' },
  sdxl: { textEncoders: ['clipL', 'clipG'], optional: [], latentChannels: 4, cfg: 7, steps: 25, width: 1024, height: 1024, ref: 'no' },
  // SD3 的 T5 缺了只是“提示词遵循变差”（sd.cpp 原话），所以算可选
  sd3: { textEncoders: ['clipL', 'clipG'], optional: ['t5xxl'], latentChannels: 16, cfg: 4.5, steps: 28, width: 1024, height: 1024, ref: 'no' },
  flux: { textEncoders: ['clipL', 't5xxl'], optional: [], latentChannels: 16, cfg: 1, steps: 20, width: 1024, height: 1024, ref: 'edit' },
  'qwen-image': { textEncoders: ['llm'], optional: ['llmVision'], latentChannels: 16, cfg: 2.5, steps: 20, width: 1024, height: 1024, ref: 'vision' },
  'z-image': { textEncoders: ['llm'], optional: [], latentChannels: 16, cfg: 1, steps: 8, width: 1024, height: 1024, ref: 'edit' },
  // 未识别的家族：不知道要什么，只能提醒“看起来只有扩散权重”
  other: null
}

/** 家族显示名（品牌名不翻译；只有「未识别」走 i18n） */
export function sdFamilyLabel(family: SdModelFamily, variant: string): string {
  switch (family) {
    case 'sd15':
      return 'SD 1.x / 2.x'
    case 'sdxl':
      return 'SDXL'
    case 'sd3':
      return 'SD 3'
    case 'flux':
      return 'FLUX'
    case 'qwen-image':
      return variant ? `Qwen Image ${variant}` : 'Qwen Image'
    case 'z-image':
      return 'Z-Image'
    default:
      return '未识别的模型'
  }
}

/** 该家族用到的全部组件（必需 + 可选），顺序固定 */
export function sdFamilyComponents(family: SdModelFamily): SdComponent[] {
  const p = SD_FAMILIES[family]
  if (!p) return []
  return ['vae', ...p.textEncoders, ...p.optional]
}

/**
 * VAE 的 latent 通道数。同一家族的小版本可能换 VAE：
 * Qwen-Image 1 是 16 通道（Wan VAE），2.1 是 64 通道；FLUX.1 是 16，FLUX.2 是 32。
 */
export function sdLatentChannels(family: SdModelFamily, variant = ''): number | null {
  if (family === 'qwen-image') return variant === '2.1' ? 64 : 16
  if (family === 'flux') return variant === '2' ? 32 : 16
  return SD_FAMILIES[family]?.latentChannels ?? null
}
