import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/** Every browser that can run this app reads woff2, so the older copies of each font are dead weight. */
const woff2Only: Plugin = {
  name: "woff2-only", enforce: "pre",
  transform: (code, id) => (id.includes("@fontsource") ? { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\((['"])woff\1\)/g, ""), map: null } : null),
};
/** A single file has no neighbours to link to. */
const noLinks: Plugin = { name: "no-links", transformIndexHtml: { order: "pre", handler: (html) => html.replace(/^\s*<link rel="(?:icon|apple-touch-icon|manifest)".*\n/gm, "") } };

/** LEEWAY_SINGLE builds one self-contained HTML file; otherwise the normal web app. */
const single = !!process.env.LEEWAY_SINGLE;

export default defineConfig({
  plugins: [react(), woff2Only, ...(single ? [noLinks, viteSingleFile({ removeViteModuleLoader: true })] : [])],
  define: { __SINGLE__: JSON.stringify(single) },
  publicDir: single ? false : "src/web/public",
  build: {
    outDir: single ? "dist-single" : "dist/web", emptyOutDir: true, target: "es2022",
    ...(single ? { assetsInlineLimit: 1e8 } : {}),
  },
  server: { proxy: { "/api": "http://127.0.0.1:4321", "/feed": "http://127.0.0.1:4321" } },
});
