import { crx } from '@crxjs/vite-plugin';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import { licenseNoticesPlugin } from './scripts/license-notices.ts';
import manifest from './src/manifest.ts';

export default defineConfig({
  plugins: [
    preact(),
    crx({ manifest }),
    // CRXJS writes the small loader that starts each content script.
    licenseNoticesPlugin(import.meta.dirname, ['@crxjs/vite-plugin']),
  ],
  build: {
    target: 'chrome120',
    // Every supported Chrome can preload modules by itself.
    modulePreload: { polyfill: false },
    rollupOptions: {
      // Pages that the manifest does not reference directly.
      input: {
        offscreen: 'src/offscreen/offscreen.html',
        export: 'src/ui/export-page/index.html',
        messages: 'src/ui/messages/index.html',
        search: 'src/ui/search/index.html',
        takeout: 'src/ui/takeout/index.html',
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    hmr: { port: 5173 },
  },
});
