/**
 * Tags and releases (plan docs/plans/2026-12-23-code-redesign.md, Phase R8), in a repo's Code section. A tag is a name at a commit; a
 * release is a tag with a title and notes, published or a draft, maybe a pre-release. Making or changing either needs write; readers see
 * tags and published releases.
 *   /cloud/<o>/<r>/cloud/tags     /cloud/<o>/<r>/cloud/releases[/new|/<id>[/edit]]
 */
import { useState } from "preact/hooks";
import { ago, api, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { Button, Dialog, Empty, ErrorState, Facts, Icon, List, Loading, NotFound, Row, Select, StatusMark, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, useData } from "./common.jsx";
import { MarkdownBox } from "./issues.jsx";
import { may, q } from "./code.jsx";

const short = (oid) => (oid ? oid.slice(0, 7) : "");

export function Tags({ owner, repo, info, base }) {
  const tags = useData(() => api(repoApi(owner, repo, "tags")), `${owner}/${repo}:tags`);
  const [making, setMaking] = useState(false);
  const [name, setName] = useState("");
  const [from, setFrom] = useState(info.head);
  const write = may(info, "write");
  const make = () =>
    api(repoApi(owner, repo, "tags"), { method: "POST", body: { name: name.trim(), from } }).then(
      () => (toast(`Tagged ${name.trim()}.`), setMaking(false), setName(""), tags.reload()),
      (e) => toast(e.message, "error"),
    );
  const remove = (t) => api(`${repoApi(owner, repo, "tags")}?name=${encodeURIComponent(t)}`, { method: "DELETE" }).then(() => tags.reload(), (e) => toast(e.message, "error"));
  if (tags.error) return <ErrorState error={tags.error} onRetry={tags.reload} what="Tags" />;
  if (!tags.data) return <Loading rows={4} />;
  return (
    <>
      {write ? (
        <div class="code-toolbar">
          <span />
          <span class="code-actions">
            <Button variant="secondary" onClick={() => setMaking(true)}>
              New tag
            </Button>
            <Button href={`${base}/releases/new`}>New release</Button>
          </span>
        </div>
      ) : null}
      {!tags.data.tags.length ? (
        <Empty title="No tags" />
      ) : (
        <List label="Tags">
          {tags.data.tags.map((t) => (
            <Row
              key={t.name}
              href={`${base}${q({ ref: t.name })}`}
              mark={<Icon name="bookmark" size={16} />}
              title={t.name}
              meta={[short(t.commit), t.message, t.author]}
              end={
                <span class="code-actions" onClick={(e) => e.preventDefault()}>
                  <span class="code-mono">{ago(t.at)}</span>
                  {write ? (
                    <button type="button" class="code-iconbtn" aria-label={`Delete ${t.name}`} title="Delete" onClick={() => remove(t.name)}>
                      <Icon name="delete" />
                    </button>
                  ) : null}
                </span>
              }
            />
          ))}
        </List>
      )}
      {making ? (
        <Dialog
          title="New tag"
          onClose={() => setMaking(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setMaking(false)}>
                Cancel
              </Button>
              <Button disabled={!name.trim()} onClick={make}>
                Tag
              </Button>
            </>
          }
        >
          <Field label="Name" id="tg-name">
            <input id="tg-name" class="code-input code-mono" value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={200} placeholder="v1.0.0" autoFocus />
          </Field>
          <Field label="At" id="tg-from">
            <Select id="tg-from" class="code-select" value={from} onChange={(e) => setFrom(e.currentTarget.value)}>
              {info.branches.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        </Dialog>
      ) : null}
    </>
  );
}

export function Releases({ owner, repo, info, base }) {
  const list = useData(() => api(repoApi(owner, repo, "releases")), `${owner}/${repo}:releases`);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Releases" />;
  if (!list.data) return <Loading rows={4} />;
  const latest = list.data.latest?.id;
  return (
    <>
      {may(info, "write") ? (
        <div class="code-toolbar">
          <span />
          <Button href={`${base}/releases/new`}>New release</Button>
        </div>
      ) : null}
      {!list.data.releases.length ? (
        <Empty title="No releases" />
      ) : (
        <List label="Releases">
          {list.data.releases.map((r) => (
            <Row
              key={r.id}
              href={`${base}/releases/${r.id}`}
              mark={<StatusMark status={r.draft ? "draft" : r.prerelease ? "open" : "passed"} />}
              title={r.name}
              meta={[r.tag, r.id === latest ? "latest" : null, r.draft ? "draft" : null, r.prerelease ? "pre-release" : null, r.author.name]}
              end={ago(r.published_at || r.created_at)}
            />
          ))}
        </List>
      )}
    </>
  );
}

export function ReleaseView({ owner, repo, info, base, id }) {
  const r = useData(() => api(repoApi(owner, repo, `releases/${id}`)), `${owner}/${repo}:release:${id}`);
  const [asking, setAsking] = useState(false);
  if (r.error) return r.error.status === 404 ? <NotFound /> : <ErrorState error={r.error} onRetry={r.reload} what="This release" />;
  if (!r.data) return <Loading rows={5} />;
  const x = r.data;
  const write = may(info, "write");
  const publish = () => api(repoApi(owner, repo, `releases/${id}`), { method: "POST", body: { draft: false } }).then(() => r.reload(), (e) => toast(e.message, "error"));
  const remove = () => api(repoApi(owner, repo, `releases/${id}`), { method: "DELETE" }).then(() => navigate(`${base}/releases`), (e) => toast(e.message, "error"));
  return (
    <>
      <div class="code-toolbar">
        <h2 class="code-section-title">
          {x.name} {x.draft ? <span class="badge">Draft</span> : x.prerelease ? <span class="badge">Pre-release</span> : null}
        </h2>
        {write ? (
          <span class="code-actions">
            {x.draft ? <Button onClick={publish}>Publish</Button> : null}
            <Button variant="secondary" href={`${base}/releases/${id}/edit`}>
              Edit
            </Button>
            <Button variant="secondary" onClick={() => setAsking(true)}>
              Delete
            </Button>
          </span>
        ) : null}
      </div>
      <Facts compact items={[["Tag", x.tag], ["Commit", x.commit ? <a href={`${base}/commit/${x.commit}`}>{short(x.commit)}</a> : "—"], ["By", x.author.name], [x.draft ? "Made" : "Published", ago(x.published_at || x.created_at)]]} />
      {x.body.trim() ? <Markdown source={x.body} class="prose code-readme code-readme--page" /> : null}
      <p class="code-actions">
        <Button variant="secondary" href={`${base}${q({ ref: x.tag })}`}>
          Files at {x.tag}
        </Button>
        <Button variant="secondary" href={`${base}/compare${q({ base: x.tag, head: info.head })}`}>
          Since {x.tag}
        </Button>
      </p>
      {asking ? (
        <Dialog
          title={`Delete ${x.name}?`}
          onClose={() => setAsking(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button onClick={remove}>Delete</Button>
            </>
          }
        >
          <p>The tag {x.tag} stays.</p>
        </Dialog>
      ) : null}
    </>
  );
}

/** A new release, or editing one: the tag (new ones are made at a branch), title, notes, pre-release, and publish or save as a draft. */
export function ReleaseForm({ owner, repo, info, base, id = null }) {
  const existing = useData(() => (id ? api(repoApi(owner, repo, `releases/${id}`)) : Promise.resolve(null)), `${owner}/${repo}:release-form:${id}`);
  const tags = useData(() => api(repoApi(owner, repo, "tags")), `${owner}/${repo}:tags`);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  if (existing.error) return <ErrorState error={existing.error} onRetry={existing.reload} what="This release" />;
  if (id && !existing.data) return <Loading rows={5} />;
  const f = form || (existing.data ? { tag: existing.data.tag, target: info.head, name: existing.data.name === existing.data.tag ? "" : existing.data.name, body: existing.data.body, prerelease: existing.data.prerelease } : { tag: "", target: info.head, name: "", body: "", prerelease: false });
  const set = (k, v) => setForm({ ...f, [k]: v });
  const isNewTag = f.tag.trim() && !(tags.data?.tags || []).some((t) => t.name === f.tag.trim());
  const send = (draft) => {
    setBusy(true);
    const body = id ? { name: f.name, body: f.body, prerelease: f.prerelease, ...(draft === false ? { draft: false } : {}) } : { tag: f.tag.trim(), target: f.target, name: f.name, body: f.body, prerelease: f.prerelease, draft };
    api(repoApi(owner, repo, id ? `releases/${id}` : "releases"), { method: "POST", body }).then(
      (r) => navigate(`${base}/releases/${r.id}`),
      (e) => (toast(e.message, "error"), setBusy(false)),
    );
  };
  return (
    <form
      class="code-form"
      onSubmit={(e) => {
        e.preventDefault();
        send(false);
      }}
    >
      <Field label="Tag" id="rf-tag" hint={isNewTag ? "A new tag" : null}>
        <input id="rf-tag" class="code-input code-mono" value={f.tag} onInput={(e) => set("tag", e.currentTarget.value)} maxLength={200} placeholder="v1.0.0" list="rf-tags" disabled={Boolean(id)} />
        <datalist id="rf-tags">
          {(tags.data?.tags || []).map((t) => (
            <option key={t.name} value={t.name} />
          ))}
        </datalist>
      </Field>
      {isNewTag && !id ? (
        <Field label="At" id="rf-target">
          <Select id="rf-target" class="code-select" value={f.target} onChange={(e) => set("target", e.currentTarget.value)}>
            {info.branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field label="Title" id="rf-name">
        <input id="rf-name" class="code-input" value={f.name} onInput={(e) => set("name", e.currentTarget.value)} maxLength={200} placeholder={f.tag || "Title"} />
      </Field>
      <MarkdownBox value={f.body} onChange={(v) => set("body", v)} draftKey={`kanasaka-code-draft:${owner}/${repo}:release:${id || "new"}`} label="Notes" onSubmit={() => send(false)} rows={12} />
      <label class="code-check">
        <input type="checkbox" checked={f.prerelease} onChange={(e) => set("prerelease", e.currentTarget.checked)} /> Pre-release
      </label>
      <div class="code-form-actions">
        <Button type="submit" disabled={busy || !f.tag.trim()}>
          {id ? (existing.data?.draft ? "Publish" : "Save") : "Publish"}
        </Button>
        {!id || existing.data?.draft ? (
          <Button variant="secondary" disabled={busy || !f.tag.trim()} onClick={() => send(true)}>
            {id ? "Save draft" : "Save as draft"}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={() => history.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
