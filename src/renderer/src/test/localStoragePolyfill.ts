/**
 * Test-only Web Storage polyfill.
 *
 * vitest's happy-dom integration exposes a `localStorage` global whose
 * prototype methods (getItem/setItem/clear/…) are not wired, so any code that
 * touches localStorage throws. Since the app now persists user preferences via
 * zustand `persist`, the store reads localStorage at import time — so a broken
 * shim would fail every store-importing test, not just preference tests.
 *
 * This installs a minimal in-memory Storage on `window`/`globalThis` before any
 * test module loads. It is test-environment only; production runs in a real
 * WebView2 with a native localStorage.
 */

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  clear(): void
  key(index: number): string | null
  readonly length: number
}

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>()
  return {
    getItem: (key) => (store.has(key) ? store.get(key)! : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
    removeItem: (key) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    key: (index) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size
    },
  }
}

function install() {
  const g = globalThis as Record<string, unknown>
  // Only install if the existing one is missing the Storage methods.
  const needsPolyfill = (): boolean => {
    const existing = g.localStorage as Partial<StorageLike> | undefined
    return !existing || typeof existing.setItem !== 'function'
  }
  if (needsPolyfill()) {
    const storage = createMemoryStorage()
    g.localStorage = storage
    const w = g.window as Record<string, unknown> | undefined
    if (w) w.localStorage = storage
  }
}

install()
