import { useEffect, useRef, useState } from 'react'
import Icon from './Icon'
import type {
  ImageGenOptions,
  ImageGenPrefs,
  ImageGenState,
  SdCatalog,
  SdCheckResult,
  SdComponent,
  SdIssue,
  SdLoraInfo,
  SdModelInfo
} from '../../../shared/types'
import {
  SD_COMPONENT_FLAG,
  SD_COMPONENT_LABEL,
  SD_FAMILIES,
  sdFamilyLabel,
  sdLatentChannels
} from '../../../shared/sdFamilies'
import { t } from '../i18n'

interface ImgItem {
  name: string
  path: string
  sizeBytes: number
  createdAt: number
}

export const SIZES = [
  { label: '512 × 512', w: 512, h: 512 },
  { label: '512 × 768（竖）', w: 512, h: 768 },
  { label: '768 × 512（横）', w: 768, h: 512 },
  { label: '768 × 768', w: 768, h: 768 },
  { label: '832 × 1216（竖）', w: 832, h: 1216 },
  { label: '1216 × 832（横）', w: 1216, h: 832 },
  { label: '1024 × 1024', w: 1024, h: 1024 },
  { label: '1024 × 1536（竖）', w: 1024, h: 1536 },
  { label: '1536 × 1024（横）', w: 1536, h: 1024 }
]

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a
}

function ratioLabel(w: number, h: number): string {
  const g = gcd(w, h)
  return `${w / g}:${h / g}`
}

function sizeIndex(w?: number, h?: number): number {
  if (!w || !h) return 0
  const exact = SIZES.findIndex((s) => s.w === w && s.h === h)
  if (exact >= 0) return exact
  return SIZES.reduce(
    (best, s, i) => {
      const d = Math.abs(s.w - w) + Math.abs(s.h - h)
      return d < best.d ? { i, d } : best
    },
    { i: 0, d: Number.POSITIVE_INFINITY }
  ).i
}

function fileSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

type ComponentKey = SdComponent

const COMPONENTS: { key: ComponentKey; label: string }[] = [
  { key: 'vae', label: SD_COMPONENT_LABEL.vae },
  { key: 'clipL', label: SD_COMPONENT_LABEL.clipL },
  { key: 'clipG', label: SD_COMPONENT_LABEL.clipG },
  { key: 't5xxl', label: SD_COMPONENT_LABEL.t5xxl },
  { key: 'llm', label: SD_COMPONENT_LABEL.llm },
  { key: 'llmVision', label: SD_COMPONENT_LABEL.llmVision }
]

/** 按宽高比画一个参考框（尺寸选择时的预览）。 */
function SizeFrame({ w, h, maxW = 58, maxH = 42 }: { w: number; h: number; maxW?: number; maxH?: number }): React.ReactElement {
  const ratio = w / h
  let fw = maxW
  let fh = maxW / ratio
  if (fh > maxH) {
    fh = maxH
    fw = maxH * ratio
  }
  return (
    <span className="size-frame">
      <i style={{ width: Math.max(6, fw), height: Math.max(6, fh) }} />
    </span>
  )
}

/** 自检问题的界面文案（带占位符，按语言整句翻译） */
function issueText(i: SdIssue): string {
  const label = i.component ? t(SD_COMPONENT_LABEL[i.component]) : ''
  const fill = (s: string): string =>
    s
      .replace('{c}', label)
      .replace('{name}', i.name ?? '')
      .replace('{a}', i.expect ?? '')
      .replace('{b}', i.actual ?? '')
      .replace('{n}', i.actual ?? '')
      .replace('{m}', i.expect ?? '')
  switch (i.code) {
    case 'engine_missing':
      return t('未安装生图引擎（stable-diffusion.cpp），请把 sd-cli.exe 放到 engines/sd 目录')
    case 'need_diffusion_mode':
      return t('该模型只有扩散权重，将按扩散模型（--diffusion-model）加载')
    case 'diffusion_mode_mismatch':
      return t('这个文件是完整模型，建议把加载方式改回「完整模型（-m）」')
    case 'missing_component':
      return fill(t('缺少组件：{c}'))
    case 'optional_component':
      return fill(t('可选组件未选择：{c}（不影响出图，选了效果更好）'))
    case 'component_file_missing':
      return fill(t('组件文件不存在：{name}'))
    case 'vae_channels_mismatch':
      return fill(t('VAE 通道数不匹配（需要 {a}，所选 {b}）'))
    case 'llm_dim_mismatch':
      return fill(t('文本编码器维度不匹配（模型需要 {a}，所选 {b}）'))
    case 'llm_arch_mismatch':
      return fill(t('文本编码器架构可能不匹配（需要 {a}，所选 {b}）'))
    case 'ref_needs_vision':
      return t('参考图模式需要视觉编码器（--llm_vision），或使用自带视觉的合并编码器')
    case 'ref_needs_edit_model':
      return t('当前模型不是编辑版，可能忽略参考图；请改用图生图，或换 Kontext / 编辑版模型')
    case 'ref_unsupported':
      return t('该模型不支持参考图（-r），请改用图生图（重绘）')
    case 'inpaint_needs_image':
      return t('这是局部重绘模型，需要参考图和蒙版；当前不支持蒙版，建议换普通模型')
    case 'size_mismatch':
      return fill(t('当前尺寸不适合该模型（建议 {a}）'))
    case 'cfg_mismatch':
      return fill(t('该模型建议 CFG {a}（当前 {b}）'))
    case 'lora_base_mismatch':
      return fill(t('LoRA 底模不匹配：{name}（{b} ≠ {a}）'))
    case 'lora_missing':
      return fill(t('LoRA 不存在：{name}'))
    case 'vram_over':
      return fill(t('预计需要约 {n} MB 显存，可用 {m} MB；可勾选「生图前卸载文本模型」或降低尺寸'))
    case 'ram_over':
      return fill(t('预计需要约 {n} MB 内存，本机 {m} MB；建议降低尺寸或换更小的量化'))
    case 'unknown_family':
      return t('无法识别模型家族，组件需求无法确认；请确认 VAE / 文本编码器与模型配套')
    default:
      return t('生成前自检发现问题')
  }
}

/** 生图工作区：页面与弹窗共用同一套表单、参考图、LoRA 与历史。 */
export default function ImageGenWorkspace(): React.ReactElement {
  const [catalog, setCatalog] = useState<SdCatalog | null>(null)
  const [model, setModel] = useState('')
  const [prompt, setPrompt] = useState('')
  const [negative, setNegative] = useState('blurry, low quality, watermark')
  const [size, setSize] = useState(0)
  const [steps, setSteps] = useState(20)
  const [cfg, setCfg] = useState(7)
  const [seed, setSeed] = useState(-1)
  const [state, setState] = useState<ImageGenState | null>(null)
  const [images, setImages] = useState<ImgItem[]>([])
  const [msg, setMsg] = useState('')
  const [viewing, setViewing] = useState<ImgItem | null>(null)
  const [check, setCheck] = useState<SdCheckResult | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const [loras, setLoras] = useState<SdLoraInfo[]>([])
  const [selectedLoras, setSelectedLoras] = useState<Record<string, number>>({})
  const [refPath, setRefPath] = useState('')
  const [refPreview, setRefPreview] = useState('')
  const [refMode, setRefMode] = useState<'img2img' | 'ref'>('img2img')
  const [strength, setStrength] = useState(0.75)
  const [releaseTextModel, setReleaseTextModel] = useState(true)
  const [diffusionMode, setDiffusionMode] = useState(false)
  const [components, setComponents] = useState<Record<ComponentKey, string>>({
    vae: '',
    clipL: '',
    clipG: '',
    t5xxl: '',
    llm: '',
    llmVision: ''
  })
  /** 每个模型各自记住的组件，切换模型不串用 */
  const [componentsByModel, setComponentsByModel] = useState<
    Record<string, Partial<Record<ComponentKey, string>>>
  >({})

  const prefsLoaded = useRef(false)
  const lastSaved = useRef('')

  const refreshCatalog = async (): Promise<SdCatalog> => {
    const cat = await window.tern.img.catalog()
    setCatalog(cat)
    setModel((cur) => (cur && cat.models.some((m) => m.path === cur) ? cur : cat.models[0]?.path ?? ''))
    return cat
  }

  const refreshLoras = async (): Promise<void> => {
    const list = await window.tern.img.loras()
    setLoras(list)
    const names = new Set(list.map((l) => l.name))
    setSelectedLoras((cur) =>
      Object.fromEntries(Object.entries(cur).filter(([name]) => names.has(name)))
    )
  }

  useEffect(() => {
    void (async () => {
      const [cat, settings, st, imgs, loraList] = await Promise.all([
        window.tern.img.catalog(),
        window.tern.settings.get(),
        window.tern.img.state(),
        window.tern.img.list(),
        window.tern.img.loras()
      ])
      setCatalog(cat)
      setState(st)
      setImages(imgs)
      setLoras(loraList)

      const p: ImageGenPrefs = settings.imageGen ?? {}
      const info = cat.models.find((m) => m.path === p.modelPath) ?? cat.models[0]
      const byModel = p.componentsByModel ?? {}
      setModel(info?.path ?? '')
      setDiffusionMode(p.diffusionMode ?? info?.diffusionOnly ?? false)
      setComponents({
        vae: '',
        clipL: '',
        clipG: '',
        t5xxl: '',
        llm: '',
        llmVision: '',
        ...((info ? byModel[info.path] : undefined) ?? p.components ?? {})
      })
      setComponentsByModel(byModel)
      setSize(sizeIndex(p.width, p.height))
      setSteps(p.steps ?? 20)
      setCfg(p.cfgScale ?? 7)
      setSeed(p.seed ?? -1)
      setNegative(p.negative ?? 'blurry, low quality, watermark')
      setRefMode(p.refMode ?? 'img2img')
      setStrength(p.strength ?? 0.75)
      setReleaseTextModel(p.releaseTextModel ?? true)
      setSelectedLoras(Object.fromEntries((p.loras ?? []).map((l) => [l.name, l.scale])))
      prefsLoaded.current = true
    })()
    return window.tern.img.onState(setState)
  }, [])

  const running = state?.status === 'running'
  const cur = SIZES[size]
  const curInfo: SdModelInfo | undefined = catalog?.models.find((m) => m.path === model)
  const profile = curInfo ? SD_FAMILIES[curInfo.family] : null
  const blockers = check?.blockers ?? []
  const warnings = check?.warnings ?? []

  // 随选随存：模型 / 组件 / LoRA / 尺寸 / 参数都写进 settings.json
  useEffect(() => {
    if (!prefsLoaded.current) return
    const id = setTimeout(() => {
      const selected = Object.fromEntries(Object.entries(components).filter(([, v]) => v)) as Partial<
        Record<SdComponent, string>
      >
      const prefs: ImageGenPrefs = {
        modelPath: model || undefined,
        diffusionMode,
        components: selected,
        componentsByModel: model ? { ...componentsByModel, [model]: selected } : componentsByModel,
        width: cur.w,
        height: cur.h,
        steps,
        cfgScale: cfg,
        negative,
        refMode,
        strength,
        releaseTextModel,
        seed,
        loras: Object.entries(selectedLoras).map(([name, scale]) => ({ name, scale }))
      }
      const json = JSON.stringify(prefs)
      if (json === lastSaved.current) return
      lastSaved.current = json
      void window.tern.settings.update({ imageGen: prefs })
    }, 700)
    return () => clearTimeout(id)
  }, [model, diffusionMode, components, componentsByModel, size, steps, cfg, negative, refMode, strength, releaseTextModel, seed, selectedLoras, cur.w, cur.h])

  // 生成前自检：任何字段变化后 250ms 重新检查
  useEffect(() => {
    if (!prefsLoaded.current || !model) {
      setCheck(null)
      return
    }
    const id = setTimeout(() => {
      void window.tern.img
        .check({
          modelPath: model,
          diffusionMode,
          components,
          refImagePath: refPath && refMode === 'ref' ? refPath : undefined,
          initImagePath: refPath && refMode === 'img2img' ? refPath : undefined,
          width: cur.w,
          height: cur.h,
          cfgScale: cfg,
          loras: Object.entries(selectedLoras).map(([name, scale]) => ({ name, scale })),
          vramMB: catalog?.vramMB ?? null,
          ramMB: catalog?.ramMB
        })
        .then(setCheck)
        .catch(() => setCheck(null))
    }, 250)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, diffusionMode, components, refPath, refMode, size, cfg, selectedLoras, catalog?.vramMB, catalog?.ramMB])

  const onModelChange = (p: string): void => {
    const prev = model
    const selected = Object.fromEntries(Object.entries(components).filter(([, v]) => v)) as Partial<
      Record<ComponentKey, string>
    >
    const byModel = { ...componentsByModel, ...(prev ? { [prev]: selected } : {}) }
    setComponentsByModel(byModel)
    const nextInfo = catalog?.models.find((m) => m.path === p)
    // 同家族换量化版本（Qwen int4 → int8）时，没单独存过就沿用当前组件
    const carried =
      !byModel[p] && curInfo && nextInfo && curInfo.family === nextInfo.family && curInfo.variant === nextInfo.variant
        ? selected
        : byModel[p]
    setComponents({ vae: '', clipL: '', clipG: '', t5xxl: '', llm: '', llmVision: '', ...(carried ?? {}) })
    setModel(p)
    setDiffusionMode(nextInfo?.diffusionOnly ?? false)
    // 尺寸/CFG/步数还是默认值时，顺手套用新模型的推荐参数（用户改过就不动）
    const prof = nextInfo ? SD_FAMILIES[nextInfo.family] : null
    if (prof && size === 0 && steps === 20 && cfg === 7) {
      setSize(sizeIndex(prof.width, prof.height))
      setSteps(prof.steps)
      setCfg(prof.cfg)
    }
  }

  const importModel = async (): Promise<void> => {
    const src = await window.tern.dialog.pickFile({
      filters: [{ name: '图像模型', extensions: ['gguf', 'safetensors', 'ckpt'] }]
    })
    if (!src) return
    setMsg(t('正在导入模型…'))
    try {
      const dest = await window.tern.models.import(src)
      await refreshCatalog()
      setModel(dest)
      setMsg(t('模型已导入'))
    } catch (e) {
      setMsg(`${t('导入失败')}：${(e as Error).message}`)
    }
  }

  const importLora = async (): Promise<void> => {
    const list = await window.tern.img.importLora()
    setLoras(list)
    const names = new Set(list.map((l) => l.name))
    setSelectedLoras((cur) => Object.fromEntries(Object.entries(cur).filter(([name]) => names.has(name))))
  }

  const adoptLoras = async (): Promise<void> => {
    const list = await window.tern.img.adoptLoras()
    setLoras(list)
    await refreshCatalog()
    setMsg(t('已复制到 LoRA 文件夹'))
  }

  const pickRef = async (): Promise<void> => {
    const paths = await window.tern.dialog.pickImages()
    const p = paths[0]
    if (!p) return
    setRefPath(p)
    setRefPreview(await window.tern.file.imageDataUrl(p))
  }

  const clearRef = (): void => {
    setRefPath('')
    setRefPreview('')
  }

  const pickComponent = async (key: ComponentKey): Promise<void> => {
    const src = await window.tern.dialog.pickFile({
      filters: [{ name: '模型组件', extensions: ['safetensors', 'gguf', 'bin', 'ckpt'] }]
    })
    if (src) setComponents((cur) => ({ ...cur, [key]: src }))
  }

  const toggleLora = (name: string, on: boolean): void => {
    setSelectedLoras((cur) => {
      const next = { ...cur }
      if (on) next[name] = 1
      else delete next[name]
      return next
    })
  }

  const setLoraScale = (name: string, scale: number): void => {
    setSelectedLoras((cur) => ({ ...cur, [name]: Math.min(2, Math.max(0, scale)) }))
  }

  /** 按模型画像给缺失的组件自动挑文件（VAE 通道、LLM 维度优先匹配） */
  const autoMatch = (): void => {
    if (!curInfo || !profile) return
    const comps = catalog?.components ?? []
    const next = { ...components }
    const expectedChannels = sdLatentChannels(curInfo.family, curInfo.variant) ?? curInfo.latentChannels
    const vae =
      comps.find((f) => f.roles.includes('vae') && expectedChannels && f.latentChannels === expectedChannels) ??
      comps.find((f) => f.roles.includes('vae'))
    if (!next.vae && vae) next.vae = vae.path
    for (const role of profile.textEncoders) {
      if (next[role]) continue
      // Qwen-Image 必须用 Qwen-VL（带视觉/DeepStack）编码器，别自动挑到纯文本 LLM
      const wantVision = role === 'llm' && curInfo.family === 'qwen-image'
      const pool = wantVision
        ? comps.filter(
            (f) => f.roles.includes('llm') && (/vl/i.test(f.arch) || f.roles.includes('llmVision'))
          )
        : comps.filter((f) => f.roles.includes(role))
      const exact =
        role === 'llm' && curInfo.textDim
          ? pool.find((f) => f.embeddingLength === curInfo.textDim)
          : undefined
      const f = exact ?? pool[0]
      if (f) next[role] = f.path
    }
    if (refPath && refMode === 'ref' && profile.ref === 'vision' && !next.llmVision) {
      const vision = comps.find((f) => f.roles.includes('llmVision'))
      if (vision) next.llmVision = vision.path
    }
    setComponents(next)
    setMsg(t('已按模型自动匹配组件'))
  }

  const componentOptions = (key: ComponentKey): SdCatalog['components'] =>
    (catalog?.components ?? []).filter((f) => f.roles.includes(key))

  const run = async (): Promise<void> => {
    if (!prompt.trim() || !model || running) return
    setMsg('')
    const opts: ImageGenOptions = {
      modelPath: model,
      prompt,
      negative,
      width: cur.w,
      height: cur.h,
      steps,
      cfgScale: cfg,
      seed,
      releaseTextModel,
      diffusionMode,
      vaePath: components.vae || undefined,
      clipLPath: components.clipL || undefined,
      clipGPath: components.clipG || undefined,
      t5xxlPath: components.t5xxl || undefined,
      llmPath: components.llm || undefined,
      llmVisionPath: components.llmVision || undefined,
      initImagePath: refPath && refMode === 'img2img' ? refPath : undefined,
      strength: refPath && refMode === 'img2img' ? strength : undefined,
      refImagePath: refPath && refMode === 'ref' ? refPath : undefined,
      loras: Object.entries(selectedLoras).map(([name, scale]) => ({ name, scale }))
    }
    const chk = await window.tern.img.check({
      modelPath: model,
      diffusionMode,
      components,
      refImagePath: opts.refImagePath,
      initImagePath: opts.initImagePath,
      width: cur.w,
      height: cur.h,
      cfgScale: cfg,
      loras: opts.loras,
      vramMB: catalog?.vramMB ?? null,
      ramMB: catalog?.ramMB
    })
    setCheck(chk)
    if (chk.blockers.length) {
      setMsg(t('先解决下面的问题再生成'))
      return
    }
    try {
      const out = await window.tern.img.generate(opts)
      setMsg(`${t('已生成')}：${out.split(/[\\/]/).pop()}`)
      setImages(await window.tern.img.list())
    } catch (e) {
      setMsg(`生成失败：${(e as Error).message}`)
    }
  }

  const imgUrl = (name: string): string => `tern-img://images/${encodeURIComponent(name)}`

  return (
    <>
      {!catalog?.engineInstalled && (
        <div className="status" style={{ color: 'var(--rose)' }}>
          {t('未安装生图引擎（stable-diffusion.cpp），请把 sd-cli.exe 放到 engines/sd 目录')}
          {catalog?.engineDir ? `（${catalog.engineDir}）` : ''}
        </div>
      )}
      {catalog && catalog.models.length === 0 && (
        <div className="status" style={{ color: 'var(--rose)' }}>
          {t('没有可用的生图模型：请在「推荐下载」里下载 SD1.5，或导入 SD/SDXL GGUF')}
        </div>
      )}

      <div className="gen-layout">
        <div className="gen-form">
          <h4>{t('提示词')}</h4>
          <textarea
            className="kb-paste"
            rows={4}
            value={prompt}
            placeholder={t('描述你想生成的画面…')}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <h4>{t('反向提示词')}</h4>
          <textarea
            className="kb-paste"
            rows={2}
            value={negative}
            onChange={(e) => setNegative(e.target.value)}
          />
          <div className="kv">
            <span>{t('模型')}</span>
            <select value={model} onChange={(e) => onModelChange(e.target.value)} title={model}>
              {(catalog?.models ?? []).map((m) => (
                <option key={m.path} value={m.path}>
                  {m.name}
                  {m.diffusionOnly ? ` · ${t('纯扩散权重')}` : ''}
                </option>
              ))}
            </select>
            <button className="btn tiny" title={t('导入 GGUF / safetensors / ckpt')} onClick={() => void importModel()}>
              {t('导入')}
            </button>
          </div>

          {curInfo && (
            <div className={`model-notes${blockers.length ? ' has-blockers' : ''}`}>
              <div className="model-badges">
                <span className="badge">{t(sdFamilyLabel(curInfo.family, curInfo.variant))}</span>
                <span className={`badge ${curInfo.diffusionOnly ? 'warn' : 'ok'}`}>
                  {curInfo.diffusionOnly ? t('纯扩散权重') : t('自带组件')}
                </span>
                {curInfo.quantized && <span className="badge">{t('量化')}</span>}
                {curInfo.edit && <span className="badge">{t('编辑版')}</span>}
                <span className="dim tiny-text">{fileSize(curInfo.sizeBytes)}</span>
              </div>
              <div className="dim tiny-text">
                {curInfo.bundled.length
                  ? `${t('内置')}：${curInfo.bundled.map((c) => t(SD_COMPONENT_LABEL[c])).join(' / ')}`
                  : COMPONENTS.some((c) => components[c.key])
                    ? `${t('已外挂')}：${COMPONENTS.filter((c) => components[c.key])
                        .map((c) => t(c.label))
                        .join(' / ')}`
                    : t('文件里没有 VAE / 文本编码器，需要在「高级组件」里指定')}
              </div>
              {profile && (
                <div className="dim tiny-text">
                  {t('推荐')}：{profile.width} × {profile.height} · CFG {profile.cfg} · {profile.steps} {t('步')}
                  {curInfo.textDim ? ` · ${t('文本维度')} ${curInfo.textDim}` : ''}
                </div>
              )}
              {profile && curInfo.diffusionOnly && (
                <div className="dim tiny-text">
                  {t('必需组件')}：{['vae' as SdComponent, ...profile.textEncoders]
                    .map((c) => t(SD_COMPONENT_LABEL[c]))
                    .join(' / ')}
                  {profile.optional.length
                    ? ` · ${t('可选组件')}：${profile.optional.map((c) => t(SD_COMPONENT_LABEL[c])).join(' / ')}`
                    : ''}
                </div>
              )}
              {blockers.map((i, k) => (
                <div className="note err" key={`b${k}`}>
                  {issueText(i)}
                </div>
              ))}
              {warnings.map((i, k) => (
                <div className="note warn" key={`w${k}`}>
                  {issueText(i)}
                </div>
              ))}
              {!curInfo.inspectable && (
                <div className="note warn">{t('ckpt 无法预检组件，生成失败时请检查 VAE / 文本编码器')}</div>
              )}
            </div>
          )}

          <div className="kv">
            <span>{t('尺寸')}</span>
            <div className="size-pick">
              <select value={size} onChange={(e) => setSize(parseInt(e.target.value, 10))}>
                {SIZES.map((s, i) => (
                  <option key={s.label} value={i}>
                    {t(s.label)}
                  </option>
                ))}
              </select>
              <SizeFrame w={cur.w} h={cur.h} />
              <span className="dim tiny-text">{ratioLabel(cur.w, cur.h)}</span>
            </div>
          </div>
          <div className="kv">
            <span>{t('步数')}</span>
            <input type="number" min={4} max={60} value={steps} onChange={(e) => setSteps(parseInt(e.target.value, 10) || 20)} />
          </div>
          <div className="kv">
            <span>CFG</span>
            <input type="number" min={1} max={20} step={0.5} value={cfg} onChange={(e) => setCfg(parseFloat(e.target.value) || 7)} />
          </div>
          <div className="dim tiny-text" style={{ textAlign: 'right' }}>
            {t('Flux 建议 CFG 1；SD 1.5 / SDXL 建议 7。')}
          </div>
          <div className="kv">
            <span>{t('种子')}</span>
            <input
              type="number"
              value={seed}
              onChange={(e) => {
                const n = parseInt(e.target.value, 10)
                setSeed(Number.isFinite(n) ? n : -1)
              }}
            />
          </div>

          <h4>{t('参考图')}</h4>
          <div className="ref-row">
            {refPreview ? (
              <div className="attach-thumb">
                <img src={refPreview} alt={t('参考图')} />
                <button className="attach-x" title={t('移除')} onClick={clearRef}>
                  <Icon name="x" size={11} />
                </button>
              </div>
            ) : (
              <button className="btn tiny" onClick={() => void pickRef()}>
                <Icon name="image" size={13} /> {t('上传参考图')}
              </button>
            )}
            {refPath && (
              <select value={refMode} onChange={(e) => setRefMode(e.target.value as 'img2img' | 'ref')}>
                <option value="img2img">{t('图生图（重绘）')}</option>
                <option value="ref">{t('参考图（Flux Kontext / 编辑模型）')}</option>
              </select>
            )}
          </div>
          {refPath && refMode === 'img2img' && (
            <div className="kv">
              <span>{t('重绘强度')}</span>
              <input
                type="number"
                min={0.05}
                max={1}
                step={0.05}
                value={strength}
                onChange={(e) => setStrength(Math.min(1, Math.max(0.05, parseFloat(e.target.value) || 0.75)))}
              />
            </div>
          )}

          <h4>LoRA</h4>
          {loras.length === 0 ? (
            <div className="dim tiny-text">{t('暂无 LoRA：先导入 .safetensors / .gguf 文件。')}</div>
          ) : (
            <div className="lora-list">
              {loras.map((l) => {
                const scale = selectedLoras[l.name]
                return (
                  <div className="lora-row" key={l.path}>
                    <label>
                      <input type="checkbox" checked={scale !== undefined} onChange={(e) => toggleLora(l.name, e.target.checked)} />
                      <span title={`${l.file}${l.base ? ` · ${l.base}` : ''}`}>{l.name}</span>
                    </label>
                    {scale !== undefined && (
                      <input
                        className="lora-scale"
                        type="number"
                        min={0}
                        max={2}
                        step={0.05}
                        value={scale}
                        title={t('强度')}
                        onChange={(e) => setLoraScale(l.name, parseFloat(e.target.value) || 0)}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}
          <div className="row wrap">
            <button className="btn tiny" onClick={() => void importLora()}>
              {t('导入 LoRA…')}
            </button>
            <button className="btn tiny" onClick={() => void window.tern.img.openLoraFolder()}>
              {t('打开 LoRA 文件夹')}
            </button>
          </div>
          {catalog && catalog.strayLoras.length > 0 && (
            <div className="note warn">
              {t('模型目录里有 {n} 个 LoRA 没放进 loras/，导入后才能按名字挂载。').replace(
                '{n}',
                String(catalog.strayLoras.length)
              )}
              <button className="btn tiny" onClick={() => void adoptLoras()}>
                {t('复制到 LoRA 文件夹')}
              </button>
            </div>
          )}

          <details
            className="advanced"
            open={advancedOpen || blockers.length > 0}
            onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
          >
            <summary>{t('高级组件（Flux / Qwen-Image 等分离模型）')}</summary>
            <div className="row wrap" style={{ marginBottom: 6 }}>
              <button className="btn tiny" disabled={!profile} onClick={autoMatch}>
                {t('自动匹配组件')}
              </button>
              <span className="dim tiny-text">{t('选择会自动保存，下次打开仍生效。')}</span>
            </div>
            <div className="kv">
              <span>{t('加载方式')}</span>
              <select
                value={diffusionMode ? 'diff' : 'full'}
                onChange={(e) => setDiffusionMode(e.target.value === 'diff')}
              >
                <option value="full">{t('完整模型（-m）')}</option>
                <option value="diff">{t('扩散模型（--diffusion-model）')}</option>
              </select>
            </div>
            {COMPONENTS.map((c) => {
              const options = componentOptions(c.key)
              const selected = components[c.key]
              const missing = selected && !options.some((o) => o.path === selected)
              return (
                <div className="kv" key={c.key}>
                  <span title={SD_COMPONENT_FLAG[c.key]}>{t(c.label)}</span>
                  <div className="comp-pick">
                    <select
                      value={selected}
                      onChange={(e) => setComponents((cur) => ({ ...cur, [c.key]: e.target.value }))}
                      title={selected || t('选择')}
                    >
                      <option value="">{t('未选择')}</option>
                      {missing && <option value={selected}>{`${selected.split(/[\\/]/).pop()}（${t('外部文件')}）`}</option>}
                      {options.map((o) => (
                        <option key={o.path} value={o.path}>
                          {o.name}
                          {c.key === 'vae' && o.latentChannels ? ` · ${o.latentChannels}ch` : ''}
                          {c.key === 'llm' && o.embeddingLength ? ` · ${o.embeddingLength}d` : ''}
                        </option>
                      ))}
                    </select>
                    <button className="btn tiny" title={t('选择')} onClick={() => void pickComponent(c.key)}>
                      {t('浏览…')}
                    </button>
                  </div>
                </div>
              )
            })}
            <div className="dim tiny-text">
              {t('分离模型需同时选择对应的 VAE / 文本编码器，否则会加载失败。')}
            </div>
          </details>

          <div className="row">
            {running ? (
              <button className="btn primary" onClick={() => void window.tern.img.stop()}>
                {t('停止')}
              </button>
            ) : (
              <button
                className="btn primary"
                disabled={!prompt.trim() || !model || blockers.length > 0}
                title={blockers.length ? issueText(blockers[0]) : undefined}
                onClick={() => void run()}
              >
                {t('生成')}
              </button>
            )}
            <label className="dim tiny-text inline-check" title={t('生图前卸载文本模型，生完自动装回（释放显存）')}>
              <input
                type="checkbox"
                checked={releaseTextModel}
                onChange={(e) => setReleaseTextModel(e.target.checked)}
              />
              {t('生图前卸载文本模型')}
            </label>
          </div>
          {running && (
            <div className="prog">
              <div className="prog-label">
                {state?.step ?? 0} / {state?.totalSteps ?? steps} {t('步')} · {Math.round((state?.progress ?? 0) * 100)}%
              </div>
              <div className="bar">
                <div className="bar-fill" style={{ width: `${(state?.progress ?? 0) * 100}%` }} />
              </div>
            </div>
          )}
          {msg && <div className="status" role="status">{msg}</div>}
          {state?.error && <div className="status" style={{ color: 'var(--rose)' }}>{state.error}</div>}
        </div>

        <div className="gen-view">
          {running && state?.previewPath ? (
            <img className="gen-img" src={`tern-img://images/.preview.png?t=${Date.now()}`} alt="preview" />
          ) : viewing ? (
            <img className="gen-img" src={imgUrl(viewing.name)} alt={viewing.name} />
          ) : state?.outputPath ? (
            <img className="gen-img" src={imgUrl(state.outputPath.split(/[\\/]/).pop() ?? '')} alt="result" />
          ) : (
            <div className="gen-empty">
              <SizeFrame w={cur.w} h={cur.h} maxW={180} maxH={140} />
              <span>{t('生成的图片会显示在这里')} · {cur.w} × {cur.h}</span>
            </div>
          )}
        </div>
      </div>

      {images.length > 0 && (
        <>
          <h4>{t('历史')}</h4>
          <div className="gen-history">
            {images.slice(0, 30).map((im) => (
              <button key={im.name} className="thumb" title={im.name} onClick={() => setViewing(im)}>
                <img src={imgUrl(im.name)} alt={im.name} />
              </button>
            ))}
          </div>
        </>
      )}
    </>
  )
}
