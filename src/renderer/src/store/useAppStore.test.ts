import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from './useAppStore'

/**
 * Preferences persistence + setters. These are the only fields the `persist`
 * middleware writes to localStorage (via partialize), so the test exercises
 * that boundary directly rather than re-asserting the whole store shape.
 */
describe('preferences (useAppStore persisted slice)', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
    // Re-init to defaults so other test files importing the store aren't
    // affected by lingering persisted state.
    useAppStore.setState(
      {
        startExpanded: true,
        newResultsOnTop: false,
      },
      false,
    )
  })

  it('defaults to expanded + new-results-at-bottom (pre-preferences UX)', () => {
    expect(useAppStore.getState().startExpanded).toBe(true)
    expect(useAppStore.getState().newResultsOnTop).toBe(false)
  })

  it('setters update the live store state', () => {
    useAppStore.getState().setStartExpanded(false)
    useAppStore.getState().setNewResultsOnTop(true)

    expect(useAppStore.getState().startExpanded).toBe(false)
    expect(useAppStore.getState().newResultsOnTop).toBe(true)
  })

  it('persists only the two preference booleans to localStorage', () => {
    useAppStore.setState({
      startExpanded: false,
      newResultsOnTop: true,
      // Touch non-persisted state to prove it is excluded from the snapshot.
      urls: ['https://example.com/'],
      searchQuery: 'should-not-persist',
    })

    const raw = localStorage.getItem('linkii-preferences')
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw as string)

    expect(parsed.state).toEqual({
      startExpanded: false,
      newResultsOnTop: true,
    })
    // Nothing else leaked into the persisted snapshot.
    expect(parsed.state).not.toHaveProperty('urls')
    expect(parsed.state).not.toHaveProperty('searchQuery')
  })
})
