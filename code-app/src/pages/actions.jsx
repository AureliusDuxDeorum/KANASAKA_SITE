/**
 * A repo's Actions (plan Phase 3): workflows from .ks/workflows and their runs; one run with its log (black), artifacts, re-run and cancel.
 *   /code/<o>/<r>/actions?file=&ref=     /code/<o>/<r>/actions/runs/<id>
 * Reading needs read; starting, re-running and cancelling need write.
 */
import { useEffect, useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, Facts, List, Loading, NotFound, Row, Select, StatusMark, toast } from "../components/ui.jsx";
import { Field, useData } from "./common.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const FINAL = new Set(["done", "failed", "stopped", "timeout", "error", "refused"]);
export const runMark = (s) => ({ done: "passed", failed: "failed", error: "failed", timeout: "failed", running: "running", queued: "running", waiting: "draft" })[s] || "closed";
const WORDS = { done: "Passed", failed: "Failed", error: "Could not run", timeout: "Timed out", running: "Running", queued: "Starting", waiting: "Waiting", stopped: "Cancelled", refused: "Not run" };
const EVENT_WORDS = { push: "push", pull_request: "pull request", manual: "by hand", schedule: "schedule" };
const q = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};
const took = (s) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

const SAMPLE = `name: CI
on: [push, pull_request, manual]
branches: [main]
steps:
  - name: Install
    run: npm ci
  - name: Test
    run: npm test`;

export function ActionsSection({ owner, repo, info, rest }) {
  const [part, id] = rest;
  let body;
  if (!part) body = <Runs owner={owner} repo={repo} info={info} />;
  else if (part === "runs" && /^[a-f0-9]{32}$/.test(id || "")) body = <RunView owner={owner} repo={repo} info={info} id={id} />;
  else body = <NotFound />;
  return (
    <RepoFrame owner={owner} repo={repo} section="actions">
      {body}
    </RepoFrame>
  );
}

export function RunRow({ owner, repo, r }) {
  return (
    <Row
      href={`${repoPath(owner, repo, "actions")}/runs/${r.id}`}
      mark={<StatusMark status={runMark(r.status)} />}
      title={r.workflow}
      meta={[WORDS[r.status] || r.status, EVENT_WORDS[r.event] || r.event, r.ref, r.sha.slice(0, 7), r.pull ? `#${r.pull}` : null, r.attempt > 1 ? `attempt ${r.attempt}` : null]}
      end={`${r.seconds ? `${took(r.seconds)} · ` : ""}${ago(r.created_at)}`}
    />
  );
}

function Runs({ owner, repo, info }) {
  const search = new URLSearchParams(location.search);
  const [file, setFile] = useState(search.get("file") || "");
  const [ref, setRef] = useState(search.get("ref") || "");
  const [starting, setStarting] = useState(false);
  const key = `${file}|${ref}`;
  useEffect(() => {
    history.replaceState(null, "", `${repoPath(owner, repo, "actions")}${q({ file, ref })}`);
  }, [key]);
  const data = useData(() => api(`${repoApi(owner, repo, "actions")}${q({ file, ref })}`), `${owner}/${repo}:actions:${key}`);
  // While something runs, the list follows it.
  useEffect(() => {
    if (!data.data?.runs.some((r) => !FINAL.has(r.status))) return;
    const t = setTimeout(data.reload, 5000);
    return () => clearTimeout(t);
  }, [data.data]);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Actions" />;
  if (!data.data) return <Loading rows={5} label="Loading runs" />;
  const { workflows, runs } = data.data;
  const manual = workflows.filter((w) => !w.error && w.on.includes("manual"));
  return (
    <>
      <div class="code-toolbar">
        <div class="code-filter">
          <Select class="code-select" value={file} onChange={(e) => setFile(e.currentTarget.value)} aria-label="Workflow">
            <option value="">All workflows</option>
            {workflows.map((w) => (
              <option key={w.file} value={w.file}>
                {w.name}
              </option>
            ))}
          </Select>
          <Select class="code-select" value={ref} onChange={(e) => setRef(e.currentTarget.value)} aria-label="Branch">
            <option value="">All branches</option>
            {info.branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
        {manual.length && may(info, "write") ? (
          <span class="code-actions">
            <Button onClick={() => setStarting(true)}>Run workflow</Button>
          </span>
        ) : null}
      </div>
      {workflows
        .filter((w) => w.error)
        .map((w) => (
          <div class="callout code-danger" key={w.file}>
            <p class="code-state-title code-mono">.ks/workflows/{w.file}</p>
            <p class="code-state-text">{w.error}</p>
          </div>
        ))}
      {!workflows.length && !runs.length ? (
        <div class="code-state">
          <p class="code-state-title">No workflows</p>
          <Black label=".ks/workflows/ci.yml">{SAMPLE}</Black>
          {may(info, "write") ? (
            <p>
              <Button href={`${repoPath(owner, repo, "code")}/new${q({ path: ".ks/workflows" })}`}>Add a workflow</Button>
            </p>
          ) : null}
        </div>
      ) : runs.length === 0 ? (
        <Empty title="No runs" />
      ) : (
        <List label="Runs">
          {runs.map((r) => (
            <RunRow key={r.id} owner={owner} repo={repo} r={r} />
          ))}
        </List>
      )}
      {starting ? <StartDialog owner={owner} repo={repo} info={info} workflows={manual} onClose={() => setStarting(false)} /> : null}
    </>
  );
}

function StartDialog({ owner, repo, info, workflows, onClose }) {
  const [file, setFile] = useState(workflows[0].file);
  const [branch, setBranch] = useState(info.head);
  const [busy, setBusy] = useState(false);
  const go = () => {
    setBusy(true);
    api(repoApi(owner, repo, "actions/run"), { method: "POST", body: { file, branch } }).then(
      (r) => navigate(`${repoPath(owner, repo, "actions")}/runs/${r.run.id}`),
      (e) => (toast(e.message, "error"), setBusy(false)),
    );
  };
  return (
    <Dialog
      title="Run workflow"
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={go}>
            Run
          </Button>
        </>
      }
    >
      <Field label="Workflow" id="ar-file">
        <Select id="ar-file" class="code-select" value={file} onChange={(e) => setFile(e.currentTarget.value)}>
          {workflows.map((w) => (
            <option key={w.file} value={w.file}>
              {w.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Branch" id="ar-branch">
        <Select id="ar-branch" class="code-select" value={branch} onChange={(e) => setBranch(e.currentTarget.value)}>
          {info.branches.map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </Select>
      </Field>
    </Dialog>
  );
}

function RunView({ owner, repo, info, id }) {
  const run = useData(() => api(repoApi(owner, repo, `actions/runs/${id}`)), `${owner}/${repo}:run:${id}`);
  const [log, setLog] = useState(null);
  const [wrap, setWrap] = useState(false);
  const r = run.data;
  const final = r && FINAL.has(r.status);
  useEffect(() => {
    if (!r) return;
    if (!final) {
      const t = setTimeout(run.reload, 3000);
      return () => clearTimeout(t);
    }
    if (r.job && log === null)
      fetch(repoApi(owner, repo, `actions/runs/${id}/log`), { credentials: "same-origin" })
        .then((res) => (res.ok ? res.text() : ""))
        .then(setLog, () => setLog(""));
  }, [r]);
  if (run.error) return run.error.status === 404 ? <NotFound /> : <ErrorState error={run.error} onRetry={run.reload} what="This run" />;
  if (!r) return <Loading rows={6} label="Loading the run" />;
  const write = may(info, "write");
  const act = (what) =>
    api(repoApi(owner, repo, `actions/runs/${id}/${what}`), { method: "POST", body: {} }).then(
      (x) => (what === "rerun" ? navigate(`${repoPath(owner, repo, "actions")}/runs/${x.run.id}`) : run.reload()),
      (e) => toast(e.message, "error"),
    );
  const text = final ? (log ?? r.job?.tail ?? "") : r.job?.tail || "";
  return (
    <>
      <header class="code-commit-head">
        <h2 class="code-commit-title">
          <StatusMark status={runMark(r.status)} /> {r.workflow}
        </h2>
        <Facts
          compact
          items={[
            ["Status", WORDS[r.status] || r.status],
            ["Started by", EVENT_WORDS[r.event] || r.event],
            ["Branch", r.ref],
            ["Commit", <a href={`${repoPath(owner, repo, "code")}/commit/${r.sha}`}>{r.sha.slice(0, 7)}</a>],
            ...(r.pull ? [["Pull request", <a href={`${repoPath(owner, repo, "pulls")}/${r.pull}`}>#{r.pull}</a>]] : []),
            ["Time", r.seconds ? took(r.seconds) : "—"],
            ["Attempt", String(r.attempt)],
          ]}
        />
        {r.reason || r.job?.error ? <p class="code-state-text">{r.reason || r.job.error}</p> : null}
        {write ? (
          <p class="code-actions">
            {final ? (
              <Button variant="secondary" onClick={() => act("rerun")}>
                Re-run
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => act("cancel")}>
                Cancel
              </Button>
            )}
          </p>
        ) : null}
      </header>
      <section class="code-section code-section--first" aria-label="Log">
        <div class="code-toolbar">
          <h2 class="code-section-title">Log</h2>
          <label class="code-check">
            <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.currentTarget.checked)} /> Wrap
          </label>
        </div>
        {final && log === null && r.job ? <Loading rows={4} label="Loading the log" /> : text ? <pre class={`code-log${wrap ? " code-log--wrap" : ""}`}>{text}</pre> : <p class="code-state-text">No output yet.</p>}
      </section>
      {r.job?.artifacts?.length ? (
        <section class="code-section" aria-label="Artifacts">
          <h2 class="code-section-title">Artifacts</h2>
          <List label="Artifacts">
            {r.job.artifacts.map((a) => (
              <Row key={a.name} href={repoApi(owner, repo, `actions/runs/${id}/artifacts/${encodeURIComponent(a.name)}`)} mark={<span class="code-mono">↓</span>} title={a.name} end={`${Math.ceil(a.size / 1024)} KB`} />
            ))}
          </List>
        </section>
      ) : null}
    </>
  );
}
