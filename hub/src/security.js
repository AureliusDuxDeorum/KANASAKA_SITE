/**
 * Security & quality (plan Phase 3): secret scanning. Every push is scanned line by line (the lines it adds); what looks like a credential is
 * recorded as a finding with its place and a redacted form -- never the secret itself. One finding per secret per file; people dismiss it
 * (revoked, false positive, used in tests) or reopen it.
 */
import { IssueError } from "./issues.js";

export const SECURITY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS findings (id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, path TEXT NOT NULL,
    line INTEGER NOT NULL, redacted TEXT NOT NULL, sha TEXT NOT NULL, ref TEXT NOT NULL, found_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open',
    reason TEXT, dismissed_by TEXT, dismissed_at INTEGER);
  CREATE TABLE IF NOT EXISTS scan_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT NOT NULL, old TEXT NOT NULL, new TEXT NOT NULL);
`;

export const REASONS = { revoked: "Revoked", false_positive: "Not a secret", tests: "Used in tests" };

const PATTERNS = [
  ["AWS access key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["Private key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g],
  ["Stripe secret key", /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
  ["OpenAI API key", /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/g],
  ["KANASAKA token", /\bks(?:gt|at|rt|st)_[A-Za-z0-9_-]{30,}\b/g],
];

const redact = (s) => (s.startsWith("-----") ? s : s.length <= 8 ? "*".repeat(s.length) : s.slice(0, 4) + "*".repeat(Math.max(4, s.length - 6)) + s.slice(-2));

/** What in `text` looks like a secret: [{ kind, match, redacted }]. */
export function findSecrets(text) {
  const out = [];
  for (const [kind, re] of PATTERNS) for (const m of String(text).matchAll(re)) out.push({ kind, match: m[0], redacted: redact(m[0]) });
  return out;
}

/**
 * Records findings from a diff's files (repo-ops fileDiff shape: hunks with newStart and [op, text] lines). Returns how many are new.
 */
export function recordFindings(sql, files, { sha, ref }) {
  let added = 0;
  for (const f of files || []) {
    for (const h of f.hunks || []) {
      let n = h.newStart;
      for (const [op, text] of h.lines) {
        if (op === "+") {
          for (const hit of findSecrets(text)) {
            const fingerprint = `${hit.kind}\n${f.path}\n${fp(hit.match)}`;
            const exists = sql.exec("SELECT 1 AS x FROM findings WHERE fingerprint = ?", fingerprint).toArray().length;
            if (exists) continue;
            sql.exec("INSERT INTO findings (fingerprint, kind, path, line, redacted, sha, ref, found_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", fingerprint, hit.kind, f.path, n, hit.redacted, sha, ref, Date.now());
            added++;
          }
        }
        if (op !== "-") n++;
      }
    }
  }
  return added;
}

/** A short, non-reversible tag for a secret (FNV-1a, twice): enough to tell two secrets apart, nothing to recover one. */
function fp(s) {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ s.charCodeAt(s.length - 1 - i), 0x811c9dc5) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

const shape = (r) => ({ id: r.id, kind: r.kind, path: r.path, line: r.line, redacted: r.redacted, sha: r.sha, ref: r.ref, found_at: r.found_at, state: r.state, reason: r.reason, dismissed_by: r.dismissed_by, dismissed_at: r.dismissed_at });

export function listFindings(sql, { state = "open" } = {}) {
  const list = state === "all" ? sql.exec("SELECT * FROM findings ORDER BY found_at DESC LIMIT 500").toArray() : sql.exec("SELECT * FROM findings WHERE state = ? ORDER BY found_at DESC LIMIT 500", state === "dismissed" ? "dismissed" : "open").toArray();
  const counts = Object.fromEntries(sql.exec("SELECT state, COUNT(*) AS n FROM findings GROUP BY state").toArray().map((r) => [r.state, r.n]));
  return { findings: list.map(shape), counts: { open: counts.open || 0, dismissed: counts.dismissed || 0 } };
}

export function setFinding(sql, who, id, { state, reason }) {
  const f = sql.exec("SELECT * FROM findings WHERE id = ?", Number(id)).toArray()[0];
  if (!f) throw new IssueError(404, "There is no such finding.");
  if (state === "dismissed") {
    if (!REASONS[reason]) throw new IssueError(400, "Say why: revoked, false_positive or tests.");
    sql.exec("UPDATE findings SET state = 'dismissed', reason = ?, dismissed_by = ?, dismissed_at = ? WHERE id = ?", reason, who.name, Date.now(), f.id);
  } else if (state === "open") sql.exec("UPDATE findings SET state = 'open', reason = NULL, dismissed_by = NULL, dismissed_at = NULL WHERE id = ?", f.id);
  else throw new IssueError(400, "A finding is open or dismissed.");
  return shape(sql.exec("SELECT * FROM findings WHERE id = ?", f.id).toArray()[0]);
}

// ── Dependencies (deps.js): advisories for the exact versions in the default branch's lockfiles ──

export const DEPS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS dep_findings (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, ecosystem TEXT NOT NULL, name TEXT NOT NULL,
    version TEXT NOT NULL, path TEXT NOT NULL, advisory TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', summary TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL DEFAULT 'unknown', fixed TEXT NOT NULL DEFAULT '', found_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'open', reason TEXT, dismissed_by TEXT, dismissed_at INTEGER);
  CREATE TABLE IF NOT EXISTS dep_audits (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, packages INTEGER NOT NULL, files TEXT NOT NULL,
    found INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, error TEXT);
`;
export const DEP_REASONS = { not_used: "Vulnerable code not used", accepted: "Risk accepted", no_fix: "No fix yet" };
const SEVERITY_ORDER = "CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'moderate' THEN 2 WHEN 'low' THEN 3 ELSE 4 END";

/**
 * Records one audit's findings: new ones open; ones seen before keep their state (a fixed one that is back opens again); open ones no
 * longer found are marked fixed. Returns how many are new.
 */
export function recordAudit(sql, findings) {
  const now = Date.now();
  let added = 0;
  const seen = new Set();
  for (const f of findings) {
    const key = `${f.ecosystem}\n${f.name}\n${f.version}\n${f.advisory}\n${f.path}`;
    seen.add(key);
    const cur = sql.exec("SELECT id, state FROM dep_findings WHERE key = ?", key).toArray()[0];
    if (!cur) {
      sql.exec(
        "INSERT INTO dep_findings (key, ecosystem, name, version, path, advisory, aliases, summary, severity, fixed, found_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        key, f.ecosystem, f.name, f.version, f.path, f.advisory, JSON.stringify(f.aliases || []), f.summary || "", f.severity || "unknown", f.fixed || "", now, now,
      );
      added++;
    } else sql.exec("UPDATE dep_findings SET last_seen = ?, severity = ?, fixed = ?, summary = ?, state = CASE WHEN state = 'fixed' THEN 'open' ELSE state END WHERE id = ?", now, f.severity || "unknown", f.fixed || "", f.summary || "", cur.id);
  }
  for (const r of sql.exec("SELECT id, key FROM dep_findings WHERE state = 'open'").toArray()) if (!seen.has(r.key)) sql.exec("UPDATE dep_findings SET state = 'fixed' WHERE id = ?", r.id);
  return added;
}

const depShape = (r) => ({ id: r.id, ecosystem: r.ecosystem, name: r.name, version: r.version, path: r.path, advisory: r.advisory, aliases: JSON.parse(r.aliases || "[]"), summary: r.summary, severity: r.severity, fixed: r.fixed, found_at: r.found_at, last_seen: r.last_seen, state: r.state, reason: r.reason, dismissed_by: r.dismissed_by });

export function listDeps(sql, { state = "open" } = {}) {
  const st = ["open", "dismissed", "fixed"].includes(state) ? state : "open";
  const list = sql.exec(`SELECT * FROM dep_findings WHERE state = ? ORDER BY ${SEVERITY_ORDER}, name LIMIT 500`, st).toArray();
  const counts = Object.fromEntries(sql.exec("SELECT state, COUNT(*) AS n FROM dep_findings GROUP BY state").toArray().map((r) => [r.state, r.n]));
  return { findings: list.map(depShape), counts: { open: counts.open || 0, dismissed: counts.dismissed || 0, fixed: counts.fixed || 0 } };
}

export function setDep(sql, who, id, { state, reason }) {
  const f = sql.exec("SELECT * FROM dep_findings WHERE id = ?", Number(id)).toArray()[0];
  if (!f) throw new IssueError(404, "There is no such finding.");
  if (f.state === "fixed") throw new IssueError(409, "This one is already fixed.");
  if (state === "dismissed") {
    if (!DEP_REASONS[reason]) throw new IssueError(400, "Say why: not_used, accepted or no_fix.");
    sql.exec("UPDATE dep_findings SET state = 'dismissed', reason = ?, dismissed_by = ?, dismissed_at = ? WHERE id = ?", reason, who.name, Date.now(), f.id);
  } else if (state === "open") sql.exec("UPDATE dep_findings SET state = 'open', reason = NULL, dismissed_by = NULL, dismissed_at = NULL WHERE id = ?", f.id);
  else throw new IssueError(400, "A finding is open or dismissed.");
  return depShape(sql.exec("SELECT * FROM dep_findings WHERE id = ?", f.id).toArray()[0]);
}

const MAX_AUDIT_RUNS = 100;

/** One audit in the history (the Audit history page); only the last 100 are kept. */
export function recordAuditRun(sql, { at, packages, files, found = 0, added = 0, error = null }) {
  sql.exec("INSERT INTO dep_audits (at, packages, files, found, added, error) VALUES (?, ?, ?, ?, ?, ?)", at, packages, JSON.stringify(files || []), found || 0, added || 0, error);
  sql.exec(`DELETE FROM dep_audits WHERE id NOT IN (SELECT id FROM dep_audits ORDER BY id DESC LIMIT ${MAX_AUDIT_RUNS})`);
}

export function listAuditRuns(sql) {
  return sql
    .exec("SELECT * FROM dep_audits ORDER BY id DESC")
    .toArray()
    .map((r) => ({ id: r.id, at: r.at, packages: r.packages, files: JSON.parse(r.files || "[]"), found: r.found, added: r.added, error: r.error }));
}
