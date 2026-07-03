import { describe, expect, it } from 'vitest'
import {
  ErrorCategory,
  LinkCheckStep,
  type LinkCheckResult,
} from '../../../shared/types'
import type { AppState } from '../store/useAppStore'
import {
  selectResultTree,
  selectStageCounts,
} from './results'
import { flattenTree, pageKeysOf } from '../utils/resultTree'

/** Build a LinkCheckResult with sensible defaults, overridden by `over`. */
const row = (over: Partial<LinkCheckResult> = {}): LinkCheckResult => ({
  url: 'https://example.com/a',
  status: 200,
  statusText: 'OK',
  responseTime: 10,
  errorCategory: ErrorCategory.OK,
  errorDetails: {
    specificError: '200 OK',
    description: 'ok',
    suggestedAction: 'none',
    isRetryable: false,
  },
  checkedAt: '2026-01-01T00:00:00.000Z',
  currentStep: LinkCheckStep.COMPLETE,
  ...over,
})

/**
 * Minimal AppState for the stage selectors — they only read `mode`,
 * `crawlDomain`, and the active result array (urlCheckResults in check mode,
 * crawlResults in crawl mode), so we set both and cast the partial to AppState.
 */
const state = (
  mode: AppState['mode'],
  crawlDomain: string,
  results: LinkCheckResult[],
): AppState =>
  ({
    mode,
    crawlDomain,
    urlCheckResults: results,
    crawlResults: results,
  } as unknown as AppState)

describe('selectStageCounts', () => {
  it('counts checking, screenshots, and completed into separate buckets', () => {
    const results = [
      row({ currentStep: LinkCheckStep.HTTP_REQUEST }),
      row({ currentStep: LinkCheckStep.HTTP_COMPLETE }),
      row({ currentStep: LinkCheckStep.SCREENSHOT_START }),
      row({ currentStep: LinkCheckStep.SCREENSHOT_COMPLETE }),
      row({ currentStep: LinkCheckStep.COMPLETE }),
      row({ currentStep: LinkCheckStep.COMPLETE }),
    ]
    expect(selectStageCounts(state('check', '', results))).toEqual({
      checking: 2,
      screenshots: 2,
      completed: 2,
      total: 6,
    })
  })

  it('does NOT count a screenshotting row as completed', () => {
    const results = [
      row({ url: 'https://x.com/', currentStep: LinkCheckStep.SCREENSHOT_START }),
      row({ url: 'https://y.com/', currentStep: LinkCheckStep.COMPLETE }),
    ]
    const counts = selectStageCounts(state('check', '', results))
    expect(counts.screenshots).toBe(1)
    expect(counts.completed).toBe(1)
  })

  it('counts STARTED rows in neither checking nor completed nor screenshots', () => {
    const results = [row({ currentStep: LinkCheckStep.STARTED })]
    const counts = selectStageCounts(state('check', '', results))
    expect(counts.checking).toBe(0)
    expect(counts.screenshots).toBe(0)
    expect(counts.completed).toBe(0)
    expect(counts.total).toBe(1)
  })

  it('returns all-zero counts for an empty result array', () => {
    expect(selectStageCounts(state('check', '', []))).toEqual({
      checking: 0,
      screenshots: 0,
      completed: 0,
      total: 0,
    })
  })
})

describe('selectResultTree — newResultsOnTop', () => {
  // Three direct-check results with distinct URLs so their order is the only
  // thing that changes between the two preference settings.
  const ordered: LinkCheckResult[] = [
    row({ url: 'https://a.com/' }),
    row({ url: 'https://b.com/' }),
    row({ url: 'https://c.com/' }),
  ]

  /** State with explicit `newResultsOnTop`, matching the selectResultTree reads. */
  const stateWithPref = (newResultsOnTop: boolean): AppState =>
    ({
      mode: 'check',
      crawlDomain: '',
      urlCheckResults: ordered,
      crawlResults: ordered,
      showFilter: 'all',
      searchQuery: '',
      checkedRows: new Set<string>(),
      newResultsOnTop,
    } as unknown as AppState)

  /** Flatten the tree to result URLs in display order. These results have no
   *  foundOnPage, so they render as individual top-level page roots (each page
   *  node carries its own result); the ordering of those roots is what the
   *  `newResultsOnTop` preference controls. */
  const resultUrls = (s: AppState) => {
    const tree = selectResultTree(s)
    return flattenTree(tree, new Set(pageKeysOf(tree)))
      .filter((d) => d.type === 'page')
      .map((d) => (d.type === 'page' ? d.node.url : null))
  }

  it('keeps arrival order by default (new results at the bottom)', () => {
    expect(resultUrls(stateWithPref(false))).toEqual([
      'https://a.com/',
      'https://b.com/',
      'https://c.com/',
    ])
  })

  it('reverses so new results surface on top when the preference is set', () => {
    expect(resultUrls(stateWithPref(true))).toEqual([
      'https://c.com/',
      'https://b.com/',
      'https://a.com/',
    ])
  })
})
