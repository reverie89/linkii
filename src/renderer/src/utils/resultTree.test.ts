import { describe, expect, it } from 'vitest'
import { ErrorCategory, type LinkCheckResult } from '../../../shared/types'
import { getResultKey } from './results'
import {
  buildResultTree,
  flattenTree,
  pageKeysOf,
  pruneTree,
} from './resultTree'

// ── Fixtures ────────────────────────────────────────────────────────────────

let snCounter = 0
function result(
  url: string,
  foundOnPage: string | undefined,
  cat: ErrorCategory = ErrorCategory.OK,
  status: number | null = 200,
  sourceSitemap?: string,
): LinkCheckResult {
  snCounter += 1
  return {
    sn: snCounter,
    url,
    status,
    statusText: status != null ? `${status} OK` : 'Error',
    responseTime: 100,
    errorCategory: cat,
    errorDetails: {
      specificError: 'err',
      description: 'd',
      suggestedAction: 'a',
      isRetryable: false,
    },
    checkedAt: `2026-01-01T00:00:0${snCounter % 10}Z`,
    foundOnPage,
    sourceSitemap,
  }
}

const ROOT = 'https://example.com'
const PRODUCTS = 'https://example.com/products'
const WIDGETS = 'https://example.com/products/widgets'
const EXT_404 = 'https://external.com/ref'
const EXT_403 = 'https://docs.example.com/x'

/** The mockup-A crawl structure: root → products → widgets → {ext404, ext403}. */
function nestedCrawl(): LinkCheckResult[] {
  return [
    result(ROOT, undefined),
    result(PRODUCTS, ROOT),
    result(WIDGETS, PRODUCTS, ErrorCategory.SERVER_ERROR, 500),
    result(EXT_404, WIDGETS, ErrorCategory.NOT_FOUND, 404),
    result(EXT_403, WIDGETS, ErrorCategory.BLOCKED, 403),
  ]
}

// ── Tree construction ───────────────────────────────────────────────────────

describe('buildResultTree', () => {
  it('nests pages recursively by foundOnPage', () => {
    const tree = buildResultTree(nestedCrawl(), new Set())
    // Single real-page root (ROOT has no referrer + has children).
    expect(tree).toHaveLength(1)
    const root = tree[0]
    expect(root.kind).toBe('page')
    if (root.kind !== 'page') return
    expect(root.url).toBe(ROOT)
    expect(root.depth).toBe(0)

    expect(root.children.map((c) => c.kind === 'page' ? c.url : c.result.url))
      .toEqual([PRODUCTS])
    const products = root.children[0]
    if (products.kind !== 'page') return
    expect(products.depth).toBe(1)
    expect(products.children.map((c) => c.kind === 'page' ? c.url : c.result.url))
      .toEqual([WIDGETS])
    const widgets = products.children[0]
    if (widgets.kind !== 'page') return
    expect(widgets.depth).toBe(2)
    // Two link leaves under widgets.
    expect(widgets.children.every((c) => c.kind === 'link')).toBe(true)
    expect(widgets.children.map((c) => (c as any).result.url))
      .toEqual([EXT_404, EXT_403])
  })

  it('aggregates descendant counts recursively (page own status excluded)', () => {
    const tree = buildResultTree(nestedCrawl(), new Set())
    const root = tree[0]
    if (root.kind !== 'page') throw new Error('expected page')
    // ROOT's subtree: PRODUCTS (page, OK), WIDGETS (page, BROKEN), EXT_404 (BROKEN), EXT_403 (WARNING)
    // Descendant counts fold page own statuses in: 1 broken (widgets) + 1 broken (ext404) = 2 broken,
    // 1 warning (ext403), 1 ok (products).
    expect(root.counts).toEqual({ broken: 2, warning: 1, ok: 1, total: 4 })
  })

  it('excludes a page own status from its own counts (it has its own Status cell)', () => {
    const tree = buildResultTree(nestedCrawl(), new Set())
    const root = tree[0]
    if (root.kind !== 'page') throw new Error('expected page')
    const products = root.children[0]
    if (products.kind !== 'page') throw new Error('expected page')
    const widgets = products.children[0]
    if (widgets.kind !== 'page') throw new Error('expected page')
    // widgets' own status (500 broken) is NOT in its own counts; only its leaf descendants.
    expect(widgets.counts).toEqual({ broken: 1, warning: 1, ok: 0, total: 2 })
  })

  it('creates synthetic seed roots in Check-URLs mode (seeds not emitted as results)', () => {
    // Seed A links to two external URLs; seed A itself is never a result.
    const results = [
      result('https://broken.example.com/x', 'https://seed-a.com', ErrorCategory.NOT_FOUND, 404),
      result('https://ok.example.com/y', 'https://seed-a.com'),
    ]
    const tree = buildResultTree(results, new Set())
    expect(tree).toHaveLength(1)
    const seed = tree[0]
    expect(seed.kind).toBe('page')
    expect(seed.result).toBeNull() // synthetic — no result for the seed itself
    if (seed.kind !== 'page') return
    expect(seed.url).toBe('https://seed-a.com')
    expect(seed.children.every((c) => c.kind === 'link')).toBe(true)
    expect(seed.counts).toEqual({ broken: 1, warning: 0, ok: 1, total: 2 })
  })

  it('groups sitemap-discovered orphans under a synthetic sitemap root', () => {
    const SITEMAP = 'https://www.nhb.gov.sg/sitemap.xml'
    const orphan1 = result(
      'https://www.nhb.gov.sg/heritage',
      undefined,
      ErrorCategory.NOT_FOUND,
      404,
      SITEMAP,
    )
    const orphan2 = result(
      'https://www.nhb.gov.sg/museums',
      undefined,
      ErrorCategory.OK,
      200,
      SITEMAP,
    )
    const tree = buildResultTree([orphan1, orphan2], new Set())
    expect(tree).toHaveLength(1)
    const root = tree[0]
    expect(root.kind).toBe('page')
    if (root.kind !== 'page') return
    expect(root.key).toBe(SITEMAP)
    expect(root.url).toBe(SITEMAP)
    expect(root.isSitemap).toBe(true)
    expect(root.result).toBeNull() // synthetic — no result for the sitemap itself
    expect(root.children.every((c) => c.kind === 'link')).toBe(true)
    expect(root.children.map((c) => (c as any).result.url)).toEqual([
      'https://www.nhb.gov.sg/heritage',
      'https://www.nhb.gov.sg/museums',
    ])
  })

  it('renders bare-root orphans (no referrer, no sitemap) as individual top-level page roots', () => {
    // The degenerate case: a result with neither a referrer nor a sitemap (e.g.
    // an invalid start URL). Each renders as its own page root — no shared
    // "Direct URL Checks" bucket.
    const orphan = result('https://orphan.com', undefined, ErrorCategory.NOT_FOUND, 404)
    const tree = buildResultTree([orphan], new Set())
    expect(tree).toHaveLength(1)
    const root = tree[0]
    expect(root.kind).toBe('page')
    if (root.kind !== 'page') return
    expect(root.url).toBe('https://orphan.com')
    expect(root.isSitemap).toBeFalsy()
    expect(root.result?.url).toBe('https://orphan.com')
    expect(root.children).toHaveLength(0)
  })

  it('computes tri-state checkbox from descendant leaf selection', () => {
    const results = nestedCrawl()
    const tree = buildResultTree(results, new Set())
    const root = tree[0]
    if (root.kind !== 'page') throw new Error('expected page')

    // No selection → unchecked.
    expect(root.checkboxState).toBe('unchecked')

    // One of two leaves under widgets selected → indeterminate (rolled up to root).
    const widgets = (root.children[0] as any).children[0] as any
    const ext404Key = getResultKey(widgets.children[0].result)
    const tree2 = buildResultTree(results, new Set([ext404Key]))
    const root2 = tree2[0]
    if (root2.kind !== 'page') throw new Error('expected page')
    expect(root2.checkboxState).toBe('indeterminate')
  })
})

// ── Pruning ─────────────────────────────────────────────────────────────────

describe('pruneTree', () => {
  it('keeps matching leaves and their full ancestor path', () => {
    const results = nestedCrawl()
    const tree = buildResultTree(results, new Set())
    const ext404 = results.find((r) => r.url === EXT_404)!
    const matchKeys = new Set([getResultKey(ext404)])

    const pruned = pruneTree(tree, matchKeys, new Set())
    expect(pruned).toHaveLength(1)
    // Expand every page to flatten fully → root, products, widgets, ext404. ext403 dropped.
    const rows = flattenTree(pruned, new Set(pageKeysOf(pruned)))
    expect(rows.map((r) => r.type === 'link' ? r.node.result.url : r.node.url))
      .toEqual([ROOT, PRODUCTS, WIDGETS, EXT_404])
  })

  it('returns roots unchanged when matchKeys is null', () => {
    const tree = buildResultTree(nestedCrawl(), new Set())
    expect(pruneTree(tree, null, new Set())).toBe(tree)
  })

  it('keeps a page whose own result matches even with no surviving children', () => {
    // A broken page root with only non-matching children — but the page itself matches.
    const results = [
      result(ROOT, undefined, ErrorCategory.NOT_FOUND, 404),
      result('https://ok.com', ROOT),
    ]
    const tree = buildResultTree(results, new Set())
    const matchKeys = new Set([getResultKey(results[0])]) // ROOT matches
    const pruned = pruneTree(tree, matchKeys, new Set())
    expect(pruned).toHaveLength(1)
    const root = pruned[0]
    if (root.kind !== 'page') throw new Error('expected page')
    expect(root.children).toHaveLength(0) // ok.com pruned
    expect(root.result?.url).toBe(ROOT)
  })

  it('matchedCount reflects only surviving subtree', () => {
    const results = nestedCrawl()
    const tree = buildResultTree(results, new Set())
    const ext404 = results.find((r) => r.url === EXT_404)!
    const pruned = pruneTree(tree, new Set([getResultKey(ext404)]), new Set())
    const root = pruned[0]
    if (root.kind !== 'page') throw new Error('expected page')
    // Only ext404 survived in the matched subtree (1 leaf); full counts stay
    // unchanged on the unfiltered build.
    expect(root.matchedCount).toBe(1)
    expect(root.counts.total).toBe(4) // full subtree still reported in counts
  })
})

// ── Flattening ──────────────────────────────────────────────────────────────

describe('flattenTree', () => {
  it('honours expand state', () => {
    const tree = buildResultTree(nestedCrawl(), new Set())
    // Nothing expanded → only roots.
    const collapsed = flattenTree(tree, new Set())
    expect(collapsed).toHaveLength(1)

    // Expand root only → root + products page (still collapsed under products).
    const root = tree[0]
    if (root.kind !== 'page') throw new Error('expected page')
    const oneLevel = flattenTree(tree, new Set([root.key]))
    expect(oneLevel.map((r) => r.type === 'link' ? r.node.result.url : r.node.url))
      .toEqual([ROOT, PRODUCTS])
  })

  it('expands the whole tree when every page key is expanded', () => {
    const tree = buildResultTree(nestedCrawl(), new Set())
    const rows = flattenTree(tree, new Set(pageKeysOf(tree)))
    expect(rows).toHaveLength(5) // all nodes
  })
})

// ── Helpers ─────────────────────────────────────────────────────────────────

describe('pageKeysOf', () => {
  it('walks every page including nested ones', () => {
    const tree = buildResultTree(nestedCrawl(), new Set())
    const keys = pageKeysOf(tree)
    expect(keys).toEqual([ROOT, PRODUCTS, WIDGETS])
  })
})
