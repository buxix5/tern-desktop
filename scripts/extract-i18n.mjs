#!/usr/bin/env node
/**
 * 从安卓版资源提取 7 语言文案 → src/renderer/src/locales/<lang>.json
 *
 * 键是「区域_简中md5[:6]」，例如 chat_859362 —— 键稳定，可直接复用，
 * 便于后续跟安卓版同步。本脚本：
 *   1. 解析 values/strings.xml（简中，默认）→ 建立 key → 中文 映射
 *   2. 解析 values-<lang>/strings.xml → key → 该语言 映射（缺失回落中文）
 *   3. 输出 locales/<lang>.json（扁平 key→text）
 *   4. 额外输出 locales/_curated.json：为桌面版界面挑出的常用词（按中文原文匹配）
 *
 * 用法：node scripts/extract-i18n.mjs <安卓仓库根>
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = process.argv[2]
if (!ROOT) {
  console.error('用法：node scripts/extract-i18n.mjs <安卓仓库根>')
  process.exit(1)
}
const RES = path.join(ROOT, 'app/src/main/res')
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src/renderer/src/locales')

const LANGS = [
  { dir: 'values', code: 'zh-CN' },
  { dir: 'values-en', code: 'en' },
  { dir: 'values-es', code: 'es' },
  { dir: 'values-de', code: 'de' },
  { dir: 'values-hi', code: 'hi' },
  { dir: 'values-ja', code: 'ja' },
  { dir: 'values-zh-rTW', code: 'zh-TW' }
]

/** 解析 strings.xml（简单正则：够用，资源没有嵌套标签转义之外的复杂结构） */
function parseStrings(file) {
  const xml = fs.readFileSync(file, 'utf-8')
  const map = new Map()
  const re = /<string\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/string>/g
  let m
  while ((m = re.exec(xml))) {
    let text = m[2]
      .replace(/\\n/g, '\n')
      .replace(/\\'/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/\\"/g, '"')
      .trim()
    // 去掉 Android 占位符样式 %1$s → {0}
    text = text.replace(/%(\d+)\$s/g, '{$1}').replace(/%(\d+)\$d/g, '{$1}')
    map.set(m[1], text)
  }
  return map
}

/** 桌面版界面常用词：按中文原文找键，确保多语言一致 */
const CURATED_ZH = [
  '对话', '模型', '设置', '下载', '加载', '卸载', '取消', '确定', '删除', '编辑', '保存',
  '复制', '重命名', '置顶', '发送', '停止', '思考', '新对话', '导入', '搜索', '知识库',
  '角色卡', '智能体', '工具', '翻译', '生图', '记忆', '语言', '主题', '关于', '退出',
  '下载模型', '推荐', '已安装', '内存', '上下文', '温度', '导出', '清空', '历史', '回收站'
]

function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const zh = parseStrings(path.join(RES, 'values/strings.xml'))
  console.log(`简中 keys: ${zh.size}`)

  // 反向：中文原文 → key（同文多条取第一条）
  const byZh = new Map()
  for (const [k, v] of zh) if (!byZh.has(v)) byZh.set(v, k)

  const curated = {}
  for (const word of CURATED_ZH) {
    const key = byZh.get(word)
    if (key) curated[word] = key
  }
  console.log(`curated 命中: ${Object.keys(curated).length}/${CURATED_ZH.length}`)
  fs.writeFileSync(path.join(OUT, '_curated.json'), JSON.stringify(curated, null, 2), 'utf-8')

  for (const { dir, code } of LANGS) {
    const file = path.join(RES, dir, 'strings.xml')
    const dict = code === 'zh-CN' ? zh : defaultToEn(parseStrings(file), zh)
    const obj = Object.fromEntries(dict)
    fs.writeFileSync(path.join(OUT, `${code}.json`), JSON.stringify(obj), 'utf-8')
    console.log(`${code}: ${dict.size} keys → locales/${code}.json`)
  }

  // 打印几个样例，便于人工核对
  for (const w of ['模型', '设置', '加载']) {
    const k = curated[w]
    if (!k) continue
    const row = LANGS.map(({ dir, code }) => {
      const file = path.join(RES, dir, 'strings.xml')
      const d = code === 'zh-CN' ? zh : parseStrings(file)
      return `${code}=${d.get(k) ?? ''}`
    })
    console.log(`${w} (${k}): ${row.join(' | ')}`)
  }
}

/** 缺失项回落到简中（各语言文件键集合基本一致） */
function defaultToEn(dict, zh) {
  for (const [k, v] of zh) if (!dict.has(k)) dict.set(k, v)
  return dict
}

main()
