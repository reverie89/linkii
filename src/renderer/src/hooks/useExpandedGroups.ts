import { useEffect, useMemo, useState } from 'react'

/**
 * Tracks which row-groups are expanded in the results table, plus expand/collapse
 * helpers. Also prunes keys for groups that no longer exist (e.g. after filtering
 * removes every row in a group).
 *
 * Extracted from ReportTable so the table component doesn't own this state machine.
 *
 * The expansion state is derived from a single invariant:
 *
 *   a group is expanded ⟺ the user manually expanded it, OR (they haven't
 *   touched it AND `startExpanded` is true)
 *
 * This makes the preference live in two senses — newly-arrived groups inherit it
 * automatically, and flipping it re-applies to every untouched group at once —
 * while an explicit per-group toggle always wins.
 */
export function useExpandedGroups(validKeys: string[], startExpanded = true) {
  // Per-group manual overrides. Presence in the map means "user decided";
  // the boolean is their choice. Absence means "follow the preference".
  const [manual, setManual] = useState<Map<string, boolean>>(new Map())

  const validKeySet = useMemo(() => new Set(validKeys), [validKeys])

  // Drop overrides for groups that no longer exist (filtered out, cleared, etc.).
  useEffect(() => {
    setManual((prev) => {
      let changed = false
      const next = new Map<string, boolean>()
      prev.forEach((value, key) => {
        if (validKeySet.has(key)) {
          next.set(key, value)
        } else {
          changed = true
        }
      })
      return changed ? next : prev
    })
  }, [validKeySet])

  // Derived expanded set from the invariant above. Recomputed when the
  // preference, the overrides, or the set of valid groups changes.
  const expandedGroups = useMemo(() => {
    const next = new Set<string>()
    validKeys.forEach((key) => {
      const expanded = manual.has(key) ? manual.get(key)! : startExpanded
      if (expanded) next.add(key)
    })
    return next
  }, [validKeys, manual, startExpanded])

  const toggleGroup = useMemo(
    () => (key: string) => {
      setManual((prev) => {
        const next = new Map(prev)
        next.set(key, !(next.get(key) ?? startExpanded))
        return next
      })
    },
    [startExpanded],
  )

  const expandAll = useMemo(
    () => () => {
      setManual(() => {
        // Mark every current group as a manual "expanded" so a later preference
        // flip doesn't undo a deliberate Expand All.
        const next = new Map<string, boolean>()
        validKeys.forEach((key) => next.set(key, true))
        return next
      })
    },
    [validKeys],
  )

  const collapseAll = useMemo(
    () => () => {
      setManual(() => {
        const next = new Map<string, boolean>()
        validKeys.forEach((key) => next.set(key, false))
        return next
      })
    },
    [validKeys],
  )

  return { expandedGroups, toggleGroup, expandAll, collapseAll }
}
