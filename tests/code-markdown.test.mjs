// The Markdown in READMEs, issues and comments is written by anyone with access (and by agents): it must never become markup or script.
// The renderer is compiled here as the app compiles it, and its element tree is checked for what a hostile text tries.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { build } from "esbuild";
import { ROOT } from "./helpers.mjs";

async function load() {
  const out = await build({ entryPoints: [path.join(ROOT, "code-app/src/markdown.jsx")], bundle: true, format: "esm", platform: "node", jsx: "automatic", jsxImportSource: "preact", write: false, logLevel: "silent" });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "code-md-")), "markdown.mjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  return import(pathToFileURL(file).href);
}

/** Every element in the tree, as { type, props }; components are rendered through. */
function walk(node, out = []) {
  if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return out;
  if (Array.isArray(node)) return node.forEach((n) => walk(n, out)), out;
  if (typeof node.type === "function") return walk(node.type(node.props), out);
  out.push({ type: node.type, props: node.props || {} });
  return walk(node.props?.children, out);
}
const texts = (node, out = []) => {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((n) => texts(n, out));
  else if (node && typeof node === "object") texts(typeof node.type === "function" ? node.type(node.props) : node.props?.children, out);
  return out;
};

test("markdown: raw HTML stays text, links are only http(s), mailto and relative, nothing carries a handler", async () => {
  const { Markdown } = await load();
  const hostile = [
    "<script>alert(1)</script>",
    '<img src=x onerror="alert(1)">',
    "[click](javascript:alert(1))",
    "[click](JaVaScRiPt:alert(1))",
    "[click](data:text/html;base64,PHNjcmlwdD4=)",
    "[click](vbscript:msgbox(1))",
    "![x](javascript:alert(1))",
    "<javascript:alert(1)>",
    '[x](https://ok.example "title" onmouseover="alert(1)")',
    "| a | <b onclick=x>b</b> |\n|---|---|\n| <iframe src=//evil> | c |",
    "```html\n<script>alert(1)</script>\n```",
    "- [ ] <svg onload=alert(1)>",
    "> <style>body{display:none}</style>",
  ].join("\n\n");
  const tree = walk(Markdown({ source: hostile }));
  const types = new Set(tree.map((e) => e.type));
  for (const bad of ["script", "img", "iframe", "svg", "style", "object", "embed", "form"]) assert.ok(!types.has(bad), `no <${bad}>`);
  for (const e of tree) {
    for (const k of Object.keys(e.props)) assert.ok(!/^on/i.test(k) && k !== "dangerouslySetInnerHTML" && k !== "style", `<${e.type}> has ${k}`);
    if (e.props.href !== undefined) assert.match(e.props.href, /^(https?:\/\/|mailto:|\/|#|\.{0,2}\/|[A-Za-z0-9._-]+(\/|$))/, `href ${e.props.href}`);
    if (e.props.href) assert.ok(!/^\s*(javascript|data|vbscript):/i.test(e.props.href), e.props.href);
  }
  // The text is still all there, as text.
  const all = texts(Markdown({ source: hostile })).join("");
  assert.ok(all.includes("<script>alert(1)</script>"));
  assert.ok(all.includes("onerror"));
});

test("markdown: ordinary links and external links get safe attributes", async () => {
  const { Markdown } = await load();
  const tree = walk(Markdown({ source: "[docs](docs/x.md) [site](https://kanasaka.com) [mail](mailto:a@b.c) <https://example.com>" }));
  const links = tree.filter((e) => e.type === "a");
  assert.deepEqual(links.map((l) => l.props.href), ["docs/x.md", "https://kanasaka.com", "mailto:a@b.c", "https://example.com"]);
  for (const l of links.filter((x) => x.props.href.startsWith("https://"))) assert.deepEqual([l.props.target, l.props.rel], ["_blank", "noopener noreferrer nofollow"]);
});
