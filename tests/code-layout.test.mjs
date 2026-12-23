// The Code app's layouts in a real browser at every width the plan names (320, 375, 430, 768, 1024, 1440, 1920), in the light and dark
// themes: no sideways scrolling, the right navigation for each size (sidebar, rail, bottom bar), touch-sized controls on phones, and the
// Code bar under the site header. Needs a running site with a signed-in test account, so it runs only when asked:
//   CODE_LAYOUT_URL=http://127.0.0.1:8788 CODE_LAYOUT_EMAIL=... CODE_LAYOUT_PASSWORD=... CODE_LAYOUT_REPO=tester/site \
//   node --test tests/code-layout.test.mjs
// Uses the Chrome installed on the machine (CODE_LAYOUT_CHROME, default /usr/bin/google-chrome); screenshots go to CODE_LAYOUT_SHOTS if set.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test, before, after } from "node:test";

const base = process.env.CODE_LAYOUT_URL;
const on = Boolean(base && process.env.CODE_LAYOUT_EMAIL && process.env.CODE_LAYOUT_PASSWORD);
const repo = process.env.CODE_LAYOUT_REPO || "tester/site";
const shots = process.env.CODE_LAYOUT_SHOTS;
const WIDTHS = [320, 375, 430, 768, 1024, 1440, 1920];
const org = process.env.CODE_LAYOUT_ORG;
const PAGES = [
  "/code/",
  "/code/repos",
  "/code/new",
  "/code/organizations/new",
  "/code/settings/tokens",
  `/code/${repo}`,
  `/code/${repo}/settings`,
  `/code/${repo}/issues`,
  `/code/${repo.split("/")[0]}`,
  ...(org ? [`/code/${org}`, `/code/organizations/${org}/members`, `/code/organizations/${org}/access`, `/code/organizations/${org}/audit`] : []),
  "/code/design",
];
let browser;
let context;

before(async () => {
  if (!on) return;
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ executablePath: process.env.CODE_LAYOUT_CHROME || "/usr/bin/google-chrome", headless: true });
  context = await browser.newContext();
  const res = await context.request.post(`${base}/api/auth/login`, { headers: { Origin: base }, data: { email: process.env.CODE_LAYOUT_EMAIL, password: process.env.CODE_LAYOUT_PASSWORD } });
  assert.equal(res.status(), 200, "signed in");
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => {
  await browser?.close();
});

for (const theme of ["dark", "light"]) {
  for (const width of WIDTHS) {
    test(`layout ${width}px ${theme}`, { skip: !on, timeout: 120_000 }, async () => {
      const page = await context.newPage({ viewport: { width, height: width < 768 ? 812 : 1000 } });
      await page.setViewportSize({ width, height: width < 768 ? 812 : 1000 });
      for (const p of PAGES) {
        await page.goto(`${base}${p}`, { waitUntil: "networkidle" });
        await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
        await page.waitForSelector(".code-bar");
        await page.waitForFunction(() => !document.querySelector("[aria-busy='true']"), null, { timeout: 15_000 }).catch(() => undefined);
        const m = await page.evaluate(() => {
          const vis = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
          };
          const small = [...document.querySelectorAll(".code-iconbtn, .code-bottom a, .code-bottom button")]
            .filter((e) => getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0)
            .map((e) => e.getBoundingClientRect())
            .filter((r) => r.width < 44 || r.height < 44).length;
          const header = document.querySelector(".site-header");
          const bar = document.querySelector(".code-bar").getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            sidebar: vis(".code-sidebar"),
            sidebarWidth: document.querySelector(".code-sidebar")?.getBoundingClientRect().width || 0,
            bottom: vis(".code-bottom"),
            inRepo: Boolean(document.querySelector(".code-repo")),
            small,
            barBelowHeader: header ? bar.top >= Math.round(header.getBoundingClientRect().bottom) - 1 : true,
          };
        });
        const where = `${p} at ${width}px (${theme})`;
        assert.ok(m.overflow <= 0, `${where}: scrolls sideways by ${m.overflow}px`);
        assert.ok(m.barBelowHeader, `${where}: the Code bar is under the site header`);
        if (m.inRepo && !p.includes("/organizations/") && !p.includes("/settings/")) {
          if (width >= 1024) assert.ok(m.sidebar && m.sidebarWidth >= 200 && !m.bottom, `${where}: full sidebar`);
          else if (width > 560) assert.ok(m.sidebar && m.sidebarWidth < 100 && !m.bottom, `${where}: rail`);
          else assert.ok(!m.sidebar && m.bottom, `${where}: bottom bar`);
        }
        if (width <= 560) assert.equal(m.small, 0, `${where}: ${m.small} controls smaller than 44px`);
        if (shots) await page.screenshot({ path: path.join(shots, `${p.replace(/[^a-z0-9]+/gi, "_")}-${width}-${theme}.png`), fullPage: true });
      }
      await page.close();
    });
  }
}
