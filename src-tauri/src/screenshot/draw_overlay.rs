//! The DRAW step: inject the red highlight overlay onto the page at a given
//! document-coordinate rect.
//!
//! Builds a **synchronous** JavaScript snippet (fire-and-forget — no return
//! value needed, it's a pure DOM mutation) run via `webview.eval`. The overlay
//! is painted onto the page *before* capture, so when the full page is
//! screenshotted the box is already baked into the pixels — no post-capture
//! painting required.
//!
//! Visual spec: red `#ef4444`, 4px solid border, translucent fill (~15%),
//! outer glow outset (~35%), and an opaque red label tag (e.g. "Broken Link",
//! "Broken Image") anchored above the box. CSS lets the browser composite it
//! at correct device-pixel coordinates and crisply — no JPEG re-encode
//! artifacts on the box edges.
//!
//! Idempotent: removes any existing `#__ml_highlight__` + label before drawing,
//! so re-running (e.g. across capture retries) replaces rather than stacks.

use super::geometry::Rect;
use crate::config::{
    HIGHLIGHT_BORDER_CSS, HIGHLIGHT_BORDER_WIDTH_PX, HIGHLIGHT_FILL_CSS, HIGHLIGHT_GLOW_CSS,
};

/// Highlight-overlay div id. Removed-then-recreated on each draw so the
/// overlay is idempotent.
const HIGHLIGHT_ID: &str = "__ml_highlight__";

/// Label div id (the "Broken Link" tag above the box).
const LABEL_ID: &str = "__ml_highlight_label__";

/// `z-index` for the overlay — max int32 so it sits above page content.
const HIGHLIGHT_Z_INDEX: u32 = 2147483647;

/// Build the synchronous DRAW script. Takes the highlight rect (CSS-px
/// document coordinates, as returned by the FIND step) and a label string
/// (e.g. "Broken Link", "Broken Image") and returns a JS source string that
/// removes any old overlay + label and injects a fresh one.
///
/// Run via fire-and-forget `webview.eval` — there's nothing to read back; the
/// overlay's presence is verified visually in the captured screenshot.
pub fn build_draw_script(rect: &Rect, label: &str) -> String {
    // Floor to integer CSS px for crisp edges.
    let x = rect.x.floor();
    let y = rect.y.floor();
    let w = rect.width.floor();
    let h = rect.height.floor();
    // JSON-encode the label so it's safely interpolated into JS (handles
    // quotes, backslashes, non-ASCII) — the renderer is irrelevant since this
    // is a pure DOM text assignment.
    let label_json = serde_json::to_string(label).unwrap_or_else(|_| "\"Broken\"".into());

    format!(
        r#"(function () {{
    // Remove any prior overlay + label (idempotent).
    document.getElementById('{label_id}')?.remove()
    document.getElementById('{hl_id}')?.remove()

    // Highlight box: position:absolute at document coords so it lands wherever
    // it sits on the full page (which is what gets photographed).
    const hl = document.createElement('div')
    hl.id = '{hl_id}'
    hl.style.cssText =
      'position:absolute;left:{x}px;top:{y}px;width:{w}px;height:{h}px;' +
      'z-index:{z};pointer-events:none;box-sizing:border-box;' +
      // Outer glow ({glow}) outset left/right +10, bottom +10, no upward
      // bleed. Inner fill ({fill}) as an inset shadow so it tints inside the
      // border.
      'box-shadow:' +
        '-10px 0 0 0 {glow},' +
        '10px 0 0 0 {glow},' +
        '0 10px 0 0 {glow},' +
        'inset 0 0 0 9999px {fill};' +
      // Solid {border_width}px red border.
      'border:{border_width}px solid {border};'
    document.documentElement.appendChild(hl)

    // Label (e.g. "Broken Link"/"Broken Image") — opaque red tag anchored
    // above the box. Skipped if the box is too close to the document top
    // (label would clip past the origin). Width grows with the label so the
    // text never overflows; a 90px floor keeps short labels legible.
    if ({y} >= 19) {{
      const lbl = document.createElement('div')
      lbl.id = '{label_id}'
      const labelText = {label_json}
      const lblWidth = Math.max(90, labelText.length * 7 + 16)
      lbl.style.cssText =
        'position:absolute;left:{x}px;top:{y_off}px;width:' + lblWidth + 'px;height:22px;' +
        'z-index:{z};pointer-events:none;box-sizing:border-box;' +
        'background:{border};color:#fff;font:bold 12px/22px system-ui,sans-serif;' +
        'text-align:center;white-space:nowrap;'
      lbl.textContent = labelText
      document.documentElement.appendChild(lbl)
    }}
  }})()"#,
        label_id = LABEL_ID,
        hl_id = HIGHLIGHT_ID,
        x = x,
        y = y,
        w = w,
        h = h,
        y_off = y - 19.0,
        z = HIGHLIGHT_Z_INDEX,
        border = HIGHLIGHT_BORDER_CSS,
        fill = HIGHLIGHT_FILL_CSS,
        glow = HIGHLIGHT_GLOW_CSS,
        border_width = HIGHLIGHT_BORDER_WIDTH_PX,
        label_json = label_json,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_draw_script_injects_overlay_at_rect() {
        let rect = Rect {
            x: 100.0,
            y: 200.0,
            width: 80.0,
            height: 24.0,
        };
        let js = build_draw_script(&rect, "Broken Link");
        // Must reference the overlay id (so the capture pipeline / tests can
        // locate it) and the rect coords interpolated as CSS px.
        assert!(
            js.contains("__ml_highlight__"),
            "overlay id must be present"
        );
        assert!(js.contains("left:100px"), "x coord must be interpolated");
        assert!(js.contains("top:200px"), "y coord must be interpolated");
        assert!(js.contains("width:80px"), "width must be interpolated");
        assert!(js.contains("height:24px"), "height must be interpolated");
        // Visual spec elements.
        assert!(js.contains("#ef4444"), "red color must be present");
        assert!(js.contains("Broken Link"), "label text must be present");
    }

    #[test]
    fn build_draw_script_is_synchronous() {
        let rect = Rect {
            x: 10.0,
            y: 10.0,
            width: 10.0,
            height: 10.0,
        };
        let js = build_draw_script(&rect, "Broken Link");
        assert!(
            !js.contains("async"),
            "draw script must be synchronous, not async"
        );
    }

    #[test]
    fn build_draw_script_omits_label_when_box_at_top() {
        // When y < 19, the label would clip past the document origin — the
        // guard must skip it. Use y=10 so the `if ({y} >= 19)` is false.
        let rect = Rect {
            x: 10.0,
            y: 10.0,
            width: 10.0,
            height: 10.0,
        };
        let js = build_draw_script(&rect, "Broken Link");
        assert!(
            js.contains("if (10 >= 19)"),
            "label guard must use the rect's y"
        );
    }

    #[test]
    fn build_draw_script_includes_label_when_box_has_room() {
        let rect = Rect {
            x: 10.0,
            y: 200.0,
            width: 10.0,
            height: 10.0,
        };
        let js = build_draw_script(&rect, "Broken Link");
        assert!(
            js.contains("if (200 >= 19)"),
            "label guard must fire when y >= 19"
        );
    }

    #[test]
    fn build_draw_script_is_idempotent() {
        // Must remove the old overlay + label before creating new ones, so
        // re-running replaces rather than stacks.
        let rect = Rect {
            x: 10.0,
            y: 10.0,
            width: 10.0,
            height: 10.0,
        };
        let js = build_draw_script(&rect, "Broken Link");
        assert!(js.contains("?.remove()"), "must remove prior overlay/label");
    }

    #[test]
    fn build_draw_script_uses_provided_label() {
        // The label is parametrized so a broken image annotates "Broken Image",
        // a broken script "Broken Script", etc.
        let rect = Rect {
            x: 10.0,
            y: 200.0,
            width: 10.0,
            height: 10.0,
        };
        let js = build_draw_script(&rect, "Broken Image");
        assert!(
            js.contains("\"Broken Image\""),
            "label must be interpolated (JSON-encoded) into the script"
        );
    }

    #[test]
    fn build_draw_script_escapes_label_safely() {
        // A label with a quote must be JSON-escaped so it can't break out of
        // the JS string literal.
        let rect = Rect {
            x: 10.0,
            y: 200.0,
            width: 10.0,
            height: 10.0,
        };
        let js = build_draw_script(&rect, "Broken \"X\"");
        assert!(
            js.contains("\\\"X\\\""),
            "embedded quotes must be escaped"
        );
    }
}
