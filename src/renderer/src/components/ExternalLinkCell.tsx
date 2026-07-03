import { CopyActionButton } from './CopyActionButton'
import { backend } from '../lib/backend'
import styles from './ExternalLinkCell.module.css'

interface ExternalLinkCellProps {
  /** URL to open in the default browser when clicked. Also used as the copy value. */
  url: string
  /** Display text for the link button (defaults to `url`). */
  label?: string
  /** Tooltip/accessibility label for the copy button. */
  copyLabel?: string
  /** Hide the copy button entirely (e.g. for the Direct-URL-Checks group row). */
  hideCopy?: boolean
  /** Extra class names for the link button (parent CSS module). */
  linkClassName?: string
  /** Extra class names for the copy button (parent CSS module). */
  copyClassName?: string
}

/**
 * A link button that opens `url` externally, optionally paired with a copy
 * button. Replaces the two near-identical open-external + CopyActionButton
 * pairs in ReportTable (GroupRow and ResultRow). The click handler stops
 * propagation so the pair works inside clickable rows.
 */
export function ExternalLinkCell({
  url,
  label,
  copyLabel = 'Copy',
  hideCopy = false,
  linkClassName,
  copyClassName,
}: ExternalLinkCellProps) {
  const linkClasses = linkClassName
    ? `${styles.linkBtn} ${linkClassName}`
    : styles.linkBtn

  return (
    <>
      <button
        className={linkClasses}
        onClick={(e) => {
          e.stopPropagation()
          backend.openExternal(url)
        }}
        title={`Open ${url}`}
      >
        {label ?? url}
      </button>
      {!hideCopy && (
        <CopyActionButton
          value={url}
          label={copyLabel}
          className={copyClassName}
          stopPropagation
        />
      )}
    </>
  )
}
