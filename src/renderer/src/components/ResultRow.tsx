import type React from 'react'
import {
  Box,
  FileCode,
  Frame,
  Image as ImageIcon,
  Link,
  Palette,
  Video,
} from 'lucide-react'
import { useAppStore, type ColumnKey } from '../store/useAppStore'
import { ElementType, isBroken, isWarning } from '../../../shared/types'
import type { LinkCheckResult } from '../../../shared/types'
import type { LinkNode } from '../utils/resultTree'
import { TREE_INDENT_PX } from '../utils/resultTree'
import { getResultKey } from '../utils/results'
import { formatCheckedAt, formatCheckedAtTime, formatResponseTime } from '../utils/format'
import { StatusBadge } from './StatusBadge'
import { TriStateCheckbox } from './TriStateCheckbox'
import { ExternalLinkCell } from './ExternalLinkCell'
import { getCheckboxColumnStyle, getColumnStyle } from './columnWidths'
import styles from './ReportTable.module.css'

/**
 * The lucide glyph shown next to a result URL, picked by element type so a
 * broken `<img>` is visually distinct from a broken `<a>`/`<script>`/etc.
 * Absent type ⇒ Anchor (the legacy default). All icons accept the same props,
 * so the call site stays uniform.
 */
function elementTypeIcon(et: ElementType | undefined) {
  switch (et) {
    case ElementType.IMAGE:
      return ImageIcon
    case ElementType.MEDIA:
      return Video
    case ElementType.SCRIPT:
      return FileCode
    case ElementType.STYLESHEET:
      return Palette
    case ElementType.IFRAME:
      return Frame
    case ElementType.EMBED:
      return Box
    case ElementType.ANCHOR:
    default:
      return Link
  }
}

export interface ResultRowProps {
  node: LinkNode
  style: React.CSSProperties
  columnWidths: Record<ColumnKey, number>
  onOpenDetails: (result: LinkCheckResult) => void
}

/**
 * A single link result row, rendered as a leaf in the tree. Owns its own
 * checkbox subscription (per-field selector) so only the row that changed
 * re-renders when a checkbox toggles. Shares the ReportTable CSS module.
 */
export function ResultRow({
  node,
  style,
  columnWidths,
  onOpenDetails,
}: ResultRowProps) {
  const result = node.result
  const rowClass = isBroken(result.errorCategory)
    ? styles.rowBroken
    : isWarning(result.errorCategory)
      ? styles.rowWarning
      : styles.rowOk

  const checkedRows = useAppStore((s) => s.checkedRows)
  const toggleRowCheck = useAppStore((s) => s.toggleRowCheck)
  const isRowChecked = checkedRows.has(getResultKey(result))

  const rowClassName = `${styles.row} ${styles.childRow} ${rowClass} ${isRowChecked ? styles.rowChecked : ''}`
  // Broken/warning rows always get a "View" button that opens the details modal.
  const canOpenDetails = isBroken(result.errorCategory) || isWarning(result.errorCategory)

  return (
    <div className={rowClassName} style={style}>
      <div
        className={`${styles.cell} ${styles.cellCheckbox}`}
        style={getCheckboxColumnStyle()}
      >
        <TriStateCheckbox
          state={isRowChecked ? 'checked' : 'unchecked'}
          onChange={() => toggleRowCheck(result.url, result.checkedAt)}
          ariaLabel={`Mark ${result.url} as checked`}
        />
      </div>

      <div className={`${styles.cell} ${styles.cellSn}`} style={getColumnStyle(columnWidths, 'sn')}>
        {result.sn ?? '—'}
      </div>
      <div className={`${styles.cell} ${styles.cellCount}`} style={getColumnStyle(columnWidths, 'count')}>—</div>

      <div
        className={`${styles.cell} ${styles.cellUrl} ${styles.linkUrlCell}`}
        style={{ ...getColumnStyle(columnWidths, 'url'), paddingLeft: 12 + node.depth * TREE_INDENT_PX }}
        title={result.url}
      >
        {(() => {
          const Glyph = elementTypeIcon(result.elementType)
          return <Glyph className={styles.treeGlyph} size={13} aria-hidden />
        })()}
        <div className={styles.linkCellContent}>
          <ExternalLinkCell
            url={result.url}
            label={result.url}
            copyLabel="Copy Link URL"
            copyClassName={styles.tableCopyBtn}
          />
        </div>
      </div>

      <div className={`${styles.cell} ${styles.cellStatus}`} style={getColumnStyle(columnWidths, 'status')}>
        <div className={styles.statusContainer}>
          <StatusBadge result={result} />
        </div>
      </div>
      <div className={`${styles.cell} ${styles.cellTime}`} style={getColumnStyle(columnWidths, 'time')}>
        {formatResponseTime(result.responseTime)}
      </div>
      <div className={`${styles.cell} ${styles.cellScreenshot}`} style={getColumnStyle(columnWidths, 'screenshot')}>
        {canOpenDetails ? (
          <button
            className={styles.screenshotBtn}
            onClick={(e) => {
              e.stopPropagation()
              onOpenDetails(result)
            }}
            title="View details"
            aria-label="View details"
          >
            View
          </button>
        ) : '—'}
      </div>
      <div
        className={`${styles.cell} ${styles.cellTimestamp}`}
        style={getColumnStyle(columnWidths, 'timestamp')}
        title={formatCheckedAt(result.checkedAt)}
      >
        {formatCheckedAtTime(result.checkedAt)}
      </div>
    </div>
  )
}
