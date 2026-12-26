/**
 * More of a repo's Code section (plan docs/plans/2026-12-23-code-redesign.md, Phase R3): blame, raw, upload and delete pages for files, a
 * commit's file list, branch views, a new branch, the compare picker, find file, clone, the push log (Activity), the graph of every branch,
 * contributors (to the repo or to a path) and the README on its own page. Addresses, under /cloud/<o>/<r>/cloud/:
 *   blame|raw|upload|delete ?ref=&path=     find ?ref=      clone      activity      graph      contributors ?ref=&path=      readme ?ref=
 *   branches[/yours|active|stale|all]        new-branch ?from=           commit/<sha>/files
 */
import { useEffect, useMemo, useState } from "preact/hooks";
import { api, ago, bytes, repoApi, repoPath, taskHref } from "../lib.js";
import { navigate } from "../router.js";
import { Black, Button, Empty, ErrorState, Facts, Icon, List, Loading, NotFound, Row, Select, Toggle, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, useData } from "./common.jsx";
import { CommitDialog, Toolbar, may, q } from "./code.jsx";

const short = (oid) => (oid ? oid.slice(0, 7) : "");
const ZERO = /^0+$/;

/** The Code section's own pages, as a row under the repo's tabs. */
export const CODE_PAGES = [
  ["", "Files"],
  ["commits", "Commits"],
  ["branches", "Branches"],
  ["releases", "Releases"],
  ["tags", "Tags"],
  ["compare", "Compare"],
  ["graph", "Graph"],
  ["activity", "Activity"],
  ["contributors", "Contributors"],
  ["clone", "Clone"],
];
const PAGE_OF = { blob: "", edit: "", new: "", blame: "", raw: "", upload: "", delete: "", find: "", readme: "", commit: "commits", "new-branch": "branches" };

export function CodeNav({ base, view }) {
  const current = view in PAGE_OF ? PAGE_OF[view] : view || "";
  return (
    <nav class="code-subnav code-codenav code-scroll" aria-label="Code">
      {CODE_PAGES.map(([id, label]) => (
        <a key={id} href={`${base}${id ? `/${id}` : ""}`} aria-current={id === current ? "page" : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
}

// ── Files ──

/** Who last changed each line: the commit shows on the first line of each run of lines it owns. */
export function Blame({ owner, repo, info, ref, path, base }) {
  const bl = useData(() => api(`${repoApi(owner, repo, "blame")}${q({ ref, path })}`), `${owner}/${repo}@${ref}:${path}:blame`);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} file>
        <Button variant="secondary" href={`${base}/blob${q({ ref, path })}`}>
          File
        </Button>
      </Toolbar>
      {bl.error ? (
        <ErrorState error={bl.error} onRetry={bl.reload} what="The blame" />
      ) : !bl.data ? (
        <Loading rows={8} label="Loading the blame" />
      ) : !bl.data.lines.length ? (
        <Empty title="Empty file" />
      ) : (
        <div class="code-lines code-blame" tabIndex={0} aria-label={`Blame of ${path}`}>
          <table>
            <tbody>
              {bl.data.lines.map((l, i) => {
                const c = bl.data.commits[l.commit];
                const first = i === 0 || bl.data.lines[i - 1].commit !== l.commit;
                return (
                  <tr key={i} class={first ? "is-first" : ""}>
                    <td class="code-blame-who">
                      {first ? (
                        <>
                          <a href={`${base}/commit/${l.commit}`} title={c.message}>
                            {short(l.commit)} {c.author} · {ago(c.at)}
                          </a>
                          {c.task && bl.data.tasks?.[c.task] ? (
                            <>
                              {" · "}
                              <a href={taskHref(owner, repo, bl.data.tasks[c.task])} title={bl.data.tasks[c.task].name || "The task that made this change"}>
                                task
                              </a>
                            </>
                          ) : null}
                        </>
                      ) : null}
                    </td>
                    <td class="code-lines-num">{i + 1}</td>
                    <td class="code-lines-text">{l.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** The file as plain text in black: no numbers, nothing around it, to read or copy whole. */
export function Raw({ owner, repo, info, ref, path, base }) {
  const file = useData(() => api(`${repoApi(owner, repo, "blob")}${q({ ref, path })}`), `${owner}/${repo}@${ref}:${path}`);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} file>
        {file.data?.encoding === "utf8" ? (
          <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(file.data.content).then(() => toast("Copied."))}>
            Copy
          </Button>
        ) : null}
        <Button variant="secondary" href={`${base}/blob${q({ ref, path })}`}>
          File
        </Button>
      </Toolbar>
      {file.error ? (
        <ErrorState error={file.error} onRetry={file.reload} what="This file" />
      ) : !file.data ? (
        <Loading rows={8} />
      ) : file.data.encoding !== "utf8" ? (
        <Empty title="Not text">Download it from the file's page, or clone the repo.</Empty>
      ) : (
        <Black label={path}>{file.data.content}</Black>
      )}
    </>
  );
}

const toBase64 = (buf) => {
  let s = "";
  const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const UPLOAD_MAX = 10 * 1024 * 1024;

/** Files from this computer into a folder, as one commit. */
export function Upload({ owner, repo, info, ref, path, base }) {
  const [files, setFiles] = useState([]);
  const [over, setOver] = useState(false);
  const [committing, setCommitting] = useState(false);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  const add = async (list) => {
    const next = [...files];
    for (const f of list) {
      if (f.size > UPLOAD_MAX) {
        toast(`${f.name} is over 10 MB; push it with git.`, "error");
        continue;
      }
      const target = path ? `${path}/${f.name}` : f.name;
      const i = next.findIndex((x) => x.path === target);
      const item = { path: target, size: f.size, content: toBase64(await f.arrayBuffer()), encoding: "base64" };
      if (i >= 0) next[i] = item;
      else next.push(item);
    }
    setFiles(next);
  };
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} />
      <label
        class={`code-drop${over ? " is-over" : ""}`}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => (e.preventDefault(), setOver(false), add(e.dataTransfer.files))}
      >
        <Icon name="add" />
        <span>Drop files here, or choose them</span>
        <input type="file" multiple class="visually-hidden" onChange={(e) => add(e.currentTarget.files)} />
      </label>
      {files.length ? (
        <>
          <List label="Files to add">
            {files.map((f) => (
              <Row
                key={f.path}
                mark={<Icon name="file" size={18} />}
                title={f.path}
                meta={[bytes(f.size)]}
                end={
                  <button type="button" class="code-iconbtn" aria-label={`Remove ${f.path}`} title="Remove" onClick={() => setFiles(files.filter((x) => x !== f))}>
                    <Icon name="close" />
                  </button>
                }
              />
            ))}
          </List>
          <div class="code-form-actions">
            <Button onClick={() => setCommitting(true)}>Commit {files.length === 1 ? "1 file" : `${files.length} files`}</Button>
          </div>
        </>
      ) : null}
      {committing ? (
        <CommitDialog
          title="Add files"
          owner={owner}
          repo={repo}
          info={info}
          ref={ref}
          files={files.map(({ path: p, content, encoding }) => ({ path: p, content, encoding }))}
          defaultMessage={files.length === 1 ? `Add ${files[0].path}` : `Add ${files.length} files`}
          onClose={() => setCommitting(false)}
          onDone={(branch) => navigate(`${base}${q({ ref: branch, path })}`)}
        />
      ) : null}
    </>
  );
}

/** Deleting a file, as a page of its own (the file's page links here). */
export function DeleteFile({ owner, repo, info, ref, path, base }) {
  const file = useData(() => api(`${repoApi(owner, repo, "blob")}${q({ ref, path })}`), `${owner}/${repo}@${ref}:${path}`);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} file />
      {file.error ? (
        <ErrorState error={file.error} onRetry={file.reload} what="This file" />
      ) : !file.data ? (
        <Loading rows={2} />
      ) : (
        <CommitDialog
          title={`Delete ${path}`}
          owner={owner}
          repo={repo}
          info={info}
          ref={ref}
          files={[{ path, delete: true }]}
          defaultMessage={`Delete ${path}`}
          expect={file.data.commit}
          onClose={() => history.back()}
          onDone={(branch) => navigate(`${base}${q({ ref: branch, path: path.split("/").slice(0, -1).join("/") })}`)}
        />
      )}
    </>
  );
}

/** Go to file, as a page: every path at the branch, narrowed as you type. */
export function FindPage({ owner, repo, info, ref, base }) {
  const all = useData(() => api(`${repoApi(owner, repo, "paths")}${q({ ref })}`), `${owner}/${repo}@${ref}`);
  const [needle, setNeedle] = useState("");
  const hits = useMemo(() => {
    if (!all.data) return [];
    const n = needle.toLowerCase();
    const fits = (p) => {
      let i = 0;
      for (const ch of p.toLowerCase()) if (ch === n[i]) i++;
      return i === n.length;
    };
    return all.data.paths.filter((p) => !n || fits(p)).slice(0, 200);
  }, [all.data, needle]);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path="" base={base} />
      <input class="code-input code-input--full" value={needle} onInput={(e) => setNeedle(e.currentTarget.value)} placeholder="Type a path" aria-label="Path" autoFocus />
      {all.error ? (
        <ErrorState error={all.error} onRetry={all.reload} what="The files" />
      ) : !all.data ? (
        <Loading rows={5} />
      ) : !hits.length ? (
        <Empty title="No file matches" />
      ) : (
        <List label="Files">
          {hits.map((p) => (
            <Row key={p} href={`${base}/blob${q({ ref, path: p })}`} mark={<Icon name="file" size={18} />} title={p} />
          ))}
        </List>
      )}
    </>
  );
}

/** Matching lines of one file, each linked to its line. */
export function SearchHits({ hits, href }) {
  return (
    <List label="Matches">
      {hits.map((f) => (
        <li key={f.key || f.path} class="code-search-hit">
          <a class="code-search-path code-mono" href={href(f)}>
            {f.label || f.path}
          </a>
          {f.lines.length ? (
            <ol class="code-search-lines code-mono code-scroll">
              {f.lines.map((l) => (
                <li key={l.n}>
                  <a href={`${href(f)}#L${l.n}`}>
                    <span class="code-search-n">{l.n}</span>
                    <span>{l.text}</span>
                  </a>
                </li>
              ))}
              {f.more ? <li class="code-search-more">+{f.more}</li> : null}
            </ol>
          ) : null}
        </li>
      ))}
    </List>
  );
}

/** Search code: text in the default branch's files (path: and ext: narrow it). */
export function CodeSearch({ owner, repo, info, base }) {
  const [text, setText] = useState(new URLSearchParams(location.search).get("q") || "");
  const [query, setQuery] = useState(text.trim());
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    history.replaceState(null, "", `${base}/search${q({ q: query })}`);
  }, [query]);
  const data = useData(() => (query ? api(`${repoApi(owner, repo, "search")}${q({ q: query })}`) : Promise.resolve(null)), `${owner}/${repo}:search:${query}`);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={info.head} path="" base={base} />
      <input class="code-input code-input--full" value={text} onInput={(e) => setText(e.currentTarget.value)} placeholder="Search code · path: ext:" aria-label="Search code" autoFocus />
      {!query ? null : data.error ? (
        <ErrorState error={data.error} onRetry={data.reload} what="Search" />
      ) : !data.data ? (
        <Loading rows={4} label="Searching" />
      ) : !data.data.results.length ? (
        <Empty title="Nothing matches" />
      ) : (
        <SearchHits hits={data.data.results} href={(f) => `${base}/blob${q({ path: f.path })}`} />
      )}
    </>
  );
}

/** The README of a folder on a page of its own. */
export function ReadmePage({ owner, repo, info, ref, path, base }) {
  const tree = useData(() => api(`${repoApi(owner, repo, "tree")}${q({ ref, path })}`), `${owner}/${repo}@${ref}:${path}`);
  const entry = tree.data?.entries.find((e) => e.kind === "file" && /^readme(\.md|\.markdown|\.txt)?$/i.test(e.name));
  const file = useData(() => (entry ? api(`${repoApi(owner, repo, "blob")}${q({ ref, path: entry.path })}`) : Promise.resolve(null)), `${entry?.oid}`);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} />
      {tree.error ? (
        <ErrorState error={tree.error} onRetry={tree.reload} what="The README" />
      ) : !tree.data || (entry && !file.data) ? (
        <Loading rows={8} />
      ) : !entry ? (
        <Empty title="No README here" action={may(info, "write") ? { label: "Add a README", href: `${base}/new${q({ ref, path })}` } : null} />
      ) : file.data.encoding !== "utf8" ? (
        <Empty title="Not text" />
      ) : /\.txt$/i.test(entry.name) ? (
        <Black label={entry.name}>{file.data.content}</Black>
      ) : (
        <Markdown source={file.data.content} class="prose code-readme code-readme--page" />
      )}
    </>
  );
}

// ── Commits ──

/** A commit's changed files as a list (each opens the file at that commit), with the totals. */
export function CommitFiles({ owner, repo, sha, base }) {
  const c = useData(() => api(`${repoApi(owner, repo, "show")}${q({ sha })}`), `${owner}/${repo}#${sha}`);
  if (c.error) return c.error.status === 404 || c.error.status === 400 ? <NotFound /> : <ErrorState error={c.error} onRetry={c.reload} what="This commit" />;
  if (!c.data) return <Loading rows={6} />;
  return (
    <>
      <CommitTabs base={base} sha={sha} current="files" />
      <Facts items={[["Files", c.data.changed], ["Added", `+${c.data.added}`], ["Removed", `−${c.data.removed}`]]} />
      <List label="Changed files">
        {c.data.files.map((f) => (
          <Row
            key={f.path}
            href={f.status === "deleted" ? undefined : `${base}/blob${q({ ref: sha, path: f.path })}`}
            mark={<Icon name={f.status === "added" ? "add" : f.status === "deleted" ? "remove" : "edit"} size={18} />}
            title={f.path}
            meta={[f.status, f.binary ? "binary" : null]}
            end={
              f.added !== undefined ? (
                <span>
                  <span class="code-add">+{f.added}</span> <span class="code-del">−{f.removed}</span>
                </span>
              ) : null
            }
          />
        ))}
      </List>
    </>
  );
}

export function CommitTabs({ base, sha, current }) {
  return (
    <nav class="code-tabs code-ownertabs" aria-label="Commit">
      <a href={`${base}/commit/${sha}`} aria-current={current === "changes" ? "page" : undefined}>
        Changes
      </a>
      <a href={`${base}/commit/${sha}/files`} aria-current={current === "files" ? "page" : undefined}>
        Files
      </a>
    </nav>
  );
}

// ── Branches ──

const STALE_MS = 90 * 24 * 3600 * 1000;
export const BRANCH_TABS = [
  ["", "Overview"],
  ["yours", "Yours"],
  ["active", "Active"],
  ["stale", "Stale"],
  ["all", "All"],
];

/** Branches in views: the default and the latest active ones, yours (your commits on top), active, stale (90 days and older), all. */
export function BranchViews({ owner, repo, info, base, tab }) {
  const [busy, setBusy] = useState(null);
  const name = (window.KanasakaAuth?.getSession?.() || {}).displayName || "";
  const now = Date.now();
  const others = info.branches.filter((b) => !b.head);
  const list = {
    "": others.filter((b) => now - b.at < STALE_MS).slice(0, 5),
    yours: info.branches.filter((b) => name && b.author === name),
    active: others.filter((b) => now - b.at < STALE_MS),
    stale: others.filter((b) => now - b.at >= STALE_MS),
    all: info.branches,
  }[tab || ""];
  const remove = (b) => {
    setBusy(b);
    api(`${repoApi(owner, repo, "branches")}${q({ branch: b })}`, { method: "DELETE" })
      .then(() => (toast(`Deleted ${b}.`), location.reload()), (e) => toast(e.message, "error"))
      .finally(() => setBusy(null));
  };
  const row = (b) => (
    <Row
      key={b.name}
      href={`${base}${q({ ref: b.name })}`}
      mark={<Icon name="source" size={18} />}
      title={b.name}
      meta={[b.head ? "default" : null, b.message, b.author]}
      end={
        <span class="code-actions" onClick={(e) => e.preventDefault()}>
          <span class="code-mono">{ago(b.at)}</span>
          {!b.head ? (
            <Button variant="secondary" href={`${base}/compare${q({ base: info.head, head: b.name })}`}>
              Compare
            </Button>
          ) : null}
          {!b.head && may(info, "write") ? (
            <button type="button" class="code-iconbtn" aria-label={`Delete ${b.name}`} title="Delete" disabled={busy === b.name} onClick={() => remove(b.name)}>
              <Icon name="delete" />
            </button>
          ) : null}
        </span>
      }
    />
  );
  const def = info.branches.find((b) => b.head);
  return (
    <>
      <div class="code-toolbar">
        <nav class="code-tabs code-scroll" aria-label="Branches">
          {BRANCH_TABS.map(([id, label]) => (
            <a key={id} href={`${base}/branches${id ? `/${id}` : ""}`} aria-current={id === (tab || "") ? "page" : undefined}>
              {label}
            </a>
          ))}
        </nav>
        {may(info, "write") ? <Button href={`${base}/new-branch`}>New branch</Button> : null}
      </div>
      {!tab && def ? (
        <section class="code-section code-section--first" aria-label="Default">
          <h2 class="code-section-title">Default</h2>
          <List label="Default branch">{row(def)}</List>
        </section>
      ) : null}
      <section class={`code-section${tab ? " code-section--first" : ""}`} aria-label="Branches">
        {!tab ? <h2 class="code-section-title">Active</h2> : null}
        {list.length ? <List label="Branches">{list.map(row)}</List> : <Empty title={tab === "yours" ? "No branches of yours" : tab === "stale" ? "No stale branches" : "No other branches"} />}
      </section>
    </>
  );
}

/** A new branch from a branch or a commit, made at once (no commit of its own). */
export function NewBranch({ owner, repo, info, base }) {
  const search = new URLSearchParams(location.search);
  const [name, setName] = useState("");
  const [from, setFrom] = useState(search.get("from") || info.head);
  const [busy, setBusy] = useState(false);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  const names = info.branches.map((b) => b.name);
  const submit = (e) => {
    e.preventDefault();
    setBusy(true);
    api(repoApi(owner, repo, "branches"), { method: "POST", body: { name: name.trim(), from } }).then(
      (r) => (toast(`Made ${r.branch}.`), navigate(`${base}${q({ ref: r.branch })}`)),
      (err) => (toast(err.message, "error"), setBusy(false)),
    );
  };
  return (
    <form class="code-form" onSubmit={submit}>
      <Field label="Name" id="nb-name">
        <input id="nb-name" class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={200} spellcheck={false} autoComplete="off" autoFocus />
      </Field>
      <Field label="From" id="nb-from">
        <Select id="nb-from" class="code-select" value={from} onChange={(e) => setFrom(e.currentTarget.value)}>
          {[...new Set([...names, from])].map((n) => (
            <option key={n} value={n}>
              {n.length === 40 || n.length === 64 ? short(n) : n}
            </option>
          ))}
        </Select>
      </Field>
      <div class="code-form-actions">
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? "Making" : "Make branch"}
        </Button>
        <Button variant="secondary" onClick={() => history.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Compare, before two branches are chosen: pick them, or start from a recent branch. */
export function ComparePicker({ info, base }) {
  const names = info.branches.map((b) => b.name);
  const [b, setB] = useState(info.head);
  const [h, setH] = useState(names.find((n) => n !== info.head) || info.head);
  const recent = info.branches.filter((x) => !x.head).slice(0, 8);
  return (
    <>
      <div class="code-toolbar">
        <Select class="code-select" value={b} onChange={(e) => setB(e.currentTarget.value)} aria-label="Base branch">
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
        <span class="code-mono">←</span>
        <Select class="code-select" value={h} onChange={(e) => setH(e.currentTarget.value)} aria-label="Compare branch">
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
        <Button disabled={b === h} href={`${base}/compare${q({ base: b, head: h })}`}>
          Compare
        </Button>
      </div>
      {recent.length ? (
        <section class="code-section" aria-label="Recent branches">
          <h2 class="code-section-title">Recent branches</h2>
          <List label="Recent branches">
            {recent.map((x) => (
              <Row key={x.name} href={`${base}/compare${q({ base: info.head, head: x.name })}`} mark={<Icon name="source" size={18} />} title={x.name} meta={[x.message, x.author]} end={ago(x.at)} />
            ))}
          </List>
        </section>
      ) : (
        <Empty title="One branch only" />
      )}
    </>
  );
}

// ── Clone, Activity, Graph, Contributors ──

export function Clone({ owner, repo, info }) {
  const url = `${location.origin}/git/${owner}/${repo}.git`;
  const copy = (t) => navigator.clipboard?.writeText(t).then(() => toast("Copied."));
  return (
    <>
      <section class="code-section code-section--first" aria-label="Clone">
        <h2 class="code-section-title">Clone</h2>
        <Black label="Clone address">{url}</Black>
        <p class="code-actions">
          <Button variant="secondary" onClick={() => copy(url)}>
            Copy
          </Button>
          <Button variant="secondary" href="/cloud/settings/tokens">
            Git tokens
          </Button>
        </p>
        <Black label="Clone with git">{`git clone ${url}\ncd ${repo}`}</Black>
      </section>
      <section class="code-section" aria-label="Push">
        <h2 class="code-section-title">Push an existing project</h2>
        <Black label="Push an existing project">{`git remote add origin ${url}\ngit push -u origin ${info.head}`}</Black>
      </section>
    </>
  );
}

/** The push log: every branch made, moved or deleted, and by whom. */
export function Activity({ owner, repo, base }) {
  const log = useData(() => api(repoApi(owner, repo, "activity")), `${owner}/${repo}:activity`);
  if (log.error) return <ErrorState error={log.error} onRetry={log.reload} what="Activity" />;
  if (!log.data) return <Loading rows={6} />;
  if (!log.data.pushes.length) return <Empty title="No pushes yet" />;
  return (
    <List label="Activity">
      {log.data.pushes.map((p) => {
        const ref = p.ref.replace(/^refs\/(heads|tags)\//, "");
        const made = ZERO.test(p.old);
        const gone = ZERO.test(p.new);
        return (
          <Row
            key={p.id}
            href={gone ? undefined : made ? `${base}/commit/${p.new}` : `${base}/compare${q({ base: p.old, head: p.new })}`}
            mark={<Icon name={gone ? "delete" : made ? "add" : "push"} size={18} />}
            title={`${gone ? "Deleted" : made ? "Made" : "Pushed to"} ${ref}`}
            meta={[gone ? short(p.old) : made ? short(p.new) : `${short(p.old)}…${short(p.new)}`, p.by || (ref.startsWith("agent/") ? "an agent" : null)]}
            end={ago(p.at)}
          />
        );
      })}
    </List>
  );
}

const LANE = 16;
const ROW = 44;

/** Lanes for the graph: each commit takes the lane that waited for it (or a free one); its first parent keeps that lane. */
function layout(commits) {
  const lanes = [];
  const at = new Map(commits.map((c, i) => [c.oid, i]));
  const placed = commits.map((c) => {
    let lane = lanes.indexOf(c.oid);
    if (lane < 0) lane = lanes.indexOf(null) >= 0 ? lanes.indexOf(null) : lanes.length;
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === c.oid && i !== lane) lanes[i] = null;
    lanes[lane] = c.parents[0] ?? null;
    for (const p of c.parents.slice(1)) if (!lanes.includes(p)) lanes[lanes.indexOf(null) >= 0 ? lanes.indexOf(null) : lanes.length] = p;
    return { ...c, lane };
  });
  const width = Math.max(1, ...placed.map((c) => c.lane + 1), lanes.length);
  const edges = [];
  placed.forEach((c, i) => {
    for (const p of c.parents) {
      const j = at.get(p);
      edges.push({ from: i, fromLane: c.lane, to: j ?? commits.length, toLane: j === undefined ? c.lane : placed[j].lane });
    }
  });
  return { placed, edges, width };
}

export function Graph({ owner, repo, base }) {
  const g = useData(() => api(`${repoApi(owner, repo, "graph")}?limit=200`), `${owner}/${repo}:graph`);
  const shape = useMemo(() => (g.data ? layout(g.data.commits) : null), [g.data]);
  if (g.error) return <ErrorState error={g.error} onRetry={g.reload} what="The graph" />;
  if (!g.data) return <Loading rows={8} />;
  if (!g.data.commits.length) return <Empty title="No commits" />;
  const tips = {};
  for (const [b, o] of Object.entries(g.data.heads)) (tips[o] ||= []).push(b);
  const { placed, edges, width } = shape;
  const x = (lane) => LANE / 2 + lane * LANE;
  const y = (i) => ROW / 2 + i * ROW;
  const w = width * LANE;
  return (
    <div class="code-graph" aria-label="Graph of every branch">
      <svg class="code-graph-lines" width={w} height={placed.length * ROW} viewBox={`0 0 ${w} ${placed.length * ROW}`} aria-hidden="true">
        {edges.map((e, k) => {
          const [x1, y1, x2, y2] = [x(e.fromLane), y(e.from), x(e.toLane), y(e.to)];
          // Straight down in its lane, then 45 degrees into the parent's lane just above the parent.
          const bend = Math.abs(x2 - x1);
          return <path key={k} d={x1 === x2 ? `M${x1} ${y1} V${y2}` : `M${x1} ${y1} V${Math.max(y1, y2 - bend)} L${x2} ${y2}`} />;
        })}
        {placed.map((c, i) => (
          <rect key={c.oid} x={x(c.lane) - 4} y={y(i) - 4} width="8" height="8" />
        ))}
      </svg>
      <ol class="code-graph-rows">
        {placed.map((c) => (
          <li key={c.oid}>
            <a href={`${base}/commit/${c.oid}`}>
              <span class="code-mono">{short(c.oid)}</span>
              {(tips[c.oid] || []).map((b) => (
                <span class="badge" key={b}>
                  {b}
                </span>
              ))}
              <span class="code-graph-msg">{c.message}</span>
              <span class="code-mono code-graph-meta">
                {c.author} · {ago(c.at)}
              </span>
            </a>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Who committed, to the whole branch or to one path: the last 500 commits that changed it, by author. */
export function Contributors({ owner, repo, info, ref, path, base }) {
  const log = useData(() => api(`${repoApi(owner, repo, "log")}${q({ ref, path, limit: "500" })}`), `${owner}/${repo}@${ref}:${path}:log500`);
  const people = useMemo(() => {
    const by = new Map();
    for (const c of log.data?.commits || []) {
      const p = by.get(c.author) || { name: c.author, commits: 0, last: 0, first: Infinity };
      p.commits++;
      p.last = Math.max(p.last, c.at);
      p.first = Math.min(p.first, c.at);
      by.set(c.author, p);
    }
    return [...by.values()].sort((a, b) => b.commits - a.commits);
  }, [log.data]);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} />
      {log.error ? (
        <ErrorState error={log.error} onRetry={log.reload} what="Contributors" />
      ) : !log.data ? (
        <Loading rows={5} />
      ) : !people.length ? (
        <Empty title="No commits" />
      ) : (
        <List label="Contributors">
          {people.map((p) => (
            <Row
              key={p.name}
              href={`${base}/commits${q({ ref, path })}`}
              mark={<span class="code-mono">{p.name.slice(0, 2).toUpperCase()}</span>}
              title={p.name}
              meta={[`${p.commits} ${p.commits === 1 ? "commit" : "commits"}`, `since ${new Date(p.first).toISOString().slice(0, 10)}`]}
              end={ago(p.last)}
            />
          ))}
        </List>
      )}
    </>
  );
}
