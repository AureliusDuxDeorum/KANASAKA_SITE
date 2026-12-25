// The Code app's frame (KS_D repo platform, docs/plans/2026-12-23-ksd-repos-web.md, Phase 1): signed in only, every /code/ address gets the
// pre-rendered shell, the routes are the plan's, the source folder is never published, and the site links to it.
import assert from "node:assert/strict";
import fs from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import { onRequest as codeDoor } from "../functions/code/[[path]].js";
import { isBlockedPath } from "../functions/_middleware.js";
import { match } from "../code-app/src/router.js";
import { insertUser, makeEnv, req, sessionCookieFor, ROOT } from "./helpers.mjs";

function envWithShell() {
  const served = [];
  const env = makeEnv({
    ASSETS: {
      async fetch(request) {
        served.push(new URL(request.url).pathname);
        return new Response("<!doctype html><title>Code | KANASAKA</title><div id=\"code-app\"></div>", { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
      },
    },
  });
  return { env, served };
}

test("code: a signed-out visitor is sent to the login page and back to the same address, and gets no page", async () => {
  const { env, served } = envWithShell();
  const res = await codeDoor({ request: req("/code/studio/site/issues?state=open"), env });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("Location"), "/login/?next=" + encodeURIComponent("/code/studio/site/issues?state=open"));
  assert.equal(served.length, 0, "the shell is never fetched for a signed-out visitor");
});

test("code: a signed-in visitor gets the shell for every /code/ address, never cached and never indexed", async () => {
  const { env, served } = envWithShell();
  const user = await insertUser(env, {});
  const cookie = await sessionCookieFor(env, user.id);
  for (const p of ["/code/", "/code/repos", "/code/me/site/pulls", "/code/design"]) {
    const res = await codeDoor({ request: req(p, { headers: { Cookie: cookie } }), env });
    assert.equal(res.status, 200, p);
    assert.match(await res.text(), /id="code-app"/);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex");
  }
  assert.deepEqual([...new Set(served)], ["/code/"]);
  assert.equal((await codeDoor({ request: req("/code/", { method: "POST", headers: { Cookie: cookie }, body: {} }), env })).status, 405);
});

test("code: the routes are the plan's", () => {
  assert.deepEqual(match("/code"), { name: "home", params: {} });
  assert.deepEqual(match("/code/"), { name: "home", params: {} });
  for (const [p, n] of [["/code/inbox", "inbox"], ["/code/issues", "issues"], ["/code/pulls", "pulls"], ["/code/repos", "repos"], ["/code/new", "new"], ["/code/search", "search"], ["/code/settings", "settings"], ["/code/design", "design"], ["/code/organizations/new", "org-new"]]) {
    assert.equal(match(p).name, n, p);
  }
  assert.deepEqual(match("/code/studio"), { name: "owner", params: { owner: "studio" } });
  assert.deepEqual(match("/code/studio/site"), { name: "repo", params: { owner: "studio", repo: "site", section: "overview", rest: [] } });
  assert.deepEqual(match("/code/studio/site/code/src/main.ts").params.rest, ["src", "main.ts"]);
  for (const s of ["overview", "code", "issues", "pulls", "discussions", "agents", "actions", "projects", "wiki", "security", "insights", "settings", "inbox"]) assert.equal(match(`/code/a/b/${s}`).params.section, s);
  assert.equal(match("/code/a/b/nonsense").name, "notfound");
  for (const [p, n] of [["/code/stars", "stars"], ["/code/gists", "gists"], ["/code/projects", "projects"], ["/code/organizations", "organizations"]]) assert.equal(match(p).name, n, p);
  assert.deepEqual(match("/code/gists/0123456789abcdef0123").params, { id: "0123456789abcdef0123" });
  assert.deepEqual(match("/code/gists/new").params, { view: "new" });
});

test("code: the app's source is never published, and its pages are not in the sitemap", () => {
  assert.equal(isBlockedPath("/code-app/src/main.jsx"), true);
  assert.equal(isBlockedPath("/CODE-APP/src/lib.js"), true);
  assert.equal(isBlockedPath("/code/"), false);
  const routes = JSON.parse(fs.readFileSync(path.join(ROOT, "_routes.json"), "utf8")).include;
  for (const r of ["/code", "/code/*", "/code-app/*"]) assert.ok(routes.includes(r), r);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8"), /kanasaka\.com\/code\//);
});

test("code: the site links to it from the nav, the header bar and the menu's quick links", () => {
  const shell = fs.readFileSync(path.join(ROOT, "assets/js/shell.js"), "utf8");
  assert.match(shell, /\{ label: "Code", href: "\/code\/" \}/);
  // The header: the site's entries everywhere but Code, where Code's own take their place (and + New stands for Download).
  globalThis.window = globalThis.window || {};
  new Function("window", shell)(globalThis.window);
  const site = globalThis.window.KanasakaShell.renderHeader({ path: "/products/" });
  const code = globalThis.window.KanasakaShell.renderHeader({ path: "/code/acme/site" });
  assert.match(site, /<a class="hdr-site-2" href="\/code\/">Code<\/a>/);
  assert.match(site, /href="\/downloads\/">Download</);
  for (const label of ["Home", "Inbox", "Issues", "Pull requests", "Repositories"]) assert.ok(code.includes(`>${label}</a>`), label);
  assert.match(code, /header-cta--new[^>]*href="\/code\/new"/);
  const bar = code.slice(code.indexOf('class="header-actions"'));
  assert.ok(!bar.includes(">Download<") && !bar.includes(">Products<"));
  const page = fs.readFileSync(path.join(ROOT, "code/index.html"), "utf8");
  assert.match(page, /<meta name="robots" content="noindex">/);
  assert.match(page, /class="site-header site-header--code/);
  assert.match(page, /\/assets\/css\/code\.css\?v=[a-f0-9]{8}/);
  assert.match(page, /<script type="module" src="\/assets\/code\/app\.js\?v=[a-f0-9]{8}"><\/script>/);
});

test("code: the stylesheet uses only the site's type, tracking and radius tokens", () => {
  const css = fs.readFileSync(path.join(ROOT, "assets/css/code.css"), "utf8");
  for (const m of css.matchAll(/font-size:\s*([^;]+);/g)) assert.match(m[1], /^var\(--text-/, m[0]);
  for (const m of css.matchAll(/letter-spacing:\s*([^;]+);/g)) assert.match(m[1], /^var\(--tracking-/, m[0]);
  for (const m of css.matchAll(/border-radius:\s*([^;]+);/g)) assert.match(m[1], /^var\(--radius\)$/, m[0]);
  assert.doesNotMatch(css, /box-shadow:\s*(?!none)/, "no shadows");
});

test("code: organization settings, Code settings sections, and owner pages have their own routes", () => {
  assert.deepEqual(match("/code/organizations/studio"), { name: "org-settings", params: { org: "studio", section: "general" } });
  assert.deepEqual(match("/code/organizations/studio/access"), { name: "org-settings", params: { org: "studio", section: "access" } });
  assert.deepEqual(match("/code/settings/tokens"), { name: "settings", params: { section: "tokens" } });
  assert.deepEqual(match("/code/studio"), { name: "owner", params: { owner: "studio" } });
});

test("code: Code's own paths can never be an account id or an organization name", async () => {
  const { validateAccountId } = await import("../functions/lib/account-id.js");
  for (const n of ["code", "me", "inbox", "issues", "pulls", "repos", "new", "search", "settings", "design", "organizations", "git"]) {
    assert.equal(validateAccountId(n).ok, false, n);
  }
  assert.equal(validateAccountId("studio").ok, true);
});

test("code: website integration -- the old Repos page leads into Code, Account Settings links to Code settings, the site imports nothing of the app", () => {
  const rules = fs.readFileSync(path.join(ROOT, "_redirects"), "utf8").split("\n").map((l) => l.trim().split(/\s+/)).filter((r) => r.length >= 2 && !r[0].startsWith("#"));
  for (const from of ["/repos", "/repos/", "/repos/*"]) assert.ok(rules.some(([f, to, code]) => f === from && to === "/code/repos" && code === "301"), from);
  assert.ok(!fs.existsSync(path.join(ROOT, "repos/index.html")), "the old page is gone");
  const settings = fs.readFileSync(path.join(ROOT, "account/settings/index.html"), "utf8");
  assert.match(settings, /<a [^>]*class="settings-nav-item"[^>]*href="\/code\/settings"|<a [^>]*href="\/code\/settings"[^>]*class="settings-nav-item"/);
  // One-way dependency: nothing outside the app's own files reaches into it.
  const outside = execSync("git ls-files -- '*.js' '*.mjs' '*.html'", { cwd: ROOT, encoding: "utf8" }).split("\n").filter((f) => f && !f.startsWith("code-app/") && !f.startsWith("tests/") && !f.startsWith("scripts/") && f !== "code/index.html" && !f.startsWith("assets/code/"));
  const uses = /(?:from\s+|import\(\s*|require\(\s*|src=)["'][^"']*(?:code-app\/|assets\/code\/)/;
  for (const f of outside) assert.ok(!uses.test(fs.readFileSync(path.join(ROOT, f), "utf8")), f);
});

test("code: every animation and transition in code.css is gated by the motion setting, and interactive parts are covered", () => {
  const text = fs.readFileSync(path.join(ROOT, "assets/css/code.css"), "utf8");
  const motion = text.slice(text.indexOf("/* ── Code motion"));
  assert.ok(motion.length > 1000, "the Code motion section exists");
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [, selector, body] = m;
    if (/@keyframes|^\s*(from|to|\d+%)/.test(selector)) continue;
    if (/(^|[;\s])animation(-name)?\s*:/.test(body) && !/animation(-name)?\s*:\s*none/.test(body)) assert.ok(/data-motion/.test(selector), "ungated animation: " + selector.trim().slice(0, 90));
  }
  for (const part of [".button", ".code-iconbtn", ".code-linkbtn", ".code-toggle button", ".code-leftmenu a", ".code-tabs a", ".code-menu", ".code-sheet", ".code-dialog", ".code-toast", ".code-mdbox", ".code-thread-box", ".code-row", ".code-check input", ".code-card", ".code-page", ".code-scrim", ".code-input", ".code-textarea", ".code-select", ".code-bottom a", ".code-inbox-filter", ".code-subnav a", ".code-diff-numbtn"])
    assert.ok(motion.includes(part), `${part} is animated`);
});

test("code: no browser-default dropdowns or checkboxes in the Code app", () => {
  for (const f of fs.readdirSync(path.join(ROOT, "code-app/src/pages")).map((x) => `code-app/src/pages/${x}`).concat(["code-app/src/components/frame.jsx", "code-app/src/components/diff.jsx"])) {
    const text = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.ok(!/<select[\s>]/.test(text), `${f} uses a native <select>; use Select from ui.jsx`);
  }
  const css = fs.readFileSync(path.join(ROOT, "assets/css/code.css"), "utf8");
  assert.match(css, /#code-app input\[type="checkbox"\][^{]*\{[^}]*appearance: none/);
});
