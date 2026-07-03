import { useAppStore, type ColumnKey } from '../store/useAppStore'
import { selectFilteredResults, selectHeaderCheckboxState } from '../selectors/results'
import { getResultKey } from '../utils/results'
import { TriStateCheckbox } from './TriStateCheckbox'
import { ResizeHandle } from './ResizeHandle'
import { getCheckboxColumnStyle, getColumnStyle } from './columnWidths'
import styles from './ReportTable.module.css'

/**
 * The resizable column header row of the results table. Extracted from
 * ReportTable so the column header markup + resize wiring lives in one place.
 * Column widths are read from the store and applied inline so the header
 * aligns with body rows regardless of the scroll position.
 */
export function TableHeader() {
  const headerCheckboxState = useAppStore(selectHeaderCheckboxState)
  // The filtered row keys, passed to `toggleAllRows` so the store doesn't have
  // to re-derive (and import) a selector to decide which rows to flip.
  const filteredKeys = useAppStore((s) => selectFilteredResults(s).map(getResultKey))
  const toggleAllRows = useAppStore((s) => s.toggleAllRows)
  const columnWidths = useAppStore((s) => s.columnWidths)
  const setColumnWidth = useAppStore((s) => s.setColumnWidth)

  const resize = (key: ColumnKey) => (
    <ResizeHandle width={columnWidths[key]} onResize={(w) => setColumnWidth(key, w)} />
  )

  return (
    <div className={styles.header}>
      <div
        className={`${styles.headerCell} ${styles.cellCheckbox}`}
        style={getCheckboxColumnStyle()}
      >
        <TriStateCheckbox
          state={headerCheckboxState}
          onChange={() => toggleAllRows(filteredKeys)}
          ariaLabel="Select all visible links"
        />
      </div>
      <div
        className={`${styles.headerCell} ${styles.cellSn}`}
        style={getColumnStyle(columnWidths, 'sn')}
        title="Sequential number assigned by the crawler"
      >
        S/N
        {resize('sn')}
      </div>
      <div
        className={`${styles.headerCell} ${styles.cellCount}`}
        style={getColumnStyle(columnWidths, 'count')}
        title="Number of links on this page"
      >
        Count
        {resize('count')}
      </div>
      <div
        className={`${styles.headerCell} ${styles.cellUrl}`}
        style={getColumnStyle(columnWidths, 'url')}
        title="Link URL"
      >
        URL
        {resize('url')}
      </div>
      <div
        className={`${styles.headerCell} ${styles.cellStatus}`}
        style={getColumnStyle(columnWidths, 'status')}
        title="HTTP status"
      >
        Status
        {resize('status')}
      </div>
      <div
        className={`${styles.headerCell} ${styles.cellTime}`}
        style={getColumnStyle(columnWidths, 'time')}
        title="Response time"
      >
        Time
        {resize('time')}
      </div>
      <div
        className={`${styles.headerCell} ${styles.cellScreenshot}`}
        style={getColumnStyle(columnWidths, 'screenshot')}
      >
        Details
        {resize('screenshot')}
      </div>
      <div
        className={`${styles.headerCell} ${styles.cellTimestamp}`}
        style={getColumnStyle(columnWidths, 'timestamp')}
        title="Time the link was checked"
      >
        Checked At
        {resize('timestamp')}
      </div>
    </div>
  )
}
