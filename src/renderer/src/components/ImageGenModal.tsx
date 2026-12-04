import Icon from './Icon'
import Modal from './Modal'
import ImageGenWorkspace from './ImageGenWorkspace'
import { t } from '../i18n'

interface Props {
  open: boolean
  onClose: () => void
}

/** 本地生图弹窗：sd.cpp CLI，支持参考图、LoRA、实时预览与历史 */
export default function ImageGenModal({ open, onClose }: Props): React.ReactElement | null {
  if (!open) return null
  return (
    <Modal
      title={t('本地生图')}
      onClose={onClose}
      className="wide"
      headerActions={
        <button className="icon-btn" title={t('打开图片文件夹')} onClick={() => void window.tern.img.openFolder()}>
          <Icon name="folder" size={15} />
        </button>
      }
    >
      <div className="modal-body">
        <ImageGenWorkspace />
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>
          {t('关闭')}
        </button>
      </div>
    </Modal>
  )
}
