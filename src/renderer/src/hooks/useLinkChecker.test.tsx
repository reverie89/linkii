import { cleanup, renderHook, act, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLinkChecker } from './useLinkChecker'
import { useAppStore } from '../store/useAppStore'
import { backend } from '../lib/backend'

const INITIAL_STORE = useAppStore.getState()

// Inject a mock backend so the module under test picks it up in place of the
// real Tauri-backed implementation. `checkUrls` is left as a bare vi.fn so each
// test can wire its own deferred (the finally block is the code under test).
vi.mock('../lib/backend', () => ({
  backend: {
    checkUrls: vi.fn(),
    crawlSite: vi.fn().mockResolvedValue(undefined),
    cancelCheck: vi.fn(),
    setPaused: vi.fn().mockImplementation((paused: boolean) => Promise.resolve(paused)),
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

function resetStore(partial?: Partial<ReturnType<typeof useAppStore.getState>>): void {
  useAppStore.setState(INITIAL_STORE, true)
  if (partial) {
    useAppStore.setState(partial)
  }
}

/** A promise whose resolution we control externally. */
interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}
function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Wire `backend.checkUrls` to a deferred so the run stays in flight. */
function wireDeferredCheck(checkDeferred: Deferred<void>) {
  vi.mocked(backend.checkUrls).mockReturnValue(checkDeferred.promise)
}

describe('useLinkChecker pause lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    resetStore()
    vi.restoreAllMocks()
  })

  it('resets isPaused to false when a paused+cancelled operation completes (no leaked pause)', async () => {
    const checkDeferred = createDeferred<void>()
    wireDeferredCheck(checkDeferred)
    resetStore({ mode: 'check', urls: ['https://example.com/'] })
    const { result } = renderHook(() => useLinkChecker())

    // Kick off a run — it stays in flight because checkUrls awaits our deferred.
    let run!: Promise<void>
    act(() => {
      run = result.current.startCheck()
    })
    await waitFor(() => {
      expect(useAppStore.getState().isProcessing).toBe(true)
    })

    // Pause, then cancel — the classic leak trigger.
    await act(async () => {
      await result.current.togglePause() // isPaused → true
    })
    expect(useAppStore.getState().isPaused).toBe(true)

    act(() => {
      result.current.cancelCheck()
    })
    expect(useAppStore.getState().isCancelling).toBe(true)

    // Let the operation finish → finally block runs.
    await act(async () => {
      checkDeferred.resolve()
      await run
    })

    // The fix: completion clears isPaused, so the next run won't start frozen.
    expect(useAppStore.getState().isProcessing).toBe(false)
    expect(useAppStore.getState().isCancelling).toBe(false)
    expect(useAppStore.getState().isPaused).toBe(false)
  })

  it('a fresh start after a paused+cancelled run does not inherit isPaused', async () => {
    const firstRun = createDeferred<void>()
    wireDeferredCheck(firstRun)
    resetStore({ mode: 'check', urls: ['https://example.com/'] })
    const { result } = renderHook(() => useLinkChecker())

    // First run: pause + cancel, then let it complete.
    let run1!: Promise<void>
    act(() => {
      run1 = result.current.startCheck()
    })
    await waitFor(() => expect(useAppStore.getState().isProcessing).toBe(true))
    await act(async () => {
      await result.current.togglePause()
    })
    act(() => {
      result.current.cancelCheck()
    })
    await act(async () => {
      firstRun.resolve()
      await run1
    })

    // Second run — before the fix this would call setPaused(true) and start frozen.
    vi.mocked(backend.setPaused).mockClear()
    const secondRun = createDeferred<void>()
    vi.mocked(backend.checkUrls).mockReturnValue(secondRun.promise)

    let run2!: Promise<void>
    act(() => {
      run2 = result.current.startCheck()
    })
    await waitFor(() => expect(useAppStore.getState().isProcessing).toBe(true))

    // The persisted pause flag passed to the backend must be false.
    expect(vi.mocked(backend.setPaused)).toHaveBeenCalledWith(false)
    expect(useAppStore.getState().isPaused).toBe(false)

    // Clean up the in-flight run.
    await act(async () => {
      secondRun.resolve()
      await run2
    })
  })
})
