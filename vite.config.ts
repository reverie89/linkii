import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Renderer Vite config. The renderer root is src/renderer (where index.html
// lives). Build output goes to <repo>/dist, which tauri.conf.json consumes as
// frontendDist ("../dist").
export default defineConfig({
  // index.html is at src/renderer/index.html and references /src/main.tsx,
  // so the renderer source tree must be the Vite root.
  root: resolve('src/renderer'),
  plugins: [react()],
  // Don't clear the terminal — `tauri dev` owns the console output.
  clearScreen: false,
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
    },
  },
  server: {
    // Tauri expects the dev server on this port; tauri.conf.json devUrl matches.
    port: 5173,
    strictPort: true,
    host: 'localhost',
  },
  build: {
    // Relative to `root` (src/renderer) -> repo-root/dist.
    outDir: resolve('dist'),
    emptyOutDir: true,
    target: 'es2020',
  },
})
