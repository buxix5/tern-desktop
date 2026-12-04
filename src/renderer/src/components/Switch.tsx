import { useId } from 'react'

interface Props {
  checked: boolean
  onChange: (checked: boolean) => void
  /** 无障碍标签 */
  label: string
  disabled?: boolean
}

/** 拨动开关（替代设置里的裸 checkbox） */
export default function Switch({ checked, onChange, label, disabled }: Props): React.ReactElement {
  const id = useId()
  return (
    <label className={`switch${checked ? ' on' : ''}${disabled ? ' disabled' : ''}`} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </label>
  )
}
