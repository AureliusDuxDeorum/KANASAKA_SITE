// Builds the Code app (code-app/src) into assets/code/app.js: one minified ES module, Preact included, no source maps published.
// Run after changing code-app/:  node scripts/build-code.mjs   (then npm run prerender, which stamps ?v= on the new file)
import { build } from "esbuild";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
await build({
  entryPoints: [path.join(root, "code-app/src/main.jsx")],
  outfile: path.join(root, "assets/code/app.js"),
  bundle: true,
  format: "esm",
  minify: true,
  target: ["es2020"],
  jsx: "automatic",
  jsxImportSource: "preact",
  legalComments: "eof",
  logLevel: "warning",
});
console.log("assets/code/app.js built.");
