# CLAUDE.md — Linkii

Guidance for AI coding agents (and human contributors) working in this repository.
Read this before making changes. **Keep it in sync with the codebase** — when you
add a convention, a shared module, or a new IPC channel, update this file.

---

## Project overview

**Linkii** is a Tauri desktop app for bulk-checking websites for broken
links, with screenshot capture and CSV export. Users paste URLs, the app checks
hundreds of links concurrently with smart rate limiting, auto-captures
screenshots of broken pages, and exports a CSV report. A site-crawler mode
discovers and checks every link on a website.

**Stack:** Tauri 2 (Rust backend + WebView2 frontend) ·
React 19 + TypeScript · Zustand · `governor` + `tokio` (rate limiting) ·
`reqwest` (HTTP) · `image` (screenshot crop + JPEG encode) ·
`@tanstack/react-virtual` (virtualized results table) · Vitest + `cargo test`.

---

## Architecture

Two layers with a shared contract: a **Rust backend** (`src-tauri/`) and a
**React renderer** (`src/renderer/`), connected by Tauri commands + events.
The shared TS types mirror the Rust serde structs so the wire format matches
byte-for-byte.

```
src/
  renderer/    React UI (the only code with DOM access)
    src/
      lib/backend.ts   Tauri-backed impl of the backend contract: the `Backend`
                       interface + `backend` object (commands + event listeners)
      components/      presentational + small containers
      hooks/           useLinkChecker, useExport, useExpandedGroups, useImageZoom, …
      store/           Zustand store (state + actions ONLY)
      selectors/       derived store selectors (pure functions)
      utils/           pure helpers: format, results, errors, progress, clipboard, htmlUtils, resultTree, url
      styles/          global.css with :root design tokens
  shared/      Types + URL validation imported by renderer AND mirrored in Rust
    types.ts         ErrorCategory, LinkCheckResult, ProgressUpdate, StepUpdate
    urlValidator.ts  validateUrl / processUrls
src-tauri/     Rust backend
  src/
    lib.rs            bootstrap: plugins, commands, window, app state
    commands.rs       #[tauri::command] for each backend method (thin handlers)
    state.rs          AppState: operation token, pause flag, resume Notify
    types.rs          serde structs mirroring shared/types.ts (camelCase JSON)
    config.rs         single source of truth: timeouts, limits, window geometry
    browser_profiles.rs  anti-bot UA/header rotation
    paths.rs          screenshots dir resolution (exe → appData fallback)
    services/
      http_shared.rs  fetch+retry ladder, classifyStatus, error-details copy
      rate_limit.rs   governor + semaphore concurrency tree
      link_checker.rs single-URL check engine
      site_crawler.rs BFS crawl + external-link checks
      sitemap.rs      sitemap discovery (robots.txt + common paths + index recursion)
      export.rs       CSV export (BOM + CRLF)
      preferences.rs  isPaused persistence (JSON store)
    screenshot/
      mod.rs          ScreenshotEngine trait (the platform seam) + create_engine
      orchestration.rs  progressive-screenshot wrapper (sn + capture + emit)
      find_link.rs    FIND: locate the broken <a> (sync script + parser) — shared
      draw_overlay.rs DRAW: inject the red highlight overlay (sync script) — shared
      geometry.rs     Rect, crop math (inflate + crop), DPR/scroll-height/sticky helpers — shared
      media_block.rs  autoplay/mute scripts (init + post-load sweep) — shared
      webview2.rs     Windows capture pipeline (LOAD→PREP→RESIZE→FIND→DRAW→CAPTURE→CROP)
      webview2_com.rs Windows COM FFI seam (CapturePreview + ExecuteScript)
      stub.rs         macOS/iOS/Android/BSD/Linux placeholder
```

The screenshot engine **draws the highlight box as an in-page CSS overlay
before capturing the full page**, then crops to the box + context buffer.
There is no post-capture pixel scanning or painting — the overlay is at
document coordinates and the photo covers the document, so the box is
structurally guaranteed to be in the image (this kills the old "box drawn but
hidden in the image" bug). Tall pages are capped at `FULL_PAGE_MAX_DEVICE_PX`;
sticky/fixed elements are hidden during capture; `devicePixelRatio` scales the
crop math on high-DPI screens.

**The `shared/types.ts` ↔ `src-tauri/src/types.rs` pair is the source of truth
for the wire contract.** Add a field in one ⟺ add it in the other (with matching
camelCase serde rename). The renderer must not need changes when the backend
evolves.

### Backend contract (Tauri commands + events)

- The renderer imports the `backend` object from `lib/backend.ts` and calls
  methods directly — no global window bridge.
- `backend.ts` maps each method to either a Tauri `invoke('command', {args})`
  or a `plugin-*` call. The 4 main→renderer channels (`check-progress`,
  `check-result`, `check-step-update`, `export-status`) map to `app.emit` +
  `listen`.
- Rust commands are `#[tauri::command]` in `src-tauri/src/commands.rs`,
  registered in `lib.rs` via `generate_handler!`.
- The `Backend` interface in `lib/backend.ts` is the type contract the
  `backend` object must satisfy — drift is a compile error (no cast).
- Capabilities (permissions for commands/plugins/events) live in
  `src-tauri/capabilities/default.json`. Adding a command that needs a new
  plugin or permission requires a matching entry there.

### Path aliases (configured in `vite.config.ts`, `tsconfig.web.json`, `vitest.config.ts`)

- `@shared/*` → `src/shared/*`
- `@renderer/*` → `src/renderer/src/*`

Prefer these aliases over long relative paths like `../../../shared/types`.

---

## Commands

```bash
npm run dev          # tauri dev (full app: Rust + renderer + window, HMR)
npm run build        # tauri build --bundles nsis → Windows NSIS installer
npm run dev:web      # vite dev server (renderer only, faster UI iteration)
npm run build:web    # vite build → dist/ (renderer only)
npm run preview:web  # vite preview (serve the built renderer locally)
npm test             # vitest unit tests (renderer)
npm run test:watch   # vitest watch mode
npm run lint         # tsc --noEmit (renderer type-check)
cargo test           # Rust unit tests (run from src-tauri/, or via the
                     #   scripts/cargo-vcvars.bat wrapper on Windows)
```

**Node 26+ and Rust (stable) required.** On Windows, Rust native compilation
needs the MSVC build tools loaded — use `scripts/cargo-vcvars.bat <cargo args>`
which calls `vcvarsarm64.bat` first (the Bash tool starts a fresh shell per
call, so the VS environment must be reloaded each time). There is no ESLint
configured — `lint` is a type-check, so discipline around the conventions
below matters more than usual.

---

## Planning requirements

Before writing any non-trivial code, produce a plan and review it. This applies to
features, refactors, and bug fixes that touch more than a couple of files or anything
user-facing.

### Plans must include UX mockups

- Every user-facing change ships with a **mockup** as part of the plan — ASCII layout,
  annotated screenshot, or component sketch. Show the layout, key controls, and the
  relevant states (default / empty / loading / error / disabled).
- Show how the new UI fits existing screens — don't design a screen in isolation.
- Mockups are part of the plan, not an afterthought. The implementation must match the
  approved mockup. If the design shifts during implementation, update the mockup too so
  the plan stays the source of truth.

### Validate the plan before implementing

Pressure-test every plan against the user's intent before writing code. Flag — don't
silently fix — anything that falls short, and surface trade-offs explicitly:

- **Best practices** — does it follow the conventions in this file (the IPC contract,
  the `shared/` layer, store/selectors/utils split, design tokens)?
- **Soundness** — is the approach correct? Are edge cases handled (empty input,
  concurrent checks, network failure, abort mid-flight)? Are types honest, with no
  `any` papering over gaps?
- **Robustness** — failure modes are handled, not swallowed: a screenshot
  capture that hangs or isn't wired on the current platform, malformed input,
  a check cancelled mid-flight. Each degrades gracefully.
- **Security** — respects the Tauri stance in §Security: no `unsafe-eval`,
  every command/plugin gated by capabilities, and no user input reaching
  `shell` / `exec` / DOM sinks without validation.

---

## Coding principles

Apply **KISS · DRY · SOLID · YAGNI** in that priority order. When principles conflict,
simpler wins (KISS) unless it forces duplication (DRY) or breaks a single
responsibility (SOLID).

### DRY — Don't Repeat Yourself

- **Never copy-paste logic across `link_checker.rs` and `site_crawler.rs`.** Shared HTTP
  helpers (`build_error_details`, `extract_domain`, the per-domain limiter tree, the
  status→category classifier) live in `src-tauri/src/services/http_shared.rs`.
- **Never duplicate `urlValidator`** — there is one copy in `src/shared/`, imported by
  the renderer. The Rust side has its own URL handling in `site_crawler.rs` (the wire
  types are shared, the validation logic is not duplicated across languages).
- **Pure helpers go in `renderer/src/utils/`, not inline.** Before writing `new Date(x)
  .toLocaleString()`, `getResultKey`, an error-message extractor, or a clipboard call,
  check `utils/format.ts`, `utils/results.ts`, `utils/errors.ts`, `utils/clipboard.ts`
  first. Add a new util rather than a third inline copy.
- **Never bulk-destructure `useAppStore()`** (`const { a, b, c } = useAppStore()`).
  This subscribes the component to *every* store change. Use per-field selectors:
  `const a = useAppStore(s => s.a)`.
- **Selectors and reducers are pure functions** and live in `renderer/src/selectors/`
  and `renderer/src/utils/results.ts` respectively — not inside the store file.

### SOLID — Single Responsibility per file

- **Services (`src-tauri/src/services/`) do I/O and domain logic, never UI.** They take
  a `CheckCallbacks` bundle (`on_progress`, `on_result`, `on_step_update`,
  `wait_for_resume`) and a shared `CancellationToken`.
- **The store holds state + actions only.** Derived data lives in `selectors/`; pure
  reducers live in `utils/results.ts`.
- **Components are presentational.** Workflow orchestration (starting checks, backend
  subscriptions, pause/resume/cancel) belongs in `hooks/`, not in a component.
- **Hooks own behavior, components own rendering.** If a component has a long
  `handleStart…` function or wires up several backend subscriptions, extract a hook.
- **God-components get split.** If a file exceeds ~300 lines or owns more than one
  distinct concern (filter bar + virtualized table + row rendering + footer), split it
  into sub-components and behavior hooks. See `ReportTable.tsx`'s split into
  `TableHeader`, `FilterBar`, `PageNodeRow`, `ResultRow`, `useExpandedGroups`, and
  `TopBar.tsx`'s split into `CrawlModePanel` + `CheckUrlsPanel`.

### KISS — Keep It Simple

- **Small named functions over long inline blocks.** A 200-line function is a smell;
  extract named steps until each reads as one idea.
- **Named constants over magic numbers.** `SCREENSHOT_TIMEOUT_MS`, `HIGHLIGHT_BORDER`,
  `MAX_CRAWL_PAGES` — not bare `15000`, `0xef4444ff`, `2000`. Put them at the top of
  the file (or in a shared config if used cross-file).
- **One source of truth for config.** If a value (e.g. the 15 000 ms screenshot timeout,
  or the 1280×800 window size) is used in two files, it is a shared constant — not two
  copies.
- **CSS custom properties for design tokens.** Colors, fonts, spacing live as
  `--color-*`, `--font-*`, `--btn-*` in `styles/global.css` `:root`. Reference them via
  `var(--…)` in CSS modules — never hardcode `#3b82f6` a dozen times.
- **Avoid `!important`.** If you need it to override a hover/state rule, the class
  specificity ordering is wrong — fix the ordering, don't fight it.

### YAGNI — You Aren't Gonna Need It

- **Delete unused code.** Dead exports, unreferenced IPC channels, no-op functions, and
  unused type fields accumulate. Before keeping a function "in case," grep for callers;
  if there are none, delete it (git remembers).
- **No speculative abstraction.** Don't add a generic interface, factory, or config
  layer for one caller. `Omit<T, never>` is a no-op type — just use `T`.
- **Keep the IPC channel list honest.** Every entry in the `Backend` interface
  must map to a registered `#[tauri::command]` (or a plugin call) and emit/listen
  on the matching event channel. Remove methods that have neither.
- **Don't keep "legacy/compat" shims.** If a function is commented as backward-
  compatible but has no caller, delete it.

---

## Conventions

### Naming
- **Files**: `snake_case.rs` for Rust modules, `camelCase.ts` for TS modules
  (`useExpandedGroups.ts`, `backend.ts`), `PascalCase.tsx` for React components
  (`TriStateCheckbox.tsx`).
- **Hooks**: `use*` and live in `hooks/`.
- **Selectors**: `select*` exported from `selectors/`.
- **Constants**: `UPPER_SNAKE_CASE` at module top (`OPERATION_TIMEOUT_MS`,
  `MAX_CRAWL_PAGES`).
- **CSS modules**: one `.module.css` per component, class names `camelCase`.

### File placement
| What | Where |
|---|---|
| Shared wire types (TS ↔ Rust) | `src/shared/types.ts` ↔ `src-tauri/src/types.rs` |
| Shared URL validation (renderer) | `src/shared/urlValidator.ts` |
| Backend domain logic / I/O | `src-tauri/src/services/` |
| Backend shared HTTP helpers | `src-tauri/src/services/http_shared.rs` |
| Renderer pure helpers | `src/renderer/src/utils/` |
| Renderer derived state | `src/renderer/src/selectors/` |
| React behavior | `src/renderer/src/hooks/` |
| React UI | `src/renderer/src/components/` |

### Icons
- **Use `lucide-react` exclusively.** Every icon comes from
  [lucide-react](https://lucide.dev) — no other icon library, no inline SVGs,
  no emoji-as-icon. This is the single source of truth for iconography.
- Import named icons directly: `import { Settings, Copy, Check } from 'lucide-react'`.
- Pass `size` (px) and `className` (CSS module class) — the same props every
  lucide icon accepts. Do not wrap icons in extra `<span>`s just for sizing;
  use the `className` + CSS.
- Before adding an icon, browse the [lucide icon set](https://lucide.dev/icons)
  for the closest semantic match. Prefer descriptive names (`TriangleAlert`
  over `Alert`, `FolderOpen` over `Folder`) when both exist.

### Design system (consistent by default)
- **Design tokens are the single source of truth.** Colors and fonts live as CSS custom
  properties in `styles/global.css` `:root` (`--color-*` for bg / text / border /
  accent / status / selected; `--font-*` for sans/mono). Always reference them via
  `var(--…)` — never hardcode `#3b82f6` or a font stack inline.
- **Tokenize any repeated value.** If spacing, radii, shadows, z-indexes, or a button
  recipe are needed in more than one place, add a token family (`--space-*`,
  `--radius-*`, `--btn-*`, …) to `:root` rather than copy-pasting magic numbers. Grow
  the system intentionally — a new token family is welcome; a third inline copy of the
  same value is not.
- **Build from a small set of recipes, not one-off styling.** Shared primitives (the
  `.btn` base class, input/select recipes, status colors) are defined once. Reuse them
  instead of re-declaring the recipe per component. A new component should look like the
  rest of the app, not invent its own button or panel style.
- **Consistent spacing, typography, and radii.** Use the token scale for all sizes so
  alignment and density stay uniform across screens. Don't eyeball margins — pick the
  nearest token rather than an arbitrary `7px`.
- **Semantic, not presentational, token names where it carries meaning.** Prefer tokens
  that describe role (`--color-broken`, `--color-ok`, `--color-border`) over raw hues,
  so themes stay coherent.
- **One `.module.css` per component.** Class names `camelCase`. Shared recipes use the
  base class + tokens rather than re-declaring the recipe 6 times.
- **No `!important`.** If you need it to override a hover/state rule, the class
  specificity ordering is wrong — fix the ordering, don't fight it. (Same note under
  §KISS applies.)
- **Stay on the rails.** When adding UI, audit existing components first and reuse
  their tokens, classes, and patterns. Inventing a divergent look is a smell — if the
  existing system doesn't fit, extend the system in `global.css`, don't fork it.

### TypeScript
- `strict: true` in all tsconfigs. No `any` without a comment.
- The `Backend` interface in `lib/backend.ts` is the backend contract — the
  `backend` object implements it (no cast; drift is a compile error). When
  changing the contract, update both the interface and the implementation.
- `lint` = `tsc --noEmit`. Run it after non-trivial renderer changes. For
  Rust, `cargo build` / `cargo test` from `src-tauri/`.

### Security
- The renderer has no Node access — all backend calls go through the `backend`
  object from `lib/backend.ts`, which maps to Tauri commands and plugins.
- Every command, plugin, and event permission must be explicitly allowed in
  `src-tauri/capabilities/default.json`. Don't add a capability without reason.
- CSP is set via a `<meta>` tag in `renderer/index.html`. Don't add
  `unsafe-eval` or loosen it without reason.

---

## Secrets hygiene

`.claude/settings.json` may contain environment configuration. **Never commit live API
tokens.** If you find a plaintext secret in a tracked file, surface it to the user (do
not commit a rotation yourself) and ensure the file pattern is in `.gitignore`.
