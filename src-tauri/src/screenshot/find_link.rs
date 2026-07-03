//! The FIND step: locate the broken element on a loaded page.
//!
//! Builds a **synchronous** JavaScript snippet (no async/await, no
//! scrollIntoView, no requestAnimationFrame) that runs via WebView2's
//! `ExecuteScript`. Because it's synchronous, `ExecuteScript` captures its
//! return value directly — there is no Promise to await, no `window` side-effect
//! to read back later, no race. A `null` return means "no element found"; a
//! `{rect, html}` return means "found it, here's where". The ambiguity that
//! plagued the old async-IIFE pipeline is structurally eliminated.
//!
//! Scrolling is unnecessary because the capture pipeline photographs the full
//! page (the window is resized to the document's full height before capture),
//! so the element is in the captured region regardless of its scroll position.
//! The find script just measures `getBoundingClientRect()` + the current scroll
//! offset to get document coordinates.
//!
//! Originally anchor-only; now generalized to locate whichever element type
//! referenced the broken URL — `<a>`, `<img>`/`<source>`, `<video>`/`<audio>`,
//! `<script>`, `<link rel=stylesheet>`, `<iframe>`, `<embed>`/`<object>`. The
//! selector, attribute matcher, and text-based scoring are picked per type;
//! the shared normalize/slug/pick/geometry logic is common.

use crate::config::HIGHLIGHT_INSET;
use crate::types::ElementType;

use super::geometry::Rect;

/// A located broken-link element: its bounding rect in CSS-px document
/// coordinates, plus its outer HTML (surfaced to the UI as `targetElementHtml`).
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundLink {
    /// The element's bounding rect in CSS-px document coordinates (viewport
    /// rect + scroll offset). Used to draw the overlay and to derive the crop.
    pub rect: Rect,
    /// The highlight box derived from the rect: the rect inset by
    /// HIGHLIGHT_INSET, with a minimum size of HIGHLIGHT_MIN_BOX. Pre-computed
    /// in JS so the draw step and the crop step share one source of truth.
    pub highlight: Rect,
    /// `element.outerHTML` — surfaced to the UI in the details modal.
    pub html: String,
}

/// Map an [`ElementType`] to the integer tag the JS FIND script switches on.
/// Keeping the mapping in one place (rather than serializing the enum) keeps
/// the JS string free of any one variant's spelling.
fn element_type_code(et: Option<ElementType>) -> u8 {
    match et {
        None | Some(ElementType::Anchor) => 0,
        Some(ElementType::Image) => 1,
        Some(ElementType::Media) => 2,
        Some(ElementType::Script) => 3,
        Some(ElementType::Stylesheet) => 4,
        Some(ElementType::Iframe) => 5,
        Some(ElementType::Embed) => 6,
    }
}

/// Build the synchronous FIND script for a given broken URL + element type.
///
/// Returns a JS source string that, when run via `ExecuteScript`, returns a
/// JSON-serializable object `{ rect, highlight, html }` or `null`. The caller
/// parses it with [`parse_found_link`].
///
/// The script is a plain `(function () { ... })()` IIFE — synchronous end to
/// end. `ExecuteScript` returns its value directly (wrapped as a JSON string).
///
/// `element_type` selects which elements to scan and which attribute to match
/// against (`<a href>` by default; `<img>`/`currentSrc`/`srcset` for images;
/// `<script src>` for scripts; etc.). `None` is treated as `Anchor` — the
/// legacy default — so old call sites stay correct.
pub fn build_find_script(
    target_href: &str,
    target_path_with_search: &str,
    element_type: Option<ElementType>,
) -> String {
    // JSON-encode the inputs so they're safely interpolated into the JS string.
    let target_href_json = serde_json::to_string(target_href).unwrap_or_else(|_| "null".into());
    let target_path_json =
        serde_json::to_string(target_path_with_search).unwrap_or_else(|_| "\"\"".into());
    let type_code = element_type_code(element_type);

    format!(
        r#"(function () {{
    const targetHref = {target_href_json}
    const targetPathWithSearch = {target_path_json}
    const highlightInset = {highlight_inset}
    const highlightMinBox = {highlight_min_box}
    // 0=anchor, 1=image, 2=media, 3=script, 4=stylesheet, 5=iframe, 6=embed
    const elementType = {type_code}

    const normalizeUrl = (raw) => {{
      try {{
        const u = new URL(raw, window.location.href)
        u.hash = ''
        if (u.pathname !== '/' && u.pathname.endsWith('/')) {{
          u.pathname = u.pathname.slice(0, -1)
        }}
        return decodeURIComponent(u.href).toLowerCase()
      }} catch {{
        return decodeURIComponent(String(raw ?? '')).toLowerCase()
      }}
    }}

    const targetNormalized = normalizeUrl(targetHref)
    // Extract the slug from the LAST path segment for token-based scoring
    // (anchors only — non-anchor resources have no text to score against).
    const __rawSlug = (targetPathWithSearch || '').split('?')[0].split('/').filter(Boolean).pop() || ''
    const slugSource = (() => {{ try {{ return decodeURIComponent(__rawSlug) }} catch {{ return __rawSlug }} }})()
    const slugTokens = slugSource
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3)

    // Per-type candidate collection + URL extraction. Each branch returns the
    // list of elements that *could* reference the target URL, plus the URLs
    // they expose (an element may expose several: <img> has src + srcset).
    const collectCandidates = () => {{
      const pathMatches = (raw) => {{
        if (!targetPathWithSearch) return false
        try {{
          const resolved = new URL(raw, window.location.href)
          return (resolved.pathname + resolved.search) === targetPathWithSearch
        }} catch {{ return false }}
      }}
      const urlMatches = (raw) => normalizeUrl(raw) === targetNormalized || pathMatches(raw)
      const out = []
      const push = (el) => out.push(el)
      switch (elementType) {{
        case 0: {{ // anchor
          for (const a of document.querySelectorAll('a[href], area[href]')) {{
            const raw = a.getAttribute('href') ?? ''
            if (urlMatches(raw) || normalizeUrl(a.href) === targetNormalized) push(a)
          }}
          break
        }}
        case 1: {{ // image (img / source) — currentSrc wins (resolved lazy-load)
          for (const el of document.querySelectorAll('img, source')) {{
            const raws = [
              el.currentSrc, el.getAttribute('src'), el.getAttribute('data-src'),
              ...(el.getAttribute('srcset') || el.getAttribute('data-srcset') || '')
                .split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean),
            ]
            if (raws.some((r) => r && urlMatches(r))) push(el)
          }}
          break
        }}
        case 2: {{ // media (video / audio) — src, currentSrc, poster
          for (const el of document.querySelectorAll('video, audio')) {{
            const raws = [el.currentSrc, el.getAttribute('src'), el.getAttribute('poster')]
            if (raws.some((r) => r && urlMatches(r))) push(el)
          }}
          break
        }}
        case 3: {{ // script
          for (const el of document.querySelectorAll('script[src]')) {{
            const raw = el.getAttribute('src')
            if (raw && urlMatches(raw)) push(el)
          }}
          break
        }}
        case 4: {{ // stylesheet (link[rel~=stylesheet])
          for (const el of document.querySelectorAll('link[rel~="stylesheet"][href]')) {{
            const raw = el.getAttribute('href')
            if (raw && urlMatches(raw)) push(el)
          }}
          break
        }}
        case 5: {{ // iframe
          for (const el of document.querySelectorAll('iframe[src]')) {{
            const raw = el.getAttribute('src')
            if (raw && urlMatches(raw)) push(el)
          }}
          break
        }}
        case 6: {{ // embed / object
          for (const el of document.querySelectorAll('embed[src], object[data]')) {{
            const raw = el.getAttribute('src') || el.getAttribute('data')
            if (raw && urlMatches(raw)) push(el)
          }}
          break
        }}
      }}
      return out
    }}

    const candidates = collectCandidates()
    if (candidates.length === 0) return null

    // Per-type scoring. Anchors reward text length + slug-token overlap;
    // images reward visible area + a small alt bonus; the head-only resource
    // types (script/stylesheet/etc.) score on area alone since they have no
    // visible text. All types get the in-main bonus and the nav-chrome penalty.
    const inMain = (el) => !!el.closest('main, article, [role="main"], #main, #content, .main-content, .content')
    const inNavLike = (el) => !!el.closest('header, nav, footer, [role="navigation"], .breadcrumb')

    const scoreAnchor = (a) => {{
      const rect = a.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return Number.NEGATIVE_INFINITY
      const area = rect.width * rect.height
      const text = (a.innerText || a.textContent || '').replace(/\s+/g, ' ').trim()
      const textLower = text.toLowerCase()
      const textScore = Math.min(500, text.length * 8)
      const areaScore = Math.min(500, area / 8)
      const tokenHits = slugTokens.length
        ? slugTokens.reduce((n, t) => (textLower.includes(t) ? n + 1 : n), 0) : 0
      const tokenScore = slugTokens.length ? (tokenHits / slugTokens.length) * 1800 : 0
      return (inMain(a) ? 1000 : 0) + textScore + areaScore + tokenScore - (inNavLike(a) ? 600 : 0)
    }}
    const scoreImage = (el) => {{
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return Number.NEGATIVE_INFINITY
      const area = rect.width * rect.height
      const alt = (el.getAttribute('alt') || '').trim()
      const altScore = Math.min(300, alt.length * 12)
      return (inMain(el) ? 1000 : 0) + Math.min(500, area / 8) + altScore - (inNavLike(el) ? 600 : 0)
    }}
    const scoreByArea = (el) => {{
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return Number.NEGATIVE_INFINITY
      const area = rect.width * rect.height
      return (inMain(el) ? 1000 : 0) + Math.min(500, area / 8) - (inNavLike(el) ? 600 : 0)
    }}
    const scoreCandidate = (el) => {{
      if (elementType === 0) return scoreAnchor(el)
      if (elementType === 1) return scoreImage(el)
      return scoreByArea(el)
    }}

    // Pick the best candidate. First-wins on ties (stable).
    let best = null
    let bestScore = Number.NEGATIVE_INFINITY
    for (const candidate of candidates) {{
      const score = scoreCandidate(candidate)
      if (!Number.isFinite(score)) continue
      if (!best || score > bestScore) {{
        best = candidate
        bestScore = score
      }}
    }}
    if (!best) return null

    // Coverage guard — anchors only. The candidate's href already resolved to
    // the EXACT target URL, so it's almost certainly the right link; this only
    // rejects near-zero text/slug overlap (abbreviation would still pass). Not
    // applied to images (alt is too often empty/generic) or head-only resources
    // (no text at all). See scoreAnchor for the scoring rationale.
    if (elementType === 0 && slugTokens.length >= 3) {{
      const bestText = (best.innerText || best.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
      const hits = slugTokens.reduce((n, t) => (bestText.includes(t) ? n + 1 : n), 0)
      if (hits / slugTokens.length < 0.3) return null
    }}

    // Document coordinates: viewport rect + current scroll offset. The overlay
    // uses position:absolute, so it's placed relative to the document (which is
    // what the full-page capture photographs), not the viewport.
    const vrect = best.getBoundingClientRect()
    if (vrect.width <= 0 || vrect.height <= 0) return null
    const docX = vrect.x + window.scrollX
    const docY = vrect.y + window.scrollY

    const rect = {{
      x: docX,
      y: docY,
      width: vrect.width,
      height: vrect.height,
    }}
    const highlight = {{
      x: Math.max(0, Math.floor(docX - highlightInset)),
      y: Math.max(0, Math.floor(docY - highlightInset)),
      width: Math.max(highlightMinBox, Math.floor(vrect.width + highlightInset * 2)),
      height: Math.max(highlightMinBox, Math.floor(vrect.height + highlightInset * 2)),
    }}

    return {{ rect, highlight, html: best.outerHTML }}
  }})()"#,
        target_href_json = target_href_json,
        target_path_json = target_path_json,
        highlight_inset = HIGHLIGHT_INSET,
        highlight_min_box = crate::config::HIGHLIGHT_MIN_BOX,
        type_code = type_code,
    )
}

/// Parse the output of `ExecuteScript` of [`build_find_script`] into a
/// [`FoundLink`] (or `None` if the link wasn't found / the script returned null).
///
/// `ExecuteScript` JSON-encodes the script's return value:
///   - JS `null` → the string `"null"`
///   - a JS object → the string `"{...}"`
///
/// Returns `None` for JS `null` (no candidate found) and for any parse failure
/// (treated as "not found" — a failed parse shouldn't crash the capture).
pub fn parse_found_link(execute_script_output: &str) -> Option<FoundLink> {
    let parsed: serde_json::Value = serde_json::from_str(execute_script_output).ok()?;
    if parsed.is_null() {
        return None;
    }
    serde_json::from_value(parsed).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_null_is_none() {
        // JS `null` → ExecuteScript wraps as the string "null".
        assert!(parse_found_link("null").is_none());
    }

    #[test]
    fn parse_garbage_is_none() {
        assert!(parse_found_link("not-json").is_none());
    }

    #[test]
    fn parse_found_object() {
        let raw = r#"{"rect":{"x":100.0,"y":200.0,"width":80.0,"height":20.0},"highlight":{"x":94.0,"y":194.0,"width":92.0,"height":32.0},"html":"<a href=\"/x\">x</a>"}"#;
        let f = parse_found_link(raw).expect("should parse");
        assert_eq!(f.rect.x as i32, 100);
        assert_eq!(f.rect.width as i32, 80);
        assert_eq!(f.highlight.x as i32, 94);
        assert_eq!(f.html, "<a href=\"/x\">x</a>");
    }

    #[test]
    fn build_find_script_is_synchronous() {
        // The script must NOT be an async IIFE or use await — that's the whole
        // point of the restructure. ExecuteScript captures a sync return value
        // directly; an async function would return a Promise serialized as "{}".
        // (We check for the async-function and await keywords, not the bare
        // word "async" — that appears in a code comment and would false-positive.)
        let js = build_find_script("https://example.com/broken", "/broken", None);
        assert!(
            !js.contains("async ()") && !js.contains("async function") && !js.contains("async()"),
            "find script must not be an async function"
        );
        assert!(
            !js.contains("await "),
            "find script must not await (would require an async function)"
        );
        assert!(
            js.contains("scrollX"),
            "must convert viewport rect to document coords"
        );
    }

    #[test]
    fn build_find_script_scans_anchors_by_default() {
        // None / Anchor ⇒ the type code is 0, which the JS switch dispatches
        // to the a[href]/area[href] branch. (All branches are present in the
        // source string; we assert on the dispatch code, not branch absence.)
        let js = build_find_script("https://example.com/broken", "/broken", None);
        assert!(
            js.contains("a[href], area[href]"),
            "anchor selector must be present"
        );
        assert!(
            js.contains("const elementType = 0"),
            "None must compile to type code 0 (anchor)"
        );
    }

    #[test]
    fn build_find_script_scans_images_for_image_type() {
        let js = build_find_script(
            "https://example.com/hero.jpg",
            "/hero.jpg",
            Some(ElementType::Image),
        );
        assert!(
            js.contains("'img, source'"),
            "image mode must scan img/source"
        );
        assert!(
            js.contains("currentSrc"),
            "image mode must prefer currentSrc (resolved lazy-load URL)"
        );
        assert!(
            js.contains("srcset"),
            "image mode must also consider srcset URLs"
        );
        assert!(
            js.contains("const elementType = 1"),
            "Image must compile to type code 1"
        );
    }

    #[test]
    fn build_find_script_scans_scripts_for_script_type() {
        let js = build_find_script(
            "https://example.com/app.js",
            "/app.js",
            Some(ElementType::Script),
        );
        assert!(
            js.contains("script[src]"),
            "script mode must scan script[src]"
        );
        assert!(
            js.contains("const elementType = 3"),
            "Script must compile to type code 3"
        );
    }

    #[test]
    fn build_find_script_scans_stylesheets() {
        let js = build_find_script(
            "https://example.com/style.css",
            "/style.css",
            Some(ElementType::Stylesheet),
        );
        // The selector is JS-escaped in the template; match the unescaped form
        // that appears in the emitted script.
        assert!(
            js.contains("link[rel~=\"stylesheet\"][href]"),
            "stylesheet mode must scan link[rel~=stylesheet][href]"
        );
        assert!(
            js.contains("const elementType = 4"),
            "Stylesheet must compile to type code 4"
        );
    }

    #[test]
    fn build_find_script_returns_rect_and_highlight() {
        let js = build_find_script("https://example.com/broken", "/broken", None);
        // The return shape uses object-literal shorthand with html assigned inline.
        assert!(
            js.contains("return { rect, highlight, html: best.outerHTML }"),
            "must return rect+highlight+html"
        );
    }

    #[test]
    fn element_type_code_maps_each_variant() {
        // None and Anchor both map to 0 (legacy default); every other variant
        // gets a distinct code so the JS switch can dispatch on it.
        assert_eq!(element_type_code(None), 0);
        assert_eq!(element_type_code(Some(ElementType::Anchor)), 0);
        assert_eq!(element_type_code(Some(ElementType::Image)), 1);
        assert_eq!(element_type_code(Some(ElementType::Media)), 2);
        assert_eq!(element_type_code(Some(ElementType::Script)), 3);
        assert_eq!(element_type_code(Some(ElementType::Stylesheet)), 4);
        assert_eq!(element_type_code(Some(ElementType::Iframe)), 5);
        assert_eq!(element_type_code(Some(ElementType::Embed)), 6);
    }
}
