import styles from './TopBar.module.css'

interface OperationControlsProps {
  /** Called when the user clicks Pause/Resume. */
  onTogglePause: () => void
  /** Called when the user clicks Cancel. */
  onCancel: () => void
  /** Whether the operation is currently paused (toggles the button label). */
  isPaused: boolean
  /** Whether cancellation is in progress (disables buttons, shows "Cancelling…"). */
  isCancelling: boolean
}

/**
 * The Pause/Cancel button pair shown while a check or crawl is running.
 * Replaces the two identical button blocks that were duplicated between
 * crawl mode and check mode in TopBar.
 */
export function OperationControls({
  onTogglePause,
  onCancel,
  isPaused,
  isCancelling,
}: OperationControlsProps) {
  return (
    <>
      <button
        type="button"
        className={`btn btn--warning ${styles.pauseBtn}`}
        onClick={onTogglePause}
        disabled={isCancelling}
      >
        {isPaused ? 'Resume' : 'Pause'}
      </button>
      <button
        type="button"
        className={`btn btn--danger ${styles.cancelBtn}`}
        onClick={onCancel}
        disabled={isCancelling}
      >
        {isCancelling ? 'Cancelling…' : 'Cancel'}
      </button>
    </>
  )
}
