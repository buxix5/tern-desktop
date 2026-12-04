// Logo / 命名方案图：3 个候选标识 + 应用图标在小尺寸下的辨识度检查
const mark = (inner, bg = 'linear-gradient(135deg,#6d6af8,#a78bfa)') =>
  `<div class="app" style="background:${bg}">${inner}</div>`

// A · TERN：三条笔触呈扇形 → 燕鸥展翅 / 三值（−1、0、+1）
const ternMark = (c1 = '#fff') => `
<svg viewBox="0 0 64 64" fill="none">
  <g stroke="${c1}" stroke-width="6.5" stroke-linecap="round">
    <path d="M32 50 L32 30" opacity=".55"/>
    <path d="M32 50 L14 20" />
    <path d="M32 50 L50 20" />
  </g>
</svg>`

// B · LUMEN：光圈叶片（虹膜/光圈）
const lumenMark = () => `
<svg viewBox="0 0 64 64" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round">
  <circle cx="32" cy="32" r="18" opacity=".45"/>
  <path d="M32 14 L46 40"/>
  <path d="M46 40 L18 40"/>
  <path d="M18 40 L32 14" opacity=".7"/>
</svg>`

// C · PRISM：棱镜 → 一道光分成三色
const prismMark = () => `
<svg viewBox="0 0 64 64" fill="none" stroke-linecap="round" stroke-width="5">
  <path d="M24 14 L24 50" stroke="#fff"/>
  <path d="M24 32 L46 20" stroke="#7dd3fc"/>
  <path d="M24 34 L46 32" stroke="#fff"/>
  <path d="M24 36 L46 46" stroke="#fca5a5"/>
</svg>`

const CARD = (badge, name, cn, tag, icon, bg, desc) => `
<div class="cand">
  <div class="row">
    ${mark(icon, bg)}
    <div>
      <div class="name">${name}</div>
      <div class="cn">${cn}</div>
    </div>
    <span class="badge">${badge}</span>
  </div>
  <div class="tags">
    <span class="tm">${tag}</span>
  </div>
  <p class="desc">${desc}</p>
  <div class="sizes">
    <span>16</span><i style="width:16px;height:16px;border-radius:4px;background:${bg}">${icon.replace('stroke-width="6.5"', 'stroke-width="8"').replace('stroke-width="5"', 'stroke-width="7"')}</i>
    <span>24</span><i style="width:24px;height:24px;border-radius:6px;background:${bg}">${icon}</i>
    <span>32</span><i style="width:32px;height:32px;border-radius:8px;background:${bg}">${icon}</i>
    <span class="dim">小尺寸辨识度</span>
  </div>
</div>`

const html = `
<div class="sheet">
  <div class="head">
    <h1>新标识方案</h1>
    <p>三个候选：名称、字标、应用图标。推荐 <b>TERN</b> —— 既是 ternary（三值）的缩写，也是海鸟「燕鸥」，
       三条笔触同时对应三值权重的 −1 / 0 / +1，抽象到 16px 仍然立得住。</p>
  </div>

  <div class="grid">
    ${CARD(
      '推荐',
      'TERN',
      '燕鸥 · 三值',
      'ternary → TERN｜三条笔触 = −1 / 0 / +1',
      ternMark(),
      'linear-gradient(135deg,#4f46e5,#8b5cf6)',
      '最短、最好念，和最强的差异化能力（三值量化）同名。字标全部大写、字距加宽，稳。'
    )}
    ${CARD(
      '',
      'LUMEN',
      '流明 · 光',
      '流明（光通量）｜光圈 = 虹膜',
      lumenMark(),
      'linear-gradient(135deg,#0ea5e9,#6366f1)',
      '延续原品牌的「虹膜 / 光圈」意象，偏硬件与大厂感；缺点是与多个产品重名。'
    )}
    ${CARD(
      '',
      'PRISM',
      '棱镜 · 三色',
      '棱镜｜一道光分三色',
      prismMark(),
      'linear-gradient(135deg,#111827,#334155)',
      '棱镜意象直观；三色光正好对应三种推理后端（CUDA / Vulkan / CPU）。'
    )}
  </div>

  <div class="wordmark">
    <span class="wm">TERN</span>
    <span class="wmsub">本地 AI · 数据不出电脑</span>
    <span class="wm2">GEO / SLAB 两种排法</span>
    <span class="wm3">TERN</span>
  </div>

  <div class="note">
    <b>应用到哪里：</b>窗口标题、托盘、关于页、会话面板顶部、安装包名称；数据目录为应用同级的 data/，模型与设置不丢。
  </div>
</div>`

export function logoHtml(baseCss) {
  const css = `${baseCss}
  body{overflow:auto;background:#0a0b13;color:#eceef6}
  .sheet{max-width:1180px;margin:0 auto;padding:38px 44px 48px}
  .head h1{margin:0 0 6px;font-size:26px;letter-spacing:.01em}
  .head p{margin:0 0 26px;color:#9499b0;font-size:13.5px;line-height:1.7;max-width:860px}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
  .cand{border:1px solid rgba(255,255,255,.09);border-radius:20px;padding:18px;background:linear-gradient(180deg,rgba(255,255,255,.06),rgba(255,255,255,.03))}
  .row{display:flex;align-items:center;gap:14px;position:relative}
  .app{width:56px;height:56px;border-radius:16px;display:grid;place-items:center;box-shadow:0 10px 24px rgba(0,0,0,.35)}
  .app svg{width:34px;height:34px}
  .name{font-size:20px;font-weight:750;letter-spacing:.14em}
  .cn{font-size:11.5px;color:#9499b0;letter-spacing:.06em}
  .badge{position:absolute;right:0;top:0;font-size:10.5px;font-weight:700;color:#0a0b13;background:#34d399;border-radius:999px;padding:2px 8px}
  .tags{margin:14px 0 8px}
  .tm{font-family:ui-monospace,Consolas,monospace;font-size:10.5px;color:#a5b4fc;background:rgba(109,106,248,.14);border-radius:999px;padding:3px 9px}
  .desc{margin:0;font-size:12.8px;line-height:1.65;color:#9499b0}
  .sizes{display:flex;align-items:center;gap:10px;margin-top:14px;padding-top:12px;border-top:1px dashed rgba(255,255,255,.1)}
  .sizes span{font-size:10.5px;color:#5d6279}
  .sizes i{display:grid;place-items:center;overflow:hidden}
  .sizes i svg{width:80%;height:80%}
  .wordmark{display:flex;align-items:baseline;gap:14px;margin:34px 0 0;padding:26px 22px;border:1px solid rgba(255,255,255,.09);border-radius:20px}
  .wm{font-size:44px;font-weight:800;letter-spacing:.28em}
  .wmsub{font-size:13px;color:#9499b0}
  .wm2{margin-left:auto;font-size:11px;color:#5d6279}
  .wm3{font-size:30px;font-weight:600;letter-spacing:.42em;color:#c7c9d9}
  .note{margin-top:18px;font-size:12.5px;color:#9499b0;line-height:1.7}
  .note b{color:#eceef6}
  `
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>新标识方案</title><style>${css}</style></head><body>${html}</body></html>`
}
