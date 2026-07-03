// Shared wire types between the Rust backend and the TS renderer.
// Mirrored field-for-field by src-tauri/src/types.rs (camelCase serde).

export enum ErrorCategory {
  OK            = 'OK',           // 2xx — link works
  REDIRECT      = 'REDIRECT',     // 3xx followed to 2xx final — link works
  NOT_FOUND     = 'NOT_FOUND',    // 404, 410 — BROKEN
  SERVER_ERROR  = 'SERVER_ERROR', // 5xx — BROKEN
  NETWORK_ERROR = 'NETWORK_ERROR',// DNS failure, connection refused, SSL error — BROKEN
  TIMEOUT       = 'TIMEOUT',      // no response within timeout — BROKEN
  REDIRECT_LOOP = 'REDIRECT_LOOP',// too many redirects — BROKEN
  BLOCKED       = 'BLOCKED',      // 401, 403, 429 — WARNING (protected, not broken)
  INVALID_URL   = 'INVALID_URL',  // malformed URL — BROKEN
}

export enum LinkCheckStep {
  STARTED = 'STARTED',
  HTTP_REQUEST = 'HTTP_REQUEST',
  HTTP_COMPLETE = 'HTTP_COMPLETE',
  SCREENSHOT_START = 'SCREENSHOT_START',
  SCREENSHOT_COMPLETE = 'SCREENSHOT_COMPLETE',
  COMPLETE = 'COMPLETE',
}

/**
 * The kind of page element that references a checked URL. Distinguishes a
 * broken `<a>` from a broken `<img>`, `<script>`, stylesheet `<link>`, etc.
 * Absent (`undefined`) means an anchor — the legacy default before non-anchor
 * resource checking existed. Mirrors `ElementType` in `src-tauri/src/types.rs`.
 */
export enum ElementType {
  ANCHOR     = 'ANCHOR',      // <a href> / <area href>
  IMAGE      = 'IMAGE',       // <img>, <picture>, <source> (incl. srcset)
  MEDIA      = 'MEDIA',       // <video> / <audio>
  SCRIPT     = 'SCRIPT',      // <script src>
  STYLESHEET = 'STYLESHEET',  // <link rel="stylesheet" href>
  IFRAME     = 'IFRAME',      // <iframe src>
  EMBED      = 'EMBED',       // <embed src> / <object data>
}

export interface ErrorDetails {
  specificError: string;    // e.g. "404 Not Found", "ECONNREFUSED", "ERR_CERT_AUTHORITY_INVALID"
  description: string;      // human-readable explanation
  suggestedAction: string;  // e.g. "Update or remove this link"
  isRetryable: boolean;
}

export interface LinkCheckResult {
  sn?: number;               // sequential result number, assigned by the Rust backend
  url: string;
  finalUrl?: string;         // resolved URL after following redirects
  status: number | null;     // HTTP status code; null for network errors
  statusText: string;
  responseTime: number | null; // ms; null for network errors
  errorCategory: ErrorCategory;
  errorDetails: ErrorDetails;
  screenshotPath?: string;            // set only for broken links
  screenshotAnnotationError?: string; // set when annotation drawing failed
  screenshotCaptureError?: string;    // set when screenshot capture fails completely
  targetElementHtml?: string;         // HTML code of the target element for display
  elementType?: ElementType;          // kind of element referencing the URL (absent ⇒ anchor)
  checkedAt: string;         // ISO 8601 timestamp
  foundOnPage?: string;      // set in crawl mode: the page where this link was discovered
  sourceSitemap?: string;    // set in crawl mode: the sitemap this URL was listed in (when no HTML referrer)
  currentStep?: LinkCheckStep; // current step in the checking process
}

export interface ProgressUpdate {
  checked: number;
  total: number;
  brokenCount: number;
  warningCount: number;
  currentUrl: string;
  // Crawl mode extras (undefined in check mode)
  pagesCrawled?: number;
}

export interface StepUpdate {
  url: string;
  checkedAt?: string;
  foundOnPage?: string;
  sourceSitemap?: string;
  sn?: number;
  step: LinkCheckStep;
  responseTime?: number;
  status?: number;
  statusText?: string;
  errorCategory?: ErrorCategory;
  errorDetails?: ErrorDetails;
  screenshotPath?: string;
  screenshotAnnotationError?: string;
  screenshotCaptureError?: string;
  targetElementHtml?: string;
  elementType?: ElementType;
}

/**
 * Outcome of a per-item screenshot retry (`retry_screenshot` command).
 * Returned synchronously (not streamed) so the renderer can replace the row's
 * screenshot fields wholesale, clearing a stale `screenshotCaptureError`.
 *
 * Exactly one of `screenshotPath` (success) / `screenshotCaptureError`
 * (failure) is set. The field set mirrors `LinkCheckResult`'s screenshot slice.
 * Mirrors `ScreenshotRetryResult` in `src-tauri/src/types.rs`.
 */
export interface ScreenshotRetryResult {
  screenshotPath?: string;
  screenshotAnnotationError?: string;
  screenshotCaptureError?: string;
  targetElementHtml?: string;
  elementType?: ElementType;
}

/**
 * Payload of the `export-status` event. Emitted as a single object; the
 * renderer's `onExportStatus` adapter splits it back into two callback args.
 * Mirrors `ExportStatus` / `ExportStatusKind` in `src-tauri/src/types.rs`.
 */
export type ExportStatusKind = 'completed' | 'canceled' | 'error'

export interface ExportStatus {
  status: ExportStatusKind;
  message?: string;
}

const BROKEN_CATEGORIES = new Set<ErrorCategory>([
  ErrorCategory.NOT_FOUND,
  ErrorCategory.SERVER_ERROR,
  ErrorCategory.NETWORK_ERROR,
  ErrorCategory.TIMEOUT,
  ErrorCategory.REDIRECT_LOOP,
  ErrorCategory.INVALID_URL,
])

const WARNING_CATEGORIES = new Set<ErrorCategory>([
  ErrorCategory.BLOCKED,
])

export function isBroken(category: ErrorCategory): boolean {
  return BROKEN_CATEGORIES.has(category)
}

export function isWarning(category: ErrorCategory): boolean {
  return WARNING_CATEGORIES.has(category)
}
