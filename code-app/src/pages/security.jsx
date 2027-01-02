/**
 * Security & quality (plan Phase 3, redesign R6): how the repo is guarded (license, README, protected default branch, workflows, last run),
 * the secrets found in pushes (redacted), the dependency audit (OSV advisories for the exact versions in the default branch's lockfiles),
 * every package in those lockfiles, the security policy (SECURITY.md) and the audit history. Findings are dismissed with a reason or
 * reopened. Reading needs read; dismissing and running the audit need write.
 *   /cloud/<o>/<r>/security[/secrets[/<id>]|/dependencies|/advisories/<id>|/packages|/policy|/history]
 */
import { useMemo, useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { RepoFrame } from "../components/frame.jsx";
import { Black, Button, Empty, ErrorState, Facts, FilterBar, List, Loading, NotFound, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { useData } from "./common.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const DEP_REASONS = [
  ["not_used", "Not used"],
  ["accepted", "Risk accepted"],
  ["no_fix", "No fix yet"],
];
const REASONS = [
  ["revoked", "Revoked"],
  ["false_positive", "Not a secret"],
  ["tests", "Used in tests"],
];
const SEVERITY_MARK = { critical: "failed", high: "failed", moderate: "draft", low: "open", unknown: "open" };
const advisoryUrl = (id) => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;
const reasonWord = (list, k) => list.find(([x]) => x === k)?.[1] || k;

const PAGES = [
  ["", "Overview"],
  ["secrets", "Secrets"],
  ["dependencies", "Dependencies"],
  ["packages", "Packages"],
  ["policy", "Policy"],
  ["history", "Audit history"],
];
const PAGE_OF = { advisories: "dependencies" };

export function SecuritySection({ owner, repo, info, rest = [] }) {
  const [part, id] = rest;
  const props = { owner, repo, info, base: repoPath(owner, repo, "security") };
  let body;
  if (!part) body = <Overview {...props} />;
  else if (part === "secrets" && !id) body = <Secrets {...props} />;
  else if (part === "secrets" && /^\d{1,12}$/.test(id) && rest.length === 2) body = <Secret {...props} id={Number(id)} />;
  else if (part === "dependencies" && !id) body = <Dependencies {...props} />;
  else if (part === "advisories" && /^\d{1,12}$/.test(id || "") && rest.length === 2) body = <Advisory {...props} id={Number(id)} />;
  else if (part === "packages" && !id) body = <Packages {...props} />;
  else if (part === "policy" && !id) body = <Policy {...props} />;
  else if (part === "history" && !id) body = <History {...props} />;
  else body = <NotFound />;
  const current = PAGE_OF[part] ?? part ?? "";
  return (
    <RepoFrame owner={owner} repo={repo} section="security">
      <nav class="code-subnav code-scroll" aria-label="Security">
        {PAGES.map(([p, label]) => (
          <a key={p} href={`${props.base}${p ? `/${p}` : ""}`} aria-current={p === current ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {body}
    </RepoFrame>
  );
}

/** The security page's data, for a secrets state and a dependencies state. */
function useSecurity(owner, repo, state = "open", depState = "open") {
  return useData(() => api(`${repoApi(owner, repo, "security")}?state=${state}&deps=${depState}`), `${owner}/${repo}:security:${state}:${depState}`);
}

function Overview({ owner, repo, base }) {
  const data = useSecurity(owner, repo);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Security" />;
  if (!data.data) return <Loading rows={5} />;
  const d = data.data;
  const health = {
    license: ["License", repoPath(owner, repo, "settings")],
    readme: ["README", repoPath(owner, repo, "code")],
    protection: [`${d.branch} protected`, `${repoPath(owner, repo, "settings")}#branches`],
    workflows: ["Workflows", repoPath(owner, repo, "actions")],
    checks: [`Last run on ${d.branch}`, repoPath(owner, repo, "actions")],
  };
  return (
    <>
      <Facts
        items={[
          ["Secrets open", d.counts.open],
          ["Advisories open", d.deps.counts.open],
          ["Packages", d.deps.audit && !d.deps.audit.error ? d.deps.audit.packages : "—"],
          ["Last audit", d.deps.audit ? ago(d.deps.audit.at) : "never"],
        ]}
      />
      <section class="code-section" aria-label="Health">
        <h2 class="code-section-title">Health</h2>
        <List label="Health">
          {d.health.map((h) => (
            <Row key={h.id} href={health[h.id][1]} mark={<StatusMark status={h.ok === null ? "draft" : h.ok ? "passed" : "failed"} />} title={health[h.id][0]} meta={[h.detail]} />
          ))}
        </List>
      </section>
      {d.deps.findings.length ? (
        <section class="code-section" aria-label="Open advisories">
          <h2 class="code-section-title">
            <a href={`${base}/dependencies`}>Open advisories</a>
          </h2>
          <List label="Open advisories">
            {d.deps.findings.slice(0, 5).map((f) => (
              <Row key={f.id} href={`${base}/advisories/${f.id}`} mark={<StatusMark status={SEVERITY_MARK[f.severity] || "open"} />} title={`${f.name} ${f.version}`} meta={[f.severity, f.advisory]} end={ago(f.found_at)} />
            ))}
          </List>
        </section>
      ) : null}
      {d.findings.length ? (
        <section class="code-section" aria-label="Open secrets">
          <h2 class="code-section-title">
            <a href={`${base}/secrets`}>Open secrets</a>
          </h2>
          <List label="Open secrets">
            {d.findings.slice(0, 5).map((f) => (
              <Row key={f.id} href={`${base}/secrets/${f.id}`} mark={<StatusMark status="failed" />} title={f.kind} meta={[`${f.path}:${f.line}`]} end={ago(f.found_at)} />
            ))}
          </List>
        </section>
      ) : null}
    </>
  );
}

/** Dismiss with a reason, or reopen. */
function DismissControl({ reasons, state, label, onDismiss, onReopen }) {
  if (state === "fixed") return null;
  return state === "open" ? (
    <Select class="code-select code-select--small" value="" onChange={(e) => e.currentTarget.value && onDismiss(e.currentTarget.value)} aria-label={label}>
      <option value="">Dismiss</option>
      {reasons.map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </Select>
  ) : (
    <button type="button" class="code-linkbtn" onClick={onReopen}>
      Reopen
    </button>
  );
}

function Secrets({ owner, repo, info, base }) {
  const [state, setState] = useState("open");
  const data = useSecurity(owner, repo, state);
  const write = may(info, "write");
  const set = (id, body) => api(repoApi(owner, repo, `security/${id}`), { method: "POST", body }).then(() => data.reload(), (e) => toast(e.message, "error"));
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Secrets" />;
  if (!data.data) return <Loading rows={4} />;
  const d = data.data;
  return (
    <>
      <div class="code-toolbar">
        <Toggle
          label="State"
          value={state}
          onChange={setState}
          options={[
            ["open", `Open ${d.counts.open}`],
            ["dismissed", `Dismissed ${d.counts.dismissed}`],
          ]}
        />
      </div>
      {d.findings.length === 0 ? (
        <Empty title={state === "open" ? "No secrets found" : "None dismissed"} />
      ) : (
        <List label="Secrets">
          {d.findings.map((f) => (
            <Row
              key={f.id}
              href={`${base}/secrets/${f.id}`}
              mark={<StatusMark status={f.state === "open" ? "failed" : "closed"} />}
              title={f.kind}
              meta={[`${f.path}:${f.line}`, f.redacted, f.ref, f.state === "dismissed" ? `${reasonWord(REASONS, f.reason)} · ${f.dismissed_by}` : null]}
              end={
                write ? (
                  <span class="code-actions" onClick={(e) => e.preventDefault()}>
                    <DismissControl reasons={REASONS} state={f.state} label={`Dismiss ${f.kind}`} onDismiss={(r) => set(f.id, { state: "dismissed", reason: r })} onReopen={() => set(f.id, { state: "open" })} />
                  </span>
                ) : (
                  ago(f.found_at)
                )
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

/** One secret finding: where, what (redacted), and its state. */
function Secret({ owner, repo, info, base, id }) {
  const open = useSecurity(owner, repo, "open");
  const dismissed = useSecurity(owner, repo, "dismissed");
  const set = (body) => api(repoApi(owner, repo, `security/${id}`), { method: "POST", body }).then(() => (open.reload(), dismissed.reload()), (e) => toast(e.message, "error"));
  if (open.error) return <ErrorState error={open.error} onRetry={open.reload} what="This finding" />;
  if (!open.data || !dismissed.data) return <Loading rows={4} />;
  const f = [...open.data.findings, ...dismissed.data.findings].find((x) => x.id === id);
  if (!f) return <Empty title="There is no such finding" action={{ label: "Secrets", href: `${base}/secrets` }} />;
  const file = `${repoPath(owner, repo, "code")}/blob?ref=${encodeURIComponent(f.sha)}&path=${encodeURIComponent(f.path)}#L${f.line}`;
  return (
    <>
      <div class="code-toolbar">
        <h2 class="code-section-title">
          <StatusMark status={f.state === "open" ? "failed" : "closed"} /> {f.kind}
        </h2>
        {may(info, "write") ? <DismissControl reasons={REASONS} state={f.state} label={`Dismiss ${f.kind}`} onDismiss={(r) => set({ state: "dismissed", reason: r })} onReopen={() => set({ state: "open" })} /> : null}
      </div>
      <Facts compact items={[["State", f.state === "open" ? "Open" : `Dismissed: ${reasonWord(REASONS, f.reason)}`], ["File", `${f.path}:${f.line}`], ["Branch", f.ref], ["Commit", f.sha.slice(0, 7)], ["Found", ago(f.found_at)]]} />
      <Black label="Found (redacted)">{f.redacted}</Black>
      <p>
        <Button variant="secondary" href={file}>
          Open the file there
        </Button>
      </p>
    </>
  );
}

function Dependencies({ owner, repo, info, base }) {
  const [depState, setDepState] = useState("open");
  const [auditing, setAuditing] = useState(false);
  const data = useSecurity(owner, repo, "open", depState);
  const write = may(info, "write");
  const setDep = (id, body) => api(repoApi(owner, repo, `security/deps/${id}`), { method: "POST", body }).then(() => data.reload(), (e) => toast(e.message, "error"));
  const runAudit = () => {
    setAuditing(true);
    api(repoApi(owner, repo, "security/audit"), { method: "POST", body: {} })
      .then(() => data.reload(), (e) => toast(e.message, "error"))
      .finally(() => setAuditing(false));
  };
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Dependencies" />;
  if (!data.data) return <Loading rows={4} />;
  const d = data.data.deps;
  return (
    <>
      <div class="code-toolbar">
        <Toggle
          label="State"
          value={depState}
          onChange={setDepState}
          options={[
            ["open", `Open ${d.counts.open}`],
            ["dismissed", `Dismissed ${d.counts.dismissed}`],
            ["fixed", `Fixed ${d.counts.fixed}`],
          ]}
        />
        {write ? (
          <Button variant="secondary" disabled={auditing} onClick={runAudit}>
            {auditing ? "Auditing" : "Audit now"}
          </Button>
        ) : null}
      </div>
      {d.audit ? (
        <p class="code-mono">
          {d.audit.error
            ? `Not checked: ${d.audit.error}`
            : `${d.audit.packages} ${d.audit.packages === 1 ? "package" : "packages"} in ${d.audit.files.length} ${d.audit.files.length === 1 ? "lockfile" : "lockfiles"} · ${ago(d.audit.at)}`}
        </p>
      ) : null}
      {d.findings.length === 0 ? (
        <Empty title={!d.audit ? "Not audited yet" : depState === "open" ? (d.audit.files.length ? "No known advisories" : "No lockfiles") : depState === "fixed" ? "None fixed" : "None dismissed"} />
      ) : (
        <List label="Dependency advisories">
          {d.findings.map((f) => (
            <Row
              key={f.id}
              href={`${base}/advisories/${f.id}`}
              mark={<StatusMark status={f.state === "open" ? SEVERITY_MARK[f.severity] || "open" : f.state === "fixed" ? "passed" : "closed"} />}
              title={`${f.name} ${f.version}`}
              meta={[f.severity, f.advisory, f.fixed ? `fixed in ${f.fixed}` : "no fixed version", f.path, f.state === "dismissed" ? `${reasonWord(DEP_REASONS, f.reason)} · ${f.dismissed_by}` : null]}
              end={
                write && f.state !== "fixed" ? (
                  <span class="code-actions" onClick={(e) => e.preventDefault()}>
                    <DismissControl reasons={DEP_REASONS} state={f.state} label={`Dismiss ${f.advisory} in ${f.name}`} onDismiss={(r) => setDep(f.id, { state: "dismissed", reason: r })} onReopen={() => setDep(f.id, { state: "open" })} />
                  </span>
                ) : (
                  ago(f.found_at)
                )
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

/** One advisory in one package: what, how bad, where, the fixed version, and its state. */
function Advisory({ owner, repo, info, base, id }) {
  const all = useData(
    () => Promise.all(["open", "dismissed", "fixed"].map((st) => api(`${repoApi(owner, repo, "security")}?state=open&deps=${st}`))).then((xs) => xs.flatMap((x) => x.deps.findings)),
    `${owner}/${repo}:advisory:${id}`,
  );
  const set = (body) => api(repoApi(owner, repo, `security/deps/${id}`), { method: "POST", body }).then(() => all.reload(), (e) => toast(e.message, "error"));
  if (all.error) return <ErrorState error={all.error} onRetry={all.reload} what="This advisory" />;
  if (!all.data) return <Loading rows={4} />;
  const f = all.data.find((x) => x.id === id);
  if (!f) return <Empty title="There is no such advisory" action={{ label: "Dependencies", href: `${base}/dependencies` }} />;
  return (
    <>
      <div class="code-toolbar">
        <h2 class="code-section-title">
          <StatusMark status={f.state === "open" ? SEVERITY_MARK[f.severity] || "open" : f.state === "fixed" ? "passed" : "closed"} /> {f.name} {f.version}
        </h2>
        {may(info, "write") ? <DismissControl reasons={DEP_REASONS} state={f.state} label={`Dismiss ${f.advisory}`} onDismiss={(r) => set({ state: "dismissed", reason: r })} onReopen={() => set({ state: "open" })} /> : null}
      </div>
      <Facts
        compact
        items={[
          ["Advisory", f.advisory],
          ["Severity", f.severity],
          ["Fixed in", f.fixed || "—"],
          ["Ecosystem", f.ecosystem],
          ["Lockfile", f.path],
          ["State", f.state === "dismissed" ? `Dismissed: ${reasonWord(DEP_REASONS, f.reason)}` : f.state === "fixed" ? "Fixed" : "Open"],
          ["Found", ago(f.found_at)],
          ...(f.aliases.length ? [["Also", f.aliases.join(", ")]] : []),
        ]}
      />
      {f.summary ? <p>{f.summary}</p> : null}
      <p class="code-actions">
        <Button variant="secondary" href={advisoryUrl(f.advisory)} target="_blank" rel="noopener noreferrer">
          OSV
        </Button>
        <Button variant="secondary" href={`${repoPath(owner, repo, "code")}/blob?path=${encodeURIComponent(f.path)}`}>
          Lockfile
        </Button>
      </p>
    </>
  );
}

/** Every package in the default branch's lockfiles; those with an open advisory first. */
function Packages({ owner, repo, base }) {
  const data = useData(() => api(repoApi(owner, repo, "security/packages")), `${owner}/${repo}:packages`);
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (data.data?.packages || []).filter((p) => !n || p.name.toLowerCase().includes(n)).sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
  }, [data.data, q]);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Packages" />;
  if (!data.data) return <Loading rows={6} />;
  if (!data.data.packages.length) return <Empty title="No lockfiles" />;
  return (
    <>
      <Facts items={[["Packages", data.data.packages.length], ["Lockfiles", data.data.files.length], ["With advisories", data.data.packages.filter((p) => p.open).length]]} />
      <div class="code-filter">
        <FilterBar query={q} onQuery={setQ} placeholder="Find a package" />
      </div>
      <List label="Packages">
        {shown.slice(0, 300).map((p) => (
          <Row
            key={`${p.ecosystem}:${p.name}:${p.version}:${p.path}`}
            href={p.open ? `${base}/dependencies` : undefined}
            mark={<StatusMark status={p.open ? "failed" : "passed"} />}
            title={`${p.name} ${p.version}`}
            meta={[p.ecosystem, p.path, p.open ? `${p.open} open` : null]}
          />
        ))}
      </List>
      {shown.length > 300 ? <p class="code-mono">First 300 of {shown.length}</p> : null}
    </>
  );
}

const POLICY_PATHS = ["SECURITY.md", ".cloud/SECURITY.md", ".github/SECURITY.md"];

/** The repo's security policy, from SECURITY.md. */
function Policy({ owner, repo, info }) {
  const file = useData(async () => {
    for (const p of POLICY_PATHS) {
      const b = await api(`${repoApi(owner, repo, "blob")}?path=${encodeURIComponent(p)}`).catch(() => null);
      if (b?.encoding === "utf8") return { path: p, content: b.content };
    }
    return { path: null };
  }, `${owner}/${repo}:policy`);
  if (file.error) return <ErrorState error={file.error} onRetry={file.reload} what="The policy" />;
  if (!file.data) return <Loading rows={4} />;
  if (!file.data.path)
    return <Empty title="No security policy" action={may(info, "write") ? { label: "Add SECURITY.md", href: `${repoPath(owner, repo, "code")}/new?path=` } : null} />;
  return (
    <>
      <p class="code-mono">
        <a href={`${repoPath(owner, repo, "code")}/blob?path=${encodeURIComponent(file.data.path)}`}>{file.data.path}</a>
      </p>
      <Markdown source={file.data.content} class="prose code-readme code-readme--page" />
    </>
  );
}

/** Every dependency audit, newest first. */
function History({ owner, repo }) {
  const data = useData(() => api(repoApi(owner, repo, "security/history")), `${owner}/${repo}:audit-history`);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Audit history" />;
  if (!data.data) return <Loading rows={4} />;
  if (!data.data.audits.length) return <Empty title="No audits yet" />;
  return (
    <List label="Audits">
      {data.data.audits.map((a) => (
        <Row
          key={a.id}
          mark={<StatusMark status={a.error ? "failed" : a.found ? "draft" : "passed"} />}
          title={a.error ? "Not checked" : `${a.found} ${a.found === 1 ? "advisory" : "advisories"}`}
          meta={a.error ? [a.error] : [`${a.packages} packages`, a.files.join(", ") || "no lockfiles", a.added ? `${a.added} new` : null]}
          end={ago(a.at)}
        />
      ))}
    </List>
  );
}
