import { X, TriangleAlert, ArrowRight, Check } from 'lucide-react'
import { ErrorCategory, isBroken, isWarning } from '../../../shared/types'
import type { LinkCheckResult } from '../../../shared/types'
import { Spinner } from './Spinner'
import styles from './ReportTable.module.css'

/** Status badge shown in a result row. Extracted from ReportTable for reuse. */
export function StatusBadge({ result }: { result: LinkCheckResult }) {
  const { errorCategory, status } = result
  const isPending = !status && errorCategory === ErrorCategory.OK

  if (isPending) {
    return (
      <span className={styles.badgePending}>
        <Spinner size={12} />
        Processing
      </span>
    )
  }

  if (isBroken(errorCategory)) {
    const label = status != null ? String(status) : errorCategory.replace('_', ' ')
    return (
      <span className={styles.badgeBroken}>
        <X size={11} aria-hidden /> {label}
      </span>
    )
  }

  if (isWarning(errorCategory)) {
    const label = status != null ? String(status) : 'Blocked'
    return (
      <span className={styles.badgeWarning}>
        <TriangleAlert size={11} aria-hidden /> {label}
      </span>
    )
  }

  if (errorCategory === ErrorCategory.REDIRECT) {
    return (
      <span className={styles.badgeRedirect}>
        <ArrowRight size={11} aria-hidden /> {status}
      </span>
    )
  }

  return (
    <span className={styles.badgeOk}>
      <Check size={11} aria-hidden /> {status ?? 'OK'}
    </span>
  )
}
