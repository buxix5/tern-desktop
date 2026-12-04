/** 推荐模型目录（桌面版：仅 GGUF / llama.cpp 可跑；三值专区单列） */
export interface CatalogItem {
  id: string
  name: string
  purpose: string
  sizeBytes: number
  url: string
  quant: string
  ternary: boolean
  /** 需要 bitnet.cpp 引擎（主线 llama.cpp 无法加载） */
  needBitnet?: boolean
}

const HF = 'https://huggingface.co'

export const CATALOG: CatalogItem[] = [
  {
    id: 'smollm2-135m',
    name: 'SmolLM2 135M',
    purpose: '冒烟测试 / 极低配设备，中文能力弱',
    sizeBytes: 105_454_432,
    url: `${HF}/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q4_K_M.gguf`,
    quant: 'Q4_K_M',
    ternary: false
  },
  {
    id: 'qwen3-0.6b',
    name: 'Qwen3 0.6B',
    purpose: '轻量中文对话，速度快',
    sizeBytes: 484_000_000,
    url: `${HF}/lmstudio-community/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf`,
    quant: 'Q4_K_M',
    ternary: false
  },
  {
    id: 'qwen3-1.7b',
    name: 'Qwen3 1.7B',
    purpose: '日常对话与轻量写作，质量/速度平衡',
    sizeBytes: 1_280_000_000,
    url: `${HF}/lmstudio-community/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf`,
    quant: 'Q4_K_M',
    ternary: false
  },
  {
    id: 'qwen3-4b',
    name: 'Qwen3 4B',
    purpose: '更强推理与代码能力（建议 ≥8GB 显存）',
    sizeBytes: 2_500_000_000,
    url: `${HF}/lmstudio-community/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf`,
    quant: 'Q4_K_M',
    ternary: false
  },
  {
    id: 'embeddinggemma-300m',
    name: 'EmbeddingGemma 300M（知识库检索）',
    purpose: '知识库/文档检索用的向量模型（334 MB）',
    sizeBytes: 334_000_000,
    url: `${HF}/ggml-org/embeddinggemma-300M-GGUF/resolve/main/embeddinggemma-300M-Q8_0.gguf`,
    quant: 'Q8_0',
    ternary: false
  },
  // ---- 三值量化专区 ----
  {
    id: 'olmoe-ternary',
    name: 'OLMoE 1B-7B 三值',
    purpose: '三值量化 (TQ1_0)，MoE 1.3B 激活，GPU/CPU 都流畅',
    sizeBytes: 2_439_000_000,
    url: `${HF}/tarekfurthy/OLMoE-1B-7B-0125-Instruct-ternary-tq1_0/resolve/main/trnr-OLMoE-1B-7B-ternary-tq1_0.gguf`,
    quant: 'TQ1_0',
    ternary: true
  },
  {
    id: 'llama3-8b-158',
    name: 'Llama3 8B 1.58bit',
    purpose: '三值量化 (TQ1_0) 的 8B 模型，1.58bit 权重',
    sizeBytes: 1_800_000_000,
    url: `${HF}/BoscoTheDog/Llama3-8B-1.58-100B-tokens-TQ1_0_gguf_chunked/resolve/main/Llama3-8B-1.58-100B-tokens-TQ1_0.gguf`,
    quant: 'TQ1_0',
    ternary: true
  },
  {
    id: 'bitnet-2b',
    name: 'BitNet b1.58 2B4T（微软官方）',
    purpose: '微软官方 BitNet 架构：需先构建 bitnet.cpp 引擎（M4）',
    sizeBytes: 1_100_000_000,
    url: `${HF}/microsoft/bitnet-b1.58-2B-4T-gguf/resolve/main/ggml-model-i2_s.gguf`,
    quant: 'i2_s',
    ternary: true,
    needBitnet: true
  }
]
