import { useExpandedGroups } from '../hooks/useExpandedGroups'
import { useAppStore, type ShowFilter } from '../store/useAppStore'
import styles from './ReportTable.module.css'

interface FilterBarProps {
  totalCount: number
  brokenCount: number
  warningCount: number
  /** Keys of all currently-visible groups (for Expand All). */
  groupKeys: string[]
  /** Expanded-groups controller from useExpandedGroups. */
  expanded: ReturnType<typeof useExpandedGroups>
}

/**
 * The filter/search/expand-collapse bar above the results table.
 * Extracted from ReportTable for single-responsibility.
 */
export function FilterBar({
  totalCount,
  brokenCount,
  warningCount,
  groupKeys,
  expanded,
}: FilterBarProps) {
  const showFilter = useAppStore((s) => s.showFilter)
  const searchQuery = useAppStore((s) => s.searchQuery)
  const setShowFilter = useAppStore((s) => s.setShowFilter)
  const setSearchQuery = useAppStore((s) => s.setSearchQuery)

  const okCount = totalCount - brokenCount - warningCount

  return (
    <div className={styles.filterBar}>
      <input
        className={styles.searchInput}
        type="text"
        placeholder="Filter by URL or status…"
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        aria-label="Filter results"
      />
      <div className={styles.filterButtons} role="group" aria-label="Show filter">
        {(['all', 'broken', 'warnings', 'ok'] as ShowFilter[]).map((f) => (
          <button
            key={f}
            className={`${styles.filterBtn} ${showFilter === f ? styles.filterBtnActive : ''}`}
            onClick={() => setShowFilter(f)}
          >
            {f === 'all' ? `All (${totalCount})` :
             f === 'broken' ? `Broken (${brokenCount})` :
             f === 'warnings' ? `Warnings (${warningCount})` :
             `OK (${okCount})`}
          </button>
        ))}
      </div>
      <div className={styles.tableActions}>
        <button
          className={styles.tableActionBtn}
          onClick={expanded.expandAll}
          disabled={groupKeys.length === 0}
        >
          Expand All
        </button>
        <button
          className={styles.tableActionBtn}
          onClick={expanded.collapseAll}
          disabled={expanded.expandedGroups.size === 0}
        >
          Collapse All
        </button>
      </div>
    </div>
  )
}
