import type React from 'react'
import { ChevronDown, ChevronRight, Map, FileText } from 'lucide-react'
import { type ColumnKey } from '../store/useAppStore'
import type { LinkCheckResult } from '../../../shared/types'
import type { PageNode } from '../utils/resultTree'
import { TREE_INDENT_PX } from '../utils/resultTree'
import { formatCheckedAt, formatCheckedAtTime, formatResponseTime } from '../utils/format'
import { isBroken, isWarning } from '../../../shared/types'
import { TriStateCheckbox } from './TriStateCheckbox'
import { StatusBadge } from './StatusBadge'
import { ExternalLinkCell } from './ExternalLinkCell'
import { getCheckboxColumnStyle, getColumnStyle } from './columnWidths'
import styles from './ReportTable.module.css'

export interface PageNodeRowProps {
  node: PageNode
  style: React.CSSProperties
  /** Whether a filter/search is currently narrowing results. Drives the Count
   *  cell's `n/total` display only — expand/collapse works the same either way. */
  filtering: boolean
  columnWidths: Record<ColumnKey, number>
  isExpanded: boolean
  onToggleExpand: () => void
  onToggleCheck: (checked: boolean) => void
  onOpenDetails: (result: LinkCheckResult) => void
}

/**
 * A collapsible row representing one page in the crawl tree (a crawled page, a
 * synthetic Check-URLs seed root, or a sitemap-source root). Renders the page's
 * own status + aggregated descendant counts, a tri-state checkbox over all
 * descendant leaves, and a ▾/▸ toggle. Shares the ReportTable CSS module so
 * header, page and link rows all use the same cell widths.
 */
export function PageNodeRow({
  node,
  style,
  filtering,
  columnWidths,
  isExpanded,
  onToggleExpand,
  onToggleCheck,
  onOpenDetails,
}: PageNodeRowProps) {
  const { result, counts, matchedCount } = node
  const isSitemap = node.isSitemap === true
  const displayLabel = isSitemap ? `Sitemap: ${node.url}` : node.url
  const hasChildren = node.children.length > 0

  const rowClassName = [
    styles.row,
    styles.groupRow,
    node.checkboxState === 'checked' ? styles.groupRowChecked : '',
    node.checkboxState === 'indeterminate' ? styles.groupRowPartial : '',
  ]
    .filter(Boolean)
    .join(' ')

  const canOpenDetails = result != null && (isBroken(result.errorCategory) || isWarning(result.errorCategory))

  // Count cell: "n/total" when filtering (matched/total), else total only.
  const countDisplay = filtering ? `${matchedCount}/${counts.total}` : `${counts.total}`

  return (
    <div
      className={rowClassName}
      style={style}
      onClick={hasChildren ? onToggleExpand : undefined}
      role={hasChildren ? 'button' : undefined}
      tabIndex={hasChildren ? 0 : undefined}
      onKeyDown={(e) => {
        if (!hasChildren) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onToggleExpand()
        }
      }}
    >
      <div
        className={`${styles.cell} ${styles.cellCheckbox}`}
        style={getCheckboxColumnStyle()}
      >
        <TriStateCheckbox
          state={node.checkboxState}
          onChange={onToggleCheck}
          ariaLabel={`Select all links under ${displayLabel}`}
          stopPropagation
        />
      </div>

      <div className={`${styles.cell} ${styles.cellSn}`} style={getColumnStyle(columnWidths, 'sn')}>
        {result ? (result.sn ?? '—') : '—'}
      </div>
      <div className={`${styles.cell} ${styles.cellCount}`} style={getColumnStyle(columnWidths, 'count')}>
        {countDisplay}
      </div>

      <div
        className={`${styles.cell} ${styles.cellUrl} ${styles.pageUrlCell}`}
        style={{ ...getColumnStyle(columnWidths, 'url'), paddingLeft: 12 + node.depth * TREE_INDENT_PX }}
        title={isSitemap ? `Sitemap: ${node.url}` : node.url}
      >
        {hasChildren && (
          <button
            type="button"
            className={styles.expandBtn}
            onClick={(e) => {
              e.stopPropagation()
              onToggleExpand()
            }}
            aria-label={isExpanded ? `Collapse ${displayLabel}` : `Expand ${displayLabel}`}
          >
            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
        {isSitemap ? (
          <Map className={styles.treeGlyph} size={13} aria-hidden />
        ) : (
          <FileText className={styles.treeGlyph} size={13} aria-hidden />
        )}
        <div className={styles.pageCellContent}>
          {isSitemap ? (
            <ExternalLinkCell
              url={node.url}
              label={node.url}
              copyLabel="Copy Sitemap URL"
              copyClassName={styles.tableCopyBtn}
            />
          ) : (
            <ExternalLinkCell
              url={node.url}
              label={node.url}
              copyLabel="Copy Page URL"
              copyClassName={styles.tableCopyBtn}
            />
          )}
        </div>
      </div>

      <div className={`${styles.cell} ${styles.cellStatus}`} style={getColumnStyle(columnWidths, 'status')}>
        {result ? (
          <div className={styles.statusContainer}><StatusBadge result={result} /></div>
        ) : (
          <div className={styles.groupStatusSummary}>
            <span className={styles.groupStatOk}>{counts.ok} OK</span>
            <span className={styles.groupStatWarning}>{counts.warning} WARN</span>
            <span className={styles.groupStatBroken}>{counts.broken} ERR</span>
          </div>
        )}
      </div>
      <div className={`${styles.cell} ${styles.cellTime}`} style={getColumnStyle(columnWidths, 'time')}>
        {result ? formatResponseTime(result.responseTime) : '—'}
      </div>
      <div className={`${styles.cell} ${styles.cellScreenshot}`} style={getColumnStyle(columnWidths, 'screenshot')}>
        {canOpenDetails && result ? (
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
        title={formatCheckedAt(node.latestCheckedAt)}
      >
        {formatCheckedAtTime(node.latestCheckedAt)}
      </div>
    </div>
  )
}
