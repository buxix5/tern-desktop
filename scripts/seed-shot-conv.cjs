// 截图用：临时插入一条带图片的对话（截图后由调用方删除）
// 用法：node scripts/seed-shot-conv.cjs
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..', 'data', 'conversations')
const png = fs.readFileSync(path.join(__dirname, '..', '.selftest-red-circle.png')).toString('base64')
const id = 'shot-vision-' + Date.now().toString(36)
const now = Date.now()
const conv = {
  id,
  title: '看图：红色圆环',
  createdAt: now - 5000,
  updatedAt: now,
  modelFile: 'SmolVLM-256M-Instruct-Q8_0.gguf',
  messages: [
    {
      id: id + '-u',
      role: 'user',
      content: '这张图里是什么形状、什么颜色？',
      createdAt: now - 4000,
      images: [`data:image/png;base64,${png}`]
    },
    {
      id: id + '-a',
      role: 'assistant',
      content: '图片中是一个**红色圆环**，画在白色背景上。',
      createdAt: now - 2000,
      modelName: 'SmolVLM-256M',
      stats: { generatedTokens: 18, generateMs: 210, tokensPerSecond: 85.7 }
    }
  ]
}
fs.writeFileSync(path.join(root, id + '.json'), JSON.stringify(conv, null, 2))

const idxFile = path.join(root, 'index.json')
const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'))
idx.unshift({ id, title: conv.title, updatedAt: now, messageCount: 2 })
fs.writeFileSync(idxFile, JSON.stringify(idx, null, 2))
console.log(id)
