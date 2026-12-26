/**
 * Forks (plan docs/plans/2026-12-23-code-redesign.md, Phase R8): a copy of a repo's history in an owner where you create repos, and a
 * fork's branch offered back to the repo it came from as a pull request.
 *   /cloud/<o>/<r>/cloud/fork     /cloud/<o>/<r>/cloud/contribute     /cloud/<o>/<r>/insights/forks
 */
import { useState } from "preact/hooks";
import { account, api, ago, enc, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { Button, Empty, ErrorState, List, Loading, RepoMark, Row, Select, toast } from "../components/ui.jsx";
import { Field, useData } from "./common.jsx";

export function ForkPage({ owner, repo }) {
  const me = useData(() => account(), "me");
  const [to, setTo] = useState(null);
  const [name, setName] = useState(repo);
  const [busy, setBusy] = useState(false);
  if (!me.data) return <Loading rows={2} />;
  const owners = me.data.owners.filter((o) => o.mayCreate);
  const target = to ?? owners[0]?.name ?? "";
  if (!owners.length) return <Empty title="You do not create repos anywhere yet" />;
  const fork = (e) => {
    e.preventDefault();
    setBusy(true);
    api(repoApi(owner, repo, "fork"), { method: "POST", body: { owner: target, name } }).then(
      (r) => (toast(`Forked to ${r.owner}/${r.name}.`), navigate(repoPath(r.owner, r.name))),
      (err) => (toast(err.message, "error"), setBusy(false)),
    );
  };
  return (
    <form class="code-form" onSubmit={fork}>
      <Field label="Owner" id="fk-owner">
        <Select id="fk-owner" class="code-select" value={target} onChange={(e) => setTo(e.currentTarget.value)}>
          {owners.map((o) => (
            <option key={o.name} value={o.name}>
              {o.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Name" id="fk-name">
        <input id="fk-name" class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value.trim())} maxLength={100} />
      </Field>
      <p class="code-mono">
        {owner}/{repo} → {target}/{name}
      </p>
      <div class="code-form-actions">
        <Button type="submit" disabled={busy || !name}>
          {busy ? "Forking" : "Fork"}
        </Button>
      </div>
    </form>
  );
}

/** From a fork: a branch offered to the repo it came from, as a pull request there. */
export function Contribute({ owner, repo, info }) {
  const [branch, setBranch] = useState(info.branches.find((b) => !b.head)?.name || info.head);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  if (!info.forkedFrom) return <Empty title="This repo is not a fork" />;
  if (!info.forkedFrom.readable) return <Empty title="You cannot open the repo this was forked from" />;
  const send = (e) => {
    e.preventDefault();
    setBusy(true);
    api(repoApi(owner, repo, "contribute"), { method: "POST", body: { branch, title, body } }).then(
      (r) => navigate(`${repoPath(r.owner, r.repo, "pulls")}/${r.number}`),
      (err) => (toast(err.message, "error"), setBusy(false)),
    );
  };
  return (
    <form class="code-form" onSubmit={send}>
      <p class="code-mono">
        {owner}/{repo} → {info.forkedFrom.owner}/{info.forkedFrom.name}
      </p>
      <Field label="Branch" id="ct-branch">
        <Select id="ct-branch" class="code-select" value={branch} onChange={(e) => setBranch(e.currentTarget.value)}>
          {info.branches.map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Title" id="ct-title">
        <input id="ct-title" class="code-input" value={title} onInput={(e) => setTitle(e.currentTarget.value)} maxLength={256} />
      </Field>
      <Field label="Description" id="ct-body">
        <textarea id="ct-body" class="code-input code-textarea" rows={6} value={body} onInput={(e) => setBody(e.currentTarget.value)} />
      </Field>
      <div class="code-form-actions">
        <Button type="submit" disabled={busy || !title.trim()}>
          {busy ? "Opening" : "Open pull request"}
        </Button>
      </div>
    </form>
  );
}

/** A repo's forks that you can open. */
export function Forks({ owner, repo }) {
  const d = useData(() => api(repoApi(owner, repo, "forks")), `${owner}/${repo}:forks`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Forks" />;
  if (!d.data) return <Loading rows={3} />;
  if (!d.data.forks.length) return <Empty title="No forks you can open" action={{ label: "Fork", href: `${repoPath(owner, repo, "code")}/fork` }} />;
  return (
    <List label="Forks">
      {d.data.forks.map((f) => (
        <Row key={`${f.owner}/${f.name}`} href={repoPath(f.owner, f.name)} mark={<RepoMark name={f.name} />} title={`${f.owner}/${f.name}`} end={ago(Date.parse(f.at.replace(" ", "T") + "Z"))} />
      ))}
    </List>
  );
}
