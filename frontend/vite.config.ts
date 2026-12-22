import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { createLogger, defineConfig } from 'vite';
import { desktopFrontend } from './desktop-frontend-plugin';
import { thirdPartyLicenses } from './licenses-plugin';

// Development only: the installed daemon serves the built UI itself on 127.0.0.1:4545, so `pnpm dev` keeps to
// 4555 and 4556 and both run at once.
const backend = 'http://127.0.0.1:4556';

// A tab that closes or reloads while the dev proxy writes to its WebSocket leaves the write with nowhere to go. That is
// the browser leaving, not a fault, so the dev server does not log it; every other proxy error still is. A build keeps
// Vite's own logger, so `--logLevel` still applies.
const GONE = new Set(['EPIPE', 'ECONNRESET']);
const logger = createLogger();
const logError = logger.error.bind(logger);
logger.error = (message, options) => {
  const code = (options?.error as NodeJS.ErrnoException | null | undefined)?.code;
  if (message.includes('ws proxy') && code !== undefined && GONE.has(code)) return;
  logError(message, options);
};

/** The version this page is built as, which `scripts/package.mjs` sets as the daemon's; the version notice compares the two. */
const version = process.env.OPS_CONSOLE_VERSION?.trim() || 'dev';

export default defineConfig(({ command }) => ({
  plugins: [react(), tailwindcss(), desktopFrontend(), thirdPartyLicenses()],
  define: { __PAGE_VERSION__: JSON.stringify(version) },
  ...(command === 'serve' ? { customLogger: logger } : {}),
  build: {
    // Mermaid's layout and Graphviz are over a megabyte each; they load only when a diagram is drawn (`viewer/draw.ts`).
    chunkSizeWarningLimit: 1600,
    rolldownOptions: {
      output: {
        // Libraries change less often than the app, so each keeps its own file and the browser keeps it cached across
        // updates. xterm stays out: only the pages with a terminal load it.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
            { name: 'router', test: /node_modules[\\/](react-router|react-router-dom)[\\/]/, priority: 20 },
            { name: 'query', test: /node_modules[\\/]@tanstack[\\/]/, priority: 20 },
            { name: 'zod', test: /node_modules[\\/]zod[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 4555,
    strictPort: true,
    proxy: {
      '/api': backend,
      '/ws': { target: backend, ws: true },
      '/terminals': { target: backend, ws: true },
      '/browser': { target: backend, ws: true },
      '/preview-tunnel': { target: backend, ws: true },
      '/processes': { target: backend, ws: true },
    },
  },
}));
