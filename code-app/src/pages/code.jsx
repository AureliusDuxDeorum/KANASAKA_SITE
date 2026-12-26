/**
 * A repo's Code section (plan Phase 3): files and folders at a branch, a file (black code view, rendered Markdown, image preview), editing and
 * adding files as commits, a file's or branch's history, one commit's changes, branches, and compare. Addresses:
 *   /cloud/<o>/<r>/cloud?ref=&path=            a folder
 *   /cloud/<o>/<r>/cloud/blob?ref=&path=       a file          (…/edit, …/new: the editor)
 *   /cloud/<o>/<r>/cloud/commits?ref=&path=    history          /cloud/<o>/<r>/cloud/commit/<sha>   one commit
 *   /cloud/<o>/<r>/cloud/branches              branches         /cloud/<o>/<r>/cloud/compare?base=&head=
 * and the pages in code-more.jsx (blame, raw, upload, delete, find, readme, commit files, branch views, new branch, clone, activity, graph,
 * contributors). Every view has the Code sub-menu on top.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, ago, bytes, repoApi, repoPath, taskHref } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, Icon, List, Loading, NotFound, Row, Select, Toggle, toast } from "../components/ui.jsx";
import { Diff } from "../components/diff.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, useData } from "./common.jsx";
import { ReleaseForm, ReleaseView, Releases, Tags } from "./releases.jsx";
import { Contribute, ForkPage } from "./forks.jsx";
import { Activity, Blame, BranchViews, Clone, CodeNav, CodeSearch, CommitFiles, CommitTabs, ComparePicker, Contributors, DeleteFile, FindPage, Graph, NewBranch, Raw, ReadmePage, Upload } from "./code-more.jsx";

export const q = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};
export const may = (info, level) => ["read", "write", "maintain", "admin"].indexOf(info.level) >= ["read", "write", "maintain", "admin"].indexOf(level);

export function CodeSection({ owner, repo, info, rest }) {
  const search = new URLSearchParams(location.search);
  const ref = search.get("ref") || info.head;
  const path = (search.get("path") || "").replace(/^\/+|\/+$/g, "");
  const [view, sha, more] = rest;
  const base = repoPath(owner, repo, "code");
  const props = { owner, repo, info, ref, path, base };
  const one = rest.length <= 1;
  let body;
  if (!view) body = <Folder {...props} />;
  else if (view === "blob" && one) body = <FileView {...props} />;
  else if ((view === "edit" || view === "new") && one) body = <Editor {...props} creating={view === "new"} />;
  else if (view === "commits" && one) body = <Commits {...props} />;
  else if (view === "commit" && sha && !more) body = <CommitView {...props} sha={sha} />;
  else if (view === "commit" && sha && more === "files" && rest.length === 3) body = <CommitFiles {...props} sha={sha} />;
  else if (view === "branches" && (!sha || (["yours", "active", "stale", "all"].includes(sha) && rest.length === 2))) body = <BranchViews {...props} tab={sha || ""} />;
  else if (view === "new-branch" && one) body = <NewBranch {...props} />;
  else if (view === "compare" && one) body = search.get("base") && search.get("head") ? <Compare {...props} /> : <ComparePicker {...props} />;
  else if (view === "blame" && one && path) body = <Blame {...props} />;
  else if (view === "raw" && one && path) body = <Raw {...props} />;
  else if (view === "upload" && one) body = <Upload {...props} />;
  else if (view === "delete" && one && path) body = <DeleteFile {...props} />;
  else if (view === "find" && one) body = <FindPage {...props} />;
  else if (view === "search" && one) body = <CodeSearch {...props} />;
  else if (view === "readme" && one) body = <ReadmePage {...props} />;
  else if (view === "clone" && one) body = <Clone {...props} />;
  else if (view === "activity" && one) body = <Activity {...props} />;
  else if (view === "graph" && one) body = <Graph {...props} />;
  else if (view === "contributors" && one) body = <Contributors {...props} />;
  else if (view === "fork" && one) body = <ForkPage {...props} />;
  else if (view === "contribute" && one) body = <Contribute {...props} />;
  else if (view === "tags" && one) body = <Tags {...props} />;
  else if (view === "releases" && one) body = <Releases {...props} />;
  else if (view === "releases" && sha === "new" && rest.length === 2) body = <ReleaseForm {...props} />;
  else if (view === "releases" && /^\d{1,9}$/.test(sha || "") && !more) body = <ReleaseView {...props} id={Number(sha)} />;
  else if (view === "releases" && /^\d{1,9}$/.test(sha || "") && more === "edit" && rest.length === 3) body = <ReleaseForm {...props} id={Number(sha)} />;
  else body = <NotFound />;
  return (
    <RepoFrame owner={owner} repo={repo} section="code">
      <CodeNav base={base} view={view} />
      {body}
    </RepoFrame>
  );
}

/** Branch picker, path crumbs and the tools of the top row. */
export function Toolbar({ owner, repo, info, ref, path, base, file, children }) {
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    const on = (e) => {
      if (e.key === "t" && !e.ctrlKey && !e.metaKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) {
        e.preventDefault();
        setFinding(true);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  const parts = path ? path.split("/") : [];
  const go = (b) => navigate(`${base}${file ? "/blob" : ""}${q({ ref: b, path })}`);
  return (
    <div class="code-toolbar">
      <Select class="code-select" value={ref} onChange={(e) => go(e.currentTarget.value)} aria-label="Branch">
        {[...new Set([...(info.branches.length ? info.branches.map((b) => b.name) : [info.head]), ref])].map((b) => (
          <option value={b} key={b}>
            {b}
          </option>
        ))}
      </Select>
      <nav class="code-crumbs code-mono" aria-label="Path">
        <a href={`${base}${q({ ref: ref === info.head ? "" : ref })}`}>{repo}</a>
        {parts.map((p, i) => (
          <span key={i}>
            {" / "}
            {i === parts.length - 1 && file ? <span>{p}</span> : <a href={`${base}${q({ ref: ref === info.head ? "" : ref, path: parts.slice(0, i + 1).join("/") })}`}>{p}</a>}
          </span>
        ))}
      </nav>
      <span class="code-actions">
        <button type="button" class="code-iconbtn" aria-label="Go to file" title="Go to file (t)" onClick={() => setFinding(true)}>
          <Icon name="file" />
        </button>
        <a class="code-iconbtn" href={`${base}/search`} aria-label="Search code" title="Search code">
          <Icon name="search" />
        </a>
        {children}
      </span>
      {finding ? <FindFile owner={owner} repo={repo} ref_={ref} base={base} onClose={() => setFinding(false)} /> : null}
    </div>
  );
}

function FindFile({ owner, repo, ref_, base, onClose }) {
  const all = useData(() => api(`${repoApi(owner, repo, "paths")}${q({ ref: ref_ })}`), `${owner}/${repo}@${ref_}`);
  const [needle, setNeedle] = useState("");
  const hits = useMemo(() => {
    if (!all.data) return [];
    const n = needle.toLowerCase();
    // Subsequence match: every typed letter in order.
    const score = (p) => {
      let i = 0;
      for (const ch of p.toLowerCase()) if (ch === n[i]) i++;
      return i === n.length;
    };
    return all.data.paths.filter((p) => !n || score(p)).slice(0, 50);
  }, [all.data, needle]);
  return (
    <Dialog title="Go to file" onClose={onClose}>
      <input class="code-input code-input--full" value={needle} onInput={(e) => setNeedle(e.currentTarget.value)} placeholder="Type a path" aria-label="Path" autoFocus />
      {!all.data ? (
        <Loading rows={3} />
      ) : (
        <ul class="code-list code-find">
          {hits.map((p) => (
            <li key={p}>
              <a class="code-row" href={`${base}/blob${q({ ref: ref_, path: p })}`} onClick={onClose}>
                <span />
                <span class="code-row-title code-mono">{p}</span>
                <span />
              </a>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function Folder({ owner, repo, info, ref, path, base }) {
  const tree = useData(() => api(`${repoApi(owner, repo, "tree")}${q({ ref, path })}`), `${owner}/${repo}@${ref}:${path}`);
  const last = useData(() => api(`${repoApi(owner, repo, "log")}${q({ ref, path, limit: "1" })}`), `${owner}/${repo}@${ref}:${path}:log`);
  const readme = tree.data?.entries.find((e) => e.kind === "file" && /^readme(\.md)?$/i.test(e.name));
  const readmeFile = useData(() => (readme ? api(`${repoApi(owner, repo, "blob")}${q({ ref, path: readme.path })}`) : Promise.resolve(null)), `${readme?.oid}`);
  // A path that is a file on this branch opens as a file.
  useEffect(() => {
    if (tree.error && tree.error.status === 400) navigate(`${base}/blob${q({ ref, path })}`, { replace: true });
  }, [tree.error]);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base}>
        {may(info, "write") ? (
          <Button variant="secondary" href={`${base}/new${q({ ref, path })}`}>
            Add file
          </Button>
        ) : null}
        {may(info, "write") ? (
          <Button variant="secondary" href={`${base}/upload${q({ ref, path })}`}>
            Upload
          </Button>
        ) : null}
        <Button variant="secondary" href={`${base}/commits${q({ ref, path })}`}>
          History
        </Button>
      </Toolbar>
      {last.data?.commits[0] ? (
        <p class="code-last code-mono">
          <a href={`${base}/commit/${last.data.commits[0].oid}`}>{last.data.commits[0].oid.slice(0, 7)}</a> {last.data.commits[0].message.split("\n")[0]} · {last.data.commits[0].author} · {ago(last.data.commits[0].at)}
        </p>
      ) : null}
      {tree.error ? (
        <ErrorState error={tree.error} onRetry={tree.reload} what="This folder" />
      ) : !tree.data ? (
        <Loading rows={6} label="Loading files" />
      ) : tree.data.entries.length === 0 ? (
        <Empty title="Empty">Push to it with git, or add a file.</Empty>
      ) : (
        <List label="Files">
          {path ? <Row href={`${base}${q({ ref, path: path.split("/").slice(0, -1).join("/") })}`} mark={<Icon name="up" size={18} />} title=".." /> : null}
          {tree.data.entries.map((e) => (
            <Row
              key={e.path}
              href={e.kind === "folder" ? `${base}${q({ ref, path: e.path })}` : `${base}/blob${q({ ref, path: e.path })}`}
              mark={<Icon name={e.kind === "folder" ? "folder" : "file"} size={18} />}
              title={e.name}
              end={e.size !== undefined ? bytes(e.size) : e.kind === "submodule" ? "submodule" : ""}
            />
          ))}
        </List>
      )}
      {readmeFile.data?.encoding === "utf8" ? (
        <section class="code-section" aria-label={readme.name}>
          <h2 class="code-section-title">
            <a href={`${base}/readme${q({ ref, path })}`}>{readme.name}</a>
          </h2>
          <Markdown source={readmeFile.data.content} class="prose code-readme" />
        </section>
      ) : null}
    </>
  );
}

const IMAGE = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };

function FileView({ owner, repo, info, ref, path, base }) {
  const file = useData(() => api(`${repoApi(owner, repo, "blob")}${q({ ref, path })}`), `${owner}/${repo}@${ref}:${path}`);
  const [rendered, setRendered] = useState(true);
  const ext = path.split(".").pop().toLowerCase();
  const isMd = ext === "md" || ext === "markdown";
  const download = () => {
    const f = file.data;
    const bytesOf = f.encoding === "utf8" ? new TextEncoder().encode(f.content) : Uint8Array.from(atob(f.content), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytesOf]));
    const a = document.createElement("a");
    a.href = url;
    a.download = path.split("/").pop();
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} file>
        <Button variant="secondary" href={`${base}/commits${q({ ref, path })}`}>
          History
        </Button>
        {file.data?.encoding === "utf8" ? (
          <Button variant="secondary" href={`${base}/blame${q({ ref, path })}`}>
            Blame
          </Button>
        ) : null}
        {file.data?.encoding === "utf8" ? (
          <Button variant="secondary" href={`${base}/raw${q({ ref, path })}`}>
            Raw
          </Button>
        ) : null}
        {file.data && may(info, "write") && file.data.encoding === "utf8" ? (
          <Button variant="secondary" href={`${base}/edit${q({ ref, path })}`}>
            Edit
          </Button>
        ) : null}
      </Toolbar>
      {file.error ? (
        file.error.status === 404 ? (
          <Empty title="There is no such file on this branch" action={{ label: "Files", href: `${base}${q({ ref })}` }} />
        ) : (
          <ErrorState error={file.error} onRetry={file.reload} what="This file" />
        )
      ) : !file.data ? (
        <Loading rows={8} label="Loading the file" />
      ) : (
        <>
          <div class="code-filehead">
            <span class="code-mono">
              {bytes(file.data.size)} · {file.data.mode === "100755" ? "executable · " : ""}
              {file.data.oid.slice(0, 12)}
            </span>
            <span class="code-actions">
              {isMd && file.data.encoding === "utf8" ? <Toggle label="View" value={rendered ? "r" : "s"} onChange={(v) => setRendered(v === "r")} options={[["r", "Rendered"], ["s", "Source"]]} /> : null}
              {file.data.encoding === "utf8" ? (
                <button type="button" class="code-iconbtn" aria-label="Copy" title="Copy" onClick={() => navigator.clipboard?.writeText(file.data.content).then(() => toast("Copied."))}>
                  <Icon name="copy" />
                </button>
              ) : null}
              <button type="button" class="code-iconbtn" aria-label="Download" title="Download" onClick={download}>
                <Icon name="download" />
              </button>
              {may(info, "write") ? (
                <a class="code-iconbtn" aria-label="Delete file" title="Delete file" href={`${base}/delete${q({ ref, path })}`}>
                  <Icon name="delete" />
                </a>
              ) : null}
            </span>
          </div>
          {file.data.encoding !== "utf8" ? (
            IMAGE[ext] ? (
              <img class="code-image" alt={path} src={`data:${IMAGE[ext]};base64,${file.data.content}`} />
            ) : (
              <Empty title="Not text">Download it, or clone the repo.</Empty>
            )
          ) : isMd && rendered ? (
            <Markdown source={file.data.content} class="prose code-readme" />
          ) : (
            <CodeLines text={file.data.content} />
          )}
        </>
      )}
    </>
  );
}

/** A text file in black with line numbers; a line links to #L<n> and is highlighted when the address names it. */
export function CodeLines({ text }) {
  const lines = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]);
  const [wrap, setWrap] = useState(false);
  const hit = typeof location !== "undefined" ? Number((location.hash.match(/^#L(\d+)/) || [])[1]) : 0;
  const box = useRef(null);
  useEffect(() => {
    if (hit) box.current?.querySelector(`[data-line="${hit}"]`)?.scrollIntoView({ block: "center" });
  }, [hit]);
  if (lines.length > 20000) return <Empty title="Too large to show here">Download it, or clone the repo.</Empty>;
  return (
    <div class="code-lines-wrap">
      <div class="code-lines-tools">
        <label class="code-check">
          <input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.currentTarget.checked)} /> Wrap
        </label>
      </div>
      <div class={`code-lines${wrap ? " code-lines--wrap" : ""}`} ref={box} tabIndex={0} aria-label="File contents">
        <table>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} id={`L${i + 1}`} data-line={i + 1} class={hit === i + 1 ? "is-hit" : ""}>
                <td class="code-lines-num">
                  <a href={`#L${i + 1}`}>{i + 1}</a>
                </td>
                <td class="code-lines-text">{l}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The commit box: a message, and this branch or a new one. Commits are sent with the commit the person saw, so nothing is overwritten. */
export function CommitDialog({ title, owner, repo, info, ref, files, defaultMessage, expect, onClose, onDone }) {
  const [message, setMessage] = useState(defaultMessage);
  const [target, setTarget] = useState("this");
  const [branch, setBranch] = useState(`edit-${Date.now().toString(36)}`);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const to = target === "this" ? ref : branch.trim();
      const r = await api(repoApi(owner, repo, "commit"), { method: "POST", body: { branch: to, from: ref, files, message, expect: target === "this" ? expect : undefined } });
      toast(r.unchanged ? "Nothing changed." : `Committed to ${to}.`);
      onDone(to);
    } catch (e) {
      toast(e.status === 409 ? "The branch moved since you opened this. Reload, then try again." : e.message, "error");
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={title}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !message.trim()} onClick={submit}>
            {busy ? "Committing" : "Commit"}
          </Button>
        </>
      }
    >
      <Field label="Message" id="cd-msg">
        <input id="cd-msg" class="code-input" value={message} onInput={(e) => setMessage(e.currentTarget.value)} maxLength={500} />
      </Field>
      <Toggle label="Where" value={target} onChange={setTarget} options={[["this", `To ${ref}`], ["new", "New branch"]]} />
      {target === "new" ? (
        <Field label="New branch" id="cd-branch">
          <input id="cd-branch" class="code-input" value={branch} onInput={(e) => setBranch(e.currentTarget.value)} maxLength={200} spellcheck={false} />
        </Field>
      ) : null}
    </Dialog>
  );
}

function Editor({ owner, repo, info, ref, path, base, creating }) {
  const file = useData(() => (creating ? Promise.resolve({ content: "", commit: undefined }) : api(`${repoApi(owner, repo, "blob")}${q({ ref, path })}`)), `${ref}:${path}:${creating}`);
  const [name, setName] = useState(creating ? (path ? `${path}/` : "") : path);
  const [text, setText] = useState(null);
  const [committing, setCommitting] = useState(false);
  useEffect(() => {
    if (file.data && text === null) setText(file.data.content);
  }, [file.data]);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  if (file.error) return <ErrorState error={file.error} onRetry={file.reload} what="This file" />;
  if (text === null) return <Loading rows={8} />;
  const target = name.replace(/^\/+/, "");
  const files = creating || target === path ? [{ path: target, content: text }] : [{ path, delete: true }, { path: target, content: text }];
  return (
    <>
      <div class="code-toolbar">
        <span class="code-mono">{ref}</span>
        <input class="code-input code-editor-name" value={name} onInput={(e) => setName(e.currentTarget.value)} aria-label="File path" placeholder="path/to/file" spellcheck={false} />
        <span class="code-actions">
          <Button variant="secondary" onClick={() => history.back()}>
            Cancel
          </Button>
          <Button disabled={!target || target.endsWith("/")} onClick={() => setCommitting(true)}>
            Commit
          </Button>
        </span>
      </div>
      <textarea class="code-editor" value={text} onInput={(e) => setText(e.currentTarget.value)} spellcheck={false} aria-label={`Contents of ${target || "the new file"}`} />
      {committing ? (
        <CommitDialog
          title={creating ? `Add ${target}` : `Edit ${target}`}
          owner={owner}
          repo={repo}
          info={info}
          ref={ref}
          files={files}
          defaultMessage={creating ? `Add ${target}` : `Update ${target}`}
          expect={file.data.commit}
          onClose={() => setCommitting(false)}
          onDone={(branch) => navigate(`${base}/blob${q({ ref: branch, path: target })}`)}
        />
      ) : null}
    </>
  );
}

function Commits({ owner, repo, info, ref, path, base }) {
  const log = useData(() => api(`${repoApi(owner, repo, "log")}${q({ ref, path, limit: "100" })}`), `${owner}/${repo}@${ref}:${path}:log100`);
  const days = useMemo(() => {
    const by = new Map();
    for (const c of log.data?.commits || []) {
      const d = new Date(c.at).toISOString().slice(0, 10);
      if (!by.has(d)) by.set(d, []);
      by.get(d).push(c);
    }
    return [...by];
  }, [log.data]);
  return (
    <>
      <Toolbar owner={owner} repo={repo} info={info} ref={ref} path={path} base={base} file={false} />
      <h2 class="code-section-title">{path ? `History of ${path}` : `History of ${ref}`}</h2>
      {log.error ? (
        <ErrorState error={log.error} onRetry={log.reload} what="History" />
      ) : !log.data ? (
        <Loading rows={6} />
      ) : !days.length ? (
        <Empty title="No commits" />
      ) : (
        days.map(([day, list]) => (
          <section key={day} class="code-day" aria-label={day}>
            <h3 class="code-mono code-day-title">{day}</h3>
            <List label={day}>
              {list.map((c) => (
                <Row key={c.oid} href={`${base}/commit/${c.oid}`} mark={<span class="code-mono">{c.oid.slice(0, 7)}</span>} title={c.message.split("\n")[0]} meta={[c.author, c.parents.length > 1 ? "merge" : null]} end={ago(c.at)} />
              ))}
            </List>
          </section>
        ))
      )}
    </>
  );
}

function CommitView({ owner, repo, sha, base }) {
  const c = useData(() => api(`${repoApi(owner, repo, "show")}${q({ sha })}`), `${owner}/${repo}#${sha}`);
  if (c.error) return c.error.status === 404 || c.error.status === 400 ? <NotFound /> : <ErrorState error={c.error} onRetry={c.reload} what="This commit" />;
  if (!c.data) return <Loading rows={8} label="Loading the commit" />;
  const [subject, ...body] = c.data.message.split("\n");
  return (
    <>
      <CommitTabs base={base} sha={sha} current="changes" />
      <header class="code-commit-head">
        <h2 class="code-commit-title">
          {subject}{" "}
          {c.data.verification?.verified ? (
            <span class="badge" title={`Signed with ${c.data.verification.kind === "gpg" ? "a GPG" : "an SSH"} key of ${c.data.verification.signer}`}>
              Verified
            </span>
          ) : c.data.signed ? (
            <span class="badge" title={c.data.verification?.reason === "unknown_key" ? "Signed with a key no account here registered" : "The signature does not match"}>
              Unverified
            </span>
          ) : null}
        </h2>
        {body.join("\n").trim() ? <pre class="code-commit-body">{body.join("\n").trim()}</pre> : null}
        {c.data.task ? (
          <p>
            Made by task <a href={taskHref(owner, repo, c.data.task)}>{c.data.task.name || c.data.task.id.slice(0, 8)}</a>
          </p>
        ) : null}
        <p class="code-mono">
          {c.data.author} · {new Date(c.data.at).toISOString().slice(0, 16).replace("T", " ")} · {c.data.oid.slice(0, 12)}
          {c.data.parents.map((p) => (
            <span key={p}>
              {" · parent "}
              <a href={`${base}/commit/${p}`}>{p.slice(0, 7)}</a>
            </span>
          ))}
        </p>
        <p>
          <Button variant="secondary" href={`${base}${q({ ref: c.data.oid })}`}>
            Browse files
          </Button>
        </p>
      </header>
      <Diff diff={c.data} />
    </>
  );
}

function Compare({ owner, repo, info, base }) {
  const search = new URLSearchParams(location.search);
  const names = info.branches.map((b) => b.name);
  const [b, setB] = useState(search.get("base") || info.head);
  const [h, setH] = useState(search.get("head") || names.find((n) => n !== info.head) || info.head);
  const cmp = useData(() => (b === h ? Promise.resolve(null) : api(`${repoApi(owner, repo, "compare")}${q({ base: b, head: h })}`)), `${b}...${h}`);
  const pick = (nb, nh) => navigate(`${base}/compare${q({ base: nb, head: nh })}`, { replace: true });
  return (
    <>
      <div class="code-toolbar">
        <Select class="code-select" value={b} onChange={(e) => (setB(e.currentTarget.value), pick(e.currentTarget.value, h))} aria-label="Base branch">
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
        <span class="code-mono">←</span>
        <Select class="code-select" value={h} onChange={(e) => (setH(e.currentTarget.value), pick(b, e.currentTarget.value))} aria-label="Compare branch">
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </Select>
        {cmp.data && cmp.data.ahead > 0 && may(info, "write") ? (
          <Button href={`${repoPath(owner, repo, "pulls")}/new${q({ base: b, head: h })}`}>Open pull request</Button>
        ) : null}
      </div>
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
          <section class="code-section code-section--first" aria-label="Commits">
            <h2 class="code-section-title">
              {cmp.data.ahead} {cmp.data.ahead === 1 ? "commit" : "commits"}
            </h2>
            <List label="Commits">
              {cmp.data.commits.map((c) => (
                <Row key={c.oid} href={`${base}/commit/${c.oid}`} mark={<span class="code-mono">{c.oid.slice(0, 7)}</span>} title={c.message.split("\n")[0]} meta={[c.author]} end={ago(c.at)} />
              ))}
            </List>
          </section>
          <Diff diff={cmp.data} />
        </>
      )}
    </>
  );
}

