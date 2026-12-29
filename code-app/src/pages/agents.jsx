/**
 * A repo's agents (plan Phase 3): the connected agents that may work in it, what each may do now, and its branches, pull requests and jobs.
 * Own repo: as granted when the agent was connected, changed here per repo. Organization repo: members add their own agents; maintainers
 * pause, change or remove any. A person may end their own agent's connection entirely (redesign R5: pages of their own).
 *   /cloud/<o>/<r>/agents     /cloud/<o>/<r>/agents/<id>[/branches|/pulls|/jobs]     /cloud/<o>/<r>/agents/add | activity | policies
 */
import { useEffect, useState } from "preact/hooks";
import { account, api, ago, cloudTaskPowers, repoApi, repoPath, taskLines, taskRun } from "../lib.js";
import { navigate } from "../router.js";
import { Facts, NotFound } from "../components/ui.jsx";
import { RepoFrame } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, List, Loading, Row, Select, StatusMark, toast } from "../components/ui.jsx";
import { useData } from "./common.jsx";
import { CloudRun } from "../components/orchestra.jsx";

const LEVEL_WORDS = { none: "No access", read: "Read", write: "Write own branches", admin: "Write and run" };

const AGENT_PAGES = [
  ["", "Overview"],
  ["add", "Add agent"],
  ["cloud", "Cloud tasks"],
  ["activity", "Activity"],
  ["policies", "Policies"],
];

export function AgentsSection({ owner, repo, info, rest = [] }) {
  const [part, tab] = rest;
  const page = useData(() => api(repoApi(owner, repo, "agents")), `${owner}/${repo}:agents`);
  const [ending, setEnding] = useState(null);
  const send = (path, body, method = "POST") => api(repoApi(owner, repo, `agents${path}`), { method, body }).then(() => page.reload(), (e) => toast(e.message, "error"));
  let body;
  if (page.error) body = <ErrorState error={page.error} onRetry={page.reload} what="Agents" />;
  else if (!page.data) body = <Loading rows={3} label="Loading agents" />;
  else {
    const d = page.data;
    body = (
      <>
        {!d.allowed ? <p class="code-state-text">This organization allows no agents.</p> : null}
        {part === "add" ? <AddAgents d={d} send={send} /> : null}
        {part === "activity" ? <AgentActivity owner={owner} repo={repo} /> : null}
        {part === "cloud" ? (tab ? <CloudTask owner={owner} repo={repo} id={tab} info={info} /> : <CloudTasks owner={owner} repo={repo} />) : null}
        {part === "tasks" && tab ? <TaskRecord owner={owner} repo={repo} id={tab} /> : null}
        {part === "policies" ? <Policies d={d} owner={owner} info={info} /> : null}
        {part && !["add", "activity", "policies", "cloud", "tasks"].includes(part) ? <OneAgent d={d} id={part} tab={tab} owner={owner} repo={repo} send={send} onEnd={(a) => setEnding(a)} /> : null}
        {!part && d.addable.length ? (
          <section class="code-section code-section--first" aria-label="Add an agent">
            <h2 class="code-section-title">Your agents</h2>
            <List label="Your agents">
              {d.addable.map((a) => (
                <Row
                  key={a.family}
                  mark={<StatusMark status="closed" />}
                  title={a.name}
                  meta={[`connected ${ago(Date.parse(a.since.replace(" ", "T") + "Z"))}`]}
                  end={
                    <Button variant="secondary" onClick={() => send("", { family: a.family, level: "write" })}>
                      Add
                    </Button>
                  }
                />
              ))}
            </List>
          </section>
        ) : null}
        {part ? null : d.agents.length === 0 ? (
          <Empty title="No agents" />
        ) : (
          d.agents.map((a) => <Agent key={a.family} a={a} d={d} owner={owner} repo={repo} send={send} onEnd={() => setEnding(a)} />)
        )}
        {ending ? (
          <Dialog
            title={`End ${ending.name}'s connection?`}
            onClose={() => setEnding(null)}
            actions={
              <>
                <Button variant="secondary" onClick={() => setEnding(null)}>
                  Cancel
                </Button>
                <Button onClick={() => send(`/${ending.family}/end`, {}).then(() => setEnding(null))}>End connection</Button>
              </>
            }
          >
            <p>Every repo and database it could reach.</p>
          </Dialog>
        ) : null}
      </>
    );
  }
  const base = repoPath(owner, repo, "agents");
  const current = AGENT_PAGES.some(([x]) => x === (part || "")) ? part || "" : null;
  return (
    <RepoFrame owner={owner} repo={repo} section="agents">
      <nav class="code-subnav code-scroll" aria-label="Agents">
        {AGENT_PAGES.map(([pid, label]) => (
          <a key={pid} href={`${base}${pid ? `/${pid}` : ""}`} aria-current={pid === current ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {body}
    </RepoFrame>
  );
}

/** Your connected agents that are not in this repo yet. */
function AddAgents({ d, send }) {
  if (!d.allowed) return <Empty title="This organization allows no agents" />;
  if (!d.addable.length) return <Empty title="No agents to add" action={{ label: "Agents & connections", href: "/cloud/settings/connections" }} />;
  return (
    <List label="Your agents">
      {d.addable.map((a) => (
        <Row
          key={a.family}
          mark={<StatusMark status="closed" />}
          title={a.name}
          meta={[`connected ${ago(Date.parse(a.since.replace(" ", "T") + "Z"))}`]}
          end={
            <Button variant="secondary" onClick={() => send("", { family: a.family, level: "write" })}>
              Add
            </Button>
          }
        />
      ))}
    </List>
  );
}

/** What agents did here: their branches made, moved and deleted (the push log, for agent/ branches). */
function AgentActivity({ owner, repo }) {
  const log = useData(() => api(repoApi(owner, repo, "activity")), `${owner}/${repo}:activity`);
  if (log.error) return <ErrorState error={log.error} onRetry={log.reload} what="Agent activity" />;
  if (!log.data) return <Loading rows={4} />;
  const list = log.data.pushes.filter((p) => p.ref.startsWith("refs/heads/agent/"));
  if (!list.length) return <Empty title="No agent activity" />;
  const code = repoPath(owner, repo, "code");
  return (
    <List label="Agent activity">
      {list.map((p) => {
        const ref = p.ref.slice(11);
        const made = /^0+$/.test(p.old);
        const gone = /^0+$/.test(p.new);
        return (
          <Row
            key={p.id}
            href={gone ? undefined : `${code}?ref=${encodeURIComponent(ref)}`}
            mark={<StatusMark status={gone ? "closed" : "open"} />}
            title={`${gone ? "Deleted" : made ? "Made" : "Pushed to"} ${ref}`}
            meta={[`agent ${ref.split("/")[1]}`, (gone ? p.old : p.new).slice(0, 7)]}
            end={ago(p.at)}
          />
        );
      })}
    </List>
  );
}

const TASK_MARK = { queued: "draft", running: "running", idle: "running", paused: "draft", done: "passed", blocked: "blocked", failed: "failed", stopped: "closed" };
const TASK_WORDS = { queued: "Queued", running: "Running", idle: "Waiting for a follow-up", paused: "Paused", done: "Done", blocked: "Blocked", failed: "Failed", stopped: "Stopped" };
const PHASE_WORDS = { planning: "planning", working: "working", pushing: "pushing" };

/** Cloud tasks: KS_C's agent run in a KS_Cloud container on its own branch cloud/<id>, started from KS_C. */
function CloudTasks({ owner, repo }) {
  const list = useData(() => api(repoApi(owner, repo, "cloud-tasks")), `${owner}/${repo}:cloud-tasks`);
  const base = repoPath(owner, repo, "agents/cloud");
  let tasks;
  if (list.error) tasks = <ErrorState error={list.error} onRetry={list.reload} what="Cloud tasks" />;
  else if (!list.data) tasks = <Loading rows={3} />;
  else if (!list.data.tasks.length) tasks = <Empty title="No cloud tasks" />;
  else
    tasks = (
      <List label="Cloud tasks">
        {[...list.data.tasks]
          .sort((a, b) => b.created - a.created)
          .map((t) => (
            <Row
              key={t.id}
              href={`${base}/${t.id}`}
              mark={<StatusMark status={TASK_MARK[t.status] || "open"} />}
              title={t.prompt.split("\n")[0].slice(0, 120)}
              meta={[TASK_WORDS[t.status] + (t.status === "running" && PHASE_WORDS[t.phase] ? `, ${PHASE_WORDS[t.phase]}` : ""), t.who?.name, t.branch]}
              end={ago(t.created)}
            />
          ))}
      </List>
    );
  return (
    <>
      {tasks}
      <Backups owner={owner} repo={repo} />
    </>
  );
}

/** Your Local tasks' backups here (KS_C saves uncommitted work from each of your computers), each restorable into a branch of its own. */
function Backups({ owner, repo }) {
  const list = useData(() => api(repoApi(owner, repo, "backups")), `${owner}/${repo}:backups`);
  const [deleting, setDeleting] = useState(null);
  if (list.error || !list.data?.backups.length) return null;
  const remove = (b) =>
    api(repoApi(owner, repo, `backups/${encodeURIComponent(b.device)}/${encodeURIComponent(b.task)}`), { method: "DELETE" }).then(
      () => (setDeleting(null), toast("Deleted."), list.reload()),
      (e) => toast(e.message, "error"),
    );
  const restore = (b) =>
    api(repoApi(owner, repo, "backups/restore"), { method: "POST", body: { device: b.device, task: b.task } }).then(
      (r) => (toast(`Restored to ${r.branch}.`), navigate(`${repoPath(owner, repo, "code")}?ref=${encodeURIComponent(r.branch)}`)),
      (e) => toast(e.message, "error"),
    );
  return (
    <section class="code-section" aria-label="Backups">
      <h2 class="code-section-title">Backups</h2>
      <List label="Backups">
        {list.data.backups.map((b) => (
          <Row
            key={`${b.device}/${b.task}`}
            mark={<StatusMark status="draft" />}
            title={`Task ${b.task.slice(0, 8)}`}
            meta={[`device ${b.device.split("-").slice(1).join("-")}`, b.oid.slice(0, 7)]}
            end={
              <>
                <span class="code-mono">{ago(b.at)}</span>
                <Button variant="secondary" onClick={() => restore(b)}>
                  Restore
                </Button>
                <Button variant="secondary" onClick={() => setDeleting(b)}>
                  Delete
                </Button>
              </>
            }
          />
        ))}
      </List>
      {deleting ? (
        <Dialog
          title="Delete this backup?"
          onClose={() => setDeleting(null)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button onClick={() => remove(deleting)}>Delete</Button>
            </>
          }
        >
          <p>{`The uncommitted work saved from task ${deleting.task.slice(0, 8)} goes now. What it committed or pushed stays.`}</p>
        </Dialog>
      ) : null}
    </section>
  );
}

/**
 * Start a cloud task from here (an issue, a pull request, a failed run): a model of a provider you have a key for, and a note. The request
 * is the issue's or pull request's thread, or the run's log, built by KS_Cloud. Opens the task.
 */
export function StartCloudTask({ owner, repo, origin, label = "Start a cloud task" }) {
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const models = useData(() => (open ? api(repoApi(owner, repo, "cloud-tasks/models")) : Promise.resolve(null)), `${owner}/${repo}:cloud-models:${open}`);
  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  const list = models.data?.models || [];
  const pick = model || list[0]?.id || "";
  const start = () => {
    setBusy(true);
    api(repoApi(owner, repo, "cloud-tasks"), { method: "POST", body: { origin, modelId: pick, note } }).then(
      (t) => navigate(repoPath(owner, repo, `agents/cloud/${t.id}`)),
      (e) => (toast(e.message, "error"), setBusy(false)),
    );
  };
  return (
    <div class="code-form" aria-label={label}>
      {!models.data ? (
        <Loading rows={1} />
      ) : !list.length ? (
        <Empty title="No model keys" action={{ label: "Model keys", href: "/cloud/settings/model-keys" }} />
      ) : (
        <>
          <Select class="code-select" value={pick} onChange={(e) => setModel(e.currentTarget.value)} aria-label="Model">
            {list.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
          <textarea class="code-input code-textarea" rows={2} aria-label="Note for KS_C" value={note} onInput={(e) => setNote(e.currentTarget.value)} />
          <div class="code-form-actions">
            <Button disabled={busy || !pick} onClick={start}>
              Start
            </Button>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** What KS_C said to an @KS_C comment: the task it started, or why not. */
export function kscReply(owner, repo, r) {
  if (r?.ksc?.started) toast("KS_C started a cloud task.");
  else if (r?.ksc?.refused) toast(r.ksc.refused, "error");
}

/** A Local KS_C task, as it was sent with its pushes: its request, plan, to-do list, chat and the commits it made. Read only. */
export function TaskRecord({ owner, repo, id }) {
  const rec = useData(() => api(repoApi(owner, repo, `task-records/${id}`)), `${owner}/${repo}:task:${id}`);
  if (rec.error) return rec.error.status === 404 ? <NotFound /> : <ErrorState error={rec.error} onRetry={rec.reload} what="This task" />;
  if (!rec.data) return <Loading rows={4} />;
  const t = rec.data;
  const list = t.context?.todoLib?.lists?.find((l) => l.id === t.context.todoLib.activeId);
  const code = repoPath(owner, repo, "code");
  return (
    <>
      <h2 class="code-section-title">{t.name || `Task ${t.id.slice(0, 8)}`}</h2>
      <Facts
        items={[
          ["Ran", "On a computer (Local)"],
          ["By", t.by || "—"],
          ["Sent", ago(Date.parse(String(t.updated).replace(" ", "T") + "Z"))],
          ...(list ? [["To-do", `${list.items.filter((i) => i.done).length} of ${list.items.length} done`]] : []),
        ]}
      />
      {t.context?.plan ? <Black label="Plan">{t.context.plan}</Black> : null}
      <Black label="Transcript">{(t.context?.messages || []).map((m) => `${m.role === "user" ? "> " : ""}${m.text}`).join("\n\n") || "No transcript."}</Black>
      {t.commits?.length ? (
        <List label="Commits">
          {t.commits.map((c) => (
            <Row key={c} href={`${code}/commit/${c}`} mark={<StatusMark status="merged" />} title={c.slice(0, 12)} />
          ))}
        </List>
      ) : null}
    </>
  );
}

/** No container: the run ended or it was paused (cloud-tasks.js, ENDED). A follow-up or Resume starts it again from its workspace. */
const ENDED = ["done", "blocked", "failed", "stopped", "paused"];
const two = (n) => String(n).padStart(2, "0");

/** When the workspace was last saved, or why it was not. */
function savedText(t) {
  if (t.snapshotError) return `Not saved: ${t.snapshotError}`;
  if (!t.lastSnapshot) return "Not saved yet";
  const d = new Date(t.lastSnapshot.at);
  const left = t.lastSnapshot.skipped?.length ? ` · ${t.lastSnapshot.skipped.length} left out` : "";
  return `${two(d.getHours())}:${two(d.getMinutes())}${left}`;
}

/** One cloud task: its facts, its run (the orchestrator's, from its events), its transcript (read as it grows), a follow-up, and Stop, Pause, Resume, Keep and Delete. */
export function CloudTask({ owner, repo, id, info }) {
  const [state, setState] = useState({ task: null, events: [], next: 0, run: null, error: null });
  const [text, setText] = useState("");
  const [round, setRound] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const me = useData(() => account(), "me");
  useEffect(() => {
    let live = true;
    let next = state.next;
    let timer;
    const get = () =>
      api(repoApi(owner, repo, `cloud-tasks/${id}?since=${next}`)).then(
        (r) => {
          if (!live) return;
          next = r.next;
          setState((s) => ({ task: r.task, events: r.events.length ? [...s.events, ...r.events] : s.events, next, run: taskRun(s.run, r), error: null }));
          if (r.task && !ENDED.includes(r.task.status)) timer = setTimeout(get, r.events.length ? 1500 : 4000);
        },
        (error) => live && setState((s) => ({ ...s, error })),
      );
    get();
    return () => ((live = false), clearTimeout(timer));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner, repo, id, round]);
  if (state.error && !state.task) return state.error.status === 404 ? <NotFound /> : <ErrorState error={state.error} what="This task" />;
  if (!state.task) return <Loading rows={4} />;
  const t = state.task;
  const ended = ENDED.includes(t.status);
  const { followUp: write, control } = cloudTaskPowers(t, me.data, info?.level);
  // Read again after anything that starts it: a resumed task runs once more.
  const say = (path, body, done, method = "POST") => api(repoApi(owner, repo, `cloud-tasks/${id}${path ? `/${path}` : ""}`), { method, body }).then((r) => (done?.(r), setRound((n) => n + 1)), (e) => toast(e.message, "error"));
  const code = repoPath(owner, repo, "code");
  const lines = taskLines(state.events);
  // A task the hub ended (no container, the time cap, a stop before it began) says why at the end of its transcript.
  if (ended && t.reason && !lines.some((l) => l.includes(t.reason))) lines.push(`-- ${t.status}: ${t.reason}`);
  const conflict = t.status === "paused" && /^The branch changed/.test(t.reason || "");
  return (
    <>
      <h2 class="code-section-title">{t.prompt.split("\n")[0].slice(0, 200)}</h2>
      <Facts
        items={[
          ["Status", TASK_WORDS[t.status] + (t.status === "running" && PHASE_WORDS[t.phase] ? `, ${PHASE_WORDS[t.phase]}` : "")],
          ["Saved", savedText(t)],
          ["From", t.from],
          ["Model", t.modelId],
          ["Started by", t.who?.name || "—"],
          ["Ran", t.seconds ? `${Math.max(1, Math.round(t.seconds / 60))} min` : "—"],
          ...(t.pull ? [["Pull request", <a href={repoPath(owner, repo, `pulls/${t.pull}`)}>#{t.pull}</a>]] : []),
        ]}
      />
      <p class="code-mono">
        <a href={`${code}?ref=${encodeURIComponent(t.branch)}`}>{t.branch}</a>
      </p>
      {write ? (
        <div class="code-form-actions">
          {!ended ? (
            control ? (
              <>
                <Button variant="secondary" onClick={() => say("pause", {}, () => toast("Saving, then pausing."))}>
                  Pause
                </Button>
                <Button variant="secondary" onClick={() => say("stop", {}, () => toast("Stopping."))}>
                  Stop
                </Button>
              </>
            ) : null
          ) : conflict ? (
            <>
              <Button onClick={() => say("resume", { from: "merge" })}>Resume, merging</Button>
              <Button variant="secondary" onClick={() => say("resume", { from: "branch" })}>
                Resume from the branch
              </Button>
            </>
          ) : (
            <Button onClick={() => say("resume", {})}>Resume</Button>
          )}
          {control && ended && t.persistence !== "keep" ? (
            <Button variant="secondary" onClick={() => say("keep", {}, () => toast("Kept until deleted."))}>
              Keep
            </Button>
          ) : null}
          {control && ended ? (
            <Button variant="secondary" onClick={() => setDeleting(true)}>
              Delete
            </Button>
          ) : null}
        </div>
      ) : null}
      {state.run ? <CloudRun run={state.run} prefix={`cloud-${id}`} /> : null}
      <Black label="Transcript">{lines.join("\n") || (ended ? "No transcript." : "Waiting for the container.")}</Black>
      {write ? (
        <form
          class="code-form"
          aria-label="Follow up"
          onSubmit={(e) => {
            e.preventDefault();
            say("messages", { text }, () => (setText(""), toast("Sent.")));
          }}
        >
          <textarea class="code-input code-textarea" rows={3} aria-label="Follow-up" value={text} onInput={(e) => setText(e.currentTarget.value)} />
          <div class="code-form-actions">
            <Button type="submit" disabled={!text.trim()}>
              Send
            </Button>
          </div>
        </form>
      ) : null}
      {deleting ? (
        <Dialog
          title="Delete this cloud task?"
          onClose={() => setDeleting(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setDeleting(false)}>
                Cancel
              </Button>
              <Button onClick={() => say("", undefined, () => (toast("Deleted."), navigate(repoPath(owner, repo, "agents/cloud"))), "DELETE")}>
                Delete
              </Button>
            </>
          }
        >
          <p>{`Its transcript and its saved workspace go now${t.lastSnapshot ? ", with any edits that were not committed" : ""}. Its branch ${t.branch}${t.pull ? ` and pull request #${t.pull}` : ""} stay.`}</p>
        </Dialog>
      ) : null}
    </>
  );
}

/** The rules agents work under here. */
function Policies({ d, owner, info }) {
  const org = info?.ownerKind === "org";
  return (
    <>
      <Facts items={[["Agents", d.allowed ? "Allowed" : "Not allowed"], ["At most", LEVEL_WORDS[d.cap] || d.cap], ["Branches", "agent/<id>/ only"], ["Merging", "People only"]]} />
      {org && info.level === "admin" ? (
        <p>
          <Button variant="secondary" href={`/cloud/organizations/${encodeURIComponent(owner)}/agents`}>
            Organization agent settings
          </Button>
        </p>
      ) : null}
      {!org ? (
        <p>
          <Button variant="secondary" href="/cloud/settings/connections">
            Agents & connections
          </Button>
        </p>
      ) : null}
    </>
  );
}

/** One agent: its access, and its branches, pull requests or jobs in full. */
function OneAgent({ d, id, tab, owner, repo, send, onEnd }) {
  const a = d.agents.find((x) => x.id === id);
  if (!a) return <NotFound />;
  const base = `${repoPath(owner, repo, "agents")}/${encodeURIComponent(id)}`;
  const t = ["branches", "pulls", "jobs"].includes(tab) ? tab : tab ? null : "branches";
  if (!t) return <NotFound />;
  const tabs = (
      <nav class="code-tabs code-ownertabs" aria-label={a.name}>
        {[
          ["branches", `Branches ${a.branches.length}`],
          ["pulls", `Pull requests ${a.pulls.length}`],
          ["jobs", `Jobs ${a.jobs.length}`],
        ].map(([x, label]) => (
          <a key={x} href={x === "branches" ? base : `${base}/${x}`} aria-current={x === t ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
  );
  return <Agent a={a} d={d} owner={owner} repo={repo} send={send} onEnd={() => onEnd(a)} only={t} tabs={tabs} />;
}

function Agent({ a, d, owner, repo, send, onEnd, only = null, tabs = null }) {
  const mayChange = a.mine || d.maintain;
  const status = a.paused ? "draft" : a.level ? "open" : "closed";
  return (
    <section class="code-section code-agent" aria-label={a.name}>
      <header class="code-agent-head">
        <h2 class="code-section-title">
          <StatusMark status={status} /> {only ? a.name : <a href={`${repoPath(owner, repo, "agents")}/${encodeURIComponent(a.id)}`}>{a.name}</a>}
        </h2>
        <p class="code-mono">
          {a.person.name} · agent/{a.id}/ · {a.paused ? "paused" : a.level ? LEVEL_WORDS[a.level] : "no access"}
        </p>
      </header>
      {mayChange ? (
        <div class="code-filter">
          <Select class="code-select" value={a.set ?? a.granted ?? "none"} onChange={(e) => send("", { family: a.family, level: e.currentTarget.value })} aria-label={`What ${a.name} may do`}>
            {["none", "read", "write", "admin"].map((l) => (
              <option key={l} value={l}>
                {LEVEL_WORDS[l]}
              </option>
            ))}
          </Select>
          <Button variant="secondary" onClick={() => send("", { family: a.family, paused: !a.paused })}>
            {a.paused ? "Resume" : "Pause"}
          </Button>
          <Button variant="secondary" onClick={() => send(`/${a.family}`, undefined, "DELETE")}>
            Remove
          </Button>
          {a.mine ? (
            <Button variant="secondary" onClick={onEnd}>
              End connection
            </Button>
          ) : null}
        </div>
      ) : null}
      {a.set && a.level && a.set !== a.level ? <p class="code-mono">Limited to {LEVEL_WORDS[a.level]}</p> : null}
      {tabs}
      <div class={only ? "code-agent-work code-agent-work--one" : "code-agent-work"}>
        <div hidden={only && only !== "branches"}>
          <h3 class="code-subtitle">Branches</h3>
          {a.branches.length ? (
            <List label="Branches">
              {a.branches.map((b) => (
                <Row key={b.name} href={`${repoPath(owner, repo, "code")}?ref=${encodeURIComponent(b.name)}`} mark={<span class="code-mono">⎇</span>} title={b.name} meta={[b.message]} end={b.at ? ago(b.at) : ""} />
              ))}
            </List>
          ) : (
            <p class="code-state-text">None</p>
          )}
        </div>
        <div hidden={only && only !== "pulls"}>
          <h3 class="code-subtitle">Pull requests</h3>
          {a.pulls.length ? (
            <List label="Pull requests">
              {a.pulls.map((p) => (
                <Row key={p.number} href={`${repoPath(owner, repo, "pulls")}/${p.number}`} mark={<StatusMark status={p.state === "open" ? "open" : p.state === "merged" ? "merged" : "closed"} />} title={p.title} meta={[`#${p.number}`]} />
              ))}
            </List>
          ) : (
            <p class="code-state-text">None</p>
          )}
        </div>
        <div hidden={only && only !== "jobs"}>
          <h3 class="code-subtitle">Jobs</h3>
          {a.jobs.length ? (
            <List label="Jobs">
              {a.jobs.map((j) => (
                <Row key={j.id} href={`${repoPath(owner, repo, "actions")}/runs/${j.id}`} mark={<StatusMark status={j.status === "done" ? "passed" : j.status === "blocked" ? "blocked" : j.status === "failed" || j.status === "error" ? "failed" : "running"} />} title={j.command} meta={[j.branch]} end={ago(j.created_at)} />
              ))}
            </List>
          ) : (
            <p class="code-state-text">None</p>
          )}
        </div>
      </div>
    </section>
  );
}
