/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { pdfjsAssets } from './vite-pdfjs-assets.ts';

// What pdf.js reads that is worth installing: without a character map CJK text does not show.
// These are the Unicode ones and the common Shift-JIS, GBK, Big5 and KSC ones; the rest, and
// the fonts left out, are kept once first asked for.
const CMAPS =
  'Uni{JIS,JIS2004,GB,CNS,KS}-{UCS2,UTF16}-*,Adobe-*-UCS2,90ms*,GBK*,ETen*,B5pc-*,KSCms-*,KSC-EUC-*';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    pdfjsAssets(),
    VitePWA({
      // A new version waits for the next launch, so nothing reloads mid-task.
      registerType: 'prompt',
      // Registered from main.tsx, so native builds can skip it.
      injectRegister: false,
      manifest: {
        name: 'Notepad',
        short_name: 'Notepad',
        display: 'standalone',
        theme_color: '#000000',
        background_color: '#000000',
        start_url: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: [
          '**/*.{js,css,html,svg,png,ico,woff2,wasm,icc}',
          `pdfjs/*/cmaps/{${CMAPS}}.bcmap`,
          // pdf.js takes the other standard fonts from the device.
          'pdfjs/*/standard_fonts/Foxit{Symbol,Dingbats}.pfb',
        ],
        // The path holds the version, so what is cached never goes stale.
        runtimeCaching: [
          { urlPattern: /\/pdfjs\//, handler: 'CacheFirst', options: { cacheName: 'pdfjs' } },
        ],
        // Lazy tool chunks must be precached to work offline.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: '/index.html',
      },
    }),
  ],
  // The image worker loads its encoders on demand, which needs an ES module worker.
  worker: { format: 'es' },
  // Pre-bundling in dev would lose the path each codec takes to its .wasm file.
  optimizeDeps: { exclude: ['@jsquash/avif', '@jsquash/webp'] },
  test: {
    environment: 'jsdom',
    // The randomized tests are slow when every file runs at once, more so on CI.
    testTimeout: 30_000,
  },
});
