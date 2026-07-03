import { vi } from 'vitest'
import type { Backend } from '../lib/backend'

/**
 * A fully-stubbed `Backend` for component/hook tests. Every method is a
 * `vi.fn()` with a benign default return, so tests can assert on calls
 * (`backend.checkUrls`) or override per-test as needed.
 *
 * Use with `vi.mock('../lib/backend', ...)` so the module under test picks
 * up this object in place of the real Tauri-backed implementation.
 */
export function createMockBackend(): Backend {
  return {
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
    retryScreenshot: vi.fn().mockResolvedValue({}),
    onProgress: vi.fn().mockImplementation(() => () => {}),
    onResult: vi.fn().mockImplementation(() => () => {}),
    onStepUpdate: vi.fn().mockImplementation(() => () => {}),
    onExportStatus: vi.fn().mockImplementation(() => () => {}),
  }
}
