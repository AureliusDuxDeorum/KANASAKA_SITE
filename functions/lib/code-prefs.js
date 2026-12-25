// Code settings: Code's own preferences (separate from the site's Account Settings) and the Code activity log. Preferences are cleaned
// on the way in: unknown keys are dropped and unknown values fall back to the default, so the stored JSON is always a known shape.

const REPO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const OWNER = /^[a-z0-9][a-z0-9_-]{1,38}$/i;
export const INBOX_REASONS = ["assigned", "mentioned", "author", "comment", "review", "state", "run", "agent", "watching"];
const CHOICES = {
  theme: ["site", "light", "dark"],
  motion: ["site", "full", "reduced", "off"],
  density: ["comfortable", "compact"],
  diff: ["auto", "unified", "split"],
  codeFont: ["mono", "system"],
  focus: ["keyboard", "always"],
};
const TAB_SIZES = [2, 4, 8];
export const MAX_BIO = 160;
const MAX_RULES = 50;

export function defaultPrefs() {
  return { theme: "site", motion: "site", density: "comfortable", diff: "auto", tabSize: 4, codeFont: "mono", focus: "keyboard", inbox: Object.fromEntries(INBOX_REASONS.map((r) => [r, true])), rules: [] };
}

/** A clean preferences object from anything: known keys, known values, the rest from the defaults. */
export function cleanPrefs(input) {
  const out = defaultPrefs();
  const p = input && typeof input === "object" ? input : {};
  for (const [k, allowed] of Object.entries(CHOICES)) if (allowed.includes(p[k])) out[k] = p[k];
  if (TAB_SIZES.includes(p.tabSize)) out.tabSize = p.tabSize;
  if (p.inbox && typeof p.inbox === "object") for (const r of INBOX_REASONS) if (typeof p.inbox[r] === "boolean") out.inbox[r] = p.inbox[r];
  if (Array.isArray(p.rules))
    out.rules = p.rules
      .filter((x) => x && OWNER.test(x.owner) && REPO.test(x.repo) && x.action === "mute")
      .slice(0, MAX_RULES)
      .map((x) => ({ owner: x.owner, repo: x.repo, action: "mute" }));
  return out;
}

export async function readPrefs(env, userId) {
  const row = await env.DB.prepare("SELECT bio, prefs FROM code_prefs WHERE user_id = ?").bind(userId).first();
  let stored = {};
  try {
    stored = JSON.parse(row?.prefs || "{}");
  } catch {}
  return { bio: row?.bio || "", prefs: cleanPrefs({ ...defaultPrefs(), ...stored }) };
}

export async function savePrefs(env, userId, { bio, prefs }) {
  await env.DB.prepare(
    `INSERT INTO code_prefs (user_id, bio, prefs, updated_at) VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT (user_id) DO UPDATE SET bio = excluded.bio, prefs = excluded.prefs, updated_at = excluded.updated_at`,
  )
    .bind(userId, bio, JSON.stringify(prefs))
    .run();
}

/** Whether an inbox item gets through: its reason is on, and no rule mutes its repo. */
export function inboxAllows(prefs, { reason, owner, repo }) {
  if (prefs.inbox[reason] === false) return false;
  return !prefs.rules.some((r) => r.action === "mute" && r.owner.toLowerCase() === String(owner).toLowerCase() && r.repo.toLowerCase() === String(repo).toLowerCase());
}

/** One line in a person's Code activity: what they (or, with actor kind "agent", one of their agents) did. Never fails the request. */
export async function logActivity(env, userId, action, target = "", actor = { kind: "person", name: "" }) {
  try {
    await env.DB.prepare("INSERT INTO code_activity (user_id, actor_kind, actor_name, action, target) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, actor.kind, String(actor.name || "").slice(0, 100), action, String(target).slice(0, 200))
      .run();
  } catch {}
}
