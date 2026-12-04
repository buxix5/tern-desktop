/**
 * 粗略统计智能体系统提示的工具说明长度（用于评估 4K/8K 上下文下的占用）。
 * 用法：node scripts/prompt-size.cjs
 */
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'out', 'main', 'index.js'), 'utf8')
const re = /promptLine:\s*("(?:[^"\\]|\\.)*")/g
const lines = [...src.matchAll(re)].map((m) => JSON.parse(m[1]))
const uniq = [...new Set(lines)]
const body = uniq.join('\n')
// 中英混排粗估：英文约 4 字符/token，中文约 1.5 字符/token，这里统一用 3.2 保守估计
console.log(`tool promptLine: ${uniq.length} 条，${body.length} 字符，约 ${Math.ceil(body.length / 3.2)} token`)
