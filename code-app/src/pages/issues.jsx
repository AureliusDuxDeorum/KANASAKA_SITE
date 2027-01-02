/**
 * A repo's issues (plan Phase 3, redesign R4): the list with filters and its views, one issue with its timeline, new issue (from a
 * template), labels and one label, and the issue templates.
 *   /cloud/<o>/<r>/issues?state=&q=&label=&assignee=&sort=     /cloud/<o>/<r>/issues/assigned | created | mentioned | pinned
 *   /cloud/<o>/<r>/issues/<n>     /cloud/<o>/<r>/issues/new[?template=]     /cloud/<o>/<r>/issues/labels[/<name>]     /cloud/<o>/<r>/issues/templates
 * Anyone who may read the repo opens issues and comments; changing labels, assignees and others' issues needs write.
 */
import { useEffect, useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { StartCloudTask, kscReply } from "./agents.jsx";
import { Button, Dialog, Empty, ErrorState, FilterBar, List, Loading, NotFound, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, useData } from "./common.jsx";
import { MilestoneForm, MilestoneView, Milestones } from "./milestones.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const q = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** The issue list's views: each is the list with one filter fixed to you. */
const ISSUE_VIEWS = [
  ["", "All"],
  ["assigned", "Assigned to you"],
  ["created", "Created by you"],
  ["mentioned", "Mentioning you"],
  ["pinned", "Pinned"],
  ["labels", "Labels"],
  ["milestones", "Milestones"],
  ["templates", "Templates"],
];
const fixedFor = (view, me) => ({ assigned: { assignee: me.userKey }, created: { author: me.userKey }, mentioned: { mention: me.userKey }, pinned: { pinned: "1" } })[view] || {};

function IssueNav({ base, view }) {
  return (
    <nav class="code-subnav code-scroll" aria-label="Issues">
      {ISSUE_VIEWS.map(([id, label]) => (
        <a key={id} href={`${base}${id ? `/${id}` : ""}`} aria-current={id === view ? "page" : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
}

export function IssuesSection({ owner, repo, info, rest, me }) {
  const [part, sub] = rest;
  const base = repoPath(owner, repo, "issues");
  const props = { owner, repo, info, base, me };
  let body;
  if (!part) body = <IssueList {...props} view="" />;
  else if (["assigned", "created", "mentioned", "pinned"].includes(part) && !sub) body = <IssueList {...props} view={part} key={part} />;
  else if (part === "new" && !sub) body = <NewIssue {...props} />;
  else if (part === "labels" && !sub) body = <Labels {...props} />;
  else if (part === "labels" && sub && rest.length === 2) body = <LabelPage {...props} name={sub} />;
  else if (part === "templates" && !sub) body = <Templates {...props} />;
  else if (part === "milestones" && !sub) body = <Milestones {...props} />;
  else if (part === "milestones" && sub === "new" && rest.length === 2) body = <MilestoneForm {...props} />;
  else if (part === "milestones" && /^\d{1,9}$/.test(sub || "") && rest.length === 2) body = <MilestoneView {...props} id={Number(sub)} IssueList={IssueList} />;
  else if (part === "milestones" && /^\d{1,9}$/.test(sub || "") && rest[2] === "edit" && rest.length === 3) body = <MilestoneForm {...props} id={Number(sub)} />;
  else if (/^\d+$/.test(part)) return <IssueView owner={owner} repo={repo} info={info} base={base} number={Number(part)} me={me} />;
  else body = <NotFound />;
  return (
    <RepoFrame owner={owner} repo={repo} section="issues">
      {part !== "new" ? <IssueNav base={base} view={part || ""} /> : null}
      {body}
    </RepoFrame>
  );
}

function IssueList({ owner, repo, info, base, me, view = "", fixed: given }) {
  const fixed = given || fixedFor(view, me);
  const here = view ? `${base}/${view}` : base;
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
  const key = `${view}|${JSON.stringify(fixed)}|${state}|${query}|${label}|${assignee}|${sort}`;
  useEffect(() => {
    if (!given) history.replaceState(null, "", `${here}${q({ state: state === "open" ? "" : state, q: query, label, assignee, sort: sort === "updated" ? "" : sort })}`);
  }, [key]);
  const list = useData(() => api(`${repoApi(owner, repo, "issues")}${q({ state, q: query, label, assignee, sort, ...fixed })}`), `${owner}/${repo}:${key}`);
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
          <Button href={`${base}/new`}>New issue</Button>
        </span>
      </div>
      <FilterBar query={text} onQuery={setText} placeholder="Search issues" sort={{ value: sort, onChange: setSort, options: [["updated", "Recently updated"], ["created", "Newest"], ["oldest", "Oldest"], ["comments", "Most discussed"]] }} />
      <div class="code-filter">
        {fixed.label ? null : (
        <Select class="code-select" value={label} onChange={(e) => setLabel(e.currentTarget.value)} aria-label="Label">
          <option value="">All labels</option>
          {(labels.data?.labels || []).map((l) => (
            <option value={l.name} key={l.name}>
              {l.name}
            </option>
          ))}
        </Select>
        )}
        {fixed.assignee ? null : (
        <Select class="code-select" value={assignee} onChange={(e) => setAssignee(e.currentTarget.value)} aria-label="Assignee">
          <option value="">Anyone</option>
          {(people.data?.people || []).map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        )}
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Issues" />
      ) : !list.data ? (
        <Loading rows={5} label="Loading issues" />
      ) : list.data.issues.length === 0 ? (
        <Empty
          title={view === "pinned" ? "Nothing pinned" : view === "assigned" ? "Nothing assigned to you" : view === "created" ? "None of yours" : view === "mentioned" ? "No mentions of you" : query || label || assignee ? "No issue matches" : state === "closed" ? "No closed issues" : "No open issues"}
          action={!view && state === "open" && !query ? { label: "New issue", href: `${base}/new` } : null}
        />
      ) : (
        <List label="Issues">
          {list.data.issues.map((i) => (
            <Row
              key={i.number}
              href={`${base}/${i.number}`}
              mark={<StatusMark status={i.state === "open" ? "open" : "closed"} />}
              title={i.title}
              meta={[`#${i.number}`, i.pinned ? "pinned" : null, i.milestone ? `◇ ${i.milestone.title}` : null, ...i.labels, `by ${i.author.name}`, i.assignees.length ? `→ ${i.assignees.map((a) => a.name).join(", ")}` : null]}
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

// Issue templates are Markdown files in the repo, under .cloud/ISSUE_TEMPLATE/ (or .github/ISSUE_TEMPLATE/), with an optional head:
//   ---\nname: Bug report\ntitle: "[Bug] "\nlabels: bug, triage\n---\n<the body>
export const TEMPLATE_DIRS = [".cloud/ISSUE_TEMPLATE", ".github/ISSUE_TEMPLATE"];

export function parseTemplate(file, text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const head = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z]+):\s*(.*)$/);
    if (kv) head[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return {
    file,
    name: head.name || file.replace(/\.md$/i, ""),
    title: head.title || "",
    labels: (head.labels || "").split(",").map((x) => x.trim()).filter(Boolean),
    body: m ? text.slice(m[0].length) : text,
  };
}

/** The repo's issue templates at its main branch (the first folder that has any), at most 10. */
function useTemplates(owner, repo, info) {
  return useData(async () => {
    for (const dir of TEMPLATE_DIRS) {
      const t = await api(`${repoApi(owner, repo, "tree")}${q({ ref: info.head, path: dir })}`).catch(() => null);
      const files = (t?.entries || []).filter((e) => e.kind === "file" && /\.md$/i.test(e.name)).slice(0, 10);
      if (!files.length) continue;
      const out = [];
      for (const f of files) {
        const b = await api(`${repoApi(owner, repo, "blob")}${q({ ref: info.head, path: f.path })}`).catch(() => null);
        if (b?.encoding === "utf8") out.push({ ...parseTemplate(f.name, b.content), path: f.path });
      }
      return { dir, templates: out };
    }
    return { dir: TEMPLATE_DIRS[0], templates: [] };
  }, `${owner}/${repo}:templates`);
}

function NewIssue({ owner, repo, info, base }) {
  const search = new URLSearchParams(location.search);
  const chosen = search.get("template");
  const t = useTemplates(owner, repo, info);
  if (!t.data) return <Loading rows={4} />;
  const tpl = chosen ? t.data.templates.find((x) => x.file === chosen) : null;
  if (!chosen && t.data.templates.length)
    return (
      <List label="Templates">
        {t.data.templates.map((x) => (
          <Row key={x.file} href={`${base}/new?template=${encodeURIComponent(x.file)}`} mark={<span class="code-mono">▤</span>} title={x.name} meta={[x.title || null, ...x.labels]} />
        ))}
        <Row href={`${base}/new?template=-`} mark={<span class="code-mono">□</span>} title="Blank issue" />
      </List>
    );
  return <NewIssueForm owner={owner} repo={repo} base={base} key={chosen || ""} template={tpl} />;
}

function NewIssueForm({ owner, repo, base, template }) {
  const [title, setTitle] = useState(template?.title || "");
  const [body, setBody] = useState(template?.body || "");
  const [busy, setBusy] = useState(false);
  const draft = `kanasaka-code-draft:${owner}/${repo}:new-issue${template ? `:${template.file}` : ""}`;
  const submit = async () => {
    if (!title.trim()) return toast("Give it a title.", "error");
    setBusy(true);
    try {
      const i = await api(repoApi(owner, repo, "issues"), { method: "POST", body: { title, body, ...(template?.labels.length ? { labels: template.labels } : {}) } });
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
  pinned: () => "pinned this",
  unpinned: () => "unpinned this",
  milestoned: (d) => `added this to ${d}`,
  demilestoned: (d) => `took this off ${d}`,
  queued: (d) => `added this to the merge queue${d ? ` (${d})` : ""}`,
  unqueued: (d) => (d ? `took this out of the merge queue: ${d}` : "took this out of the merge queue"),
  answered: () => "marked an answer",
  unanswered: () => "cleared the answer",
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
      kscReply(owner, repo, await post(`issues/${number}/comments`, { body: comment }));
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
          {manage ? (
            <button type="button" class="code-linkbtn" onClick={() => change({ pinned: !i.pinned })}>
              {i.pinned ? "Unpin" : "Pin"}
            </button>
          ) : null}
        </p>
        {manage ? <StartCloudTask owner={owner} repo={repo} origin={{ kind: "issue", number: i.number }} /> : null}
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
  const milestones = useData(() => (manage ? api(`${repoApi(owner, repo, "milestones")}?state=open`) : Promise.resolve({ milestones: [] })), `${owner}/${repo}:milestones:side:${manage}`);
  return (
    <>
      <section>
        <h2>Milestone</h2>
        {manage ? (
          <Select class="code-select" value={issue.milestone ? String(issue.milestone.id) : ""} onChange={(e) => onChange({ milestone: e.currentTarget.value ? Number(e.currentTarget.value) : null })} aria-label="Milestone">
            <option value="">None</option>
            {[...(milestones.data?.milestones || []), ...(issue.milestone && !(milestones.data?.milestones || []).some((m) => m.id === issue.milestone.id) ? [issue.milestone] : [])].map((m) => (
              <option key={m.id} value={String(m.id)}>
                {m.title}
              </option>
            ))}
          </Select>
        ) : issue.milestone ? (
          <p>
            <a href={`${repoPath(owner, repo, "issues")}/milestones/${issue.milestone.id}`}>{issue.milestone.title}</a>
          </p>
        ) : (
          <p class="code-state-text">None</p>
        )}
      </section>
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
              href={`${base}/labels/${encodeURIComponent(l.name)}`}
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

/** One label: rename it, change its description, and its issues. */
function LabelPage({ owner, repo, info, base, me, name }) {
  const labels = useData(() => api(repoApi(owner, repo, "labels")), `${owner}/${repo}:labels-page`);
  const [edit, setEdit] = useState(null);
  const manage = may(info, "write");
  const l = labels.data?.labels.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (labels.error) return <ErrorState error={labels.error} onRetry={labels.reload} what="Labels" />;
  if (!labels.data) return <Loading rows={3} />;
  if (!l) return <Empty title="There is no such label" action={{ label: "Labels", href: `${base}/labels` }} />;
  const save = async (e) => {
    e.preventDefault();
    try {
      const to = edit.name.trim();
      if (to !== l.name) await api(repoApi(owner, repo, "labels"), { method: "POST", body: { name: l.name, rename: to } });
      await api(repoApi(owner, repo, "labels"), { method: "POST", body: { name: to, description: edit.description } });
      toast("Saved.");
      setEdit(null);
      if (to !== l.name) navigate(`${base}/labels/${encodeURIComponent(to)}`, { replace: true });
      else labels.reload();
    } catch (err) {
      toast(err.message, "error");
    }
  };
  return (
    <>
      <div class="code-toolbar">
        <span>
          <span class="badge code-label">{l.name}</span> {l.description ? <span class="code-mono">{l.description}</span> : null}
        </span>
        {manage && !edit ? (
          <Button variant="secondary" onClick={() => setEdit({ name: l.name, description: l.description || "" })}>
            Edit
          </Button>
        ) : null}
      </div>
      {edit ? (
        <form class="code-form" onSubmit={save} aria-label="Edit label">
          <Field label="Name" id="lb-name">
            <input id="lb-name" class="code-input" value={edit.name} onInput={(e) => setEdit({ ...edit, name: e.currentTarget.value })} maxLength={50} />
          </Field>
          <Field label="Description" id="lb-desc">
            <input id="lb-desc" class="code-input" value={edit.description} onInput={(e) => setEdit({ ...edit, description: e.currentTarget.value })} maxLength={200} />
          </Field>
          <div class="code-form-actions">
            <Button type="submit" disabled={!edit.name.trim()}>
              Save
            </Button>
            <Button variant="secondary" onClick={() => setEdit(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      <IssueList owner={owner} repo={repo} info={info} base={base} me={me} view="" fixed={{ label: l.name }} key={l.name} />
    </>
  );
}

/** The issue templates in the repo: open one to use it, or edit it as a file. */
function Templates({ owner, repo, info, base }) {
  const t = useTemplates(owner, repo, info);
  const code = repoPath(owner, repo, "code");
  const write = may(info, "write");
  if (t.error) return <ErrorState error={t.error} onRetry={t.reload} what="Templates" />;
  if (!t.data) return <Loading rows={3} />;
  return (
    <>
      {write ? (
        <p>
          <Button href={`${code}/new${q({ ref: info.head, path: t.data.dir })}`}>Add template</Button>
        </p>
      ) : null}
      {!t.data.templates.length ? (
        <Empty title="No templates" />
      ) : (
        <List label="Templates">
          {t.data.templates.map((x) => (
            <Row
              key={x.file}
              href={`${base}/new?template=${encodeURIComponent(x.file)}`}
              mark={<span class="code-mono">▤</span>}
              title={x.name}
              meta={[x.path, ...x.labels]}
              end={
                write ? (
                  <span class="code-actions" onClick={(e) => e.preventDefault()}>
                    <Button variant="secondary" href={`${code}/edit${q({ ref: info.head, path: x.path })}`}>
                      Edit
                    </Button>
                  </span>
                ) : null
              }
            />
          ))}
        </List>
      )}
    </>
  );
}
