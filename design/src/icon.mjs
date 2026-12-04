// 应用图标：TERN 标记 + 方角圆角底
export function iconHtml(bg = 'linear-gradient(135deg,#6d6af8,#a78bfa 60%,#c084fc)') {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:transparent}
  .tile{width:512px;height:512px;border-radius:112px;display:grid;place-items:center;background:${bg};
        box-shadow:inset 0 -12px 40px rgba(0,0,0,.18), inset 0 12px 40px rgba(255,255,255,.18)}
  svg{width:300px;height:300px}
  </style></head><body><div class="tile">
  <svg viewBox="0 0 64 64" fill="none">
    <g stroke="#fff" stroke-width="6.5" stroke-linecap="round">
      <path d="M32 50 L32 31" opacity=".55"/>
      <path d="M32 50 L15 21"/>
      <path d="M32 50 L49 21"/>
    </g>
  </svg></div></body></html>`
}
