/**
 * Security & quality (plan Phase 3): how the repo is guarded (license, README, protected default branch, workflows, last run) and the secrets
 * found in pushes, redacted, to dismiss with a reason or reopen. Reading needs read; dismissing needs write.
 */
import { useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { RepoFrame } from "../components/frame.jsx";
import { Empty, ErrorState, List, Loading, Row, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { useData } from "./common.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const REASONS = [
  ["revoked", "Revoked"],
  ["false_positive", "Not a secret"],
  ["tests", "Used in tests"],
];

export function SecuritySection({ owner, repo, info }) {
  const [state, setState] = useState("open");
  const data = useData(() => api(`${repoApi(owner, repo, "security")}?state=${state}`), `${owner}/${repo}:security:${state}`);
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
                          <select class="code-select code-select--small" value="" onChange={(e) => e.currentTarget.value && set(f.id, { state: "dismissed", reason: e.currentTarget.value })} aria-label={`Dismiss ${f.kind}`}>
                            <option value="">Dismiss</option>
                            {REASONS.map(([k, label]) => (
                              <option key={k} value={k}>
                                {label}
                              </option>
                            ))}
                          </select>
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
