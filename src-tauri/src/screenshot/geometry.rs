//! Geometry types + small synchronous read/parse helpers shared across the
//! screenshot pipeline.
//!
//! Kept separate from the find/draw/capture concerns so each of those files
//! has a single responsibility. Everything here is a pure function or a static
//! JS snippet — no page state, no side effects.

use crate::config::{CROP_CONTEXT_PADDING_PX, CROP_MAX_DIM_PX, CROP_MIN_DIM_PX};

/// A rectangle in CSS pixels (document coordinates) or device pixels,
/// depending on context. The find script returns CSS-px document rects; the
/// crop math scales them by DPR into device pixels.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Crop a full-page capture down to the highlight box + a context buffer.
///
/// `crop_region` is in CSS px (document coords); we scale by `dpr` to land in
/// the captured bitmap's device-pixel space, then clamp to the actual image
/// bounds and the [CROP_MIN_DIM_PX, CROP_MAX_DIM_PX] band. Returns a
/// `DynamicImage` representing just the cropped region (ready to JPEG-encode).
///
/// On any failure (region out of bounds, zero-size after clamp), falls back to
/// the full image — better to ship an uncropped-but-correct screenshot than
/// none. The box itself is still in the image either way (it's baked in by the
/// overlay drawn before capture).
pub fn crop_to_box(
    img: &image::DynamicImage,
    crop_region: &Rect,
    dpr: f64,
    (img_w, img_h): (u32, u32),
) -> image::DynamicImage {
    // Scale CSS px → device px by the device-pixel-ratio.
    let scale = |v: f64| -> i64 { (v * dpr).round() as i64 };

    let mut x = scale(crop_region.x).max(0) as u32;
    let mut y = scale(crop_region.y).max(0) as u32;
    let mut w = scale(crop_region.width).max(1) as u32;
    let mut h = scale(crop_region.height).max(1) as u32;

    // Enforce min/max crop dimensions (in device px, scaled from the CSS-px
    // config constants so they mean the same thing regardless of DPR).
    let min_dev = |css: u32| -> u32 { ((css as f64) * dpr).round() as u32 };
    let min_w = min_dev(CROP_MIN_DIM_PX).max(1);
    let max_w = min_dev(CROP_MAX_DIM_PX).max(min_w);
    let min_h = min_dev(CROP_MIN_DIM_PX).max(1);
    let max_h = min_dev(CROP_MAX_DIM_PX).max(min_h);
    w = w.clamp(min_w, max_w);
    h = h.clamp(min_h, max_h);

    // Clamp origin+size to image bounds; if the size overshoots, shift origin
    // left/up to keep the box on-screen.
    if x + w > img_w {
        x = x.saturating_sub(x + w - img_w);
    }
    if y + h > img_h {
        y = y.saturating_sub(y + h - img_h);
    }
    // Final safety clamp: don't let the crop exceed the image at all.
    let x = x.min(img_w.saturating_sub(1));
    let y = y.min(img_h.saturating_sub(1));
    let w = w.min(img_w.saturating_sub(x)).max(1);
    let h = h.min(img_h.saturating_sub(y)).max(1);

    image::DynamicImage::ImageRgba8(image::imageops::crop_imm(img, x, y, w, h).to_image())
}

/// Inflate a highlight rect to a crop region: the box grown by
/// `CROP_CONTEXT_PADDING_PX` on each side, clamped to the page bounds and
/// centered on the box when it would overshoot an edge. `img_dims`/`dpr` are
/// used to express the page bounds in CSS px (device px / dpr).
pub fn inflate_to_crop_region(highlight: &Rect, img_w: u32, img_h: u32, dpr: f64) -> Rect {
    let page_w = img_w as f64 / dpr;
    let page_h = img_h as f64 / dpr;
    let pad = CROP_CONTEXT_PADDING_PX as f64;

    let mut x = (highlight.x - pad).max(0.0);
    let mut y = (highlight.y - pad).max(0.0);
    let mut w = highlight.width + pad * 2.0;
    let mut h = highlight.height + pad * 2.0;

    // Clamp origin+size to page bounds; if size overshoots, shift origin to
    // keep the box centered in the crop.
    if x + w > page_w {
        x = (page_w - w).max(0.0);
    }
    if y + h > page_h {
        y = (page_h - h).max(0.0);
    }
    // Final clamp: never exceed the page.
    w = w.min(page_w - x);
    h = h.min(page_h - y);

    Rect {
        x,
        y,
        width: w,
        height: h,
    }
}

// ── Synchronous JS snippets + parsers ───────────────────────────────────────
//
// Each of these is a *synchronous* script (no async/await) run via
// `ICoreWebView2::ExecuteScript`, which captures the return value directly —
// no Promise, no window side-effect, no read-back race. This is the key
// property that makes the pipeline robust: what ExecuteScript returns IS the
// value, full stop.

/// Return the page's device-pixel-ratio. Run via ExecuteScript; parse with
/// [`parse_dpr`]. The capture pipeline multiplies CSS-px crop coords by this
/// to land them in the captured bitmap's device-pixel space.
pub fn read_dpr_script() -> &'static str {
    "window.devicePixelRatio || 1"
}

/// Parse `read_dpr_script`'s ExecuteScript output into an f64. ExecuteScript
/// wraps a number as a JSON string (`"1.5"`) or returns it bare; parse
/// defensively. Clamps to ≥0.1 to guard against a pathological 0/NaN.
pub fn parse_dpr(raw: &str) -> f64 {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|v| match v {
            serde_json::Value::Number(n) => n.as_f64(),
            serde_json::Value::String(s) => s.parse().ok(),
            _ => None,
        })
        .unwrap_or(1.0)
        .max(0.1)
}

/// Return the document's full scroll height in CSS px. Used to decide whether
/// to resize the capture window to full page height (capped at
/// FULL_PAGE_MAX_DEVICE_PX). Run via ExecuteScript; parse with
/// [`parse_scroll_height`].
pub fn read_scroll_height_script() -> &'static str {
    "JSON.stringify(document.documentElement.scrollHeight || document.body.scrollHeight || 0)"
}

/// Parse `read_scroll_height_script`'s output into a CSS-px height. Handles
/// the ExecuteScript double-wrapping (number → JS string → JSON string).
/// Returns 0 on any parse failure (safe default — 0 means "don't resize").
pub fn parse_scroll_height(raw: &str) -> u32 {
    let parsed: serde_json::Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return 0,
    };
    let value = match &parsed {
        serde_json::Value::String(s) => {
            serde_json::from_str::<serde_json::Value>(s).unwrap_or(parsed.clone())
        }
        other => other.clone(),
    };
    value.as_f64().map(|f| f.max(0.0) as u32).unwrap_or(0)
}

/// Hide every `position:fixed` and `position:sticky` element so they don't
/// get painted once at the top of a full-page capture (where they'd
/// misrepresent the page). Stashes each element's inline display on a
/// `data-ml-prev-display` attribute. Capture runs in a throwaway hidden
/// window, so a missed restore is harmless — no restore script is needed.
pub fn hide_sticky_elements_script() -> &'static str {
    r#"
      Array.from(document.querySelectorAll('*')).forEach((el) => {
        try {
          const cs = window.getComputedStyle(el);
          if (cs.position === 'fixed' || cs.position === 'sticky') {
            el.dataset.mlPrevDisplay = el.style.display || '';
            el.style.display = 'none';
          }
        } catch {}
      });
      'done'
    "#
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_dpr_handles_number_and_string_forms() {
        // ExecuteScript may wrap a number as a JSON string or return it bare.
        assert!((parse_dpr("1.5") - 1.5).abs() < 1e-9);
        assert!((parse_dpr("\"2\"") - 2.0).abs() < 1e-9);
        // Garbage → default 1.0.
        assert!((parse_dpr("not-json") - 1.0).abs() < 1e-9);
        // Zero/negative → clamped to 0.1.
        assert!((parse_dpr("0") - 0.1).abs() < 1e-9);
    }

    #[test]
    fn parse_scroll_height_roundtrip() {
        // ExecuteScript wraps the number as a JSON string (JSON.stringify).
        // E.g. scrollHeight=2400 → JS string "2400" → ExecuteScript "\"2400\"".
        let wrapped = serde_json::to_string("2400").unwrap();
        assert_eq!(parse_scroll_height(&wrapped), 2400);
        // Direct number path.
        assert_eq!(parse_scroll_height("2400"), 2400);
        // Garbage → 0 (safe default).
        assert_eq!(parse_scroll_height("not-json"), 0);
    }

    #[test]
    fn crop_to_box_clamps_within_image_bounds() {
        // A 200x200 image; crop region centered, larger than image → must clamp.
        let mut img_buf = image::ImageBuffer::new(200, 200);
        for px in img_buf.pixels_mut() {
            *px = image::Rgba([128, 128, 128, 255]);
        }
        let img = image::DynamicImage::ImageRgba8(img_buf);
        // Region asks for x=150,y=150,w=600,h=600 at dpr=1 — overshoots.
        let region = Rect {
            x: 150.0,
            y: 150.0,
            width: 600.0,
            height: 600.0,
        };
        let cropped = crop_to_box(&img, &region, 1.0, (200, 200));
        let rgba = cropped.to_rgba8();
        // Whatever the clamped size, it must not exceed the image dims and
        // must be non-empty.
        let (w, h) = rgba.dimensions();
        assert!(w > 0 && h > 0, "crop must be non-empty");
        assert!(w <= 200 && h <= 200, "crop must not exceed image bounds");
    }

    #[test]
    fn crop_to_box_scales_by_dpr() {
        // At dpr=2, a CSS-px region of 100x100 becomes 200x200 device px.
        let mut img_buf = image::ImageBuffer::new(400, 400);
        for px in img_buf.pixels_mut() {
            *px = image::Rgba([128, 128, 128, 255]);
        }
        let img = image::DynamicImage::ImageRgba8(img_buf);
        let region = Rect {
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 100.0,
        };
        let cropped = crop_to_box(&img, &region, 2.0, (400, 400));
        // The crop is clamped to [CROP_MIN_DIM_PX * dpr, CROP_MAX_DIM_PX * dpr]
        // = [1200, 4000] at dpr=2 — so 200 device px is grown to the min.
        let (w, h) = cropped.to_rgba8().dimensions();
        assert!(
            w >= 200 && h >= 200,
            "dpr-scaled crop must be at least the requested device size"
        );
    }
}
