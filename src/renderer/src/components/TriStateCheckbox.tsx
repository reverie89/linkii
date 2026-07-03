import type { CSSProperties } from 'react'
import styles from './TriStateCheckbox.module.css'

export type CheckboxState = 'checked' | 'unchecked' | 'indeterminate'

interface TriStateCheckboxProps {
  /** Visual + logical state. `indeterminate` renders the dash. */
  state: CheckboxState
  /** Fired on user toggle. For indeterminate, a click selects (checked=true). */
  onChange: (checked: boolean) => void
  /** Optional accessible label. */
  ariaLabel?: string
  /** Extra class names from the parent's CSS module (e.g. for sizing in a table cell). */
  className?: string
  /** Stop click propagation — useful when the checkbox sits inside a clickable row. */
  stopPropagation?: boolean
}

/**
 * A checkbox that supports a third "indeterminate" visual state via the native
 * `indeterminate` DOM property. Replaces the three near-identical inline
 * checkbox implementations that were in ReportTable (header / group / row).
 */
export function TriStateCheckbox({
  state,
  onChange,
  ariaLabel,
  className,
  stopPropagation = false,
}: TriStateCheckboxProps) {
  const classes = className ? `${styles.checkboxInput} ${className}` : styles.checkboxInput

  return (
    <input
      type="checkbox"
      className={classes}
      checked={state === 'checked'}
      ref={(input) => {
        if (input) {
          input.indeterminate = state === 'indeterminate'
        }
      }}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation()
      }}
      onChange={(e) => onChange(e.target.checked)}
      aria-label={ariaLabel}
      style={INPUT_STYLE}
    />
  )
}

// Match the existing `transform: translateY(1px)` from ReportTable.module.css.
const INPUT_STYLE: CSSProperties = { transform: 'translateY(1px)' }
