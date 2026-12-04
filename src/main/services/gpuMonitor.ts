/**
 * GPU 监控：每 3 秒轮询 nvidia-smi，把显存/利用率/温度推给界面。
 * 没有 NVIDIA GPU 时返回 available:false（界面隐藏面板）。
 */
import { execFile } from 'child_process'
import type { GpuStats } from '../../shared/types'

export type { GpuStats }

function run(cmd: string, args: string[], timeoutMs = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(stdout)
    )
  })
}

let timer: NodeJS.Timeout | null = null
let listeners = new Set<(s: GpuStats) => void>()

async function poll(): Promise<GpuStats> {
  try {
    const out = await run('nvidia-smi', [
      '--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu',
      '--format=csv,noheader,nounits'
    ])
    const [name, used, total, util, temp] = out.trim().split('\n')[0].split(',').map((s) => s.trim())
    return {
      available: true,
      name,
      vramUsedMB: parseInt(used, 10),
      vramTotalMB: parseInt(total, 10),
      utilizationPct: parseInt(util, 10),
      temperatureC: parseInt(temp, 10),
      ts: Date.now()
    }
  } catch {
    return { available: false, ts: Date.now() }
  }
}

export function startGpuMonitor(onStats: (s: GpuStats) => void): void {
  listeners.add(onStats)
  if (timer) return
  const tick = async (): Promise<void> => {
    const s = await poll()
    for (const l of listeners) l(s)
  }
  void tick()
  timer = setInterval(() => void tick(), 3000)
  timer.unref()
}

export function stopGpuMonitor(onStats: (s: GpuStats) => void): void {
  listeners.delete(onStats)
  if (listeners.size === 0 && timer) {
    clearInterval(timer)
    timer = null
  }
}
