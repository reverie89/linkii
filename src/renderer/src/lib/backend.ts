/**
 * Renderer→backend contract, backed by Tauri commands + events.
 *
 * The renderer imports the `backend` object and calls methods directly — no
 * global window bridge. Under the hood:
 *  - request/response calls map to Tauri `invoke('command', { args })`,
 *    implemented as `#[tauri::command]` on the Rust side.
 *  - the 4 backend→renderer event channels map to `app.emit` on the Rust side
 *    and `listen` here. Each `on*` returns an unsubscribe function; the hooks
 *    store these in refs for cleanup.
 *
 * `Backend` is the type contract: drift between the interface and the object
 * is a compile error. The wire types come from `shared/types.ts`, mirrored by
 * the serde structs in `src-tauri/src/types.rs`.
 *
 * IMPORTANT: Tauri events deliver `{ payload: T }`; the callbacks here receive
 * the payload directly, so each listener unwraps `.payload`.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import type {
  ElementType,
  ExportStatus as ExportStatusPayload,
  ExportStatusKind,
  LinkCheckResult,
  ProgressUpdate,
  ScreenshotRetryResult,
  StepUpdate,
} from '../../../shared/types'

/**
 * The backend contract: every method the renderer may call.
 * Mirrors the `#[tauri::command]` set registered in `src-tauri/src/lib.rs`.
 */
export interface Backend {
  // ── Request / response (invoke → #[tauri::command]) ──────────────────────
  checkUrls: (urls: string[], options?: { checkResources?: boolean }) => Promise<void>
  crawlSite: (startUrl: string, options?: { checkResources?: boolean }) => Promise<void>
  cancelCheck: () => void
  setPaused: (paused: boolean) => Promise<boolean>
  getPaused: () => Promise<boolean>
  exportResults: (results: LinkCheckResult[], outputPath: string) => Promise<void>
  getScreenshot: (filePath: string) => Promise<string>
  openExternal: (url: string) => Promise<void>
  openScreenshotsFolder: () => Promise<void>
  deleteScreenshots: (files: string[]) => Promise<void>
  retryScreenshot: (args: {
    foundOnPage?: string
    url: string
    sn?: number
    elementType?: ElementType
  }) => Promise<ScreenshotRetryResult>
  reloadWindow: () => void
  // ── Events (listen ← app.emit) ───────────────────────────────────────────
  onProgress: (callback: (data: ProgressUpdate) => void) => () => void
  onResult: (callback: (result: LinkCheckResult) => void) => () => void
  onStepUpdate: (callback: (step: StepUpdate) => void) => () => void
  onExportStatus: (
    callback: (status: ExportStatusKind, message?: string) => void,
  ) => () => void
}

/**
 * Wraps a Tauri `listen` in an unsubscribe handle that is safe to call even
 * if the listener was rejected before the listen resolved. Each `on*` method
 * below uses this so callers always get back a plain `() => void` cleanup.
 */
function listenOnce<T>(
  eventName: string,
  onPayload: (payload: T) => void,
): () => void {
  let unlisten: UnlistenFn | undefined
  let active = true
  listen<T>(eventName, (event) => onPayload(event.payload)).then((fn) => {
    if (!active) fn()
    else unlisten = fn
  })
  return () => {
    active = false
    unlisten?.()
  }
}

/** The backend implementation. Satisfies `Backend` with no cast. */
export const backend: Backend = {
  // ── Request / response (invoke → #[tauri::command]) ──────────────────────

  async checkUrls(
    urls: string[],
    options?: { checkResources?: boolean },
  ): Promise<void> {
    await invoke('check_urls', { urls, checkResources: options?.checkResources ?? false })
  },

  async crawlSite(
    startUrl: string,
    options?: { checkResources?: boolean },
  ): Promise<void> {
    await invoke('crawl_site', { startUrl, checkResources: options?.checkResources ?? false })
  },

  cancelCheck(): void {
    // Fire-and-forget: the command has no result.
    void invoke('cancel_check')
  },

  async setPaused(paused: boolean): Promise<boolean> {
    return invoke<boolean>('set_paused', { paused })
  },

  async getPaused(): Promise<boolean> {
    return invoke<boolean>('get_paused')
  },

  async exportResults(results: LinkCheckResult[], outputPath: string): Promise<void> {
    await invoke('export_results', { results, outputPath })
  },

  async getScreenshot(filePath: string): Promise<string> {
    // Returns a base64 data URL.
    return invoke<string>('get_screenshot', { filePath })
  },

  async openExternal(url: string): Promise<void> {
    await openUrl(url)
  },

  async openScreenshotsFolder(): Promise<void> {
    // The screenshots directory resolution lives on the Rust side
    // (exe-dir → appData fallback), so route through the command rather
    // than trying to reconstruct the path here.
    await invoke('open_screenshots_folder')
  },

  async deleteScreenshots(files: string[]): Promise<void> {
    await invoke('delete_screenshots', { files })
  },

  async retryScreenshot(args: {
    foundOnPage?: string
    url: string
    sn?: number
    elementType?: ElementType
  }): Promise<ScreenshotRetryResult> {
    // Always resolves to a ScreenshotRetryResult — a capture failure is a
    // normal outcome (reported via screenshotCaptureError), not a rejection.
    return invoke<ScreenshotRetryResult>('retry_screenshot', args)
  },

  reloadWindow(): void {
    // Reload this webview's content. We're already running inside the
    // webview, so the browser location API is the direct equivalent of
    // a window reload — no round-trip through the Rust side needed.
    location.reload()
  },

  // ── Events (listen ← app.emit) ───────────────────────────────────────────
  // Each returns an unsubscribe function; the hooks collect these for cleanup.

  onProgress(callback: (data: ProgressUpdate) => void): () => void {
    return listenOnce<ProgressUpdate>('check-progress', callback)
  },

  onResult(callback: (result: LinkCheckResult) => void): () => void {
    return listenOnce<LinkCheckResult>('check-result', callback)
  },

  onStepUpdate(callback: (step: StepUpdate) => void): () => void {
    return listenOnce<StepUpdate>('check-step-update', callback)
  },

  /**
   * The backend emits a single { status, message? } object; the contract
   * splits it back into two arguments.
   */
  onExportStatus(
    callback: (status: ExportStatusKind, message?: string) => void,
  ): () => void {
    return listenOnce<ExportStatusPayload>('export-status', (payload) =>
      callback(payload.status, payload.message),
    )
  },
}
