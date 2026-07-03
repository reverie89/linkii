import { isBroken, isWarning } from '../../../shared/types'
import type { LinkCheckResult } from '../../../shared/types'
import { getResultKey } from './results'

export type { CheckboxState } from '../components/TriStateCheckbox'

/**
 * Recursive tree reconstruction for the results table.
 *
 * The crawl hierarchy already lives in the data: every `LinkCheckResult`
 * (internal crawled pages *and* external links) carries either a `foundOnPage`
 * referrer (the page that linked to it) or, for sitemap-discovered pages with
 * no HTML referrer, a `sourceSitemap` (the sitemap file it was listed in).
 * Referrers are first-seen-wins/deduped in the crawler, so the referrer edges
 * form a *tree* (no cycles). This module rebuilds that tree at render time from
 * the flat results array — no backend change (beyond the source field itself).
 *
 * Two-phase design:
 *   1. `buildResultTree` — builds the FULL tree from all results (no filter
 *      awareness). Counts/checkboxes aggregate over every descendant.
 *   2. `pruneTree` — when a filter is active, returns a pruned forest keeping
 *      only matching leaves + their ancestor pages, with `matchedCount` set.
 *      Filtering prunes the *tree*, not the results array — otherwise ancestor
 *      pages vanish and the breadcrumb chain breaks.
 */

/** Indent (px) per tree depth level, applied in the single URL column. */
export const TREE_INDENT_PX = 20

/**
 * Sentinel group key for results that have neither a `foundOnPage` referrer nor
 * a `sourceSitemap` — i.e. a bare start URL with no sitemap discovery. These
 * render as individual top-level page roots (not a shared bucket), so this
 * sentinel is only used as an internal `byPage` bucket marker; it never
 * becomes a visible root node (unlike sitemap keys, which do become roots).
 */
const BARE_ROOT_GROUP_KEY = '__bare_root__'

export interface NodeCounts {
  broken: number
  warning: number
  ok: number
  /** Total descendant count (links + nested pages, recursively). */
  total: number
}

export interface PageNode {
  kind: 'page'
  /** Stable identity for React keys + expansion state: the page URL, the
   *  sitemap URL, or `BARE_ROOT_GROUP_KEY` for the bare-root bucket. */
  key: string
  url: string
  /** The result for this page, or `null` for synthetic roots that are not
   *  themselves results (Check-URLs seeds, sitemap roots). */
  result: LinkCheckResult | null
  depth: number
  children: TreeNode[]
  /** True when this is a synthetic sitemap-source root (rendered with a sitemap
   *  glyph + "Sitemap:" label rather than as a crawled page). */
  isSitemap?: boolean
  /** Aggregated counts over *all* descendants (a page's own status is NOT
   *  counted in its own Count cell — it has its own Status cell — but IS
   *  rolled into every ancestor's counts). */
  counts: NodeCounts
  /** Latest checkedAt among this node's own result + all descendants. */
  latestCheckedAt: number
  /** Tri-state checkbox state over all descendant leaves. */
  checkboxState: 'checked' | 'unchecked' | 'indeterminate'
  /** Number of descendant leaves matching the active filter. Set by `pruneTree`;
   *  equals `counts.total` when no filter is active. Drives the Count cell's
   *  `n/total` display when filtering. */
  matchedCount: number
}

export interface LinkNode {
  kind: 'link'
  key: string
  result: LinkCheckResult
  depth: number
}

export type TreeNode = PageNode | LinkNode

/**
 * Build the full crawl tree from a flat results array (no filtering).
 *
 * @param checkedRows current row selection set (drives tri-state checkboxes).
 */
export function buildResultTree(
  results: LinkCheckResult[],
  checkedRows: Set<string>,
): TreeNode[] {
  // byPage: group key → results discovered under it. The group key is the
  // foundOnPage referrer if present, else the sourceSitemap, else the bare-root
  // sentinel. Sitemap keys are tracked separately so they can be rendered as
  // synthetic sitemap roots.
  const byPage = new Map<string, LinkCheckResult[]>()
  const sitemapKeys = new Set<string>()
  // byUrl: url → the result for that page (first-seen wins, matching the
  // crawler's referrer first-seen-authority rule).
  const byUrl = new Map<string, LinkCheckResult>()
  for (const r of results) {
    const page = pageKeyOf(r)
    pushToBucket(byPage, page, r)
    if (r.sourceSitemap && r.sourceSitemap.trim()) sitemapKeys.add(r.sourceSitemap)
    if (!byUrl.has(r.url)) byUrl.set(r.url, r)
  }

  // Per-(depth,url) memo so a page referenced from multiple roots shares its
  // subtree. Depth is part of the key because depth is threaded through.
  const childCache = new Map<string, TreeNode[]>()

  function buildChildren(pageUrl: string, depth: number): TreeNode[] {
    const cacheKey = `${depth}:${pageUrl}`
    const cached = childCache.get(cacheKey)
    if (cached) return cached

    const bucket = byPage.get(pageUrl) ?? []
    const children: TreeNode[] = bucket.map((r) =>
      // A result is a PAGE node iff something else links into it (its URL is a
      // referrer key in byPage); otherwise it's a LINK leaf.
      byPage.has(r.url)
        ? buildPage(r.url, r, depth + 1)
        : linkNode(r, depth + 1),
    )
    childCache.set(cacheKey, children)
    return children
  }

  function buildPage(
    key: string,
    result: LinkCheckResult | null,
    depth: number,
    isSitemap = false,
  ): PageNode {
    const url = result?.url ?? key
    const children = buildChildren(url, depth)
    const leaves = collectLeaves(children)
    const counts = aggregate(children)
    return {
      kind: 'page',
      key,
      url,
      result,
      depth,
      isSitemap,
      children,
      counts,
      latestCheckedAt: latestTime(result, children),
      checkboxState: checkboxFromLeaves(leaves, checkedRows),
      // No filter at build time → matchedCount mirrors the full leaf count.
      matchedCount: counts.total,
    }
  }

  // ── Root selection ──────────────────────────────────────────────────────
  // A root has no parent in the tree. Cases:
  //   (a) Synthetic seed: a referrer URL that is not itself a result
  //       (Check-URLs mode — seeds aren't emitted as results).
  //   (b) Sitemap root: a sourceSitemap key — a synthetic root grouping
  //       sitemap-discovered orphans (rendered with a sitemap glyph).
  //   (c) Real page root: a result with no referrer/sitemap that has children
  //       (crawl mode — a bare start URL links into other pages).
  //   (d) Bare-root leaf: a result with no referrer, no sitemap, and no
  //       children (e.g. an invalid start URL) → rendered as its own top-level
  //       page root. (No longer bucketed under a shared "Direct URL Checks".)
  const roots: TreeNode[] = []

  for (const referrer of byPage.keys()) {
    if (referrer === BARE_ROOT_GROUP_KEY) continue
    if (sitemapKeys.has(referrer)) {
      roots.push(buildPage(referrer, null, 0, true)) // synthetic sitemap root
      continue
    }
    if (!byUrl.has(referrer)) {
      roots.push(buildPage(referrer, null, 0)) // synthetic seed root (Check-URLs)
    }
  }

  const bareBucket = byPage.get(BARE_ROOT_GROUP_KEY) ?? []
  for (const r of bareBucket) {
    if (byPage.has(r.url)) {
      roots.push(buildPage(r.url, r, 0)) // real page root (has children)
    } else {
      // Bare-root orphan leaf → its own top-level page root.
      roots.push(buildPage(r.url, r, 0))
    }
  }

  return roots
}

function linkNode(result: LinkCheckResult, depth: number): LinkNode {
  return { kind: 'link', key: getResultKey(result), result, depth }
}

/**
 * Map a result to its bucket key: the HTML referrer if present, else the source
 * sitemap, else the bare-root sentinel. Referrer beats sitemap (a sitemap-seeded
 * page that a real page also links to is attributed to the real page).
 */
function pageKeyOf(r: LinkCheckResult): string {
  if (r.foundOnPage && r.foundOnPage.trim()) return r.foundOnPage
  if (r.sourceSitemap && r.sourceSitemap.trim()) return r.sourceSitemap
  return BARE_ROOT_GROUP_KEY
}

function pushToBucket(map: Map<string, LinkCheckResult[]>, key: string, r: LinkCheckResult) {
  const bucket = map.get(key)
  if (bucket) bucket.push(r)
  else map.set(key, [r])
}

/**
 * Aggregate status counts over a node's direct children's subtrees (always over
 * the *full* subtree, regardless of filtering).
 *
 * For a link child: counts itself. For a page child: counts its subtree PLUS
 * the page's own result status. A page's OWN status is never counted in its OWN
 * Count cell — only rolled up into parents via this recursion.
 */
function aggregate(children: TreeNode[]): NodeCounts {
  let broken = 0
  let warning = 0
  let ok = 0
  let total = 0
  for (const child of children) {
    if (child.kind === 'link') {
      total += 1
      bump(child.result.errorCategory)
    } else {
      total += 1 + child.counts.total
      broken += child.counts.broken
      warning += child.counts.warning
      ok += child.counts.ok
      if (child.result) bump(child.result.errorCategory)
    }
  }
  function bump(cat: LinkCheckResult['errorCategory']) {
    if (isBroken(cat)) broken += 1
    else if (isWarning(cat)) warning += 1
    else ok += 1
  }
  return { broken, warning, ok, total }
}

/** Count matched descendant leaves in a (possibly pruned) subtree. */
function countMatched(children: TreeNode[]): number {
  let n = 0
  for (const child of children) {
    if (child.kind === 'link') {
      n += 1 // pruned subtrees only contain matched links
    } else {
      n += child.matchedCount
    }
  }
  return n
}

/** Flatten a subtree to its leaf (link) nodes, in tree order. */
function collectLeaves(children: TreeNode[]): LinkNode[] {
  const out: LinkNode[] = []
  for (const child of children) {
    if (child.kind === 'link') out.push(child)
    else out.push(...collectLeaves(child.children))
  }
  return out
}

function latestTime(result: LinkCheckResult | null, children: TreeNode[]): number {
  let latest = result ? new Date(result.checkedAt).getTime() : 0
  for (const child of children) {
    const t =
      child.kind === 'link'
        ? new Date(child.result.checkedAt).getTime()
        : child.latestCheckedAt
    if (t > latest) latest = t
  }
  return latest
}

function checkboxFromLeaves(
  leaves: LinkNode[],
  checkedRows: Set<string>,
): 'checked' | 'unchecked' | 'indeterminate' {
  if (leaves.length === 0) return 'unchecked'
  let selected = 0
  for (const leaf of leaves) {
    if (checkedRows.has(getResultKey(leaf.result))) selected += 1
  }
  if (selected === 0) return 'unchecked'
  if (selected === leaves.length) return 'checked'
  return 'indeterminate'
}

// ── Pruning (filter active) ─────────────────────────────────────────────────

/**
 * Prune the tree to matching subtrees.
 *
 * Keeps: link leaves whose key ∈ `matchKeys`, page nodes whose own result ∈
 * `matchKeys`, and every ancestor page along the way (so matches stay anchored
 * to their breadcrumb path). Non-matching siblings are dropped. Each surviving
 * page gets `matched` counts over its surviving subtree (for the `n/total`
 * Count display). Returns `roots` unchanged when `matchKeys` is null.
 */
export function pruneTree(
  roots: TreeNode[],
  matchKeys: Set<string> | null,
  checkedRows: Set<string>,
): TreeNode[] {
  if (!matchKeys) return roots
  const matches = matchKeys

  function walk(node: TreeNode): TreeNode | null {
    if (node.kind === 'link') {
      return matches.has(node.key) ? node : null
    }
    // Page: keep if its own result matches, or any descendant survives.
    const survivingChildren: TreeNode[] = []
    for (const child of node.children) {
      const kept = walk(child)
      if (kept) survivingChildren.push(kept)
    }
    const selfMatches = node.result != null && matches.has(getResultKey(node.result))
    if (survivingChildren.length === 0 && !selfMatches) return null

    const leaves = collectLeaves(survivingChildren)
    void selfMatches // a page kept purely on self-match shows its own status in
    // the Status cell; matchedCount counts only descendant leaves.
    return {
      ...node,
      children: survivingChildren,
      matchedCount: countMatched(survivingChildren),
      latestCheckedAt: latestTime(node.result, survivingChildren),
      checkboxState: checkboxFromLeaves(leaves, checkedRows),
    }
  }

  const out: TreeNode[] = []
  for (const root of roots) {
    const kept = walk(root)
    if (kept) out.push(kept)
  }
  return out
}

// ── Display flattening ──────────────────────────────────────────────────────

export type DisplayRow =
  | { type: 'page'; node: PageNode }
  | { type: 'link'; node: LinkNode }

/**
 * Flatten the tree into a virtualized display list, honouring expand state.
 * Expand/collapse behaves identically whether or not a filter is active: a
 * collapsed page hides its (possibly filtered) children, and expanding shows
 * them again. Matches are never lost — they just hide until re-expanded.
 */
export function flattenTree(roots: TreeNode[], expanded: Set<string>): DisplayRow[] {
  const out: DisplayRow[] = []
  function walk(node: TreeNode) {
    if (node.kind === 'page') {
      out.push({ type: 'page', node })
      if (expanded.has(node.key)) {
        node.children.forEach(walk)
      }
    } else {
      out.push({ type: 'link', node })
    }
  }
  roots.forEach(walk)
  return out
}

/** Flatten a subtree to its descendant leaves (for recursive checkbox toggles). */
export function leavesOf(node: PageNode): LinkNode[] {
  return collectLeaves(node.children)
}

/** Identity keys of every page node in the forest (for Expand All). */
export function pageKeysOf(roots: TreeNode[]): string[] {
  const keys: string[] = []
  function walk(node: TreeNode) {
    if (node.kind === 'page') {
      keys.push(node.key)
      node.children.forEach(walk)
    }
  }
  roots.forEach(walk)
  return keys
}
