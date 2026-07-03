import { describe, expect, it } from 'vitest'
import {
  formatCheckedAt,
  formatCheckedAtTime,
  formatDuration,
  formatResponseTime,
} from './format'

describe('formatDuration', () => {
  it('renders seconds only under a minute', () => {
    expect(formatDuration(0)).toBe('0s')
    expect(formatDuration(999)).toBe('1s')
    expect(formatDuration(59_499)).toBe('59s') // rounds to 59s
  })

  it('renders minutes + seconds at a minute or more', () => {
    expect(formatDuration(60_000)).toBe('1m 0s')
    expect(formatDuration(125_000)).toBe('2m 5s')
  })
})

describe('formatResponseTime', () => {
  it('renders milliseconds with the ms suffix', () => {
    expect(formatResponseTime(210)).toBe('210ms')
  })

  it('returns the fallback for null/undefined', () => {
    expect(formatResponseTime(null)).toBe('—')
    expect(formatResponseTime(undefined, 'N/A')).toBe('N/A')
  })
})

describe('formatCheckedAt / formatCheckedAtTime', () => {
  const iso = '2026-03-08T00:00:00.000Z'
  it('returns a full locale string and a time-only string', () => {
    expect(typeof formatCheckedAt(iso)).toBe('string')
    expect(formatCheckedAt(iso)).not.toBe('')
    expect(typeof formatCheckedAtTime(iso)).toBe('string')
    expect(formatCheckedAtTime(iso)).not.toBe('')
  })
})

describe('stageProgressPct', () => {
  it('computes rounded percentage from completed over discovered', async () => {
    const { stageProgressPct } = await import('./progress')
    expect(stageProgressPct(18, 300)).toBe(6)
    expect(stageProgressPct(150, 300)).toBe(50)
    expect(stageProgressPct(300, 300)).toBe(100)
  })

  it('handles discovered of 0 without dividing by zero', async () => {
    const { stageProgressPct } = await import('./progress')
    expect(stageProgressPct(0, 0)).toBe(0)
  })
})
