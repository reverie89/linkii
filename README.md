# Linkii

[![License: GPL](https://img.shields.io/badge/license-%20%20GNU%20GPLv3%20-blue.svg)](LICENSE)
[![Node 26](https://img.shields.io/badge/Node-26-blue.svg)](https://nodejs.org)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-blue.svg)](https://tauri.app)
[![Rust](https://img.shields.io/badge/Rust-stable-orange.svg)](https://www.rust-lang.org)

**Linkii** is a Tauri desktop app for bulk-checking websites for broken
links, with screenshot capture and CSV export. Users paste URLs, the app checks
hundreds of links concurrently with smart rate limiting, auto-captures
screenshots of broken pages, and exports a CSV report. A site-crawler mode
discovers and checks every link on a website.

![Linkii demo](./demo.gif)

---

## Features

- **Concurrent checking** — hundreds of links at once (10 global, 2 per domain) with smart rate limiting.
- **Live progress** — real-time results stream in as each URL is checked.
- **Result classification** — **OK** (2xx / successful redirect), **WARNING** (401/403/429 blocked), **BROKEN** (404/5xx/timeout/DNS).
- **Auto-screenshot broken pages** — via the platform webview (WebView2 on Windows); no bundled browser.
- **Site crawler** — discovers and checks every link on a website (sitemap + page crawl, up to 2000 pages).
- **Filter, search & tri-state review** — filter by URL text or status category; tri-state checkboxes track which links you've reviewed (group rows select all children).
- **Image lightbox** — full-screen screenshot viewer (`react-zoom-pan-pinch`) with zoom-in/out/reset and a live percentage readout.
- **CSV export** — detailed results with status code, response time, error category, suggested action, and screenshot file.
- **Persistent preferences** — UI expansion and result ordering survive restarts.

---

## Quick Start

Pre-built binaries are on the [Releases page](https://github.com/reverie89/linkii/releases).
To run from source:

```bash
git clone https://github.com/reverie89/linkii.git
cd linkii
npm install
npm run dev          # full app (Rust backend + renderer + window); HMR
# npm run dev:web   # renderer-only iteration (faster, no Rust rebuild)
```

---

## How to Use

### Step 1: Choose a mode

The app offers two modes (**Check Website** is the default):

- **Check Website** *(default)* — enter a domain; the app discovers (sitemap + page crawl) and checks every link on the site (up to 2000 pages).
- **Check URLs** — type or paste URLs (one per line or comma-separated); each pasted page is fetched and its `<a href>` links are checked, with the source page recorded so the screenshot can annotate where a broken link lives.

Bare domains (`example.com`) are normalised to `https://example.com/` and deduped against the existing list.

### Step 2: Check links

Click **Start Crawl** / **Check Links**. Results stream in live; broken links are screenshotted automatically. During a run, **Pause**/**Cancel** appear (or press `Esc` to cancel).

### Result status colors

| Color | Category | Meaning |
|---|---|---|
| Green | OK | 2xx response, or redirect that resolves to 2xx |
| Yellow | Warning | 401/403/429 — access blocked, may work for authenticated users |
| Red | Broken | 404/410, 5xx, timeout, DNS failure, redirect loop, invalid URL |

Use the search box to filter by URL text, or the filter buttons to view only
Broken, Warning, or OK results. Click any broken/warning row's **View** button
to open its full-screen screenshot (with zoom controls).

### Step 3: Export

Click **Export** to save a CSV. The columns are:

- **S/N** — sequential number per result
- **Crawl Depth** — ancestor-page count from the crawl root (0 for roots/orphans)
- **Crawl Path** — root→parent breadcrumb, ` › `-separated, exclusive of the checked URL
- **Checked URL** — the actual link checked
- **Status Code** — HTTP status code received
- **Category** — classification (OK, Warning, Broken)
- **Response Time (ms)** — time to first response
- **Response Status Code** — specific error message
- **Suggested Action** — recommended next steps
- **Target Element HTML** — HTML of the `<a>` element (when located)
- **Screenshot File** — screenshot filename (if available)
- **Checked At** — check timestamp

---

## Requirements

- **Node ≥ 26** (per `package.json` `engines`)
- **Rust** (stable) via [rustup](https://rustup.rs)
- **Windows**: Visual Studio C++ Build Tools (MSVC + Windows SDK). On an ARM64
  host, run cargo via a shell that has loaded `vcvarsarm64.bat` — the repo's
  `scripts/cargo-vcvars.bat` wrapper does this.

---

## Development

| Command | Description |
|---|---|
| `npm run dev` | tauri dev — full app (Rust + renderer + window), HMR |
| `npm run dev:web` | vite dev server — renderer only |
| `npm run build` | production installer (NSIS on Windows) |
| `npm run build:web` | renderer → `dist/` (compile only) |
| `npm test` | vitest unit tests (renderer) |
| `npm run test:watch` | vitest in watch mode |
| `npm run lint` | TypeScript type-check (`tsc --noEmit`) |
| `cargo test` | Rust unit tests (from `src-tauri/`) |

Renderer changes hot-reload; Rust changes rebuild and restart. `lint` is a
type-check (no ESLint configured), so convention discipline matters more than
usual — see [`AGENTS.md`](AGENTS.md).

---

## Build

```bash
npm run build         # → NSIS installer on Windows (src-tauri/target/.../bundle/nsis/)
npm run build:web     # renderer → dist/ (compile only, no installer)
```

`npm run build` runs `tauri build --bundles nsis`. Per-OS prerequisites and the
target architecture matrix (x86_64 + arm64 on Windows) live in
[`AGENTS.md`](AGENTS.md).

---

## Architecture

Two layers with a shared contract: a **Rust backend** (`src-tauri/`) and a
**React renderer** (`src/renderer/`), connected by Tauri commands + events. The
shared TS types mirror the Rust serde structs so the wire format matches
byte-for-byte. Full details in [`AGENTS.md`](AGENTS.md).

```text
src/
  renderer/    React UI (the only code with DOM access)
    src/
      lib/backend.ts    Tauri-backed impl of the backend contract
      components/       TopBar, CrawlModePanel, CheckUrlsPanel, ReportTable,
                        TableHeader, FilterBar, PageNodeRow, ResultRow,
                        DetailsModal, PreferencesModal, OperationControls,
                        TriStateCheckbox, StatusBadge, Spinner, ErrorBoundary
      hooks/            useLinkChecker, useExport, useExpandedGroups,
                        useDismissOnEscape, useImageZoom, useScreenshot
      store/            Zustand store (state + actions only)
      selectors/        derived store selectors (pure functions)
      utils/            format, results, errors, progress, clipboard, htmlUtils,
                        resultTree, url
      styles/global.css :root design tokens (colors, fonts, spacing, recipes)
  shared/      Types imported by the renderer and mirrored in Rust (src-tauri/src/types.rs)
    types.ts            ErrorCategory, LinkCheckResult, ProgressUpdate, StepUpdate
    urlValidator.ts     validateUrl / processUrls
src-tauri/    Rust backend (see AGENTS.md §Architecture for the full tree)
```

**Stack:** Tauri 2 (Rust backend + WebView2 frontend) · React 19 + TypeScript ·
Zustand · `governor` + `tokio` (request throttling) · `reqwest` (HTTP checking) ·
`@tanstack/react-virtual` (virtualized results table) · `lucide-react` icons ·
platform webview for screenshot capture (WebView2 `CapturePreview` on Windows;
other platforms return an honest "not implemented" error — the engine is
isolated behind a trait so a native impl can slot in).

### Code conventions

The codebase follows **KISS · DRY · SOLID · YAGNI**. The full ruleset — including
file-placement guidance, the shared-helper policy, design-token usage, the
backend contract, and icon usage — lives in [`AGENTS.md`](AGENTS.md). Read it
before contributing.

---

## License

This project is licensed under the GNU General Public License v3.0 (`GPL-3.0-only`). See [LICENSE](LICENSE).
