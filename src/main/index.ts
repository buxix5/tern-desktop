import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, protocol, Tray } from 'electron'
import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { pathToFileURL } from 'url'
import type { ImageGenOptions, ModelDownloadFilesOptions, SdCheckInput } from '../shared/types'
import { downloads } from './services/downloader'
import { chooseBackend, detectNvidia } from './services/gpuDetect'
import {
  autoMmproj,
  beginInference,
  getEngineState,
  listLoras,
  listModels,
  listProjectors,
  loadModel,
  onEngineState,
  stopAll,
  stopModel
} from './services/engineManager'
import { installLlama, installedLlama, listInstalledEngines } from './services/enginePackages'
import { cancelEngineReleaseInstalls, installEngineRelease, listEngineReleases } from './services/engineInstall'
import { getMarketDetail, searchMarket } from './services/modelCatalog'
import {
  cancelAllModelTasks,
  cancelModelTask,
  pauseModelTask,
  resumeModelTask,
  startModelTask,
  type DownloadTaskPayload
} from './services/downloadTasks'
import { settings } from './services/settings'
import { conversations } from './services/conversationStore'
import { getApiState, onApiState, startApi, stopApi } from './services/lanApi'
import {
  addFile as kbAddFile,
  addText as kbAddText,
  indexAll as kbIndexAll,
  isSupportedText,
  listDocs as kbListDocs,
  removeDoc as kbRemoveDoc,
  hasIndex as kbHasIndex
} from './services/knowledge'
import { getEmbedState, onEmbedState } from './services/embedding'
import { exportCardJson, importCard, listCards, removeCard } from './services/character'
import { undoLast, workspaceRoot, TOOLS } from './services/agent/tools'
import { LANGS as TRANSLATE_LANGS, translate } from './services/translate'
import { buildBitnet, cancelBuild, detectToolchain, findBitnetServer, getBuildState, onBuildState } from './services/bitnet'
import {
  callTool as mcpCallTool,
  connect as mcpConnect,
  connectEnabled as mcpConnectEnabled,
  disconnect as mcpDisconnect,
  disconnectAll as mcpDisconnectAll,
  listStatus as mcpListStatus,
  onMcpStatus
} from './services/mcp'
import {
  checkImageGen,
  findSdCli,
  generateImage,
  getImageGenState,
  imagesDir,
  importSdLoras,
  listImages,
  listSdLoras,
  listSdModelInfos,
  loraDir,
  onImageGenState,
  sdCatalog,
  stopImageGen
} from './services/imagegen'
import { startGpuMonitor, stopGpuMonitor, type GpuStats } from './services/gpuMonitor'
import { isGenerating, onChatEvent, send as chatSend, stopGeneration } from './services/chatService'
import { prepareStorage, storageLayout } from './services/storage'

// 便携式数据目录：始终位于应用目录的 data/ 下。
// 必须在 Electron 读取 userData 之前调用。
function initDataDir(): { dataDir: string } {
  const appDir = app.isPackaged ? path.dirname(process.execPath) : app.getAppPath()
  const candidate = storageLayout(appDir)
  try {
    prepareStorage(candidate)
    app.setPath('userData', candidate.dataDir)
    app.setPath('sessionData', path.join(candidate.dataDir, 'cache', 'session'))
    app.setPath('temp', path.join(candidate.dataDir, 'temp'))
    app.setPath('logs', path.join(candidate.dataDir, 'logs'))
    app.setPath('crashDumps', path.join(candidate.dataDir, 'crash-dumps'))
    const cacheDir = path.join(candidate.dataDir, 'cache')
    process.env.TEMP = path.join(candidate.dataDir, 'temp')
    process.env.TMP = process.env.TEMP
    process.env.HF_HOME = path.join(cacheDir, 'huggingface')
    process.env.PIP_CACHE_DIR = path.join(cacheDir, 'pip')
    process.env.TORCH_HOME = path.join(cacheDir, 'torch')
    return { dataDir: candidate.dataDir }
  } catch (error) {
    try {
      dialog.showErrorBox('无法使用应用目录', `无法在应用目录创建数据文件夹：\n${candidate.dataDir}\n\n${(error as Error).message}`)
    } catch {
      console.error('[storage] portable data directory unavailable', error)
    }
    app.exit(1)
    throw error
  }
}
initDataDir()

let win: BrowserWindow | null = null
let quickWin: BrowserWindow | null = null
let tray: Tray | null = null
let gpuListener: ((s: GpuStats) => void) | null = null
const quickInferenceLeases = new Map<string, { owner: Electron.WebContents; release: () => void }>()

/**
 * 自检模式（无界面）：`TERN.exe --selftest [模型路径]`
 * 在真实 Electron 运行时里验证：设置 → 引擎 → 加载模型 → 流式生成 → 退出。
 * 输出 JSON 行到 stdout，退出码 0/1。用于 CI 与手工验收。
 */
/** UI 回归用：生成一条带 Markdown、表格、步骤卡片的示例会话（--seed-demo） */
function seedDemoConversation(): void {
  const c = conversations.create({ title: '三值量化模型对比与实测', modelFile: 'Qwen3-4B' })
  const now = Date.now()
  c.messages.push({
    id: 'demo-u1',
    role: 'user',
    content: '三值量化（TQ1_0）到底有什么好处？在我的 RTX 4060 上能跑多快？',
    createdAt: now - 240000
  })
  c.messages.push({
    id: 'demo-a1',
    role: 'assistant',
    content: [
      '三值量化的核心优势是**体积和内存带宽**：权重只取 −1 / 0 / +1，8B 模型能压到约 2.2 GB，差不多是 Q4 的一半。',
      '',
      '- **显存占用低**：Llama3-8B 仅 2.21 GB，6 GB 显卡也能整卡放下',
      '- **CPU 可跑**：不依赖 CUDA 内核，笔记本离电也能用',
      '- **精度损失小**：与同规模全精度相比，基准差距通常在 1–2 个点以内',
      '',
      '| 模型 | 量化 | 体积 | 本机实测 |',
      '| --- | --- | --- | --- |',
      '| Llama3-8B-1.58 | TQ1_0 | 2.21 GB | 13.6 tok/s · CUDA |',
      '| Qwen3-0.6B | Q4_K_M | 0.48 GB | 96 tok/s · CUDA |',
      '| BitNet b1.58 2B4T | i2_s | 1.19 GB | 需 bitnet.cpp（CPU 构建） |',
      '',
      '> 你的 RTX 4060 上，TQ 模型现在默认整卡 offload 到 GPU；后端缺某个内核时，llama.cpp 会自动把对应层留在 CPU，不会加载失败。'
    ].join('\n'),
    createdAt: now - 200000,
    modelName: 'Qwen3-4B',
    stats: { tokensPerSecond: 38.2, generatedTokens: 1284, promptTokens: 312, generateMs: 6200 },
    agentSteps: [
      { id: 'demo-s1', tool: 'search_local', args: '{"query":"TQ1_0"}', status: 'ok', title: '检索知识库 · 命中 3 条', result: 'notes/tq.md:12 …' },
      { id: 'demo-s2', tool: 'read_file', args: '{"path":"bench-llama3-tq.md"}', status: 'ok', title: '读取 bench-llama3-tq.md' }
    ]
  })
  c.messages.push({
    id: 'demo-u2',
    role: 'user',
    content: '那微软官方的 BitNet 呢？为什么直接加载会失败？',
    createdAt: now - 120000
  })
  c.messages.push({
    id: 'demo-a2',
    role: 'assistant',
    content:
      '因为它用的是 **i2_s** 张量格式（ggml 类型 36）。主线 llama.cpp 已经移除了这个类型 —— 现在 36 号分配给了 `IQ4_NL_4_4`，所以加载时直接报错。\n\n两条路：在 **设置 → BitNet 引擎** 里构建 bitnet.cpp（需要 clang ≥ 18），或者换用 TQ1_0 / TQ2_0 量化的三值模型。',
    createdAt: now - 60000,
    modelName: 'Qwen3-4B',
    stats: { tokensPerSecond: 41.5, generatedTokens: 412, generateMs: 2400 }
  })
  conversations.save(c)
  console.log('[seed] conversation', c.id)
}

async function selfTest(): Promise<void> {
  const log = (o: unknown): void => console.log('[selftest]', JSON.stringify(o))
  try {
    const progress: string[] = []
    settings.init()
    conversations.init()
    const cfg = settings.get()
    log({ step: 'settings', engineDir: cfg.engineDir, modelsDir: cfg.modelsDir })
    const gpu = await detectNvidia()
    const choice = await chooseBackend(cfg.backend)
    log({ step: 'gpu', gpu, choice })

    let install = installedLlama()
    if (!install) {
      log({ step: 'install', msg: '未安装引擎，开始安装' })
      install = await installLlama((s) => progress.push(s))
      log({ step: 'installed', install, progress: progress.slice(-3) })
    } else {
      log({ step: 'installed', install })
    }

    const models = listModels()
    log({
      step: 'models',
      count: models.length,
      models: models.map((m) => ({ n: m.name, q: m.quant, t: m.ternary }))
    })
    // 模型路径：--selftest 之后第一个不以 -- 开头的参数
    const argIndex = process.argv.indexOf('--selftest')
    const explicitModel =
      argIndex >= 0 ? process.argv.slice(argIndex + 1).find((a) => !a.startsWith('--')) : undefined
    const target = explicitModel ?? models.find((m) => !m.ternary)?.path ?? models[0]?.path
    if (!target) throw new Error('没有可用模型')

    const t0 = Date.now()
    const st = await loadModel({ modelPath: target, backend: choice.backend })
    log({
      step: 'loaded',
      ms: Date.now() - t0,
      status: st.status,
      ngl: st.ngl,
      note: st.note,
      port: st.port
    })
    if (st.status !== 'ready' || !st.port) throw new Error(`加载失败：${st.error}`)

    const t1 = Date.now()
    const res = await fetch(`http://127.0.0.1:${st.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Reply with exactly: TERN OK' }],
        stream: true,
        max_tokens: 64,
        temperature: 0,
        // Qwen3 等推理模型必须显式关思考，否则 content 为空（只有 reasoning_content）
        chat_template_kwargs: { enable_thinking: false }
      })
    })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let acc = ''
    let chunks = 0
    let buf = ''
    for (;;) {
      const r = await reader.read()
      if (r.done) break
      buf += dec.decode(r.value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        const t = line.trim()
        if (!t.startsWith('data:')) continue
        const p = t.slice(5).trim()
        if (p === '[DONE]') continue
        try {
          const j = JSON.parse(p) as { choices?: { delta?: { content?: string } }[] }
          const c = j.choices?.[0]?.delta?.content
          if (c) {
            acc += c
            chunks++
          }
        } catch {
          /* 忽略坏分片 */
        }
      }
    }
    log({ step: 'generated', chunks, chars: acc.length, text: acc.slice(0, 120), ms: Date.now() - t1 })

    // ---- 视觉投影器（mmproj）链路 ----
    if (process.argv.includes('--selftest-vision')) {
      const imgPath = path.join(app.getAppPath(), '.selftest-red-circle.png')
      log({ step: 'vision-state', vision: getEngineState().vision, file: path.basename(target) })
      if (fs.existsSync(imgPath) && getEngineState().vision) {
        const img = fs.readFileSync(imgPath).toString('base64')
        const c = conversations.create({ title: '视觉自检', modelFile: path.basename(target) })
        const tv = Date.now()
        await chatSend({
          conversationId: c.id,
          text: 'What color is the circle in this image? Answer with one word.',
          images: [`data:image/png;base64,${img}`],
          maxTokens: 48
        })
        const m = conversations.load(c.id)?.messages.slice(-1)[0]
        log({
          step: 'vision',
          ms: Date.now() - tv,
          text: m?.content?.slice(0, 120),
          hasRed: /red/i.test(m?.content ?? ''),
          images: m?.images?.length ?? 0
        })
        conversations.remove(c.id)
      }
    }

    // ---- LoRA 适配器链路 ----
    if (process.argv.includes('--selftest-lora')) {
      const lora = path.join(cfg.modelsDir, 'SmolLM2-135M-BehaviorTree-lora-f16.gguf')
      if (fs.existsSync(lora)) {
        const prev = settings.get().loraByModel
        settings.update({ loraByModel: { ...prev, [target]: [{ path: lora, scale: 1 }] } })
        try {
          const st2 = await loadModel({ modelPath: target, backend: choice.backend })
          const res2 = await fetch(`http://127.0.0.1:${st2.port}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages: [{ role: 'user', content: 'Say OK' }],
              max_tokens: 8,
              temperature: 0
            })
          })
          const j2 = (await res2.json().catch(() => ({}))) as {
            choices?: { message?: { content?: string } }[]
          }
          log({
            step: 'lora',
            status: st2.status,
            loras: st2.loras,
            httpOk: res2.ok,
            text: j2.choices?.[0]?.message?.content?.slice(0, 40),
            logTail: st2.logTail.filter((l) => /lora/i.test(l)).slice(-3)
          })
        } finally {
          await stopModel('LoRA 自检结束')
          settings.update({ loraByModel: prev })
        }
      } else {
        log({ step: 'lora', skipped: '缺少自检 LoRA 文件' })
      }
    }

    // ---- MCP 客户端链路（stdio 文件系统服务） ----
    if (process.argv.includes('--selftest-mcp')) {
      const dir = path.join(app.getPath('userData'), 'mcp-selftest')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'hello.txt'), 'MCP OK', 'utf-8')
      const mc = {
        id: 'selftest',
        name: 'filesystem',
        transport: 'stdio' as const,
        command: 'npx',
        args: `-y @modelcontextprotocol/server-filesystem "${dir}"`,
        enabled: true
      }
      const tm = Date.now()
      try {
        const stm = await mcpConnect(mc)
        const names = stm.tools.map((t) => t.name)
        const readTool = names.includes('read_text_file')
          ? 'read_text_file'
          : names.find((n) => /read/i.test(n))
        const out = readTool
          ? await mcpCallTool('selftest', readTool, { path: path.join(dir, 'hello.txt') })
          : ''
        log({
          step: 'mcp',
          ms: Date.now() - tm,
          tools: names,
          readOk: out.includes('MCP OK'),
          out: out.slice(0, 80)
        })

        // 智能体端到端：模型自主调用 MCP 工具
        if (process.argv.includes('--selftest-mcp-agent')) {
          const c = conversations.create({ title: 'MCP 智能体自检', modelFile: path.basename(target) })
          const prevAgentMode = settings.get().agentMode
          settings.update({ agentMode: true })
          const ta = Date.now()
          try {
            await chatSend({
              conversationId: c.id,
              text: `请用 mcp_filesystem_read_text_file 读取文件 ${path.join(dir, 'hello.txt')}，然后原样告诉我文件内容。`,
              agentMode: true,
              maxTokens: 512
            })
            const m = conversations.load(c.id)?.messages.slice(-1)[0]
            log({
              step: 'mcp-agent',
              ms: Date.now() - ta,
              steps: (m?.agentSteps ?? []).map((s) => ({
                tool: s.tool,
                status: s.status,
                args: s.args.slice(0, 120),
                result: s.result?.slice(0, 80)
              })),
              text: m?.content?.slice(0, 120),
              // 小模型可能复述错内容，以工具真实返回为准
              toolReturned: (m?.agentSteps ?? []).some((s) => s.result?.includes('MCP OK'))
            })
          } finally {
            settings.update({ agentMode: prevAgentMode })
            conversations.remove(c.id)
          }
        }
      } catch (e) {
        log({ step: 'mcp', ms: Date.now() - tm, error: (e as Error).message.slice(0, 300) })
      } finally {
        mcpDisconnect('selftest')
      }
    }

    // ---- 工具集直测（不经模型） ----
    if (process.argv.includes('--selftest-tools')) {
      const { TOOL_MAP, undoLast, planPromptBlock, workspaceRoot } = await import('./services/agent/tools')
      const run = (name: string, args: Record<string, unknown>, env = {}): Promise<{ ok: boolean; output: string; title?: string }> =>
        TOOL_MAP.get(name)!.run(args, env)
      // 从干净目录开始，保证「撤销后文件不存在」的断言稳定
      fs.rmSync(path.join(workspaceRoot(), 'selftest'), { recursive: true, force: true })
      const w = await run('write_file', { path: 'selftest/hello.txt', content: '你好 TERN\n第二行\nAAA' })
      const r = await run('read_file', { path: 'selftest/hello.txt' })
      const l = await run('list_dir', { path: 'selftest' })
      const c = await run('calculator', { expression: 'sqrt(2)^2 + 1!' })
      const s2 = await run('search_local', { query: 'TERN' })
      // 编辑：唯一匹配成功 / 多处匹配（AAA 出现两次）报错 / replace_all 成功
      const e1 = await run('edit_file', { path: 'selftest/hello.txt', old_string: '第二行', new_string: '第二行（已编辑）' })
      await run('write_file', { path: 'selftest/dup.txt', content: 'X 1\nX 2' })
      const e2 = await run('edit_file', { path: 'selftest/dup.txt', old_string: 'X', new_string: 'Y' })
      const e3 = await run('edit_file', { path: 'selftest/dup.txt', old_string: 'X', new_string: 'Y', replace_all: true })
      // 移动 + 撤销
      const mv = await run('move_file', { from: 'selftest/hello.txt', to: 'selftest/moved.txt' })
      const mvUndo = undoLast()
      // 删除 + 撤销
      const rm = await run('delete_file', { path: 'selftest/hello.txt' })
      const rmUndo = undoLast()
      const rBack = await run('read_file', { path: 'selftest/hello.txt' })
      // 计划（按会话）
      const convId = 'selftest-plan'
      const p1 = await run('plan', { action: 'set', steps: ['第一步', '第二步', '第三步'] }, { conversationId: convId })
      const p2 = await run('plan', { action: 'done', step: 1 }, { conversationId: convId })
      const p3 = await run('plan', { action: 'show' }, { conversationId: convId })
      const planBlock = planPromptBlock(convId)
      await run('plan', { action: 'clear' }, { conversationId: convId })
      // 时间 / 系统信息
      const tm = await run('time', {})
      const sys = await run('system_info', {})
      // 回忆：先写一条会话再检索
      const rc = conversations.create({ title: '回忆自检', modelFile: path.basename(target) })
      conversations.save({
        ...rc,
        messages: [
          { id: 'r1', role: 'user', content: '我的猫叫「豆包」，今年三岁。', createdAt: Date.now() - 60_000 },
          { id: 'r2', role: 'assistant', content: '记住了，你的猫叫豆包。', createdAt: Date.now() - 59_000 }
        ]
      })
      const rcHit = await run('recall', { query: '豆包', scope: 'all' }, { conversationId: rc.id })
      conversations.remove(rc.id)
      // HTTP：公共地址；离线/被墙时只要求「不抛异常并给出失败说明」
      const http = await run('http_request', { url: 'https://httpbin.org/json', method: 'GET' }).catch((e) => ({
        ok: false,
        output: (e as Error).message
      }))
      // 命令执行（默认关闭的工具，直测不走开关）
      const sh = await run('run_command', { command: 'echo TERN-SHELL-OK' })
      // 最后一次写操作是 e3 对 dup.txt 的替换；撤销它应恢复成 "X 1 / X 2"
      const wUndo = undoLast()
      const r2 = await run('read_file', { path: 'selftest/dup.txt' })
      log({
        step: 'tools',
        write: w.ok,
        read: r.ok && r.output.includes('你好 TERN'),
        list: l.ok && l.output.includes('hello.txt'),
        calc: c.output,
        search: s2.ok && s2.output.includes('hello.txt'),
        edit: e1.ok && e2.ok === false && e3.ok,
        move: mv.ok && /已撤销移动/.test(mvUndo),
        delete: rm.ok && /已撤销/.test(rmUndo) && rBack.ok,
        plan: p1.ok && p2.ok && p3.ok && planBlock.includes('第二步'),
        time: tm.ok,
        system: sys.ok && sys.output.includes('工作区'),
        recall: rcHit.ok && rcHit.output.includes('豆包'),
        http: http.ok ? http.output.startsWith('HTTP ') : `未连通：${http.output.slice(0, 60)}`,
        shell: sh.ok && sh.output.includes('TERN-SHELL-OK'),
        undo: wUndo,
        afterUndoRestored: r2.ok && r2.output.includes('X 1') && r2.output.includes('X 2')
      })
    }

    // ---- BitNet 工具链检测 ----
    if (process.argv.includes('--selftest-bitnet')) {
      const checks = await detectToolchain()
      log({
        step: 'bitnet-toolchain',
        checks: checks.map((c) => ({ name: c.name, ok: c.ok, detail: c.detail })),
        server: findBitnetServer()
      })
    }

    // ---- 生图链路 ----
    if (process.argv.includes('--selftest-img')) {
      const infos = listSdModelInfos()
      const models = infos.map((m) => m.path)
      log({
        step: 'img-models',
        count: models.length,
        models: infos.map((m) => ({
          name: m.name,
          family: m.family,
          variant: m.variant,
          diffusionOnly: m.diffusionOnly,
          bundled: m.bundled,
          latentChannels: m.latentChannels,
          textDim: m.textDim
        })),
        sdCli: !!findSdCli()
      })
      // 优先用自带 VAE / 文本编码器的完整模型（分离模型缺组件会在自检里被拦下）
      const picked = infos.find((m) => !m.diffusionOnly && m.family !== 'other') ?? infos[0]
      if (picked) {
        const t5 = Date.now()
        const out = await generateImage({
          modelPath: picked.path,
          prompt: 'a red apple on a wooden table, studio light, detailed',
          negative: 'blurry',
          width: 256,
          height: 256,
          steps: 8,
          cfgScale: 7,
          seed: 42
        })
        log({ step: 'img-generated', ms: Date.now() - t5, file: path.basename(out), sizeBytes: fs.statSync(out).size })
      }
    }

    // ---- 生图模型/组件识别与自检（不生成图片） ----
    if (process.argv.includes('--selftest-img-info')) {
      const cat = await sdCatalog()
      log({
        step: 'img-catalog',
        engineInstalled: cat.engineInstalled,
        models: cat.models.map((m) => ({
          name: m.name,
          format: m.format,
          family: m.family,
          variant: m.variant,
          edit: m.edit,
          bundled: m.bundled,
          diffusionOnly: m.diffusionOnly,
          inspectable: m.inspectable,
          quantized: m.quantized,
          latentChannels: m.latentChannels,
          textDim: m.textDim,
          sizeBytes: m.sizeBytes
        })),
        components: cat.components.map((c) => ({
          name: c.name,
          roles: c.roles,
          latentChannels: c.latentChannels,
          arch: c.arch,
          embeddingLength: c.embeddingLength
        })),
        strayLoras: cat.strayLoras.map((p) => path.basename(p)),
        vramMB: cat.vramMB,
        ramMB: cat.ramMB
      })
      const selfContained = cat.models.find((m) => !m.diffusionOnly && m.family !== 'other')
      if (selfContained) {
        log({
          step: 'img-check-full',
          model: selfContained.name,
          result: checkImageGen({
            modelPath: selfContained.path,
            width: 512,
            height: 512,
            cfgScale: 7,
            vramMB: cat.vramMB,
            ramMB: cat.ramMB
          })
        })
      }
      const split = cat.models.find((m) => m.diffusionOnly)
      if (split) {
        log({
          step: 'img-check-split',
          model: split.name,
          result: checkImageGen({
            modelPath: split.path,
            diffusionMode: true,
            width: 1024,
            height: 1024,
            cfgScale: 2.5,
            vramMB: cat.vramMB,
            ramMB: cat.ramMB
          })
        })
        // 模拟组件自动匹配后再查一次（验证通道/维度匹配逻辑）
        const vae = cat.components.find((c) => c.roles.includes('vae'))
        const llm = cat.components.find((c) => c.roles.includes('llm') && c.embeddingLength === split.textDim)
        if (vae || llm) {
          log({
            step: 'img-check-split-matched',
            vae: vae ? { name: vae.name, channels: vae.latentChannels } : null,
            llm: llm ? { name: llm.name, arch: llm.arch, dim: llm.embeddingLength } : null,
            result: checkImageGen({
              modelPath: split.path,
              diffusionMode: true,
              components: { vae: vae?.path, llm: llm?.path },
              width: 1024,
              height: 1024,
              cfgScale: 2.5,
              vramMB: cat.vramMB,
              ramMB: cat.ramMB
            })
          })
        }
      }
    }

    // ---- 翻译链路 ----
    if (process.argv.includes('--selftest-translate')) {
      const t4 = Date.now()
      const out = await translate({ text: 'Hello, world! This is a test of offline translation.', target: 'zh' })
      log({ step: 'translate', ms: Date.now() - t4, out: out.slice(0, 120), hasChinese: /[一-鿿]/.test(out) })
    }

    // ---- 联网搜索（普通对话模式） ----
    if (process.argv.includes('--selftest-web')) {
      const c = conversations.create({ title: '联网搜索自检', modelFile: path.basename(target) })
      const stepsSeen: { tool: string; status: string; title?: string }[] = []
      onChatEvent((ev) => {
        if (ev.type === 'step') stepsSeen.push({ tool: ev.step.tool, status: ev.step.status, title: ev.step.title })
      })
      const tw = Date.now()
      await chatSend({
        conversationId: c.id,
        text: '请先调用 web_search 搜索「OpenAI official news」，然后告诉我搜索结果里任意一条的标题。',
        webSearch: true,
        agentMode: false,
        maxTokens: 512
      })
      const m = conversations.load(c.id)?.messages[1]
      log({
        step: 'web-search',
        ms: Date.now() - tw,
        steps: stepsSeen,
        searched: stepsSeen.some((s) => s.tool === 'web_search'),
        text: m?.content?.slice(0, 200)
      })
      conversations.remove(c.id)
    }

    // ---- 智能体链路（工具调用 → 执行 → 回填） ----
    if (process.argv.includes('--selftest-agent')) {
      const c = conversations.create({ title: '智能体自检', modelFile: path.basename(target) })
      const stepsSeen: { tool: string; status: string; title?: string }[] = []
      onChatEvent((ev) => {
        if (ev.type === 'step') stepsSeen.push({ tool: ev.step.tool, status: ev.step.status, title: ev.step.title })
      })
      const t3 = Date.now()
      await chatSend({
        conversationId: c.id,
        text: '请用计算器算出 123*456 的值，然后告诉我结果。',
        agentMode: true,
        maxTokens: 512
      })
      const reloaded = conversations.load(c.id)
      const msg = reloaded?.messages[1]
      log({
        step: 'agent',
        ms: Date.now() - t3,
        steps: stepsSeen,
        text: msg?.content?.slice(0, 160),
        hasExpected: /56088/.test(msg?.content ?? ''),
        agentSteps: msg?.agentSteps?.length ?? 0
      })
      // 第二轮：文件编辑工具（write_file → edit_file）
      const t4a = Date.now()
      stepsSeen.length = 0
      const tw = await chatSend({
        conversationId: c.id,
        text: '在工作区新建文件 notes.txt，内容写「第一行：你好」。只做这一件事，做完告诉我。',
        agentMode: true,
        maxTokens: 512
      })
      void tw
      const r1 = conversations.load(c.id)
      const steps1 = r1?.messages[3]?.agentSteps ?? []
      stepsSeen.length = 0
      await chatSend({
        conversationId: c.id,
        text: '把 notes.txt 里的「你好」改成「hello」，用编辑工具，不要整文件重写。',
        agentMode: true,
        maxTokens: 512
      })
      const r2 = conversations.load(c.id)
      const steps2 = r2?.messages[5]?.agentSteps ?? []
      const finalText = await (await import('./services/agent/tools')).TOOL_MAP.get('read_file')!.run(
        { path: 'notes.txt' },
        {}
      )
      fs.rmSync(path.join(app.getPath('userData'), 'workspace', 'notes.txt'), { force: true })
      log({
        step: 'agent-file',
        ms: Date.now() - t4a,
        writeSteps: steps1.map((s) => ({ tool: s.tool, status: s.status, title: s.title, result: s.result?.slice(0, 80) })),
        editSteps: steps2.map((s) => ({ tool: s.tool, status: s.status, title: s.title, result: s.result?.slice(0, 80) })),
        edited: finalText.ok && finalText.output.includes('hello'),
        readError: finalText.ok ? undefined : finalText.output.slice(0, 120)
      })
      conversations.remove(c.id)
    }

    // ---- 知识库链路（导入 → 索引 → 检索） ----
    if (process.argv.includes('--selftest-kb')) {
      const doc = kbAddText(
        'tern-自检文档.txt',
        [
          'TERN 的代号取自 ternary（三值），也是一只海鸟「燕鸥」。',
          '本项目的三值量化张量类型是 TQ1_0 和 TQ2_0，分别约 1.7 和 2.1 比特每权重。',
          '桌面版的默认推理后端优先级是 CUDA、Vulkan、CPU，会自动探测。',
          '知识库检索使用 embeddinggemma 模型，向量维度 768。'
        ].join('\n\n')
      )
      log({ step: 'kb-add', doc: doc.name, chunks: doc.chunks.length })
      const t1k = Date.now()
      const r = await kbIndexAll((p) => log({ step: 'kb-index-progress', ...p }))
      log({ step: 'kb-index', ...r, ms: Date.now() - t1k })
      const kbm = await import('./services/knowledge')
      const embm = await import('./services/embedding')
      log({ step: 'kb-embed-state', state: embm.getEmbedState() })
      const all = await kbm.retrieve('三值量化的张量类型是什么', 3, -1)
      log({ step: 'kb-all-scores', scores: all.map((h) => Number(h.score.toFixed(4))) })
      const hits = all.filter((h) => h.score >= 0.25)
      log({ step: 'kb-retrieve', hits: hits.map((h) => ({ doc: h.docName, score: Number(h.score.toFixed(3)), text: h.text.slice(0, 60) })) })
      kbRemoveDoc(doc.id)
    }

    // ---- 滚动摘要链路（较早历史 → 摘要文件 → 下一次上下文） ----
    if (process.argv.includes('--selftest-summary')) {
      if (cfg.contextLength < 8192) {
        log({ step: 'summary', skipped: 'contextLength < 8192' })
      } else {
        const c = conversations.create({ title: '摘要自检', modelFile: path.basename(target) })
        const now = Date.now()
        for (let i = 0; i < 60; i++) {
          c.messages.push({
            id: `sum-u-${i}`,
            role: 'user',
            content:
              i === 0
                ? '请记住：项目代号是 TERN-99，API 端口 9999，禁止删除 data 目录。'
                : `第 ${i} 轮：继续讨论本地模型、端口和文件目录，要求保持稳定。`,
            createdAt: now - (40 - i) * 20_000
          })
          c.messages.push({
            id: `sum-a-${i}`,
            role: 'assistant',
            content: `收到第 ${i} 轮，记录相关配置并继续。`,
            createdAt: now - (40 - i) * 20_000 + 1000
          })
        }
        conversations.save(c)
        const t2s = Date.now()
        await chatSend({ conversationId: c.id, text: '继续', maxTokens: 64 })
        const ctx = conversations.loadContext(c.id)
        log({
          step: 'summary',
          ms: Date.now() - t2s,
          hasSummary: !!ctx?.summary,
          summaryChars: ctx?.summary.length ?? 0,
          summaryTokens: ctx?.summaryTokens ?? 0,
          covers: ctx?.coversUntilMessageId,
          stats: conversations.load(c.id)?.messages.at(-1)?.stats
        })
        if (!ctx?.summary) throw new Error('自动摘要未生成')
        conversations.remove(c.id)
      }
    }

    // ---- chatService 链路（会话持久化 + 流式落盘） ----
    if (process.argv.includes('--selftest-chat')) {
      const c = conversations.create({ title: '自检对话', modelFile: path.basename(target) })
      let streamed = 0
      onChatEvent((ev) => {
        if (ev.type === 'delta') streamed += ev.text.length
      })
      const t2 = Date.now()
      await chatSend({ conversationId: c.id, text: 'Reply with exactly: HELLO', maxTokens: 24 })
      const reloaded = conversations.load(c.id)
      log({
        step: 'chat-service',
        ms: Date.now() - t2,
        streamed,
        messages: reloaded?.messages.length ?? 0,
        roles: reloaded?.messages.map((m) => m.role),
        hasContent: !!reloaded?.messages[1]?.content,
        text: reloaded?.messages[1]?.content?.slice(0, 60),
        stats: reloaded?.messages[1]?.stats,
        title: reloaded?.title
      })
      // 清理自检会话
      conversations.remove(c.id)
    }

    await stopAll()
    log({ step: 'done', ok: true })
    app.exit(0)
  } catch (e) {
    log({
      step: 'error',
      message: (e as Error).message,
      stack: (e as Error).stack?.split('\n').slice(0, 4)
    })
    try {
      await stopAll()
    } catch {
      /* 忽略清理错误 */
    }
    app.exit(1)
  }
}

function send(channel: string, ...args: unknown[]): void {
  win?.webContents.send(channel, ...args)
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    title: 'TERN',
    // 打包后由可执行文件自带图标；开发模式下显式给窗口一个图标，避免显示 Electron 默认图标
    icon: app.isPackaged ? undefined : path.join(app.getAppPath(), 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js')
    }
  })
  // 截图自检时可通过 --shot-hash=#models 直接打开某个弹窗
  const shotHash = process.argv.find((a) => a.startsWith('--shot-hash='))
  const hashOpt = shotHash ? { hash: shotHash.slice('--shot-hash='.length) } : undefined
  // dev 时由 electron-vite 加载 HMR 服务器；build 后加载本地文件
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}${hashOpt?.hash ?? ''}`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), hashOpt)
  }
  win.on('closed', () => {
    win = null
  })
}

/** 16×16 紫色方块托盘图标（内联 PNG，避免额外资源文件） */
function trayIcon(): Electron.NativeImage {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWklEQVQ4T2NkYGD4z0AEYBxVSFk' +
    'FjAwMDP8ZGRn+MzAwMDIwMDAw/uIRQCAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA' +
    'wMDgAABsAAf1vJ0ecAAAAAElFTkSuQmCC'
  return nativeImage.createFromDataURL(`data:image/png;base64,${png}`)
}

function createTray(): void {
  if (tray) return
  tray = new Tray(trayIcon())
  tray.setToolTip('TERN · 本地 AI')
  const menu = Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => {
        if (win) {
          win.show()
          win.focus()
        } else {
          createWindow()
        }
      }
    },
    { label: '速问窗（Ctrl+Shift+Space）', click: () => toggleQuickAsk() },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        void stopAll().finally(() => app.quit())
      }
    }
  ])
  tray.setContextMenu(menu)
  tray.on('click', () => {
    if (win) {
      if (win.isVisible()) win.hide()
      else {
        win.show()
        win.focus()
      }
    } else {
      createWindow()
    }
  })
}

/** Release requests whose renderer can no longer run its finally block. */
function releaseQuickInference(owner: Electron.WebContents): void {
  for (const [id, lease] of quickInferenceLeases) {
    if (lease.owner !== owner) continue
    quickInferenceLeases.delete(id)
    lease.release()
  }
}

/** 全局热键唤出的速问窗：任意应用里按 Ctrl+Shift+Space，答完可一键复制 */
function toggleQuickAsk(): void {
  if (quickWin) {
    if (quickWin.isVisible()) {
      quickWin.hide()
    } else {
      quickWin.show()
      quickWin.focus()
    }
    return
  }
  quickWin = new BrowserWindow({
    width: 720,
    height: 460,
    frame: false,
    alwaysOnTop: true,
    resizable: true,
    show: false,
    backgroundColor: '#0b0d12',
    webPreferences: { preload: path.join(__dirname, '../preload/index.js') }
  })
  const contents = quickWin.webContents
  contents.once('destroyed', () => releaseQuickInference(contents))
  contents.on('render-process-gone', () => releaseQuickInference(contents))
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) releaseQuickInference(contents)
  })
  const hash = '#quickask'
  if (process.env.ELECTRON_RENDERER_URL) {
    void quickWin.loadURL(`${process.env.ELECTRON_RENDERER_URL}${hash}`)
  } else {
    void quickWin.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: 'quickask' })
  }
  quickWin.once('ready-to-show', () => {
    quickWin?.show()
    quickWin?.focus()
  })
  quickWin.on('closed', () => {
    quickWin = null
  })
  quickWin.on('blur', () => {
    // 失焦自动隐藏，符合速问窗预期；用户可按热键再次唤出
    quickWin?.hide()
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    } else {
      createWindow()
    }
  })

  // 自定义协议：tern-img://images/<file> → userData/images 下的图片
  protocol.registerSchemesAsPrivileged([
    { scheme: 'tern-img', privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: false } }
  ])

  app.whenReady().then(() => {
    // 虚拟上下文自检：纯内存组装，不加载模型、不占显存
    if (process.argv.includes('--selftest-context')) {
      void import('./services/context/selftest')
        .then(({ runContextSelfTest }) => {
          const result = runContextSelfTest()
          console.log('[selftest]', JSON.stringify(result))
          app.exit(result.ok ? 0 : 1)
        })
        .catch((error) => {
          console.error('[selftest] context failed', error)
          app.exit(1)
        })
      return
    }
    // 自检模式：不创建窗口，跑完即退
    if (process.argv.includes('--selftest')) {
      void selfTest()
      return
    }
    // 生成 UI 回归用的示例会话
    if (process.argv.includes('--seed-demo')) {
      settings.init()
      conversations.init()
      seedDemoConversation()
      app.exit(0)
      return
    }
    settings.init()
    conversations.init()
    fs.mkdirSync(settings.get().engineDir, { recursive: true })
    fs.mkdirSync(settings.get().modelsDir, { recursive: true })

    protocol.handle('tern-img', async (request) => {
      const u = new URL(request.url)
      let name: string
      try {
        name = decodeURIComponent(u.pathname.slice(1))
      } catch {
        return new Response('bad request', { status: 400 })
      }
      if (u.hostname !== 'images' || !name || name === '.' || name === '..' || /[\\/]/.test(name)) {
        return new Response('forbidden', { status: 403 })
      }
      const root = fs.realpathSync(imagesDir())
      const p = path.join(root, name)
      let resolved: string
      try {
        resolved = fs.realpathSync(p)
      } catch {
        return new Response('not found', { status: 404 })
      }
      if (path.dirname(resolved).toLowerCase() !== root.toLowerCase()) {
        return new Response('forbidden', { status: 403 })
      }
      const { net } = await import('electron')
      return net.fetch(pathToFileURL(resolved).href)
    })

    // ---- BitNet 构建向导 ----
    ipcMain.handle('bitnet:detect', () => detectToolchain())
    ipcMain.handle('bitnet:state', () => getBuildState())
    ipcMain.handle('bitnet:server', () => findBitnetServer())
    ipcMain.handle('bitnet:cancel', () => cancelBuild())
    ipcMain.handle('bitnet:build', async (_e, modelDir: string) => buildBitnet(modelDir))
    onBuildState((s) => send('bitnet:state', s))

    // ---- 生图 ----
    ipcMain.handle('img:models', () => listSdModelInfos())
    ipcMain.handle('img:catalog', () => sdCatalog())
    ipcMain.handle('img:check', (_e, input: SdCheckInput) => checkImageGen(input))
    ipcMain.handle('img:loras', () => listSdLoras())
    ipcMain.handle('img:import-lora', async () => {
      if (!win) return listSdLoras()
      const r = await dialog.showOpenDialog(win, {
        title: '选择生图 LoRA',
        filters: [{ name: 'LoRA', extensions: ['safetensors', 'gguf', 'pt', 'bin'] }],
        properties: ['openFile', 'multiSelections']
      })
      if (r.canceled || !r.filePaths.length) return listSdLoras()
      return importSdLoras(r.filePaths)
    })
    ipcMain.handle('img:open-lora-folder', async () => {
      const { shell } = await import('electron')
      await shell.openPath(loraDir())
      return true
    })
    // 把模型目录里散落的 LoRA 复制进 loras/（生图时按名字查找）
    ipcMain.handle('img:adopt-loras', async () => {
      const cat = await sdCatalog()
      return importSdLoras(cat.strayLoras)
    })
    ipcMain.handle('img:installed', () => !!findSdCli())
    ipcMain.handle('img:state', () => getImageGenState())
    ipcMain.handle('img:generate', async (e, opts: ImageGenOptions) => {
      const wc = e.sender
      const before = opts.releaseTextModel ? getEngineState() : null
      const reload =
        before?.status === 'ready' && before.modelPath
          ? { modelPath: before.modelPath, backend: before.backend || 'auto' }
          : null
      if (opts.releaseTextModel) {
        try {
          await stopModel('生图释放显存')
        } catch {
          /* 已停止 */
        }
        delete opts.releaseTextModel
      }
      try {
        return await generateImage(opts)
      } catch (err) {
        wc.send('img:error', (err as Error).message)
        throw err
      } finally {
        if (reload) {
          void loadModel({ modelPath: reload.modelPath, backend: reload.backend }).catch((err) =>
            console.warn('[img] 文本模型重新加载失败', (err as Error).message)
          )
        }
      }
    })
    ipcMain.handle('img:stop', () => stopImageGen())
    ipcMain.handle('img:list', () => listImages())
    ipcMain.handle('img:open-folder', async () => {
      const { shell } = await import('electron')
      await shell.openPath(imagesDir())
      return true
    })
    onImageGenState((st) => send('img:state', st))

    // 下载进度 → 渲染端
    downloads.onProgress((p) => send('download:progress', p))
    // 引擎状态 → 渲染端
    onEngineState((s) => send('engine:state', s))
    // 对话流式事件 → 渲染端
    onChatEvent((e) => send('chat:event', e))
    // 局域网 API 状态 → 渲染端
    onApiState((s) => send('api:state', s))

    // ---- 局域网 API ----
    ipcMain.handle('api:start', async () => {
      const cfg = settings.get()
      return startApi({ port: cfg.apiPort, allowLan: cfg.apiAllowLan, apiKey: cfg.apiKey })
    })
    ipcMain.handle('api:stop', () => stopApi())
    ipcMain.handle('api:state', () => getApiState())

    // ---- 翻译 ----
    ipcMain.handle('translate:langs', () => TRANSLATE_LANGS)
    ipcMain.handle('translate:run', async (e, opts: { text: string; target: string; source?: string }) => {
      const wc = e.sender
      return translate({
        text: opts.text,
        target: opts.target,
        source: opts.source,
        onDelta: (d) => wc.send('translate:delta', d)
      })
    })

    // ---- 智能体 ----
    ipcMain.handle('agent:undo', () => undoLast())
    ipcMain.handle('agent:open-workspace', async () => {
      const { shell } = await import('electron')
      await shell.openPath(workspaceRoot())
      return true
    })
    ipcMain.handle('agent:tools', () =>
      TOOLS.map((t) => ({
        name: t.name,
        label: t.label,
        description: t.description,
        promptLine: t.promptLine,
        risk: t.risk,
        defaultEnabled: t.defaultEnabled
      }))
    )

    // ---- MCP ----
    ipcMain.handle('mcp:state', () => ({
      servers: settings.get().mcpServers,
      status: mcpListStatus()
    }))
    ipcMain.handle('mcp:upsert', (_e, cfg) => {
      const list = settings.get().mcpServers
      const exists = list.some((x) => x.id === cfg.id)
      settings.update({ mcpServers: exists ? list.map((x) => (x.id === cfg.id ? cfg : x)) : [...list, cfg] })
      return true
    })
    ipcMain.handle('mcp:remove', (_e, id: string) => {
      mcpDisconnect(id)
      settings.update({ mcpServers: settings.get().mcpServers.filter((x) => x.id !== id) })
      return true
    })
    ipcMain.handle('mcp:connect', async (_e, id: string) => {
      const cfg = settings.get().mcpServers.find((x) => x.id === id)
      if (!cfg) throw new Error('服务不存在')
      return mcpConnect(cfg)
    })
    ipcMain.handle('mcp:disconnect', (_e, id: string) => mcpDisconnect(id))
    ipcMain.handle('mcp:call', (_e, id: string, tool: string, args: Record<string, unknown>) =>
      mcpCallTool(id, tool, args)
    )
    onMcpStatus((list) => send('mcp:status', list))

    // ---- 角色卡 ----
    ipcMain.handle('char:list', () => listCards())
    ipcMain.handle('char:import', async () => {
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        title: '选择角色卡（SillyTavern PNG / JSON）',
        filters: [{ name: '角色卡', extensions: ['png', 'json'] }],
        properties: ['openFile', 'multiSelections']
      })
      if (r.canceled || !r.filePaths.length) return []
      return r.filePaths.map((p) => importCard(p))
    })
    ipcMain.handle('char:remove', (_e, id: string) => removeCard(id))
    ipcMain.handle('char:export', async (_e, id: string) => {
      if (!win) return false
      const r = await dialog.showSaveDialog(win, {
        title: '导出角色卡 JSON',
        defaultPath: 'character.json',
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (r.canceled || !r.filePath) return false
      exportCardJson(id, r.filePath)
      return true
    })

    // ---- 知识库 ----
    ipcMain.handle('kb:list', () => kbListDocs())
    ipcMain.handle('kb:has-index', () => kbHasIndex())
    ipcMain.handle('kb:add-file', async (_e, srcPath: string) => {
      if (!isSupportedText(srcPath)) throw new Error('暂只支持文本类文档')
      return kbAddFile(srcPath)
    })
    ipcMain.handle('kb:pick-add', async () => {
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        title: '选择要加入知识库的文档',
        filters: [
          { name: '文本文档', extensions: ['txt', 'md', 'markdown', 'json', 'csv', 'log', 'html', 'htm', 'xml', 'yaml', 'yml'] }
        ],
        properties: ['openFile', 'multiSelections']
      })
      if (r.canceled || !r.filePaths.length) return []
      return r.filePaths.map((p) => kbAddFile(p))
    })
    ipcMain.handle('kb:add-text', (_e, name: string, content: string) => kbAddText(name, content))
    ipcMain.handle('kb:remove', (_e, id: string) => kbRemoveDoc(id))
    ipcMain.handle('kb:index', async (e) => {
      const wc = e.sender
      return kbIndexAll((p) => wc.send('kb:index-progress', p))
    })
    ipcMain.handle('kb:embed-state', () => getEmbedState())
    onEmbedState((s) => send('kb:embed-state', s))

    // ---- 会话 ----
    ipcMain.handle('conv:list', () => conversations.list())
    ipcMain.handle('conv:load', (_e, id: string) => conversations.load(id))
    ipcMain.handle('conv:create', (_e, opts) => conversations.create(opts))
    ipcMain.handle('conv:rename', (_e, id: string, title: string) => conversations.rename(id, title))
    ipcMain.handle('conv:pin', (_e, id: string, pinned: boolean) => conversations.setPinned(id, pinned))
    ipcMain.handle('conv:remove', (_e, id: string) => conversations.remove(id))
    ipcMain.handle('conv:restore', (_e, id: string) => conversations.restore(id))
    ipcMain.handle('conv:trash', () => conversations.trash())
    ipcMain.handle('conv:search', (_e, q: string) => conversations.search(q))
    ipcMain.handle('conv:save', (_e, c) => conversations.save(c))

    // ---- 对话 ----
    ipcMain.handle('chat:send', async (_e, opts) => {
      await chatSend(opts)
    })
    ipcMain.handle('chat:stop', () => stopGeneration())
    ipcMain.handle('chat:busy', () => isGenerating())

    // ---- 设置 ----
    ipcMain.handle('settings:get', () => settings.get())
    ipcMain.handle('settings:update', (_e, patch) => settings.update(patch))
    ipcMain.handle('storage:info', () => ({
      dataDir: app.getPath('userData'),
      appDir: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath()
    }))
    ipcMain.handle('storage:open-data', async () => {
      const { shell } = await import('electron')
      const error = await shell.openPath(app.getPath('userData'))
      if (error) throw new Error(error)
    })

    // ---- GPU / 后端 ----
    ipcMain.handle('gpu:info', async () => {
      const gpu = await detectNvidia()
      const choice = await chooseBackend(settings.get().backend)
      return { gpu, choice }
    })

    // ---- 引擎包 ----
    ipcMain.handle('engine:installed', () => installedLlama())
    ipcMain.handle('engine:list', () => listInstalledEngines())
    ipcMain.handle('engine:releases', (_e, refresh?: boolean) => listEngineReleases(!!refresh))
    ipcMain.handle(
      'engine:install-release',
      async (e, opts: { provider: 'stock' | 'prism'; tag: string; backend: 'cuda' | 'vulkan' | 'cpu' }) => {
        const wc = e.sender
        return installEngineRelease({
          ...opts,
          githubMirror: settings.get().githubMirror,
          onStatus: (s) => wc.send('engine:install-status', s),
          onProgress: (p) => wc.send('engine:install-progress', p)
        })
      }
    )
    ipcMain.handle('engine:install', async (e) => {
      const wc = e.sender
      return installLlama((s) => wc.send('engine:install-status', s))
    })
    ipcMain.handle('engine:install-cancel', () => {
      // 引擎下载任务 id 形如 llama-<tag>-<name>，逐个取消
      downloads.cancelAll()
      cancelEngineReleaseInstalls()
    })

    // ---- 引擎状态 / 模型 ----
    ipcMain.handle('engine:state', () => getEngineState())
    ipcMain.handle('models:list', () => listModels())
    ipcMain.handle('models:projectors', () => listProjectors())
    ipcMain.handle('models:loras', () => listLoras())
    ipcMain.handle('models:auto-mmproj', (_e, modelPath: string) => autoMmproj(modelPath))
    // 每个模型的挂载配置（mmproj / LoRA）
    ipcMain.handle('models:mounts', (_e, modelPath: string) => {
      const cfg = settings.get()
      return {
        mmproj: cfg.mmprojByModel[modelPath] ?? '',
        loras: cfg.loraByModel[modelPath] ?? []
      }
    })
    ipcMain.handle(
      'models:set-mounts',
      (_e, modelPath: string, mounts: { mmproj?: string; loras?: { path: string; scale: number }[] }) => {
        const cfg = settings.get()
        if (mounts.mmproj !== undefined) {
          const next = { ...cfg.mmprojByModel }
          if (mounts.mmproj) next[modelPath] = mounts.mmproj
          else delete next[modelPath]
          settings.update({ mmprojByModel: next })
        }
        if (mounts.loras !== undefined) {
          const next = { ...cfg.loraByModel }
          if (mounts.loras.length) next[modelPath] = mounts.loras
          else delete next[modelPath]
          settings.update({ loraByModel: next })
        }
        return true
      }
    )
    // 读取本地图片为 data URL（附图发送用）
    ipcMain.handle('file:image-dataurl', async (_e, filePath: string) => {
      const p = path.resolve(filePath)
      if (!fs.existsSync(p)) throw new Error('文件不存在')
      const st = fs.statSync(p)
      if (st.size > 24 * 1024 * 1024) throw new Error('图片过大（上限 24 MB）')
      const ext = path.extname(p).toLowerCase()
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.webp'
            ? 'image/webp'
            : ext === '.gif'
              ? 'image/gif'
              : ext === '.bmp'
                ? 'image/bmp'
                : 'image/jpeg'
      return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`
    })
    // 附图选择
    ipcMain.handle('dialog:pick-images', async () => {
      if (!win) return []
      const r = await dialog.showOpenDialog(win, {
        title: '选择图片（视觉模型可读）',
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
        properties: ['openFile', 'multiSelections']
      })
      return r.canceled ? [] : r.filePaths
    })
    ipcMain.handle('engine:load', (_e, opts: { modelPath: string; backend: string; contextLength?: number }) =>
      loadModel(opts)
    )
    ipcMain.handle('engine:stop', () => stopModel('手动停止'))

    // ---- 模型下载（任务化：可取消 / 暂停 / 继续） ----
    const modelDownloadHooks = (wc: Electron.WebContents) => ({
      emit: (p: DownloadTaskPayload) => {
        if (!wc.isDestroyed()) wc.send('model:download-progress', { ...p })
      },
      status: (s: string) => {
        if (!wc.isDestroyed()) wc.send('model:download-status', s)
      }
    })
    ipcMain.handle('models:download', async (e, opts: { url: string; fileName?: string }) => {
      const dests = await startModelTask(
        { kind: 'single', url: opts.url, fileName: opts.fileName },
        modelDownloadHooks(e.sender)
      )
      return dests[0]
    })
    ipcMain.handle('models:market-search', (_e, opts) => searchMarket(opts))
    ipcMain.handle('models:market-detail', (_e, source, id: string) => getMarketDetail(source, id))
    ipcMain.handle('models:download-files', async (e, opts: ModelDownloadFilesOptions) => {
      return startModelTask(
        { kind: 'files', files: opts.files, source: opts.source },
        modelDownloadHooks(e.sender)
      )
    })
    ipcMain.handle('download:cancel', (_e, id: string) => {
      // 先按模型任务组寻址（dl-N / model-<file>），回落到通用下载中心
      if (cancelModelTask(id)) return
      downloads.cancel(id)
    })
    ipcMain.handle('download:pause', (_e, id: string) => {
      pauseModelTask(id)
    })
    ipcMain.handle('download:resume', (_e, id: string) => {
      resumeModelTask(id)
    })

    // 删除模型文件（UI 侧有确认）
    ipcMain.handle('models:delete', async (_e, modelPath: string) => {
      const cfg = settings.get()
      const resolved = path.resolve(modelPath)
      if (!resolved.startsWith(path.resolve(cfg.modelsDir))) throw new Error('只能删除模型目录内的文件')
      fs.rmSync(resolved, { force: true })
      return true
    })
    // 在资源管理器中打开模型目录
    ipcMain.handle('models:open-folder', async () => {
      const { shell } = await import('electron')
      await shell.openPath(settings.get().modelsDir)
      return true
    })

    // ---- 文件对话框 ----
    ipcMain.handle('dialog:pick-directory', async () => {
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        properties: ['openDirectory', 'createDirectory']
      })
      return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
    })
    ipcMain.handle('dialog:pick-gguf', async () => {
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        title: '选择 GGUF 模型文件',
        filters: [{ name: 'GGUF 模型', extensions: ['gguf'] }],
        properties: ['openFile']
      })
      return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
    })
    ipcMain.handle('dialog:pick-file', async (_e, opts: { filters: { name: string; extensions: string[] }[] }) => {
      if (!win) return null
      const r = await dialog.showOpenDialog(win, {
        filters: opts?.filters,
        properties: ['openFile']
      })
      return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
    })
    // 导入模型：复制到模型目录（大文件用流式复制 + 进度）
    ipcMain.handle('models:import', async (e, srcPath: string) => {
      const cfg = settings.get()
      const name = path.basename(srcPath)
      const dest = path.join(cfg.modelsDir, name)
      if (fs.existsSync(dest)) return dest
      fs.mkdirSync(cfg.modelsDir, { recursive: true })
      const total = fs.statSync(srcPath).size
      let copied = 0
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(srcPath, { highWaterMark: 4 * 1024 * 1024 })
        const ws = fs.createWriteStream(dest + '.part', { highWaterMark: 4 * 1024 * 1024 })
        rs.on('data', (c: string | Buffer) => {
          copied += typeof c === 'string' ? Buffer.byteLength(c) : c.length
          if (copied % (64 * 1024 * 1024) < 4 * 1024 * 1024) {
            e.sender.send('models:import-progress', { name, copied, total })
          }
        })
        rs.on('error', reject)
        ws.on('error', reject)
        ws.on('finish', resolve)
        rs.pipe(ws)
      })
      fs.renameSync(dest + '.part', dest)
      return dest
    })

    // ---- QuickAsk renderer-owned inference leases ----
    ipcMain.handle('quick:begin', (e) => {
      if (
        !quickWin || quickWin.isDestroyed() || e.sender !== quickWin.webContents ||
        e.senderFrame !== e.sender.mainFrame
      ) {
        throw new Error('速问请求来源无效')
      }
      const st = getEngineState()
      if (st.status !== 'ready' || !st.port) return null
      const id = randomUUID()
      quickInferenceLeases.set(id, { owner: e.sender, release: beginInference() })
      return { id, port: st.port }
    })
    ipcMain.handle('quick:end', (e, id: string) => {
      const lease = quickInferenceLeases.get(id)
      if (!lease || lease.owner !== e.sender || e.senderFrame !== e.sender.mainFrame) return false
      quickInferenceLeases.delete(id)
      lease.release()
      return true
    })

    createWindow()
    createTray()
    // 全局热键：速问窗
    try {
      globalShortcut.register('CommandOrControl+Shift+Space', () => toggleQuickAsk())
    } catch {
      /* 热键被占用时忽略 */
    }
    // GPU 监控 → 渲染端
    gpuListener = (s) => send('gpu:stats', s)
    startGpuMonitor(gpuListener)
    ipcMain.handle('quick:hide', () => {
      quickWin?.hide()
      return true
    })
    ipcMain.handle('quick:copy', (_e, text: string) => {
      const { clipboard } = require('electron') as typeof import('electron')
      clipboard.writeText(text)
      return true
    })
    ipcMain.handle('shell:open-external', async (_e, url: string) => {
      let parsed: URL
      try {
        parsed = new URL(url)
      } catch {
        return false
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
      const { shell } = await import('electron')
      await shell.openExternal(parsed.href)
      return true
    })

    // --load=<模型路径或文件名>：启动即加载模型（也用于自动化测试）
    const loadArg = process.argv.find((a) => a.startsWith('--load='))
    if (loadArg) {
      const target = loadArg.slice('--load='.length)
      const cfg = settings.get()
      const full = path.isAbsolute(target) ? target : path.join(cfg.modelsDir, target)
      setTimeout(() => {
        void import('./services/gpuDetect').then(async ({ chooseBackend }) => {
          const choice = await chooseBackend(cfg.backend)
          try {
            await loadModel({ modelPath: full, backend: choice.backend })
            console.log('[load] ready', full)
          } catch (e) {
            console.error('[load] failed', (e as Error).message)
          }
        })
      }, 500)
    }

    // 连接已启用的 MCP 服务（失败会在状态里显示）
    void mcpConnectEnabled()

    // 按设置自动启动局域网 API
    if (settings.get().apiEnabled) {
      const cfg = settings.get()
      void startApi({ port: cfg.apiPort, allowLan: cfg.apiAllowLan, apiKey: cfg.apiKey }).catch((e) => {
        console.error('[api] 自动启动失败', (e as Error).message)
      })
    }

    // --screenshot=<path>：等界面渲染后截图并退出（UI 自检）
    const shotArg = process.argv.find((a) => a.startsWith('--screenshot='))
    if (shotArg && win) {
      const outPath = shotArg.slice('--screenshot='.length)
      const takeShot = async (): Promise<void> => {
        try {
          await new Promise((r) => setTimeout(r, 4500))
          // 截图时可指定消息区滚动位置：--shot-scroll=top|bottom|<px>
          const scrollArg = process.argv.find((a) => a.startsWith('--shot-scroll='))
          if (scrollArg) {
            const v = scrollArg.slice('--shot-scroll='.length)
            const js = v === 'top' ? "el.scrollTop=0" : v === 'bottom' ? "el.scrollTop=el.scrollHeight" : "el.scrollTop=" + (parseInt(v, 10) || 0)
            await win!.webContents.executeJavaScript(
              "(() => { const el = document.querySelector('.msgs'); if (!el) return false; " + js + "; return true })()"
            )
            await new Promise((r) => setTimeout(r, 500))
          }
          // --shot-js=<file>：截图前执行一段 JS（UI 自检用，如滚动弹窗到工具列表）
          const jsArg = process.argv.find((a) => a.startsWith('--shot-js='))
          if (jsArg) {
            const file = jsArg.slice('--shot-js='.length)
            const code = fs.readFileSync(file, 'utf-8')
            await win!.webContents.executeJavaScript(code)
            await new Promise((r) => setTimeout(r, 500))
          }
          const img = await win!.webContents.capturePage()
          const png = img.toPNG()
          if (png.length > 1000) {
            try {
              const dir = path.dirname(outPath)
              if (dir && !/^[A-Za-z]:[\\/]?$/.test(dir)) fs.mkdirSync(dir, { recursive: true })
            } catch {
              /* 目录已存在或无权限，交给写入报错 */
            }
            fs.writeFileSync(outPath, png)
            console.log('[screenshot] saved', outPath, png.length, 'bytes')
          } else {
            console.error('[screenshot] empty image')
          }
        } catch (e) {
          console.error('[screenshot] failed', (e as Error).message)
        } finally {
          app.exit(0)
        }
      }
      win.webContents.once('did-finish-load', () => {
        void takeShot()
      })
      // 兜底：页面没加载完也强制退出
      setTimeout(() => {
        void takeShot()
      }, 12_000)
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    void stopAll().finally(() => app.quit())
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    if (gpuListener) stopGpuMonitor(gpuListener)
    cancelAllModelTasks()
  })

  app.on('before-quit', (e) => {
    void stopApi()
    mcpDisconnectAll()
    if (getEngineState().status !== 'idle') {
      e.preventDefault()
      void stopAll().finally(() => app.quit())
    }
  })
}
