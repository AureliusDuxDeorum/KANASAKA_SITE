// The Code app's layouts in a real browser at every width the plan names (320, 375, 430, 768, 1024, 1440, 1920), in the light and dark
// themes with motion off: no sideways scrolling, the right navigation for each size (left menu or drawer, tab bar, bottom bar), touch-sized controls on phones, and the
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
// Pages that need ids (a commit, a pull, a run, a project) are found in the test repo before the run; those it lacks are skipped.
const found = {};
const PAGES = () => [
  "/cloud/",
  "/cloud/inbox",
  "/cloud/issues",
  "/cloud/pulls",
  "/cloud/search",
  `/cloud/${repo}/cloud`,
  `/cloud/${repo}/cloud/blob?path=README.md`,
  `/cloud/${repo}/cloud/commits`,
  ...(found.sha ? [`/cloud/${repo}/cloud/commit/${found.sha}`] : []),
  `/cloud/${repo}/cloud/branches`,
  ...["active", "stale", "all"].map((t) => `/cloud/${repo}/cloud/branches/${t}`),
  `/cloud/${repo}/cloud/compare`,
  ...(found.sha ? [`/cloud/${repo}/cloud/commit/${found.sha}/files`] : []),
  ...["blame", "raw", "delete"].map((v) => `/cloud/${repo}/cloud/${v}?path=README.md`),
  ...["upload", "find", "readme", "new-branch", "clone", "activity", "graph", "contributors"].map((v) => `/cloud/${repo}/cloud/${v}`),
  `/cloud/${repo}/issues/new`,
  ...["assigned", "created", "mentioned", "pinned", "labels", "templates"].map((v) => `/cloud/${repo}/issues/${v}`),
  ...["review-requests", "created", "assigned", "drafts", "ready"].map((v) => `/cloud/${repo}/pulls/${v}`),
  `/cloud/${repo}/issues/labels`,
  ...(found.issue ? [`/cloud/${repo}/issues/${found.issue}`] : []),
  `/cloud/${repo}/pulls`,
  ...(found.pull ? [`/cloud/${repo}/pulls/${found.pull}`, `/cloud/${repo}/pulls/${found.pull}/files`, `/cloud/${repo}/pulls/${found.pull}/checks`, `/cloud/${repo}/pulls/${found.pull}/reviews`] : []),
  `/cloud/${repo}/agents`,
  ...["add", "cloud", "activity", "policies"].map((v) => `/cloud/${repo}/agents/${v}`),
  ...(found.agent ? ["", "/pulls", "/jobs"].map((t) => `/cloud/${repo}/agents/${found.agent}${t}`) : []),
  `/cloud/${repo}/actions`,
  ...["workflows", "waiting", "failed", "scheduled", "usage", "new", "run"].map((v) => `/cloud/${repo}/actions/${v}`),
  ...(found.workflow ? [`/cloud/${repo}/actions/workflows/${encodeURIComponent(found.workflow)}`] : []),
  ...(found.run ? [`/cloud/${repo}/actions/runs/${found.run}`, `/cloud/${repo}/actions/runs/${found.run}/log`, `/cloud/${repo}/actions/runs/${found.run}/artifacts`] : []),
  `/cloud/${repo}/projects`,
  `/cloud/${repo}/projects/closed`,
  `/cloud/${repo}/projects/new`,
  ...(found.project ? ["", "?view=table", "/columns", "/archived", "/insights", "/settings"].map((t) => `/cloud/${repo}/projects/${found.project}${t}`) : []),
  `/cloud/${repo}/security`,
  ...["secrets", "dependencies", "packages", "policy", "history"].map((v) => `/cloud/${repo}/security/${v}`),
  `/cloud/${repo}/insights`,
  ...["contributors", "community", "commits", "frequency", "languages", "dependencies", "network", "runners", "agents"].map((v) => `/cloud/${repo}/insights/${v}`),
  `/cloud/${repo}/inbox`,
  "/cloud/repos",
  "/cloud/new",
  "/cloud/organizations/new",
  ...["profile", "appearance", "accessibility", "notifications", "rules", "tokens", "connections", "agent-log", "runners", "storage", "security-log", "sessions", "applications", "danger"].map((x) => `/cloud/settings/${x}`),
  `/cloud/${repo}`,
  `/cloud/${repo}/settings`,
  ...["access", "features", "pull-requests", "branches", "branches/%2B", "actions", "agents", "secret-scanning", "dependency-audit", "labels", "issue-templates", "notifications", "integrations", "visibility", "rename", "transfer", "danger"].map((v) => `/cloud/${repo}/settings/${v}`),
  ...["issues", "pulls", "mentions", "reviews", "actions", "agents", "done"].map((v) => `/cloud/inbox/${v}`),
  ...["created", "assigned", "mentioned", "closed"].map((v) => `/cloud/issues/${v}`),
  ...["created", "assigned", "review-requests", "mentioned", "merged"].map((v) => `/cloud/pulls/${v}`),
  "/cloud/search/issues?q=a",
  "/cloud/search/pulls?q=a",
  "/cloud/projects",
  "/cloud/organizations",
  ...["tags", "releases", "releases/new"].map((v) => `/cloud/${repo}/cloud/${v}`),
  ...["milestones", "milestones/new"].map((v) => `/cloud/${repo}/issues/${v}`),
  ...["secrets", "webhooks", "webhooks/new", "deploy-keys"].map((v) => `/cloud/${repo}/settings/${v}`),
  "/cloud/settings/ssh-keys",
  "/cloud/settings/gpg-keys",
  "/cloud/settings/model-keys",
  "/cloud/gists",
  "/cloud/gists/new",
  ...(found.gist ? [`/cloud/gists/${found.gist}`] : []),
  ...["wiki", "wiki/new", "wiki/home", "wiki/home/history", "discussions", "discussions/new"].map((v) => `/cloud/${repo}/${v}`),
  ...(found.discussion ? [`/cloud/${repo}/discussions/${found.discussion}`] : []),
  "/cloud/stars",
  ...["fork", "contribute"].map((v) => `/cloud/${repo}/cloud/${v}`),
  ...["forks", "stargazers", "watchers"].map((v) => `/cloud/${repo}/insights/${v}`),
  `/cloud/${repo}/issues`,
  ...["", "?tab=repositories", "?tab=projects", "?tab=organizations"].map((t) => `/cloud/${repo.split("/")[0]}${t}`),
  ...(org ? [`/cloud/${org}`, `/cloud/${org}?tab=people`, `/cloud/organizations/${org}/members`, `/cloud/organizations/${org}/invitations`, `/cloud/organizations/${org}/access`, `/cloud/organizations/${org}/audit`] : []),
  ...["rules", "rules/new", "environments", "environments/production"].map((v) => `/cloud/${repo}/settings/${v}`),
  ...(found.ruleset ? [`/cloud/${repo}/settings/rules/${found.ruleset}`] : []),
  `/cloud/${repo}/pulls/queue`,
  `/cloud/${repo}/insights/traffic`,
  `/cloud/${repo}/cloud/search?q=a`,
  "/cloud/search/code?q=a",
  ...(found.project ? [`/cloud/${repo}/projects/${found.project}?view=roadmap`] : []),
  ...(org ? [`/cloud/organizations/${org}/teams`, `/cloud/${org}?tab=teams`] : []),
  "/cloud/design",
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
  const get = async (p) => {
    const r = await context.request.get(`${base}/api/code/r/${repo}/${p}`);
    return r.ok() ? r.json() : null;
  };
  found.sha = (await get("log?limit=1"))?.commits?.[0]?.oid;
  found.issue = (await get("issues?state=all"))?.issues?.[0]?.number;
  found.pull = (await get("pulls?state=all"))?.pulls?.[0]?.number;
  found.run = (await get("actions"))?.runs?.[0]?.id;
  found.project = (await get("projects"))?.boards?.[0]?.id;
  found.workflow = (await get("actions"))?.workflows?.[0]?.file;
  found.agent = (await get("agents"))?.agents?.[0]?.id;
  found.discussion = (await get("discussions"))?.discussions?.[0]?.number;
  found.gist = (await (await context.request.get(`${base}/api/code/gists`)).json().catch(() => null))?.gists?.[0]?.id;
  found.ruleset = (await (await context.request.get(`${base}/api/code/r/${repo}/rulesets`)).json().catch(() => null))?.rulesets?.[0]?.id;
});
after(async () => {
  await browser?.close();
});

for (const theme of ["dark", "light"]) {
  for (const width of WIDTHS) {
    test(`layout ${width}px ${theme}`, { skip: !on, timeout: 600_000 }, async () => {
      const page = await context.newPage({ viewport: { width, height: width < 768 ? 812 : 1000 } });
      await page.setViewportSize({ width, height: width < 768 ? 812 : 1000 });
      // The site's own settings, read before the first paint: this theme, and motion off (the plan's layout runs are without motion).
      await page.addInitScript((t) => {
        localStorage.setItem("kanasaka-theme", t);
        localStorage.setItem("kanasaka-motion", "off");
      }, theme);
      // CODE_LAYOUT_ONLY=a,b checks only the pages whose address contains one of those (for a quick check of new pages).
      const only = (process.env.CODE_LAYOUT_ONLY || "").split(",").filter(Boolean);
      for (const p of PAGES().filter((x) => !only.length || only.some((o) => x.includes(o)))) {
        // Pages that follow something live (a running job) keep asking, so wait for the page to render, not for the network to go quiet.
        await page.goto(`${base}${p}`, { waitUntil: "load" });
        await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => undefined);
        assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.motion]), [theme, "off"]);
        await page.waitForSelector(".code-shell");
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
          const wide = (sel) => [...document.querySelectorAll(sel)].some((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && getComputedStyle(e).position !== "fixed");
          const side = document.querySelector(".code-side");
          const main = document.querySelector(".code-workspace > div");
          const header = document.querySelector(".site-header");
          const bar = document.querySelector(".code-shell").getBoundingClientRect();
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            sidebar: vis(".code-leftmenu") && document.querySelector(".code-leftmenu").getBoundingClientRect().left >= 0,
            sidebarWidth: document.querySelector(".code-leftmenu")?.getBoundingClientRect().width || 0,
            tabs: vis(".code-tabs"),
            bottom: vis(".code-bottom"),
            inRepo: Boolean(document.querySelector(".code-repo")),
            // A section's sub-menu: beside the content from 1024 px, above it below that.
            submenu: (() => {
              const n = document.querySelector(".code-submenu");
              const w = document.querySelector(".code-sectionframe > .code-workspace");
              if (!n || !w) return null;
              const [a, b] = [n.getBoundingClientRect(), w.getBoundingClientRect()];
              return a.width > 0 && a.height > 0 ? (a.right <= b.left + 1 ? "beside" : a.bottom <= b.top + 1 ? "above" : "overlap") : "hidden";
            })(),
            small,
            barBelowHeader: header ? bar.top >= Math.round(header.getBoundingClientRect().bottom) - 1 : true,
            // Nothing sticks out of the page (tables and code scroll inside their own box instead).
            poking: wide(".code-workspace *:not(.code-board *):not(.code-diff-body *):not(.code-lines *):not(.code-log):not(.code-scroll *)"),
            sideBeside: side && main ? side.getBoundingClientRect().left >= main.getBoundingClientRect().right - 1 : null,
            // Controls that sit on top of each other (one inside another, like a button in a link row, is fine).
            overlaps: (() => {
              // Sticky and fixed bars float over the content by design (a sticky Comment button over a long comment box), so they are left out.
              const floats = (e) => {
                for (let x = e; x && x !== document.body; x = x.parentElement) if (["sticky", "fixed"].includes(getComputedStyle(x).position) && !x.classList.contains("code-bar")) return true;
                return false;
              };
              const els = [...document.querySelectorAll(".code-bar a, .code-bar button, .code-workspace a, .code-workspace button, .code-workspace input, .code-workspace select, .code-workspace textarea")].filter((e) => {
                if (floats(e)) return false;
                const r = e.getBoundingClientRect();
                const st = getComputedStyle(e);
                return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && e.type !== "hidden";
              });
              const hits = [];
              for (let i = 0; i < els.length; i++)
                for (let j = i + 1; j < els.length; j++) {
                  const [a, b] = [els[i], els[j]];
                  if (a.contains(b) || b.contains(a)) continue;
                  const [x, y] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
                  const w = Math.min(x.right, y.right) - Math.max(x.left, y.left);
                  const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
                  if (w > 2 && h > 2) hits.push(`${a.tagName.toLowerCase()} "${(a.innerText || a.getAttribute("aria-label") || "").trim().slice(0, 20)}" / ${b.tagName.toLowerCase()} "${(b.innerText || b.getAttribute("aria-label") || "").trim().slice(0, 20)}"`);
                }
              return hits.slice(0, 3);
            })(),
            split: Boolean(document.querySelector(".code-diff-table--split")),
            unified: Boolean(document.querySelector(".code-diff-table:not(.code-diff-table--split)")),
          };
        });
        const where = `${p} at ${width}px (${theme})`;
        assert.ok(m.overflow <= 0, `${where}: scrolls sideways by ${m.overflow}px`);
        assert.ok(m.barBelowHeader, `${where}: the Code bar is under the site header`);
        // The left menu stands beside every page from 1024 px and is a drawer below; a repo shows its tab bar, and on phones the bottom bar.
        if (width >= 1024) assert.ok(m.sidebar && m.sidebarWidth >= 200, `${where}: left menu`);
        else assert.ok(!m.sidebar, `${where}: the left menu is a closed drawer`);
        if (m.inRepo) {
          assert.ok(m.tabs, `${where}: tab bar`);
          assert.equal(m.bottom, width <= 560, `${where}: bottom bar only on phones`);
        }
        if (m.submenu !== null) assert.equal(m.submenu, width >= 1024 ? "beside" : "above", `${where}: section sub-menu`);
        if (width <= 560) assert.equal(m.small, 0, `${where}: ${m.small} controls smaller than 44px`);
        assert.ok(!m.poking, `${where}: something sticks out past the right edge`);
        assert.deepEqual(m.overlaps, [], `${where}: controls overlap`);
        if (m.sideBeside !== null) assert.equal(m.sideBeside, width >= 1024, `${where}: the side column is ${width >= 1024 ? "beside" : "under"} the content`);
        if (m.split || m.unified) assert.equal(m.split, width >= 1280, `${where}: ${width >= 1280 ? "split" : "unified"} diffs`);
        if (shots) await page.screenshot({ path: path.join(shots, `${p.replace(/[^a-z0-9]+/gi, "_")}-${width}-${theme}.png`), fullPage: true });
      }
      await page.close();
    });
  }
}
