import { useEffect, useState } from 'react'
import type { McpServerConfig, McpServerStatus } from '../../../shared/types'
import Icon from './Icon'
import { t } from '../i18n'

/** 设置 → MCP 工具：服务列表 + 连接状态 + 增删改 */
export default function McpPanel(): React.ReactElement {
  const [servers, setServers] = useState<McpServerConfig[]>([])
  const [status, setStatus] = useState<McpServerStatus[]>([])
  const [edit, setEdit] = useState<McpServerConfig | null>(null)

  const reload = (): void => {
    void window.tern.mcp.state().then((st) => {
      setServers(st.servers)
      setStatus(st.status)
    })
  }

  useEffect(() => {
    reload()
    const off = window.tern.mcp.onStatus((list) => {
      setStatus(list)
      reload()
    })
    return off
  }, [])

  const stOf = (id: string): McpServerStatus | undefined => status.find((x) => x.id === id)

  return (
    <>
      <div className="dim tiny-text" style={{ marginBottom: 8 }}>
        {t('接入外部 MCP 服务（stdio 本地进程或 HTTP 远程），其工具会出现在智能体里')}
      </div>
      <div className="row wrap" style={{ marginTop: 0 }}>
        <button
          className="btn tiny primary"
          onClick={() =>
            setEdit({
              id: `mcp-${Date.now().toString(36)}`,
              name: '',
              transport: 'stdio',
              command: '',
              args: '',
              url: '',
              headers: '',
              enabled: true
            })
          }
        >
          <Icon name="plus" size={13} strokeWidth={2.2} /> {t('添加服务')}
        </button>
      </div>

      <div className="mcp-list">
        {servers.length === 0 && <div className="dim tiny-text">{t('还没有配置 MCP 服务')}</div>}
        {servers.map((sv) => {
          const st = stOf(sv.id)
          const ready = st?.state === 'ready'
          return (
            <div key={sv.id} className="mcp-item">
              <div className="mcp-line">
                <span className={`dot${ready ? '' : ' off'}`} />
                <b>{sv.name || sv.id}</b>
                <span className="tag">{sv.transport}</span>
                <span className={`tag${ready ? ' tq' : st?.state === 'error' ? ' bn' : ''}`}>
                  {ready
                    ? `${st.tools.length} ${t('个工具')}`
                    : st?.state === 'error'
                      ? t('连接失败')
                      : st?.state === 'connecting'
                        ? t('连接中…')
                        : t('未连接')}
                </span>
                <span className="sp" />
                {ready ? (
                  <button className="btn tiny" onClick={() => void window.tern.mcp.disconnect(sv.id)}>
                    {t('断开')}
                  </button>
                ) : (
                  <button
                    className="btn tiny"
                    onClick={() => void window.tern.mcp.connect(sv.id).catch(() => undefined)}
                  >
                    {t('连接')}
                  </button>
                )}
                <button className="icon-btn tiny-btn" title={t('编辑')} onClick={() => setEdit(sv)}>
                  <Icon name="sliders" size={13} />
                </button>
                <button
                  className="icon-btn tiny-btn"
                  title={t('删除')}
                  onClick={() => void window.tern.mcp.remove(sv.id).then(reload)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
              {st?.error && (
                <div className="dim tiny-text" style={{ color: 'var(--rose)' }}>
                  {st.error}
                </div>
              )}
              {ready && st.tools.length > 0 && (
                <div className="mcp-tools">
                  {st.tools.slice(0, 8).map((tool) => (
                    <span key={tool.name} className="tag" title={tool.description}>
                      {tool.name}
                    </span>
                  ))}
                  {st.tools.length > 8 && (
                    <span className="tag" title={st.tools.slice(8).map((x) => x.name).join(', ')}>
                      +{st.tools.length - 8}
                    </span>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {edit && (
        <div className="mcp-edit">
          <div className="kv">
            <span>{t('名称')}</span>
            <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </div>
          <div className="kv">
            <span>{t('传输')}</span>
            <select
              value={edit.transport}
              onChange={(e) => setEdit({ ...edit, transport: e.target.value as 'stdio' | 'http' })}
            >
              <option value="stdio">stdio（本地进程）</option>
              <option value="http">HTTP（远程）</option>
            </select>
          </div>
          {edit.transport === 'stdio' ? (
            <>
              <div className="kv">
                <span>{t('命令')}</span>
                <input
                  placeholder="npx"
                  value={edit.command ?? ''}
                  onChange={(e) => setEdit({ ...edit, command: e.target.value })}
                />
              </div>
              <div className="kv">
                <span>{t('参数')}</span>
                <input
                  placeholder="-y @modelcontextprotocol/server-filesystem D:/docs"
                  value={edit.args ?? ''}
                  onChange={(e) => setEdit({ ...edit, args: e.target.value })}
                />
              </div>
            </>
          ) : (
            <>
              <div className="kv">
                <span>URL</span>
                <input
                  placeholder="https://example.com/mcp"
                  value={edit.url ?? ''}
                  onChange={(e) => setEdit({ ...edit, url: e.target.value })}
                />
              </div>
              <div className="kv">
                <span>{t('请求头')}</span>
                <input
                  placeholder="Authorization: Bearer xxx"
                  value={edit.headers ?? ''}
                  onChange={(e) => setEdit({ ...edit, headers: e.target.value })}
                />
              </div>
            </>
          )}
          <div className="kv">
            <span>{t('启用')}</span>
            <input
              type="checkbox"
              checked={edit.enabled}
              onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })}
            />
          </div>
          <div className="row">
            <button
              className="btn tiny primary"
              onClick={() =>
                void window.tern.mcp.upsert(edit).then(() => {
                  setEdit(null)
                  reload()
                })
              }
            >
              {t('保存')}
            </button>
            <button className="btn tiny" onClick={() => setEdit(null)}>
              {t('取消')}
            </button>
          </div>
        </div>
      )}

      <div className="dim tiny-text" style={{ marginTop: 8 }}>
        {t('stdio 示例：命令 npx，参数 -y @modelcontextprotocol/server-filesystem D:/docs')}
      </div>
    </>
  )
}
