/**
 * Security & quality (plan Phase 3): how the repo is guarded (license, README, protected default branch, workflows, last run), the secrets
 * found in pushes (redacted), and the dependency audit: known advisories (OSV) for the exact versions in the default branch's lockfiles.
 * Findings are dismissed with a reason or reopened. Reading needs read; dismissing and running the audit need write.
 */
import { useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { RepoFrame } from "../components/frame.jsx";
import { Button, Empty, ErrorState, List, Loading, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { useData } from "./common.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const DEP_REASONS = [
  ["not_used", "Not used"],
  ["accepted", "Risk accepted"],
  ["no_fix", "No fix yet"],
];
const SEVERITY_MARK = { critical: "failed", high: "failed", moderate: "draft", low: "open", unknown: "open" };
const advisoryUrl = (id) => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;

const REASONS = [
  ["revoked", "Revoked"],
  ["false_positive", "Not a secret"],
  ["tests", "Used in tests"],
];

export function SecuritySection({ owner, repo, info }) {
  const [state, setState] = useState("open");
  const [depState, setDepState] = useState("open");
  const [auditing, setAuditing] = useState(false);
  const data = useData(() => api(`${repoApi(owner, repo, "security")}?state=${state}&deps=${depState}`), `${owner}/${repo}:security:${state}:${depState}`);
  const runAudit = () => {
    setAuditing(true);
    api(repoApi(owner, repo, "security/audit"), { method: "POST", body: {} })
      .then(() => data.reload(), (e) => toast(e.message, "error"))
      .finally(() => setAuditing(false));
  };
  const setDep = (id, body) => api(repoApi(owner, repo, `security/deps/${id}`), { method: "POST", body }).then(() => data.reload(), (e) => toast(e.message, "error"));
  const write = may(info, "write");
  const set = (id, body) => api(repoApi(owner, repo, `security/${id}`), { method: "POST", body }).then(() => data.reload(), (e) => toast(e.message, "error"));
  let body;
  if (data.error) body = <ErrorState error={data.error} onRetry={data.reload} what="Security" />;
  else if (!data.data) body = <Loading rows={5} />;
  else {
    const d = data.data;
    const health = {
      license: ["License", "settings", null],
      readme: ["README", "code", null],
      protection: [`${d.branch} protected`, "settings#branches", null],
      workflows: ["Workflows", "actions", null],
      checks: [`Last run on ${d.branch}`, "actions", null],
    };
    body = (
      <>
        <section class="code-section code-section--first" aria-label="Health">
          <h2 class="code-section-title">Health</h2>
          <List label="Health">
            {d.health.map((h) => (
              <Row
                key={h.id}
                href={repoPath(owner, repo, health[h.id][1])}
                mark={<StatusMark status={h.ok === null ? "draft" : h.ok ? "passed" : "failed"} />}
                title={health[h.id][0]}
                meta={[h.detail]}
              />
            ))}
          </List>
        </section>
        <section class="code-section" aria-label="Dependencies">
          <div class="code-toolbar">
            <h2 class="code-section-title">Dependencies</h2>
            <span class="code-actions">
              <Toggle
                label="State"
                value={depState}
                onChange={setDepState}
                options={[
                  ["open", `Open ${d.deps.counts.open}`],
                  ["dismissed", `Dismissed ${d.deps.counts.dismissed}`],
                  ["fixed", `Fixed ${d.deps.counts.fixed}`],
                ]}
              />
              {write ? (
                <Button variant="secondary" disabled={auditing} onClick={runAudit}>
                  {auditing ? "Auditing" : "Audit now"}
                </Button>
              ) : null}
            </span>
          </div>
          {d.deps.audit ? (
            <p class="code-mono">
              {d.deps.audit.error
                ? `Not checked: ${d.deps.audit.error}`
                : `${d.deps.audit.packages} ${d.deps.audit.packages === 1 ? "package" : "packages"} in ${d.deps.audit.files.length} ${d.deps.audit.files.length === 1 ? "lockfile" : "lockfiles"} · ${ago(d.deps.audit.at)}`}
            </p>
          ) : null}
          {d.deps.findings.length === 0 ? (
            <Empty title={!d.deps.audit ? "Not audited yet" : depState === "open" ? (d.deps.audit.files.length ? "No known advisories" : "No lockfiles") : depState === "fixed" ? "None fixed" : "None dismissed"} />
          ) : (
            <List label="Dependency advisories">
              {d.deps.findings.map((f) => (
                <Row
                  key={f.id}
                  href={advisoryUrl(f.advisory)}
                  mark={<StatusMark status={f.state === "open" ? SEVERITY_MARK[f.severity] || "open" : f.state === "fixed" ? "passed" : "closed"} />}
                  title={`${f.name} ${f.version}`}
                  meta={[f.severity, f.advisory, f.fixed ? `fixed in ${f.fixed}` : "no fixed version", f.path, f.summary || null, f.state === "dismissed" ? `${DEP_REASONS.find(([k]) => k === f.reason)?.[1] || f.reason} · ${f.dismissed_by}` : null]}
                  end={
                    write && f.state !== "fixed" ? (
                      <span class="code-actions" onClick={(e) => e.preventDefault()}>
                        {f.state === "open" ? (
                          <Select class="code-select code-select--small" value="" onChange={(e) => e.currentTarget.value && setDep(f.id, { state: "dismissed", reason: e.currentTarget.value })} aria-label={`Dismiss ${f.advisory} in ${f.name}`}>
                            <option value="">Dismiss</option>
                            {DEP_REASONS.map(([k, label]) => (
                              <option key={k} value={k}>
                                {label}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          <button type="button" class="code-linkbtn" onClick={() => setDep(f.id, { state: "open" })}>
                            Reopen
                          </button>
                        )}
                      </span>
                    ) : (
                      ago(f.found_at)
                    )
                  }
                />
              ))}
            </List>
          )}
        </section>
        <section class="code-section" aria-label="Secrets">
          <div class="code-toolbar">
            <h2 class="code-section-title">Secrets</h2>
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
                  href={`${repoPath(owner, repo, "code")}/blob?ref=${encodeURIComponent(f.sha)}&path=${encodeURIComponent(f.path)}#L${f.line}`}
                  mark={<StatusMark status={f.state === "open" ? "failed" : "closed"} />}
                  title={f.kind}
                  meta={[`${f.path}:${f.line}`, f.redacted, f.ref, f.state === "dismissed" ? `${REASONS.find(([k]) => k === f.reason)?.[1] || f.reason} · ${f.dismissed_by}` : null]}
                  end={
                    write ? (
                      <span class="code-actions" onClick={(e) => e.preventDefault()}>
                        {f.state === "open" ? (
                          <Select class="code-select code-select--small" value="" onChange={(e) => e.currentTarget.value && set(f.id, { state: "dismissed", reason: e.currentTarget.value })} aria-label={`Dismiss ${f.kind}`}>
                            <option value="">Dismiss</option>
                            {REASONS.map(([k, label]) => (
                              <option key={k} value={k}>
                                {label}
                              </option>
                            ))}
                          </Select>
                        ) : (
                          <button type="button" class="code-linkbtn" onClick={() => set(f.id, { state: "open" })}>
                            Reopen
                          </button>
                        )}
                      </span>
                    ) : (
                      ago(f.found_at)
                    )
                  }
                />
              ))}
            </List>
          )}
        </section>
      </>
    );
  }
  return (
    <RepoFrame owner={owner} repo={repo} section="security">
      {body}
    </RepoFrame>
  );
}
