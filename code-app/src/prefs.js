// Code settings in the browser: loaded once, applied to Code pages only (the site's own theme and motion come back when you leave Code,
// which is a full page load), and saved one change at a time.
import { useEffect, useState } from "preact/hooks";
import { api } from "./lib.js";

let current = null;
let site = null;
const subs = new Set();

export const DEFAULT_PREFS = { theme: "site", motion: "site", density: "comfortable", diff: "auto", tabSize: 4, codeFont: "mono", focus: "keyboard", inbox: {}, rules: [] };

/** Sets the page to these preferences: theme and motion (or the site's own), density, focus outlines, code font and tab size. */
export function applyPrefs(p) {
  const root = document.documentElement;
  if (!site) site = { theme: root.getAttribute("data-theme"), motion: root.getAttribute("data-motion") };
  const theme = p.theme === "site" ? site.theme : p.theme;
  if (theme) root.setAttribute("data-theme", theme);
  // As on the site: on the white theme the footer stays black.
  document.querySelectorAll(".site-footer").forEach((f) => (theme === "light" ? f.setAttribute("data-theme", "dark") : f.removeAttribute("data-theme")));
  const motion = p.motion === "site" ? site.motion : p.motion;
  if (motion) root.setAttribute("data-motion", motion);
  root.setAttribute("data-code-density", p.density);
  root.setAttribute("data-code-focus", p.focus);
  root.setAttribute("data-code-font", p.codeFont);
  root.style.setProperty("--code-tab", String(p.tabSize));
}

function set(v) {
  current = v;
  applyPrefs(v.prefs);
  subs.forEach((f) => f(v));
}

export function loadPrefs() {
  return api("/api/code/prefs").then(set, () => set({ bio: "", prefs: DEFAULT_PREFS }));
}

/** Saves a change ({prefs: {...}} or {bio}); the page shows it at once and goes back if the save fails. */
export function savePrefs(change) {
  const before = current;
  if (change.prefs) set({ ...current, prefs: { ...current.prefs, ...change.prefs } });
  return api("/api/code/prefs", { method: "POST", body: change }).then(set, (e) => {
    if (before) set(before);
    throw e;
  });
}

export function prefsNow() {
  return current?.prefs || DEFAULT_PREFS;
}

export function usePrefs() {
  const [v, setV] = useState(current);
  useEffect(() => {
    subs.add(setV);
    setV(current);
    return () => subs.delete(setV);
  }, []);
  return v;
}
