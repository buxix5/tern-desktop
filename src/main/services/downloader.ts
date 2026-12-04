import * as fs from 'fs'
import * as path from 'path'
import { Readable } from 'stream'
import type { DownloadProgress } from '../../shared/types'

export type { DownloadProgress }

export class CancelledError extends Error {
  constructor() {
    super('已取消')
    this.name = 'CancelledError'
  }
}

/** 停滞判定：20s 无新字节（与安卓版 DownloadSources.STALL_MS 一致） */
const STALL_MS = 20_000

type ProgressListener = (p: DownloadProgress) => void

class DownloadCenter {
  private listeners = new Set<ProgressListener>()
  private active = new Map<string, AbortController>()

  onProgress(fn: ProgressListener): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private emit(p: DownloadProgress): void {
    for (const l of this.listeners) l(p)
  }

  cancel(id: string): void {
    this.active.get(id)?.abort()
  }

  cancelAll(): void {
    for (const c of this.active.values()) c.abort()
  }

  /**
   * 可断点续传的单文件下载（核心策略与安卓版 HttpDownload 一致）：
   * - 先写 `<dest>.part`，达到精确字节数后改名，避免半截文件被当成完整文件
   * - HTTP Range 从 .part 已有大小续传；服务器不支持 Range（返回 200）时自动从头
   * - 停滞 20s → abort 数据流，退避重试最多 4 次；.part 始终保留
   */
  async download(opts: {
    id: string
    label: string
    url: string
    destPath: string
    headers?: Record<string, string>
    signal?: AbortSignal
  }): Promise<void> {
    const { id, label, url, destPath, headers: extraHeaders } = opts
    const partPath = destPath + '.part'
    fs.mkdirSync(path.dirname(destPath), { recursive: true })

    const ctrl = new AbortController()
    this.active.set(id, ctrl)
    if (opts.signal) {
      if (opts.signal.aborted) ctrl.abort()
      else opts.signal.addEventListener('abort', () => ctrl.abort(), { once: true })
    }

    let received = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0
    let total = 0
    const resumed0 = received > 0

    let lastEmitAt = 0
    let lastCount = received
    let lastCountAt = Date.now()
    let lastByteAt = Date.now()
    let watchdog: NodeJS.Timeout | null = null

    const stopWatchdog = (): void => {
      if (watchdog) {
        clearInterval(watchdog)
        watchdog = null
      }
    }

    const emit = (done: boolean, error?: string): void => {
      const now = Date.now()
      const dt = Math.max(200, now - lastCountAt)
      const speed = ((received - lastCount) * 1000) / dt
      lastCount = received
      lastCountAt = now
      this.emit({
        id,
        label,
        url,
        destPath,
        received,
        total,
        speedBps: done ? 0 : Math.max(0, Math.round(speed)),
        done,
        error,
        resumed: resumed0
      })
    }

    const tick = (): void => {
      if (Date.now() - lastEmitAt >= 250) {
        lastEmitAt = Date.now()
        emit(false)
      }
    }

    try {
      for (let attempt = 1; attempt <= 4; attempt++) {
        let out: fs.WriteStream | null = null
        let stream: Readable | null = null
        try {
          const headers: Record<string, string> = { ...(extraHeaders ?? {}) }
          if (received > 0) headers.Range = `bytes=${received}-`

          const res = await fetch(url, { headers, signal: ctrl.signal, redirect: 'follow' })
          if (!res.ok && res.status !== 206) {
            throw new Error(`HTTP ${res.status} ${res.statusText}`)
          }

          const cr = res.headers.get('content-range')
          const cl = res.headers.get('content-length')
          if (cr) {
            const m = /bytes\s+\d+-\d+\/(\d+)/.exec(cr)
            if (m) total = parseInt(m[1], 10)
          } else if (cl) {
            total = received + parseInt(cl, 10)
          }

          // 服务器忽略 Range（返回 200 全量）→ 从头写
          if (res.status === 200 && received > 0) received = 0
          if (total > 0 && received >= total) {
            finish()
            return
          }

          const body = res.body
          if (!body) throw new Error('响应体为空')

          lastByteAt = Date.now()
          lastCount = received
          lastCountAt = lastByteAt
          // 4 MB 写缓冲：默认 16 KB 会在 Windows 用户目录被杀软逐次扫描拖慢约 10 倍
          out = fs.createWriteStream(partPath, {
            flags: received > 0 ? 'a' : 'w',
            highWaterMark: 4 * 1024 * 1024
          })
          stream = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
          stream.on('data', (chunk: Buffer) => {
            received += chunk.length
            lastByteAt = Date.now()
            tick()
          })

          // 停滞看门狗：直接 abort，让数据流报错走统一的 catch → 重试（.part 保留）
          watchdog = setInterval(() => {
            if (Date.now() - lastByteAt > STALL_MS) ctrl.abort()
          }, 2_000)
          watchdog.unref()

          await new Promise<void>((resolve, reject) => {
            stream!.on('error', reject)
            out!.on('error', reject)
            out!.on('finish', resolve)
            stream!.pipe(out!)
          })

          stopWatchdog()
          if (total > 0 && received < total) {
            throw new Error(`提前结束：${received}/${total}`)
          }
          finish()
          return
        } catch (e) {
          stopWatchdog()
          try {
            stream?.destroy()
            out?.destroy()
          } catch {
            /* 忽略销毁错误 */
          }
          if (opts.signal?.aborted) {
            emit(true, '已取消')
            throw new CancelledError()
          }
          if (attempt >= 4) throw e
          // .part 保留，退避后续传
          await new Promise((r) => setTimeout(r, 1000 * attempt))
        }
      }
      throw new Error('下载重试次数用尽')
    } finally {
      this.active.delete(id)
    }

    function finish(): void {
      if (fs.existsSync(partPath)) fs.renameSync(partPath, destPath)
      emit(true)
    }
  }
}

export const downloads = new DownloadCenter()
