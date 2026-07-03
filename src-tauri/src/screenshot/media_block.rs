//! Media-blocking scripts for the screenshot-capture webview.
//!
//! Defense in depth — autoplay/mute is enforced at three layers (see
//! `webview2.rs` module docs):
//!
//! 1. Browser launch args (`--mute-audio`, `--autoplay-policy=…`) on the
//!    `WebviewWindowBuilder` — process-wide, earliest possible.
//! 2. [`init_script`] — a document-start script run on every navigation,
//!    *before* the page's own scripts, via `WebviewWindowBuilder::
//!    initialization_script`. This is [`init_script`].
//! 3. [`sweep_script`] — the post-load sweep run in step 2.PREP of the
//!    capture pipeline, a backstop for any media that slipped Layers 1–2
//!    (e.g. cross-origin iframes where the init script didn't apply).
//!
//! Layers 2 and 3 are in-page JS; they cannot reach into a cross-origin
//! iframe, but the browser args (Layer 1) cover those process-wide.

/// Document-start init script: patches media prototypes and observes DOM
/// insertions so that no `<video>`/`<audio>` ever plays sound during a
/// capture. Run via `WebviewWindowBuilder::initialization_script`.
///
/// Runs after the global object is created but before the page's own scripts,
/// and re-runs on every top-level navigation. Guarded by `window.__mlMediaBlocked`
/// so re-injection is idempotent.
///
/// What it does:
/// 1. Replaces `HTMLMediaElement.prototype.play` with a no-op returning a
///    rejected Promise (same shape a real blocked autoplay would yield, so
///    pages calling `.play()` programmatically don't throw a type error).
/// 2. Defines a getter on `autoplay` (always `false`) and a setter on `muted`
///    (always `true`) / `volume` (always `0`) on the prototype, so any media
///    element created later is born silent.
/// 3. Installs a `MutationObserver` that silences any `<video>`/`<audio>`
///    added to the DOM after load.
/// 4. Sweeps any media already present at insertion.
pub fn init_script() -> &'static str {
    r#"
      if (!window.__mlMediaBlocked) {
        window.__mlMediaBlocked = true;
        try {
          const proto = HTMLMediaElement.prototype;
          // 1. Stub play() → rejected Promise (mimics a blocked autoplay).
          proto.play = function () { return Promise.reject(new DOMException('blocked', 'NotAllowedError')); };
          // 2. Force silent defaults on every media element via the prototype.
          try { Object.defineProperty(proto, 'autoplay', { get: () => false, set: () => {}, configurable: true }); } catch {}
          try { Object.defineProperty(proto, 'muted', { get: () => true, set: () => {}, configurable: true }); } catch {}
          try { Object.defineProperty(proto, 'volume', { get: () => 0, set: () => {}, configurable: true }); } catch {}

          const silence = (m) => { try { m.muted = true; m.volume = 0; m.autoplay = false; m.pause(); } catch {} };

          // 3. Silence media inserted after we run.
          const obs = new MutationObserver((mutations) => {
            for (const mut of mutations) {
              for (const node of mut.addedNodes) {
                if (node.nodeType === 1) {
                  if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') silence(node);
                  node.querySelectorAll && node.querySelectorAll('video, audio').forEach(silence);
                }
              }
            }
          });
          const start = () => {
            try { obs.observe(document.documentElement || document.body || document, { childList: true, subtree: true }); } catch {}
            // 4. Sweep media that already exists.
            document.querySelectorAll('video, audio').forEach(silence);
          };
          if (document.documentElement) start();
          else document.addEventListener('DOMContentLoaded', start, { once: true });
        } catch {}
      }
      undefined
    "#
}

/// Post-load sweep: pause + mute every `<video>`/`<audio>` currently in the
/// DOM. Run in step 2.PREP of the capture pipeline as a backstop for media
/// that slipped Layers 1–2 (launch args + init script).
pub fn sweep_script() -> &'static str {
    "Array.from(document.querySelectorAll('video, audio')).forEach(m => { try { m.pause(); m.muted = true; m.autoplay = false; } catch {} }); undefined"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn init_script_patches_play_and_is_guarded() {
        let s = init_script();
        // Stubs the programmatic entry point for playback.
        assert!(s.contains("proto.play ="), "init script must patch play()");
        // Idempotency guard so re-injection on navigations is a no-op.
        assert!(
            s.contains("__mlMediaBlocked"),
            "init script must be guarded"
        );
        // Forces silent defaults at the prototype level (catches elements
        // created after the script runs).
        assert!(
            s.contains("'autoplay'"),
            "init script must override autoplay"
        );
        assert!(s.contains("'muted'"), "init script must override muted");
        assert!(s.contains("'volume'"), "init script must override volume");
        // Catches media inserted after load.
        assert!(
            s.contains("MutationObserver"),
            "init script must observe DOM insertions"
        );
    }

    #[test]
    fn sweep_script_pauses_and_mutes() {
        let s = sweep_script();
        assert!(s.contains("m.pause()"), "sweep must pause media");
        assert!(s.contains("m.muted = true"), "sweep must mute media");
        assert!(
            s.contains("'video, audio'"),
            "sweep must target video/audio"
        );
    }
}
