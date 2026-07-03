import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorCategory, type LinkCheckResult } from '../../../shared/types'
import { useAppStore } from '../store/useAppStore'
import { backend } from '../lib/backend'
import { ReportTable } from './ReportTable'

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

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 40,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 40,
      })),
  }),
}))

const INITIAL_STORE = useAppStore.getState()

const PAGE_URL = 'https://example.com/articles/123'
const LINK_URL = 'https://broken.example.com/target'
const SITEMAP_URL = 'https://example.com/sitemap.xml'
const SITEMAP_LINK_URL = 'https://example.com/from-sitemap'

const RESULT: LinkCheckResult = {
  sn: 1,
  url: LINK_URL,
  status: 404,
  statusText: 'Not Found',
  responseTime: 210,
  errorCategory: ErrorCategory.NOT_FOUND,
  errorDetails: {
    specificError: '404 Not Found',
    description: 'Missing resource',
    suggestedAction: 'Update the link',
    isRetryable: false,
  },
  checkedAt: '2026-03-08T00:00:00.000Z',
  foundOnPage: PAGE_URL,
}

const SITEMAP_RESULT: LinkCheckResult = {
  sn: 2,
  url: SITEMAP_LINK_URL,
  status: 500,
  statusText: 'Server Error',
  responseTime: 99,
  errorCategory: ErrorCategory.SERVER_ERROR,
  errorDetails: {
    specificError: '500 Internal Server Error',
    description: 'Server failed',
    suggestedAction: 'Retry later',
    isRetryable: true,
  },
  checkedAt: '2026-03-08T00:01:00.000Z',
  sourceSitemap: SITEMAP_URL,
}

function setClipboardWriteText(mock: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: mock,
    },
  })
}

describe('ReportTable copy actions', () => {
  function setBaseStore(result: LinkCheckResult): void {
    useAppStore.setState(INITIAL_STORE, true)
    useAppStore.setState({
      mode: 'crawl',
      crawlResults: [result],
      urlCheckResults: [],
      showFilter: 'all',
      searchQuery: '',
      checkedRows: new Set<string>(),
    })
  }

  beforeEach(() => {
    vi.useRealTimers()
    setBaseStore(RESULT)
  })

  it('renders page/link copy controls with the group expanded by default', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboardWriteText(writeText)
    render(<ReportTable />)

    // Link rows are visible on first render (groups start expanded).
    expect(screen.getByRole('button', { name: 'Copy Link URL' })).toBeTruthy()

    const pageCopyBtn = screen.getByRole('button', { name: 'Copy Page URL' })
    fireEvent.click(pageCopyBtn)

    await act(async () => {
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith(PAGE_URL)

    // Collapsing the group hides the link row.
    fireEvent.click(screen.getByRole('button', { name: `Collapse ${PAGE_URL}` }))
    expect(screen.queryByRole('button', { name: 'Copy Link URL' })).toBeNull()
  })

  it('renders a sitemap copy control for a sitemap-source group root', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboardWriteText(writeText)
    setBaseStore(SITEMAP_RESULT)
    render(<ReportTable />)

    // The sitemap root renders a copy control for the sitemap URL, not a page one.
    const sitemapCopyBtn = screen.getByRole('button', { name: 'Copy Sitemap URL' })
    fireEvent.click(sitemapCopyBtn)

    await act(async () => {
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith(SITEMAP_URL)

    // Link row is visible by default (group expanded).
    fireEvent.click(screen.getByRole('button', { name: 'Copy Link URL' }))

    await act(async () => {
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith(SITEMAP_LINK_URL)
  })

  it('copies page and link URLs without breaking existing open-link actions', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboardWriteText(writeText)

    render(<ReportTable />)

    fireEvent.click(screen.getByRole('button', { name: 'Copy Page URL' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(PAGE_URL)
    expect(backend.openExternal).toHaveBeenCalledTimes(0)

    // Link row is visible by default; click it to open externally.
    fireEvent.click(screen.getByRole('button', { name: LINK_URL }))
    expect(backend.openExternal).toHaveBeenCalledWith(LINK_URL)

    fireEvent.click(screen.getByRole('button', { name: 'Copy Link URL' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(writeText).toHaveBeenCalledWith(LINK_URL)
    expect(backend.openExternal).toHaveBeenCalledTimes(1)
  })
})
