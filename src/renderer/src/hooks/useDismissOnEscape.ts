import { useEffect } from 'react'

/**
 * Call `onDismiss` when the Escape key is pressed while `active` is true.
 *
 * Replaces the inline `keydown` listeners that DetailsModal (and TopBar's
 * crawl-cancel) each hand-rolled. The listener is only attached while `active`
 * is true and is removed on cleanup or when `active` flips to false.
 */
export function useDismissOnEscape(active: boolean, onDismiss: () => void): void {
  useEffect(() => {
    if (!active) return
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onDismiss()
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [active, onDismiss])
}
