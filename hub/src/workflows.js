/**
 * Workflows (plan Phase 3, Actions): `.ks/workflows/<name>.yml` in a repo, written in a small, strict part of YAML:
 *
 *   name: CI
 *   on: [push, pull_request, manual, schedule]   (or a block list)
 *   branches: [main, "release/*"]                pushes to these only (default: every branch); * matches within a name part
 *   schedule: "17 3 * * *"                       cron, UTC, on the default branch (needs "schedule" in on)
 *   timeout: 600                                 seconds, 10 to 3600
 *   steps:
 *     - name: Install
 *       run: npm ci
 *     - run: |
 *         npm test
 *
 * A run is one runner job: the steps become one shell command that stops at the first step that fails. Runs read the repo; they never push.
 */
export const EVENTS = ["push", "pull_request", "manual", "schedule"];
export const WORKFLOW_DIR = ".ks/workflows";

const unquote = (s) => {
  if (s.length >= 2 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'")))) return s[0] === '"' ? s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\") : s.slice(1, -1).replace(/''/g, "'");
  return s;
};

function splitList(inner) {
  const out = [];
  let cur = "";
  let q = null;
  for (const ch of inner) {
    if (q) (cur += ch), ch === q && (q = null);
    else if (ch === '"' || ch === "'") (cur += ch), (q = ch);
    else if (ch === ",") (out.push(cur.trim()), (cur = ""));
    else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map(unquote);
}

function scalar(raw) {
  const s = raw.trim();
  if (s.startsWith("[")) {
    if (!s.endsWith("]")) throw new Error("A list in [ ] must close on the same line.");
    return splitList(s.slice(1, -1));
  }
  return unquote(s);
}

/** Drops a comment: a # at the start, or after a space, outside quotes. */
function uncomment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === "#" && (i === 0 || line[i - 1] === " ")) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

const indentOf = (l) => l.length - l.trimStart().length;
const KEY = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/;

/** Reads the lines of a block scalar (after "key: |") that are indented deeper than `base`. */
function blockScalar(lines, i, base) {
  const out = [];
  let strip = null;
  while (i < lines.length && (lines[i].raw.trim() === "" || indentOf(lines[i].raw) > base)) {
    const r = lines[i].raw;
    if (r.trim() !== "" && strip === null) strip = indentOf(r);
    out.push(r.trim() === "" ? "" : r.slice(strip ?? 0));
    i++;
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  return { text: out.join("\n"), next: i };
}

function parseYaml(text) {
  if (/\t/.test(text)) throw new Error("Indent with spaces, not tabs.");
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((raw, n) => ({ raw, n: n + 1 }));
  const doc = {};
  let i = 0;
  const at = (l) => `line ${l.n}`;
  while (i < lines.length) {
    const l = lines[i];
    const line = uncomment(l.raw);
    if (!line.trim()) {
      i++;
      continue;
    }
    if (indentOf(line) !== 0) throw new Error(`Unexpected indent on ${at(l)}.`);
    const m = line.match(KEY);
    if (!m) throw new Error(`Expected "key: value" on ${at(l)}.`);
    const [, key, rest = ""] = m;
    i++;
    if (rest === "|" || rest === "|-") {
      const b = blockScalar(lines, i, 0);
      doc[key] = b.text;
      i = b.next;
      continue;
    }
    if (rest !== "") {
      doc[key] = scalar(rest);
      continue;
    }
    // A block list under the key.
    const items = [];
    while (i < lines.length) {
      const li = uncomment(lines[i].raw);
      if (!li.trim()) {
        i++;
        continue;
      }
      const ind = indentOf(li);
      if (ind === 0) break;
      const t = li.trim();
      if (!t.startsWith("- ") && t !== "-") throw new Error(`Expected "- " on ${at(lines[i])}.`);
      const body = t.slice(1).trim();
      const itemIndent = ind + 2;
      const km = body.match(KEY);
      if (!km) {
        items.push(scalar(body));
        i++;
        continue;
      }
      // A map item: "- key: value", then "key: value" lines at the item's indent.
      const obj = {};
      let [, k, v = ""] = km;
      i++;
      for (;;) {
        if (v === "|" || v === "|-") {
          const b = blockScalar(lines, i, itemIndent - 1);
          obj[k] = b.text;
          i = b.next;
        } else obj[k] = scalar(v);
        while (i < lines.length && !uncomment(lines[i].raw).trim()) i++;
        if (i >= lines.length) break;
        const nl = uncomment(lines[i].raw);
        if (indentOf(nl) !== itemIndent) break;
        const nm = nl.trim().match(KEY);
        if (!nm) throw new Error(`Expected "key: value" on ${at(lines[i])}.`);
        [, k, v = ""] = nm;
        i++;
      }
      items.push(obj);
    }
    doc[key] = items;
  }
  return doc;
}

/** A workflow from its file's text: { name, on, branches, schedule, timeout, steps, environment } or { error }. */
export function parseWorkflow(text, file = "") {
  let d;
  try {
    d = parseYaml(String(text || ""));
  } catch (e) {
    return { error: e.message };
  }
  const fail = (error) => ({ error });
  const on = typeof d.on === "string" ? [d.on] : d.on;
  if (!Array.isArray(on) || !on.length || on.some((e) => typeof e !== "string")) return fail('Say when it runs: on: [push, pull_request, manual, schedule].');
  const bad = on.find((e) => !EVENTS.includes(e));
  if (bad) return fail(`"${bad}" is not an event. Use push, pull_request, manual or schedule.`);
  const branches = d.branches === undefined ? null : typeof d.branches === "string" ? [d.branches] : d.branches;
  if (branches !== null && (!Array.isArray(branches) || branches.some((b) => typeof b !== "string" || !b))) return fail("branches is a list of branch names.");
  const schedule = d.schedule === undefined ? null : String(d.schedule);
  if (on.includes("schedule") && !schedule) return fail('A scheduled workflow needs schedule: "<cron>".');
  if (schedule && nextCron(schedule, Date.now()) === null) return fail(`"${schedule}" is not a cron schedule (minute hour day month weekday).`);
  const timeout = d.timeout === undefined ? 600 : Number(d.timeout);
  if (!Number.isInteger(timeout) || timeout < 10 || timeout > 3600) return fail("timeout is 10 to 3600 seconds.");
  if (!Array.isArray(d.steps) || !d.steps.length) return fail("Give at least one step: steps: - run: <command>.");
  if (d.steps.length > 50) return fail("At most 50 steps.");
  const steps = [];
  for (const s of d.steps) {
    if (!s || typeof s !== "object" || typeof s.run !== "string" || !s.run.trim()) return fail("Every step needs run: <command>.");
    steps.push({ name: typeof s.name === "string" ? s.name : "", run: s.run });
  }
  const environment = d.environment === undefined ? null : String(d.environment);
  if (environment !== null && !/^[A-Za-z0-9._-]{1,50}$/.test(environment)) return fail("environment is a name: letters, digits, . _ and -.");
  const name = typeof d.name === "string" && d.name.trim() ? d.name.trim().slice(0, 100) : file.replace(/^.*\//, "").replace(/\.ya?ml$/, "") || "Workflow";
  return { name, on, branches, schedule, timeout, steps, environment };
}

const glob = (pattern, name) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*")}$`).test(name);

/** Does `event` ({ event, ref }) start workflow `w`? Branch filters apply to pushes; schedules are started by their alarm only. */
export function matches(w, { event, ref }) {
  if (w.error || !w.on.includes(event) || event === "schedule") return false;
  if (event === "push" && w.branches) return w.branches.some((b) => glob(b, ref));
  return true;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The workflow as one command: each step announced, run in order, stopping at the first that fails. */
export function commandOf(w) {
  const parts = ["set -eo pipefail"];
  w.steps.forEach((s, i) => {
    parts.push(`printf '\\n== %s\\n' ${shq(s.name || `Step ${i + 1}`)}`);
    parts.push(s.run);
  });
  return parts.join("\n");
}

function field(spec, lo, hi) {
  const set = new Set();
  for (const part of spec.split(",")) {
    const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
    if (!m) return null;
    let [a, b] = m[1] === "*" ? [lo, hi] : m[1].split("-").map(Number);
    if (b === undefined) b = m[2] ? hi : a;
    const step = m[2] ? Number(m[2]) : 1;
    if (a < lo || b > hi || a > b || step < 1) return null;
    for (let x = a; x <= b; x += step) set.add(x);
  }
  return set;
}

/** The first minute after `from` (ms) that the 5-field cron `spec` fires, in UTC; null when it is not a schedule or never fires within a year. */
export function nextCron(spec, from) {
  const f = String(spec || "").trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, ho, dm, mo, dw] = [field(f[0], 0, 59), field(f[1], 0, 23), field(f[2], 1, 31), field(f[3], 1, 12), field(f[4], 0, 7)];
  if (!mi || !ho || !dm || !mo || !dw) return null;
  if (dw.has(7)) dw.add(0);
  const anyDay = f[2] === "*";
  const anyWeek = f[4] === "*";
  const d = new Date(Math.floor(from / 60000) * 60000 + 60000);
  for (let n = 0; n < 366 * 24 * 60; n++) {
    const dayOk = anyDay && anyWeek ? true : anyDay ? dw.has(d.getUTCDay()) : anyWeek ? dm.has(d.getUTCDate()) : dm.has(d.getUTCDate()) || dw.has(d.getUTCDay());
    if (!mo.has(d.getUTCMonth() + 1) || !dayOk) {
      d.setUTCHours(24, 0, 0, 0);
      continue;
    }
    if (!ho.has(d.getUTCHours())) {
      d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (mi.has(d.getUTCMinutes())) return d.getTime();
    d.setTime(d.getTime() + 60000);
  }
  return null;
}
