/**
 * 模型下载任务注册表：把 models:download / models:download-files 的每次调用
 * 包成一个可「取消 / 暂停 / 继续」的任务（此前模型下载根本没接 AbortSignal，
 * 状态条上的取消按钮是空操作）。
 *
 * 语义：
 *  - 取消：abort 当前传输，任务从注册表移除（.part 保留，下次下载自动续传）。
 *  - 暂停：abort 当前传输并保留任务（.part 保留），可点「继续」。
 *  - 继续：按同一参数重跑 downloadModel / downloadModelFiles，
 *    downloadFile 的 Range 续传会从 .part 继续，已完成文件自动跳过。
 *
 * 并发约束：同一任务同一时刻只有一轮传输在跑。暂停后旧一轮的收尾（流销毁、
 * catch 里置状态）可能还没结束，「继续」必须等它完全落定再起新一轮。
 */
import type { ModelDownloadFile, ModelDownloadFilesOptions, MarketSourceChoice } from '../../shared/types'
import { downloadModel, downloadModelFiles } from './modelDownload'

/** model:download-progress 通道的载荷（渲染端按 model-<file> 生成条目 id） */
export interface DownloadTaskPayload {
  /** 任务组 id（一次 download / download-files 调用），取消/暂停/恢复都按它寻址 */
  group: string
  /** 当前正在下载（或最后活动）的文件名 */
  file: string
  received: number
  total: number
  done?: boolean
  paused?: boolean
  cancelled?: boolean
  error?: string
}

export interface DownloadTaskHooks {
  emit: (p: DownloadTaskPayload) => void
  status: (s: string) => void
}

export type DownloadTaskSpec =
  | { kind: 'single'; url: string; fileName?: string; source?: MarketSourceChoice }
  | { kind: 'files'; files: ModelDownloadFile[]; source?: MarketSourceChoice }

export interface DownloadTaskState {
  state: 'active' | 'paused'
  file: string
  received: number
  total: number
}

/** 暂停时 rejected 给等待中的 IPC 调用，与取消/失败区分开 */
export class PausedError extends Error {
  constructor() {
    super('已暂停')
    this.name = 'PausedError'
  }
}

function cancelledError(): Error {
  const err = new Error('已取消')
  err.name = 'CancelledError'
  return err
}

function basename(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

/** 任务身份 = 要落盘的文件集合；与下载源无关（换镜像重试仍是同一批文件） */
function specKey(spec: DownloadTaskSpec): string {
  if (spec.kind === 'single') {
    return `s:${spec.fileName ? basename(spec.fileName) : decodeURIComponent(basename(spec.url.split('#')[0].split('?')[0]) || 'model.gguf')}`
  }
  return `f:${spec.files.map((f) => (f.name ? basename(f.name) : basename(f.url.split('#')[0].split('?')[0]))).join('|')}`
}

interface TaskEntry {
  id: string
  key: string
  spec: DownloadTaskSpec
  controller: AbortController
  state: 'active' | 'paused'
  cancelRequested: boolean
  /** 当前（或最后活动）文件名；进度事件会更新 */
  file: string
  received: number
  total: number
  hooks: DownloadTaskHooks
  /** 当前这一轮传输；暂停/取消后到收尾前仍可能短暂未落定 */
  running: Promise<string[]> | null
  /** 进行中的「继续」流程（合并连续点击） */
  restart: Promise<boolean> | null
}

const tasks = new Map<string, TaskEntry>()
let seq = 0

function safeEmit(entry: TaskEntry, p: DownloadTaskPayload): void {
  try {
    entry.hooks.emit(p)
  } catch {
    /* 渲染窗口可能已关闭 */
  }
}

function safeStatus(entry: TaskEntry, s: string): void {
  try {
    entry.hooks.status(s)
  } catch {
    /* 忽略 */
  }
}

/** 兼容旧的按文件名寻址（渲染端条目 id = model-<file>） */
function findTask(id: string): TaskEntry | undefined {
  const direct = tasks.get(id)
  if (direct) return direct
  if (id.startsWith('model-')) {
    const file = id.slice('model-'.length)
    for (const e of tasks.values()) {
      if (e.file === file) return e
    }
  }
  return undefined
}

function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === 'AbortError' || e.name === 'CanceledError')
}

async function runTask(entry: TaskEntry): Promise<string[]> {
  const { spec, controller } = entry
  try {
    let dests: string[]
    if (spec.kind === 'files') {
      const opts: ModelDownloadFilesOptions & { signal?: AbortSignal } = {
        files: spec.files,
        source: spec.source,
        signal: controller.signal
      }
      dests = await downloadModelFiles(opts, {
        onStatus: (s) => safeStatus(entry, s),
        onProgress: (file, received, total) => {
          entry.file = file
          entry.received = received
          entry.total = total
          safeEmit(entry, { group: entry.id, file, received, total })
        }
      })
    } else {
      const dest = await downloadModel(
        {
          url: spec.url,
          fileName: spec.fileName,
          source: spec.source,
          signal: controller.signal,
          onProgress: (received, total, file) => {
            entry.file = file
            entry.received = received
            entry.total = total
            safeEmit(entry, { group: entry.id, file, received, total })
          }
        },
        (s) => safeStatus(entry, s)
      )
      dests = [dest]
      entry.file = basename(dest)
    }
    if (tasks.get(entry.id) === entry) tasks.delete(entry.id)
    // 有过进度才发完成事件：让渲染端把条目收尾（「已存在」跳过的文件没有条目）
    if (entry.file && (entry.total > 0 || entry.received > 0)) {
      safeEmit(entry, {
        group: entry.id,
        file: entry.file,
        received: entry.total || entry.received,
        total: entry.total,
        done: true
      })
    }
    return dests
  } catch (e) {
    const err = e as Error
    if (entry.cancelRequested) {
      // 任务已取消：把条目收尾（若尚未移除），这一轮只是迟到的收尾
      if (tasks.get(entry.id) === entry) {
        tasks.delete(entry.id)
        safeEmit(entry, {
          group: entry.id,
          file: entry.file,
          received: entry.received,
          total: entry.total,
          cancelled: true
        })
        safeStatus(entry, `已取消：${entry.file}`)
      }
      throw cancelledError()
    }
    if (tasks.get(entry.id) !== entry) throw err
    if (isAbortError(err)) {
      // 暂停：保留任务与 .part，等「继续」
      entry.state = 'paused'
      if (entry.file) {
        safeEmit(entry, {
          group: entry.id,
          file: entry.file,
          received: entry.received,
          total: entry.total,
          paused: true
        })
      }
      safeStatus(entry, `已暂停：${entry.file}`)
      throw new PausedError()
    }
    tasks.delete(entry.id)
    safeEmit(entry, {
      group: entry.id,
      file: entry.file,
      received: entry.received,
      total: entry.total,
      error: err.message
    })
    safeStatus(entry, `下载失败：${err.message}`)
    throw err
  }
}

function initialFile(spec: DownloadTaskSpec): string {
  if (spec.kind === 'single') return basename(spec.fileName || spec.url)
  return basename(spec.files[0]?.name || spec.files[0]?.url || '')
}

/**
 * 启动一个模型下载任务；resolve 于成功（保存路径），暂停/取消/失败时 reject。
 * 同一批文件已有任务时复用：进行中的直接等它，暂停中的顺带继续
 * （否则两个任务会同时写同一个 .part）。
 */
export function startModelTask(spec: DownloadTaskSpec, hooks: DownloadTaskHooks): Promise<string[]> {
  const key = specKey(spec)
  const existing = [...tasks.values()].find((e) => e.key === key)
  if (existing) {
    if (existing.state === 'paused') {
      // 等「继续」换上新一轮传输后再把它的 Promise 交给调用方（旧的已经以暂停落定）
      return resumeModelTask(existing.id).then(() => {
        if (!existing.running) throw new Error('下载任务状态异常')
        return existing.running
      })
    }
    return existing.running ?? Promise.reject(new Error('下载任务状态异常'))
  }
  const id = `dl-${++seq}`
  const entry: TaskEntry = {
    id,
    key,
    spec,
    controller: new AbortController(),
    state: 'active',
    cancelRequested: false,
    file: initialFile(spec),
    received: 0,
    total: 0,
    hooks,
    running: null,
    restart: null
  }
  tasks.set(id, entry)
  entry.running = runTask(entry)
  return entry.running
}

/** 查询任务状态（null = 不存在或已结束） */
export function getModelTask(id: string): DownloadTaskState | null {
  const entry = findTask(id)
  if (!entry) return null
  return { state: entry.state, file: entry.file, received: entry.received, total: entry.total }
}

export function pauseModelTask(id: string): boolean {
  const entry = findTask(id)
  if (!entry || entry.state !== 'active') return false
  entry.state = 'paused'
  entry.controller.abort()
  return true
}

/**
 * 继续已暂停的任务。旧一轮传输要等完全落定（流销毁、catch 跑完）再起新一轮，
 * 否则它的收尾会把新一轮误标成暂停，或在 Windows 上与新句柄抢同一个 .part。
 */
export function resumeModelTask(id: string): Promise<boolean> {
  const entry = findTask(id)
  if (!entry || entry.state !== 'paused') return Promise.resolve(false)
  if (!entry.restart) {
    entry.restart = (async (): Promise<boolean> => {
      const stale = entry.running
      if (stale) await stale.catch(() => undefined)
      if (tasks.get(entry.id) !== entry || entry.state !== 'paused') return false
      entry.state = 'active'
      entry.cancelRequested = false
      entry.controller = new AbortController()
      // 先把界面从「已暂停」切回进行中：重新连源（查文件元数据）可能要等几秒
      safeEmit(entry, {
        group: entry.id,
        file: entry.file,
        received: entry.received,
        total: entry.total,
        paused: false
      })
      safeStatus(entry, `继续下载 ${entry.file}…`)
      entry.running = runTask(entry)
      // 继续启动的这一轮没有调用方在等（原 IPC 调用已按暂停落定为 PausedError），
      // 之后取消/失败时的 rejection 必须在这里消化，否则会成为未处理拒绝。
      void entry.running.catch(() => undefined)
      return true
    })().finally(() => {
      entry.restart = null
    })
  }
  return entry.restart
}

export function cancelModelTask(id: string): boolean {
  const entry = findTask(id)
  if (!entry) return false
  if (entry.state === 'paused') {
    // 暂停中的任务没有在跑的传输（或正在等收尾），直接从注册表移除；
    // 迟到的那一轮收尾会据此报「已取消」，不会再发暂停事件。
    entry.cancelRequested = true
    tasks.delete(entry.id)
    safeEmit(entry, {
      group: entry.id,
      file: entry.file,
      received: entry.received,
      total: entry.total,
      cancelled: true
    })
    safeStatus(entry, `已取消：${entry.file}`)
    return true
  }
  entry.cancelRequested = true
  entry.controller.abort()
  return true
}

/** 退出时丢弃全部任务（进度通道随窗口销毁，注册表不应悬挂） */
export function cancelAllModelTasks(): void {
  for (const id of [...tasks.keys()]) cancelModelTask(id)
}
