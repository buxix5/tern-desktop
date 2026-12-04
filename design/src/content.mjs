// 三个方向共用的页面内容（示例数据），布局与皮肤由各自的 CSS 决定
import { ic } from './icons.mjs'

export const NAV = [
  ['chat', '对话'],
  ['layers', '模型'],
  ['book', '知识库'],
  ['image', '生图'],
  ['globe', '翻译']
]

// [分组, [[标题, 时间, 置顶, 当前]]]
const CHATS = [
  ['置顶', [['Qwen3-4B 首次加载速度', '', true]]],
  [
    '今天',
    [
      ['三值量化模型对比与实测', '14:32', false, true],
      ['帮我写一段 Three.js 星空', '11:08'],
      ['翻译产品说明（英 → 中）', '09:45']
    ]
  ],
  ['昨天', [['Qwen3 在 4060 上能跑多快？', '20:17'], ['整理本周会议纪要', '15:02']]],
  ['更早', [['角色卡导入失败怎么办', '11/28'], ['局域网 API 接入 Open WebUI', '11/26']]]
]

export function chatList() {
  let h = `<div class="search">${ic('search', 15)}<span>搜索会话</span></div><div class="list">`
  for (const [g, items] of CHATS) {
    h += `<div class="group">${g}</div>`
    for (const [t, time, pin, active] of items) {
      h += `<a class="item${active ? ' active' : ''}">${
        pin ? `<span class="pin">${ic('pin', 13)}</span>` : ''
      }<span class="tt">${t}</span><span class="tm">${time}</span></a>`
    }
  }
  return h + '</div>'
}

export function modelCard() {
  return `<div class="model-card">
    <div class="mc1"><span class="dot"></span><b>Qwen3-4B</b><span class="tag">Q4_K_M</span><span class="tag acc">CUDA</span></div>
    <div class="bar"><i style="width:26%"></i></div>
    <div class="mc2"><span>显存 2.1 / 8.0 GB</span><span>38 tok/s · 46°C</span></div>
    <a class="mc-link">切换模型 ${ic('right', 12)}</a>
  </div>`
}

export function messages() {
  return `
  <div class="msg user"><div class="bubble">三值量化（TQ1_0）到底有什么好处？在我的 RTX 4060 上能跑多快？</div></div>

  <div class="msg ai">
    <div class="avatar">IR</div>
    <div class="body">
      <div class="head"><span class="name">TERN</span><span class="meta">14:32 · Qwen3-4B</span></div>
      <div class="steps">
        <button class="step"><span class="st">${ic('check', 13, 2.2)}</span>检索知识库<span class="dim">命中 3 条</span><span class="chev">${ic('right', 12)}</span></button>
        <button class="step"><span class="st">${ic('check', 13, 2.2)}</span>读取 <code>bench-llama3-tq.md</code><span class="chev">${ic('right', 12)}</span></button>
        <button class="step think"><span class="st">${ic('right', 12)}</span>思考过程<span class="dim">2.1s</span></button>
      </div>
      <div class="text">
        <p>三值量化的核心优势是<strong>体积和内存带宽</strong>：权重只取 −1 / 0 / +1，8B 模型能压到约 <strong>2.2 GB</strong>，差不多是 Q4 的一半。</p>
        <ul>
          <li><strong>显存占用低</strong>：Llama3-8B 仅 2.21 GB，6 GB 显卡也能整卡放下</li>
          <li><strong>CPU 可跑</strong>：不依赖 CUDA 内核，笔记本离电也能用</li>
          <li><strong>精度损失小</strong>：与同规模全精度相比，基准差距通常在 1–2 个点以内</li>
        </ul>
        <div class="tbl"><table>
          <thead><tr><th>模型</th><th>量化</th><th>体积</th><th>本机实测</th></tr></thead>
          <tbody>
            <tr><td>Llama3-8B-1.58</td><td><span class="tag tq">TQ1_0</span></td><td>2.21 GB</td><td>8.4 tok/s · CPU</td></tr>
            <tr><td>Qwen3-0.6B</td><td><span class="tag">Q4_K_M</span></td><td>0.48 GB</td><td>96 tok/s · CUDA</td></tr>
            <tr><td>BitNet b1.58 2B4T</td><td><span class="tag bn">i2_s</span></td><td>1.19 GB</td><td>需 bitnet.cpp</td></tr>
          </tbody>
        </table></div>
        <div class="note warn">${ic('warn', 15)}<span>在你的 RTX 4060 上，TQ 模型目前默认走 CPU —— llama.cpp 的 TQ CUDA 内核尚不完整。</span></div>
      </div>
      <div class="foot">
        <span class="dim">38 tok/s · 1,284 tokens · 6.2s</span>
        <span class="acts"><button>${ic('copy', 13)}复制</button><button>${ic('redo', 13)}重新生成</button><button>版本 2/3</button><button>${ic('more', 14)}</button></span>
      </div>
    </div>
  </div>

  <div class="msg user"><div class="bubble">那微软官方的 BitNet 呢？为什么直接加载会失败？</div></div>

  <div class="msg ai">
    <div class="avatar">IR</div>
    <div class="body">
      <div class="head"><span class="name">TERN</span><span class="meta">14:33</span></div>
      <div class="steps">
        <button class="step"><span class="st">${ic('check', 13, 2.2)}</span>读取 引擎日志<span class="chev">${ic('right', 12)}</span></button>
      </div>
      <div class="text">
        <p>因为它用的是 <strong>i2_s</strong> 张量格式（ggml 类型 36）。主线 llama.cpp 已经移除了这个类型——现在 36 号分配给了 <code>IQ4_NL_4_4</code>，所以加载时直接报错：</p>
        <div class="pre">tensor 'blk.0.ffn_down.weight' of type 36 (TYPE_IQ4_NL_4_4 REMOVED)
has 6912 elements per row, not a multiple of block size (0)</div>
        <p style="margin-bottom:0">两条路：在 <strong>设置 → BitNet 引擎</strong> 里构建 bitnet.cpp（需要 clang ≥ 18），或者换用 TQ1_0 / TQ2_0 量化的三值模型 —— 后者主线就能直接跑。</p>
      </div>
      <div class="foot">
        <span class="dim">38 tok/s · 412 tokens · 2.4s</span>
        <span class="acts"><button>${ic('copy', 13)}复制</button><button>${ic('redo', 13)}重新生成</button><button>${ic('more', 14)}</button></span>
      </div>
    </div>
  </div>`
}

export function composer() {
  return `
  <div class="composer glass">
    <div class="draft">帮我把这份对比整理成表格，存到工作区 <code>notes.md</code></div>
    <div class="tools">
      <button class="chip icon" title="附件">${ic('clip', 15)}</button>
      <button class="chip">${ic('layers', 14)}Qwen3-4B${ic('down', 12)}</button>
      <button class="chip on">${ic('zap', 14)}智能体</button>
      <button class="chip">${ic('bulb', 14)}思考</button>
      <button class="chip">${ic('user', 14)}无角色${ic('down', 12)}</button>
      <span class="sp"></span>
      <span class="hint">Enter 发送 · Shift+Enter 换行</span>
      <button class="send">${ic('up', 17, 2.2)}</button>
    </div>
  </div>`
}
