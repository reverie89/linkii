import { ZoomIn, ZoomOut, RotateCw, FolderOpen, RotateCcw, X } from 'lucide-react'
import { ElementType, LinkCheckStep } from '../../../shared/types'
import type { LinkCheckResult } from '../../../shared/types'
import { useAppStore } from '../store/useAppStore'
import { selectSelectedResult } from '../selectors/results'
import { formatHtmlCode } from '../utils/htmlUtils'
import { formatCheckedAt, formatResponseTime } from '../utils/format'
import { getResultKey } from '../utils/results'
import { useDismissOnEscape } from '../hooks/useDismissOnEscape'
import { useImageZoom } from '../hooks/useImageZoom'
import { useScreenshot } from '../hooks/useScreenshot'
import { CopyActionButton } from './CopyActionButton'
import { Spinner } from './Spinner'
import { StatusBadge } from './StatusBadge'
import { backend } from '../lib/backend'
import styles from './DetailsModal.module.css'

/**
 * The noun for the "Target ___" panel header, derived from the broken
 * element's type. Absent type ⇒ "Element" (anchor default kept generic since
 * "Target Link" would be slightly odd phrasing).
 */
function targetElementLabel(et: ElementType | undefined): string {
  switch (et) {
    case ElementType.IMAGE:
      return 'Image'
    case ElementType.MEDIA:
      return 'Media'
    case ElementType.SCRIPT:
      return 'Script'
    case ElementType.STYLESHEET:
      return 'Stylesheet'
    case ElementType.IFRAME:
      return 'Iframe'
    case ElementType.EMBED:
      return 'Embed'
    case ElementType.ANCHOR:
    default:
      return 'Element'
  }
}

export function DetailsModal() {
  // Live row derived from selectedResultKey so the modal reacts to step updates
  // (e.g. a screenshot finishing while the modal is open) without sync wiring.
  const selectedResult = useAppStore(selectSelectedResult)
  const selectResult = useAppStore((s) => s.selectResult)
  const retryScreenshot = useAppStore((s) => s.retryScreenshot)
  const isOpen = Boolean(selectedResult)
  const dataUrl = useScreenshot(selectedResult?.screenshotPath)
  // Reset to 1x whenever the viewed screenshot source changes.
  const zoom = useImageZoom({ enabled: Boolean(dataUrl), resetKey: selectedResult?.screenshotPath })

  // Per-row retry flag: undefined/other falsy → not retrying this row.
  const retryingKey = selectedResult ? getResultKey(selectedResult) : ''
  const isRetrying = useAppStore((s) =>
    retryingKey ? Boolean(s.screenshotRetrying[retryingKey]) : false,
  )

  useDismissOnEscape(isOpen, () => selectResult(null))

  if (!selectedResult) return null
  const foundOnValue =
    selectedResult.foundOnPage ||
    (selectedResult.sourceSitemap
      ? `From sitemap: ${selectedResult.sourceSitemap}`
      : 'Direct URL check')

  return (
    <div
      className={styles.overlay}
      onClick={() => selectResult(null)}
      role="dialog"
      aria-modal="true"
      aria-label="Link details"
    >
      <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <div className={styles.statusBadge}>
            <StatusBadge result={selectedResult} />
          </div>
          {selectedResult.screenshotPath && (
            <div className={styles.screenshotPath}>
              <span className={styles.screenshotPathText}>{selectedResult.screenshotPath}</span>
              <button
                className={styles.openFolderBtn}
                onClick={() => backend.openScreenshotsFolder()}
                aria-label="Open screenshots folder"
                title="Open screenshots folder in file manager"
                type="button"
                data-testid="screenshot-open-folder-btn"
              >
                <FolderOpen size={14} />
              </button>
            </div>
          )}
          <div className={styles.headerActions}>
            <button
              className={styles.closeBtn}
              onClick={() => selectResult(null)}
              aria-label="Close"
              type="button"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {selectedResult.screenshotAnnotationError && (
          <div className={styles.annotationWarning}>
            Annotation failed: {selectedResult.screenshotAnnotationError}
          </div>
        )}

        {/* Center Panel: Screenshot. The wrapper is the zoom viewport — it owns
            the non-passive wheel listener via zoom.containerRef, so scrolling
            anywhere over it zooms (rather than being bound to the <img>, which
            mounts asynchronously after the data URL loads). */}
        <div ref={zoom.containerRef} className={styles.imageWrapper}>
          {dataUrl ? (
            <>
              <img
                ref={zoom.imgRef}
                src={dataUrl}
                alt={`Screenshot of ${selectedResult.url}`}
                className={`${styles.screenshot} ${zoom.isDragging ? styles.dragging : ''}`}
                style={{
                  transform: `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.scale})`,
                  transformOrigin: 'center center',
                  cursor: zoom.scale > 1 ? (zoom.isDragging ? 'grabbing' : 'grab') : 'default',
                }}
                onMouseDown={zoom.onMouseDown}
                onTouchStart={zoom.onTouchStart}
                onTouchMove={zoom.onTouchMove}
                onTouchEnd={zoom.onTouchEnd}
                onDoubleClick={zoom.reset}
                draggable={false}
                data-testid="screenshot-image"
              />
              <div className={styles.zoomToolbar} data-testid="zoom-toolbar">
                <button
                  type="button"
                  className={styles.zoomBtn}
                  onClick={(e) => {
                    e.stopPropagation()
                    zoom.zoomIn()
                  }}
                  disabled={zoom.scale >= zoom.max}
                  aria-label="Zoom in"
                  title="Zoom in"
                  data-testid="zoom-in-btn"
                >
                  <ZoomIn size={16} />
                </button>
                <span className={styles.zoomReadout} data-testid="zoom-readout">
                  {Math.round(zoom.scale * 100)}%
                </span>
                <button
                  type="button"
                  className={styles.zoomBtn}
                  onClick={(e) => {
                    e.stopPropagation()
                    zoom.zoomOut()
                  }}
                  disabled={zoom.scale <= 1}
                  aria-label="Zoom out"
                  title="Zoom out"
                  data-testid="zoom-out-btn"
                >
                  <ZoomOut size={16} />
                </button>
                <button
                  type="button"
                  className={styles.zoomBtn}
                  onClick={(e) => {
                    e.stopPropagation()
                    zoom.reset()
                  }}
                  disabled={zoom.scale === 1}
                  aria-label="Reset zoom"
                  title="Reset zoom"
                  data-testid="zoom-reset-btn"
                >
                  <RotateCw size={16} />
                </button>
              </div>
            </>
          ) : isRetrying ? (
            <div className={styles.captureFailed}>
              <div className={styles.loading}>
                <Spinner />
                Retrying…
              </div>
            </div>
          ) : selectedResult.screenshotCaptureError ? (
            <div className={styles.captureFailed} title={selectedResult.screenshotCaptureError}>
              <div className={styles.captureFailedText}>Screenshot capture failed</div>
              <RetryCaptureButton result={selectedResult} onRetry={retryScreenshot} />
            </div>
          ) : selectedResult.screenshotPath ? (
            <div className={styles.loading}>
              <Spinner />
              Loading…
            </div>
          ) : selectedResult.currentStep === LinkCheckStep.COMPLETE ? (
            // The check finished but no screenshot path or capture error was
            // ever recorded — an edge case that shouldn't normally occur now
            // that the backend drains captures before resolving. Surface an
            // honest state (with a retry affordance) instead of an infinite
            // "Capturing screenshot…" spinner.
            <div className={styles.captureFailed}>
              <div className={styles.captureFailedText}>Screenshot unavailable</div>
              <RetryCaptureButton result={selectedResult} onRetry={retryScreenshot} />
            </div>
          ) : (
            <div className={styles.loading}>
              <Spinner />
              Capturing screenshot…
            </div>
          )}
        </div>

        {/* Target Element (rendered after the image; arrives with the screenshot
            step). Header reflects the element type so a broken image/script/
            etc. labels correctly. Absent type ⇒ "Element" (anchor default). */}
        {selectedResult.targetElementHtml && (
          <div className={styles.targetElementPanel}>
            <div className={styles.panelHeader}>Target {targetElementLabel(selectedResult.elementType)}</div>
            <div className={styles.elementCode}>
              <pre className={styles.codeContent}>
                {formatHtmlCode(selectedResult.targetElementHtml)}
              </pre>
            </div>
          </div>
        )}

        {/* Bottom Panel: Metadata */}
        <DetailsMetadata result={selectedResult} foundOnValue={foundOnValue} />
      </div>
    </div>
  )
}

/**
 * The bottom metadata panel: Found On, Broken Link (+ its status badge),
 * Response Time, Checked At. Purely presentational — all values are pre-derived
 * by the parent (the `foundOnValue` string, in particular, folds in the
 * sitemap/direct-URL fallback so this component doesn't repeat that logic).
 */
function DetailsMetadata({
  result,
  foundOnValue,
}: {
  result: LinkCheckResult
  foundOnValue: string
}) {
  return (
    <div className={styles.metadataPanel}>
      <div className={styles.panelHeader}>Metadata</div>
      <div className={styles.metadataContent}>
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}>Found On:</span>
          <div className={`${styles.metaValue} ${styles.metaValueWithCopy}`}>
            <span className={styles.metaValueText}>{foundOnValue}</span>
            <CopyActionButton
              value={foundOnValue}
              label="Copy Found On"
              className={styles.metaCopyBtn}
              testIdPrefix="screenshot-meta-found-on-copy"
            />
          </div>
        </div>
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}>Broken Link:</span>
          <div className={`${styles.metaValue} ${styles.metaValueWithCopy}`}>
            <div className={styles.statusBadge}>
              <StatusBadge result={result} />
            </div>
            <span className={styles.metaValueText}>{result.url}</span>
            <CopyActionButton
              value={result.url}
              label="Copy URL"
              className={styles.metaCopyBtn}
              testIdPrefix="screenshot-url-copy"
            />
          </div>
        </div>
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}>Response Time:</span>
          <span className={styles.metaValue}>
            {formatResponseTime(result.responseTime, 'N/A')}
          </span>
        </div>
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}>Checked At:</span>
          <span className={styles.metaValue}>
            {formatCheckedAt(result.checkedAt)}
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * The "Retry capture" button shown beneath the failure message. Disabled (with
 * an explanatory tooltip) when there's no `foundOnPage` — a direct URL check
 * has no referrer page to screenshot, so retry can't help. The button itself
 * is always rendered in the failure branch so the affordance is visible; the
 * disabled state explains *why* it's not actionable here.
 */
function RetryCaptureButton({
  result,
  onRetry,
}: {
  result: LinkCheckResult
  onRetry: (result: LinkCheckResult) => Promise<void>
}) {
  // No referrer → no page to capture. Mirrors the backend's honest "No source
  // page…" error; disabling (rather than hiding) tells the user why.
  const hasReferrer = Boolean(result.foundOnPage?.trim())
  const title = hasReferrer ? 'Re-attempt screenshot capture' : 'No source page — cannot retry'

  return (
    <button
      type="button"
      className={styles.retryBtn}
      onClick={(e) => {
        e.stopPropagation()
        if (hasReferrer) void onRetry(result)
      }}
      disabled={!hasReferrer}
      title={title}
      aria-label="Retry capture"
      data-testid="screenshot-retry-btn"
    >
      <RotateCcw size={14} />
      Retry capture
    </button>
  )
}
