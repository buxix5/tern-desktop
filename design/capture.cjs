// 用 Electron 把 design/out/*.html 渲染成 PNG（离屏窗口截图）
// 用法（项目根目录）：npx electron design/capture.cjs [A,B,C,overview1,overview2]
const { app, BrowserWindow } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')

// 独立的 userData，避免碰到正式应用的配置/模型目录
app.setPath('userData', path.join(os.tmpdir(), 'tern-design-capture'))
app.setPath('sessionData', path.join(os.tmpdir(), 'tern-design-capture'))

const out = path.join(__dirname, 'out')
const SIZES = { A: [1440, 960], B: [1440, 960], C: [1440, 960], overview1: [1440, 760], overview2: [1440, 700], logo: [1240, 900], icon: [512, 512] }
const only = process.argv.slice(2).filter((a) => SIZES[a])

// 每张图渲染完会销毁窗口；阻止「窗口全关即退出」的默认行为
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  for (const name of only.length ? only : Object.keys(SIZES)) {
    const [w, h] = SIZES[name]
    const win = new BrowserWindow({
      width: w,
      height: h,
      show: false,
      useContentSize: true,
      backgroundColor: '#000000',
      webPreferences: { backgroundThrottling: false, paintWhenInitiallyHidden: true }
    })
    await win.loadFile(path.join(out, `${name}.html`))
    await new Promise((r) => setTimeout(r, 900))
    const img = await win.webContents.capturePage()
    const png = img.toPNG()
    const size = img.getSize()
    const file = path.join(out, `${name}.png`)
    fs.writeFileSync(file, png)
    console.log(`[design] ${file} ${size.width}x${size.height} ${(png.length / 1024) | 0}KB`)
    win.destroy()
  }
  app.quit()
})
