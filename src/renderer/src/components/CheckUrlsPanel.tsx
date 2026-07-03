import { useState, type FormEvent } from 'react'
import { useAppStore } from '../store/useAppStore'
import { useLinkChecker } from '../hooks/useLinkChecker'
import { processUrls } from '../../../shared/urlValidator'
import { toErrorMessage } from '../utils/errors'
import { OperationControls } from './OperationControls'
import styles from './TopBar.module.css'

interface CheckUrlsPanelProps {
  isProcessing: boolean
  isPaused: boolean
  isCancelling: boolean
  onTogglePause: () => void
  onCancel: () => void
}

/**
 * The "Check URLs" mode panel: a URL textarea + Add + Clear + Check Links.
 * Owns its own textarea + error state (co-located with the form, not hoisted
 * into the parent TopBar).
 */
export function CheckUrlsPanel({
  isProcessing,
  isPaused,
  isCancelling,
  onTogglePause,
  onCancel,
}: CheckUrlsPanelProps) {
  const urls = useAppStore((s) => s.urls)
  const addUrls = useAppStore((s) => s.addUrls)
  const removeUrl = useAppStore((s) => s.removeUrl)
  const clearUrlCheckResults = useAppStore((s) => s.clearUrlCheckResults)
  const { startCheck } = useLinkChecker()
  const [urlInput, setUrlInput] = useState('')
  const [checkStartError, setCheckStartError] = useState<string | null>(null)

  function getPendingUrlLines(): string[] {
    return urlInput.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
  }

  function handleUrlInputSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const lines = getPendingUrlLines()
    const { valid } = processUrls(lines)
    if (valid.length > 0) {
      addUrls(valid)
      setUrlInput('')
      setCheckStartError(null)
    }
  }

  function handleStartCheck() {
    const pendingLines = getPendingUrlLines()
    const { valid, invalid } = processUrls(pendingLines)
    const urlsToCheck = [...new Set([...urls, ...valid])]

    if (valid.length > 0) {
      addUrls(valid)
      setUrlInput('')
    }

    if (urlsToCheck.length === 0) {
      if (pendingLines.length > 0 || invalid.length > 0) {
        setCheckStartError('No valid URLs found. Add at least one valid http/https URL.')
      } else {
        setCheckStartError('Add at least one URL before starting.')
      }
      return
    }

    setCheckStartError(null)
    void startCheck(urlsToCheck).catch((error) => {
      setCheckStartError(toErrorMessage(error, 'Failed to start URL check.'))
    })
  }

  return (
    <>
      <div className={styles.row2}>
        <form className={styles.urlForm} onSubmit={handleUrlInputSubmit}>
          <textarea
            className={styles.urlInput}
            placeholder="Paste URLs here (one per line)"
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value)
              if (checkStartError) setCheckStartError(null)
            }}
            rows={2}
            autoFocus
          />
          <button type="submit" className={`btn btn--neutral ${styles.addBtn}`} disabled={!urlInput.trim()}>
            Add
          </button>
        </form>
      </div>

      {urls.length > 0 && (
        <ul className={styles.urlList}>
          {urls.map((url) => (
            <li key={url} className={styles.urlListItem}>
              <span className={styles.urlListUrl}>{url}</span>
              <button
                className={styles.removeUrlBtn}
                onClick={() => removeUrl(url)}
                disabled={isProcessing}
                aria-label={`Remove ${url}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className={styles.controls}>
        <span className={styles.urlCount}>{urls.length} URL{urls.length !== 1 ? 's' : ''}</span>
        <button className={`btn btn--neutral ${styles.clearBtn}`} onClick={() => void clearUrlCheckResults()} disabled={isProcessing || urls.length === 0}>
          Clear
        </button>
        {!isProcessing ? (
          <button
            className={`btn btn--accent ${styles.checkBtn}`}
            onClick={handleStartCheck}
            disabled={urls.length === 0 && !urlInput.trim()}
          >
            Check Links
          </button>
        ) : (
          <OperationControls
            onTogglePause={onTogglePause}
            onCancel={onCancel}
            isPaused={isPaused}
            isCancelling={isCancelling}
          />
        )}
      </div>
      {checkStartError && (
        <p className={styles.inlineError} role="alert">
          {checkStartError}
        </p>
      )}
    </>
  )
}
