import { X, FolderOpen } from 'lucide-react'
import { useAppStore } from '../store/useAppStore'
import { useDismissOnEscape } from '../hooks/useDismissOnEscape'
import { backend } from '../lib/backend'
import styles from './PreferencesModal.module.css'

/**
 * Centered preferences overlay. Holds the two user-facing preferences backed by
 * the persisted store slice:
 *  - `startExpanded`: seed all result groups expanded (legacy) or collapsed
 *  - `newResultsOnTop`: surface newly-arrived results at the top of the table
 *
 * Also hosts the "Open screenshots folder" action (moved here from the report
 * table footer so the footer stays focused on result stats).
 *
 * The two preference values live in the store so they persist across restarts;
 * only the open/close state is local to the caller (TopBar).
 *
 * Closes on Escape (via useDismissOnEscape), the × button, or a backdrop click.
 * Sits at `--z-modal` (below NoticeModal) so a blocking notice can interrupt it.
 */
interface PreferencesModalProps {
  onClose: () => void
}

export function PreferencesModal({ onClose }: PreferencesModalProps) {
  const startExpanded = useAppStore((s) => s.startExpanded)
  const setStartExpanded = useAppStore((s) => s.setStartExpanded)
  const newResultsOnTop = useAppStore((s) => s.newResultsOnTop)
  const setNewResultsOnTop = useAppStore((s) => s.setNewResultsOnTop)

  useDismissOnEscape(true, onClose)

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label="Preferences"
      onClick={onClose}
    >
      <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <h2 className={styles.title}>Preferences</h2>
          <button
            type="button"
            className={styles.closeBtn}
            aria-label="Close preferences"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className={styles.rows}>
          <PreferenceRow
            label="Result groups"
            description="How groups start when results first appear."
          >
            <SegmentedToggle
              ariaLabel="Start expanded or collapsed"
              options={[
                { value: true, label: 'Expanded' },
                { value: false, label: 'Collapsed' },
              ]}
              value={startExpanded}
              onChange={setStartExpanded}
            />
          </PreferenceRow>

          <PreferenceRow
            label="New results"
            description="Where newly checked links appear in the list."
          >
            <SegmentedToggle
              ariaLabel="New results on top or below"
              options={[
                { value: true, label: 'On top' },
                { value: false, label: 'Below' },
              ]}
              value={newResultsOnTop}
              onChange={setNewResultsOnTop}
            />
          </PreferenceRow>
        </div>

        <div className={styles.actionsDivider} />

        <button
          type="button"
          className={`btn btn--ghost ${styles.folderBtn}`}
          onClick={() => backend.openScreenshotsFolder()}
          title="Open screenshots folder in file manager"
        >
          <FolderOpen size={14} aria-hidden /> Open screenshots folder
        </button>
      </div>
    </div>
  )
}

/** A labeled preference row with its control on the trailing edge. */
function PreferenceRow({
  label,
  description,
  children,
}: {
  label: string
  description: string
  children: React.ReactNode
}) {
  return (
    <div className={styles.row}>
      <div className={styles.rowLabel}>
        <span className={styles.rowTitle}>{label}</span>
        <span className={styles.rowDescription}>{description}</span>
      </div>
      {children}
    </div>
  )
}

/**
 * Two-option segmented toggle, mirroring the TopBar mode-toggle styling
 * (a sunken track with an accent-filled active cell).
 */
function SegmentedToggle<T extends boolean>({
  ariaLabel,
  options,
  value,
  onChange,
}: {
  ariaLabel: string
  options: Array<{ value: T; label: string }>
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div className={styles.segmented} role="group" aria-label={ariaLabel}>
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.label}
            type="button"
            className={`${styles.segment} ${active ? styles.segmentActive : ''}`}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
