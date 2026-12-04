import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './app.css'
import { initI18n } from './i18n'

// 先按保存的语言初始化（缺省中文），再渲染，避免英文用户先看到一闪中文
async function bootstrap(): Promise<void> {
  let code = 'zh-CN'
  try {
    const settings = await window.tern.settings.get()
    if (settings?.language) code = settings.language
  } catch {
    // 设置读取失败时按默认中文启动
  }
  await initI18n(code)

  createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

void bootstrap()
