/**
 * A repo's Settings (plan docs/plans/2026-12-23-code-redesign.md, Phase R7), each on its own page beside a sub-menu: general, access,
 * features, pull requests (merge methods, deleting branches), branches and one branch rule, rulesets and one ruleset, actions (on or off, which workflows, a monthly
 * limit), agents, secret scanning, the dependency audit, labels, issue templates, your notifications for the repo, integrations,
 * visibility, rename, transfer and the danger zone. Changing them needs admin.
 *   /cloud/<o>/<r>/settings[/<page>]     /cloud/<o>/<r>/settings/branches/<pattern>     /cloud/<o>/<r>/settings/rules/<id|new>
 */
import { useState } from "preact/hooks";
import { api, enc, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, Facts, Icon, List, Loading, NotFound, RepoMark, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { savePrefs, usePrefs } from "../prefs.js";
import { Field, SaveRow, useData } from "./common.jsx";
import { KeyList } from "./settings.jsx";

const PAGES = [
  ["", "General", "settings"],
  ["access", "Access", "account"],
  ["features", "Features", "list"],
  ["pull-requests", "Pull requests", "pull"],
  ["branches", "Branches", "source"],
  ["rules", "Rules", "filter"],
  ["actions", "Actions", "play"],
  ["secrets", "Secrets", "key"],
  ["environments", "Environments", "web"],
  ["deploy-keys", "Deploy keys", "ssh"],
  ["webhooks", "Webhooks", "send"],
  ["agents", "Agents", "plugins"],
  ["secret-scanning", "Secret scanning", "shield"],
  ["dependency-audit", "Dependency audit", "verify"],
  ["labels", "Labels", "bookmark"],
  ["issue-templates", "Issue templates", "document"],
  ["notifications", "Notifications", "inbox"],
  ["integrations", "Integrations", "link"],
  ["visibility", "Visibility", "lock"],
  ["rename", "Rename", "edit"],
  ["transfer", "Transfer", "send"],
  ["danger", "Danger zone", "delete"],
];

export function RepoSettings({ me, owner, repo, info, reload, refreshMe, rest = [] }) {
  const [page, sub] = rest;
  const known = PAGES.some(([p]) => p === (page || ""));
  const settings = useData(() => api(repoApi(owner, repo, "settings")), `${owner}/${repo}:settings`);
  const base = repoPath(owner, repo, "settings");
  const props = { me, owner, repo, info, reload, refreshMe, base, settings };
  let body;
  if (info.level !== "admin") body = <Empty title="Only admins change a repo's settings" />;
  else if (!known || (sub && page !== "branches" && page !== "webhooks" && page !== "rules" && page !== "environments") || rest.length > 2) body = <NotFound />;
  else if (page === "branches" && sub) body = <BranchRule {...props} pattern={sub} />;
  else if (page === "environments" && sub) body = /^[A-Za-z0-9._-]{1,50}$/.test(sub) ? <Environment {...props} name={sub} key={sub} /> : <NotFound />;
  else if (page === "rules" && sub) body = sub === "new" || /^\d{1,9}$/.test(sub) ? <Ruleset {...props} id={sub === "new" ? null : Number(sub)} key={sub} /> : <NotFound />;
  else if (page === "webhooks" && sub) body = sub === "new" ? <NewWebhook {...props} /> : /^\d{1,9}$/.test(sub) ? <Webhook {...props} id={Number(sub)} /> : <NotFound />;
  else {
    const View = PAGE_VIEWS[page || ""] || General;
    body = <View {...props} key={page || ""} />;
  }
  return (
    <RepoFrame owner={owner} repo={repo} section="settings">
      <div class="code-settings-layout">
        <nav class="code-submenu code-scroll" aria-label="Settings">
          <ul>
            {PAGES.map(([p, label, icon]) => (
              <li key={p}>
                <a href={`${base}${p ? `/${p}` : ""}`} aria-current={p === (page || "") ? "page" : undefined}>
                  <Icon name={icon} size={16} />
                  <span>{label}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div class="code-settings-page">{body}</div>
      </div>
    </RepoFrame>
  );
}

/** Saves part of the repo's settings and reloads them. */
const saveSettings = (owner, repo, settings, body) =>
  api(repoApi(owner, repo, "settings"), { method: "POST", body }).then(
    () => (toast("Saved."), settings.reload()),
    (e) => toast(e.message, "error"),
  );

/** A setting with on / off. */
function Switch({ label, value, onChange }) {
  return (
    <div class="code-setting">
      <span class="code-setting-label">{label}</span>
      <Toggle label={label} value={value ? "on" : "off"} onChange={(v) => onChange(v === "on")} options={[["on", "On"], ["off", "Off"]]} />
    </div>
  );
}

function needSettings(settings, render) {
  if (settings.error) return <ErrorState error={settings.error} onRetry={settings.reload} what="Settings" />;
  if (!settings.data) return <Loading rows={3} />;
  return render(settings.data.settings);
}

function General({ owner, repo, info, reload }) {
  const [description, setDescription] = useState(info.description || "");
  const [branch, setBranch] = useState(info.head);
  const [busy, setBusy] = useState(false);
  const save = (e) => {
    e.preventDefault();
    setBusy(true);
    api(repoApi(owner, repo, "settings"), { method: "POST", body: { description, defaultBranch: branch } })
      .then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error"))
      .finally(() => setBusy(false));
  };
  return (
    <form class="code-form" onSubmit={save} aria-label="General">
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
      <p class="code-fixed">{info.format === "sha256" ? "SHA-256" : "SHA-1"} · fixed</p>
      <SaveRow busy={busy} />
    </form>
  );
}

/** Who may reach the repo: you (a personal repo), or the people of the organization with their level. */
function Access({ owner, repo, info }) {
  const people = useData(() => api(repoApi(owner, repo, "people")), `${owner}/${repo}:people`);
  const org = info.ownerKind === "org";
  if (people.error) return <ErrorState error={people.error} onRetry={people.reload} what="Access" />;
  if (!people.data) return <Loading rows={3} />;
  return (
    <>
      {org ? (
        <p>
          <Button variant="secondary" href={`/cloud/organizations/${enc(owner)}/access`}>
            Change access
          </Button>
        </p>
      ) : null}
      <List label="People with access">
        {people.data.people.map((p) => (
          <Row key={p.id} mark={<RepoMark name={p.name} />} title={p.name} meta={[p.kind === "agent" ? "agent" : p.account, p.level || null]} />
        ))}
      </List>
    </>
  );
}

function Features({ owner, repo, settings }) {
  return needSettings(settings, (s) => (
    <>
      <Switch label="Issues" value={s.features.issues} onChange={(v) => saveSettings(owner, repo, settings, { features: { issues: v } })} />
      <Switch label="Projects" value={s.features.projects} onChange={(v) => saveSettings(owner, repo, settings, { features: { projects: v } })} />
      <Switch label="Actions" value={s.features.actions} onChange={(v) => saveSettings(owner, repo, settings, { features: { actions: v } })} />
      <Switch label="Wiki" value={s.features.wiki !== false} onChange={(v) => saveSettings(owner, repo, settings, { features: { wiki: v } })} />
      <Switch label="Discussions" value={s.features.discussions !== false} onChange={(v) => saveSettings(owner, repo, settings, { features: { discussions: v } })} />
    </>
  ));
}

function PullRequests({ owner, repo, settings }) {
  return needSettings(settings, (s) => (
    <>
      <Switch label="Merge commit" value={s.merge.merge} onChange={(v) => saveSettings(owner, repo, settings, { merge: { merge: v } })} />
      <Switch label="Squash" value={s.merge.squash} onChange={(v) => saveSettings(owner, repo, settings, { merge: { squash: v } })} />
      <Switch label="Rebase" value={s.merge.rebase} onChange={(v) => saveSettings(owner, repo, settings, { merge: { rebase: v } })} />
      <Switch label="Delete the branch after a merge" value={s.deleteBranchOnMerge} onChange={(v) => saveSettings(owner, repo, settings, { deleteBranchOnMerge: v })} />
    </>
  ));
}

const ruleWords = (r) => [r.pull ? "pull requests only" : null, r.approvals ? `${r.approvals} ${r.approvals === 1 ? "approval" : "approvals"}` : null, r.checks ? "checks pass" : null, r.history ? "no force pushes" : null, r.keep ? "not deleted" : null].filter(Boolean);

/** Protected branches: the rules, each opening on its own page; a new one from here. */
function Branches({ owner, repo, base }) {
  const rules = useData(() => api(repoApi(owner, repo, "protection")), `${owner}/${repo}:protection`);
  if (rules.error) return <ErrorState error={rules.error} onRetry={rules.reload} what="Branch rules" />;
  if (!rules.data) return <Loading rows={2} />;
  return (
    <>
      <p>
        <Button href={`${base}/branches/${enc("+")}`}>Add rule</Button>
      </p>
      {rules.data.rules.length === 0 ? (
        <Empty title="No protected branches" />
      ) : (
        <List label="Branch rules">
          {rules.data.rules.map((r) => (
            <Row key={r.pattern} href={`${base}/branches/${enc(r.pattern)}`} mark={<Icon name="source" size={16} />} title={r.pattern} meta={ruleWords(r)} />
          ))}
        </List>
      )}
    </>
  );
}

/** One branch rule (or a new one, at "+"). */
function BranchRule({ owner, repo, info, base, pattern }) {
  const rules = useData(() => api(repoApi(owner, repo, "protection")), `${owner}/${repo}:protection`);
  const fresh = pattern === "+";
  const [edit, setEdit] = useState(null);
  if (rules.error) return <ErrorState error={rules.error} onRetry={rules.reload} what="The rule" />;
  if (!rules.data) return <Loading rows={3} />;
  const found = rules.data.rules.find((r) => r.pattern === pattern);
  if (!fresh && !found) return <Empty title="There is no such rule" action={{ label: "Branches", href: `${base}/branches` }} />;
  const r = edit || (fresh ? { pattern: info.head, pull: true, approvals: 0, checks: false, history: true, keep: true } : { ...found });
  const set = (k, v) => setEdit({ ...r, [k]: v });
  const save = (e) => {
    e.preventDefault();
    api(repoApi(owner, repo, "protection"), { method: "POST", body: { ...r, approvals: Number(r.approvals) } }).then(
      () => (toast("Saved."), navigate(`${base}/branches`)),
      (err) => toast(err.message, "error"),
    );
  };
  const remove = () => api(`${repoApi(owner, repo, "protection")}?pattern=${enc(pattern)}`, { method: "DELETE" }).then(() => navigate(`${base}/branches`), (err) => toast(err.message, "error"));
  const check = (key, label) => (
    <label class="code-check">
      <input type="checkbox" checked={r[key]} onChange={(e) => set(key, e.currentTarget.checked)} /> {label}
    </label>
  );
  return (
    <form class="code-form" onSubmit={save}>
      <Field label="Branch or pattern" id="br-pattern">
        <input id="br-pattern" class="code-input code-mono" value={r.pattern} onInput={(e) => set("pattern", e.currentTarget.value.trim())} maxLength={200} placeholder="release/*" disabled={!fresh} />
      </Field>
      <fieldset class="code-checks">
        {check("pull", "Pull requests only")}
        {check("checks", "Checks must pass")}
        {check("history", "No force pushes")}
        {check("keep", "Cannot be deleted")}
      </fieldset>
      <Field label="Approvals" id="br-approvals">
        <input id="br-approvals" class="code-input" type="number" min="0" max="10" value={r.approvals} onInput={(e) => set("approvals", e.currentTarget.value)} />
      </Field>
      <div class="code-form-actions">
        <Button type="submit" disabled={!r.pattern}>
          Save
        </Button>
        {!fresh ? (
          <Button variant="secondary" onClick={remove}>
            Delete rule
          </Button>
        ) : null}
      </div>
    </form>
  );
}

const rulesetWords = (r) =>
  [
    r.enforcement === "disabled" ? "disabled" : null,
    r.target === "tag" ? "tags" : "branches",
    r.patterns.join(", "),
    ...(r.target === "branch" ? ruleWords(r.rules) : [r.rules.keep ? "not deleted" : null, r.rules.history ? "not moved" : null]),
    r.rules.create ? "admins create" : null,
  ].filter(Boolean);

/** Rulesets: named rules over branch or tag patterns, each active or disabled; each opens on its own page. */
function Rules({ owner, repo, base }) {
  const list = useData(() => api(repoApi(owner, repo, "rulesets")), `${owner}/${repo}:rulesets`);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Rulesets" />;
  if (!list.data) return <Loading rows={2} />;
  return (
    <>
      <p>
        <Button href={`${base}/rules/new`}>New ruleset</Button>
      </p>
      {!list.data.rulesets.length ? (
        <Empty title="No rulesets" />
      ) : (
        <List label="Rulesets">
          {list.data.rulesets.map((r) => (
            <Row key={r.id} href={`${base}/rules/${r.id}`} mark={<Icon name={r.target === "tag" ? "bookmark" : "source"} size={16} />} title={r.name} meta={rulesetWords(r)} />
          ))}
        </List>
      )}
    </>
  );
}

/** One ruleset, or a new one. */
function Ruleset({ owner, repo, base, id }) {
  const one = useData(() => (id ? api(`${repoApi(owner, repo, "rulesets")}/${id}`) : Promise.resolve({ ruleset: null })), `${owner}/${repo}:ruleset:${id}`);
  const [edit, setEdit] = useState(null);
  if (one.error) return one.error.status === 404 ? <Empty title="There is no such ruleset" action={{ label: "Rules", href: `${base}/rules` }} /> : <ErrorState error={one.error} onRetry={one.reload} what="The ruleset" />;
  if (!one.data) return <Loading rows={3} />;
  const start = one.data.ruleset ? { ...one.data.ruleset, patterns: one.data.ruleset.patterns.join("\n") } : { name: "", target: "branch", patterns: "", enforcement: "active", rules: { pull: true, approvals: 0, checks: false, history: true, keep: true, create: false } };
  const r = edit || start;
  const set = (k, v) => setEdit({ ...r, [k]: v });
  const rule = (k, v) => setEdit({ ...r, rules: { ...r.rules, [k]: v } });
  const save = (e) => {
    e.preventDefault();
    const body = { ...r, patterns: r.patterns.split(/[\n,]/).map((p) => p.trim()).filter(Boolean), rules: { ...r.rules, approvals: Number(r.rules.approvals) || 0 } };
    api(`${repoApi(owner, repo, "rulesets")}${id ? `/${id}` : ""}`, { method: "POST", body }).then(
      () => (toast("Saved."), navigate(`${base}/rules`)),
      (err) => toast(err.message, "error"),
    );
  };
  const remove = () => api(`${repoApi(owner, repo, "rulesets")}/${id}`, { method: "DELETE" }).then(() => (toast("Deleted."), navigate(`${base}/rules`)), (err) => toast(err.message, "error"));
  const check = (key, label) => (
    <label class="code-check">
      <input type="checkbox" checked={r.rules[key]} onChange={(e) => rule(key, e.currentTarget.checked)} /> {label}
    </label>
  );
  const branch = r.target === "branch";
  return (
    <form class="code-form" onSubmit={save}>
      <Field label="Name" id="rs-name">
        <input id="rs-name" class="code-input" value={r.name} onInput={(e) => set("name", e.currentTarget.value)} maxLength={100} />
      </Field>
      <Field label="For" id="rs-target">
        <Select id="rs-target" class="code-select" value={r.target} onChange={(e) => set("target", e.currentTarget.value)}>
          <option value="branch">Branches</option>
          <option value="tag">Tags</option>
        </Select>
      </Field>
      <Field label="Names or patterns" id="rs-patterns">
        <textarea id="rs-patterns" class="code-input code-textarea code-mono" rows={3} value={r.patterns} onInput={(e) => set("patterns", e.currentTarget.value)} placeholder={branch ? "release/*" : "v*"} />
      </Field>
      <fieldset class="code-checks">
        {branch ? check("pull", "Pull requests only") : null}
        {branch ? check("checks", "Checks must pass") : null}
        {check("history", branch ? "No force pushes" : "Cannot be moved")}
        {check("keep", "Cannot be deleted")}
        {check("create", "Only admins create")}
      </fieldset>
      {branch ? (
        <Field label="Approvals" id="rs-approvals">
          <input id="rs-approvals" class="code-input" type="number" min="0" max="10" value={r.rules.approvals} onInput={(e) => rule("approvals", e.currentTarget.value)} />
        </Field>
      ) : null}
      <label class="code-check">
        <input type="checkbox" checked={r.enforcement === "active"} onChange={(e) => set("enforcement", e.currentTarget.checked ? "active" : "disabled")} /> Active
      </label>
      <div class="code-form-actions">
        <Button type="submit" disabled={!r.name.trim() || !r.patterns.trim()}>
          Save
        </Button>
        {id ? (
          <Button variant="secondary" onClick={remove}>
            Delete ruleset
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function Actions({ owner, repo, settings }) {
  const flows = useData(() => api(`${repoApi(owner, repo, "actions")}?limit=1`), `${owner}/${repo}:actions:wf`);
  const [minutes, setMinutes] = useState(null);
  return needSettings(settings, (s) => {
    const a = s.actions;
    const listed = new Set(a.workflows);
    const toggle = (file, on) => saveSettings(owner, repo, settings, { actions: { workflows: on ? [...listed, file] : [...listed].filter((x) => x !== file) } });
    const m = minutes ?? String(a.monthMinutes);
    return (
      <>
        <Switch label="Actions" value={a.enabled} onChange={(v) => saveSettings(owner, repo, settings, { actions: { enabled: v } })} />
        <div class="code-setting">
          <span class="code-setting-label">Workflows that run</span>
          <Toggle label="Workflows that run" value={a.allowed} onChange={(v) => saveSettings(owner, repo, settings, { actions: { allowed: v } })} options={[["all", "All"], ["listed", "Only these"]]} />
        </div>
        {a.allowed === "listed" ? (
          flows.data ? (
            <fieldset class="code-checks">
              {flows.data.workflows.map((w) => (
                <label class="code-check" key={w.file}>
                  <input type="checkbox" checked={listed.has(w.file)} onChange={(e) => toggle(w.file, e.currentTarget.checked)} /> {w.name} <span class="code-mono">{w.file}</span>
                </label>
              ))}
              {!flows.data.workflows.length ? <p class="code-state-text">No workflows</p> : null}
            </fieldset>
          ) : (
            <Loading rows={2} />
          )
        ) : null}
        <form
          class="code-setting"
          onSubmit={(e) => {
            e.preventDefault();
            saveSettings(owner, repo, settings, { actions: { monthMinutes: Math.max(0, Math.round(Number(m) || 0)) } }).then(() => setMinutes(null));
          }}
        >
          <label class="code-setting-label" for="ra-min">
            Minutes a month (0: no limit)
          </label>
          <span class="code-actions">
            <input id="ra-min" class="code-input code-input--short" type="number" min="0" max="100000" value={m} onInput={(e) => setMinutes(e.currentTarget.value)} />
            <Button type="submit" variant="secondary">
              Save
            </Button>
          </span>
        </form>
      </>
    );
  });
}

/** What agents may do here: the organization's rules, and the agents in this repo. */
function Agents({ owner, repo, info }) {
  const d = useData(() => api(repoApi(owner, repo, "agents")), `${owner}/${repo}:agents`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Agents" />;
  if (!d.data) return <Loading rows={2} />;
  const LEVEL = { none: "No access", read: "Read", write: "Write own branches", admin: "Write and run" };
  return (
    <>
      <Facts items={[["Agents", d.data.allowed ? "Allowed" : "Not allowed"], ["At most", LEVEL[d.data.cap] || d.data.cap], ["In this repo", d.data.agents.length]]} />
      <p class="code-actions">
        <Button variant="secondary" href={repoPath(owner, repo, "agents")}>
          Agents
        </Button>
        {info.ownerKind === "org" ? (
          <Button variant="secondary" href={`/cloud/organizations/${enc(owner)}/agents`}>
            Organization agent settings
          </Button>
        ) : null}
      </p>
    </>
  );
}

function SecretScanning({ owner, repo, settings }) {
  return needSettings(settings, (s) => (
    <>
      <Switch label="Scan pushes for secrets" value={s.security.secretScanning} onChange={(v) => saveSettings(owner, repo, settings, { security: { secretScanning: v } })} />
      <p>
        <Button variant="secondary" href={`${repoPath(owner, repo, "security")}/secrets`}>
          Secrets found
        </Button>
      </p>
    </>
  ));
}

function DependencyAudit({ owner, repo, settings }) {
  return needSettings(settings, (s) => (
    <>
      <Switch label="Audit lockfiles on push" value={s.security.dependencyAudit} onChange={(v) => saveSettings(owner, repo, settings, { security: { dependencyAudit: v } })} />
      <p class="code-actions">
        <Button variant="secondary" href={`${repoPath(owner, repo, "security")}/dependencies`}>
          Advisories
        </Button>
        <Button variant="secondary" href={`${repoPath(owner, repo, "security")}/history`}>
          Audit history
        </Button>
      </p>
    </>
  ));
}

const DEFAULT_LABELS = [
  ["bug", "Something does not work"],
  ["documentation", "Docs"],
  ["enhancement", "New or better"],
  ["question", "Needs an answer"],
  ["good first issue", "A good start"],
];

/** The repo's labels, and the usual set added in one go. */
function Labels({ owner, repo }) {
  const labels = useData(() => api(repoApi(owner, repo, "labels")), `${owner}/${repo}:labels-page`);
  const [busy, setBusy] = useState(false);
  if (labels.error) return <ErrorState error={labels.error} onRetry={labels.reload} what="Labels" />;
  if (!labels.data) return <Loading rows={3} />;
  const have = new Set(labels.data.labels.map((l) => l.name.toLowerCase()));
  const missing = DEFAULT_LABELS.filter(([n]) => !have.has(n));
  const addDefaults = async () => {
    setBusy(true);
    try {
      for (const [name, description] of missing) await api(repoApi(owner, repo, "labels"), { method: "POST", body: { name, description } });
      toast(`Added ${missing.length}.`);
      labels.reload();
    } catch (e) {
      toast(e.message, "error");
    }
    setBusy(false);
  };
  return (
    <>
      <p class="code-actions">
        <Button variant="secondary" href={`${repoPath(owner, repo, "issues")}/labels`}>
          Edit labels
        </Button>
        {missing.length ? (
          <Button disabled={busy} onClick={addDefaults}>
            Add the usual {missing.length}
          </Button>
        ) : null}
      </p>
      {labels.data.labels.length ? (
        <List label="Labels">
          {labels.data.labels.map((l) => (
            <Row key={l.name} href={`${repoPath(owner, repo, "issues")}/labels/${enc(l.name)}`} mark={<span class="badge code-label">{l.name}</span>} title={l.description || ""} end={`${l.open} open`} />
          ))}
        </List>
      ) : (
        <Empty title="No labels" />
      )}
    </>
  );
}

function IssueTemplates({ owner, repo }) {
  return (
    <p class="code-actions">
      <Button href={`${repoPath(owner, repo, "issues")}/templates`}>Issue templates</Button>
    </p>
  );
}

/** Your own inbox for this repo: on, or muted (a Code settings rule). */
function Notifications({ owner, repo }) {
  const v = usePrefs();
  if (!v) return <Loading rows={2} />;
  const muted = v.prefs.rules.some((r) => r.owner.toLowerCase() === owner.toLowerCase() && r.repo.toLowerCase() === repo.toLowerCase());
  const set = (on) =>
    savePrefs({ prefs: { rules: on ? v.prefs.rules.filter((r) => !(r.owner.toLowerCase() === owner.toLowerCase() && r.repo.toLowerCase() === repo.toLowerCase())) : [...v.prefs.rules, { owner, repo, action: "mute" }] } }).catch((e) => toast(e.message, "error"));
  return (
    <>
      <Switch label="This repo in your inbox" value={!muted} onChange={set} />
      <p>
        <Button variant="secondary" href="/cloud/settings/notifications">
          What reaches your inbox
        </Button>
      </p>
    </>
  );
}

/** What reaches this repo from outside: agents, git with tokens, KS_Cloud. */
function Integrations({ owner, repo }) {
  const d = useData(() => api(repoApi(owner, repo, "agents")), `${owner}/${repo}:agents`);
  return (
    <>
      <List label="Integrations">
        <Row href={repoPath(owner, repo, "agents")} mark={<Icon name="plugins" size={16} />} title="Agents" meta={[d.data ? `${d.data.agents.length} in this repo` : null]} />
        <Row href="/cloud/settings/tokens" mark={<Icon name="key" size={16} />} title="Git tokens" meta={["clone and push"]} />
        <Row href={`${repoPath(owner, repo, "code")}/clone`} mark={<Icon name="download" size={16} />} title="Clone" />
        <Row href="/cloud/settings/applications" mark={<Icon name="link" size={16} />} title="Applications" />
      </List>
    </>
  );
}

function Visibility() {
  return (
    <div class="code-setting">
      <span class="code-setting-label">Visibility</span>
      <span class="badge">Private</span>
    </div>
  );
}

/** Rename or transfer: the same move, to a new name or another owner; the old address keeps leading here. */
function Move({ me, owner, repo, refreshMe, transfer }) {
  const [toOwner, setToOwner] = useState(owner);
  const [toName, setToName] = useState(repo);
  const isOrg = me.owners.find((o) => o.name.toLowerCase() === owner.toLowerCase())?.kind === "org";
  const targets = isOrg ? [owner, me.accountId] : me.owners.filter((o) => o.mayCreate).map((o) => o.name);
  const move = (e) => {
    e.preventDefault();
    api(repoApi(owner, repo, "move"), { method: "POST", body: { toOwner, toName } }).then(
      (r) => (toast(`Moved to ${r.owner}/${r.name}.`), refreshMe(), navigate(repoPath(r.owner, r.name))),
      (err) => toast(err.message, "error"),
    );
  };
  return (
    <form class="code-form" onSubmit={move}>
      {transfer ? (
        <Field label="New owner" id="rm-owner">
          <Select id="rm-owner" class="code-select" value={toOwner} onChange={(e) => setToOwner(e.currentTarget.value)}>
            {[...new Set(targets)].filter(Boolean).map((o) => (
              <option value={o} key={o}>
                {o}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <Field label="New name" id="rm-name">
          <input id="rm-name" class="code-input" value={toName} onInput={(e) => setToName(e.currentTarget.value.trim())} maxLength={100} />
        </Field>
      )}
      <p class="code-mono">
        {owner}/{repo} → {toOwner}/{toName}
      </p>
      <div class="code-form-actions">
        <Button type="submit" disabled={toOwner === owner && toName === repo}>
          {transfer ? "Transfer" : "Rename"}
        </Button>
      </div>
    </form>
  );
}

function Danger({ owner, repo, info, reload }) {
  const [asking, setAsking] = useState(false);
  const archived = Boolean(info.settings?.archived);
  const archive = () =>
    api(repoApi(owner, repo, "settings"), { method: "POST", body: { archived: !archived } }).then(
      () => (toast(archived ? "Unarchived." : "Archived."), reload()),
      (e) => toast(e.message, "error"),
    );
  const [typed, setTyped] = useState("");
  const remove = () => api(repoApi(owner, repo), { method: "DELETE" }).then(() => (toast(`${repo} is in Deleted for 14 days.`), navigate(`/cloud/${enc(owner)}`)), (err) => toast(err.message, "error"));
  return (
    <>
      <div class="callout code-danger">
        <p class="code-state-title">{archived ? "Unarchive" : "Archive"}</p>
        <p class="code-state-text">{archived ? "It takes changes again." : "Read only: no pushes, issues, runs or other changes until unarchived."}</p>
        <Button variant="secondary" onClick={archive}>
          {archived ? `Unarchive ${repo}` : `Archive ${repo}`}
        </Button>
      </div>
      <div class="callout code-danger">
        <p class="code-state-title">Delete</p>
        <p class="code-state-text">Kept in Deleted for 14 days, then erased.</p>
        <Button variant="secondary" onClick={() => setAsking(true)}>
          Delete {repo}
        </Button>
      </div>
      {asking ? (
        <Dialog
          title={`Delete ${owner}/${repo}?`}
          onClose={() => setAsking(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setAsking(false)}>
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
    </>
  );
}

/** Actions secrets: names only, the encryption the repo picked (AES-256-GCM preset), add or replace, remove. */
function Secrets({ owner, repo }) {
  const list = useData(() => api(repoApi(owner, repo, "secrets")), `${owner}/${repo}:secrets`);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const fail = (e) => toast(e.message, "error");
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Secrets" />;
  if (!list.data) return <Loading rows={3} />;
  const d = list.data;
  const save = (e) => {
    e.preventDefault();
    setBusy(true);
    api(repoApi(owner, repo, "secrets"), { method: "POST", body: { name: name.trim(), value } })
      .then(() => (toast(`Saved ${name.trim()}.`), setName(""), setValue(""), list.reload()), fail)
      .finally(() => setBusy(false));
  };
  const setAlg = (algorithm) => api(repoApi(owner, repo, "secrets/algorithm"), { method: "POST", body: { algorithm } }).then(() => (toast("Sealed again."), list.reload()), fail);
  const remove = (n) => api(`${repoApi(owner, repo, "secrets")}?name=${encodeURIComponent(n)}`, { method: "DELETE" }).then(() => list.reload(), fail);
  return (
    <>
      <div class="code-setting">
        <span class="code-setting-label">Encryption</span>
        <Toggle label="Encryption" value={d.algorithm} onChange={setAlg} options={d.algorithms.map((a) => [a.id, a.label])} />
      </div>
      <form class="code-form" onSubmit={save} aria-label="Add a secret">
        <Field label="Name" id="sc-name">
          <input id="sc-name" class="code-input code-mono" value={name} onInput={(e) => setName(e.currentTarget.value.toUpperCase())} maxLength={64} placeholder="NPM_TOKEN" autoComplete="off" spellcheck={false} />
        </Field>
        <Field label="Value" id="sc-value">
          <textarea id="sc-value" class="code-input code-textarea code-mono" rows={3} value={value} onInput={(e) => setValue(e.currentTarget.value)} autoComplete="off" spellcheck={false} />
        </Field>
        <div class="code-form-actions">
          <Button type="submit" disabled={busy || !name.trim() || !value}>
            Save secret
          </Button>
        </div>
      </form>
      {d.secrets.length ? (
        <List label="Secrets">
          {d.secrets.map((x) => (
            <Row
              key={x.name}
              mark={<Icon name="lock" size={16} />}
              title={x.name}
              meta={[d.algorithms.find((a) => a.id === x.alg)?.label || x.alg, x.updated_by ? `by ${x.updated_by}` : null]}
              end={
                <button type="button" class="code-iconbtn" aria-label={`Remove ${x.name}`} title="Remove" onClick={() => remove(x.name)}>
                  <Icon name="delete" />
                </button>
              }
            />
          ))}
        </List>
      ) : (
        <Empty title="No secrets" />
      )}
    </>
  );
}

/** Environments: where workflows run (environment: <name> in the file), each with its branches, approval and own secrets. */
function Environments({ owner, repo, base }) {
  const list = useData(() => api(repoApi(owner, repo, "environments")), `${owner}/${repo}:environments`);
  const [name, setName] = useState("");
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Environments" />;
  if (!list.data) return <Loading rows={2} />;
  const create = (e) => {
    e.preventDefault();
    api(repoApi(owner, repo, "environments"), { method: "POST", body: { name: name.trim() } }).then(
      (r) => navigate(`${base}/environments/${enc(r.environment.name)}`),
      (err) => toast(err.message, "error"),
    );
  };
  return (
    <>
      <form class="code-filter" onSubmit={create} aria-label="New environment">
        <input class="code-input code-mono" value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="production" aria-label="Environment name" maxLength={50} autoComplete="off" spellcheck={false} />
        <Button type="submit" disabled={!name.trim()}>
          New environment
        </Button>
      </form>
      {!list.data.environments.length ? (
        <Empty title="No environments" />
      ) : (
        <List label="Environments">
          {list.data.environments.map((x) => (
            <Row
              key={x.name}
              href={`${base}/environments/${enc(x.name)}`}
              mark={<Icon name="web" size={16} />}
              title={x.name}
              meta={[x.branches.length ? x.branches.join(", ") : "any branch", x.approval ? "approval" : null, `${x.secrets.length} ${x.secrets.length === 1 ? "secret" : "secrets"}`]}
            />
          ))}
        </List>
      )}
    </>
  );
}

function Environment({ owner, repo, base, name }) {
  const one = useData(() => api(repoApi(owner, repo, `environments/${enc(name)}`)), `${owner}/${repo}:env:${name}`);
  const [edit, setEdit] = useState(null);
  const [secret, setSecret] = useState("");
  const [value, setValue] = useState("");
  const fail = (e) => toast(e.message, "error");
  if (one.error) return one.error.status === 404 ? <Empty title="There is no such environment" action={{ label: "Environments", href: `${base}/environments` }} /> : <ErrorState error={one.error} onRetry={one.reload} what="The environment" />;
  if (!one.data) return <Loading rows={3} />;
  const e = one.data.environment;
  const f = edit || { branches: e.branches.join("\n"), approval: e.approval };
  const url = repoApi(owner, repo, `environments/${enc(name)}`);
  const save = (ev) => {
    ev.preventDefault();
    api(url, { method: "POST", body: { branches: f.branches.split(/[\n,]/).map((b) => b.trim()).filter(Boolean), approval: f.approval } }).then(() => (toast("Saved."), setEdit(null), one.reload()), fail);
  };
  const addSecret = (ev) => {
    ev.preventDefault();
    api(`${url}/secrets`, { method: "POST", body: { name: secret.trim(), value } }).then(() => (toast(`Saved ${secret.trim()}.`), setSecret(""), setValue(""), one.reload()), fail);
  };
  return (
    <>
      <h2 class="code-section-title code-mono">{e.name}</h2>
      <form class="code-form" onSubmit={save}>
        <Field label="Branches" id="env-branches">
          <textarea id="env-branches" class="code-input code-textarea code-mono" rows={3} value={f.branches} onInput={(ev) => setEdit({ ...f, branches: ev.currentTarget.value })} placeholder="Any branch" />
        </Field>
        <label class="code-check">
          <input type="checkbox" checked={f.approval} onChange={(ev) => setEdit({ ...f, approval: ev.currentTarget.checked })} /> Runs wait for approval
        </label>
        <SaveRow />
      </form>
      <section class="code-section" aria-label="Environment secrets">
        <h2 class="code-section-title">Secrets</h2>
        <form class="code-form" onSubmit={addSecret} aria-label="Add a secret">
          <Field label="Name" id="env-sc-name">
            <input id="env-sc-name" class="code-input code-mono" value={secret} onInput={(ev) => setSecret(ev.currentTarget.value.toUpperCase())} maxLength={64} placeholder="DEPLOY_KEY" autoComplete="off" spellcheck={false} />
          </Field>
          <Field label="Value" id="env-sc-value">
            <textarea id="env-sc-value" class="code-input code-textarea code-mono" rows={3} value={value} onInput={(ev) => setValue(ev.currentTarget.value)} autoComplete="off" spellcheck={false} />
          </Field>
          <div class="code-form-actions">
            <Button type="submit" disabled={!secret.trim() || !value}>
              Save secret
            </Button>
          </div>
        </form>
        {e.secrets.length ? (
          <List label={`${e.name} secrets`}>
            {e.secrets.map((x) => (
              <Row
                key={x.name}
                mark={<Icon name="lock" size={16} />}
                title={x.name}
                meta={[x.updated_by ? `by ${x.updated_by}` : null]}
                end={
                  <button type="button" class="code-iconbtn" aria-label={`Remove ${x.name}`} title="Remove" onClick={() => api(`${url}/secrets/${encodeURIComponent(x.name)}`, { method: "DELETE" }).then(() => one.reload(), fail)}>
                    <Icon name="delete" />
                  </button>
                }
              />
            ))}
          </List>
        ) : (
          <Empty title="No secrets" />
        )}
      </section>
      <p>
        <Button variant="secondary" onClick={() => api(url, { method: "DELETE" }).then(() => (toast("Deleted."), navigate(`${base}/environments`)), fail)}>
          Delete environment
        </Button>
      </p>
    </>
  );
}

const EVENT_WORDS = { push: "Pushes", issues: "Issues", pull_request: "Pull requests", release: "Releases", workflow_run: "Runs" };

function Webhooks({ owner, repo, base }) {
  const list = useData(() => api(repoApi(owner, repo, "hooks")), `${owner}/${repo}:hooks`);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Webhooks" />;
  if (!list.data) return <Loading rows={3} />;
  return (
    <>
      <p>
        <Button href={`${base}/webhooks/new`}>Add webhook</Button>
      </p>
      {list.data.hooks.length ? (
        <List label="Webhooks">
          {list.data.hooks.map((h) => (
            <Row
              key={h.id}
              href={`${base}/webhooks/${h.id}`}
              mark={<StatusMark status={!h.active ? "closed" : h.last_status === "ok" ? "passed" : h.last_status ? "failed" : "open"} />}
              title={h.url}
              meta={[h.events.map((e) => EVENT_WORDS[e] || e).join(", "), h.active ? null : "off", h.failures ? `${h.failures} failed` : null]}
            />
          ))}
        </List>
      ) : (
        <Empty title="No webhooks" />
      )}
    </>
  );
}

function EventChecks({ events, value, onChange }) {
  return (
    <fieldset class="code-checks">
      <legend class="code-field-label">Events</legend>
      {events.map((e) => (
        <label class="code-check" key={e}>
          <input type="checkbox" checked={value.includes(e)} onChange={(ev) => onChange(ev.currentTarget.checked ? [...value, e] : value.filter((x) => x !== e))} /> {EVENT_WORDS[e] || e}
        </label>
      ))}
    </fieldset>
  );
}

/** A new webhook; its secret is shown once, here. */
function NewWebhook({ owner, repo, base }) {
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState(["push"]);
  const [made, setMade] = useState(null);
  const save = (e) => {
    e.preventDefault();
    api(repoApi(owner, repo, "hooks"), { method: "POST", body: { url: url.trim(), events } }).then(setMade, (err) => toast(err.message, "error"));
  };
  if (made)
    return (
      <>
        <Black label="Signing secret">{made.secret}</Black>
        <p class="code-mono">x-ks-signature: sha256=HMAC(secret, body)</p>
        <p class="code-actions">
          <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(made.secret).then(() => toast("Copied."))}>
            Copy
          </Button>
          <Button href={`${base}/webhooks/${made.id}`}>Done</Button>
        </p>
      </>
    );
  return (
    <form class="code-form" onSubmit={save}>
      <Field label="Address" id="wh-url">
        <input id="wh-url" class="code-input code-mono" value={url} onInput={(e) => setUrl(e.currentTarget.value)} placeholder="https://example.com/hook" autoComplete="off" spellcheck={false} />
      </Field>
      <EventChecks events={Object.keys(EVENT_WORDS)} value={events} onChange={setEvents} />
      <div class="code-form-actions">
        <Button type="submit" disabled={!url.trim().startsWith("https://") || !events.length}>
          Add webhook
        </Button>
      </div>
    </form>
  );
}

/** One webhook: on or off, its events, a ping, and its recent deliveries. */
function Webhook({ owner, repo, base, id }) {
  const hook = useData(() => api(repoApi(owner, repo, `hooks/${id}`)), `${owner}/${repo}:hook:${id}`);
  const log = useData(() => api(repoApi(owner, repo, `hooks/${id}/deliveries`)), `${owner}/${repo}:hook:${id}:log`);
  const [open, setOpen] = useState(null);
  const fail = (e) => toast(e.message, "error");
  if (hook.error) return hook.error.status === 404 ? <NotFound /> : <ErrorState error={hook.error} onRetry={hook.reload} what="This webhook" />;
  if (!hook.data) return <Loading rows={3} />;
  const h = hook.data;
  const set = (body) => api(repoApi(owner, repo, `hooks/${id}`), { method: "POST", body }).then(() => hook.reload(), fail);
  const ping = () => api(repoApi(owner, repo, `hooks/${id}/ping`), { method: "POST", body: {} }).then((r) => (toast(r.delivery.status === "ok" ? `Answered ${r.delivery.code}.` : r.delivery.response, r.delivery.status === "ok" ? "ok" : "error"), hook.reload(), log.reload()), fail);
  const remove = () => api(repoApi(owner, repo, `hooks/${id}`), { method: "DELETE" }).then(() => navigate(`${base}/webhooks`), fail);
  return (
    <>
      <p class="code-mono">{h.url}</p>
      <Switch label="Deliveries" value={h.active} onChange={(v) => set({ active: v })} />
      <EventChecks events={Object.keys(EVENT_WORDS)} value={h.events} onChange={(events) => events.length && set({ events })} />
      <p class="code-actions">
        <Button variant="secondary" onClick={ping}>
          Send a ping
        </Button>
        <Button variant="secondary" onClick={remove}>
          Delete
        </Button>
      </p>
      <section class="code-section" aria-label="Deliveries">
        <h2 class="code-section-title">Deliveries</h2>
        {!log.data ? (
          <Loading rows={3} />
        ) : !log.data.deliveries.length ? (
          <Empty title="None yet" />
        ) : (
          <List label="Deliveries">
            {log.data.deliveries.map((d) => (
              <Row
                key={d.id}
                mark={<StatusMark status={d.status === "ok" ? "passed" : d.status === "skipped" ? "draft" : "failed"} />}
                title={d.event}
                meta={[d.status, d.code ? String(d.code) : null, `${d.ms} ms`]}
                end={
                  <button type="button" class="code-linkbtn" onClick={() => setOpen(open === d.id ? null : d.id)}>
                    {open === d.id ? "Hide" : "Show"}
                  </button>
                }
              />
            ))}
          </List>
        )}
        {open && log.data ? (
          <>
            <Black label="Sent">{log.data.deliveries.find((d) => d.id === open)?.request || ""}</Black>
            <Black label="Answer">{log.data.deliveries.find((d) => d.id === open)?.response || ""}</Black>
          </>
        ) : null}
      </section>
    </>
  );
}

const PAGE_VIEWS = {
  "": General,
  access: Access,
  features: Features,
  "pull-requests": PullRequests,
  branches: Branches,
  rules: Rules,
  actions: Actions,
  secrets: Secrets,
  environments: Environments,
  "deploy-keys": ({ owner, repo }) => <KeyList api={repoApi(owner, repo, "deploy-keys")} label="Deploy keys" withWrite />,
  webhooks: Webhooks,
  agents: Agents,
  "secret-scanning": SecretScanning,
  "dependency-audit": DependencyAudit,
  labels: Labels,
  "issue-templates": IssueTemplates,
  notifications: Notifications,
  integrations: Integrations,
  visibility: Visibility,
  rename: Move,
  transfer: (p) => <Move {...p} transfer />,
  danger: Danger,
};
