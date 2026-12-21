// Vite in multi-page mode: every page is its own HTML file (see PAGES.md).
// No router and no framework: the browser navigates between files.
import { resolve } from "node:path";
import { defineConfig } from "vite";

const pages = ["index", "login", "trips", "trip", "upload", "account", "404"];

export default defineConfig({
  build: {
    rollupOptions: {
      input: Object.fromEntries(pages.map((p) => [p, resolve(import.meta.dirname, `${p}.html`)])),
    },
    // Fingerprinted file names (app.3f9c1.js) let CloudFront cache assets for
    // a year: a new build has new names, so users never get stale code.
    assetsDir: "assets",
    // three.js (the globe) is one ~580 KB chunk, loaded lazily and only on
    // the two pages that show the globe. Warn only above that.
    chunkSizeWarningLimit: 600,
  },
  test: {
    environment: "jsdom",
  },
});
