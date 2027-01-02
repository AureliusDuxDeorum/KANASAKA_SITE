/**
 * Dependency audit (Security & quality): the repo's lockfiles give exact package versions, and the open OSV database (https://osv.dev,
 * no key) says which have known advisories. Only exact versions are checked -- a range in requirements.txt is not a version anyone runs.
 *
 *   npm        package-lock.json (lockfile v2/v3 "packages", v1 "dependencies")
 *   PyPI       requirements*.txt (name==version), poetry.lock
 *   crates.io  Cargo.lock (registry crates)
 *   Go         go.mod (require lines)
 */
export const OSV = "https://api.osv.dev";
const MAX_PACKAGES = 3000;

const base = (p) => p.split("/").pop();
const inVendored = (p) => /(^|\/)(node_modules|vendor|\.venv|venv|target|dist)\//.test(p);

/** The lockfiles among a repo's paths (not inside vendored or built folders). */
export function lockfilesIn(paths) {
  return paths.filter((p) => !inVendored(p) && /^(package-lock\.json|Cargo\.lock|poetry\.lock|go\.mod|requirements[\w.-]*\.txt)$/.test(base(p)));
}

/** Exact packages from one lockfile: [{ ecosystem, name, version }]. Unreadable files give none. */
export function packagesFrom(path, text) {
  const name = base(path);
  const out = [];
  const add = (ecosystem, n, v) => n && v && /^[A-Za-z0-9][\w.+~-]*$/.test(v) && out.push({ ecosystem, name: n, version: v });
  try {
    if (name === "package-lock.json") {
      const j = JSON.parse(text);
      if (j.packages) {
        for (const [k, v] of Object.entries(j.packages)) if (k && !v.link && v.version) add("npm", v.name || k.slice(k.lastIndexOf("node_modules/") + 13), v.version);
      } else if (j.dependencies) {
        const walk = (deps) => {
          for (const [n, v] of Object.entries(deps || {})) {
            if (v.version && !/^(file|link|git|github):/.test(v.version)) add("npm", n, v.version);
            walk(v.dependencies);
          }
        };
        walk(j.dependencies);
      }
    } else if (name === "Cargo.lock" || name === "poetry.lock") {
      for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
        const field = (k) => (block.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m")) || [])[1];
        if (name === "Cargo.lock" && !(field("source") || "").startsWith("registry+")) continue;
        add(name === "Cargo.lock" ? "crates.io" : "PyPI", field("name"), field("version"));
      }
    } else if (name === "go.mod") {
      let inBlock = false;
      for (const raw of text.split("\n")) {
        const line = raw.replace(/\/\/.*$/, "").trim();
        if (/^require\s*\($/.test(line)) inBlock = true;
        else if (inBlock && line === ")") inBlock = false;
        else {
          const entry = inBlock ? line : line.startsWith("require ") ? line.slice(8).trim() : "";
          const m = entry.match(/^([^\s]+)\s+v([^\s]+)$/);
          if (m) add("Go", m[1], m[2]);
        }
      }
    } else if (/^requirements/.test(name)) {
      for (const raw of text.split("\n")) {
        const m = raw.replace(/#.*$/, "").split(";")[0].trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*==\s*([^\s,]+)$/);
        if (m) add("PyPI", m[1].toLowerCase(), m[2]);
      }
    }
  } catch {
    return [];
  }
  const seen = new Set();
  return out.filter((p) => (seen.has(`${p.ecosystem}:${p.name}@${p.version}`) ? false : seen.add(`${p.ecosystem}:${p.name}@${p.version}`)));
}

const SEVERITIES = ["critical", "high", "moderate", "low"];
function severityOf(v) {
  const s = String(v?.database_specific?.severity || "").toLowerCase();
  if (SEVERITIES.includes(s)) return s;
  if (s === "medium") return "moderate";
  const cvss = (v?.severity || []).map((x) => Number((String(x.score).match(/^(\d+(\.\d+)?)$/) || [])[1])).find((n) => !Number.isNaN(n));
  if (cvss !== undefined) return cvss >= 9 ? "critical" : cvss >= 7 ? "high" : cvss >= 4 ? "moderate" : "low";
  return "unknown";
}

/** The first version an advisory says fixes this package, or "". */
function fixedFor(v, pkg) {
  for (const a of v?.affected || []) {
    if (a.package?.name !== pkg.name || (a.package?.ecosystem && a.package.ecosystem !== pkg.ecosystem)) continue;
    for (const r of a.ranges || []) for (const e of r.events || []) if (e.fixed) return String(e.fixed);
  }
  return "";
}

/**
 * Asks OSV about `packages` ([{ ecosystem, name, version, path }]). Returns findings
 * [{ ecosystem, name, version, path, advisory, aliases, summary, severity, fixed }]. Throws when OSV cannot be reached, so a failed audit is
 * never mistaken for a clean one.
 */
export async function audit(packages, { fetch: get = fetch, batch = 500, base = OSV } = {}) {
  const list = packages.slice(0, MAX_PACKAGES);
  const hits = [];
  for (let i = 0; i < list.length; i += batch) {
    const part = list.slice(i, i + batch);
    const r = await get(`${base}/v1/querybatch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ queries: part.map((p) => ({ package: { ecosystem: p.ecosystem, name: p.name }, version: p.version })) }) });
    if (!r.ok) throw new Error(`The advisory database did not answer (${r.status}).`);
    const j = await r.json();
    (j.results || []).forEach((res, k) => {
      for (const v of res?.vulns || []) hits.push({ pkg: part[k], id: v.id });
    });
  }
  const details = new Map();
  for (const id of new Set(hits.map((h) => h.id))) {
    if (!/^[A-Za-z0-9._:-]{3,80}$/.test(id)) continue;
    const r = await get(`${base}/v1/vulns/${encodeURIComponent(id)}`);
    details.set(id, r.ok ? await r.json() : { id });
  }
  return hits
    .filter((h) => details.has(h.id))
    .map(({ pkg, id }) => {
      const v = details.get(id);
      return {
        ecosystem: pkg.ecosystem,
        name: pkg.name,
        version: pkg.version,
        path: pkg.path || "",
        advisory: id,
        aliases: (v.aliases || []).filter((a) => typeof a === "string").slice(0, 5),
        summary: String(v.summary || v.details || "").split("\n")[0].slice(0, 300),
        severity: severityOf(v),
        fixed: fixedFor(v, pkg),
      };
    });
}
