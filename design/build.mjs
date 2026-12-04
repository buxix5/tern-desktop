// 组装三套设计稿 + 设计系统总览 → design/out/*.html
// 用法：node design/build.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ic } from './src/icons.mjs'
import { NAV, chatList, composer, messages, modelCard } from './src/content.mjs'
import { overviewHtml, overviewPart1, overviewPart2 } from './src/overview.mjs'
import { logoHtml } from './src/logo.mjs'
import { iconHtml } from './src/icon.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (f) => fs.readFileSync(path.join(here, 'src', f), 'utf8')
const out = path.join(here, 'out')
fs.mkdirSync(out, { recursive: true })

const page = (title, css, body) =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head><body>${body}</body></html>`

// A / C 共用：图标栏 + 上下文面板 + 主区
const threeCol = (themeIcon) => `
<div class="shell">
  <nav class="rail glass">
    <div class="logo">T</div>
    ${NAV.map(([i, l], k) => `<button class="nav${k === 0 ? ' active' : ''}" title="${l}">${ic(i, 20)}</button>`).join('\n    ')}
    <span class="sp"></span>
    <button class="nav" title="切换主题">${ic(themeIcon, 18)}</button>
    <button class="nav" title="设置">${ic('sliders', 19)}</button>
  </nav>
  <aside class="panel glass">
    <div class="p-head"><h1>对话</h1><button class="btn-ic" title="新建对话">${ic('plus', 16, 2.2)}</button></div>
    ${chatList()}
    ${modelCard()}
  </aside>
  <main class="main">
    <div class="inner">
      <header class="top">
        <span class="ttl">三值量化模型对比与实测</span><span class="sub">· 8 条消息</span>
        <span class="sp"></span>
        <button class="pill">${ic('pin', 13)}置顶</button>
        <button class="pill" style="width:28px;padding:0;justify-content:center">${ic('more', 14)}</button>
      </header>
      <section class="msgs">${messages()}</section>
      ${composer()}
    </div>
  </main>
</div>`

// B：文字侧栏 + 主区 + 底部状态栏
const twoCol = `
<div class="shell">
  <aside class="side">
    <div class="brand"><div class="logo">T</div><b>TERN</b><span class="ver">v0.1.0</span></div>
    <nav class="navl">${NAV.map(([i, l], k) => `<a class="${k === 0 ? 'active' : ''}">${ic(i, 16)}${l}<span class="cnt">${['8', '5', '4', '', ''][k]}</span></a>`).join('')}</nav>
    <div class="sec"><span>会话</span><button class="mini">${ic('plus', 13, 2.2)}</button></div>
    ${chatList()}
    <div class="eng">
      <div class="r"><span class="dot"></span><b>Qwen3-4B</b><span class="bdg">Q4_K_M</span><span class="bdg g">CUDA</span></div>
      <div class="r mono"><span class="vram"></span>VRAM 2.1 / 8.0 GB</div>
      <div class="r mono">38 tok/s · 46°C · llama.cpp b9637</div>
    </div>
  </aside>
  <main class="main">
    <header class="top">
      <span class="crumb">对话 / <b>三值量化模型对比与实测</b></span>
      <span class="bdg g">CUDA 12.4</span><span class="bdg">Qwen3-4B · Q4_K_M</span><span class="bdg">38 tok/s</span>
    </header>
    <section class="msgs">${messages()}</section>
    ${composer()}
  </main>
  <footer class="status">
    <span><b>llama.cpp</b> b9637</span><span class="g">CUDA 12.4 · RTX 4060</span>
    <span><span class="vram"></span>VRAM <b>2.1</b> / 8.0 GB</span><span>GPU <b>12%</b> · <b>46°C</b></span>
    <span>Qwen3-4B · <b>38 tok/s</b></span><span>API <b>:8686</b></span>
    <span class="sp"></span><span>workspace/</span>
  </footer>
</div>`

const a = read('a.css')
const b = read('b.css')
const c = read('c.css')

fs.writeFileSync(path.join(out, 'A.html'), page('A · Tern Glass', a, threeCol('sun')))
fs.writeFileSync(path.join(out, 'B.html'), page('B · Studio', b, twoCol))
fs.writeFileSync(path.join(out, 'C.html'), page('C · Daylight', a + c, threeCol('moon')))
fs.writeFileSync(path.join(out, 'overview.html'), overviewHtml(a))
fs.writeFileSync(path.join(out, 'overview1.html'), overviewPart1(a))
fs.writeFileSync(path.join(out, 'overview2.html'), overviewPart2(a))
fs.writeFileSync(path.join(out, 'logo.html'), logoHtml(a))
fs.writeFileSync(path.join(out, 'icon.html'), iconHtml())
console.log('[design] built:', fs.readdirSync(out).filter((f) => f.endsWith('.html')).join(', '))
