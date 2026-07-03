import { useEffect, useState } from 'react'
import { Settings } from 'lucide-react'
import { useAppStore, type AppMode } from '../store/useAppStore'
import { useLinkChecker } from '../hooks/useLinkChecker'
import { useExport } from '../hooks/useExport'
import { stageProgressPct } from '../utils/progress'
import { selectStageCounts } from '../selectors/results'
import { CrawlModePanel } from './CrawlModePanel'
import { CheckUrlsPanel } from './CheckUrlsPanel'
import { PreferencesModal } from './PreferencesModal'
import styles from './TopBar.module.css'

/**
 * Top bar: mode toggle, Export/Preferences actions, the active mode's input
 * panel, and the progress bar. Each mode's input + error state lives in its
 * own panel component (CrawlModePanel / CheckUrlsPanel); TopBar only owns the
 * shared mode-toggle + action cluster + progress.
 */
export function TopBar() {
  const isProcessing = useAppStore((s) => s.isProcessing)
  const progress = useAppStore((s) => s.progress)
  const mode = useAppStore((s) => s.mode)
  const setMode = useAppStore((s) => s.setMode)
  const selectedResultKey = useAppStore((s) => s.selectedResultKey)
  const checkResources = useAppStore((s) => s.checkResources)
  const setCheckResources = useAppStore((s) => s.setCheckResources)
  // Per-stage counts derived from the result array — single source of truth shared
  // with the table, so the progress text can never drift out of sync with the rows.
  // Uses all rows (not link-filtered) so the denominator matches what the table
  // renders — in crawl mode that includes the crawled pages themselves.
  const stages = useAppStore(selectStageCounts)

  const { cancelCheck, togglePause, isPaused, isCancelling } = useLinkChecker()
  const { exportResults, exportStatus } = useExport()
  const [prefModalOpen, setPrefModalOpen] = useState(false)
  const isDetailsModalOpen = selectedResultKey !== null

  // Handle Escape key to abort crawling
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (event.defaultPrevented) return
      if (!isProcessing || isCancelling || isDetailsModalOpen) return
      event.preventDefault()
      cancelCheck()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isProcessing, isCancelling, isDetailsModalOpen, cancelCheck])

  function handleModeSwitch(newMode: AppMode) {
    setMode(newMode)
  }

  const isCrawl = mode === 'crawl'

  // Progress = rows processed / rows found. Both come from the same result
  // array (stages) the table renders, so numerator and denominator are always
  // the same scope and can never drift out of sync — including in crawl mode,
  // where this counts pages + links together (matching the table).
  const pct = stageProgressPct(stages.completed, stages.total)

  return (
    <div className={styles.topBar}>
      {/* Row 1: Mode toggle + Export */}
      <div className={styles.row1}>
        <div className={styles.modeToggle} role="group" aria-label="Mode">
          <button
            className={`${styles.modeBtn} ${isCrawl ? styles.modeBtnActive : ''}`}
            onClick={() => handleModeSwitch('crawl')}
            disabled={isProcessing}
          >
            Check Website
          </button>
          <button
            className={`${styles.modeBtn} ${!isCrawl ? styles.modeBtnActive : ''}`}
            onClick={() => handleModeSwitch('check')}
            disabled={isProcessing}
          >
            Check URLs
          </button>
        </div>
        <div className={styles.actions}>
          <button
            className={`btn btn--success ${styles.exportBtn}`}
            onClick={exportResults}
            disabled={exportStatus === 'processing'}
          >
            {exportStatus === 'processing' ? 'Exporting…' :
             exportStatus === 'completed' ? 'Exported!' : 'Export'}
          </button>
          <button
            className={`btn btn--ghost ${styles.prefBtn}`}
            onClick={() => setPrefModalOpen(true)}
            aria-label="Preferences"
            title="Preferences"
          >
            <Settings size={16} />
          </button>
          {prefModalOpen && <PreferencesModal onClose={() => setPrefModalOpen(false)} />}
        </div>
      </div>

      {/* Active mode's input panel */}
      {isCrawl ? (
        <CrawlModePanel
          isProcessing={isProcessing}
          isPaused={isPaused}
          isCancelling={isCancelling}
          onTogglePause={togglePause}
          onCancel={cancelCheck}
        />
      ) : (
        <CheckUrlsPanel
          isProcessing={isProcessing}
          isPaused={isPaused}
          isCancelling={isCancelling}
          onTogglePause={togglePause}
          onCancel={cancelCheck}
        />
      )}

      {/* Shared run option: also check non-anchor resources (images, scripts,
          stylesheets, …) discovered on the entered/crawled pages. Off by
          default — it greatly increases URLs-per-page and runtime. Applies to
          both modes, so it lives here rather than duplicated per panel. */}
      <div className={styles.optionsRow}>
        <label className={styles.optionLabel} title="Also discover and check <img>, <script>, <link>, <iframe> and other non-anchor resources on each page. Increases check time.">
          <input
            type="checkbox"
            className={styles.optionCheckbox}
            checked={checkResources}
            onChange={(e) => setCheckResources(e.target.checked)}
            disabled={isProcessing}
          />
          Also check resources (images, scripts, stylesheets)
        </label>
      </div>

      {/* Progress — per-stage counts all derive from the same result array as
          the table, so the bar and counters can never drift out of sync. */}
      {(isProcessing || stages.total > 0) && (
        <div className={styles.progressRow}>
          <div className={styles.progressBar}>
            <div className={styles.progressFill} style={{ width: `${pct}%` }} />
          </div>
          <span className={styles.progressText}>
            {isCrawl && progress?.pagesCrawled != null && (
              <>{progress.pagesCrawled} pages crawled{' · '}</>
            )}
            {pct}%{' · '}{stages.completed} / {stages.total} items
          </span>
        </div>
      )}
    </div>
  )
}
