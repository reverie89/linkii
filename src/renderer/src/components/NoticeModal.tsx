import { Check, TriangleAlert, Flame, X } from 'lucide-react'
import { useAppStore, type Notice as NoticeData } from '../store/useAppStore'
import { useDismissOnEscape } from '../hooks/useDismissOnEscape'
import styles from './NoticeModal.module.css'

/**
 * Blocking acknowledgment overlay. Unlike the old auto-dismissing toast, a
 * notice stays on screen until the user explicitly dismisses it (× button,
 * Escape, or backdrop click), so the user cannot miss an outcome like
 * "crawl complete".
 *
 * Only the most recent notice is rendered at a time; older ones queue in the
 * store and surface one-by-one as the user dismisses. Sits above DetailsModal
 * (--z-notice-modal) so it can interrupt an open details view.
 */
export function NoticeModal() {
  const notices = useAppStore((s) => s.notices)
  if (notices.length === 0) return null
  const notice = notices[notices.length - 1]
  return <NoticeDialog notice={notice} />
}

function NoticeDialog({ notice }: { notice: NoticeData }) {
  const dismissNotice = useAppStore((s) => s.dismissNotice)
  useDismissOnEscape(true, () => dismissNotice(notice.id))

  return (
    <div
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label={notice.title}
      onClick={() => dismissNotice(notice.id)}
    >
      <div
        className={`${styles.modal} ${styles[notice.variant]}`}
        role={notice.variant === 'error' ? 'alertdialog' : 'dialog'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={styles.modalContent}>
          <span className={styles.icon}>
            {notice.variant === 'success' ? (
              <Check size={28} />
            ) : notice.variant === 'warning' ? (
              <TriangleAlert size={28} />
            ) : (
              <Flame size={28} />
            )}
          </span>
          <div className={styles.body}>
            <p className={styles.title}>{notice.title}</p>
            {notice.message && <p className={styles.message}>{notice.message}</p>}
            {notice.detail && <p className={styles.detail}>{notice.detail}</p>}
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            aria-label="Dismiss notification"
            onClick={(e) => {
              e.stopPropagation()
              dismissNotice(notice.id)
            }}
          >
            <X size={18} />
          </button>
        </div>
      </div>
    </div>
  )
}
