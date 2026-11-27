import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    /*
     * An installable app that works offline.
     *
     * Everything the app needs is already on the device once it has loaded —
     * there is no server — so the service worker caches all of it, the 1.7MB
     * engine included, and analysis, coaching and puzzles then work with no
     * connection at all. Importing from Lichess or Chess.com is the one thing
     * that needs the network, and those requests are never cached.
     *
     * Updates wait to be accepted ('prompt') rather than reloading the page on
     * their own: a reload in the middle of a twenty-game analysis would throw
     * away the game in progress.
     */
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Chess Coach',
        short_name: 'Chess Coach',
        description: 'Analyses your games on your own device, finds the habits costing you, and trains them.',
        id: './',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'any',
        background_color: '#161512',
        theme_color: '#161512',
        categories: ['games', 'education'],
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,wasm,png,svg,webmanifest,txt}', '**/nunito-latin-wght-normal-*.woff2'],
        // The engine's WASM is 1.7MB; the default cap is 2MB, which is too close.
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // One page, hash-routed: every navigation is index.html.
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  base: './',
  server: { port: 5188, strictPort: true },
  // The engine files in public/engine are pre-built WASM artifacts; never transform them.
  assetsInclude: ['**/*.wasm'],
});
