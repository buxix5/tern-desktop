#!/usr/bin/env node
/**
 * 引擎/模型获取 CLI（与应用内同一套代码）：
 *   node scripts/fetch-engine.ts engine [cuda|vulkan|cpu]   安装 llama.cpp（默认按 GPU 自动选）
 *   node scripts/fetch-engine.ts model [url]                下载 GGUF 模型（默认 Qwen3-0.6B Q4_K_M）
 *   node scripts/fetch-engine.ts status                     查看已装引擎与模型
 */
import * as fs from 'fs'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { findCudaRuntimeDlls, findLlamaServer, installFromMirror, type EngineBackend } from '../src/main/services/engineInstall.ts'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA = path.join(APP_ROOT, 'data')
const ENGINES = path.join(DATA, 'engines')
const MODELS = path.join(DATA, 'models')
const DEFAULT_MODEL =
  'https://hf-mirror.com/lmstudio-community/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf'

function detectBackend(): EngineBackend {
  try {
    const { execFileSync } = require('child_process') as typeof import('child_process')
    const out = execFileSync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], {
      timeout: 5000
    }).toString()
    const [name, mem] = out.trim().split('\n')[0].split(',').map((s) => s.trim())
    const mb = parseInt(mem, 10) || 0
    console.log(`GPU: ${name} ${mb}MB`)
    return mb >= 2048 ? 'cuda' : 'vulkan'
  } catch {
    return 'cpu'
  }
}

function fmtMB(n: number): string {
  return (n / 1e6).toFixed(0)
}

async function cmdEngine(arg?: string): Promise<void> {
  const backend = (arg as EngineBackend) ?? detectBackend()
  console.log(`后端：${backend.toUpperCase()}`)
  console.log(`CUDA 运行时目录：${findCudaRuntimeDlls() ?? '未找到'}`)
  let lastLine = 0
  const result = await installFromMirror({
    enginesRoot: ENGINES,
    backend,
    onStatus: (s) => console.log(`· ${s}`),
    onProgress: (received, total) => {
      if (Date.now() - lastLine > 3000) {
        lastLine = Date.now()
        process.stdout.write(`  ${fmtMB(received)} / ${total ? fmtMB(total) : '?'} MB\r`)
      }
    }
  })
  console.log(`\n完成：${result.version}（${result.backend}，源 ${result.source}）`)
  console.log(`llama-server：${result.serverPath}`)
  if (result.note) console.log(`备注：${result.note}`)
}

async function cmdModel(arg?: string): Promise<void> {
  const url = arg ?? DEFAULT_MODEL
  const name = url.split('/').pop()!.split('?')[0]
  const dest = path.join(MODELS, name)
  if (fs.existsSync(dest)) {
    console.log(`已存在：${dest}`)
    return
  }
  fs.mkdirSync(MODELS, { recursive: true })
  // 同源多备份
  const sources = url.includes('hf-mirror')
    ? [url, url.replace('hf-mirror.com', 'huggingface.co')]
    : [url]
  const { downloadFile } = await import('../src/main/services/engineInstall.ts')
  let lastErr: Error | null = null
  for (const s of sources) {
    try {
      // HF 源：取精确大小 + sha256 校验（内联实现，避免跨模块导入）
      const ref = hfRef(s)
      const meta = ref ? await hfMeta(s.split('/').slice(0, 3).join('/'), ref) : null
      if (meta) console.log(`大小 ${(meta.size / 1e6).toFixed(0)} MB${meta.sha256 ? '，含 SHA-256 校验' : ''}`)
      console.log(`下载 ${name} …`)
      let lastLine = 0
      await downloadFile({
        url: s,
        dest,
        expectedSize: meta?.size,
        sha256: meta?.sha256,
        onProgress: (r, t) => {
          if (Date.now() - lastLine > 3000) {
            lastLine = Date.now()
            process.stdout.write(`  ${fmtMB(r)} / ${t ? fmtMB(t) : '?'} MB\r`)
          }
        }
      })
      console.log(`\n完成：${dest}`)
      return
    } catch (e) {
      lastErr = e as Error
      console.log(`\n源失败：${lastErr.message}`)
    }
  }
  throw lastErr
}

function cmdStatus(): void {
  const enginesRoot = path.join(ENGINES, 'llama.cpp')
  if (fs.existsSync(enginesRoot)) {
    for (const v of fs.readdirSync(enginesRoot)) {
      const s = findLlamaServer(path.join(enginesRoot, v))
      if (s) console.log(`引擎：${v} → ${s}`)
    }
  }
  if (fs.existsSync(MODELS)) {
    for (const f of fs.readdirSync(MODELS)) {
      const st = fs.statSync(path.join(MODELS, f))
      if (st.isFile()) console.log(`模型：${f}（${(st.size / 1e9).toFixed(2)} GB）`)
    }
  }
}

function hfRef(url: string): { repo: string; revision: string; file: string } | null {
  const m = /^https:\/\/(?:huggingface\.co|hf-mirror\.com)\/([^/]+\/[^/]+)\/resolve\/([^/]+)\/(.+)$/.exec(
    url.split('#')[0]
  )
  return m ? { repo: m[1], revision: m[2], file: m[3] } : null
}

async function hfMeta(
  base: string,
  ref: { repo: string; revision: string; file: string }
): Promise<{ size: number; sha256?: string } | null> {
  try {
    const res = await fetch(`${base}/api/models/${ref.repo}/tree/${ref.revision}?recursive=true`, {
      signal: AbortSignal.timeout(20000)
    })
    if (!res.ok) return null
    const items = (await res.json()) as { path?: string; size?: number; lfs?: { oid?: string; size?: number } }[]
    const hit = items.find((i) => i.path === ref.file) ?? items.find((i) => i.path?.endsWith('/' + ref.file))
    if (!hit) return null
    const size = hit.lfs?.size ?? hit.size
    if (!size) return null
    return { size, sha256: hit.lfs?.oid && /^[0-9a-f]{64}$/i.test(hit.lfs.oid) ? hit.lfs.oid : undefined }
  } catch {
    return null
  }
}

const [, , cmd, arg] = process.argv
if (cmd === 'engine') await cmdEngine(arg)
else if (cmd === 'model') await cmdModel(arg)
else if (cmd === 'status') cmdStatus()
else {
  console.log('用法：node scripts/fetch-engine.ts engine [cuda|vulkan|cpu] | model [url] | status')
  process.exit(1)
}
