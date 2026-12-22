import { build } from "esbuild";
await build({
  entryPoints: ["src/server/index.ts"], outfile: "dist/server/index.js", bundle: true, platform: "node", target: "node22", format: "esm",
  sourcemap: "linked", legalComments: "none", logLevel: "warning",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
