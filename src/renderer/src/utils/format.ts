/**
 * Formatting helpers for timestamps, durations, and response times.
 * Single source of truth for the date/duration formatting that was previously
 * inlined across ReportTable, DetailsModal, and useLinkChecker.
 */

/**
 * Full locale string for a checkedAt timestamp, e.g. "3/8/2026, 8:00:00 AM".
 * Accepts either an ISO string (per-result `checkedAt`) or a numeric epoch in
 * milliseconds (group `latestCheckedAt`).
 */
export function formatCheckedAt(when: string | number): string {
  return new Date(when).toLocaleString()
}

/** Time-only locale string for a checkedAt timestamp, e.g. "8:00:00 AM". */
export function formatCheckedAtTime(when: string | number): string {
  return new Date(when).toLocaleTimeString()
}

/**
 * Human-readable duration from a millisecond measurement.
 * "< 60s" renders as just seconds; longer values render as "Xm Ys".
 */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes <= 0) return `${seconds}s`
  return `${minutes}m ${seconds}s`
}

/** Render a response-time measurement, e.g. "210ms", or a fallback when absent. */
export function formatResponseTime(ms: number | null | undefined, fallback = '—'): string {
  return ms != null ? `${ms}ms` : fallback
}
