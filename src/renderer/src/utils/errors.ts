/**
 * Coerce a thrown value into a human-readable message string.
 * Replaces the `getErrorMessage` (TopBar) and `toError` (useLinkChecker)
 * helpers that had the same logic duplicated inline.
 */
export function toErrorMessage(error: unknown, fallback = ''): string {
  if (error instanceof Error && error.message.trim()) return error.message
  const message = String(error ?? '').trim()
  return message || fallback
}

/**
 * Coerce a thrown value into an Error instance (preserving a message when one
 * exists, otherwise using the fallback). Used where a caller needs a real Error
 * to throw rather than just a message string.
 */
export function toError(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error
  const message = String(error ?? '').trim()
  return new Error(message || fallback)
}
