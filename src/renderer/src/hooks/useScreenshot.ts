import { useEffect, useState } from 'react'
import { backend } from '../lib/backend'

/**
 * Load a screenshot file as a base64 data URL via IPC.
 *
 * The data URL form avoids the `file://` cross-origin restriction that bites
 * the renderer when it's served from `http://localhost` in dev mode. Depends on
 * the live `screenshotPath` so a capture finishing while the modal is open
 * re-fires the fetch (the new path replaces the empty/old one).
 *
 * Returns `''` while loading or when no path is set. Single responsibility:
 * fetch only — the caller wires any viewer-side reset (e.g. via
 * `useImageZoom`'s `resetKey`).
 */
export function useScreenshot(screenshotPath: string | undefined): string {
  const [dataUrl, setDataUrl] = useState('')

  useEffect(() => {
    let cancelled = false
    if (!screenshotPath) {
      setDataUrl('')
      return
    }
    backend
      .getScreenshot(screenshotPath)
      .then((url) => {
        if (!cancelled) setDataUrl(url)
      })
      .catch(() => {
        if (!cancelled) setDataUrl('')
      })

    return () => {
      cancelled = true
    }
  }, [screenshotPath])

  return dataUrl
}
