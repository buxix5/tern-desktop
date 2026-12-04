import Icon from './Icon'
import ImageGenWorkspace from './ImageGenWorkspace'
import { t } from '../i18n'

/** 本地生图页：sd.cpp CLI，支持参考图、LoRA、实时预览与历史 */
export default function ImagePage(): React.ReactElement {
  return (
    <main className="page-main glass">
      <header className="page-head">
        <div className="page-title">
          <h2>{t('本地生图')}</h2>
          <p className="page-sub">{t('stable-diffusion.cpp · 本地生成，图片保存在本机')}</p>
        </div>
        <div className="page-actions">
          <button className="btn tiny" title={t('打开图片文件夹')} onClick={() => void window.tern.img.openFolder()}>
            <Icon name="folder" size={13} /> {t('打开文件夹')}
          </button>
        </div>
      </header>

      <div className="page-body">
        <ImageGenWorkspace />
      </div>
    </main>
  )
}
