/**
 * Validates a URL string and returns either the normalized URL or null.
 * Only HTTP and HTTPS protocols are accepted for link checking.
 */
export function validateUrl(raw: string): { valid: true; url: string } | { valid: false; reason: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: false, reason: 'Empty string' }

  let urlObj: URL
  try {
    urlObj = new URL(trimmed)
  } catch {
    // Try prepending https:// if it looks like a bare domain
    try {
      urlObj = new URL('https://' + trimmed)
    } catch {
      return { valid: false, reason: `Invalid URL: ${trimmed}` }
    }
  }

  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    return { valid: false, reason: `Unsupported protocol: ${urlObj.protocol}` }
  }

  return { valid: true, url: urlObj.href }
}

/**
 * Deduplicate and validate an array of raw URL strings.
 * Returns both valid URLs and the invalid ones with reasons.
 */
export function processUrls(raws: string[]): {
  valid: string[]
  invalid: Array<{ raw: string; reason: string }>
} {
  const seen = new Set<string>()
  const valid: string[] = []
  const invalid: Array<{ raw: string; reason: string }> = []

  for (const raw of raws) {
    const result = validateUrl(raw)
    if (!result.valid) {
      invalid.push({ raw, reason: result.reason })
    } else if (!seen.has(result.url)) {
      seen.add(result.url)
      valid.push(result.url)
    }
  }

  return { valid, invalid }
}
