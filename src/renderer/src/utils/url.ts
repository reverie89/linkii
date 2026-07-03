/**
 * URL helpers for the renderer. Kept separate from the result reducers so they
 * stay pure and unit-testable with no Zustand dependency.
 */

/**
 * Extract the hostname of a URL, or `null` if it can't be parsed.
 */
export function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname
  } catch {
    return null
  }
}

/**
 * Whether a result URL should be treated as a *link* (an external URL
 * discovered during a crawl, or any directly-checked URL) rather than a page
 * that the crawler itself fetched. Used by the progress counters so the
 * "pages crawled" and "links" segments don't overlap.
 *
 * - **Check mode** (`crawlDomain` empty): every row is a link.
 * - **Crawl mode**: a row is a link iff its hostname differs from the crawl
 *   seed's hostname. Internal-domain rows are crawled pages; external rows are
 *   discovered links. Unparseable URLs fall back to "link" so they still get
 *   counted somewhere visible.
 */
export function isLink(url: string, crawlDomain: string): boolean {
  if (!crawlDomain) return true
  const seedHost = hostnameOf(crawlDomain)
  if (!seedHost) return true
  return hostnameOf(url) !== seedHost
}
