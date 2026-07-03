import { describe, expect, it } from 'vitest'
import { ErrorCategory, type LinkCheckResult, type StepUpdate, LinkCheckStep } from '../../../shared/types'
import {
  applyScreenshotRetry,
  applyStepToResults,
  createPartialResultFromStep,
  getResultKey,
  mergeResult,
  upsertResult,
  withDefaultCompleteStep,
} from './results'

const base = (over: Partial<LinkCheckResult> = {}): LinkCheckResult => ({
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
  ...over,
})

describe('getResultKey', () => {
  it('builds a url:checkedAt key from a result', () => {
    expect(getResultKey(base({ url: 'u', checkedAt: 'c' }))).toBe('u:c')
  })

  it('builds the same key from explicit args', () => {
    expect(getResultKey('u', 'c')).toBe('u:c')
  })
})

describe('mergeResult', () => {
  it('incoming fields win, errorDetails falls back to existing', () => {
    const existing = base({ statusText: 'Old' })
    const incoming = base({ statusText: 'New', errorDetails: undefined }) as LinkCheckResult
    const merged = mergeResult(existing, incoming)
    expect(merged.statusText).toBe('New')
    expect(merged.errorDetails).toBe(existing.errorDetails)
  })
})

describe('upsertResult', () => {
  it('appends when no match', () => {
    const out = upsertResult([base()], base({ url: 'other', checkedAt: 'x' }))
    expect(out).toHaveLength(2)
  })

  it('merges into the matching row by url + checkedAt', () => {
    const out = upsertResult([base()], base({ statusText: 'Updated' }))
    expect(out).toHaveLength(1)
    expect(out[0].statusText).toBe('Updated')
  })
})

describe('applyStepToResults', () => {
  it('returns the array unchanged when the step has no checkedAt', () => {
    const results = [base()]
    const step: StepUpdate = { url: 'u', step: LinkCheckStep.HTTP_REQUEST }
    expect(applyStepToResults(results, step)).toBe(results)
  })

  it('patches the matching row', () => {
    const step: StepUpdate = {
      url: base().url,
      checkedAt: base().checkedAt,
      step: LinkCheckStep.HTTP_COMPLETE,
      status: 404,
      statusText: 'Not Found',
    }
    const out = applyStepToResults([base()], step)
    expect(out[0].status).toBe(404)
    expect(out[0].currentStep).toBe(LinkCheckStep.HTTP_COMPLETE)
  })

  it('inserts a partial when no row matches yet', () => {
    const step: StepUpdate = {
      url: 'https://new.example.com',
      checkedAt: '2026-02-02T00:00:00.000Z',
      step: LinkCheckStep.HTTP_REQUEST,
    }
    const out = applyStepToResults([base()], step)
    expect(out).toHaveLength(2)
    expect(out[1].url).toBe('https://new.example.com')
  })
})

describe('createPartialResultFromStep', () => {
  it('defaults pending values from a bare request step', () => {
    const partial = createPartialResultFromStep({
      url: 'u',
      checkedAt: 'c',
      step: LinkCheckStep.HTTP_REQUEST,
    })
    expect(partial.status).toBeNull()
    expect(partial.statusText).toBe('Processing')
    expect(partial.errorCategory).toBe(ErrorCategory.OK)
    expect(partial.errorDetails.specificError).toBe('In progress')
  })

  it('carries sourceSitemap through so sitemap seeds group correctly from the first step', () => {
    const partial = createPartialResultFromStep({
      url: 'https://www.nhb.gov.sg/heritage',
      checkedAt: 'c',
      step: LinkCheckStep.HTTP_REQUEST,
      sourceSitemap: 'https://www.nhb.gov.sg/sitemap.xml',
    })
    expect(partial.sourceSitemap).toBe('https://www.nhb.gov.sg/sitemap.xml')
  })
})

describe('withDefaultCompleteStep', () => {
  it('defaults currentStep to COMPLETE', () => {
    expect(withDefaultCompleteStep(base()).currentStep).toBe(LinkCheckStep.COMPLETE)
  })

  it('preserves an explicit currentStep', () => {
    expect(withDefaultCompleteStep(base({ currentStep: LinkCheckStep.HTTP_COMPLETE })).currentStep).toBe(
      LinkCheckStep.HTTP_COMPLETE,
    )
  })
})

describe('applyScreenshotRetry', () => {
  it('replaces screenshot fields wholesale on success (clears a stale error)', () => {
    const row = base({
      screenshotCaptureError: 'old failure',
      screenshotAnnotationError: 'old annotation err',
      targetElementHtml: '<a>old</a>',
    })
    const out = applyScreenshotRetry([row], getResultKey(row), {
      screenshotPath: '/tmp/shot.jpg',
      screenshotAnnotationError: undefined,
      screenshotCaptureError: undefined,
      targetElementHtml: '<a>new</a>',
    })

    expect(out[0].screenshotPath).toBe('/tmp/shot.jpg')
    // The defining property of the retry reducer: a wholesale replace clears
    // the stale error that blocked the retry in the first place. A `??` merge
    // would leave the old error sticky and mask the success.
    expect(out[0].screenshotCaptureError).toBeUndefined()
    expect(out[0].screenshotAnnotationError).toBeUndefined()
    expect(out[0].targetElementHtml).toBe('<a>new</a>')
  })

  it('records a fresh capture error on failure, leaving the path clear', () => {
    const row = base({ screenshotCaptureError: 'old failure' })
    const out = applyScreenshotRetry([row], getResultKey(row), {
      screenshotPath: undefined,
      screenshotCaptureError: 'new failure',
    })

    expect(out[0].screenshotPath).toBeUndefined()
    expect(out[0].screenshotCaptureError).toBe('new failure')
  })

  it('does not touch non-screenshot fields (HTTP/identity preserved)', () => {
    const row = base({ status: 404, statusText: 'Not Found' })
    const out = applyScreenshotRetry([row], getResultKey(row), {
      screenshotPath: '/tmp/shot.jpg',
    })

    expect(out[0].status).toBe(404)
    expect(out[0].statusText).toBe('Not Found')
    expect(out[0].url).toBe(row.url)
  })

  it('returns the array unchanged when the row has vanished', () => {
    const row = base()
    const results = [row]
    const out = applyScreenshotRetry(results, 'nonexistent:key', {
      screenshotPath: '/tmp/shot.jpg',
    })
    expect(out).toBe(results)
  })
})
