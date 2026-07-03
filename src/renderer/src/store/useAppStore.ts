import { createWithEqualityFn } from 'zustand/traditional'
import { persist } from 'zustand/middleware'
import { shallow } from 'zustand/shallow'
import type { LinkCheckResult, ProgressUpdate, StepUpdate } from '../../../shared/types'
import {
  applyScreenshotRetry,
  applyStepToResults,
  getResultKey,
  upsertResult,
  withDefaultCompleteStep,
} from '../utils/results'
import { backend } from '../lib/backend'

export type ExportStatus = 'idle' | 'processing' | 'completed' | 'error'
export type ShowFilter = 'all' | 'broken' | 'warnings' | 'ok'
export type AppMode = 'check' | 'crawl'

/** Resizable table column keys. The checkbox column is intentionally excluded.
 *  `foundOn` was merged into `url` (single indented URL column carrying the
 *  depth/glyph/expand-toggle) when the table moved to the recursive tree view. */
export type ColumnKey =
  | 'sn'
  | 'count'
  | 'url'
  | 'status'
  | 'time'
  | 'screenshot'
  | 'timestamp'

/** Default pixel widths, matching the original CSS values. */
export const DEFAULT_COLUMN_WIDTHS: Record<ColumnKey, number> = {
  sn: 76,
  count: 60,
  url: 520,
  status: 120,
  time: 80,
  screenshot: 90,
  timestamp: 110,
}

/** Fixed (non-resizable) checkbox column width. */
export const CHECKBOX_COLUMN_WIDTH = 36

type NoticeVariant = 'success' | 'warning' | 'error'

export interface Notice {
  id: string
  variant: NoticeVariant
  title: string
  message?: string
  detail?: string
  createdAt: number
}

export type NoticeInput = Omit<Notice, 'id' | 'createdAt'>

export interface AppState {
  // Mode
  mode: AppMode
  crawlDomain: string

  // URL input (check mode)
  urls: string[]

  // Run option: also discover + check non-anchor resources (images, scripts,
  // stylesheets, etc.) discovered on the entered/crawled pages. Off by default
  // — checking every <img>/<script> greatly increases URLs-per-page and runtime.
  // Session-only (run inputs are not persisted, matching `urls`/`crawlDomain`).
  checkResources: boolean
  setCheckResources: (v: boolean) => void

  // Check/crawl state - updated for parallel operations
  isProcessing: boolean
  isCancelling: boolean
  isPaused: boolean
  progress: ProgressUpdate | null
  stepProgress: Record<string, StepUpdate>

  // Separate result arrays for each operation type
  urlCheckResults: LinkCheckResult[]
  crawlResults: LinkCheckResult[]

  // Per-row screenshot-retry in-flight flags, keyed by getResultKey. Drives the
  // "Retrying…" state + disabled button in DetailsModal. Session-only.
  screenshotRetrying: Record<string, boolean>

  // UI state
  // Identity key (see getResultKey) of the result shown in the screenshot
  // modal. Stored as a key rather than a snapshot so the modal re-derives the
  // live row from the results array and reacts to step updates (e.g. a
  // screenshot finishing) without extra sync wiring.
  selectedResultKey: string | null
  showFilter: ShowFilter
  searchQuery: string
  exportStatus: ExportStatus
  exportError: string | null

  // User preferences (the only persisted slice — see the `persist` middleware
  // partialize below). Defaults preserve the pre-preferences UX.
  startExpanded: boolean
  newResultsOnTop: boolean

  // Notice modal (blocking acknowledgment overlay)
  notices: Notice[]

  // Column width state (session-only, not persisted)
  columnWidths: Record<ColumnKey, number>
  setColumnWidth: (col: ColumnKey, width: number) => void

  // Checkbox state (UI-only row selection, not exported)
  checkedRows: Set<string>
  toggleRowCheck: (url: string, checkedAt: string) => void
  setRowsChecked: (rows: Array<{ url: string; checkedAt: string }>, checked: boolean) => void
  /** Toggle every key in `keys` together: check all if not all are selected, else uncheck all. */
  toggleAllRows: (keys: string[]) => void

  // Actions
  setMode: (mode: AppMode) => void
  setCrawlDomain: (domain: string) => void
  addUrls: (urls: string[]) => void
  removeUrl: (url: string) => void
  clearUrlCheckResults: () => Promise<void>
  clearCrawlResults: () => Promise<void>
  setProcessing: (val: boolean) => void
  setCancelling: (val: boolean) => void
  setPaused: (val: boolean) => void
  updateProgress: (p: ProgressUpdate) => void
  updateStepProgress: (step: StepUpdate) => void
  addUrlCheckResult: (r: LinkCheckResult) => void
  addCrawlResult: (r: LinkCheckResult) => void
  /** Re-attempt screenshot capture for one result; folds the outcome into the row. */
  retryScreenshot: (result: LinkCheckResult) => Promise<void>
  /** Set the modal to the result identified by `key` (null closes it). */
  selectResult: (key: string | null) => void
  setShowFilter: (f: ShowFilter) => void
  setSearchQuery: (q: string) => void
  setExportStatus: (s: ExportStatus, error?: string) => void
  setStartExpanded: (v: boolean) => void
  setNewResultsOnTop: (v: boolean) => void

  // Notice actions
  addNotice: (notice: NoticeInput) => string
  dismissNotice: (id: string) => void
}

/**
 * Delete the on-disk screenshot files referenced by a result set. Missing
 * files are ignored by the backend. Failures are logged but non-fatal — the
 * in-memory state is still cleared.
 */
async function deleteResultScreenshots(results: LinkCheckResult[]): Promise<void> {
  const paths = results
    .map((r) => r.screenshotPath)
    .filter((p): p is string => Boolean(p))
  if (paths.length === 0) return
  try {
    await backend.deleteScreenshots(paths)
  } catch (err) {
    console.warn('Failed to delete screenshots:', err)
  }
}

export const useAppStore = createWithEqualityFn<AppState>()(
  persist(
    (set, get) => ({
      mode: 'crawl',
      crawlDomain: '',
      urls: [],
      checkResources: false,
      isProcessing: false,
      isCancelling: false,
      isPaused: false,
      progress: null,
      stepProgress: {},
      urlCheckResults: [],
      crawlResults: [],
      screenshotRetrying: {},
      selectedResultKey: null,
      showFilter: 'all',
      searchQuery: '',
      exportStatus: 'idle',
      exportError: null,
      // Default-expanded + new-results-at-bottom preserve the pre-preferences
      // behavior; both are overridden from localStorage on subsequent launches.
      startExpanded: true,
      newResultsOnTop: false,
      columnWidths: { ...DEFAULT_COLUMN_WIDTHS },
      checkedRows: new Set<string>(),
      notices: [],

  setMode: (mode) => set({ mode }),

  setCrawlDomain: (domain) => set({ crawlDomain: domain }),

  addUrls: (urls) =>
    set((state) => ({
      urls: [...new Set([...state.urls, ...urls])],
    })),

  removeUrl: (url) =>
    set((state) => ({ urls: state.urls.filter((u) => u !== url) })),

  // Per-mode Clear: each only touches its own results + input, deletes only
  // that mode's screenshot files, and leaves the other mode untouched. Checkbox
  // state is table-scoped to the cleared rows, so it resets here.
  // selectedResultKey is cleared only if the open detail modal belonged to the
  // cleared result set, so viewing the other mode's result survives a clear.
  //
  // The operation flags (isProcessing/isCancelling/isPaused) are also reset:
  // Clear is disabled while a run is active (TopBar), so under normal flow these
  // are already false — the reset is defensive, ensuring a leaked flag (e.g. a
  // paused-then-abandoned run) can never leave the next Start frozen.
  clearUrlCheckResults: async () => {
    const { urlCheckResults, selectedResultKey } = get()
    await deleteResultScreenshots(urlCheckResults)
    const selectionWasHere =
      selectedResultKey !== null &&
      urlCheckResults.some((r) => getResultKey(r) === selectedResultKey)
    set({
      urls: [],
      urlCheckResults: [],
      stepProgress: {},
      checkedRows: new Set<string>(),
      screenshotRetrying: {},
      isProcessing: false,
      isCancelling: false,
      isPaused: false,
      ...(selectionWasHere ? { selectedResultKey: null } : {}),
    })
  },

  clearCrawlResults: async () => {
    const { crawlResults, selectedResultKey } = get()
    await deleteResultScreenshots(crawlResults)
    const selectionWasHere =
      selectedResultKey !== null &&
      crawlResults.some((r) => getResultKey(r) === selectedResultKey)
    set({
      crawlDomain: '',
      crawlResults: [],
      stepProgress: {},
      checkedRows: new Set<string>(),
      screenshotRetrying: {},
      isProcessing: false,
      isCancelling: false,
      isPaused: false,
      ...(selectionWasHere ? { selectedResultKey: null } : {}),
    })
  },

  setProcessing: (val) => set({ isProcessing: val }),
  setCancelling: (val) => set({ isCancelling: val }),
  setPaused: (val) => set({ isPaused: val }),

  updateProgress: (p) => set({ progress: p }),
  updateStepProgress: (step) =>
    set((state) => {
      const stepKey = step.checkedAt ? getResultKey(step.url, step.checkedAt) : step.url
      const stepProgress = { ...state.stepProgress, [stepKey]: step }

      if (state.mode === 'check') {
        return {
          stepProgress,
          urlCheckResults: applyStepToResults(state.urlCheckResults, step),
        }
      }

      return {
        stepProgress,
        crawlResults: applyStepToResults(state.crawlResults, step),
      }
    }),

  addUrlCheckResult: (r) =>
    set((state) => ({
      urlCheckResults: upsertResult(state.urlCheckResults, withDefaultCompleteStep(r)),
    })),
  addCrawlResult: (r) =>
    set((state) => ({
      crawlResults: upsertResult(state.crawlResults, withDefaultCompleteStep(r)),
    })),

  retryScreenshot: async (result) => {
    const key = getResultKey(result)
    // Flip the in-flight flag on so the modal swaps to its "Retrying…" state.
    set((state) => ({ screenshotRetrying: { ...state.screenshotRetrying, [key]: true } }))

    let outcome
    try {
      outcome = await backend.retryScreenshot({
        foundOnPage: result.foundOnPage,
        url: result.url,
        sn: result.sn,
        elementType: result.elementType,
      })
    } catch (err) {
      // An IPC-level failure (command rejected) — surface it as a capture
      // error so the row reflects that the retry didn't succeed, rather than
      // leaving the stale original error in place.
      console.warn('Screenshot retry failed:', err)
      outcome = { screenshotCaptureError: 'Retry request failed.' }
    }

    set((state) => {
      const results =
        state.mode === 'check' ? state.urlCheckResults : state.crawlResults
      const nextResults = applyScreenshotRetry(results, key, outcome)
      // Clear the in-flight flag.
      const { [key]: _omit, ...rest } = state.screenshotRetrying
      return state.mode === 'check'
        ? { urlCheckResults: nextResults, screenshotRetrying: rest }
        : { crawlResults: nextResults, screenshotRetrying: rest }
    })
  },

  selectResult: (key) => set({ selectedResultKey: key }),

  setShowFilter: (f) => set({ showFilter: f }),

  setSearchQuery: (q) => set({ searchQuery: q }),

  setExportStatus: (s, error) =>
    set({ exportStatus: s, exportError: error ?? null }),

  setStartExpanded: (v) => set({ startExpanded: v }),
  setCheckResources: (v) => set({ checkResources: v }),
  setNewResultsOnTop: (v) => set({ newResultsOnTop: v }),

  setColumnWidth: (col, width) =>
    set((state) => ({
      columnWidths: { ...state.columnWidths, [col]: width },
    })),

  toggleRowCheck: (url, checkedAt) =>
    set((state) => {
      const key = getResultKey(url, checkedAt)
      const newSet = new Set(state.checkedRows)
      if (newSet.has(key)) {
        newSet.delete(key)
      } else {
        newSet.add(key)
      }
      return { checkedRows: newSet }
    }),

  setRowsChecked: (rows, checked) =>
    set((state) => {
      const newSet = new Set(state.checkedRows)
      rows.forEach(({ url, checkedAt }) => {
        const key = getResultKey(url, checkedAt)
        if (checked) {
          newSet.add(key)
        } else {
          newSet.delete(key)
        }
      })
      return { checkedRows: newSet }
    }),

  // The filtered result keys are passed in by the caller (TableHeader, which
  // derives them from selectHeaderCheckboxState) rather than re-derived here.
  // The store owns state + actions only — importing a selector into the store
  // would invert that layering (CLAUDE.md §SOLID).
  toggleAllRows: (keys) =>
    set((state) => {
      if (keys.length === 0) return {}

      const allSelected = keys.every((key) => state.checkedRows.has(key))
      const newSet = new Set(state.checkedRows)
      if (allSelected) {
        keys.forEach((key) => newSet.delete(key))
      } else {
        keys.forEach((key) => newSet.add(key))
      }
      return { checkedRows: newSet }
    }),

  addNotice: (notice) => {
    const id =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `notice-${Date.now()}-${Math.random().toString(36).slice(2)}`
    set((state) => ({
      notices: [...state.notices, { ...notice, id, createdAt: Date.now() }],
    }))
    return id
  },

  dismissNotice: (id) =>
    set((state) => ({ notices: state.notices.filter((t) => t.id !== id) })),
    }),
    {
      name: 'linkii-preferences',
      // Persist ONLY the two user-facing preferences. Everything else
      // (results, processing flags, UI state like columnWidths, checkboxes,
      // notices) stays session-only, matching the pre-preferences behavior.
      partialize: (state) => ({
        startExpanded: state.startExpanded,
        newResultsOnTop: state.newResultsOnTop,
      }),
    },
  ),
  shallow,
)
