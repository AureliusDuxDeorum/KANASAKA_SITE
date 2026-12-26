// Small shared pieces: the API (signed-in, same-origin), formatting, and the account.
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(path, { method, credentials: "same-origin", headers: body !== undefined ? { "Content-Type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, "No connection. Check your network and try again.");
  }
  if (res.status === 401) {
    location.assign(`/login/?next=${encodeURIComponent(location.pathname + location.search)}`);
    throw new ApiError(401, "Signing in.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || "That did not work.");
  return data;
}

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.round((now - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

export function bytes(n) {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

let me = null;
/** The signed-in person: { accountId, email, owners: [{ name, kind, role, mayCreate }] }. */
export async function account(force = false) {
  if (me && !force) return me;
  me = await api("/api/code/me");
  return me;
}
/** The owner name for the signed-in person's own repos, or null until they have chosen an account id. */
export const ownerOf = (a) => a?.accountId || null;

export const enc = encodeURIComponent;
export const repoPath = (owner, repo, section) => `/cloud/${enc(owner)}/${enc(repo)}${section ? `/${section}` : ""}`;
export const repoApi = (owner, repo, what = "") => `/api/code/r/${enc(owner)}/${enc(repo)}${what ? `/${what}` : ""}`;

// Recently opened repos, for this browser only (a convenience; nothing depends on it).
const RECENT = "kanasaka-code-recent";
export function recentRepos() {
  try {
    return JSON.parse(localStorage.getItem(RECENT) || "[]").filter((r) => r && r.owner && r.repo);
  } catch {
    return [];
  }
}
export function rememberRepo(owner, repo) {
  try {
    const list = [{ owner, repo, at: Date.now() }, ...recentRepos().filter((r) => !(r.owner === owner && r.repo === repo))].slice(0, 12);
    localStorage.setItem(RECENT, JSON.stringify(list));
  } catch {}
}

// Every repo this person can open, across their own account and their organizations: for search, the console and the repo switcher.
// Loaded once per page load (and again on demand); recently opened repos come first.
let directory = null;
export function allRepos(force = false) {
  if (!directory || force)
    directory = account(force).then(async (me) => {
      const lists = await Promise.all(
        (me.owners || []).map((o) =>
          api(`/api/code/repos?owner=${enc(o.name)}`).then(
            (r) => r.repos.map((x) => ({ owner: r.owner, repo: x.name, description: x.description || "", kind: r.kind })),
            () => [],
          ),
        ),
      );
      return lists.flat();
    });
  return directory;
}
export function rankedRepos(list, query = "") {
  const recent = recentRepos();
  const at = (r) => recent.findIndex((x) => x.owner === r.owner && x.repo === r.repo);
  const q = query.trim().toLowerCase();
  return list
    .filter((r) => !q || `${r.owner}/${r.repo} ${r.description}`.toLowerCase().includes(q))
    .sort((a, b) => {
      const [x, y] = [at(a), at(b)];
      if (x !== y) return x === -1 ? 1 : y === -1 ? -1 : x - y;
      return `${a.owner}/${a.repo}`.localeCompare(`${b.owner}/${b.repo}`);
    });
}

// What the repo page last loaded for each repo (its settings say which tabs it has), for the frame around every section.
const infos = new Map();
export const rememberInfo = (owner, repo, info) => infos.set(`${owner}/${repo}`.toLowerCase(), info);
export const infoOf = (owner, repo) => infos.get(`${owner}/${repo}`.toLowerCase()) || null;

/** Where the KS_C task that made a change is read: a cloud task's page, or a Local task's record sent with its pushes. */
export const taskHref = (owner, repo, t) => repoPath(owner, repo, t.kind === "cloud" ? `agents/cloud/${t.id}` : `agents/tasks/${t.id}`);

const LEVELS = ["none", "read", "write", "maintain", "admin"];
const atLeast = (level, want) => LEVELS.indexOf(level) >= LEVELS.indexOf(want);

/**
 * What a person may do on a cloud task's page (the hub decides the same, index.js cloudTaskRoute): everyone who reads the repo watches it,
 * write follows up and resumes, and the one who started it or maintain and up stops, pauses, keeps and deletes it.
 */
export function cloudTaskPowers(task, me, level) {
  const write = atLeast(level, "write");
  return { followUp: write, control: write && (atLeast(level, "maintain") || (Boolean(me?.userKey) && task?.who?.id === me.userKey)) };
}

/** What a cloud task's events say, as lines of the machine's output. A follow-up from someone other than the starter names them. */
export function taskLines(events) {
  const out = [];
  for (const e of events) {
    if (e.type === "message") out.push(e.role === "user" ? `> ${e.by ? `${e.by}: ` : ""}${e.text}` : e.text);
    else if (e.type === "state") out.push(`-- ${e.state}${e.reason ? `: ${e.reason}` : ""}`);
    else if (e.type === "step" && e.step) out.push(`[${e.step.kind}] ${e.step.label || e.step.text || ""}`.trimEnd());
    else if (e.type === "command" && e.run) out.push(`$ ${e.run.command || ""}${e.run.code != null ? `  (exit ${e.run.code})` : ""}`);
  }
  return out;
}
