import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorCategory, LinkCheckStep, type LinkCheckResult } from '../../../shared/types'
import { useAppStore } from '../store/useAppStore'
import { getResultKey } from '../utils/results'
import { backend } from '../lib/backend'
import { DetailsModal } from './DetailsModal'
import styles from './DetailsModal.module.css'

vi.mock('../lib/backend', () => ({
  backend: {
    checkUrls: vi.fn().mockResolvedValue(undefined),
    crawlSite: vi.fn().mockResolvedValue(undefined),
    cancelCheck: vi.fn(),
    setPaused: vi.fn().mockResolvedValue(false),
    getPaused: vi.fn().mockResolvedValue(false),
    exportResults: vi.fn().mockResolvedValue(undefined),
    reloadWindow: vi.fn(),
    getScreenshot: vi.fn(),
    openExternal: vi.fn().mockResolvedValue(undefined),
    openScreenshotsFolder: vi.fn().mockResolvedValue(undefined),
    deleteScreenshots: vi.fn().mockResolvedValue(undefined),
    retryScreenshot: vi.fn().mockResolvedValue({}),
    onProgress: vi.fn().mockImplementation(() => () => {}),
    onResult: vi.fn().mockImplementation(() => () => {}),
    onStepUpdate: vi.fn().mockImplementation(() => () => {}),
    onExportStatus: vi.fn().mockImplementation(() => () => {}),
  },
}))

const LONG_URL =
  'https://example.com/really/long/path/that/keeps/going/and/going/and/going/for/testing/screenshot/modal/url/rendering?with=query&and=more&parameters=to-force-overflow'

const BASE_RESULT: LinkCheckResult = {
  url: LONG_URL,
  status: 404,
  statusText: 'Not Found',
  responseTime: 123,
  errorCategory: ErrorCategory.NOT_FOUND,
  errorDetails: {
    specificError: '404 Not Found',
    description: 'Link returned not found',
    suggestedAction: 'Update URL',
    isRetryable: false,
  },
  screenshotPath: '/tmp/screenshot.png',
  checkedAt: '2026-03-07T00:00:00.000Z',
}

function setSelectedResult(url: string = LONG_URL): void {
  // The modal derives its row from the live results array via selectedResultKey,
  // so the result must be present in crawlResults (the active mode's array) and
  // the key set to match.
  const result: LinkCheckResult = { ...BASE_RESULT, url }
  useAppStore.setState({
    mode: 'crawl',
    crawlResults: [result],
    selectedResultKey: getResultKey(result),
  })
}

function setClipboardWriteText(mock: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: mock,
    },
  })
}

function setExecCommand(mock: ReturnType<typeof vi.fn>): void {
  // `execCommand` is deprecated and absent from the TS DOM lib, so cast to assign the mock.
  ;(document as any).execCommand = mock
}

describe('DetailsModal', () => {
  beforeEach(() => {
    vi.useRealTimers()
    useAppStore.setState({ selectedResultKey: null, crawlResults: [] })
    // getScreenshot hangs by default so a modal without a resolved screenshot
    // doesn't settle mid-test; tests that need it override via mockResolvedValueOnce.
    vi.mocked(backend.getScreenshot).mockImplementation(
      () => new Promise<string>(() => {}),
    )
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState({
      selectedResultKey: null,
      crawlResults: [],
      screenshotRetrying: {},
    })
    vi.clearAllMocks()
  })

  it('renders the status badge and screenshot path in the header; URL in the metadata Broken Link row', () => {
    setSelectedResult()
    render(<DetailsModal />)

    // Header shows the status badge and the screenshot path, but not the URL
    // or Found On value (those live in metadata).
    expect(screen.queryByTitle('Direct URL check')).toBeNull()
    expect(screen.getByText(BASE_RESULT.screenshotPath!)).toBeTruthy()
    expect(screen.getByTestId('screenshot-open-folder-btn')).toBeTruthy()

    // The URL lives in the metadata "Broken Link" row.
    const brokenLinkEl = screen.getByText(LONG_URL)
    expect(brokenLinkEl.className).toContain(styles.metaValueText)

    const copyBtn = screen.getByRole('button', { name: 'Copy URL' })
    expect(copyBtn.getAttribute('title')).toBe('Copy URL')
    expect(screen.getByTestId('screenshot-url-copy-icon')).toBeTruthy()
  })

  it('does not render the screenshot path in the header when there is none', () => {
    const result: LinkCheckResult = { ...BASE_RESULT, screenshotPath: undefined }
    useAppStore.setState({
      mode: 'crawl',
      crawlResults: [result],
      selectedResultKey: getResultKey(result),
    })
    render(<DetailsModal />)

    expect(screen.queryByTestId('screenshot-open-folder-btn')).toBeNull()
  })

  it('opens the screenshots folder when the header folder button is clicked', () => {
    setSelectedResult()
    render(<DetailsModal />)

    const btn = screen.getByTestId('screenshot-open-folder-btn')
    fireEvent.click(btn)

    expect(backend.openScreenshotsFolder).toHaveBeenCalledTimes(1)
  })

  it('copies URL using clipboard API and resets tooltip label after timeout', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboardWriteText(writeText)
    setSelectedResult()
    render(<DetailsModal />)

    const copyBtn = screen.getByRole('button', { name: 'Copy URL' })
    fireEvent.click(copyBtn)

    await act(async () => {
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(LONG_URL)
    expect(copyBtn.getAttribute('title')).toBe('Copied!')
    expect(copyBtn.getAttribute('aria-label')).toBe('Copied!')
    expect(screen.getByTestId('screenshot-url-copy-copied-icon')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(copyBtn.getAttribute('title')).toBe('Copy URL')
  })

  it('falls back to execCommand when clipboard API fails', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('permission denied'))
    const execCommand = vi.fn().mockReturnValue(true)
    setClipboardWriteText(writeText)
    setExecCommand(execCommand)
    setSelectedResult()
    render(<DetailsModal />)

    const copyBtn = screen.getByRole('button', { name: 'Copy URL' })
    fireEvent.click(copyBtn)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(LONG_URL)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(copyBtn.getAttribute('title')).toBe('Copied!')
    expect(screen.getByTestId('screenshot-url-copy-copied-icon')).toBeTruthy()
  })

  it('copies Found On fallback value from metadata', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboardWriteText(writeText)
    setSelectedResult()
    render(<DetailsModal />)

    const foundOnCopyBtn = screen.getByTestId('screenshot-meta-found-on-copy-button')
    fireEvent.click(foundOnCopyBtn)

    await act(async () => {
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith('Direct URL check')
    expect(foundOnCopyBtn.getAttribute('title')).toBe('Copied!')
  })

  it('shows temporary failure feedback when clipboard and fallback fail', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockRejectedValue(new Error('permission denied'))
    const execCommand = vi.fn().mockReturnValue(false)
    setClipboardWriteText(writeText)
    setExecCommand(execCommand)
    setSelectedResult()
    render(<DetailsModal />)

    const copyBtn = screen.getByRole('button', { name: 'Copy URL' })
    fireEvent.click(copyBtn)

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(copyBtn.getAttribute('title')).toBe('Copy failed')
    expect(copyBtn.getAttribute('aria-label')).toBe('Copy failed')
    expect(screen.getByTestId('screenshot-url-copy-icon')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(copyBtn.getAttribute('title')).toBe('Copy URL')
  })

  // ── Zoom interactions ───────────────────────────────────────────────────
  // The zoom controls only render once dataUrl is set, so these tests resolve
  // the getScreenshot promise before asserting. The wheel listener is attached
  // non-passively via a ref, so we dispatch a native WheelEvent on the <img>.

  function resolveScreenshot(dataUrl = 'data:image/png;base64,AAA'): void {
    vi.mocked(backend.getScreenshot).mockResolvedValueOnce(dataUrl)
  }

  async function renderWithScreenshot(url: string = LONG_URL) {
    resolveScreenshot()
    setSelectedResult(url)
    render(<DetailsModal />)
    await act(async () => {
      await Promise.resolve()
    })
    return screen.getByTestId('screenshot-image') as HTMLImageElement
  }

  it('renders zoom toolbar with 100% readout initially', async () => {
    await renderWithScreenshot()
    expect(screen.getByTestId('zoom-readout').textContent).toBe('100%')
    // Zoom out / reset disabled at floor; zoom in enabled.
    expect(screen.getByTestId('zoom-out-btn')).toHaveProperty('disabled', true)
    expect(screen.getByTestId('zoom-reset-btn')).toHaveProperty('disabled', true)
    expect(screen.getByTestId('zoom-in-btn')).toHaveProperty('disabled', false)
  })

  it('zoom in / out buttons change scale and readout, clamped to bounds', async () => {
    await renderWithScreenshot()
    const readout = screen.getByTestId('zoom-readout')

    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    expect(readout.textContent).toBe('120%')

    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    expect(readout.textContent).toBe('144%')

    // Reset becomes available once zoomed in.
    expect(screen.getByTestId('zoom-reset-btn')).toHaveProperty('disabled', false)

    fireEvent.click(screen.getByTestId('zoom-out-btn'))
    expect(readout.textContent).toBe('120%')

    // Out clamps at 100% and disables.
    fireEvent.click(screen.getByTestId('zoom-out-btn'))
    expect(readout.textContent).toBe('100%')
    expect(screen.getByTestId('zoom-out-btn')).toHaveProperty('disabled', true)
  })

  it('reset button returns to 100% and re-centers', async () => {
    await renderWithScreenshot()
    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('144%')

    fireEvent.click(screen.getByTestId('zoom-reset-btn'))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('100%')
  })

  it('double-clicking the image resets zoom to 100%', async () => {
    await renderWithScreenshot()
    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('144%')

    fireEvent.doubleClick(screen.getByTestId('screenshot-image'))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('100%')
  })

  it('wheel up zooms in, wheel down zooms out', async () => {
    const img = await renderWithScreenshot()

    // deltaY < 0 (scroll up) zooms in.
    fireEvent.wheel(img, { deltaY: -100 })
    expect(screen.getByTestId('zoom-readout').textContent).toBe('120%')

    // deltaY > 0 (scroll down) zooms out, back toward 100%.
    fireEvent.wheel(img, { deltaY: 100 })
    expect(screen.getByTestId('zoom-readout').textContent).toBe('100%')
  })

  it('resets zoom to 100% when the selected result changes', async () => {
    await renderWithScreenshot()
    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    fireEvent.click(screen.getByTestId('zoom-in-btn'))
    expect(screen.getByTestId('zoom-readout').textContent).toBe('144%')

    // Select a different result with a distinct screenshotPath so the load
    // effect (which drives the reset) re-fires.
    resolveScreenshot()
    const other: LinkCheckResult = { ...BASE_RESULT, url: 'https://example.com/another', screenshotPath: '/tmp/other.png' }
    await act(async () => {
      useAppStore.setState({
        mode: 'crawl',
        crawlResults: [other],
        selectedResultKey: getResultKey(other),
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByTestId('zoom-readout').textContent).toBe('100%')
  })

  // ── Capturing / waiting state ────────────────────────────────────────────
  // When the check is mid-flight (no screenshotPath yet, not COMPLETE), the
  // modal shows the "Capturing screenshot…" waiting state with a spinner.

  function setCapturingResult(): LinkCheckResult {
    const result: LinkCheckResult = {
      ...BASE_RESULT,
      screenshotPath: undefined,
      currentStep: LinkCheckStep.SCREENSHOT_START,
    }
    useAppStore.setState({
      mode: 'crawl',
      crawlResults: [result],
      selectedResultKey: getResultKey(result),
    })
    return result
  }

  it('shows the spinner + "Capturing screenshot…" label while a capture is in flight', () => {
    setCapturingResult()
    const { container } = render(<DetailsModal />)

    expect(screen.getByText('Capturing screenshot…')).toBeTruthy()
    // The spinner renders an inline SVG (Loader2) inside the loading block.
    expect(container.querySelector('svg')).toBeTruthy()
  })

  // ── Screenshot retry ─────────────────────────────────────────────────────
  // The retry button renders only when screenshotCaptureError is set (not in
  // BASE_RESULT, which has a screenshotPath), so these set up a failed row.

  function setFailedResult(foundOnPage?: string): LinkCheckResult {
    const result: LinkCheckResult = {
      ...BASE_RESULT,
      screenshotPath: undefined,
      screenshotCaptureError: 'Failed on https://example.com: timed out',
      foundOnPage,
    }
    useAppStore.setState({
      mode: 'crawl',
      crawlResults: [result],
      selectedResultKey: getResultKey(result),
    })
    return result
  }

  it('renders the failure message and an enabled Retry button when foundOnPage is present', () => {
    setFailedResult('https://referrer.example')

    render(<DetailsModal />)

    expect(screen.getByText('Screenshot capture failed')).toBeTruthy()
    const retryBtn = screen.getByTestId('screenshot-retry-btn')
    expect(retryBtn.tagName).toBe('BUTTON')
    expect(retryBtn).toHaveProperty('disabled', false)
  })

  it('disables the Retry button with an explanatory tooltip when there is no referrer', () => {
    // No foundOnPage → a direct check has no page to screenshot.
    setFailedResult(undefined)

    render(<DetailsModal />)

    const retryBtn = screen.getByTestId('screenshot-retry-btn')
    expect(retryBtn).toHaveProperty('disabled', true)
    expect(retryBtn.getAttribute('title')).toBe('No source page — cannot retry')
  })

  it('invokes retryScreenshot with the result identity when the button is clicked', async () => {
    vi.mocked(backend.retryScreenshot).mockResolvedValue({ screenshotPath: '/tmp/retried.jpg' })
    const result = setFailedResult('https://referrer.example')

    render(<DetailsModal />)
    fireEvent.click(screen.getByTestId('screenshot-retry-btn'))

    expect(backend.retryScreenshot).toHaveBeenCalledTimes(1)
    expect(backend.retryScreenshot).toHaveBeenCalledWith({
      foundOnPage: 'https://referrer.example',
      url: result.url,
      sn: result.sn,
    })
  })

  it('shows "Retrying…" while a retry is in flight', () => {
    const result = setFailedResult('https://referrer.example')
    const key = getResultKey(result)
    // Simulate the store flipping the in-flight flag on (the action does this
    // before awaiting the backend call).
    useAppStore.setState({ screenshotRetrying: { [key]: true } })

    render(<DetailsModal />)

    expect(screen.getByText('Retrying…')).toBeTruthy()
    // The failure branch (with its button) is replaced by the retrying branch,
    // so the button is absent while retrying.
    expect(screen.queryByTestId('screenshot-retry-btn')).toBeNull()
  })

  it('clears the stale error after a successful retry', async () => {
    vi.mocked(backend.retryScreenshot).mockResolvedValue({
      screenshotPath: '/tmp/retried.jpg',
      targetElementHtml: '<a>found</a>',
    })
    setFailedResult('https://referrer.example')

    render(<DetailsModal />)
    fireEvent.click(screen.getByTestId('screenshot-retry-btn'))

    // Allow the store's async retryScreenshot action to settle. getScreenshot
    // is still hanging (its default beforeEach mock), so the image effect sets
    // dataUrl to '' — but the failure block must be gone because the row now
    // has a screenshotPath.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    // The retry success path replaces screenshotPath on the live row, so the
    // failure branch (and its button) no longer renders.
    expect(screen.queryByText('Screenshot capture failed')).toBeNull()
    expect(screen.queryByTestId('screenshot-retry-btn')).toBeNull()
  })
})
