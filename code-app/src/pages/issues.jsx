/**
 * A repo's issues (plan Phase 3): the list with filters, one issue with its timeline, new issue, and labels.
 *   /code/<o>/<r>/issues?state=&q=&label=&assignee=&sort=     /code/<o>/<r>/issues/<n>     /code/<o>/<r>/issues/new     /code/<o>/<r>/issues/labels
 * Anyone who may read the repo opens issues and comments; changing labels, assignees and others' issues needs write.
 */
import { useEffect, useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { Button, Dialog, Empty, ErrorState, FilterBar, List, Loading, NotFound, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, useData } from "./common.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const q = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};

export function IssuesSection({ owner, repo, info, rest, me }) {
  const [part] = rest;
  const base = repoPath(owner, repo, "issues");
  let body;
  if (!part) body = <IssueList owner={owner} repo={repo} info={info} base={base} />;
  else if (part === "new") body = <NewIssue owner={owner} repo={repo} info={info} base={base} />;
  else if (part === "labels") body = <Labels owner={owner} repo={repo} info={info} base={base} />;
  else if (/^\d+$/.test(part)) return <IssueView owner={owner} repo={repo} info={info} base={base} number={Number(part)} me={me} />;
  else body = <NotFound />;
  return (
    <RepoFrame owner={owner} repo={repo} section="issues">
      {body}
    </RepoFrame>
  );
}

function IssueList({ owner, repo, info, base }) {
  const search = new URLSearchParams(location.search);
  const [state, setState] = useState(search.get("state") || "open");
  const [text, setText] = useState(search.get("q") || "");
  const [label, setLabel] = useState(search.get("label") || "");
  const [assignee, setAssignee] = useState(search.get("assignee") || "");
  const [sort, setSort] = useState(search.get("sort") || "updated");
  const [query, setQuery] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setQuery(text), 250);
    return () => clearTimeout(t);
  }, [text]);
  const key = `${state}|${query}|${label}|${assignee}|${sort}`;
  useEffect(() => {
    history.replaceState(null, "", `${base}${q({ state: state === "open" ? "" : state, q: query, label, assignee, sort: sort === "updated" ? "" : sort })}`);
  }, [key]);
  const list = useData(() => api(`${repoApi(owner, repo, "issues")}${q({ state, q: query, label, assignee, sort })}`), `${owner}/${repo}:${key}`);
  const labels = useData(() => api(repoApi(owner, repo, "labels")), `${owner}/${repo}:labels`);
  const people = useData(() => api(repoApi(owner, repo, "people")), `${owner}/${repo}:people`);
  const counts = list.data?.counts;
  return (
    <>
      <div class="code-toolbar">
        <Toggle
          label="State"
          value={state}
          onChange={setState}
          options={[
            ["open", `Open${counts ? ` ${counts.open}` : ""}`],
            ["closed", `Closed${counts ? ` ${counts.closed}` : ""}`],
            ["all", "All"],
          ]}
        />
        <span class="code-actions">
          <Button variant="secondary" href={`${base}/labels`}>
            Labels
          </Button>
          <Button href={`${base}/new`}>New issue</Button>
        </span>
      </div>
      <FilterBar query={text} onQuery={setText} placeholder="Search issues" sort={{ value: sort, onChange: setSort, options: [["updated", "Recently updated"], ["created", "Newest"], ["oldest", "Oldest"], ["comments", "Most discussed"]] }} />
      <div class="code-filter">
        <Select class="code-select" value={label} onChange={(e) => setLabel(e.currentTarget.value)} aria-label="Label">
          <option value="">All labels</option>
          {(labels.data?.labels || []).map((l) => (
            <option value={l.name} key={l.name}>
              {l.name}
            </option>
          ))}
        </Select>
        <Select class="code-select" value={assignee} onChange={(e) => setAssignee(e.currentTarget.value)} aria-label="Assignee">
          <option value="">Anyone</option>
          {(people.data?.people || []).map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Issues" />
      ) : !list.data ? (
        <Loading rows={5} label="Loading issues" />
      ) : list.data.issues.length === 0 ? (
        <Empty title={query || label || assignee ? "No issue matches" : state === "closed" ? "No closed issues" : "No open issues"} action={state === "open" && !query ? { label: "New issue", href: `${base}/new` } : null} />
      ) : (
        <List label="Issues">
          {list.data.issues.map((i) => (
            <Row
              key={i.number}
              href={`${base}/${i.number}`}
              mark={<StatusMark status={i.state === "open" ? "open" : "closed"} />}
              title={i.title}
              meta={[`#${i.number}`, ...i.labels, `by ${i.author.name}`, i.assignees.length ? `→ ${i.assignees.map((a) => a.name).join(", ")}` : null]}
              end={`${i.comments ? `${i.comments} · ` : ""}${ago(i.updated_at)}`}
            />
          ))}
        </List>
      )}
    </>
  );
}

/** Markdown with a Write / Preview switch; the draft is kept in this browser until it is sent. Ctrl+Enter sends. */
export function MarkdownBox({ value, onChange, draftKey, label, onSubmit, rows = 8 }) {
  const [tab, setTab] = useState("write");
  useEffect(() => {
    if (!draftKey) return;
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved && !value) onChange(saved);
    } catch {}
  }, [draftKey]);
  useEffect(() => {
    if (!draftKey) return;
    try {
      if (value) localStorage.setItem(draftKey, value);
      else localStorage.removeItem(draftKey);
    } catch {}
  }, [value]);
  return (
    <div class="code-mdbox">
      <Toggle label="Write or preview" value={tab} onChange={setTab} options={[["write", "Write"], ["preview", "Preview"]]} />
      {tab === "write" ? (
        <textarea
          class="code-textarea"
          rows={rows}
          value={value}
          onInput={(e) => onChange(e.currentTarget.value)}
          aria-label={label}
          placeholder="Markdown is fine"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && onSubmit) {
              e.preventDefault();
              onSubmit();
            }
          }}
        />
      ) : value.trim() ? (
        <Markdown source={value} class="prose code-mdpreview" />
      ) : (
        <p class="code-state-text code-mdpreview">Nothing to preview.</p>
      )}
    </div>
  );
}

function NewIssue({ owner, repo, info, base }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const draft = `kanasaka-code-draft:${owner}/${repo}:new-issue`;
  const submit = async () => {
    if (!title.trim()) return toast("Give it a title.", "error");
    setBusy(true);
    try {
      const i = await api(repoApi(owner, repo, "issues"), { method: "POST", body: { title, body } });
      try {
        localStorage.removeItem(draft);
      } catch {}
      navigate(`${base}/${i.number}`);
    } catch (e) {
      toast(e.message, "error");
      setBusy(false);
    }
  };
  return (
    <form
      class="code-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Field label="Title" id="ni-title">
        <input id="ni-title" class="code-input" value={title} onInput={(e) => setTitle(e.currentTarget.value)} maxLength={256} autoFocus />
      </Field>
      <MarkdownBox value={body} onChange={setBody} draftKey={draft} label="Description" onSubmit={submit} rows={12} />
      <div class="code-form-actions code-form-actions--sticky">
        <Button type="submit" disabled={busy}>
          {busy ? "Opening" : "Open issue"}
        </Button>
        <Button variant="secondary" href={base}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const EVENTS = {
  labeled: (d) => `added the label ${d}`,
  unlabeled: (d) => `removed the label ${d}`,
  assigned: (d) => `assigned ${d}`,
  unassigned: (d) => `unassigned ${d}`,
  renamed: (d) => `changed the title: ${d}`,
  closed: (d) => (d ? `closed this ${d}` : "closed this"),
  reopened: () => "reopened this",
  merged: (d, t) => `merged this${t.body && t.body !== "push" ? ` (${t.body})` : ""}${d ? ` as ${d.slice(0, 7)}` : ""}`,
  pushed: (d) => `pushed ${d.slice(0, 7)}`,
  base_changed: (d) => `changed the base: ${d}`,
  ready: () => "marked this ready for review",
  draft: () => "marked this as a draft",
};
const REVIEW_WORDS = { approved: "approved these changes", changes: "requested changes", comment: "reviewed" };

export function Timeline({ issue, me, onEdit, onRemove }) {
  return (
    <ol class="code-timeline" aria-label="Timeline">
      {issue.timeline.map((t) =>
        t.kind === "review" ? (
          <li key={t.id} class={`code-comment code-review code-review--${t.detail}`}>
            <p class="code-comment-head">
              <strong>{t.author.name}</strong> {REVIEW_WORDS[t.detail] || "reviewed"} <span class="code-mono">{ago(t.at)}</span>
            </p>
            {t.body.trim() ? <Markdown source={t.body} class="prose code-comment-body" /> : null}
          </li>
        ) : t.kind === "comment" ? (
          <li key={t.id} class="code-comment">
            <p class="code-comment-head">
              <strong>{t.author.name}</strong> <span class="code-mono">{ago(t.at)}{t.edited_at ? " · edited" : ""}</span>
              {onEdit && t.author.id === me ? (
                <button type="button" class="code-linkbtn" onClick={() => onEdit(t)}>
                  Edit
                </button>
              ) : null}
              {onRemove && (t.author.id === me || onRemove.moderate) ? (
                <button type="button" class="code-linkbtn" onClick={() => onRemove(t)}>
                  Delete
                </button>
              ) : null}
            </p>
            <Markdown source={t.body} class="prose code-comment-body" />
          </li>
        ) : (
          <li key={t.id} class="code-event code-mono">
            {t.author.name} {(EVENTS[t.kind] || ((d) => `${t.kind} ${d}`))(t.detail, t)} · {ago(t.at)}
          </li>
        ),
      )}
    </ol>
  );
}

function IssueView({ owner, repo, info, base, number, me }) {
  const issue = useData(() => api(repoApi(owner, repo, `issues/${number}`)), `${owner}/${repo}#${number}`);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [titleEdit, setTitleEdit] = useState(null);
  const myId = me.userKey;
  const post = (path, body) => api(repoApi(owner, repo, path), { method: "POST", body });
  const send = async () => {
    if (!comment.trim()) return;
    setBusy(true);
    try {
      await post(`issues/${number}/comments`, { body: comment });
      setComment("");
      try {
        localStorage.removeItem(`kanasaka-code-draft:${owner}/${repo}:${number}`);
      } catch {}
      issue.reload();
    } catch (e) {
      toast(e.message, "error");
    }
    setBusy(false);
  };
  const change = (body) => post(`issues/${number}`, body).then(() => issue.reload(), (e) => toast(e.message, "error"));
  if (issue.error) return <RepoFrame owner={owner} repo={repo} section="issues">{issue.error.status === 404 ? <NotFound /> : <ErrorState error={issue.error} onRetry={issue.reload} what={`Issue #${number}`} />}</RepoFrame>;
  if (!issue.data) return <RepoFrame owner={owner} repo={repo} section="issues"><Loading rows={6} /></RepoFrame>;
  const i = issue.data;
  const manage = may(info, "write");
  const own = i.author.id === myId;
  const side = <IssueSide owner={owner} repo={repo} issue={i} manage={manage} onChange={change} />;
  return (
    <RepoFrame owner={owner} repo={repo} section="issues" side={side}>
      <header class="code-issue-head">
        {titleEdit !== null ? (
          <form
            class="code-filter"
            onSubmit={(e) => {
              e.preventDefault();
              change({ title: titleEdit }).then(() => setTitleEdit(null));
            }}
          >
            <input class="code-input" value={titleEdit} onInput={(e) => setTitleEdit(e.currentTarget.value)} maxLength={256} aria-label="Title" />
            <Button type="submit">Save</Button>
            <Button variant="secondary" onClick={() => setTitleEdit(null)}>
              Cancel
            </Button>
          </form>
        ) : (
          <h2 class="code-issue-title">
            {i.title} <span class="code-mono">#{i.number}</span>
          </h2>
        )}
        <p class="code-issue-meta">
          <StatusMark status={i.state === "open" ? "open" : "closed"} /> <span class="badge">{i.state === "open" ? "Open" : "Closed"}</span>{" "}
          <span class="code-mono">
            {i.author.name} opened this {ago(i.created_at)} · {i.comments} {i.comments === 1 ? "comment" : "comments"}
          </span>
          {(manage || own) && titleEdit === null ? (
            <button type="button" class="code-linkbtn" onClick={() => setTitleEdit(i.title)}>
              Edit title
            </button>
          ) : null}
        </p>
      </header>
      {i.body.trim() ? <Markdown source={i.body} class="prose code-issue-body" /> : <p class="code-state-text">No description.</p>}
      <Timeline issue={i} me={myId} onEdit={(t) => setEditing({ id: t.id, body: t.body })} onRemove={Object.assign((t) => api(repoApi(owner, repo, `issues/${number}/comments/${t.id}`), { method: "DELETE" }).then(() => issue.reload(), (e) => toast(e.message, "error")), { moderate: manage })} />
      <section class="code-section" aria-label="Comment">
        <MarkdownBox value={comment} onChange={setComment} draftKey={`kanasaka-code-draft:${owner}/${repo}:${number}`} label="Comment" onSubmit={send} />
        <div class="code-form-actions code-form-actions--sticky">
          <Button disabled={busy || !comment.trim()} onClick={send}>
            Comment
          </Button>
          {manage || own ? (
            <Button variant="secondary" onClick={() => change({ state: i.state === "open" ? "closed" : "open" })}>
              {i.state === "open" ? "Close issue" : "Reopen issue"}
            </Button>
          ) : null}
        </div>
      </section>
      {editing ? (
        <Dialog
          title="Edit comment"
          onClose={() => setEditing(null)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button onClick={() => post(`issues/${number}/comments/${editing.id}`, { body: editing.body }).then(() => (setEditing(null), issue.reload()), (e) => toast(e.message, "error"))}>Save</Button>
            </>
          }
        >
          <MarkdownBox value={editing.body} onChange={(b) => setEditing({ ...editing, body: b })} label="Comment" />
        </Dialog>
      ) : null}
    </RepoFrame>
  );
}

export function IssueSide({ owner, repo, issue, manage, onChange }) {
  const people = useData(() => api(repoApi(owner, repo, "people")), `${owner}/${repo}:people`);
  const labels = useData(() => api(repoApi(owner, repo, "labels")), `${owner}/${repo}:labels`);
  const [newLabel, setNewLabel] = useState("");
  const has = (id) => issue.assignees.some((a) => a.id === id);
  const toggleAssignee = (p) => onChange({ assignees: has(p.id) ? issue.assignees.filter((a) => a.id !== p.id) : [...issue.assignees, { id: p.id }] });
  const toggleLabel = (name) => onChange({ labels: issue.labels.some((l) => l.toLowerCase() === name.toLowerCase()) ? issue.labels.filter((l) => l.toLowerCase() !== name.toLowerCase()) : [...issue.labels, name] });
  return (
    <>
      <section>
        <h2>Assignees</h2>
        {manage ? (
          (people.data?.people || []).map((p) => (
            <label class="code-check" key={p.id}>
              <input type="checkbox" checked={has(p.id)} onChange={() => toggleAssignee(p)} /> {p.name}
            </label>
          ))
        ) : issue.assignees.length ? (
          <p>{issue.assignees.map((a) => a.name).join(", ")}</p>
        ) : (
          <p class="code-state-text">Nobody</p>
        )}
      </section>
      <section>
        <h2>Labels</h2>
        {manage ? (
          <>
            {(labels.data?.labels || []).map((l) => (
              <label class="code-check" key={l.name}>
                <input type="checkbox" checked={issue.labels.some((x) => x.toLowerCase() === l.name.toLowerCase())} onChange={() => toggleLabel(l.name)} /> {l.name}
              </label>
            ))}
            <form
              class="code-filter"
              onSubmit={(e) => {
                e.preventDefault();
                if (newLabel.trim()) onChange({ labels: [...issue.labels, newLabel.trim()] }).then(() => (setNewLabel(""), labels.reload()));
              }}
            >
              <input class="code-input" value={newLabel} onInput={(e) => setNewLabel(e.currentTarget.value)} placeholder="New label" aria-label="New label" maxLength={50} />
            </form>
          </>
        ) : issue.labels.length ? (
          <p>
            {issue.labels.map((l) => (
              <span class="badge code-label" key={l}>
                {l}
              </span>
            ))}
          </p>
        ) : (
          <p class="code-state-text">None</p>
        )}
      </section>
    </>
  );
}

function Labels({ owner, repo, info, base }) {
  const labels = useData(() => api(repoApi(owner, repo, "labels")), `${owner}/${repo}:labels-page`);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const manage = may(info, "write");
  const save = (e) => {
    e.preventDefault();
    api(repoApi(owner, repo, "labels"), { method: "POST", body: { name, description } }).then(() => (setName(""), setDescription(""), labels.reload()), (err) => toast(err.message, "error"));
  };
  const remove = (l) => api(repoApi(owner, repo, `labels/${encodeURIComponent(l)}`), { method: "DELETE" }).then(() => labels.reload(), (err) => toast(err.message, "error"));
  return (
    <>
      <p>
        <Button variant="secondary" href={base}>
          Issues
        </Button>
      </p>
      {manage ? (
        <form class="code-filter" onSubmit={save} aria-label="New label">
          <input class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="Label" aria-label="Label" maxLength={50} />
          <input class="code-input" value={description} onInput={(e) => setDescription(e.currentTarget.value)} placeholder="Description" aria-label="Description" maxLength={200} />
          <Button type="submit" disabled={!name.trim()}>
            Save label
          </Button>
        </form>
      ) : null}
      {labels.error ? (
        <ErrorState error={labels.error} onRetry={labels.reload} what="Labels" />
      ) : !labels.data ? (
        <Loading rows={3} />
      ) : labels.data.labels.length === 0 ? (
        <Empty title="No labels" />
      ) : (
        <List label="Labels">
          {labels.data.labels.map((l) => (
            <Row
              key={l.name}
              href={`${base}?label=${encodeURIComponent(l.name)}`}
              mark={<span class="badge code-label">{l.name}</span>}
              title={l.description || ""}
              end={
                <span class="code-actions">
                  <span>{l.open} open</span>
                  {manage ? (
                    <button
                      type="button"
                      class="code-linkbtn"
                      onClick={(e) => {
                        e.preventDefault();
                        remove(l.name);
                      }}
                    >
                      Delete
                    </button>
                  ) : null}
                </span>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

