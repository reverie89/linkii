/**
 * Percentage of an operation that has finished (rows that reached COMPLETE) as
 * a rounded integer 0–100. Takes the *completed* row count and the *discovered*
 * total (links found to check), both of which the UI derives from the shared
 * result array — so the bar can never disagree with the per-stage counters.
 */
export function stageProgressPct(completed: number, discovered: number): number {
  return Math.round((completed / Math.max(discovered, 1)) * 100)
}
