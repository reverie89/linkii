import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useExpandedGroups } from './useExpandedGroups'

afterEach(cleanup)

describe('useExpandedGroups', () => {
  it('seeds all groups expanded by default (startExpanded=true)', () => {
    const keys = ['page-a', 'page-b']
    const { result } = renderHook(() => useExpandedGroups(keys))

    // The seed runs in an effect after the first render.
    expect(result.current.expandedGroups).toEqual(new Set(keys))
  })

  it('seeds no groups expanded when startExpanded=false', () => {
    const { result } = renderHook(() =>
      useExpandedGroups(['page-a', 'page-b'], false),
    )

    expect(result.current.expandedGroups.size).toBe(0)
  })

  it('respects startExpanded=false on first load then honors a manual toggle', () => {
    const { result } = renderHook(() =>
      useExpandedGroups(['page-a', 'page-b'], false),
    )

    expect(result.current.expandedGroups.size).toBe(0)

    act(() => {
      result.current.toggleGroup('page-a')
    })

    expect(result.current.expandedGroups).toEqual(new Set(['page-a']))
  })

  it('expandAll/collapseAll override the seeded state', () => {
    const keys = ['page-a', 'page-b']
    const { result } = renderHook(() => useExpandedGroups(keys, false))

    // Start collapsed…
    expect(result.current.expandedGroups.size).toBe(0)

    act(() => result.current.expandAll())
    expect(result.current.expandedGroups).toEqual(new Set(keys))

    act(() => result.current.collapseAll())
    expect(result.current.expandedGroups.size).toBe(0)
  })

  // ── Preference re-application ───────────────────────────────────────────────

  it('re-collapses existing groups when the preference flips to collapsed', () => {
    const keys = ['page-a', 'page-b']
    const { result, rerender } = renderHook(
      ({ startExpanded }: { startExpanded: boolean }) =>
        useExpandedGroups(keys, startExpanded),
      { initialProps: { startExpanded: true } },
    )
    expect(result.current.expandedGroups).toEqual(new Set(keys))

    // Flip the preference — existing, never-touched groups must re-collapse.
    rerender({ startExpanded: false })
    expect(result.current.expandedGroups.size).toBe(0)
  })

  it('re-expands existing groups when the preference flips to expanded', () => {
    const keys = ['page-a', 'page-b']
    const { result, rerender } = renderHook(
      ({ startExpanded }: { startExpanded: boolean }) =>
        useExpandedGroups(keys, startExpanded),
      { initialProps: { startExpanded: false } },
    )
    expect(result.current.expandedGroups.size).toBe(0)

    rerender({ startExpanded: true })
    expect(result.current.expandedGroups).toEqual(new Set(keys))
  })

  it('preserves a manually-toggled group across a preference change', () => {
    const keys = ['page-a', 'page-b']
    const { result, rerender } = renderHook(
      ({ startExpanded }: { startExpanded: boolean }) =>
        useExpandedGroups(keys, startExpanded),
      { initialProps: { startExpanded: true } },
    )
    // Manually collapse page-a — an explicit user choice.
    act(() => result.current.toggleGroup('page-a'))
    expect(result.current.expandedGroups).toEqual(new Set(['page-b']))

    // Flip the preference expanded → collapsed → expanded. page-a's manual
    // collapse must survive; page-b (never touched) follows the preference.
    rerender({ startExpanded: false })
    expect(result.current.expandedGroups).toEqual(new Set())
    rerender({ startExpanded: true })
    expect(result.current.expandedGroups).toEqual(new Set(['page-b']))
  })

  // ── Newly-arrived groups inherit the preference ────────────────────────────

  it('auto-expands a group that arrives after the first seed (pref=Expanded)', () => {
    const { result, rerender } = renderHook(
      ({ keys }: { keys: string[] }) => useExpandedGroups(keys, true),
      { initialProps: { keys: ['page-a'] } },
    )
    expect(result.current.expandedGroups).toEqual(new Set(['page-a']))

    // A brand-new group streams in while the preference stays Expanded.
    rerender({ keys: ['page-a', 'page-b'] })
    expect(result.current.expandedGroups).toEqual(new Set(['page-a', 'page-b']))
  })

  it('keeps a newly-arrived group collapsed when pref=Collapsed', () => {
    const { result, rerender } = renderHook(
      ({ keys }: { keys: string[] }) => useExpandedGroups(keys, false),
      { initialProps: { keys: ['page-a'] } },
    )
    expect(result.current.expandedGroups.size).toBe(0)

    rerender({ keys: ['page-a', 'page-b'] })
    expect(result.current.expandedGroups.size).toBe(0)
  })
})
