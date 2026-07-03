import { Loader2 } from 'lucide-react'
import styles from './Spinner.module.css'

/**
 * Indeterminate loading spinner. Purely decorative — the adjacent text (e.g.
 * "Capturing screenshot…") already conveys the state to assistive tech, so the
 * icon is aria-hidden. Color follows `currentColor`, so it inherits the
 * surrounding text color.
 */
export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={`${styles.spin} ${className ?? ''}`} aria-hidden />
}
