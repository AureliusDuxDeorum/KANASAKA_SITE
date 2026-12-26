/**
 * A repo's wiki and discussions (plan docs/plans/2026-12-23-code-redesign.md, Phase R8).
 *   /cloud/<o>/<r>/wiki[/new|/<slug>[/edit|/history]]          /cloud/<o>/<r>/discussions[/new|/<n>]?category=
 * Readers read the wiki and take part in discussions; writers edit the wiki. A Q&A discussion's answer is marked by its author or a writer.
 */
import { useState } from "preact/hooks";
import { ago, api, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { Button, Empty, ErrorState, List, Loading, NotFound, Row, StatusMark, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, useData } from "./common.jsx";
import { MarkdownBox, Timeline } from "./issues.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);

export function WikiSection({ owner, repo, info, rest }) {
  const [slug, part] = rest;
  const base = repoPath(owner, repo, "wiki");
  const props = { owner, repo, info, base };
  let body;
  if (!slug) body = <WikiPages {...props} />;
  else if (slug === "new" && !part) body = <WikiEditor {...props} />;
  else if (/^[a-z0-9-]{1,100}$/.test(slug) && !part) body = <WikiPage {...props} slug={slug} />;
  else if (/^[a-z0-9-]{1,100}$/.test(slug) && part === "edit" && rest.length === 2) body = <WikiEditor {...props} slug={slug} />;
  else if (/^[a-z0-9-]{1,100}$/.test(slug) && part === "history" && rest.length === 2) body = <WikiHistory {...props} slug={slug} />;
  else body = <NotFound />;
  return (
    <RepoFrame owner={owner} repo={repo} section="wiki">
      {body}
    </RepoFrame>
  );
}

function WikiPages({ owner, repo, info, base }) {
  const list = useData(() => api(repoApi(owner, repo, "wiki")), `${owner}/${repo}:wiki`);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="The wiki" />;
  if (!list.data) return <Loading rows={4} />;
  const write = may(info, "write");
  return (
    <>
      {write ? (
        <div class="code-toolbar">
          <span />
          <Button href={`${base}/new`}>New page</Button>
        </div>
      ) : null}
      {!list.data.pages.length ? (
        <Empty title="No pages yet" action={write ? { label: "New page", href: `${base}/new` } : null} />
      ) : (
        <List label="Pages">
          {list.data.pages.map((p) => (
            <Row key={p.slug} href={`${base}/${p.slug}`} mark={<span class="code-mono">¶</span>} title={p.title} meta={[`revision ${p.revision}`]} end={ago(p.updated_at)} />
          ))}
        </List>
      )}
    </>
  );
}

function WikiPage({ owner, repo, info, base, slug }) {
  const revision = new URLSearchParams(location.search).get("revision");
  const page = useData(() => api(`${repoApi(owner, repo, `wiki/${slug}`)}${revision ? `?revision=${revision}` : ""}`), `${owner}/${repo}:wiki:${slug}:${revision}`);
  if (page.error) return page.error.status === 404 ? <NotFound /> : <ErrorState error={page.error} onRetry={page.reload} what="This page" />;
  if (!page.data) return <Loading rows={6} />;
  const p = page.data;
  return (
    <>
      <div class="code-toolbar">
        <h2 class="code-section-title">{p.title}</h2>
        <span class="code-actions">
          <Button variant="secondary" href={`${base}/${slug}/history`}>
            History
          </Button>
          {may(info, "write") && p.revision === p.latest ? (
            <Button variant="secondary" href={`${base}/${slug}/edit`}>
              Edit
            </Button>
          ) : null}
        </span>
      </div>
      <p class="code-mono">
        {p.revision !== p.latest ? `revision ${p.revision} of ${p.latest} · ` : ""}
        {p.author.name} · {ago(p.at)}
      </p>
      <Markdown source={p.body} class="prose code-readme code-readme--page" />
    </>
  );
}

function WikiEditor({ owner, repo, info, base, slug = null }) {
  const page = useData(() => (slug ? api(repoApi(owner, repo, `wiki/${slug}`)) : Promise.resolve(null)), `${owner}/${repo}:wiki-edit:${slug}`);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  if (page.error) return <ErrorState error={page.error} onRetry={page.reload} what="This page" />;
  if (slug && !page.data) return <Loading rows={6} />;
  const f = form || { title: page.data?.title || "", body: page.data?.body || "", message: "" };
  const set = (k, v) => setForm({ ...f, [k]: v });
  const save = () => {
    setBusy(true);
    api(repoApi(owner, repo, slug ? `wiki/${slug}` : "wiki"), { method: "POST", body: { title: f.title, body: f.body, message: f.message, ...(slug ? { base: page.data.revision } : {}) } }).then(
      (p) => navigate(`${base}/${p.slug}`),
      (e) => (toast(e.message, "error"), setBusy(false)),
    );
  };
  return (
    <form
      class="code-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Field label="Title" id="wk-title">
        <input id="wk-title" class="code-input" value={f.title} onInput={(e) => set("title", e.currentTarget.value)} maxLength={200} />
      </Field>
      <MarkdownBox value={f.body} onChange={(v) => set("body", v)} draftKey={`kanasaka-code-draft:${owner}/${repo}:wiki:${slug || "new"}`} label="Page" onSubmit={save} rows={16} />
      {slug ? (
        <Field label="What changed" id="wk-msg">
          <input id="wk-msg" class="code-input" value={f.message} onInput={(e) => set("message", e.currentTarget.value)} maxLength={200} />
        </Field>
      ) : null}
      <div class="code-form-actions code-form-actions--sticky">
        <Button type="submit" disabled={busy || !f.title.trim()}>
          {busy ? "Saving" : "Save page"}
        </Button>
        <Button variant="secondary" onClick={() => history.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function WikiHistory({ owner, repo, base, slug }) {
  const h = useData(() => api(repoApi(owner, repo, `wiki/${slug}/history`)), `${owner}/${repo}:wiki-history:${slug}`);
  if (h.error) return h.error.status === 404 ? <NotFound /> : <ErrorState error={h.error} onRetry={h.reload} what="The history" />;
  if (!h.data) return <Loading rows={4} />;
  return (
    <List label="Revisions">
      {h.data.revisions.map((r) => (
        <Row key={r.revision} href={`${base}/${slug}?revision=${r.revision}`} mark={<span class="code-mono">{r.revision}</span>} title={r.message || r.title} meta={[r.author.name]} end={ago(r.at)} />
      ))}
    </List>
  );
}

// ── Discussions ──

const CATEGORY_LABEL = { announcements: "Announcements", ideas: "Ideas", qa: "Q&A", general: "General" };

export function DiscussionsSection({ owner, repo, info, rest, me }) {
  const [part] = rest;
  const base = repoPath(owner, repo, "discussions");
  const props = { owner, repo, info, base, me };
  let body;
  if (!part) body = <Discussions {...props} />;
  else if (part === "new" && rest.length === 1) body = <NewDiscussion {...props} />;
  else if (/^\d{1,9}$/.test(part) && rest.length === 1) body = <Discussion {...props} number={Number(part)} />;
  else body = <NotFound />;
  return (
    <RepoFrame owner={owner} repo={repo} section="discussions">
      {body}
    </RepoFrame>
  );
}

function Discussions({ owner, repo, base }) {
  const category = new URLSearchParams(location.search).get("category") || "";
  const list = useData(() => api(`${repoApi(owner, repo, "discussions")}${category ? `?category=${category}` : ""}`), `${owner}/${repo}:discussions:${category}`);
  return (
    <>
      <div class="code-toolbar">
        <nav class="code-subnav code-scroll" aria-label="Categories">
          <a href={base} aria-current={!category ? "page" : undefined}>
            All
          </a>
          {Object.entries(CATEGORY_LABEL).map(([id, label]) => (
            <a key={id} href={`${base}?category=${id}`} aria-current={category === id ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <Button href={`${base}/new`}>New discussion</Button>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Discussions" />
      ) : !list.data ? (
        <Loading rows={4} />
      ) : !list.data.discussions.length ? (
        <Empty title="No discussions yet" action={{ label: "New discussion", href: `${base}/new` }} />
      ) : (
        <List label="Discussions">
          {list.data.discussions.map((d) => (
            <Row
              key={d.number}
              href={`${base}/${d.number}`}
              mark={<StatusMark status={d.category === "qa" ? (d.answered ? "passed" : "open") : "draft"} />}
              title={d.title}
              meta={[`#${d.number}`, CATEGORY_LABEL[d.category], d.category === "qa" ? (d.answered ? "answered" : "unanswered") : null, `by ${d.author.name}`]}
              end={`${d.comments ? `${d.comments} · ` : ""}${ago(d.updated_at)}`}
            />
          ))}
        </List>
      )}
    </>
  );
}

function NewDiscussion({ owner, repo, base }) {
  const [form, setForm] = useState({ title: "", body: "", category: "general" });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm({ ...form, [k]: v });
  const send = () => {
    if (!form.title.trim()) return;
    setBusy(true);
    api(repoApi(owner, repo, "discussions"), { method: "POST", body: form }).then(
      (d) => navigate(`${base}/${d.number}`),
      (e) => (toast(e.message, "error"), setBusy(false)),
    );
  };
  return (
    <form
      class="code-form"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <div class="code-setting">
        <span class="code-setting-label">Category</span>
        <span class="code-toggle" role="group" aria-label="Category">
          {Object.entries(CATEGORY_LABEL).map(([id, label]) => (
            <button type="button" key={id} aria-pressed={form.category === id ? "true" : "false"} onClick={() => set("category", id)}>
              {label}
            </button>
          ))}
        </span>
      </div>
      <Field label="Title" id="dc-title">
        <input id="dc-title" class="code-input" value={form.title} onInput={(e) => set("title", e.currentTarget.value)} maxLength={256} />
      </Field>
      <MarkdownBox value={form.body} onChange={(v) => set("body", v)} draftKey={`kanasaka-code-draft:${owner}/${repo}:discussion`} label="Body" onSubmit={send} rows={10} />
      <div class="code-form-actions">
        <Button type="submit" disabled={busy || !form.title.trim()}>
          {busy ? "Starting" : "Start discussion"}
        </Button>
      </div>
    </form>
  );
}

function Discussion({ owner, repo, info, number, me }) {
  const d = useData(() => api(repoApi(owner, repo, `discussions/${number}`)), `${owner}/${repo}:discussion:${number}`);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  if (d.error) return d.error.status === 404 ? <NotFound /> : <ErrorState error={d.error} onRetry={d.reload} what="This discussion" />;
  if (!d.data) return <Loading rows={5} />;
  const x = d.data;
  const mayAnswer = x.category === "qa" && (may(info, "write") || x.author.id === me.userKey);
  const send = () => {
    if (!comment.trim()) return;
    setBusy(true);
    api(repoApi(owner, repo, `issues/${number}/comments`), { method: "POST", body: { body: comment } })
      .then(() => (setComment(""), d.reload()), (e) => toast(e.message, "error"))
      .finally(() => setBusy(false));
  };
  const answer = (id) => api(repoApi(owner, repo, `discussions/${number}/answer`), { method: "POST", body: { comment: id } }).then(() => d.reload(), (e) => toast(e.message, "error"));
  const answerText = x.answer ? x.timeline.find((t) => t.id === x.answer) : null;
  return (
    <>
      <header class="code-issue-head">
        <h2 class="code-issue-title">
          {x.title} <span class="code-mono">#{x.number}</span>
        </h2>
        <p class="code-issue-meta">
          <span class="badge">{CATEGORY_LABEL[x.category]}</span> <span class="code-mono">{x.author.name} · {ago(x.created_at)}</span>
        </p>
      </header>
      {x.body.trim() ? <Markdown source={x.body} class="prose code-issue-body" /> : null}
      {answerText ? (
        <section class="callout code-answer" aria-label="Answer">
          <p class="code-state-title">Answer · {answerText.author.name}</p>
          <Markdown source={answerText.body} class="prose" />
          {mayAnswer ? (
            <button type="button" class="code-linkbtn" onClick={() => answer(null)}>
              Unmark
            </button>
          ) : null}
        </section>
      ) : null}
      <Timeline issue={x} me={me.userKey} onEdit={() => undefined} onRemove={Object.assign(() => undefined, { moderate: false })} />
      {mayAnswer && !x.answer ? (
        <section class="code-section" aria-label="Mark the answer">
          <List label="Comments">
            {x.timeline
              .filter((t) => t.kind === "comment")
              .map((t) => (
                <Row key={t.id} mark={<span class="code-mono">✓</span>} title={t.body.split("\n")[0].slice(0, 120)} meta={[t.author.name]} end={<Button variant="secondary" onClick={() => answer(t.id)}>Mark as answer</Button>} />
              ))}
          </List>
        </section>
      ) : null}
      <section class="code-section" aria-label="Comment">
        <MarkdownBox value={comment} onChange={setComment} draftKey={`kanasaka-code-draft:${owner}/${repo}:d${number}`} label="Comment" onSubmit={send} />
        <div class="code-form-actions">
          <Button disabled={busy || !comment.trim()} onClick={send}>
            Comment
          </Button>
        </div>
      </section>
    </>
  );
}
