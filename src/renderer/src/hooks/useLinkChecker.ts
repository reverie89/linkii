import { useEffect, useRef } from 'react'
import { useAppStore } from '../store/useAppStore'
import { isBroken } from '../../../shared/types'
import type { LinkCheckResult, ProgressUpdate, StepUpdate } from '../../../shared/types'
import { toError } from '../utils/errors'
import { formatDuration } from '../utils/format'
import { backend } from '../lib/backend'

/**
 * Orchestrates the link check and site crawl workflows.
 * - Manages subscriptions to backend progress/result events
 * - Dispatches results to the Zustand store based on operation type
 *
 * Note: the store's setProcessing actions are called here,
 * not inside the store itself — the store owns state, this hook owns the workflow.
 *
 * Store access uses per-field selectors so this hook only re-subscribes to the
 * slices it renders against. Inside async callbacks we read the latest values
 * via `useAppStore.getState()` to avoid stale-closure bugs.
 */
export function useLinkChecker() {
  const isProcessing = useAppStore((s) => s.isProcessing)
  const isPaused = useAppStore((s) => s.isPaused)
  const isCancelling = useAppStore((s) => s.isCancelling)
  const setProcessing = useAppStore((s) => s.setProcessing)
  const setCancelling = useAppStore((s) => s.setCancelling)
  const setPaused = useAppStore((s) => s.setPaused)
  const updateProgress = useAppStore((s) => s.updateProgress)
  const addUrlCheckResult = useAppStore((s) => s.addUrlCheckResult)
  const addCrawlResult = useAppStore((s) => s.addCrawlResult)
  const updateStepProgress = useAppStore((s) => s.updateStepProgress)
  const addNotice = useAppStore((s) => s.addNotice)
  const unsubscribeRefs = useRef<Array<() => void>>([])

  function cleanup() {
    unsubscribeRefs.current.forEach((fn: () => void) => fn())
    unsubscribeRefs.current = []
  }

  useEffect(() => {
    return cleanup
  }, [])

  useEffect(() => {
    backend
      .getPaused()
      .then((paused) => setPaused(paused))
      .catch((error) => console.warn('Failed to load paused state:', error))
  }, [setPaused])

  function subscribeToEvents() {
    const currentMode = useAppStore.getState().mode
    const unsubProgress = backend.onProgress((data: ProgressUpdate) => {
      updateProgress(data)
    })
    const unsubResult = backend.onResult((result: LinkCheckResult) => {
      // Route results to the appropriate result array based on current mode
      if (currentMode === 'check') {
        addUrlCheckResult(result)
      } else {
        addCrawlResult(result)
      }
    })
    const unsubStepUpdate = backend.onStepUpdate((step: StepUpdate) => {
      // Update step progress for real-time updates
      updateStepProgress(step)
    })
    unsubscribeRefs.current = [unsubProgress, unsubResult, unsubStepUpdate]
  }

  async function startCheck(urlsOverride?: string[]) {
    const state = useAppStore.getState()
    const urlsToCheck = urlsOverride ?? state.urls
    if (urlsToCheck.length === 0) {
      throw new Error('No URLs to check.')
    }
    if (state.isProcessing) {
      throw new Error('A check is already in progress.')
    }

    cleanup()
    setProcessing(true)
    setCancelling(false)
    subscribeToEvents()

    const startedAt = Date.now()
    let cancelled = false
    let results: LinkCheckResult[] = []

    try {
      await backend.setPaused(state.isPaused)
      await backend.checkUrls(urlsToCheck, { checkResources: state.checkResources })
    } catch (error) {
      console.error('Check URLs error:', error)
      throw toError(error, 'Failed to start URL check.')
    } finally {
      const endState = useAppStore.getState()
      cancelled = endState.isCancelling
      results = endState.urlCheckResults
      setProcessing(false)
      setCancelling(false)
      // Reset the pause flag so the next operation starts running, not frozen.
      // Without this, a Start→Pause→Cancel sequence leaks isPaused=true, and the
      // next startCheck reads it back (setPaused(state.isPaused)) — launching the
      // new run paused, which renders Pause/Cancel over a stuck bar.
      setPaused(false)
      cleanup()
      // Only announce a finished check if any results were collected.
      if (results.length > 0) {
        announceComplete({
          label: 'Check',
          cancelled,
          results,
          detail: `${urlsToCheck.length} URL${urlsToCheck.length === 1 ? '' : 's'}`,
          elapsedMs: Date.now() - startedAt,
        })
      }
    }
  }

  async function startCrawl(domain: string) {
    if (!domain.trim()) {
      throw new Error('Please enter a website URL to crawl.')
    }
    if (useAppStore.getState().isProcessing) {
      throw new Error('A check is already in progress.')
    }

    cleanup()
    setProcessing(true)
    setCancelling(false)
    subscribeToEvents()

    const startedAt = Date.now()
    let cancelled = false

    try {
      const crawlState = useAppStore.getState()
      await backend.setPaused(crawlState.isPaused)
      await backend.crawlSite(domain.trim(), { checkResources: crawlState.checkResources })
    } catch (error) {
      console.error('Crawl site error:', error)
      throw toError(error, 'Failed to start website crawl.')
    } finally {
      const endState = useAppStore.getState()
      cancelled = endState.isCancelling
      const results = endState.crawlResults
      setProcessing(false)
      setCancelling(false)
      // Reset the pause flag — see startCheck for rationale.
      setPaused(false)
      cleanup()
      // Only announce a finished crawl if any results were collected.
      if (results.length > 0) {
        announceComplete({
          label: 'Crawl',
          cancelled,
          results,
          detail: domain.trim(),
          elapsedMs: Date.now() - startedAt,
        })
      }
    }
  }

  function announceComplete({
    label,
    cancelled,
    results,
    detail,
    elapsedMs,
  }: {
    /** Task label used in the title, e.g. "Crawl" or "Check". */
    label: string
    cancelled: boolean
    results: LinkCheckResult[]
    /** Scope shown beneath the message (domain for crawl, URL count for check). */
    detail: string
    elapsedMs: number
  }) {
    const total = results.length
    const broken = results.filter((r) => isBroken(r.errorCategory)).length

    if (cancelled) {
      addNotice({
        variant: 'warning',
        title: `${label} cancelled`,
        message: `${total} link${total === 1 ? '' : 's'} checked before cancel`,
        detail,
      })
      return
    }

    addNotice({
      variant: 'success',
      title: `${label} complete`,
      message: `${total} link${total === 1 ? '' : 's'} checked · ${broken} broken`,
      detail: `${detail} · ${formatDuration(elapsedMs)}`,
    })
  }

  function cancelCheck() {
    if (!useAppStore.getState().isProcessing) return
    // Signal cancellation visually but do NOT call setProcessing(false) or cleanup() here.
    // The finally blocks in startCheck/startCrawl are the sole cleanup path, which prevents
    // a race where the user starts a new operation before the old one's finally runs and
    // that finally block kills the new operation's listeners.
    setCancelling(true)
    backend.cancelCheck()
  }

  async function togglePause() {
    const next = !useAppStore.getState().isPaused
    setPaused(next)
    try {
      const persisted = await backend.setPaused(next)
      setPaused(persisted)
    } catch (error) {
      console.error('Failed to set paused state:', error)
      setPaused(!next)
    }
  }

  return {
    startCheck,
    startCrawl,
    cancelCheck,
    togglePause,
    isPaused,
    isCancelling,
  }
}
