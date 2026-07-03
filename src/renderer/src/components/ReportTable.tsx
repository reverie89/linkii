import React, { useMemo, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useAppStore, type ColumnKey, CHECKBOX_COLUMN_WIDTH } from '../store/useAppStore'
import {
  selectBrokenResults,
  selectWarningResults,
  selectCurrentResults,
  selectResultTree,
  selectIsFiltering,
} from '../selectors/results'
import { flattenTree, leavesOf, pageKeysOf, type DisplayRow } from '../utils/resultTree'
import { getResultKey } from '../utils/results'
import { useExpandedGroups } from '../hooks/useExpandedGroups'
import { TableHeader } from './TableHeader'
import { FilterBar } from './FilterBar'
import { PageNodeRow } from './PageNodeRow'
import { ResultRow } from './ResultRow'
import styles from './ReportTable.module.css'

const ROW_HEIGHT = 40

/** Sum of every column width, used as the row min-width so header and body
 *  share the same horizontal extent and scroll in lockstep. */
function computeTableWidth(widths: Record<ColumnKey, number>): number {
  return (
    CHECKBOX_COLUMN_WIDTH +
    (Object.keys(widths) as ColumnKey[]).reduce((sum, key) => sum + widths[key], 0)
  )
}

export function ReportTable() {
  const mode = useAppStore((s) => s.mode)
  const setRowsChecked = useAppStore((s) => s.setRowsChecked)
  const selectResult = useAppStore((s) => s.selectResult)
  const columnWidths = useAppStore((s) => s.columnWidths)

  // The tree is built from the FULL result set (breadcrumb structure intact),
  // then pruned by the active filter. Rebuilt on every relevant store change;
  // selectors return by reference so unrelated changes bail out.
  const tree = useAppStore(selectResultTree)
  const filtering = useAppStore(selectIsFiltering)

  const brokenCount = useAppStore((s) => selectBrokenResults(s).length)
  const warningCount = useAppStore((s) => selectWarningResults(s).length)
  const totalCount = useAppStore((s) => selectCurrentResults(s).length)

  // User preference: seed all groups expanded (legacy) or collapsed on first load.
  const startExpanded = useAppStore((s) => s.startExpanded)

  // Page-node keys feed Expand/Collapse All + the expansion-state pruner.
  const allPageKeys = useMemo(() => pageKeysOf(tree), [tree])
  const expanded = useExpandedGroups(allPageKeys, startExpanded)

  const displayRows = useMemo<DisplayRow[]>(
    () => flattenTree(tree, expanded.expandedGroups),
    [tree, expanded.expandedGroups],
  )

  const parentRef = useRef<HTMLDivElement>(null)

  const rowVirtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  })

  const tableWidth = useMemo(() => computeTableWidth(columnWidths), [columnWidths])

  if (totalCount === 0) {
    return (
      <div className={styles.empty}>
        <p>
          {mode === 'crawl'
            ? <>Enter a domain and click <strong>Start Crawl</strong> to begin.</>
            : <>Add URLs and click <strong>Check Links</strong> to start.</>
          }
        </p>
      </div>
    )
  }

  // When filtering, the displayed forest is the pruned one; Expand/Collapse All
  // operates over its page keys. When not filtering, over the full tree's keys.
  const expandAllKeys = filtering ? pageKeysOf(tree) : allPageKeys

  return (
    <div className={styles.tableContainer}>
      <FilterBar
        totalCount={totalCount}
        brokenCount={brokenCount}
        warningCount={warningCount}
        groupKeys={expandAllKeys}
        expanded={expanded}
      />

      <div ref={parentRef} className={styles.scrollContainer}>
        <div style={{ minWidth: tableWidth }}>
          <TableHeader />

          <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const row = displayRows[virtualRow.index]
              const rowStyle: React.CSSProperties = {
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                minWidth: tableWidth,
                height: ROW_HEIGHT,
                transform: `translateY(${virtualRow.start}px)`,
              }

              if (row.type === 'page') {
                const node = row.node
                return (
                  <PageNodeRow
                    key={`page:${node.key}`}
                    node={node}
                    style={rowStyle}
                    filtering={filtering}
                    columnWidths={columnWidths}
                    isExpanded={expanded.expandedGroups.has(node.key)}
                    onToggleExpand={() => expanded.toggleGroup(node.key)}
                    onToggleCheck={(checked) => {
                      setRowsChecked(
                        leavesOf(node).map((leaf) => ({
                          url: leaf.result.url,
                          checkedAt: leaf.result.checkedAt,
                        })),
                        checked,
                      )
                    }}
                    onOpenDetails={(result) => selectResult(getResultKey(result))}
                  />
                )
              }

              const node = row.node
              return (
                <ResultRow
                  key={`link:${node.key}`}
                  node={node}
                  columnWidths={columnWidths}
                  onOpenDetails={(result) => selectResult(getResultKey(result))}
                  style={rowStyle}
                />
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
