import { memo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import type { PluggableList } from 'unified'

const remarkPlugins: PluggableList = [remarkGfm]
const rehypePlugins: PluggableList = [[rehypeHighlight, { detect: true, ignoreMissing: true }]]
const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        if (href && /^https?:\/\//i.test(href)) void window.tern.shell.openExternal(href)
      }}
    >
      {children}
    </a>
  )
}

/** Markdown 渲染（GFM + 代码高亮），外部链接在浏览器打开由主进程处理 */
const Markdown = memo(function Markdown({ text }: { text: string }): React.ReactElement {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})

export default Markdown
