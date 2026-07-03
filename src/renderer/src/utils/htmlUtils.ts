// Utility functions for HTML handling in the renderer

/**
 * Formats HTML for display with proper indentation.
 *
 * NOTE: callers render the return value as a React text child (e.g. inside
 * `<pre>`), and React already escapes text content — so we must NOT pre-escape
 * here, or the entities get escaped a second time and the user sees literal
 * `&lt;`/`&quot;` instead of `<`/`"`.
 */
export function formatHtmlForDisplay(html: string): string {
  // Basic indentation for common HTML structures
  return html
    .replace(/></g, '>\n<')  // Add newlines between tags
    .replace(/^\s+|\s+$/g, '')  // Trim whitespace
}

/**
 * Formats an HTML snippet for display as code. Returns the formatted markup
 * verbatim (no escaping); the caller's React text node handles escaping.
 */
export function formatHtmlCode(html: string): string {
  if (!html) return ''
  return formatHtmlForDisplay(html)
}