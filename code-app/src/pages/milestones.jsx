/**
 * Milestones (plan docs/plans/2026-12-23-code-redesign.md, Phase R8), in a repo's Issues: a title, a description and maybe a due date;
 * issues and pull requests carry at most one. Changing them needs write.
 *   /cloud/<o>/<r>/issues/milestones[/new|/<id>[/edit]]
 */
import { useState } from "preact/hooks";
import { api, repoApi } from "../lib.js";
import { navigate } from "../router.js";
import { Button, Empty, ErrorState, Facts, List, Loading, NotFound, Row, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { Field, useData } from "./common.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const pct = (m) => (m.open + m.closed ? Math.round((m.closed / (m.open + m.closed)) * 100) : 0);
const dueWords = (m) => (m.due ? (m.state === "open" && Date.parse(m.due) < Date.now() - 86400000 ? `overdue · ${m.due}` : `due ${m.due}`) : null);

function Meter({ m }) {
  return (
    <span class="code-meter" role="meter" aria-label={`${m.title} done`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct(m)}>
      <span style={{ transform: `scaleX(${pct(m) / 100})` }} />
    </span>
  );
}

export function Milestones({ owner, repo, info, base }) {
  const [state, setState] = useState("open");
  const list = useData(() => api(`${repoApi(owner, repo, "milestones")}?state=${state}`), `${owner}/${repo}:milestones:${state}`);
  return (
    <>
      <div class="code-toolbar">
        <Toggle label="State" value={state} onChange={setState} options={[["open", "Open"], ["closed", "Closed"]]} />
        {may(info, "write") ? <Button href={`${base}/milestones/new`}>New milestone</Button> : null}
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Milestones" />
      ) : !list.data ? (
        <Loading rows={3} />
      ) : !list.data.milestones.length ? (
        <Empty title={state === "open" ? "No open milestones" : "No closed milestones"} />
      ) : (
        <List label="Milestones">
          {list.data.milestones.map((m) => (
            <Row key={m.id} href={`${base}/milestones/${m.id}`} mark={<StatusMark status={m.state === "open" ? "open" : "closed"} />} title={m.title} meta={[`${pct(m)}% done`, `${m.open} open`, `${m.closed} closed`, dueWords(m)]} end={<Meter m={m} />} />
          ))}
        </List>
      )}
    </>
  );
}

/** One milestone: how far along, and its issues (the list, filtered to it). */
export function MilestoneView({ owner, repo, info, base, id, IssueList, me }) {
  const m = useData(() => api(repoApi(owner, repo, `milestones/${id}`)), `${owner}/${repo}:milestone:${id}`);
  if (m.error) return m.error.status === 404 ? <NotFound /> : <ErrorState error={m.error} onRetry={m.reload} what="This milestone" />;
  if (!m.data) return <Loading rows={4} />;
  const x = m.data;
  const write = may(info, "write");
  const set = (body) => api(repoApi(owner, repo, `milestones/${id}`), { method: "POST", body }).then(() => m.reload(), (e) => toast(e.message, "error"));
  return (
    <>
      <div class="code-toolbar">
        <h2 class="code-section-title">
          <StatusMark status={x.state === "open" ? "open" : "closed"} /> {x.title}
        </h2>
        {write ? (
          <span class="code-actions">
            <Button variant="secondary" onClick={() => set({ state: x.state === "open" ? "closed" : "open" })}>
              {x.state === "open" ? "Close" : "Reopen"}
            </Button>
            <Button variant="secondary" href={`${base}/milestones/${id}/edit`}>
              Edit
            </Button>
          </span>
        ) : null}
      </div>
      <Facts compact items={[["Done", `${pct(x)}%`], ["Open", x.open], ["Closed", x.closed], ...(x.due ? [["Due", x.due]] : [])]} />
      {x.description ? <p>{x.description}</p> : null}
      <IssueList owner={owner} repo={repo} info={info} base={base} me={me} view="" fixed={{ milestone: String(x.id) }} key={x.id} />
    </>
  );
}

export function MilestoneForm({ owner, repo, info, base, id = null }) {
  const existing = useData(() => (id ? api(repoApi(owner, repo, `milestones/${id}`)) : Promise.resolve(null)), `${owner}/${repo}:milestone-form:${id}`);
  const [form, setForm] = useState(null);
  const [asking, setAsking] = useState(false);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  if (existing.error) return <ErrorState error={existing.error} onRetry={existing.reload} what="This milestone" />;
  if (id && !existing.data) return <Loading rows={3} />;
  const f = form || (existing.data ? { title: existing.data.title, description: existing.data.description, due: existing.data.due || "" } : { title: "", description: "", due: "" });
  const set = (k, v) => setForm({ ...f, [k]: v });
  const save = (e) => {
    e.preventDefault();
    api(repoApi(owner, repo, id ? `milestones/${id}` : "milestones"), { method: "POST", body: { title: f.title, description: f.description, due: f.due || null } }).then(
      (m) => navigate(`${base}/milestones/${m.id}`),
      (err) => toast(err.message, "error"),
    );
  };
  const remove = () => api(repoApi(owner, repo, `milestones/${id}`), { method: "DELETE" }).then(() => navigate(`${base}/milestones`), (err) => toast(err.message, "error"));
  return (
    <form class="code-form" onSubmit={save}>
      <Field label="Title" id="ms-title">
        <input id="ms-title" class="code-input" value={f.title} onInput={(e) => set("title", e.currentTarget.value)} maxLength={100} autoFocus />
      </Field>
      <Field label="Due" id="ms-due">
        <input id="ms-due" class="code-input code-input--short" type="date" value={f.due} onInput={(e) => set("due", e.currentTarget.value)} />
      </Field>
      <Field label="Description" id="ms-desc" hint={`${f.description.length} / 1000`}>
        <textarea id="ms-desc" class="code-input code-textarea" rows={4} value={f.description} onInput={(e) => set("description", e.currentTarget.value)} maxLength={1000} />
      </Field>
      <div class="code-form-actions">
        <Button type="submit" disabled={!f.title.trim()}>
          {id ? "Save" : "Create milestone"}
        </Button>
        {id ? (
          <Button variant="secondary" onClick={() => (asking ? remove() : setAsking(true))}>
            {asking ? "Delete for good" : "Delete"}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={() => history.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
