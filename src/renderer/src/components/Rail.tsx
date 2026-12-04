import Icon, { TernMark } from './Icon'
import { t } from '../i18n'

export type ViewKey = 'chat' | 'models' | 'knowledge' | 'image' | 'translate'

interface Props {
  active: ViewKey
  theme: 'dark' | 'light' | 'minimal-black' | 'minimal-white'
  onNav: (k: ViewKey) => void
  onToggleTheme: () => void
  onOpenSettings: () => void
}

const ITEMS: { key: ViewKey; icon: string; label: string }[] = [
  { key: 'chat', icon: 'chat', label: '对话' },
  { key: 'models', icon: 'layers', label: '模型' },
  { key: 'knowledge', icon: 'book', label: '知识库' },
  { key: 'image', icon: 'image', label: '生图' },
  { key: 'translate', icon: 'globe', label: '翻译' }
]

/** 左侧图标导航栏：视图切换 + 主题 + 设置 */
export default function Rail({ active, theme, onNav, onToggleTheme, onOpenSettings }: Props): React.ReactElement {
  return (
    <nav className="rail glass">
      <div className="logo" title="TERN · 本地 AI">
        <TernMark size={24} />
      </div>
      {ITEMS.map((it) => (
        <button
          key={it.key}
          className={`nav${active === it.key ? ' active' : ''}`}
          title={t(it.label)}
          aria-label={t(it.label)}
          aria-current={active === it.key ? 'page' : undefined}
          onClick={() => onNav(it.key)}
        >
          <Icon name={it.icon} size={20} />
        </button>
      ))}
      <span className="sp" />
      <button
        className="nav"
        title={theme === 'dark' || theme === 'minimal-black' ? t('切换到浅色') : t('切换到深色')}
        onClick={onToggleTheme}
      >
        <Icon name={theme === 'dark' || theme === 'minimal-black' ? 'sun' : 'moon'} size={18} />
      </button>
      <button className="nav" title={t('设置')} onClick={onOpenSettings}>
        <Icon name="sliders" size={19} />
      </button>
    </nav>
  )
}
