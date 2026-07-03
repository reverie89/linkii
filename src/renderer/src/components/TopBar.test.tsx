import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from './TopBar'
import { useAppStore } from '../store/useAppStore'
import { ErrorCategory, type LinkCheckResult } from '../../../shared/types'
import { backend } from '../lib/backend'

// Inject a mock backend so the component (and useLinkChecker) pick it up in
// place of the real Tauri-backed implementation.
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

function resetStore(partial?: Partial<ReturnType<typeof useAppStore.getState>>): void {
  useAppStore.setState(INITIAL_STORE, true)
  if (partial) {
    useAppStore.setState(partial)
  }
}

describe('TopBar start flows', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    resetStore()
    vi.restoreAllMocks()
  })

  it('auto-adds textarea URLs and starts check when list is empty', async () => {
    resetStore({ mode: 'check', urls: [] })
    render(<TopBar />)

    fireEvent.change(screen.getByPlaceholderText('Paste URLs here (one per line)'), {
      target: { value: 'example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check Links' }))

    await waitFor(() => {
      expect(backend.checkUrls).toHaveBeenCalledWith(['https://example.com/'], {
        checkResources: false,
      })
    })
    expect(useAppStore.getState().urls).toContain('https://example.com/')
  })

  it('passes checkResources=true to backend when the resources checkbox is on', async () => {
    resetStore({ mode: 'check', urls: [], checkResources: true })
    render(<TopBar />)

    fireEvent.change(screen.getByPlaceholderText('Paste URLs here (one per line)'), {
      target: { value: 'example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check Links' }))

    await waitFor(() => {
      expect(backend.checkUrls).toHaveBeenCalledWith(['https://example.com/'], {
        checkResources: true,
      })
    })
  })

  it('shows inline error and does not start when no valid URLs are available', async () => {
    resetStore({ mode: 'check', urls: [] })
    render(<TopBar />)

    fireEvent.change(screen.getByPlaceholderText('Paste URLs here (one per line)'), {
      target: { value: 'bad input' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check Links' }))

    expect(screen.getByRole('alert').textContent).toContain(
      'No valid URLs found. Add at least one valid http/https URL.'
    )
    expect(backend.checkUrls).not.toHaveBeenCalled()
  })

  it('renders the Export and Preferences buttons in the action cluster', () => {
    resetStore({ mode: 'check', urls: [] })
    render(<TopBar />)

    expect(screen.getByRole('button', { name: 'Export' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Preferences' })).toBeTruthy()
  })

  it('shows inline validation error for invalid crawl input', () => {
    resetStore({ mode: 'crawl', crawlDomain: '' })
    render(<TopBar />)

    fireEvent.change(screen.getByPlaceholderText('Enter domain to crawl (e.g. example.com)'), {
      target: { value: 'bad input' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start Crawl' }))

    expect(screen.getByRole('alert').textContent).toContain('Invalid URL')
    expect(backend.crawlSite).not.toHaveBeenCalled()
  })

  it('shows inline error when crawl start fails immediately', async () => {
    vi.mocked(backend.crawlSite).mockRejectedValueOnce(new Error('IPC down'))
    resetStore({ mode: 'crawl', crawlDomain: '' })
    render(<TopBar />)

    fireEvent.change(screen.getByPlaceholderText('Enter domain to crawl (e.g. example.com)'), {
      target: { value: 'example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Start Crawl' }))

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('IPC down')
    })
  })

  it('shows inline error when URL check start fails immediately', async () => {
    vi.mocked(backend.checkUrls).mockRejectedValueOnce(new Error('IPC down'))
    resetStore({ mode: 'check', urls: [] })
    render(<TopBar />)

    fireEvent.change(screen.getByPlaceholderText('Paste URLs here (one per line)'), {
      target: { value: 'example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check Links' }))

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('IPC down')
    })
  })

  it('clears inline errors on input edits and mode switch', async () => {
    resetStore({ mode: 'check', urls: [] })
    render(<TopBar />)

    const textarea = screen.getByPlaceholderText('Paste URLs here (one per line)')
    fireEvent.change(textarea, { target: { value: 'bad input' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check Links' }))
    expect(screen.getByRole('alert')).toBeTruthy()

    fireEvent.change(textarea, { target: { value: 'example.com' } })
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
    })

    fireEvent.change(textarea, { target: { value: 'still bad input' } })
    fireEvent.click(screen.getByRole('button', { name: 'Check Links' }))
    expect(screen.getByRole('alert')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Check Website' }))
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })
})

describe('TopBar per-mode Clear', () => {
  // Seed a representative result row. Only `url` + `checkedAt` are needed to
  // form a stable identity key; the rest are defaulted so the store's array
  // has something to survive a cross-mode clear.
  function makeResult(url: string): LinkCheckResult {
    return {
      url,
      status: 200,
      statusText: 'OK',
      responseTime: 10,
      errorCategory: ErrorCategory.OK,
      errorDetails: {
        specificError: '',
        description: '',
        suggestedAction: '',
        isRetryable: false,
      },
      checkedAt: '2026-01-01T00:00:00.000Z',
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    resetStore()
    vi.restoreAllMocks()
  })

  it('Clear on Check URLs leaves crawl results intact', async () => {
    const urlResult = makeResult('https://example.com/page')
    const crawlResult = makeResult('https://example.com/crawled')
    resetStore({
      mode: 'check',
      urls: ['https://example.com/'],
      urlCheckResults: [urlResult],
      crawlResults: [crawlResult],
      crawlDomain: 'example.com',
    })
    render(<TopBar />)

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    await waitFor(() => {
      const state = useAppStore.getState()
      expect(state.urlCheckResults).toEqual([])
      expect(state.urls).toEqual([])
      // Other mode untouched:
      expect(state.crawlResults).toEqual([crawlResult])
      expect(state.crawlDomain).toBe('example.com')
    })
  })

  it('Clear on Check Website leaves URL-check results intact', async () => {
    const urlResult = makeResult('https://example.com/page')
    const crawlResult = makeResult('https://example.com/crawled')
    resetStore({
      mode: 'crawl',
      urls: ['https://example.com/'],
      urlCheckResults: [urlResult],
      crawlResults: [crawlResult],
      crawlDomain: 'example.com',
    })
    render(<TopBar />)

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))

    await waitFor(() => {
      const state = useAppStore.getState()
      expect(state.crawlResults).toEqual([])
      expect(state.crawlDomain).toBe('')
      // Other mode untouched:
      expect(state.urlCheckResults).toEqual([urlResult])
      expect(state.urls).toEqual(['https://example.com/'])
    })
  })
})
