import {
  CHECKBOX_COLUMN_WIDTH,
  type ColumnKey,
} from '../store/useAppStore'
import type { CSSProperties } from 'react'

/**
 * Minimum width (px) a column can be dragged down to.
 * Kept generous enough that content remains legible.
 */
export const MIN_COLUMN_WIDTH = 40

/** Inline style for a single column cell, given the current width map. */
export function getColumnStyle(
  widths: Record<ColumnKey, number>,
  key: ColumnKey,
): CSSProperties {
  return { width: widths[key], flexShrink: 0, minWidth: 0 }
}

/** Inline style for the (non-resizable) checkbox column. */
export function getCheckboxColumnStyle(): CSSProperties {
  return { width: CHECKBOX_COLUMN_WIDTH, flexShrink: 0 }
}
