/** A repo: Overview (README, latest commits, clone, about), its working sections, and Settings (General, Branches, Danger zone). */
import { useEffect, useState } from "preact/hooks";
import { api, ago, bytes, enc, rememberRepo, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { GlobalPage, RepoFrame } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, List, Loading, NotFound, Row, Select, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, SaveRow, useData } from "./common.jsx";
import { CodeSection } from "./code.jsx";
import { IssuesSection } from "./issues.jsx";
import { PullsSection } from "./pulls.jsx";
import { AgentsSection } from "./agents.jsx";
import { ActionsSection } from "./actions.jsx";
import { ProjectsSection } from "./projects.jsx";
import { SecuritySection } from "./security.jsx";
import { InsightsSection } from "./insights.jsx";
import { InboxPage } from "./inbox.jsx";

export function Repo({ me, params, refreshMe }) {
  const { owner, repo, section } = params;
  const info = useData(() => api(repoApi(owner, repo)), `${owner}/${repo}`);
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    if (info.data) rememberRepo(owner, repo);
    if (info.error && info.error.status === 404) {
      // A renamed or moved repo (or owner) leads to where it is now.
      api(`/api/code/redirect?owner=${enc(owner)}&repo=${enc(repo)}`)
        .catch(() => api(`/api/code/redirect?owner=${enc(owner)}`))
        .then((to) => navigate(repoPath(to.owner, to.repo || repo, section === "overview" ? "" : section), { replace: true }), () => setMoved(true));
    }
  }, [info.data, info.error]);
  if (moved) return <GlobalPage title="Not found"><NotFound /></GlobalPage>;
  if (!info.data) return <RepoFrame owner={owner} repo={repo} section={section}>{info.error && info.error.status !== 404 ? <ErrorState error={info.error} onRetry={info.reload} what={repo} /> : <Loading rows={4} />}</RepoFrame>;
  if (section === "overview") return <Overview owner={owner} repo={repo} info={info.data} />;
  if (section === "code") return <CodeSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "issues") return <IssuesSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} me={me} />;
  if (section === "inbox") return <InboxPage me={me} owner={owner} repo={repo} />;
  if (section === "projects") return <ProjectsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "security") return <SecuritySection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "insights") return <InsightsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "actions") return <ActionsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "agents") return <AgentsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "pulls") return <PullsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} me={me} />;
  if (section === "settings") return <Settings me={me} owner={owner} repo={repo} info={info.data} reload={info.reload} refreshMe={refreshMe} />;
  return (
    <RepoFrame owner={owner} repo={repo} section={section}>
      <NotFound />
    </RepoFrame>
  );
}

function Overview({ owner, repo, info }) {
  const readme = useData(() => api(`${repoApi(owner, repo, "blob")}?path=README.md`).catch((e) => (e.status === 404 ? { missing: true } : Promise.reject(e))), `${owner}/${repo}-readme`);
  const log = useData(() => api(`${repoApi(owner, repo, "log")}?limit=5`), `${owner}/${repo}-log`);
  const clone = `${location.origin}/git/${owner}/${repo}.git`;
  const side = (
    <>
      <section>
        <h2>Clone</h2>
        <Black label="Clone address">{clone}</Black>
        <p>
          <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(clone).then(() => toast("Copied."))}>
            Copy
          </Button>
        </p>
        <p class="code-mono">git config core.excludesFile .ksignore</p>
      </section>
      <section>
        <h2>About</h2>
        {info.description ? <p>{info.description}</p> : null}
        <p class="code-mono">
          {info.format === "sha256" ? "SHA-256" : "SHA-1"} · {info.head} · {info.branches.length} {info.branches.length === 1 ? "branch" : "branches"} · {bytes(info.bytes)} of {bytes(info.quota)}
        </p>
        <p>
          <span class="badge">Private</span>
        </p>
      </section>
    </>
  );
  return (
    <RepoFrame owner={owner} repo={repo} section="overview" side={side}>
      <section aria-label="Latest commits">
        <h2 class="code-section-title">Latest</h2>
        {log.error ? (
          <ErrorState error={log.error} onRetry={log.reload} what="History" />
        ) : !log.data ? (
          <Loading rows={3} label="Loading history" />
        ) : log.data.commits.length === 0 ? (
          <div class="code-state">
            <p class="code-state-title">Empty repo</p>
            <Black label="Push an existing project">{`git remote add origin ${clone}\ngit push -u origin ${info.head}`}</Black>
          </div>
        ) : (
          <List label="Latest commits">
            {log.data.commits.map((c) => (
              <Row key={c.oid} mark={<span class="code-mono">{c.oid.slice(0, 7)}</span>} title={c.message.split("\n")[0]} meta={[c.author]} end={ago(c.at)} />
            ))}
          </List>
        )}
      </section>
      <section class="code-section" aria-label="README">
        <h2 class="code-section-title">README</h2>
        {readme.error ? (
          <ErrorState error={readme.error} onRetry={readme.reload} what="The README" />
        ) : !readme.data ? (
          <Loading rows={2} label="Loading README" />
        ) : readme.data.missing ? (
          <Empty title="No README" />
        ) : readme.data.encoding === "utf8" ? (
          <Markdown source={readme.data.content} class="prose code-readme" />
        ) : (
          <Empty title="The README is not text" />
        )}
      </section>
    </RepoFrame>
  );
}

const SETTINGS = [
  ["general", "General"],
  ["branches", "Branches"],
  ["danger", "Danger zone"],
];

function Settings({ me, owner, repo, info, reload, refreshMe }) {
  const [description, setDescription] = useState(info.description || "");
  const [branch, setBranch] = useState(info.head);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [typed, setTyped] = useState("");
  const [toOwner, setToOwner] = useState(owner);
  const [toName, setToName] = useState(repo);
  const save = (e) => {
    e.preventDefault();
    setBusy(true);
    api(repoApi(owner, repo, "settings"), { method: "POST", body: { description, defaultBranch: branch } })
      .then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error"))
      .finally(() => setBusy(false));
  };
  const move = () =>
    api(repoApi(owner, repo, "move"), { method: "POST", body: { toOwner, toName } }).then(
      (r) => (toast(`Moved to ${r.owner}/${r.name}.`), refreshMe(), navigate(repoPath(r.owner, r.name))),
      (err) => toast(err.message, "error"),
    );
  const remove = () => api(repoApi(owner, repo), { method: "DELETE" }).then(() => (toast(`${repo} is in Deleted for 14 days.`), navigate(`/code/${enc(owner)}`)), (err) => toast(err.message, "error"));
  // A repo leaves an organization only for the admin's own account; a personal repo may go into an organization the person creates repos in.
  const isOrg = me.owners.find((o) => o.name.toLowerCase() === owner.toLowerCase())?.kind === "org";
  const targets = isOrg ? [owner, me.accountId] : me.owners.filter((o) => o.mayCreate).map((o) => o.name);
  return (
    <RepoFrame owner={owner} repo={repo} section="settings">
      <nav class="code-subnav" aria-label="Settings">
        {SETTINGS.map(([id, label]) => (
          <a href={`#${id}`} key={id}>
            {label}
          </a>
        ))}
      </nav>
      <form id="general" class="code-form code-section code-section--first" onSubmit={save} aria-label="General">
        <h2 class="code-section-title">General</h2>
        <Field label="Description" id="rs-desc" hint={`${description.length} / 350`}>
          <input id="rs-desc" class="code-input" value={description} onInput={(e) => setDescription(e.currentTarget.value)} maxLength={350} />
        </Field>
        <Field label="Default branch" id="rs-branch">
          <Select id="rs-branch" class="code-select" value={branch} onChange={(e) => setBranch(e.currentTarget.value)}>
            {(info.branches.length ? info.branches.map((b) => b.name) : [info.head]).map((b) => (
              <option value={b} key={b}>
                {b}
              </option>
            ))}
          </Select>
        </Field>
        <p class="code-fixed">
          {info.format === "sha256" ? "SHA-256" : "SHA-1"} · private · fixed
        </p>
        <SaveRow busy={busy} />
      </form>
      <Protection owner={owner} repo={repo} info={info} />
      <section id="danger" class="code-section" aria-label="Danger zone">
        <h2 class="code-section-title">Danger zone</h2>
        <div class="callout code-danger">
          <p class="code-state-title">Rename or transfer</p>
          <p class="code-state-text">The old address keeps leading here.</p>
          <Button variant="secondary" onClick={() => setDialog("move")}>
            Rename or transfer
          </Button>
        </div>
        <div class="callout code-danger">
          <p class="code-state-title">Delete</p>
          <p class="code-state-text">Kept in Deleted for 14 days, then erased.</p>
          <Button variant="secondary" onClick={() => setDialog("delete")}>
            Delete {repo}
          </Button>
        </div>
      </section>
      {dialog === "move" ? (
        <Dialog
          title={`Rename or transfer ${repo}`}
          onClose={() => setDialog(null)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button disabled={toOwner === owner && toName === repo} onClick={move}>
                Move
              </Button>
            </>
          }
        >
          <Field label="Owner" id="rm-owner">
            <Select id="rm-owner" class="code-select" value={toOwner} onChange={(e) => setToOwner(e.currentTarget.value)}>
              {[...new Set(targets)].filter(Boolean).map((o) => (
                <option value={o} key={o}>
                  {o}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name" id="rm-name">
            <input id="rm-name" class="code-input" value={toName} onInput={(e) => setToName(e.currentTarget.value.trim())} maxLength={100} />
          </Field>
        </Dialog>
      ) : null}
      {dialog === "delete" ? (
        <Dialog
          title={`Delete ${owner}/${repo}?`}
          onClose={() => setDialog(null)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button disabled={typed !== repo} onClick={remove}>
                Delete
              </Button>
            </>
          }
        >
          <Field label={`Type ${repo} to confirm`} id="rd-confirm">
            <input id="rd-confirm" class="code-input" value={typed} onInput={(e) => setTyped(e.currentTarget.value)} autoComplete="off" />
          </Field>
        </Dialog>
      ) : null}
    </RepoFrame>
  );
}

/** Settings → Branches: protection rules (a branch name, or a pattern with *). */
function Protection({ owner, repo, info }) {
  const rules = useData(() => api(repoApi(owner, repo, "protection")), `${owner}/${repo}:protection`);
  const blank = { pattern: info.head, pull: true, approvals: 0, checks: false, history: true, keep: true };
  const [edit, setEdit] = useState(null);
  const save = () =>
    api(repoApi(owner, repo, "protection"), { method: "POST", body: { ...edit, approvals: Number(edit.approvals) } }).then(
      () => (setEdit(null), rules.reload(), toast("Saved.")),
      (e) => toast(e.message, "error"),
    );
  const remove = (pattern) => api(`${repoApi(owner, repo, "protection")}?pattern=${enc(pattern)}`, { method: "DELETE" }).then(() => rules.reload(), (e) => toast(e.message, "error"));
  const words = (r) => [r.pull ? "pull requests only" : null, r.approvals ? `${r.approvals} ${r.approvals === 1 ? "approval" : "approvals"}` : null, r.checks ? "checks pass" : null, r.history ? "no force pushes" : null, r.keep ? "not deleted" : null].filter(Boolean);
  const check = (key, label) => (
    <label class="code-check">
      <input type="checkbox" checked={edit[key]} onChange={(e) => setEdit({ ...edit, [key]: e.currentTarget.checked })} /> {label}
    </label>
  );
  return (
    <section id="branches" class="code-section" aria-label="Branches">
      <div class="code-toolbar">
        <h2 class="code-section-title">Branches</h2>
        <Button variant="secondary" onClick={() => setEdit(blank)}>
          Add rule
        </Button>
      </div>
      {rules.error ? (
        <ErrorState error={rules.error} onRetry={rules.reload} what="Branch rules" />
      ) : !rules.data ? (
        <Loading rows={2} />
      ) : rules.data.rules.length === 0 ? (
        <Empty title="No protected branches" />
      ) : (
        <List label="Branch rules">
          {rules.data.rules.map((r) => (
            <Row
              key={r.pattern}
              mark={<span class="code-mono">⎇</span>}
              title={r.pattern}
              meta={words(r)}
              end={
                <span class="code-actions">
                  <button type="button" class="code-linkbtn" onClick={() => setEdit({ ...r })}>
                    Edit
                  </button>
                  <button type="button" class="code-linkbtn" onClick={() => remove(r.pattern)}>
                    Delete
                  </button>
                </span>
              }
            />
          ))}
        </List>
      )}
      {edit ? (
        <Dialog
          title="Branch rule"
          onClose={() => setEdit(null)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setEdit(null)}>
                Cancel
              </Button>
              <Button disabled={!edit.pattern.trim()} onClick={save}>
                Save
              </Button>
            </>
          }
        >
          <Field label="Branch or pattern" id="bp-pattern">
            <input id="bp-pattern" class="code-input code-mono" value={edit.pattern} onInput={(e) => setEdit({ ...edit, pattern: e.currentTarget.value.trim() })} maxLength={200} placeholder="release/*" />
          </Field>
          {check("pull", "Pull requests only")}
          <Field label="Approvals" id="bp-approvals">
            <input id="bp-approvals" class="code-input" type="number" min="0" max="10" value={edit.approvals} onInput={(e) => setEdit({ ...edit, approvals: e.currentTarget.value })} />
          </Field>
          {check("checks", "Checks must pass")}
          {check("history", "No force pushes")}
          {check("keep", "Cannot be deleted")}
        </Dialog>
      ) : null}
    </section>
  );
}
