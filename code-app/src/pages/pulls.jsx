/**
 * A repo's pull requests (plan Phase 3, redesign R4): the list and its views, opening one from two branches, and one pull with
 * Conversation · Commits · Checks · Files · Reviews, line comments and the merge box.
 *   /cloud/<o>/<r>/pulls?state=&q=     /cloud/<o>/<r>/pulls/review-requests | created | assigned | drafts | ready
 *   /cloud/<o>/<r>/pulls/new?base=&head=     /cloud/<o>/<r>/pulls/<n>[/commits|/checks|/files|/reviews]
 * Anyone who may read opens pulls, reviews and comments; changing others' pulls needs write; merging needs maintain.
 */
import { useEffect, useState } from "preact/hooks";
import { api, ago, repoApi, repoPath, taskHref } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { StartCloudTask, kscReply } from "./agents.jsx";
import { Button, Dialog, Empty, ErrorState, Facts, FilterBar, List, Loading, NotFound, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { Diff } from "../components/diff.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, useData } from "./common.jsx";
import { IssueSide, MarkdownBox, Timeline } from "./issues.jsx";
import { RunRow, runMark } from "./actions.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const q = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};
const markOf = (p) => (p.state === "merged" ? "merged" : p.state === "closed" ? "closed" : (p.draft ?? p.pull?.draft) ? "draft" : "open");
const WORD = { merged: "Merged", closed: "Closed", draft: "Draft", open: "Open" };
const DECISION = { approved: "Approved", changes: "Changes requested" };
const METHODS = [
  ["merge", "Merge commit"],
  ["squash", "Squash"],
  ["rebase", "Rebase"],
];

/** The list's views. Review requests are open pulls of others that have no decision yet; ready to merge is approved, not a draft, and no
 * check failing or running. */
const PULL_VIEWS = [
  ["", "All"],
  ["review-requests", "Review requests"],
  ["created", "Created by you"],
  ["assigned", "Assigned to you"],
  ["drafts", "Drafts"],
  ["ready", "Ready to merge"],
  ["queue", "Merge queue"],
];
const pullFixed = (view, me) =>
  ({ "review-requests": { state: "open", draft: "0", decision: "none" }, created: { author: me.userKey }, assigned: { assignee: me.userKey }, drafts: { state: "open", draft: "1" }, ready: { ready: "1" } })[view] || {};
const PULL_EMPTY = { "review-requests": "Nothing waits for a review", created: "None of yours", assigned: "Nothing assigned to you", drafts: "No drafts", ready: "Nothing ready to merge" };

export function PullsSection({ owner, repo, info, rest, me }) {
  const [part, tab] = rest;
  const base = repoPath(owner, repo, "pulls");
  if (/^\d+$/.test(part || "") && (!tab || ["commits", "checks", "files", "reviews"].includes(tab)) && rest.length <= 2) return <PullView owner={owner} repo={repo} info={info} base={base} number={Number(part)} tab={tab || "conversation"} me={me} />;
  const view = !part ? "" : PULL_VIEWS.some(([id]) => id === part) && !tab ? part : null;
  return (
    <RepoFrame owner={owner} repo={repo} section="pulls">
      {part !== "new" ? (
        <nav class="code-subnav code-scroll" aria-label="Pull requests">
          {PULL_VIEWS.map(([id, label]) => (
            <a key={id} href={`${base}${id ? `/${id}` : ""}`} aria-current={id === view ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>
      ) : null}
      {view === "queue" ? <QueueList owner={owner} repo={repo} base={base} /> : view !== null ? <PullList owner={owner} repo={repo} base={base} view={view} me={me} key={view} /> : part === "new" && !tab ? <NewPull owner={owner} repo={repo} info={info} base={base} /> : <NotFound />}
    </RepoFrame>
  );
}

/** The merge queue: each branch's line, in the order its pull requests will land. */
function QueueList({ owner, repo, base }) {
  const data = useData(() => api(repoApi(owner, repo, "merge-queue")), `${owner}/${repo}:merge-queue`);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="The merge queue" />;
  if (!data.data) return <Loading rows={3} />;
  if (!data.data.queue.length) return <Empty title="The merge queue is empty" />;
  return (
    <List label="Merge queue">
      {data.data.queue.map((e) => (
        <Row key={e.number} href={`${base}/${e.number}`} mark={<span class="code-mono">{e.position}</span>} title={e.title || `#${e.number}`} meta={[`#${e.number}`, `into ${e.base}`, e.method, `by ${e.by}`]} end={ago(e.added_at)} />
      ))}
    </List>
  );
}

function PullList({ owner, repo, base, view = "", me }) {
  const fixed = pullFixed(view, me);
  const here = view ? `${base}/${view}` : base;
  const search = new URLSearchParams(location.search);
  const [state, setState] = useState(search.get("state") || "open");
  const [text, setText] = useState(search.get("q") || "");
  const [sort, setSort] = useState(search.get("sort") || "updated");
  const [query, setQuery] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setQuery(text), 250);
    return () => clearTimeout(t);
  }, [text]);
  const key = `${view}|${state}|${query}|${sort}`;
  useEffect(() => {
    history.replaceState(null, "", `${here}${q({ state: state === "open" ? "" : state, q: query, sort: sort === "updated" ? "" : sort })}`);
  }, [key]);
  const list = useData(() => api(`${repoApi(owner, repo, "pulls")}${q({ state, q: query, sort, ...fixed })}`), `${owner}/${repo}:pulls:${key}`);
  // Review requests leave out your own pulls.
  const shown = list.data ? (view === "review-requests" ? list.data.pulls.filter((p) => p.author.id !== me.userKey) : list.data.pulls) : [];
  const fixedState = Boolean(fixed.state || fixed.ready);
  const counts = list.data?.counts;
  return (
    <>
      <div class="code-toolbar">
        {fixedState ? (
          <span />
        ) : (
          <Toggle
            label="State"
            value={state}
            onChange={setState}
            options={[
              ["open", `Open${counts && !view ? ` ${counts.open}` : ""}`],
              ["merged", `Merged${counts && !view ? ` ${counts.merged}` : ""}`],
              ["closed", `Closed${counts && !view ? ` ${counts.closed}` : ""}`],
              ["all", "All"],
            ]}
          />
        )}
        <span class="code-actions">
          <Button href={`${base}/new`}>New pull request</Button>
        </span>
      </div>
      <FilterBar query={text} onQuery={setText} placeholder="Search pull requests" sort={{ value: sort, onChange: setSort, options: [["updated", "Recently updated"], ["created", "Newest"], ["oldest", "Oldest"], ["comments", "Most discussed"]] }} />
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Pull requests" />
      ) : !list.data ? (
        <Loading rows={5} label="Loading pull requests" />
      ) : shown.length === 0 ? (
        <Empty title={view ? PULL_EMPTY[view] : query ? "No pull request matches" : `No ${state === "all" ? "" : state + " "}pull requests`} action={!view && state === "open" && !query ? { label: "New pull request", href: `${base}/new` } : null} />
      ) : (
        <List label="Pull requests">
          {shown.map((p) => (
            <Row
              key={p.number}
              href={`${base}/${p.number}`}
              mark={<StatusMark status={markOf(p)} />}
              title={p.title}
              meta={[`#${p.number}`, `${p.base} ← ${p.head}`, ...p.labels, `by ${p.author.name}`, DECISION[p.decision] || null, p.checks ? `checks ${p.checks}` : null]}
              end={`${p.comments ? `${p.comments} · ` : ""}${ago(p.updated_at)}`}
            />
          ))}
        </List>
      )}
    </>
  );
}

function BranchPicks({ info, b, h, onPick }) {
  const names = info.branches.map((x) => x.name);
  return (
    <div class="code-toolbar">
      <Select class="code-select" value={b} onChange={(e) => onPick(e.currentTarget.value, h)} aria-label="Base branch">
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </Select>
      <span class="code-mono">←</span>
      <Select class="code-select" value={h} onChange={(e) => onPick(b, e.currentTarget.value)} aria-label="Head branch">
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
      </Select>
    </div>
  );
}

function NewPull({ owner, repo, info, base }) {
  const search = new URLSearchParams(location.search);
  const names = info.branches.map((x) => x.name);
  const b = search.get("base") || info.head;
  const h = search.get("head") || names.find((n) => n !== b) || b;
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const cmp = useData(() => (b === h ? Promise.resolve(null) : api(`${repoApi(owner, repo, "compare")}${q({ base: b, head: h })}`)), `${owner}/${repo}:new-pull:${b}...${h}`);
  useEffect(() => {
    // One commit: its message is the title and description; more: the branch name is.
    const c = cmp.data?.commits;
    if (!c || title) return;
    if (c.length === 1) {
      const [subject, ...rest] = c[0].message.split("\n");
      setTitle(subject);
      if (!body) setBody(rest.join("\n").trim());
    } else if (c.length) setTitle(h.split("/").pop().replace(/[-_]+/g, " "));
  }, [cmp.data]);
  const draftKey = `kanasaka-code-draft:${owner}/${repo}:new-pull:${h}`;
  const submit = async () => {
    if (!title.trim()) return toast("Give it a title.", "error");
    setBusy(true);
    try {
      const p = await api(repoApi(owner, repo, "pulls"), { method: "POST", body: { title, body, base: b, head: h, draft } });
      try {
        localStorage.removeItem(draftKey);
      } catch {}
      navigate(`${base}/${p.number}`);
    } catch (e) {
      toast(e.message, "error");
      setBusy(false);
    }
  };
  return (
    <>
      <BranchPicks info={info} b={b} h={h} onPick={(nb, nh) => (setTitle(""), navigate(`${base}/new${q({ base: nb, head: nh })}`, { replace: true }))} />
      {b === h ? (
        <Empty title="Choose two different branches" />
      ) : cmp.error ? (
        <ErrorState error={cmp.error} onRetry={cmp.reload} what="The comparison" />
      ) : !cmp.data ? (
        <Loading rows={6} label="Comparing" />
      ) : cmp.data.ahead === 0 ? (
        <Empty title={`${h} has nothing that ${b} does not`} />
      ) : (
        <>
          <form
            class="code-form code-section code-section--first"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <Field label="Title" id="np-title">
              <input id="np-title" class="code-input" value={title} onInput={(e) => setTitle(e.currentTarget.value)} maxLength={256} />
            </Field>
            <MarkdownBox value={body} onChange={setBody} draftKey={draftKey} label="Description" onSubmit={submit} rows={10} />
            <label class="code-check">
              <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.currentTarget.checked)} /> Draft
            </label>
            <div class="code-form-actions code-form-actions--sticky">
              <Button type="submit" disabled={busy}>
                {busy ? "Opening" : draft ? "Open draft" : "Open pull request"}
              </Button>
              <Button variant="secondary" href={base}>
                Cancel
              </Button>
            </div>
          </form>
          <Changes owner={owner} repo={repo} cmp={cmp.data} />
        </>
      )}
    </>
  );
}

function Commits({ owner, repo, commits }) {
  return (
    <List label="Commits">
      {commits.map((c) => (
        <Row key={c.oid} href={`${repoPath(owner, repo, "code")}/commit/${c.oid}`} mark={<span class="code-mono">{c.oid.slice(0, 7)}</span>} title={c.message.split("\n")[0]} meta={[c.author]} end={ago(c.at)} />
      ))}
    </List>
  );
}

function Changes({ owner, repo, cmp }) {
  return (
    <>
      <section class="code-section" aria-label="Commits">
        <h2 class="code-section-title">
          {cmp.ahead} {cmp.ahead === 1 ? "commit" : "commits"}
        </h2>
        <Commits owner={owner} repo={repo} commits={cmp.commits} />
      </section>
      <section class="code-section" aria-label="Changes">
        <h2 class="code-section-title">Changes</h2>
        <Diff diff={cmp} />
      </section>
    </>
  );
}

/** What the pull's commits and files are compared from: the live branches while open; the commits it was merged from afterwards. */
function compareOf(p) {
  if (p.state === "merged" && p.pull.base_oid) return { base: p.pull.base_oid, head: p.pull.head_oid };
  if (p.state === "open") return { base: p.pull.base, head: p.pull.head };
  return { base: p.pull.base, head: p.pull.head_oid || p.pull.head };
}

function PullView({ owner, repo, info, base, number, tab, me }) {
  const loaded = useData(() => api(repoApi(owner, repo, `pulls/${number}`)), `${owner}/${repo}!${number}`);
  const [live, setLive] = useState(null);
  const [pending, setPending] = useState([]);
  const [reviewing, setReviewing] = useState(false);
  const [titleEdit, setTitleEdit] = useState(null);
  useEffect(() => (setLive(null), setPending([])), [number]);
  const p = live || loaded.data;
  const myId = me.userKey;
  const call = (path, body, method = "POST") =>
    api(repoApi(owner, repo, `pulls/${number}${path}`), { method, body }).then(
      (r) => (setLive(r), r),
      (e) => (toast(e.message, "error"), Promise.reject(e)),
    );
  if (loaded.error) return <RepoFrame owner={owner} repo={repo} section="pulls">{loaded.error.status === 404 ? <NotFound /> : <ErrorState error={loaded.error} onRetry={loaded.reload} what={`Pull request #${number}`} />}</RepoFrame>;
  if (!p) return <RepoFrame owner={owner} repo={repo} section="pulls"><Loading rows={6} /></RepoFrame>;
  const manage = may(info, "write");
  const own = p.author.id === myId;
  const mark = markOf(p);
  const here = `${base}/${number}`;
  const side = (
    <>
      <section>
        <h2>Reviews</h2>
        <Reviewers p={p} />
      </section>
      <IssueSide owner={owner} repo={repo} issue={p} manage={manage} onChange={(b) => call("", b).catch(() => undefined)} />
    </>
  );
  const ahead = p.status?.ahead;
  return (
    <RepoFrame owner={owner} repo={repo} section="pulls" side={side}>
      <header class="code-issue-head">
        {titleEdit !== null ? (
          <form
            class="code-filter"
            onSubmit={(e) => {
              e.preventDefault();
              call("", { title: titleEdit }).then(() => setTitleEdit(null), () => undefined);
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
            {p.title} <span class="code-mono">#{p.number}</span>
          </h2>
        )}
        <p class="code-issue-meta">
          <StatusMark status={mark} /> <span class="badge">{WORD[mark]}</span>{" "}
          <span class="code-mono">
            {p.author.name} {p.state === "merged" ? "merged" : "wants to merge"}
            {ahead ? ` ${ahead} ${ahead === 1 ? "commit" : "commits"}` : ""} into {p.pull.base} from {p.pull.head} · {ago(p.created_at)}
          </span>
          {(manage || own) && titleEdit === null ? (
            <button type="button" class="code-linkbtn" onClick={() => setTitleEdit(p.title)}>
              Edit title
            </button>
          ) : null}
        </p>
        <div class="code-toolbar">
          <nav class="code-subnav code-scroll" aria-label="Pull request">
            {[
              ["conversation", "Conversation", here],
              ["commits", "Commits", `${here}/commits`],
              ["checks", `Checks${p.checks?.length ? ` ${p.checks.length}` : ""}`, `${here}/checks`],
              ["files", "Files", `${here}/files`],
              ["reviews", `Reviews${p.reviews.length ? ` ${p.reviews.length}` : ""}`, `${here}/reviews`],
            ].map(([id, label, href]) => (
              <a href={href} key={id} aria-current={tab === id ? "page" : undefined}>
                {label}
              </a>
            ))}
          </nav>
          <span class="code-actions">
            <Button variant="secondary" href={`${repoPath(owner, repo, "code")}/compare${q({ base: p.pull.base, head: p.pull.head })}`}>
              Compare
            </Button>
            {p.state === "open" ? <Button onClick={() => setReviewing(true)}>{pending.length ? `Finish review (${pending.length})` : "Review"}</Button> : null}
          </span>
        </div>
        {manage ? <StartCloudTask owner={owner} repo={repo} origin={{ kind: "pull", number: p.number }} /> : null}
      </header>
      {tab === "conversation" ? (
        <Conversation owner={owner} repo={repo} p={p} me={myId} manage={manage} own={own} info={info} call={call} />
      ) : tab === "reviews" ? (
        <ReviewSummary p={p} here={here} />
      ) : tab === "checks" ? (
        p.checks?.length ? (
          <List label="Checks">
            {p.checks.map((r) => (
              <RunRow key={r.id} owner={owner} repo={repo} r={r} />
            ))}
          </List>
        ) : (
          <Empty title="No checks" />
        )
      ) : (
        <PullChanges owner={owner} repo={repo} p={p} tab={tab} me={myId} manage={manage} call={call} pending={pending} setPending={setPending} />
      )}
      {reviewing ? (
        <ReviewDialog
          own={own}
          draft={p.pull.draft}
          pending={pending}
          onClose={() => setReviewing(false)}
          onSubmit={(state, body) =>
            call("/reviews", { state, body, comments: pending.map(({ path, line, side, body: b }) => ({ path, line, side, body: b })) }).then(() => {
              setPending([]);
              setReviewing(false);
              toast("Review sent.");
            })
          }
        />
      ) : null}
    </RepoFrame>
  );
}

/** The reviews in one place: each reviewer's latest say, every review in order, and the line threads still open, by file. */
function ReviewSummary({ p, here }) {
  const latest = new Map();
  for (const r of p.reviews) if (r.state !== "comment" || !latest.has(r.author.id)) latest.set(r.author.id, r);
  const roots = p.reviewComments.filter((c) => !c.reply_to);
  const open = roots.filter((c) => !c.resolved);
  const byFile = new Map();
  for (const c of open) byFile.set(c.path, [...(byFile.get(c.path) || []), c]);
  const WORDS = { approved: "approved", changes: "requested changes", comment: "commented" };
  return (
    <>
      <Facts items={[["Decision", DECISION[p.decision] || "None yet"], ["Reviews", p.reviews.length], ["Open threads", open.length], ["Resolved", roots.length - open.length]]} />
      <section class="code-section" aria-label="Reviewers">
        <h2 class="code-section-title">Reviewers</h2>
        {latest.size ? (
          <List label="Reviewers">
            {[...latest.values()].map((r) => (
              <Row key={r.author.id} mark={<StatusMark status={r.state === "approved" ? "passed" : r.state === "changes" ? "failed" : "open"} />} title={r.author.name} meta={[WORDS[r.state], r.commit ? `at ${r.commit.slice(0, 7)}` : null]} end={ago(r.at)} />
            ))}
          </List>
        ) : (
          <Empty title="No reviews yet" />
        )}
      </section>
      {byFile.size ? (
        <section class="code-section" aria-label="Open threads">
          <h2 class="code-section-title">Open threads</h2>
          <List label="Open threads">
            {[...byFile].flatMap(([path, list]) =>
              list.map((c) => <Row key={c.id} href={`${here}/files#${encodeURIComponent(path)}`} mark={<span class="code-mono">L{c.line}</span>} title={c.body.split("\n")[0].slice(0, 120)} meta={[path, c.author.name]} end={ago(c.at)} />),
            )}
          </List>
        </section>
      ) : null}
      {p.reviews.some((r) => r.body?.trim()) ? (
        <section class="code-section" aria-label="Summaries">
          <h2 class="code-section-title">Summaries</h2>
          {p.reviews
            .filter((r) => r.body?.trim())
            .map((r) => (
              <article class="code-review-note" key={r.id}>
                <p class="code-mono">
                  {r.author.name} {WORDS[r.state]} · {ago(r.at)}
                </p>
                <Markdown source={r.body} class="prose" />
              </article>
            ))}
        </section>
      ) : null}
    </>
  );
}

/** Each reviewer's latest say. */
function Reviewers({ p }) {
  const latest = new Map();
  for (const r of p.reviews) if (r.state !== "comment" || !latest.has(r.author.id)) latest.set(r.author.id, r);
  if (!latest.size) return <p class="code-state-text">None yet</p>;
  return (
    <ul class="code-plain">
      {[...latest.values()].map((r) => (
        <li key={r.author.id}>
          {r.author.name} <span class="code-mono">{{ approved: "approved", changes: "requested changes", comment: "commented" }[r.state]}</span>
        </li>
      ))}
    </ul>
  );
}

function Conversation({ owner, repo, p, me, manage, own, info, call }) {
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const draftKey = `kanasaka-code-draft:${owner}/${repo}:pull-${p.number}`;
  const send = async () => {
    if (!comment.trim()) return;
    setBusy(true);
    try {
      kscReply(owner, repo, await call("/comments", { body: comment }));
      setComment("");
      try {
        localStorage.removeItem(draftKey);
      } catch {}
    } catch {}
    setBusy(false);
  };
  return (
    <>
      {/KS_C cloud task \(([a-f0-9]{32})\)/.test(p.body) ? (
        <p>
          Made by task <a href={taskHref(owner, repo, { kind: "cloud", id: p.body.match(/KS_C cloud task \(([a-f0-9]{32})\)/)[1] })}>{p.body.match(/KS_C cloud task \(([a-f0-9]{32})\)/)[1].slice(0, 8)}</a>
        </p>
      ) : null}
      {p.body.trim() ? <Markdown source={p.body} class="prose code-issue-body" /> : <p class="code-state-text">No description.</p>}
      <Timeline issue={p} me={me} onEdit={(t) => setEditing({ id: t.id, body: t.body })} onRemove={Object.assign((t) => call(`/comments/${t.id}`, undefined, "DELETE").catch(() => undefined), { moderate: manage })} />
      {p.reviewComments.length ? (
        <p class="code-mono">
          <a href={`${repoPath(owner, repo, "pulls")}/${p.number}/files`}>
            {p.reviewComments.length} {p.reviewComments.length === 1 ? "line comment" : "line comments"}
          </a>
        </p>
      ) : null}
      <MergeBox owner={owner} repo={repo} p={p} info={info} manage={manage} own={own} call={call} />
      <section class="code-section" aria-label="Comment">
        <MarkdownBox value={comment} onChange={setComment} draftKey={draftKey} label="Comment" onSubmit={send} />
        <div class="code-form-actions code-form-actions--sticky">
          <Button disabled={busy || !comment.trim()} onClick={send}>
            Comment
          </Button>
          {(manage || own) && p.state !== "merged" ? (
            <Button variant="secondary" onClick={() => call("", { state: p.state === "open" ? "closed" : "open" }).catch(() => undefined)}>
              {p.state === "open" ? "Close pull request" : "Reopen pull request"}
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
              <Button onClick={() => call(`/comments/${editing.id}`, { body: editing.body }).then(() => setEditing(null), () => undefined)}>Save</Button>
            </>
          }
        >
          <MarkdownBox value={editing.body} onChange={(b) => setEditing({ ...editing, body: b })} label="Comment" />
        </Dialog>
      ) : null}
    </>
  );
}

function MergeBox({ owner, repo, p, info, manage, own, call }) {
  const [method, setMethod] = useState(() => {
    try {
      return localStorage.getItem(`kanasaka-code-merge:${owner}/${repo}`) || "merge";
    } catch {
      return "merge";
    }
  });
  const [removeBranch, setRemoveBranch] = useState(p.pull.head.startsWith("agent/"));
  const [confirm, setConfirm] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const st = p.status;
  if (p.state === "merged")
    return (
      <div class="callout code-mergebox">
        <p class="code-state-title">
          <StatusMark status="merged" /> Merged
        </p>
        <p class="code-mono">
          {p.pull.merged_by} · {p.pull.method === "push" ? "by a push" : p.pull.method} · {ago(p.pull.merged_at)}
          {p.pull.merge_commit ? (
            <>
              {" · "}
              <a href={`${repoPath(owner, repo, "code")}/commit/${p.pull.merge_commit}`}>{p.pull.merge_commit.slice(0, 7)}</a>
            </>
          ) : null}
        </p>
      </div>
    );
  if (p.state === "closed") return null;
  if (!st || st.missing)
    return (
      <div class="callout code-mergebox">
        <p class="code-state-title">A branch is gone</p>
        <p class="code-state-text">{p.pull.base} or {p.pull.head} no longer exists.</p>
      </div>
    );
  const mayMerge = may(info, "maintain");
  const pick = (m) => {
    setMethod(m);
    try {
      localStorage.setItem(`kanasaka-code-merge:${owner}/${repo}`, m);
    } catch {}
  };
  const defaultTitle = method === "squash" ? `${p.title} (#${p.number})` : `Merge pull request #${p.number} from ${p.pull.head}`;
  const merge = () => {
    setBusy(true);
    call("/merge", { method, title: method === "rebase" ? undefined : title || undefined, expectHead: st.head, deleteBranch: removeBranch })
      .then(() => (setConfirm(false), toast("Merged.")), () => undefined)
      .finally(() => setBusy(false));
  };
  return (
    <div class="callout code-mergebox" aria-label="Merge">
      {p.pull.draft ? (
        <>
          <p class="code-state-title">
            <StatusMark status="draft" /> Draft
          </p>
          {manage || own ? (
            <Button variant="secondary" onClick={() => call("", { draft: false }).catch(() => undefined)}>
              Ready for review
            </Button>
          ) : null}
        </>
      ) : st.conflicts.length ? (
        <>
          <p class="code-state-title">
            <StatusMark status="failed" /> Conflicts
          </p>
          <ul class="code-plain code-mono">
            {st.conflicts.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      ) : !st.ahead ? (
        <p class="code-state-title">Nothing to merge</p>
      ) : (
        <>
          <p class="code-state-title">
            <StatusMark status="passed" /> {p.decision === "changes" ? "Changes requested" : p.decision === "approved" ? "Approved" : "No conflicts"}
          </p>
          <p class="code-mono">
            {st.ahead} ahead · {st.behind} behind {p.pull.base}
          </p>
          {p.checks?.length ? (
            <p class="code-mono">
              {p.checks.map((c) => (
                <a key={c.id} class="code-check-link" href={`${repoPath(owner, repo, "actions")}/runs/${c.id}`}>
                  <StatusMark status={runMark(c.status)} /> {c.workflow}
                </a>
              ))}
            </p>
          ) : null}
          {p.protection?.blocked ? <p class="code-state-text">{p.protection.blocked}</p> : null}
          {p.queue ? (
            <div class="code-filter">
              <p class="code-mono">
                Merge queue · {p.queue.position} of {p.pull.base}
              </p>
              {mayMerge || own ? (
                <Button variant="secondary" onClick={() => call("/queue", undefined, "DELETE").then(() => toast("Taken out of the queue."), () => undefined)}>
                  Remove from queue
                </Button>
              ) : null}
            </div>
          ) : mayMerge ? (
            <div class="code-filter">
              <Select class="code-select" value={method} onChange={(e) => pick(e.currentTarget.value)} aria-label="Merge method">
                {METHODS.map(([m, label]) => (
                  <option key={m} value={m} disabled={m === "rebase" && !st.linear}>
                    {label}
                  </option>
                ))}
              </Select>
              <Button disabled={(method === "rebase" && !st.linear) || Boolean(p.protection?.blocked)} onClick={() => (setTitle(""), setConfirm(true))}>
                {method === "squash" ? "Squash and merge" : method === "rebase" ? "Rebase and merge" : "Merge"}
              </Button>
              <Button variant="secondary" disabled={method === "rebase" && !st.linear} onClick={() => call("/queue", { method }).then(() => toast("Added to the merge queue."), () => undefined)}>
                Add to queue
              </Button>
            </div>
          ) : null}
        </>
      )}
      {manage && !p.pull.draft ? (
        <button type="button" class="code-linkbtn" onClick={() => call("", { draft: true }).catch(() => undefined)}>
          Back to draft
        </button>
      ) : null}
      {confirm ? (
        <Dialog
          title={`Merge #${p.number} into ${p.pull.base}?`}
          onClose={() => setConfirm(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
              <Button disabled={busy} onClick={merge}>
                {busy ? "Merging" : "Confirm merge"}
              </Button>
            </>
          }
        >
          {method !== "rebase" ? (
            <Field label="Commit message" id="pm-title">
              <input id="pm-title" class="code-input" value={title} placeholder={defaultTitle} onInput={(e) => setTitle(e.currentTarget.value)} maxLength={256} />
            </Field>
          ) : null}
          {p.pull.head !== info.head ? (
            <label class="code-check">
              <input type="checkbox" checked={removeBranch} onChange={(e) => setRemoveBranch(e.currentTarget.checked)} /> Delete {p.pull.head}
            </label>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}

function ReviewDialog({ own, draft, pending, onClose, onSubmit }) {
  const [state, setState] = useState("comment");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const options = own || draft ? [["comment", "Comment"]] : [["comment", "Comment"], ["approve", "Approve"], ["changes", "Request changes"]];
  const go = () => {
    setBusy(true);
    onSubmit(state, body).catch(() => setBusy(false));
  };
  return (
    <Dialog
      title="Review"
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || (state === "comment" && !body.trim() && !pending.length)} onClick={go}>
            Send review
          </Button>
        </>
      }
    >
      <Toggle label="Verdict" value={state} onChange={setState} options={options} />
      <MarkdownBox value={body} onChange={setBody} label="Summary" rows={6} />
      {pending.length ? (
        <p class="code-mono">
          {pending.length} {pending.length === 1 ? "line comment" : "line comments"}
        </p>
      ) : null}
    </Dialog>
  );
}

function PullChanges({ owner, repo, p, tab, me, manage, call, pending, setPending }) {
  const range = compareOf(p);
  const cmp = useData(() => api(`${repoApi(owner, repo, "compare")}${q(range)}`), `${owner}/${repo}!${p.number}:${range.base}...${range.head}:${p.pull.head_oid}`);
  const [composing, setComposing] = useState(null);
  if (cmp.error) return <ErrorState error={cmp.error} onRetry={cmp.reload} what="The changes" />;
  if (!cmp.data) return <Loading rows={6} label="Comparing" />;
  if (tab === "commits") return <Commits owner={owner} repo={repo} commits={cmp.data.commits} />;
  const at = (path, side, line) => `${path}\n${side}\n${line}`;
  const threads = new Map();
  for (const c of p.reviewComments) {
    const k = at(c.path, c.side, c.line);
    if (!threads.has(k)) threads.set(k, []);
    threads.get(k).push(c);
  }
  const lines = {
    onAdd: (path, side, line) => setComposing({ path, side, line }),
    below: (path, side, line) => {
      const k = at(path, side, line);
      const list = threads.get(k) || [];
      const mine = pending.filter((c) => at(c.path, c.side, c.line) === k);
      const open = composing && at(composing.path, composing.side, composing.line) === k;
      if (!list.length && !mine.length && !open) return null;
      return (
        <Thread
          comments={list}
          pending={mine}
          composing={open}
          me={me}
          manage={manage || p.author.id === me}
          head={p.pull.head_oid}
          canReview={p.state === "open"}
          onCancel={() => setComposing(null)}
          onSingle={(body) => call("/lines", { path, side, line, body }).then(() => setComposing(null))}
          onPending={(body) => (setPending([...pending, { path, side, line, body, key: Date.now() }]), setComposing(null))}
          onDropPending={(c) => setPending(pending.filter((x) => x !== c))}
          onReply={(root, body) => call("/lines", { replyTo: root.id, body })}
          onResolve={(root, resolved) => call(`/lines/${root.id}`, { resolved }).catch(() => undefined)}
          onRemove={(c) => call(`/lines/${c.id}`, undefined, "DELETE").catch(() => undefined)}
        />
      );
    },
  };
  return <Diff diff={cmp.data} lines={p.state === "open" || p.reviewComments.length ? lines : null} />;
}

function Thread({ comments, pending, composing, me, manage, head, canReview, onCancel, onSingle, onPending, onDropPending, onReply, onResolve, onRemove }) {
  const [text, setText] = useState("");
  const [replying, setReplying] = useState(false);
  const [shown, setShown] = useState(false);
  const roots = comments.filter((c) => !c.reply_to);
  const root = roots[0];
  const resolved = root?.resolved && !shown;
  return (
    <div class="code-thread">
      {resolved ? (
        <p class="code-mono">
          Resolved ·{" "}
          <button type="button" class="code-linkbtn" onClick={() => setShown(true)}>
            Show
          </button>
        </p>
      ) : (
        <>
          {comments.map((c) => (
            <div class="code-comment" key={c.id}>
              <p class="code-comment-head">
                <strong>{c.author.name}</strong> <span class="code-mono">{ago(c.at)}{c.commit && head && c.commit !== head ? " · outdated" : ""}</span>
                {c.author.id === me || manage ? (
                  <button type="button" class="code-linkbtn" onClick={() => onRemove(c)}>
                    Delete
                  </button>
                ) : null}
              </p>
              <Markdown source={c.body} class="prose code-comment-body" />
            </div>
          ))}
          {pending.map((c) => (
            <div class="code-comment" key={c.key}>
              <p class="code-comment-head">
                <span class="badge">Pending</span>{" "}
                <button type="button" class="code-linkbtn" onClick={() => onDropPending(c)}>
                  Remove
                </button>
              </p>
              <Markdown source={c.body} class="prose code-comment-body" />
            </div>
          ))}
        </>
      )}
      {composing ? (
        <div class="code-thread-box">
          <MarkdownBox value={text} onChange={setText} label="Line comment" rows={4} />
          <div class="code-form-actions">
            <Button disabled={!text.trim()} onClick={() => onPending(text)}>
              Add to review
            </Button>
            <Button variant="secondary" disabled={!text.trim()} onClick={() => onSingle(text).then(() => setText(""), () => undefined)}>
              Comment now
            </Button>
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : root && !resolved && canReview ? (
        replying ? (
          <div class="code-thread-box">
            <MarkdownBox value={text} onChange={setText} label="Reply" rows={3} />
            <div class="code-form-actions">
              <Button disabled={!text.trim()} onClick={() => onReply(root, text).then(() => (setText(""), setReplying(false)), () => undefined)}>
                Reply
              </Button>
              <Button variant="secondary" onClick={() => setReplying(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <p class="code-actions">
            <button type="button" class="code-linkbtn" onClick={() => setReplying(true)}>
              Reply
            </button>
            {manage ? (
              <button type="button" class="code-linkbtn" onClick={() => onResolve(root, !root.resolved)}>
                {root.resolved ? "Unresolve" : "Resolve"}
              </button>
            ) : null}
          </p>
        )
      ) : null}
    </div>
  );
}
