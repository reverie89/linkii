import { describe, expect, it } from 'vitest'
import { formatHtmlForDisplay, formatHtmlCode } from './htmlUtils'

describe('formatHtmlCode', () => {
  it('returns the markup verbatim — React escapes the text node at render', () => {
    // formatHtmlCode must NOT pre-escape; the caller renders it as a React text
    // child, and React escapes text content itself. Pre-escaping here would
    // double-escape and show literal `&lt;`/`&quot;` to the user.
    expect(formatHtmlCode('<a href="x">text</a>')).toBe(
      '<a href="x">text</a>',
    )
  })

  it('returns empty string for empty input', () => {
    expect(formatHtmlCode('')).toBe('')
  })
})

describe('formatHtmlForDisplay', () => {
  it('adds a newline at every directly-adjacent tag boundary', () => {
    expect(formatHtmlForDisplay('<b></b><i></i>')).toBe('<b>\n</b>\n<i>\n</i>')
  })
})
