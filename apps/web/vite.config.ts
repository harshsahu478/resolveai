import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// ARCHITECTURE §6.3, topology A: the browser talks to ONE origin, and `/api/*` is forwarded to the
// API. In production a Cloudflare Pages Function does the forwarding (a pre-deploy gate, see
// CLAUDE.md); in development this proxy does. The session cookies are `__Host-` cookies set by the
// API, so they belong to the dev origin and no CORS is needed. The proxy passes the browser's
// `Origin` header through unchanged, which is what the API's CSRF check compares with WEB_ORIGIN
// (it must be exactly http://localhost:5173).
//
// The target is the API's default port. `API_PROXY_TARGET` overrides it for one run; it is not
// read from any .env file and never reaches browser code.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:3000'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true, // WEB_ORIGIN is fixed: fail loudly instead of moving to another port
    proxy: {
      '/api': { target: apiTarget },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
})
