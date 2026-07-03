import { ErrorCategory, LinkCheckStep } from '../../../shared/types'
import type { LinkCheckResult, ScreenshotRetryResult, StepUpdate } from '../../../shared/types'

/**
 * Stable identity key for a result, used for React keys, checkbox state, and
 * step-progress indexing. Previously duplicated in useAppStore and ReportTable.
 */
export function getResultKey(result: Pick<LinkCheckResult, 'url' | 'checkedAt'>): string
export function getResultKey(url: string, checkedAt: string): string
export function getResultKey(
  resultOrUrl: Pick<LinkCheckResult, 'url' | 'checkedAt'> | string,
  maybeCheckedAt?: string,
): string {
  if (typeof resultOrUrl === 'string') {
    return `${resultOrUrl}:${maybeCheckedAt ?? ''}`
  }
  return `${resultOrUrl.url}:${resultOrUrl.checkedAt}`
}

// ── Pure result reducers ────────────────────────────────────────────────────
// These manipulate LinkCheckResult arrays with no Zustand dependency, so they
// live here rather than inside the store. The store calls them from its actions.

const PENDING_ERROR_DETAILS = {
  specificError: 'In progress',
  description: 'Link is currently being checked.',
  suggestedAction: 'Wait for the check to finish.',
  isRetryable: false,
}

/** Merge an incoming result into an existing one (incoming fields win; errorDetails falls back). */
export function mergeResult(existing: LinkCheckResult, incoming: LinkCheckResult): LinkCheckResult {
  return {
    ...existing,
    ...incoming,
    errorDetails: incoming.errorDetails ?? existing.errorDetails,
  }
}

/** Upsert a result into an array by its identity key. */
export function upsertResult(results: LinkCheckResult[], incoming: LinkCheckResult): LinkCheckResult[] {
  const idx = results.findIndex(
    (result) => result.url === incoming.url && result.checkedAt === incoming.checkedAt,
  )

  if (idx === -1) {
    return [...results, incoming]
  }

  const next = [...results]
  next[idx] = mergeResult(next[idx], incoming)
  return next
}

/** Build a partial LinkCheckResult from a step update (used when a step arrives before the result). */
export function createPartialResultFromStep(step: StepUpdate): LinkCheckResult {
  return {
    sn: step.sn,
    url: step.url,
    status: step.status ?? null,
    statusText: step.statusText ?? 'Processing',
    responseTime: step.responseTime ?? null,
    errorCategory: step.errorCategory ?? ErrorCategory.OK,
    errorDetails: step.errorDetails ?? PENDING_ERROR_DETAILS,
    screenshotPath: step.screenshotPath,
    screenshotAnnotationError: step.screenshotAnnotationError,
    screenshotCaptureError: step.screenshotCaptureError,
    targetElementHtml: step.targetElementHtml,
    elementType: step.elementType,
    checkedAt: step.checkedAt!,
    foundOnPage: step.foundOnPage,
    sourceSitemap: step.sourceSitemap,
    currentStep: step.step,
  }
}

/** Apply a step update to a results array, patching the matching row (or inserting a partial). */
export function applyStepToResults(results: LinkCheckResult[], step: StepUpdate): LinkCheckResult[] {
  if (!step.checkedAt) return results

  const idx = results.findIndex(
    (result) => getResultKey(result) === getResultKey(step.url, step.checkedAt!),
  )

  if (idx === -1) {
    return [...results, createPartialResultFromStep(step)]
  }

  const current = results[idx]
  const patched: LinkCheckResult = {
    ...current,
    sn: step.sn ?? current.sn,
    foundOnPage: step.foundOnPage ?? current.foundOnPage,
    sourceSitemap: step.sourceSitemap ?? current.sourceSitemap,
    currentStep: step.step,
    status: step.status ?? current.status,
    statusText: step.statusText ?? current.statusText,
    responseTime: step.responseTime ?? current.responseTime,
    errorCategory: step.errorCategory ?? current.errorCategory,
    errorDetails: step.errorDetails ?? current.errorDetails,
    screenshotPath: step.screenshotPath ?? current.screenshotPath,
    screenshotAnnotationError: step.screenshotAnnotationError ?? current.screenshotAnnotationError,
    screenshotCaptureError: step.screenshotCaptureError ?? current.screenshotCaptureError,
    targetElementHtml: step.targetElementHtml ?? current.targetElementHtml,
    elementType: step.elementType ?? current.elementType,
  }

  const next = [...results]
  next[idx] = patched
  return next
}

/** Default a result's currentStep to COMPLETE if unset (used when inserting final results). */
export function withDefaultCompleteStep(result: LinkCheckResult): LinkCheckResult {
  return { ...result, currentStep: result.currentStep ?? LinkCheckStep.COMPLETE }
}

/**
 * Apply a screenshot-retry outcome to a results array, replacing the matching
 * row's screenshot fields *wholesale* (not `??` merge like `applyStepToResults`).
 *
 * The wholesale replace is the whole point: a retry's `Ok` carries
 * `screenshotPath` and no `screenshotCaptureError`, so assigning them directly
 * clears the stale error that blocked the retry in the first place. A `??`
 * merge would leave the old error sticky and mask the success.
 *
 * Unlike a step update, a retry outcome never changes HTTP/identity fields, so
 * it only touches the four screenshot fields. Returns the array unchanged if
 * the row has vanished (e.g. cleared mid-retry).
 */
export function applyScreenshotRetry(
  results: LinkCheckResult[],
  key: string,
  outcome: ScreenshotRetryResult,
): LinkCheckResult[] {
  const idx = results.findIndex((r) => getResultKey(r) === key)
  if (idx === -1) return results

  const next = [...results]
  next[idx] = {
    ...results[idx],
    screenshotPath: outcome.screenshotPath,
    screenshotAnnotationError: outcome.screenshotAnnotationError,
    screenshotCaptureError: outcome.screenshotCaptureError,
    targetElementHtml: outcome.targetElementHtml,
    // elementType is set at discovery time and rides along on the retry
    // outcome; fall back to the row's existing type if the outcome omits it.
    elementType: outcome.elementType ?? results[idx].elementType,
  }
  return next
}

