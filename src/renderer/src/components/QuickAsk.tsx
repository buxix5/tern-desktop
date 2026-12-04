import { useEffect, useRef, useState } from 'react'

/**
 * 速问窗（全局热键 Ctrl+Shift+Space 唤出）：
 * 输入问题 → 直接调已加载模型的 llama-server → 答案可一键复制到剪贴板。
 * 不做持久化，纯「随手问」场景；Esc 隐藏。
 */
export default function QuickAsk(): React.ReactElement {
  const [input, setInput] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState('')
  const [copied, setCopied] = useState(false)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const requestRef = useRef<{ ctrl: AbortController; release: () => Promise<void> } | null>(null)

  useEffect(() => {
    taRef.current?.focus()
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void window.tern.quick.hide()
    }
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('keydown', esc)
      const request = requestRef.current
      requestRef.current = null
      request?.ctrl.abort()
      void request?.release()
    }
  }, [])

  const ask = async (): Promise<void> => {
    const q = input.trim()
    if (!q || requestRef.current) return
    setBusy(true)
    setAnswer('')
    setInfo('')
    const ctrl = new AbortController()
    let leaseId: string | null = null
    const request = {
      ctrl,
      release: async (): Promise<void> => {
        if (!leaseId) return
        const id = leaseId
        leaseId = null
        try {
          await window.tern.quick.end(id)
        } catch (e) {
          console.error('Failed to release QuickAsk inference lease', e)
        }
      }
    }
    requestRef.current = request
    try {
      const lease = await window.tern.quick.begin()
      leaseId = lease?.id ?? null
      // Unmount or Stop can happen while the main-process lease is being acquired.
      if (ctrl.signal.aborted) return
      if (!lease) {
        setInfo('还没有加载模型 —— 先打开主窗口加载一个模型')
        return
      }
      const res = await fetch(`http://127.0.0.1:${lease.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          model: 'default',
          messages: [{ role: 'user', content: q }],
          stream: true,
          max_tokens: 1024,
          chat_template_kwargs: { enable_thinking: false }
        })
      })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      let acc = ''
      for (;;) {
        const r = await reader.read()
        if (r.done) break
        buf += dec.decode(r.value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          const t = line.trim()
          if (!t.startsWith('data:')) continue
          const p = t.slice(5).trim()
          if (p === '[DONE]') continue
          try {
            const j = JSON.parse(p) as { choices?: { delta?: { content?: string } }[] }
            const c = j.choices?.[0]?.delta?.content
            if (c) {
              acc += c
              if (requestRef.current === request) setAnswer(acc)
            }
          } catch {
            /* 忽略坏分片 */
          }
        }
      }
    } catch (e) {
      if (!ctrl.signal.aborted && requestRef.current === request) {
        setInfo(`失败：${(e as Error).message}`)
      }
    } finally {
      await request.release()
      if (requestRef.current === request) {
        requestRef.current = null
        setBusy(false)
      }
    }
  }

  const copy = async (): Promise<void> => {
    await window.tern.quick.copy(answer)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  return (
    <div className="quick">
      <div className="quick-head">
        <span className="quick-title">速问 · TERN</span>
        <span className="dim tiny-text">Ctrl+Shift+Space 唤出 · Esc 隐藏</span>
      </div>
      <textarea
        ref={taRef}
        className="quick-input"
        rows={2}
        placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void ask()
          }
        }}
      />
      <div className="quick-actions">
        <button className="btn tiny" disabled={!answer} onClick={() => void copy()}>
          {copied ? '已复制' : '复制答案'}
        </button>
        {busy ? (
          <button className="btn tiny" onClick={() => requestRef.current?.ctrl.abort()}>
            停止
          </button>
        ) : (
          <button className="btn tiny primary" disabled={!input.trim()} onClick={() => void ask()}>
            发送
          </button>
        )}
      </div>
      {info && <div className="quick-info dim">{info}</div>}
      <div className="quick-answer">{answer || (busy ? '…' : '')}</div>
    </div>
  )
}
