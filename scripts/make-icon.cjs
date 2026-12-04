/**
 * 生成应用图标 build/icon.png（带透明圆角，避免 Windows 把四角渲染成黑边）。
 *
 * 用法（项目根目录）：npx electron scripts/make-icon.cjs [尺寸=1024]
 * 说明：透明窗口渲染与 design/src/icon.mjs 相同的标记，capturePage 输出 RGBA PNG
 * （高分屏下 capturePage 会按 DPI 放大，这里统一 resize 回目标尺寸）；
 * electron-builder 会据此自动生成多尺寸 .ico。
 */
const { app, BrowserWindow } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')

const SIZE = Math.max(256, parseInt(process.argv[2], 10) || 1024)

app.setPath('userData', path.join(os.tmpdir(), 'tern-icon-build'))
app.setPath('sessionData', path.join(os.tmpdir(), 'tern-icon-build'))
app.on('window-all-closed', () => {})

// 与 design/src/icon.mjs 保持一致的视觉：135° 三色渐变 + 圆角方块 + 三笔 TERN 标记
const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 100vw; height: 100vh; background: transparent; overflow: hidden; }
  .tile {
    width: 100vw; height: 100vh; border-radius: 22%;
    display: grid; place-items: center;
    background: linear-gradient(135deg, #6d6af8, #a78bfa 60%, #c084fc);
    box-shadow: inset 0 -2.4vmin 8vmin rgba(0,0,0,.18),
                inset 0 2.4vmin 8vmin rgba(255,255,255,.18);
  }
  svg { width: 58.6vmin; height: 58.6vmin; }
</style></head><body><div class="tile">
  <svg viewBox="0 0 64 64" fill="none">
    <g stroke="#fff" stroke-width="6.5" stroke-linecap="round">
      <path d="M32 50 L32 31" opacity=".55"/>
      <path d="M32 50 L15 21"/>
      <path d="M32 50 L49 21"/>
    </g>
  </svg></div></body></html>`

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    useContentSize: true,
    webPreferences: { backgroundThrottling: false, paintWhenInitiallyHidden: true }
  })
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`)
  await new Promise((r) => setTimeout(r, 900))
  const raw = await win.webContents.capturePage()
  const got = raw.getSize()
  const img =
    got.width === SIZE && got.height === SIZE ? raw : raw.resize({ width: SIZE, height: SIZE, quality: 'best' })
  const png = img.toPNG()
  const out = path.join(__dirname, '..', 'build', 'icon.png')
  fs.writeFileSync(out, png)
  const size = img.getSize()
  console.log(`[icon] ${out} ${size.width}x${size.height} (capture ${got.width}x${got.height}) ${(png.length / 1024) | 0}KB`)
  win.destroy()
  app.exit(0)
})
