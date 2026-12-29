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

// ── A cloud task's run: the orchestrator's run, as KS_C's own elements read it ──
// Ported from KS_C1 src/lib/orchestrator/view.ts (and inline.ts's delegate), identical in behaviour (KS_C1 tests/orchestrator-view.test.ts
// checks them against it): the read-only track, badge, graph, checklist, lanes and outcome of code-app/src/components/orchestra.jsx.
// Pure: no I/O, the same answer for the same run. What an old run did not record is null, never a guess.

/** The six elements the page draws, by name, with their info tags (the owner's words, from KS_C's approved mockup). */
export const ELEMENT_NAME = { track: "Run track", badge: "Assessment", graph: "Graph", list: "Checklist", lanes: "Sub-agents", outcome: "Outcome" };
export const INFO = {
  track: "Where the run is: assess, plan, execute, verify, done. Filled stations are passed, the lit one is now, and a loop back to plan is a replan.",
  badge: "How the request was judged: its mode, its risk and reversibility on three steps, and its planning budget in pips of five.",
  graph: "The tasks and what each waits for. Solid is done, a heavy outline is running, a dashed line leads to a blocked task, faded ones were dropped.",
  list: "The graph as a list, indented by what each task waits for. Hover a row for why it exists or was dropped.",
  lanes: "One lane per sub-agent: its role, its model, rounds used against its budget and a tick per tool call. A finished one folds into its result.",
  outcome: "How the run ended: completed, completed with limitations, blocked, failed or cancelled, with what is not proven.",
};

const RUN_ROLES = ["explorer", "coder", "tester", "reviewer", "researcher"];
const SIGNALS = ["scope", "complexity", "uncertainty", "risk", "reversibility", "dependencies", "verification"];
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === "string" ? v : undefined);
const obj = (v) => (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {});
const BOOKKEEPING = new Set(["report_result", "report_review", "open_ref"]);
const revisions = (run) => run.events.filter((e) => e.type === "plan_revised" && e.payload.outcome === "committed");
const versionOf = (run, e) => num(e.payload.version) ?? run.events.filter((x) => x.type === "graph_mutated" && x.seq <= e.seq).length;

/** The stations in order (assess, plan, approve when the plan is reviewed first, execute, the replans as branches back to plan, verify, done). */
export function trackStations(run) {
  const ids = ["assessing", "planning", ...(run.reviewPlanFirst ? ["awaiting_approval"] : []), "executing", "verifying", "done"];
  const has = (type) => run.events.some((e) => e.type === type);
  let states;
  if (run.stage === "closed") {
    const planned = has("planned");
    const reached = { assessing: true, planning: !!run.assessment || has("assessed"), awaiting_approval: planned, executing: planned, verifying: planned, closed: true, done: true };
    states = ids.map((id) => (reached[id] ? "passed" : "next"));
  } else {
    const at = Math.max(0, ids.indexOf(run.stage));
    states = ids.map((_, i) => (i < at ? "passed" : i === at ? "current" : "next"));
  }
  const out = ids.map((id, i) => ({ id, state: states[i] }));
  const branches = revisions(run).map((e) => {
    const reason = str(e.payload.expectedBenefit) || str(obj(e.payload.trigger).text);
    return { id: "planning", state: "branch", version: versionOf(run, e), ...(reason ? { reason } : {}) };
  });
  out.splice(out.findIndex((s) => s.id === "executing") + 1, 0, ...branches);
  return out;
}

/** The tasks completed, of those still meant to run. */
export function trackCounts(run) {
  const meant = run.graph.tasks.filter((t) => t.status !== "cancelled" && t.status !== "skipped");
  return { done: meant.filter((t) => t.status === "completed").length, total: meant.length };
}

export function assessmentBadge(a) {
  const s = a.signals ?? {};
  const reasons = SIGNALS.filter((k) => s[k]).map((k) => `${k}: ${s[k].level}, ${s[k].reason}`);
  return { mode: a.mode, risk: s.risk?.level ?? "low", reversibility: s.reversibility?.level ?? "high", budget: a.budget, reasons };
}

/** The graph's grid, in px. */
export const LAYOUT = { nodeW: 196, nodeH: 54, gapX: 52, gapY: 14 };

function layers(tasks) {
  const by = new Map(tasks.map((t) => [t.id, t]));
  const depth = new Map();
  const visiting = new Set();
  const of = (id) => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const deps = (by.get(id)?.dependsOn ?? []).filter((d) => by.has(d));
    const d = deps.length ? 1 + Math.max(...deps.map(of)) : 0;
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const t of tasks) of(t.id);
  return depth;
}

/** Layered layout: longest-path layers, slots by the barycenter heuristic (down, then up), columns centred on the tallest. */
export function graphLayout(tasks) {
  const layer = layers(tasks);
  const ids = new Set(tasks.map((t) => t.id));
  const edges = tasks.flatMap((t) => t.dependsOn.filter((d) => ids.has(d) && d !== t.id).map((d) => ({ from: d, to: t.id, dashed: t.status === "blocked" })));
  const count = tasks.length ? Math.max(...tasks.map((t) => layer.get(t.id))) + 1 : 0;
  const cols = Array.from({ length: count }, () => []);
  for (const t of tasks) cols[layer.get(t.id)].push(t.id);
  const slot = new Map();
  const place = (col) => col.forEach((id, i) => slot.set(id, i));
  cols.forEach(place);
  const preds = new Map(tasks.map((t) => [t.id, edges.filter((e) => e.to === t.id).map((e) => e.from)]));
  const succs = new Map(tasks.map((t) => [t.id, edges.filter((e) => e.from === t.id).map((e) => e.to)]));
  const reorder = (l, near) => {
    const bary = (id) => {
      const n = near.get(id) ?? [];
      return n.length ? n.reduce((s, x) => s + slot.get(x), 0) / n.length : slot.get(id);
    };
    cols[l] = [...cols[l]].sort((a, b) => bary(a) - bary(b) || slot.get(a) - slot.get(b));
    place(cols[l]);
  };
  for (let l = 1; l < count; l++) reorder(l, preds);
  for (let l = count - 2; l >= 0; l--) reorder(l, succs);
  const rows = Math.max(0, ...cols.map((c) => c.length));
  const stepX = LAYOUT.nodeW + LAYOUT.gapX;
  const stepY = LAYOUT.nodeH + LAYOUT.gapY;
  const nodes = tasks.map((t) => {
    const l = layer.get(t.id);
    const s = slot.get(t.id);
    return { id: t.id, layer: l, slot: s, x: l * stepX, y: ((rows - cols[l].length) * stepY) / 2 + s * stepY };
  });
  return { nodes, edges };
}

/** The graph as rows in its order (layer, then slot), indented by depth. */
export function checklist(run) {
  const by = new Map(run.graph.tasks.map((t) => [t.id, t]));
  return [...graphLayout(run.graph.tasks).nodes].sort((a, b) => a.layer - b.layer || a.slot - b.slot).map((n) => {
    const t = by.get(n.id);
    const why = t.endedReason || t.createdReason;
    return { id: t.id, depth: n.layer, glyph: t.kind, status: t.status, ...(why ? { why } : {}) };
  });
}

const TEST_COMMAND = /(^|\s|\/)(test|jest|vitest|pytest|mocha)\b|\bcargo test\b|\bgo test\b|\bnpm (run )?test\b/;

/** A tool's kind, by its name (and a command's words: a test command is a test). */
export function toolGlyph(name, command) {
  if (/^(list_files|read_file|read_files|bg_output|bg_list|command_output|view_image|inspect_image|view_video)$/.test(name)) return "read";
  if (/^(glob|grep|search_project)$/.test(name)) return "search";
  if (/^(edit_file|write_file)$/.test(name)) return "edit";
  if (name === "verify_ui" || (command !== undefined && TEST_COMMAND.test(command))) return "test";
  if (/^web_/.test(name)) return "web";
  if (/^git_/.test(name)) return "git";
  if (/^mcp__/.test(name)) return "plugin";
  return "run";
}

/** The orchestrator's own work (no sub-agent): a checkpoint, or a direct run's one small task. */
function delegate(task, run) {
  if (task.kind === "checkpoint") return "inline";
  if (run.assessment?.mode === "direct" && run.graph.tasks.length === 1 && task.files.length <= 3) return "inline";
  return "subagent";
}

/** One lane per sub-agent started, live while it runs, else folded into a chip by its result. */
export function lanes(run) {
  const ev = run.events;
  const by = new Map(run.graph.tasks.map((t) => [t.id, t]));
  const out = [];
  ev.forEach((start, i) => {
    if (start.type !== "subagent_started" || !start.taskId) return;
    const p = start.payload;
    const task = by.get(start.taskId);
    const evaluation = p.purpose === "evaluation";
    if (!evaluation && (p.inline === true || (p.inline === undefined && task && delegate(task, run) === "inline"))) return;
    const mine = (e) => e.taskId === start.taskId && e.actor === start.actor;
    const endAt = ev.findIndex((e, j) => j > i && mine(e) && (e.type === "subagent_finished" || e.type === "subagent_started"));
    const window = ev.slice(i + 1, endAt < 0 ? undefined : endAt).filter(mine);
    const end = endAt >= 0 && ev[endAt].type === "subagent_finished" ? ev[endAt] : undefined;
    const counted = num(run.laneRounds?.[String(start.seq)]) ?? (obj(p.budget).rounds !== undefined ? 0 : null);
    const live = !end && endAt < 0 && run.stage !== "closed" && !!task && (task.status === "running" || task.status === "validating");
    const status = str(end?.payload.status);
    const state = live ? "running" : status === "done" ? "passed" : status === "failed" ? "failed" : "incomplete";
    const tools = window.filter((e) => e.type === "tool_invoked" && !e.payload.refused && !BOOKKEEPING.has(String(e.payload.name)));
    const lastAsk = window.map((e) => e.type).lastIndexOf("approval_requested");
    const waiting = live && lastAsk >= 0 && !window.slice(lastAsk + 1).some((e) => e.type === "approval_answered");
    out.push({
      taskId: start.taskId,
      role: str(p.role) ?? start.actor,
      modelId: str(p.modelId) ?? "",
      objective: task?.objective ?? "",
      state,
      rounds: num(obj(end?.payload.cost).rounds) ?? counted,
      budget: num(obj(p.budget).rounds),
      ticks: tools.map((e) => toolGlyph(String(e.payload.name), str(e.payload.command))),
      waiting,
    });
  });
  return out;
}

export function outcomeView(run) {
  return { outcome: run.stage === "closed" && run.outcome ? run.outcome : "running", limitations: run.limitations ?? [] };
}

const STAGES = ["assessing", "planning", "awaiting_approval", "executing", "verifying", "closed"];

/** A run from a cloud task's events, checked enough that drawing it cannot throw (KS_C1 runMessage.ts, readRun); null when it is not one. */
export function readRun(raw) {
  const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObj(raw) || typeof raw.id !== "string" || typeof raw.objective !== "string" || !STAGES.includes(raw.stage)) return null;
  if (!isObj(raw.graph) || !Array.isArray(raw.graph.tasks) || num(raw.graph.version) === null || !Array.isArray(raw.events)) return null;
  const taskOk = (t) =>
    isObj(t) && typeof t.id === "string" && typeof t.objective === "string" && typeof t.kind === "string" && typeof t.status === "string" && Array.isArray(t.dependsOn) && Array.isArray(t.files) &&
    (t.criteria === undefined || Array.isArray(t.criteria)) && (t.evidence === undefined || Array.isArray(t.evidence));
  const eventOk = (e) => isObj(e) && num(e.seq) !== null && typeof e.type === "string" && typeof e.actor === "string" && isObj(e.payload);
  if (!raw.graph.tasks.every(taskOk) || !raw.events.every(eventOk)) return null;
  if (!Array.isArray(raw.limitations) || (raw.metrics !== undefined && !isObj(raw.metrics))) return null;
  return raw;
}

/**
 * The task's run after a page of its events: the latest `run` event's, or for a `run_ref` (a run the hub keeps apart) the run the page
 * carries; a damaged one leaves the run as it was. `run` is the run before the page, null for none yet.
 */
export function taskRun(run, page) {
  let out = run;
  for (const e of page?.events ?? []) if (e.type === "run" || e.type === "run_ref") out = readRun(e.type === "run" ? e.run : page.run) ?? out;
  return out;
}
