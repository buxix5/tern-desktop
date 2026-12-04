import { useId, useLayoutEffect, useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import Icon from './Icon'
import { t } from '../i18n'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
  className?: string
  style?: CSSProperties
  headerActions?: ReactNode
}

/** Native modal focus containment with the existing mask and panel styling. */
export default function Modal({ title, onClose, children, className = '', style, headerActions }: Props): React.ReactElement {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    const previousFocus = document.activeElement
    dialog.showModal()
    closeRef.current?.focus({ preventScroll: true })

    return () => {
      dialog.close()
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true })
      }
    }
  }, [])

  return (
    <dialog
      ref={dialogRef}
      className="modal-mask"
      aria-labelledby={titleId}
      aria-modal="true"
      style={{ margin: 0, padding: 0, border: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', color: 'inherit' }}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className={`modal glass${className ? ` ${className}` : ''}`} style={style}>
        <div className="modal-head">
          <strong id={titleId}>{title}</strong>
          <div className="row" style={{ marginTop: 0, gap: 6 }}>
            {headerActions}
            <button ref={closeRef} type="button" className="icon-btn" aria-label={t('关闭')} title={t('关闭')} onClick={onClose}>
              <Icon name="x" size={16} />
            </button>
          </div>
        </div>
        {children}
      </div>
    </dialog>
  )
}
