import { isBroken, isWarning, LinkCheckStep } from '../../../shared/types'
import type { LinkCheckResult } from '../../../shared/types'
import type { AppState } from '../store/useAppStore'
import { getResultKey } from '../utils/results'
import {
  buildResultTree,
  pruneTree,
  type TreeNode,
} from '../utils/resultTree'

/**
 * Derived store selectors. Pure functions of `AppState` — no state mutation,
 * no IPC. Kept separate from the store so the store owns only state + actions
 * (Single Responsibility) and these can be unit-tested in isolation.
 *
 * Note: filtering is intentionally not memoized here; callers that need to
 * avoid recomputation should pass the selector into `useAppStore(s => …)` so
 * Zustand's reference-equality bailout applies.
 */

/** Results for the currently active mode (check → urlCheckResults, crawl → crawlResults). */
export const selectCurrentResults = (state: AppState): LinkCheckResult[] => {
  return state.mode === 'check' ? state.urlCheckResults : state.crawlResults
}

/**
 * The live result row currently shown in the screenshot modal, resolved from
 * `selectedResultKey` against the active results array. Re-derived on every
 * store change so the modal reacts to step updates (e.g. a screenshot
 * finishing) without the store needing to sync a separate snapshot. Returns
 * `null` when nothing is selected or the row no longer exists.
 */
export const selectSelectedResult = (state: AppState): LinkCheckResult | null => {
  if (!state.selectedResultKey) return null
  return (
    selectCurrentResults(state).find(
      (r) => getResultKey(r) === state.selectedResultKey,
    ) ?? null
  )
}

/** Results to export — currently identical to selectCurrentResults. */
export const selectResultsForExport = (state: AppState): LinkCheckResult[] => {
  return selectCurrentResults(state)
}

export const selectBrokenResults = (state: AppState) =>
  selectCurrentResults(state).filter((r) => isBroken(r.errorCategory))

export const selectWarningResults = (state: AppState) =>
  selectCurrentResults(state).filter((r) => isWarning(r.errorCategory))

const selectOkResults = (state: AppState) =>
  selectCurrentResults(state).filter((r) => !isBroken(r.errorCategory) && !isWarning(r.errorCategory))

/**
 * Per-stage counts over the result array, for the progress text. Counts four
 * buckets: `checking` (HTTP in flight), `screenshots` (screenshot capture
 * underway — throttled to concurrency 1, so it can hold rows for a while), and
 * `completed`. Transient `STARTED` rows (never emitted today) count in none of
 * them, so `checking + screenshots + completed` may be briefly less than
 * `total`. Crucially, a row mid-screenshot is NOT counted as completed.
 * Derived from the same array the table renders, so it can never drift out of
 * sync with the displayed rows.
 */
interface StageCounts {
  checking: number
  screenshots: number
  completed: number
  total: number
}

/**
 * Shared stage bucketing behind `selectStageCounts`. Takes the already-derived
 * result array so the selector stays a thin wrapper (CLAUDE.md §DRY).
 */
function countStages(results: LinkCheckResult[]): StageCounts {
  let checking = 0
  let screenshots = 0
  let completed = 0
  for (const r of results) {
    switch (r.currentStep) {
      case LinkCheckStep.HTTP_REQUEST:
      case LinkCheckStep.HTTP_COMPLETE:        checking++; break
      case LinkCheckStep.SCREENSHOT_START:
      case LinkCheckStep.SCREENSHOT_COMPLETE:  screenshots++; break
      case LinkCheckStep.COMPLETE:             completed++; break
      default:                                 break // STARTED (never emitted) — not counted
    }
  }
  return { checking, screenshots, completed, total: results.length }
}

export const selectStageCounts = (state: AppState): StageCounts =>
  countStages(selectCurrentResults(state))

/**
 * Filtered results for the flat views (counts, status-filter buttons, header
 * checkbox, export scope). NOTE: the tree view does NOT use this — it builds
 * from `selectCurrentResults` and prunes via `selectResultTree` so ancestor
 * pages stay visible when a filter is active.
 */
export const selectFilteredResults = (state: AppState): LinkCheckResult[] => {
  let base: LinkCheckResult[]
  switch (state.showFilter) {
    case 'broken':   base = selectBrokenResults(state); break
    case 'warnings': base = selectWarningResults(state); break
    case 'ok':       base = selectOkResults(state); break
    default:         base = selectCurrentResults(state)
  }

  if (state.searchQuery.trim()) {
    base = base.filter((r) => resultMatchesSearch(r, state.searchQuery))
  }

  return base
}

/** Search match predicate (URL / specific error / status). */
function resultMatchesSearch(r: LinkCheckResult, query: string): boolean {
  const q = query.toLowerCase()
  return (
    r.url.toLowerCase().includes(q) ||
    r.errorDetails.specificError.toLowerCase().includes(q) ||
    (r.status !== null && String(r.status).includes(q))
  )
}

/**
 * Identity keys of results matching the active filter + search, or `null` when
 * no filter is active (show=all, no search). Drives tree pruning: only nodes
 * whose leaf key ∈ this set (plus their ancestor pages) survive.
 */
export const selectMatchKeys = (state: AppState): Set<string> | null => {
  const filtering =
    state.showFilter !== 'all' || state.searchQuery.trim().length > 0
  if (!filtering) return null

  let base: LinkCheckResult[]
  switch (state.showFilter) {
    case 'broken':   base = selectBrokenResults(state); break
    case 'warnings': base = selectWarningResults(state); break
    case 'ok':       base = selectOkResults(state); break
    default:         base = selectCurrentResults(state)
  }
  if (state.searchQuery.trim()) {
    base = base.filter((r) => resultMatchesSearch(r, state.searchQuery))
  }
  return new Set(base.map(getResultKey))
}

/**
 * The crawl tree for the results table, built from the FULL result set (so the
 * breadcrumb structure stays intact) and pruned by the active filter. Honours
 * `checkedRows` for tri-state checkboxes. Returned by reference so components
 * can bail out of re-renders via Zustand's equality check.
 *
 * When `newResultsOnTop` is set, the source array is reversed before the tree
 * is built so newer results surface first (both as roots and within each page
 * bucket's sibling list). This is a display concern only — export order, counts,
 * and checkbox logic all read the un-reversed array.
 */
export const selectResultTree = (state: AppState): TreeNode[] => {
  const full = selectCurrentResults(state)
  const ordered = state.newResultsOnTop ? [...full].reverse() : full
  const tree = buildResultTree(ordered, state.checkedRows)
  return pruneTree(tree, selectMatchKeys(state), state.checkedRows)
}

/** Whether a filter/search is currently narrowing the results. */
export const selectIsFiltering = (state: AppState): boolean => {
  return state.showFilter !== 'all' || state.searchQuery.trim().length > 0
}

/** Tri-state of the header checkbox over the currently filtered rows. */
export const selectHeaderCheckboxState = (
  state: AppState,
): 'checked' | 'unchecked' | 'indeterminate' => {
  const filteredResults = selectFilteredResults(state)
  const filteredKeys = filteredResults.map((r) => `${r.url}:${r.checkedAt}`)

  if (filteredKeys.length === 0) {
    return 'unchecked'
  }

  const allSelected = filteredKeys.every((key) => state.checkedRows.has(key))
  const someSelected = filteredKeys.some((key) => state.checkedRows.has(key))

  if (allSelected) {
    return 'checked'
  } else if (someSelected) {
    return 'indeterminate'
  } else {
    return 'unchecked'
  }
}
