// Client routing inside /cloud/. Every address is a real URL (the /cloud/ Function serves the shell for all of them), so reloads, links and
// back/forward work. Links with data-nav or a same-origin /cloud/ href are handled here; everything else is a normal page load.
import { useEffect, useState } from "preact/hooks";

export const BASE = "/cloud";
const listeners = new Set();

// A page change happens at once: the new page's own entrance animation (code.css, Code motion) is the transition. (Wrapping the change
// in a View Transition held the old page until the browser had captured it, which could take many seconds.)
export function navigate(to, { replace = false } = {}) {
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  window.scrollTo(0, 0);
  listeners.forEach((f) => f());
}

export function useLocation() {
  const [loc, setLoc] = useState(location.pathname + location.search);
  useEffect(() => {
    const on = () => setLoc(location.pathname + location.search);
    listeners.add(on);
    window.addEventListener("popstate", on);
    return () => (listeners.delete(on), window.removeEventListener("popstate", on));
  }, []);
  return loc;
}

/** Turns a /cloud/ path into a route: { name, params }. */
export function match(pathname) {
  const p = pathname.replace(/\/+$/, "").slice(BASE.length).split("/").filter(Boolean).map(decodeURIComponent);
  const GLOBAL = { "": "home", inbox: "inbox", issues: "issues", pulls: "pulls", repos: "repos", new: "new", search: "search", settings: "settings", design: "design", projects: "projects", organizations: "organizations", stars: "stars", gists: "gists" };
  if (p.length === 0) return { name: "home", params: {} };
  if (p.length === 1 && GLOBAL[p[0]] && p[0] !== "") return { name: GLOBAL[p[0]], params: {} };
  // The global pages' views: /cloud/inbox/mentions, /cloud/issues/assigned, /cloud/pulls/merged, /cloud/search/issues.
  if (p.length === 2 && ["inbox", "issues", "pulls", "search"].includes(p[0])) return { name: p[0], params: { view: p[1] } };
  if (p[0] === "gists" && p.length === 2) return { name: "gists", params: p[1] === "new" ? { view: "new" } : { id: p[1] } };
  if (p[0] === "gists" && p.length === 3 && p[2] === "edit") return { name: "gists", params: { id: p[1], view: "edit" } };
  if (p.length === 2 && p[0] === "settings") return { name: "settings", params: { section: p[1] } };
  if (p.length === 2 && p[0] === "organizations" && p[1] === "new") return { name: "org-new", params: {} };
  if (p.length === 2 && p[0] === "organizations") return { name: "org-settings", params: { org: p[1], section: "general" } };
  if (p.length === 3 && p[0] === "organizations") return { name: "org-settings", params: { org: p[1], section: p[2] } };
  if (p.length === 1) return { name: "owner", params: { owner: p[0] } };
  const [owner, repo, section = "overview", ...rest] = p;
  const SECTIONS = ["overview", "code", "issues", "pulls", "discussions", "agents", "actions", "projects", "wiki", "security", "insights", "settings", "inbox"];
  if (!SECTIONS.includes(section)) return { name: "notfound", params: {} };
  return { name: "repo", params: { owner, repo, section, rest } };
}

/** Follows in-app links without a page load. */
export function installLinkHandler() {
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a || a.target || a.hasAttribute("download")) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || !(url.pathname === BASE || url.pathname.startsWith(BASE + "/"))) return;
    e.preventDefault();
    if (url.pathname + url.search !== location.pathname + location.search) navigate(url.pathname + url.search);
  });
}
