/**
 * Gists (plan docs/plans/2026-12-23-code-redesign.md, Phase R8): your snippets, one or more files, yours alone or readable by anyone
 * signed in who has the link.
 *   /cloud/gists     /cloud/gists/new     /cloud/gists/<id>[/edit]
 */
import { useState } from "preact/hooks";
import { ago, api } from "../lib.js";
import { navigate } from "../router.js";
import { GlobalPage } from "../components/frame.jsx";
import { Black, Button, Empty, ErrorState, List, Loading, NotFound, Row, Toggle, toast } from "../components/ui.jsx";
import { Field, useData } from "./common.jsx";

const when = (s) => ago(Date.parse(s.replace(" ", "T") + "Z"));

export function GistsPage({ view, id }) {
  if (view === "new") return <GistForm />;
  if (id && view === "edit") return <GistForm id={id} />;
  if (id) return <Gist id={id} />;
  return <Gists />;
}

function Gists() {
  const list = useData(() => api("/api/code/gists"), "gists");
  return (
    <GlobalPage title="Gists" actions={<Button href="/cloud/gists/new">New gist</Button>}>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Gists" />
      ) : !list.data ? (
        <Loading rows={4} />
      ) : !list.data.gists.length ? (
        <Empty title="No gists yet" action={{ label: "New gist", href: "/cloud/gists/new" }} />
      ) : (
        <List label="Gists">
          {list.data.gists.map((g) => (
            <Row key={g.id} href={`/cloud/gists/${g.id}`} mark={<span class="code-mono">{"{}"}</span>} title={g.description || g.names[0]} meta={[g.names.join(", "), g.visibility === "link" ? "shared by link" : "private"]} end={when(g.updated_at)} />
          ))}
        </List>
      )}
    </GlobalPage>
  );
}

function Gist({ id }) {
  const g = useData(() => api(`/api/code/gists/${id}`), `gist:${id}`);
  if (g.error) return <GlobalPage title="Gist">{g.error.status === 404 ? <NotFound /> : <ErrorState error={g.error} onRetry={g.reload} what="This gist" />}</GlobalPage>;
  if (!g.data) return <GlobalPage title="Gist"><Loading rows={5} /></GlobalPage>;
  const x = g.data;
  const remove = () => api(`/api/code/gists/${id}`, { method: "DELETE" }).then(() => navigate("/cloud/gists"), (e) => toast(e.message, "error"));
  return (
    <GlobalPage
      title={x.description || x.files[0].name}
      actions={
        x.mine ? (
          <span class="code-actions">
            <Button variant="secondary" href={`/cloud/gists/${id}/edit`}>
              Edit
            </Button>
            <Button variant="secondary" onClick={remove}>
              Delete
            </Button>
          </span>
        ) : null
      }
    >
      <p class="code-mono">
        {x.owner} · {x.visibility === "link" ? "shared by link" : "private"} · {when(x.updated_at)}
      </p>
      {x.visibility === "link" ? (
        <p>
          <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(location.href).then(() => toast("Link copied."))}>
            Copy link
          </Button>
        </p>
      ) : null}
      {x.files.map((f) => (
        <section class="code-section" key={f.name} aria-label={f.name}>
          <Black label={f.name}>{f.content}</Black>
        </section>
      ))}
    </GlobalPage>
  );
}

function GistForm({ id = null }) {
  const g = useData(() => (id ? api(`/api/code/gists/${id}`) : Promise.resolve(null)), `gist-form:${id}`);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  if (g.error) return <GlobalPage title="Gist"><ErrorState error={g.error} onRetry={g.reload} what="This gist" /></GlobalPage>;
  if (id && !g.data) return <GlobalPage title="Gist"><Loading rows={4} /></GlobalPage>;
  const f = form || (g.data ? { description: g.data.description, visibility: g.data.visibility, files: g.data.files } : { description: "", visibility: "private", files: [{ name: "", content: "" }] });
  const set = (k, v) => setForm({ ...f, [k]: v });
  const setFile = (i, k, v) => set("files", f.files.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = (e) => {
    e.preventDefault();
    setBusy(true);
    api(id ? `/api/code/gists/${id}` : "/api/code/gists", { method: "POST", body: f }).then(
      (r) => navigate(`/cloud/gists/${r.id || id}`),
      (err) => (toast(err.message, "error"), setBusy(false)),
    );
  };
  return (
    <GlobalPage title={id ? "Edit gist" : "New gist"}>
      <form class="code-form" onSubmit={save}>
        <Field label="Description" id="gs-desc">
          <input id="gs-desc" class="code-input" value={f.description} onInput={(e) => set("description", e.currentTarget.value)} maxLength={350} />
        </Field>
        <div class="code-setting">
          <span class="code-setting-label">Who sees it</span>
          <Toggle label="Who sees it" value={f.visibility} onChange={(v) => set("visibility", v)} options={[["private", "Only you"], ["link", "Anyone with the link"]]} />
        </div>
        {f.files.map((file, i) => (
          <section class="code-section" key={i} aria-label={`File ${i + 1}`}>
            <div class="code-toolbar">
              <input class="code-input code-mono" value={file.name} onInput={(e) => setFile(i, "name", e.currentTarget.value)} placeholder="notes.md" aria-label={`Name of file ${i + 1}`} maxLength={100} spellcheck={false} />
              {f.files.length > 1 ? (
                <button type="button" class="code-linkbtn" onClick={() => set("files", f.files.filter((_, j) => j !== i))}>
                  Remove
                </button>
              ) : null}
            </div>
            <textarea class="code-editor" value={file.content} onInput={(e) => setFile(i, "content", e.currentTarget.value)} spellcheck={false} aria-label={`Contents of file ${i + 1}`} />
          </section>
        ))}
        <div class="code-form-actions">
          <Button variant="secondary" onClick={() => set("files", [...f.files, { name: "", content: "" }])} disabled={f.files.length >= 20}>
            Add file
          </Button>
          <Button type="submit" disabled={busy || f.files.some((x) => !x.name.trim())}>
            {busy ? "Saving" : id ? "Save gist" : "Create gist"}
          </Button>
        </div>
      </form>
    </GlobalPage>
  );
}
