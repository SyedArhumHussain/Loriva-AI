import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// In development the FastAPI backend runs on :8787 (see ../server.py); Vite proxies /api to it.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Live (livekit-client) and Home (recharts) are lazy-loaded route chunks, so their size never
  // blocks first paint; raise the warning threshold above them instead of splitting vendor code.
  build: { chunkSizeWarningLimit: 700 },
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false } },
  },
})
