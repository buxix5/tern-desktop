import * as fs from 'fs'
import * as path from 'path'

export interface StorageLayout {
  appDir: string
  dataDir: string
}

export function storageLayout(appDir: string): StorageLayout {
  return {
    appDir: path.resolve(appDir),
    dataDir: path.join(path.resolve(appDir), 'data')
  }
}

/** Only rewrite paths beneath an owned root, including object keys used for model mounts. */
export function remapPaths(value: unknown, from: string, to: string): unknown {
  const remap = (text: string): string => {
    const relative = path.relative(from, text)
    if (!path.isAbsolute(text) || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return text
    return path.join(to, relative)
  }
  if (typeof value === 'string') return remap(value)
  if (Array.isArray(value)) return value.map((item) => remapPaths(item, from, to))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [remap(key), remapPaths(item, from, to)]))
  }
  return value
}

function writeJson(file: string, value: unknown): void {
  const temporary = `${file}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf-8')
  fs.renameSync(temporary, file)
}

/** Create the portable data directory and keep stored paths in sync if data/ moved. */
export function prepareStorage(layout: StorageLayout): void {
  const { appDir, dataDir } = layout
  fs.mkdirSync(appDir, { recursive: true })
  fs.accessSync(appDir, fs.constants.W_OK)

  // Safety net: the installer stages data beside the install dir during an
  // upgrade. If its restore step failed, put the folder back on next launch.
  const staged = path.join(path.dirname(appDir), 'TERN-data-preserve')
  if (!fs.existsSync(dataDir) && fs.existsSync(staged)) {
    try {
      fs.renameSync(staged, dataDir)
      console.log('[storage] restored staged data from', staged)
    } catch (error) {
      console.error('[storage] failed to restore staged data', staged, error)
    }
  }

  fs.mkdirSync(dataDir, { recursive: true })
  const marker = path.join(dataDir, '.storage.json')
  if (fs.existsSync(marker)) {
    const previous = JSON.parse(fs.readFileSync(marker, 'utf-8')) as { root?: string }
    const settingsFile = path.join(dataDir, 'settings.json')
    if (previous.root && path.resolve(previous.root) !== path.resolve(dataDir) && fs.existsSync(settingsFile)) {
      const config = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'))
      writeJson(settingsFile, remapPaths(config, previous.root, dataDir))
    }
    writeJson(marker, { ...previous, root: dataDir })
  } else {
    writeJson(marker, { root: dataDir })
  }
  for (const directory of ['cache', 'logs', 'temp', 'crash-dumps']) {
    fs.mkdirSync(path.join(dataDir, directory), { recursive: true })
  }
}
