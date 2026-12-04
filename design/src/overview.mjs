// 设计系统总览：令牌、组件，以及对话页之外的四个页面（模型库 / 知识库 / 生图 / 设置）
import { ic } from './icons.mjs'

const CSS = `
body{overflow:hidden}
.ov{padding:24px 34px;height:100vh;display:flex;flex-direction:column}
.ov-h{display:flex;align-items:baseline;gap:14px;margin-bottom:4px}
.ov-h h1{margin:0;font-size:22px;font-weight:700;letter-spacing:.01em}
.ov-h .lead{color:var(--muted);font-size:13px}
.sec-t{font-size:11.5px;letter-spacing:.1em;color:var(--faint);font-weight:600;margin:18px 0 8px;display:flex;align-items:center;gap:10px;flex:none}
.sec-t::after{content:'';flex:1;height:1px;background:var(--line)}
.card{padding:14px 16px;border-radius:16px}
.row{display:grid;gap:12px}
.lbl{font-size:11.5px;color:var(--faint);font-weight:600;margin-bottom:8px;letter-spacing:.04em}
.sw{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.sw i{display:block;height:40px;border-radius:9px;border:1px solid var(--line)}
.sw small{display:block;font-size:10.5px;color:var(--muted);margin-top:4px;font-family:var(--mono)}
.ty p{margin:0 0 6px;line-height:1.3}
.rad{display:flex;gap:16px;align-items:flex-end}
.rad div{text-align:center;font-size:10.5px;color:var(--muted)}
.rad i{display:block;width:54px;height:36px;background:var(--g1);border:1px solid var(--line2);margin:0 auto 5px}
.cmp{display:grid;grid-template-columns:repeat(4,1fr);gap:14px 16px}
.cmp>div{display:flex;flex-direction:column;gap:7px;align-items:flex-start}
.btn{height:34px;padding:0 16px;border-radius:999px;border:1px solid transparent;display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600}
.btn.pri{color:#fff;background:linear-gradient(135deg,#6d6af8,#a78bfa);box-shadow:0 6px 16px rgba(109,106,248,.4)}
.btn.sec{background:var(--g1);border-color:var(--line2)}
.btn.gho{background:transparent;color:var(--muted)}
.btn.dng{background:rgba(251,113,133,.14);color:#fda4af;border-color:rgba(251,113,133,.3)}
.btn.sm{height:28px;padding:0 12px;font-size:12px}
.inp{height:34px;border-radius:11px;border:1px solid var(--line2);background:rgba(0,0,0,.22);display:flex;align-items:center;padding:0 11px;font-size:13px;color:var(--muted);gap:8px;width:100%}
.inp.u{color:var(--text);border-color:rgba(109,106,248,.6);box-shadow:0 0 0 3px rgba(109,106,248,.18)}
.seg{display:inline-flex;background:rgba(0,0,0,.22);border:1px solid var(--line);border-radius:10px;padding:3px}
.seg span{padding:4px 12px;border-radius:8px;font-size:12px;color:var(--muted)}
.seg .on{background:var(--g3);color:var(--text)}
.swi{width:38px;height:22px;border-radius:999px;background:rgba(255,255,255,.14);position:relative;flex:none}
.swi::after{content:'';position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff}
.swi.on{background:#6d6af8}.swi.on::after{left:19px}
.sld{width:150px;height:4px;border-radius:2px;background:rgba(255,255,255,.14);position:relative;margin:12px 0}
.sld::before{content:'';position:absolute;left:0;top:0;bottom:0;width:45%;border-radius:2px;background:linear-gradient(90deg,#6d6af8,#2dd4bf)}
.sld::after{content:'';position:absolute;left:45%;top:-6px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.4);transform:translateX(-8px)}
.toast{display:flex;align-items:center;gap:10px;padding:9px 14px;border-radius:14px;font-size:13px}
.mrow{display:flex;align-items:center;gap:10px;padding:9px 11px;border-radius:12px;font-size:13px}
.mrow+.mrow{margin-top:4px}
.mrow.sel{background:rgba(109,106,248,.16);box-shadow:inset 0 0 0 1px rgba(109,106,248,.38)}
.mrow b{font-weight:600}
.mrow .dim{margin-left:auto;font-size:12px}
.mnav{display:flex;flex-direction:column;gap:2px}
.mnav a{height:30px;display:flex;align-items:center;padding:0 10px;border-radius:8px;font-size:13px;color:var(--muted)}
.mnav a.active{background:rgba(109,106,248,.18);color:var(--text)}
.pgs{display:grid;grid-template-columns:1fr 1fr;gap:12px;flex:1;min-height:0}
/* 整页导出：自然高度，不做视口裁剪 */
body{overflow:visible!important}.ov{height:auto!important;min-height:100vh}.pgs{min-height:820px}.pg{overflow:visible}
.pg{border-radius:16px;padding:12px 14px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.ph{display:flex;align-items:center;gap:10px;margin-bottom:10px;flex:none}
.ph b{font-size:14px;font-weight:650}
.tabs{display:inline-flex;gap:2px;background:rgba(0,0,0,.22);border:1px solid var(--line);border-radius:9px;padding:3px}
.tabs span{padding:3px 10px;border-radius:7px;font-size:11.5px;color:var(--muted)}
.tabs .on{background:var(--g3);color:var(--text)}
.sub-card{background:rgba(0,0,0,.22);border:1px solid var(--line);border-radius:14px;padding:11px 12px}
.mt{display:flex;gap:5px;margin-top:3px;flex-wrap:wrap}
`

const tagRow = (...tags) => `<div class="mt">${tags.join('')}</div>`

const html = `
<div class="ov">
  <div class="ov-h"><h1>TERN Desktop · 设计系统</h1><span class="lead">Tern Glass · 对话页为基准，其余页面沿用同一套令牌与组件（页面内为示例数据）</span></div>

  <div class="sec-t">01 令牌 TOKENS</div>
  <div class="row" style="grid-template-columns:1.35fr 1fr 1fr;flex:none">
    <div class="card glass">
      <div class="lbl">色彩</div>
      <div class="sw">
        <div><i style="background:#0a0b13"></i><small>bg #0A0B13</small></div>
        <div><i style="background:linear-gradient(180deg,rgba(255,255,255,.07),rgba(255,255,255,.035))"></i><small>glass 7% → 3.5%</small></div>
        <div><i style="background:#eceef6"></i><small>text #ECEEF6</small></div>
        <div><i style="background:#9499b0"></i><small>muted #9499B0</small></div>
        <div><i style="background:linear-gradient(135deg,#6d6af8,#a78bfa)"></i><small>accent #6D6AF8</small></div>
        <div><i style="background:#2dd4bf"></i><small>cuda #2DD4BF</small></div>
        <div><i style="background:#fbbf24"></i><small>warn #FBBF24</small></div>
        <div><i style="background:#fb7185"></i><small>danger #FB7185</small></div>
      </div>
    </div>
    <div class="card glass ty">
      <div class="lbl">字体层级</div>
      <p style="font-size:16px;font-weight:650">标题 16 · SemiBold</p>
      <p style="font-size:14px">正文 14 / 行高 1.6 · Segoe UI + 微软雅黑</p>
      <p style="font-size:12.5px;color:var(--muted)">辅助 12.5 · 说明文字、时间戳</p>
      <p style="font-size:11px;color:var(--faint);letter-spacing:.08em">分组标签 11 · 加宽字距</p>
      <p style="font-family:var(--mono);font-size:12px;color:#c9cdf5;margin:0">数据 12 · Cascadia Code 等宽</p>
    </div>
    <div class="card glass">
      <div class="lbl">圆角 · 间距 · 图标</div>
      <div class="rad">
        <div><i style="border-radius:20px"></i>面板 20</div>
        <div><i style="border-radius:14px"></i>卡片 14</div>
        <div><i style="border-radius:10px"></i>控件 10</div>
        <div><i style="border-radius:999px"></i>胶囊</div>
      </div>
      <div class="dim" style="font-size:12px;margin-top:10px;line-height:1.6">间距刻度 4 / 8 / 12 / 16 / 22<br>线性图标 · 1.75 线宽 · 统一替代 emoji</div>
    </div>
  </div>

  <div class="sec-t">02 组件 COMPONENTS</div>
  <div class="card glass" style="flex:none">
    <div class="cmp">
      <div>
        <div class="lbl">按钮</div>
        <button class="btn pri">${ic('play', 14, 2.2)}加载模型</button>
        <div style="display:flex;gap:6px"><button class="btn sec">卸载</button><button class="btn gho">取消</button></div>
        <button class="btn dng sm">${ic('trash', 13)}删除文件</button>
      </div>
      <div>
        <div class="lbl">标签 · 量化 / 后端 / 状态</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;max-width:250px">
          <span class="tag">Q4_K_M</span><span class="tag tq">三值 TQ1_0</span><span class="tag tq">三值 TQ2_0</span>
          <span class="tag bn">BitNet · 需专用引擎</span><span class="tag">MoE</span><span class="tag">分片 ×5</span>
          <span class="tag acc">CUDA</span><span class="tag acc">Vulkan</span><span class="tag">CPU</span>
        </div>
      </div>
      <div>
        <div class="lbl">输入</div>
        <div class="inp">${ic('search', 14)}搜索会话</div>
        <div class="inp u">Qwen3-4B</div>
        <div class="seg"><span>深色</span><span class="on">浅色</span><span>跟随系统</span></div>
      </div>
      <div>
        <div class="lbl">开关与滑杆</div>
        <div style="display:flex;gap:10px;align-items:center;font-size:12.5px"><span class="swi on"></span>智能体<span class="swi"></span><span style="color:var(--muted)">深度思考</span></div>
        <div class="sld"></div>
        <div class="dim" style="font-size:12px">步数 20</div>
      </div>
      <div>
        <div class="lbl">进度与提示</div>
        <div style="width:210px"><div class="mc2"><span>下载 Qwen3-4B</span><span>63% · 4.8 MB/s</span></div><div class="bar" style="margin:4px 0 8px"><i style="width:63%"></i></div></div>
        <div class="toast glass"><span style="color:var(--ok)">${ic('check', 15, 2.2)}</span>引擎就绪：llama.cpp b9637 · CUDA</div>
        <div class="toast glass" style="color:#fda4af">${ic('warn', 15)}BitNet 模型需先构建 bitnet.cpp</div>
      </div>
      <div>
        <div class="lbl">模型行 · 逐项操作</div>
        <div class="mrow sel"><span class="dot"></span><b>Qwen3-4B</b><span class="tag">Q4_K_M</span><span class="tag acc">CUDA</span><span class="dim">2.50 GB</span></div>
        <div class="mrow" style="background:var(--g1)"><b>BitNet b1.58 2B4T</b><span class="tag bn">i2_s</span><span class="dim">1.19 GB</span></div>
      </div>
      <div>
        <div class="lbl">步骤卡片</div>
        <button class="step"><span class="st">${ic('check', 13, 2.2)}</span>联网搜索「BitNet b1.58 benchmark」<span class="dim">5 条</span><span class="chev">${ic('down', 12)}</span></button>
        <button class="step think"><span class="st">${ic('right', 12)}</span>思考过程<span class="dim">2.1s</span></button>
        <div class="note warn" style="max-width:250px">${ic('warn', 15)}<span>TQ 模型默认走 CPU 加载</span></div>
      </div>
    </div>
  </div>

  <div class="sec-t">03 页面 PAGES</div>
  <div class="pgs">
    <div class="pg card glass">
      <div class="ph"><b>模型</b><div class="tabs"><span class="on">已安装 5</span><span>推荐下载</span><span>三值专区</span></div><span class="sp"></span><button class="chip icon">${ic('search', 14)}</button><button class="chip">${ic('plus', 13, 2.2)}导入 GGUF</button></div>
      <div style="display:grid;grid-template-columns:1.5fr 1fr;gap:10px">
        <div>
          <div class="mrow sel"><span class="dot"></span><div style="min-width:0"><b>Llama3-8B-1.58-100B-tokens-TQ1_0</b>${tagRow('<span class="tag tq">三值 TQ1_0</span><span class="tag">分片 ×5</span><span class="tag">CPU</span>')}</div><span class="dim" style="margin-left:auto">2.21 GB</span></div>
          <div class="mrow" style="background:var(--g1)"><div><b>Qwen3-4B</b>${tagRow('<span class="tag">Q4_K_M</span><span class="tag acc">CUDA</span>')}</div><span class="dim" style="margin-left:auto">2.50 GB</span><button class="btn sec sm">加载</button></div>
          <div class="mrow" style="background:var(--g1)"><div><b>ggml-model-i2_s</b>${tagRow('<span class="tag bn">BitNet</span><span class="tag bn">需 bitnet.cpp</span>')}</div><span class="dim" style="margin-left:auto">1.19 GB</span><button class="btn sec sm">构建引擎</button></div>
        </div>
        <div class="sub-card">
          <div class="lbl" style="margin-bottom:6px">详情 · 已加载</div>
          <div class="mc2" style="margin-bottom:4px"><span>架构</span><span>llama · 32 层</span></div>
          <div class="mc2" style="margin-bottom:4px"><span>量化</span><span>TQ1_0（三值）</span></div>
          <div class="mc2" style="margin-bottom:4px"><span>上下文</span><span>8192 tokens</span></div>
          <div class="mc2"><span>本机实测</span><span>8.4 tok/s · CPU</span></div>
          <div style="display:flex;gap:6px;margin-top:9px"><button class="btn sec sm">卸载</button><button class="btn gho sm">${ic('folder', 13)}打开目录</button></div>
        </div>
      </div>
    </div>

    <div class="pg card glass">
      <div class="ph"><b>知识库</b><span class="dim" style="font-size:12px">4 篇文档 · 38 块</span><span class="sp"></span><button class="chip">${ic('dl', 14)}导入文档</button><button class="chip">${ic('file', 14)}粘贴文本</button><button class="btn pri sm">建立索引</button></div>
      <div style="display:grid;grid-template-columns:1.4fr 1fr;gap:10px">
        <div>
          <div class="mrow" style="background:var(--g1)"><b>三值量化笔记.md</b><span class="tag tq">已索引</span><span class="dim">12 块</span></div>
          <div class="mrow" style="background:var(--g1)"><b>bitnet.cpp 构建记录.txt</b><span class="tag tq">已索引</span><span class="dim">9 块</span></div>
          <div class="mrow" style="background:var(--g1)"><b>产品说明.pdf</b><span class="tag bn">索引中 60%</span><span class="dim">17 块</span></div>
        </div>
        <div class="sub-card">
          <div class="lbl">检索服务</div>
          <div class="mc1"><span class="dot"></span><b>embeddinggemma-300M</b><span class="tag">768 维</span></div>
          <div class="dim" style="font-size:12px;margin-top:6px;line-height:1.6">对话时自动检索并注入上下文 · 语义 + 关键词混合</div>
          <div class="inp" style="margin-top:8px;height:30px">试试搜索：TQ1_0 的速度</div>
        </div>
      </div>
    </div>

    <div class="pg card glass">
      <div class="ph"><b>生图</b><span class="tag acc">Vulkan</span><span class="dim" style="font-size:12px">stable-diffusion-v1-5 · Q4_0</span><span class="sp"></span><button class="chip">${ic('folder', 14)}图片目录</button></div>
      <div style="display:grid;grid-template-columns:1fr 1.1fr;gap:12px;flex:1;min-height:0">
        <div>
          <div class="inp u" style="height:auto;min-height:52px;align-items:flex-start;padding:8px 11px;color:var(--text)">a cozy reading nook by a window, morning light, plants, film grain</div>
          <div style="display:flex;gap:6px;margin-top:8px"><span class="chip on">512 × 768</span><span class="chip">512 × 512</span><span class="chip">768 × 768</span></div>
          <div class="sld" style="width:100%"></div>
          <div class="mc2"><span>步数 20</span><span>CFG 7 · 种子 随机</span></div>
          <button class="btn pri sm" style="margin-top:8px">${ic('image', 13)}生成图片</button>
        </div>
        <div style="position:relative;border-radius:12px;overflow:hidden;border:1px solid var(--line);background:linear-gradient(135deg,#3b2f6b,#1d3a4a 55%,#5a3a2a)">
          <div style="position:absolute;inset:0;display:grid;place-items:center;background:rgba(0,0,0,.35)">
            <div style="text-align:center;font-size:13px">实时预览 · 12 / 20 步<div style="width:190px;margin:8px auto 0"><div class="bar" style="margin:0"><i style="width:60%"></i></div></div></div>
          </div>
        </div>
      </div>
    </div>

    <div class="pg card glass">
      <div class="ph"><b>设置</b><span class="dim" style="font-size:12px">更改即时保存</span></div>
      <div style="display:grid;grid-template-columns:140px 1fr 1fr;gap:12px">
        <div class="mnav"><a class="active">通用</a><a>推理</a><a>局域网 API</a><a>BitNet 引擎</a><a>关于</a></div>
        <div>
          <div class="lbl">常规设置</div>
          <div class="mc2" style="align-items:center;margin-bottom:6px"><span>界面语言</span><span class="inp" style="width:150px;height:28px">简体中文 ${ic('down', 12)}</span></div>
          <div class="mc2" style="align-items:center;margin-bottom:6px"><span>主题</span><span class="seg"><span>深色</span><span class="on">跟随系统</span></span></div>
          <div class="mc2" style="align-items:center"><span>开机自启</span><span class="swi"></span></div>
        </div>
        <div>
          <div class="lbl">推理</div>
          <div class="mc2" style="align-items:center;margin-bottom:6px"><span>后端</span><span class="inp" style="width:150px;height:28px">自动 · CUDA ${ic('down', 12)}</span></div>
          <div class="mc2" style="align-items:center;margin-bottom:6px"><span>上下文长度</span><span class="inp u" style="width:150px;height:28px">8192</span></div>
          <div class="mc2" style="align-items:center"><span>空闲卸载</span><span class="inp" style="width:150px;height:28px">10 分钟</span></div>
        </div>
      </div>
    </div>
  </div>
</div>`


export function overviewHtml(baseCss) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>TERN Desktop · 设计系统</title><style>${baseCss}${CSS}</style></head><body>${html}</body></html>`
}

// 部分一：令牌 + 组件（整页导出用，内容自然高度）
export function overviewPart1(baseCss) {
  const i = html.indexOf('<div class="sec-t">03 页面 PAGES</div>')
  const head = html.slice(0, i)
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>设计系统 · 令牌与组件</title><style>${baseCss}${CSS}body{overflow:visible}.ov{height:auto!important}</style></head><body>${head}</div></body></html>`
}

// 部分二：页面稿（模型库 / 知识库 / 生图 / 设置）
export function overviewPart2(baseCss) {
  const i = html.indexOf('<div class="sec-t">03 页面 PAGES</div>')
  const tail = html.slice(i)
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>设计系统 · 页面</title><style>${baseCss}${CSS}body{overflow:visible}.ov{height:auto!important;padding-top:18px}.pgs{min-height:560px}</style></head><body><div class="ov">${tail}</div></body></html>`
}
