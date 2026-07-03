import { useCallback, useRef, useState } from 'react'
import { MIN_COLUMN_WIDTH } from './columnWidths'
import styles from './ReportTable.module.css'

interface ResizeHandleProps {
  /** Current width of the column this handle resizes. */
  width: number
  /** Called with the new width (px) as the user drags. */
  onResize: (width: number) => void
  /** Minimum width; defaults to {@link MIN_COLUMN_WIDTH}. */
  min?: number
}

/**
 * A draggable grip rendered at the right edge of a header cell. Uses
 * pointer capture so the drag stays smooth even if the cursor leaves the
 * handle. Drag events stop propagation so they don't trigger the header's
 * sort-on-click handler.
 */
export function ResizeHandle({ width, onResize, min = MIN_COLUMN_WIDTH }: ResizeHandleProps) {
  const [isDragging, setIsDragging] = useState(false)
  const startWidthRef = useRef(width)
  const startXRef = useRef(0)

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.stopPropagation()
      e.preventDefault()

      startWidthRef.current = width
      startXRef.current = e.clientX
      setIsDragging(true)

      const el = e.currentTarget
      el.setPointerCapture(e.pointerId)

      // Lock body cursor so dragging stays col-resize over neighbouring elements.
      const prevCursor = document.body.style.cursor
      document.body.style.cursor = 'col-resize'
      const prevSelect = document.body.style.userSelect
      document.body.style.userSelect = 'none'

      const onPointerMove = (ev: PointerEvent) => {
        const delta = ev.clientX - startXRef.current
        const next = Math.max(min, startWidthRef.current + delta)
        onResize(next)
      }
      const onPointerUp = (ev: PointerEvent) => {
        el.releasePointerCapture(ev.pointerId)
        document.removeEventListener('pointermove', onPointerMove)
        document.removeEventListener('pointerup', onPointerUp)
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevSelect
        setIsDragging(false)
      }

      document.addEventListener('pointermove', onPointerMove)
      document.addEventListener('pointerup', onPointerUp)
    },
    [width, min, onResize],
  )

  return (
    <div
      className={`${styles.resizeHandle} ${isDragging ? styles.resizeHandleActive : ''}`}
      onPointerDown={onPointerDown}
      // Clicks on the grip shouldn't toggle sort.
      onClick={(e) => e.stopPropagation()}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize column"
      tabIndex={-1}
    />
  )
}
