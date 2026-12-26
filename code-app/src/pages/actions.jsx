/**
 * A repo's Actions (plan Phase 3, redesign R5): workflows from .ks/workflows and their runs; one run with its log (black), artifacts, re-run
 * and cancel; a workflow's own page; waiting, failed and scheduled runs; runner usage; new workflows from templates; running one by hand.
 *   /cloud/<o>/<r>/actions?file=&ref=     /cloud/<o>/<r>/actions/runs/<id>[/log|/artifacts]     /cloud/<o>/<r>/actions/workflows[/<file>]
 *   /cloud/<o>/<r>/actions/waiting | failed | scheduled | usage | new | run
 * Reading needs read; starting, re-running and cancelling need write.
 */
import { useEffect, useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { StartCloudTask, kscReply } from "./agents.jsx";
import { Black, Button, Dialog, Empty, ErrorState, Facts, List, Loading, NotFound, Row, Select, StatusMark, toast } from "../components/ui.jsx";
import { Field, useData } from "./common.jsx";
import { CommitDialog } from "./code.jsx";
import { enc } from "../lib.js";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const FINAL = new Set(["done", "failed", "stopped", "timeout", "error", "refused"]);
export const runMark = (s) => ({ done: "passed", failed: "failed", error: "failed", timeout: "failed", running: "running", queued: "running", waiting: "draft", pending: "draft" })[s] || "closed";
const WORDS = { done: "Passed", failed: "Failed", error: "Could not run", timeout: "Timed out", running: "Running", queued: "Starting", waiting: "Waiting", pending: "Waiting for approval", stopped: "Cancelled", refused: "Not run" };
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

const ACTION_PAGES = [
  ["", "All runs"],
  ["workflows", "Workflows"],
  ["waiting", "Waiting"],
  ["failed", "Failed"],
  ["scheduled", "Scheduled"],
  ["usage", "Usage"],
  ["new", "New workflow"],
];
const VIEW_STATUS = { waiting: "pending,waiting,queued,running", failed: "failed,error,timeout" };

export function ActionsSection({ owner, repo, info, rest }) {
  const [part, id, sub] = rest;
  const props = { owner, repo, info };
  let body;
  if (!part) body = <Runs {...props} />;
  else if ((part === "waiting" || part === "failed") && !id) body = <Runs {...props} status={VIEW_STATUS[part]} key={part} />;
  else if (part === "workflows" && !id) body = <Workflows {...props} />;
  else if (part === "workflows" && id && !sub) body = <Workflow {...props} file={id} />;
  else if (part === "scheduled" && !id) body = <Scheduled {...props} />;
  else if (part === "usage" && !id) body = <Usage {...props} />;
  else if (part === "new" && !id) body = <NewWorkflow {...props} />;
  else if (part === "run" && !id) body = <RunByHand {...props} />;
  else if (part === "runs" && /^[a-f0-9]{32}$/.test(id || "") && !sub) body = <RunView {...props} id={id} />;
  else if (part === "runs" && /^[a-f0-9]{32}$/.test(id || "") && sub === "log" && rest.length === 3) body = <RunLog {...props} id={id} />;
  else if (part === "runs" && /^[a-f0-9]{32}$/.test(id || "") && sub === "artifacts" && rest.length === 3) body = <RunArtifacts {...props} id={id} />;
  else body = <NotFound />;
  const current = part === "runs" ? "" : part || "";
  return (
    <RepoFrame owner={owner} repo={repo} section="actions">
      <nav class="code-subnav code-scroll" aria-label="Actions">
        {ACTION_PAGES.map(([pid, label]) => (
          <a key={pid} href={`${repoPath(owner, repo, "actions")}${pid ? `/${pid}` : ""}`} aria-current={pid === current ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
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

function Runs({ owner, repo, info, status = "", fixedFile = "", compact = false }) {
  const search = new URLSearchParams(location.search);
  const [file, setFile] = useState(fixedFile || search.get("file") || "");
  const [ref, setRef] = useState(search.get("ref") || "");
  const [starting, setStarting] = useState(false);
  const key = `${status}|${file}|${ref}`;
  useEffect(() => {
    if (!fixedFile) history.replaceState(null, "", `${location.pathname}${q({ file, ref })}`);
  }, [key]);
  const data = useData(() => api(`${repoApi(owner, repo, "actions")}${q({ file, ref, status })}`), `${owner}/${repo}:actions:${key}`);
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
          {fixedFile ? null : (
          <Select class="code-select" value={file} onChange={(e) => setFile(e.currentTarget.value)} aria-label="Workflow">
            <option value="">All workflows</option>
            {workflows.map((w) => (
              <option key={w.file} value={w.file}>
                {w.name}
              </option>
            ))}
          </Select>
          )}
          <Select class="code-select" value={ref} onChange={(e) => setRef(e.currentTarget.value)} aria-label="Branch">
            <option value="">All branches</option>
            {info.branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
        {manual.length && may(info, "write") && !compact ? (
          <span class="code-actions">
            <Button onClick={() => setStarting(true)}>Run workflow</Button>
          </span>
        ) : null}
      </div>
      {workflows
        .filter((w) => w.error && !compact)
        .map((w) => (
          <div class="callout code-danger" key={w.file}>
            <p class="code-state-title code-mono">.ks/workflows/{w.file}</p>
            <p class="code-state-text">{w.error}</p>
          </div>
        ))}
      {!workflows.length && !runs.length && !status && !fixedFile ? (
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
        <Empty title={status === VIEW_STATUS.waiting ? "Nothing waiting" : status === VIEW_STATUS.failed ? "Nothing failed" : "No runs"} />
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

function StartDialog({ owner, repo, info, workflows, onClose, initial }) {
  const [file, setFile] = useState(initial && workflows.some((w) => w.file === initial) ? initial : workflows[0].file);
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
            ...(r.environment ? [["Environment", r.environment]] : []),
            ...(r.approved_by ? [[r.status === "refused" ? "Rejected by" : "Approved by", r.approved_by]] : []),
            ["Time", r.seconds ? took(r.seconds) : "—"],
            ["Attempt", String(r.attempt)],
          ]}
        />
        {r.reason || r.job?.error ? <p class="code-state-text">{r.reason || r.job.error}</p> : null}
        {r.status === "pending" && may(info, "maintain") ? (
          <p class="code-actions">
            <Button onClick={() => act("approve")}>Approve</Button>
            <Button variant="secondary" onClick={() => act("reject")}>
              Reject
            </Button>
          </p>
        ) : null}
        {write ? (
          <p class="code-actions">
            {final ? (
              <>
                <Button variant="secondary" onClick={() => act("rerun")}>
                  Re-run
                </Button>
                {r.status === "failed" ? <StartCloudTask owner={owner} repo={repo} origin={{ kind: "check", run: r.id }} label="Fix with KS_C" /> : null}
              </>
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
          <h2 class="code-section-title">
            <a href={`${repoPath(owner, repo, "actions")}/runs/${id}/log`}>Log</a>
          </h2>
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

const runsBase = (owner, repo) => repoPath(owner, repo, "actions");

/** Every workflow file, with what starts it and its last run. */
function Workflows({ owner, repo, info }) {
  const data = useData(() => api(`${repoApi(owner, repo, "actions")}?limit=200`), `${owner}/${repo}:actions:workflows`);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Workflows" />;
  if (!data.data) return <Loading rows={4} />;
  const { workflows, runs } = data.data;
  if (!workflows.length) return <Empty title="No workflows" action={may(info, "write") ? { label: "New workflow", href: `${runsBase(owner, repo)}/new` } : null} />;
  return (
    <List label="Workflows">
      {workflows.map((w) => {
        const last = runs.find((r) => r.file === w.file);
        return (
          <Row
            key={w.file}
            href={`${runsBase(owner, repo)}/workflows/${enc(w.file)}`}
            mark={<StatusMark status={w.error ? "failed" : last ? runMark(last.status) : "closed"} />}
            title={w.name}
            meta={[w.file, w.error ? "not valid" : w.on.map((o) => EVENT_WORDS[o] || o).join(", ")]}
            end={last ? ago(last.created_at) : ""}
          />
        );
      })}
    </List>
  );
}

/** One workflow: what starts it, its file, and its runs. */
function Workflow({ owner, repo, info, file }) {
  const data = useData(() => api(`${repoApi(owner, repo, "actions")}?limit=1`), `${owner}/${repo}:actions:wf`);
  const src = useData(() => api(`${repoApi(owner, repo, "blob")}${q({ ref: info.head, path: `.ks/workflows/${file}` })}`), `${owner}/${repo}:wf:${file}`);
  const [starting, setStarting] = useState(false);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="The workflow" />;
  if (!data.data) return <Loading rows={4} />;
  const w = data.data.workflows.find((x) => x.file === file);
  if (!w) return <Empty title="There is no such workflow" action={{ label: "Workflows", href: `${runsBase(owner, repo)}/workflows` }} />;
  const path = `.ks/workflows/${file}`;
  return (
    <>
      <div class="code-toolbar">
        <h2 class="code-section-title">{w.name}</h2>
        <span class="code-actions">
          <Button variant="secondary" href={`${repoPath(owner, repo, "code")}/blob${q({ path })}`}>
            File
          </Button>
          {may(info, "write") && w.on.includes("manual") && !w.error ? <Button onClick={() => setStarting(true)}>Run</Button> : null}
        </span>
      </div>
      <Facts compact items={[["File", path], ["Starts on", w.on.map((o) => EVENT_WORDS[o] || o).join(", ") || "—"], ...(w.schedule ? [["Schedule", w.schedule], ["Next", w.next ? new Date(w.next).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "—"]] : [])]} />
      {w.error ? (
        <div class="callout code-danger">
          <p class="code-state-text">{w.error}</p>
        </div>
      ) : null}
      {src.data?.encoding === "utf8" ? <Black label={path}>{src.data.content}</Black> : null}
      <section class="code-section" aria-label="Runs">
        <h2 class="code-section-title">Runs</h2>
        <Runs owner={owner} repo={repo} info={info} fixedFile={file} compact />
      </section>
      {starting ? <StartDialog owner={owner} repo={repo} info={info} workflows={[w]} onClose={() => setStarting(false)} /> : null}
    </>
  );
}

/** Workflows that run on a schedule, and when each runs next. */
function Scheduled({ owner, repo }) {
  const data = useData(() => api(`${repoApi(owner, repo, "actions")}?limit=1`), `${owner}/${repo}:actions:sched`);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Scheduled workflows" />;
  if (!data.data) return <Loading rows={3} />;
  const list = data.data.workflows.filter((w) => w.schedule).sort((a, b) => (a.next || Infinity) - (b.next || Infinity));
  if (!list.length) return <Empty title="Nothing scheduled" />;
  return (
    <List label="Scheduled workflows">
      {list.map((w) => (
        <Row
          key={w.file}
          href={`${runsBase(owner, repo)}/workflows/${enc(w.file)}`}
          mark={<StatusMark status={w.error ? "failed" : "open"} />}
          title={w.name}
          meta={[w.schedule, w.file]}
          end={w.next ? new Date(w.next).toISOString().slice(0, 16).replace("T", " ") : "—"}
        />
      ))}
    </List>
  );
}

/** Runner time: the owner's month so far, and this repo's runs by workflow (the last 200 runs). */
function Usage({ owner, repo, info }) {
  const month = useData(() => api(`/api/code/jobs/${enc(owner)}`).catch(() => null), `${owner}:usage`);
  const data = useData(() => api(`${repoApi(owner, repo, "actions")}?limit=200`), `${owner}/${repo}:actions:usage`);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Usage" />;
  if (!data.data) return <Loading rows={4} />;
  const by = new Map();
  for (const r of data.data.runs) {
    const x = by.get(r.workflow) || { name: r.workflow, file: r.file, runs: 0, seconds: 0 };
    x.runs++;
    x.seconds += r.seconds || 0;
    by.set(r.workflow, x);
  }
  const list = [...by.values()].sort((a, b) => b.seconds - a.seconds);
  const u = month.data?.usage;
  return (
    <>
      <Facts items={[["This repo", took(list.reduce((n, x) => n + x.seconds, 0))], ["Runs", data.data.runs.length], ...(u ? [[`${owner} this month`, `${Math.round(u.seconds / 60)} / ${Math.round(u.limit / 60)} min`]] : [])]} />
      {list.length ? (
        <List label="By workflow">
          {list.map((x) => (
            <Row key={x.name} href={`${runsBase(owner, repo)}/workflows/${enc(x.file || "")}`} mark={<span class="code-mono">▶</span>} title={x.name} meta={[`${x.runs} ${x.runs === 1 ? "run" : "runs"}`]} end={took(x.seconds)} />
          ))}
        </List>
      ) : (
        <Empty title="No runs" />
      )}
    </>
  );
}

const TEMPLATES = [
  ["node.yml", "Node", "name: Node\non: [push, pull_request]\nsteps:\n  - name: Install\n    run: npm ci\n  - name: Test\n    run: npm test"],
  ["python.yml", "Python", "name: Python\non: [push, pull_request]\nsteps:\n  - name: Install\n    run: pip install -r requirements.txt\n  - name: Test\n    run: python -m pytest"],
  ["rust.yml", "Rust", "name: Rust\non: [push, pull_request]\nsteps:\n  - name: Build\n    run: cargo build --locked\n  - name: Test\n    run: cargo test --locked"],
  ["nightly.yml", "Nightly", 'name: Nightly\non: [schedule, manual]\nschedule: "17 3 * * *"\nsteps:\n  - name: Test\n    run: npm test'],
];

/** New workflow: a template, committed as a file under .ks/workflows/. */
function NewWorkflow({ owner, repo, info }) {
  const [using, setUsing] = useState(null);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  return (
    <>
      {TEMPLATES.map(([file, name, text]) => (
        <section class="code-section code-section--first" key={file} aria-label={name}>
          <div class="code-toolbar">
            <h2 class="code-section-title">{name}</h2>
            <Button variant="secondary" onClick={() => setUsing([file, text])}>
              Use
            </Button>
          </div>
          <Black label={`.ks/workflows/${file}`}>{text}</Black>
        </section>
      ))}
      <p>
        <Button variant="secondary" href={`${repoPath(owner, repo, "code")}/new${q({ path: ".ks/workflows" })}`}>
          Blank workflow
        </Button>
      </p>
      {using ? (
        <CommitDialog
          title={`Add .ks/workflows/${using[0]}`}
          owner={owner}
          repo={repo}
          info={info}
          ref={info.head}
          files={[{ path: `.ks/workflows/${using[0]}`, content: using[1] + "\n" }]}
          defaultMessage={`Add the ${using[0]} workflow`}
          onClose={() => setUsing(null)}
          onDone={() => navigate(`${runsBase(owner, repo)}/workflows/${enc(using[0])}`)}
        />
      ) : null}
    </>
  );
}

/** Running a workflow by hand, as a page (?file= picks one). */
function RunByHand({ owner, repo, info }) {
  const data = useData(() => api(`${repoApi(owner, repo, "actions")}?limit=1`), `${owner}/${repo}:actions:manual`);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Workflows" />;
  if (!data.data) return <Loading rows={2} />;
  const manual = data.data.workflows.filter((w) => !w.error && w.on.includes("manual"));
  if (!manual.length) return <Empty title="No workflow runs by hand" />;
  return <StartDialog owner={owner} repo={repo} info={info} workflows={manual} initial={new URLSearchParams(location.search).get("file")} onClose={() => history.back()} />;
}

/** A run's whole log on its own page. */
function RunLog({ owner, repo, id }) {
  const log = useData(() => fetch(repoApi(owner, repo, `actions/runs/${id}/log`), { credentials: "same-origin" }).then((r) => (r.ok ? r.text() : Promise.reject(Object.assign(new Error("There is no log yet."), { status: r.status })))), `${owner}/${repo}:log:${id}`);
  const [wrap, setWrap] = useState(false);
  return (
    <>
      <div class="code-toolbar">
        <a class="code-linkbtn" href={`${runsBase(owner, repo)}/runs/${id}`}>
          Run
        </a>
        <span class="code-actions">
          <label class="code-check">
            <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.currentTarget.checked)} /> Wrap
          </label>
          {log.data ? (
            <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(log.data).then(() => toast("Copied."))}>
              Copy
            </Button>
          ) : null}
        </span>
      </div>
      {log.error ? <Empty title={log.error.message} /> : log.data === undefined || log.data === null ? <Loading rows={8} /> : log.data ? <pre class={`code-log code-log--page${wrap ? " code-log--wrap" : ""}`}>{log.data}</pre> : <Empty title="No output" />}
    </>
  );
}

/** A run's artifacts on their own page. */
function RunArtifacts({ owner, repo, id }) {
  const run = useData(() => api(repoApi(owner, repo, `actions/runs/${id}`)), `${owner}/${repo}:run:${id}`);
  if (run.error) return <ErrorState error={run.error} onRetry={run.reload} what="This run" />;
  if (!run.data) return <Loading rows={3} />;
  const list = run.data.job?.artifacts || [];
  return list.length ? (
    <List label="Artifacts">
      {list.map((a) => (
        <Row key={a.name} href={repoApi(owner, repo, `actions/runs/${id}/artifacts/${encodeURIComponent(a.name)}`)} mark={<span class="code-mono">↓</span>} title={a.name} end={`${Math.ceil(a.size / 1024)} KB`} />
      ))}
    </List>
  ) : (
    <Empty title="No artifacts" />
  );
}
