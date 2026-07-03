import { useState, type FormEvent } from 'react'
import { useAppStore } from '../store/useAppStore'
import { useLinkChecker } from '../hooks/useLinkChecker'
import { validateUrl } from '../../../shared/urlValidator'
import { toErrorMessage } from '../utils/errors'
import { OperationControls } from './OperationControls'
import styles from './TopBar.module.css'

interface CrawlModePanelProps {
  isProcessing: boolean
  isPaused: boolean
  isCancelling: boolean
  onTogglePause: () => void
  onCancel: () => void
}

/**
 * The "Check Website" mode panel: a domain input + Start Crawl / Clear.
 * Owns its own input + error state (co-located with the form, not hoisted
 * into the parent TopBar).
 */
export function CrawlModePanel({
  isProcessing,
  isPaused,
  isCancelling,
  onTogglePause,
  onCancel,
}: CrawlModePanelProps) {
  const crawlDomain = useAppStore((s) => s.crawlDomain)
  const setCrawlDomain = useAppStore((s) => s.setCrawlDomain)
  const crawlResults = useAppStore((s) => s.crawlResults)
  const clearCrawlResults = useAppStore((s) => s.clearCrawlResults)
  const { startCrawl } = useLinkChecker()
  const [crawlStartError, setCrawlStartError] = useState<string | null>(null)

  function handleStartCrawl(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const raw = crawlDomain.trim()
    if (!raw) return
    const result = validateUrl(raw)
    if (!result.valid) {
      setCrawlStartError(result.reason)
      return
    }
    // Update the input to show the normalised URL
    setCrawlDomain(result.url)
    setCrawlStartError(null)
    void startCrawl(result.url).catch((error) => {
      setCrawlStartError(toErrorMessage(error, 'Failed to start website crawl.'))
    })
  }

  return (
    <>
      <form className={styles.crawlForm} onSubmit={handleStartCrawl}>
        <input
          className={styles.crawlInput}
          type="text"
          placeholder="Enter domain to crawl (e.g. example.com)"
          value={crawlDomain}
          onChange={(e) => {
            setCrawlDomain(e.target.value)
            if (crawlStartError) setCrawlStartError(null)
          }}
          disabled={isProcessing}
          spellCheck={false}
          autoFocus
        />
        {!isProcessing ? (
          <button
            type="submit"
            className={`btn btn--accent ${styles.checkBtn}`}
            disabled={!crawlDomain.trim()}
          >
            Start Crawl
          </button>
        ) : (
          <OperationControls
            onTogglePause={onTogglePause}
            onCancel={onCancel}
            isPaused={isPaused}
            isCancelling={isCancelling}
          />
        )}
        <button
          className={`btn btn--neutral ${styles.clearBtn}`}
          onClick={() => void clearCrawlResults()}
          disabled={isProcessing || (!crawlDomain.trim() && crawlResults.length === 0)}
        >
          Clear
        </button>
      </form>
      {crawlStartError && (
        <p className={styles.inlineError} role="alert">
          {crawlStartError}
        </p>
      )}
    </>
  )
}
