import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../store/useAppStore'
import { backend } from '../lib/backend'
import { PreferencesModal } from './PreferencesModal'

vi.mock('../lib/backend', () => ({
  backend: {
    checkUrls: vi.fn().mockResolvedValue(undefined),
    crawlSite: vi.fn().mockResolvedValue(undefined),
    cancelCheck: vi.fn(),
    setPaused: vi.fn().mockResolvedValue(false),
    getPaused: vi.fn().mockResolvedValue(false),
    exportResults: vi.fn().mockResolvedValue(undefined),
    reloadWindow: vi.fn(),
    getScreenshot: vi.fn().mockResolvedValue(''),
    openExternal: vi.fn().mockResolvedValue(undefined),
    openScreenshotsFolder: vi.fn().mockResolvedValue(undefined),
    deleteScreenshots: vi.fn().mockResolvedValue(undefined),
    onProgress: vi.fn().mockImplementation(() => () => {}),
    onResult: vi.fn().mockImplementation(() => () => {}),
    onStepUpdate: vi.fn().mockImplementation(() => () => {}),
    onExportStatus: vi.fn().mockImplementation(() => () => {}),
  },
}))

const INITIAL_STORE = useAppStore.getState()

function resetStore(): void {
  useAppStore.setState(INITIAL_STORE, true)
}

describe('PreferencesModal', () => {
  beforeEach(() => {
    resetStore()
  })

  afterEach(() => {
    cleanup()
    resetStore()
  })

  it('renders both preference rows reflecting the current store values', () => {
    useAppStore.setState({ startExpanded: true, newResultsOnTop: false })
    render(<PreferencesModal onClose={() => {}} />)

    expect(
      screen.getByRole('button', { name: 'Expanded', pressed: true }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Collapsed', pressed: false }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Below', pressed: true }),
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'On top', pressed: false }),
    ).toBeTruthy()
  })

  it('writes startExpanded to the store when toggled', () => {
    render(<PreferencesModal onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'Collapsed' }))

    expect(useAppStore.getState().startExpanded).toBe(false)
    expect(useAppStore.getState().newResultsOnTop).toBe(false) // unchanged
  })

  it('writes newResultsOnTop to the store when toggled', () => {
    render(<PreferencesModal onClose={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'On top' }))

    expect(useAppStore.getState().newResultsOnTop).toBe(true)
    expect(useAppStore.getState().startExpanded).toBe(true) // unchanged
  })

  it('closes via the × button', () => {
    const onClose = vi.fn()
    render(<PreferencesModal onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: 'Close preferences' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on backdrop click', () => {
    const onClose = vi.fn()
    render(<PreferencesModal onClose={onClose} />)

    // The overlay is the dialog's first ancestor that spans the viewport.
    fireEvent.click(screen.getByRole('dialog', { name: 'Preferences' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(<PreferencesModal onClose={onClose} />)

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does NOT close when clicking inside the modal body', () => {
    const onClose = vi.fn()
    render(<PreferencesModal onClose={onClose} />)

    // Clicking a toggle button should toggle, not close via the backdrop handler.
    fireEvent.click(screen.getByRole('button', { name: 'On top' }))

    expect(onClose).not.toHaveBeenCalled()
  })

  it('opens the screenshots folder via the action button', () => {
    render(<PreferencesModal onClose={() => {}} />)

    fireEvent.click(
      screen.getByRole('button', { name: /open screenshots folder/i }),
    )

    expect(backend.openScreenshotsFolder).toHaveBeenCalledTimes(1)
  })
})
