import { execFile } from 'child_process'
import type { BackendChoice, GpuInfo } from '../../shared/types'

export type { BackendChoice, GpuInfo }

function run(cmd: string, args: string[], timeoutMs = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err) reject(err)
      else resolve(stdout)
    })
  })
}

/** 探测 NVIDIA GPU；没有或命令失败都返回 null */
export async function detectNvidia(): Promise<GpuInfo | null> {
  try {
    const out = await run('nvidia-smi', [
      '--query-gpu=name,memory.total,driver_version',
      '--format=csv,noheader'
    ])
    const line = out.trim().split(/\r?\n/)[0]
    if (!line) return null
    const [name, mem, driver] = line.split(',').map((s) => s.trim())
    if (!name) return null
    return {
      vendor: 'nvidia',
      name,
      vramMB: parseInt(mem, 10) || 0,
      driver: driver ?? ''
    }
  } catch {
    return null
  }
}

/** CUDA 驱动版本 → 可用的 CUDA 运行时偏好。老驱动（<580）用 cu12.4 最稳。 */
export function preferredCudaVariant(driver: string): string {
  const major = parseInt(driver.split('.')[0] ?? '0', 10) || 0
  return major >= 580 ? '12.4' : '12.4' // 两者先统一走 12.4，13.x 资产缺失时的兜底由选择器处理
}

/**
 * 后端自动选择：
 *  1) nvidia-smi 可用 → CUDA 优先（资产缺失自动降级 vulkan）
 *  2) 否则 vulkan（N/A/Intel 通用；无独显时 llama.cpp vulkan 包也能 CPU 回退，但纯 CPU 包更稳）
 *  3) 显式设置 backend 时尊重用户
 */
export async function chooseBackend(
  setting: 'auto' | 'cuda' | 'vulkan' | 'cpu'
): Promise<BackendChoice> {
  const gpu = await detectNvidia()
  if (setting !== 'auto') {
    return {
      backend: setting,
      cudaVariant: setting === 'cuda' && gpu ? preferredCudaVariant(gpu.driver) : undefined,
      gpu,
      note: `手动指定 ${setting}`
    }
  }
  if (gpu && gpu.vramMB >= 2048) {
    return {
      backend: 'cuda',
      cudaVariant: preferredCudaVariant(gpu.driver),
      gpu,
      note: `检测到 ${gpu.name}（${gpu.vramMB} MB），优先 CUDA`
    }
  }
  if (gpu) {
    return { backend: 'vulkan', gpu, note: `${gpu.name} 显存较小，走 Vulkan` }
  }
  return { backend: 'cpu', gpu: null, note: '未检测到独立 GPU，使用 CPU (AVX2)' }
}
