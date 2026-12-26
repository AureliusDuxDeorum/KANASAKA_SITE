/**
 * Code settings, Code's own and separate from the site's Account Settings (plan docs/plans/2026-12-23-code-redesign.md, Phase R2): profile,
 * appearance, accessibility, what reaches the inbox, git tokens, agents, organizations, runner time, storage, logs, signed-in apps.
 */
import { useState } from "preact/hooks";
import { ago, api, bytes, enc, repoApi, repoPath } from "../lib.js";
import { savePrefs, usePrefs } from "../prefs.js";
import { session } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, Facts, List, Loading, RepoMark, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { Field, SectionFrame, useData } from "./common.jsx";
import { allRepos } from "./home.jsx";

export const SETTINGS_SECTIONS = [
  ["profile", "Profile", "account"],
  ["appearance", "Appearance", "image"],
  ["accessibility", "Accessibility", "verify"],
  ["notifications", "Notifications", "inbox"],
  ["rules", "Inbox rules", "filter"],
  ["tokens", "Git tokens", "key"],
  ["ssh-keys", "SSH keys", "ssh"],
  ["gpg-keys", "GPG keys", "keyCert"],
  ["model-keys", "Model keys", "key"],
  ["connections", "Agents & connections", "plugins"],
  ["agent-log", "Agent activity", "timeline"],
  ["organizations", "Organizations", "repo"],
  ["invitations", "Invitations", "send"],
  ["runners", "Runner usage", "usage"],
  ["storage", "Storage", "database"],
  ["security-log", "Security log", "audit"],
  ["sessions", "Sessions", "lock"],
  ["applications", "Applications", "link"],
  ["danger", "Danger zone", "delete"],
];

export function CodeSettings({ me, section, refreshMe }) {
  const s = SETTINGS_SECTIONS.some((x) => x[0] === section) ? section : "profile";
  const props = { me, refreshMe };
  const Page = PAGES[s];
  return (
    <SectionFrame title="KS_Cloud settings" subtitle={me.accountId || me.email} sections={SETTINGS_SECTIONS} current={s} base="/cloud/settings">
      <Page {...props} />
    </SectionFrame>
  );
}

const fail = (e) => toast(e.message, "error");

/** One setting: its name and a row of choices, saved as soon as one is picked. */
function Choice({ label, name, options }) {
  const v = usePrefs();
  if (!v) return <Loading rows={1} />;
  return (
    <div class="code-setting">
      <span class="code-setting-label">{label}</span>
      <Toggle label={label} value={v.prefs[name]} onChange={(x) => savePrefs({ prefs: { [name]: x } }).catch(fail)} options={options} />
    </div>
  );
}

function Profile({ me }) {
  const v = usePrefs();
  const s = session();
  const [bio, setBio] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!v) return <Loading rows={3} />;
  const text = bio === null ? v.bio : bio;
  const save = (e) => {
    e.preventDefault();
    setBusy(true);
    savePrefs({ bio: text })
      .then(() => (toast("Saved."), setBio(null)), fail)
      .finally(() => setBusy(false));
  };
  return (
    <>
      <div class="code-profile">
        <span class="code-avatar code-avatar--large" aria-hidden="true">
          {s.hasAvatar && s.avatarUrl ? <img src={s.avatarUrl} alt="" /> : s.initials || "KS"}
        </span>
        <div>
          <p class="code-profile-name">{s.displayName || me.accountId || me.email}</p>
          <p class="code-mono">{me.accountId ? `kanasaka.com/code/${me.accountId}` : "No account id yet"}</p>
        </div>
        <Button variant="secondary" href="/account/settings/">
          Name and picture
        </Button>
      </div>
      <form class="code-form" onSubmit={save}>
        <Field label="Bio" id="cs-bio" hint={`${text.length} / 160`}>
          <textarea id="cs-bio" class="code-input code-textarea" rows={3} maxLength={160} value={text} onInput={(e) => setBio(e.currentTarget.value)} />
        </Field>
        <div class="code-form-actions">
          <Button type="submit" disabled={busy || text === v.bio}>
            {busy ? "Saving" : "Save"}
          </Button>
        </div>
      </form>
    </>
  );
}

function Appearance() {
  return (
    <>
      <Choice label="Theme" name="theme" options={[["site", "As the site"], ["light", "Light"], ["dark", "Dark"]]} />
      <Choice label="Density" name="density" options={[["comfortable", "Comfortable"], ["compact", "Compact"]]} />
      <Choice label="Diffs" name="diff" options={[["auto", "By width"], ["unified", "Unified"], ["split", "Side by side"]]} />
      <Choice label="Tab size" name="tabSize" options={[[2, "2"], [4, "4"], [8, "8"]]} />
      <Choice label="Code font" name="codeFont" options={[["mono", "Share Tech Mono"], ["system", "System mono"]]} />
      <Black label="Preview">{"function hello(name) {\n\tif (!name) return;\n\treturn `Hello, ${name}`;\n}"}</Black>
    </>
  );
}

function Accessibility() {
  return (
    <>
      <Choice label="Motion" name="motion" options={[["site", "As the site"], ["full", "Full"], ["reduced", "Reduced"], ["off", "Off"]]} />
      <Choice label="Focus outlines" name="focus" options={[["keyboard", "Keyboard"], ["always", "Always"]]} />
    </>
  );
}

const REASONS = [
  ["assigned", "Assigned to you"],
  ["mentioned", "Mentions"],
  ["author", "Your issues and pull requests"],
  ["comment", "Comments"],
  ["review", "Review requests"],
  ["state", "Opened, closed, merged"],
  ["run", "Runs"],
  ["agent", "Agents"],
  ["watching", "Watched repos"],
];

function Notifications() {
  const v = usePrefs();
  if (!v) return <Loading rows={4} />;
  const flip = (r, on) => savePrefs({ prefs: { inbox: { ...v.prefs.inbox, [r]: on } } }).catch(fail);
  return (
    <fieldset class="code-checks">
      <legend class="code-field-label">Reaches your inbox</legend>
      {REASONS.map(([r, label]) => (
        <label class="code-check" key={r}>
          <input type="checkbox" checked={v.prefs.inbox[r] !== false} onChange={(e) => flip(r, e.currentTarget.checked)} /> {label}
        </label>
      ))}
    </fieldset>
  );
}

function Rules({ me }) {
  const v = usePrefs();
  const repos = useData(() => allRepos(me), "rules-repos");
  const [pick, setPick] = useState("");
  if (!v) return <Loading rows={3} />;
  const rules = v.prefs.rules;
  const save = (next) => savePrefs({ prefs: { rules: next } }).catch(fail);
  const add = (e) => {
    e.preventDefault();
    const [owner, repo] = pick.split("/");
    if (!owner || rules.some((r) => r.owner === owner && r.repo === repo)) return;
    save([...rules, { owner, repo, action: "mute" }]).then(() => setPick(""));
  };
  return (
    <>
      <form class="code-filter" onSubmit={add} aria-label="Mute a repo">
        <Select class="code-select" value={pick} onChange={(e) => setPick(e.currentTarget.value)} aria-label="Repo">
          <option value="">Choose a repo</option>
          {(repos.data || []).map((r) => (
            <option key={`${r.owner}/${r.name}`} value={`${r.owner}/${r.name}`}>
              {r.owner}/{r.name}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={!pick}>
          Mute
        </Button>
      </form>
      {rules.length === 0 ? (
        <Empty title="No muted repos" />
      ) : (
        <List label="Muted repos">
          {rules.map((r) => (
            <Row
              key={`${r.owner}/${r.repo}`}
              href={repoPath(r.owner, r.repo)}
              mark={<RepoMark name={r.repo} />}
              title={`${r.owner}/${r.repo}`}
              meta={["muted"]}
              end={
                <span class="code-actions" onClick={(e) => e.preventDefault()}>
                  <Button variant="secondary" onClick={() => save(rules.filter((x) => x !== r))}>
                    Unmute
                  </Button>
                </span>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

function Tokens() {
  const list = useData(() => api("/api/account/git-tokens"), "tokens");
  const [label, setLabel] = useState("");
  const [access, setAccess] = useState("write");
  const [made, setMade] = useState(null);
  const make = (e) => {
    e.preventDefault();
    api("/api/account/git-tokens", { method: "POST", body: { label, access } }).then((t) => (setMade(t.token), setLabel(""), list.reload()), fail);
  };
  const revoke = (id) => api("/api/account/git-tokens", { method: "DELETE", body: { id } }).then(() => (toast("Revoked."), list.reload()), fail);
  return (
    <>
      <form class="code-filter" onSubmit={make} aria-label="Make a git token">
        <input class="code-input" value={label} onInput={(e) => setLabel(e.currentTarget.value)} placeholder="Laptop" maxLength={60} aria-label="Name of the token" />
        <Select class="code-select" value={access} onChange={(e) => setAccess(e.currentTarget.value)} aria-label="What the token may do">
          <option value="write">Read and push</option>
          <option value="read">Read only</option>
        </Select>
        <Button type="submit">Make token</Button>
      </form>
      {made ? (
        <div class="code-section code-section--first">
          <Black label="The new token">{made}</Black>
          <p class="code-fixed">Shown once. Use it as the password when git asks.</p>
          <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(made).then(() => toast("Copied."))}>
            Copy
          </Button>
        </div>
      ) : null}
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Your tokens" />
      ) : !list.data ? (
        <Loading rows={2} />
      ) : list.data.tokens.length === 0 ? (
        <Empty title="No git tokens" />
      ) : (
        <List label="Git tokens">
          {list.data.tokens.map((t) => (
            <Row
              key={t.id}
              mark={<RepoMark name={t.label} />}
              title={t.label}
              meta={[t.access === "write" ? "read and push" : "read only", t.last_used_at ? `used ${t.last_used_at.slice(0, 10)}` : "never used"]}
              end={
                <Button variant="secondary" onClick={() => revoke(t.id)}>
                  Revoke
                </Button>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

/** SSH keys for git over SSH: paste a public key (the .pub file); listed by title and fingerprint. */
export function KeyList({ api: path, label, withWrite = false }) {
  const list = useData(() => api(path), `keys:${path}`);
  const [title, setTitle] = useState("");
  const [key, setKey] = useState("");
  const [write, setWrite] = useState(false);
  const add = (e) => {
    e.preventDefault();
    api(path, { method: "POST", body: { title, key, ...(withWrite ? { write } : {}) } }).then(() => (setTitle(""), setKey(""), setWrite(false), list.reload(), toast("Added.")), fail);
  };
  const remove = (id) => api(`${path}/${id}`, { method: "DELETE" }).then(() => list.reload(), fail);
  return (
    <>
      <form class="code-form" onSubmit={add} aria-label={`Add ${label}`}>
        <Field label="Title" id="sk-title">
          <input id="sk-title" class="code-input" value={title} onInput={(e) => setTitle(e.currentTarget.value)} maxLength={100} placeholder="Laptop" />
        </Field>
        <Field label="Public key" id="sk-key">
          <textarea id="sk-key" class="code-input code-textarea code-mono" rows={3} value={key} onInput={(e) => setKey(e.currentTarget.value)} placeholder="ssh-ed25519 AAAA…" spellcheck={false} />
        </Field>
        {withWrite ? (
          <label class="code-check">
            <input type="checkbox" checked={write} onChange={(e) => setWrite(e.currentTarget.checked)} /> May push
          </label>
        ) : null}
        <div class="code-form-actions">
          <Button type="submit" disabled={!key.trim()}>
            Add key
          </Button>
        </div>
      </form>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Keys" />
      ) : !list.data ? (
        <Loading rows={2} />
      ) : !list.data.keys.length ? (
        <Empty title="No keys" />
      ) : (
        <List label={label}>
          {list.data.keys.map((k) => (
            <Row
              key={k.id}
              mark={<RepoMark name={k.title} />}
              title={k.title}
              meta={[k.fingerprint, withWrite ? (k.write ? "may push" : "read only") : null, k.last_used_at ? `used ${k.last_used_at.slice(0, 10)}` : "never used"]}
              end={
                <Button variant="secondary" onClick={() => remove(k.id)}>
                  Remove
                </Button>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

/** GPG keys to verify signed commits: paste the public key (gpg --armor --export). */
function GpgKeys() {
  const list = useData(() => api("/api/code/gpg-keys"), "gpg-keys");
  const [key, setKey] = useState("");
  const add = (e) => {
    e.preventDefault();
    api("/api/code/gpg-keys", { method: "POST", body: { key } }).then(() => (setKey(""), list.reload(), toast("Added.")), fail);
  };
  const remove = (id) => api(`/api/code/gpg-keys/${id}`, { method: "DELETE" }).then(() => list.reload(), fail);
  return (
    <>
      <form class="code-form" onSubmit={add} aria-label="Add a GPG key">
        <Field label="Public key" id="gk-key">
          <textarea id="gk-key" class="code-input code-textarea code-mono" rows={6} value={key} onInput={(e) => setKey(e.currentTarget.value)} placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----" spellcheck={false} />
        </Field>
        <div class="code-form-actions">
          <Button type="submit" disabled={!key.trim()}>
            Add key
          </Button>
        </div>
      </form>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="GPG keys" />
      ) : !list.data ? (
        <Loading rows={2} />
      ) : !list.data.keys.length ? (
        <Empty title="No GPG keys" />
      ) : (
        <List label="GPG keys">
          {list.data.keys.map((k) => (
            <Row
              key={k.id}
              mark={<RepoMark name={k.key_id} />}
              title={k.key_id}
              meta={[k.fingerprint, ...k.emails]}
              end={
                <Button variant="secondary" onClick={() => remove(k.id)}>
                  Remove
                </Button>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

/** The providers a cloud task may call, as KS_C names them. */
export const MODEL_PROVIDERS = [
  ["anthropic", "Anthropic"],
  ["openai", "OpenAI"],
  ["gemini", "Google Gemini"],
  ["openrouter", "OpenRouter"],
  ["groq", "Groq"],
  ["deepseek", "DeepSeek"],
  ["mistral", "Mistral"],
  ["ollama-cloud", "Ollama cloud"],
];

/** Keys for cloud tasks: sealed in this account, used only by the hub on a task's model calls, never shown again. */
function ModelKeys() {
  const list = useData(() => api("/api/code/model-keys"), "model-keys");
  const [provider, setProvider] = useState("anthropic");
  const [key, setKey] = useState("");
  const add = (e) => {
    e.preventDefault();
    api(`/api/code/model-keys/${provider}`, { method: "POST", body: { key } }).then(() => (setKey(""), list.reload(), toast("Saved.")), fail);
  };
  const remove = (id) => api(`/api/code/model-keys/${id}`, { method: "DELETE" }).then(() => list.reload(), fail);
  const label = (id) => MODEL_PROVIDERS.find((p) => p[0] === id)?.[1] || id;
  return (
    <>
      <form class="code-form" onSubmit={add} aria-label="Save a model key">
        <Field label="Provider" id="mk-provider">
          <Select id="mk-provider" class="code-select" value={provider} onChange={(e) => setProvider(e.currentTarget.value)} aria-label="Provider">
            {MODEL_PROVIDERS.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Key" id="mk-key">
          <input id="mk-key" class="code-input code-mono" type="password" autocomplete="off" value={key} onInput={(e) => setKey(e.currentTarget.value)} spellcheck={false} />
        </Field>
        <div class="code-form-actions">
          <Button type="submit" disabled={!key.trim()}>
            Save key
          </Button>
        </div>
      </form>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Model keys" />
      ) : !list.data ? (
        <Loading rows={2} />
      ) : !list.data.keys.length ? (
        <Empty title="No model keys" />
      ) : (
        <List label="Model keys">
          {list.data.keys.map((k) => (
            <Row
              key={k.provider}
              mark={<RepoMark name={k.provider} />}
              title={label(k.provider)}
              meta={[k.updated_at ? `saved ${ago(k.updated_at)}` : null].filter(Boolean)}
              end={
                <Button variant="secondary" onClick={() => remove(k.provider)}>
                  Remove
                </Button>
              }
            />
          ))}
        </List>
      )}
    </>
  );
}

const grantWords = (grants) =>
  Object.entries(grants)
    .map(([k, v]) => `${k.replace(/^repo:\*$/, "all repos").replace(/^repo:/, "").replace(/^db:\*$/, "all databases").replace(/^db:/, "database ")} ${v}`)
    .join(" · ");

/** The agents and apps you allowed into your account; `repos` keeps only those that reach repos and lists the repos. */
function Connections({ repos = true }) {
  const list = useData(() => api("/api/code/connections"), "connections");
  const [ending, setEnding] = useState(null);
  const end = () =>
    api(`/api/code/connections/${enc(ending.family)}`, { method: "DELETE" }).then(
      () => (toast(`${ending.name} can no longer reach your account.`), setEnding(null), list.reload()),
      fail,
    );
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Connections" />;
  if (!list.data) return <Loading rows={3} />;
  const shown = list.data.connections.filter((c) => !repos || c.repoAccess);
  return (
    <>
      {shown.length === 0 ? (
        <Empty title={repos ? "No agents connected" : "No applications"} />
      ) : (
        shown.map((c) => (
          <section class="code-section code-section--first" key={c.family} aria-label={c.name}>
            <List label={c.name}>
              <Row
                mark={<RepoMark name={c.name} />}
                title={c.name}
                meta={[`since ${c.since.slice(0, 10)}`, grantWords(c.grants) || null]}
                end={
                  <Button variant="secondary" onClick={() => setEnding(c)}>
                    Revoke
                  </Button>
                }
              />
              {repos
                ? c.repos.map((r) => (
                    <Row key={`${r.owner}/${r.repo}`} href={repoPath(r.owner, r.repo, "agents")} mark={<StatusMark status={r.paused || r.level === "none" ? "closed" : "open"} />} title={`${r.owner}/${r.repo}`} meta={[r.paused ? "paused" : r.level]} />
                  ))
                : null}
            </List>
          </section>
        ))
      )}
      {ending ? (
        <Dialog
          title={`Revoke ${ending.name}`}
          onClose={() => setEnding(null)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setEnding(null)}>
                Cancel
              </Button>
              <Button onClick={end}>Revoke</Button>
            </>
          }
        >
          <p>It is signed out everywhere and loses every repo and database you gave it.</p>
        </Dialog>
      ) : null}
    </>
  );
}

const ACTIONS = {
  "repo.create": "Created a repo",
  "repo.delete": "Deleted a repo",
  "repo.restore": "Restored a repo",
  "repo.settings": "Changed a repo's settings",
  "org.create": "Created an organization",
  "org.join": "Joined an organization",
  "org.leave": "Left an organization",
  "token.create": "Made a git token",
  "token.revoke": "Revoked a git token",
  "agent.revoke": "Revoked an agent",
  "agent.write": "Committed",
  "agent.exec": "Ran a command",
  "agent.delete-branch": "Deleted a branch",
  "session.end": "Signed out an app",
  "repo.secret": "Changed a repo's secrets",
  "repo.webhook": "Changed a repo's webhooks",
  "repo.release": "Changed a release",
  "repo.tag": "Changed a tag",
  "repo.deploy-key": "Changed a deploy key",
  "ssh.add": "Added an SSH key",
  "ssh.remove": "Removed an SSH key",
  "gpg.add": "Added a GPG key",
  "gpg.remove": "Removed a GPG key",
  "model-key.save": "Saved a model key",
  "model-key.delete": "Removed a model key",
  "cloud-task.start": "Started a cloud task",
  "cloud-task.stop": "Stopped a cloud task",
  "cloud-task.keep": "Kept a cloud task",
  "cloud-task.pause": "Paused a cloud task",
  "backup.restore": "Restored a backup into a branch",
  "plugin.set": "Changed a plugin",
  "plugin-key.save": "Saved a plugin key",
  "plugin-key.delete": "Removed a plugin key",
  "plugin-keys.unlock": "Confirmed it was you, to copy plugin keys",
  "plugin-keys.copy": "Copied plugin keys to a computer",
  "cloud-task.resume": "Resumed a cloud task",
  "cloud-task.hand-off": "Moved a cloud task to a computer",
  "cloud-task.delete": "Deleted a cloud task",
  "git-token.mint": "Made a git token for KS_C",
  "repo.fork": "Forked a repo",
};

function Log({ agent }) {
  const list = useData(() => api(`/api/code/activity${agent ? "?agent=1" : ""}`), `activity-${agent}`);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="The log" />;
  if (!list.data) return <Loading rows={5} />;
  if (!list.data.events.length) return <Empty title={agent ? "No agent activity" : "Nothing yet"} />;
  return (
    <List label={agent ? "Agent activity" : "Security log"}>
      {list.data.events.map((e) => (
        <Row key={e.id} mark={<StatusMark status={e.kind === "agent" ? "draft" : "open"} />} title={ACTIONS[e.action] || e.action} meta={[e.kind === "agent" ? e.actor : e.actor ? `you, in ${e.actor}` : "you", e.target || null]} end={ago(Date.parse(e.at.replace(" ", "T") + "Z"))} />
      ))}
    </List>
  );
}

function Organizations({ me }) {
  const orgs = me.owners.filter((o) => o.kind === "org");
  return (
    <>
      <p>
        <Button href="/cloud/organizations/new">New organization</Button>
      </p>
      {orgs.length === 0 ? (
        <Empty title="No organizations" />
      ) : (
        <List label="Your organizations">
          {orgs.map((o) => (
            <Row key={o.name} href={o.role === "admin" ? `/cloud/organizations/${enc(o.name)}` : `/cloud/${enc(o.name)}`} mark={<RepoMark name={o.name} />} title={o.name} meta={[o.role]} />
          ))}
        </List>
      )}
    </>
  );
}

function Invitations({ refreshMe }) {
  const list = useData(() => api("/api/code/invites"), "invites");
  const answer = (org, a) => api(`/api/code/invites/${enc(org)}/${a}`, { method: "POST", body: {} }).then(() => (toast(a === "accept" ? `You joined ${org}.` : "Declined."), list.reload(), refreshMe()), fail);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Invitations" />;
  if (!list.data) return <Loading rows={2} />;
  if (!list.data.invites.length) return <Empty title="No invitations" />;
  return (
    <List label="Invitations">
      {list.data.invites.map((i) => (
        <Row
          key={i.org}
          mark={<RepoMark name={i.org} />}
          title={i.org}
          meta={[`as ${i.role}`, i.invitedBy ? `from ${i.invitedBy}` : null]}
          end={
            <span class="code-actions">
              <Button variant="secondary" onClick={() => answer(i.org, "decline")}>
                Decline
              </Button>
              <Button onClick={() => answer(i.org, "accept")}>Join</Button>
            </span>
          }
        />
      ))}
    </List>
  );
}

/** A filled bar: used of limit. */
function Meter({ used, limit, label }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <span class="code-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span style={{ transform: `scaleX(${pct / 100})` }} />
    </span>
  );
}

function Runners({ me }) {
  const owners = me.owners.filter((o) => o.kind === "user" || o.role);
  const usage = useData(() => Promise.all(owners.map((o) => api(`/api/code/jobs/${enc(o.name)}`).then((r) => ({ owner: o.name, ...r.usage }), () => ({ owner: o.name, error: true })))), "runner-usage");
  if (usage.error) return <ErrorState error={usage.error} onRetry={usage.reload} what="Runner time" />;
  if (!usage.data) return <Loading rows={owners.length || 1} />;
  return (
    <List label="Runner time this month">
      {usage.data.map((u) => (
        <Row
          key={u.owner}
          href={`/cloud/${enc(u.owner)}`}
          mark={<RepoMark name={u.owner} />}
          title={u.owner}
          meta={u.error ? ["not available"] : [`${Math.round(u.seconds / 60)} of ${Math.round(u.limit / 60)} min`, u.running ? `${u.running} running` : null]}
          end={u.error ? null : <Meter used={u.seconds} limit={u.limit} label={`${u.owner} runner time`} />}
        />
      ))}
    </List>
  );
}

function Storage({ me }) {
  const sizes = useData(
    () =>
      allRepos(me).then((repos) =>
        Promise.all(repos.slice(0, 60).map((r) => api(repoApi(r.owner, r.name)).then((i) => ({ owner: r.owner, name: r.name, bytes: i.bytes || 0, quota: i.quota || 0 }), () => ({ owner: r.owner, name: r.name, bytes: null })))),
      ),
    "storage",
  );
  if (sizes.error) return <ErrorState error={sizes.error} onRetry={sizes.reload} what="Storage" />;
  if (!sizes.data) return <Loading rows={4} />;
  if (!sizes.data.length) return <Empty title="No repos" />;
  const total = sizes.data.reduce((n, r) => n + (r.bytes || 0), 0);
  const list = [...sizes.data].sort((a, b) => (b.bytes || 0) - (a.bytes || 0));
  return (
    <>
      <Facts items={[["Repos", sizes.data.length], ["Total", bytes(total)]]} />
      <List label="Storage by repo">
        {list.map((r) => (
          <Row
            key={`${r.owner}/${r.name}`}
            href={repoPath(r.owner, r.name)}
            mark={<RepoMark name={r.name} />}
            title={`${r.owner}/${r.name}`}
            meta={[r.bytes === null ? "not available" : `${bytes(r.bytes)} of ${bytes(r.quota)}`]}
            end={r.bytes === null ? null : <Meter used={r.bytes} limit={r.quota} label={`${r.name} storage`} />}
          />
        ))}
      </List>
    </>
  );
}

function Sessions() {
  const list = useData(() => api("/api/code/sessions"), "sessions");
  const end = (s) => api(`/api/code/sessions/${enc(s.id)}`, { method: "DELETE" }).then(() => (toast("Signed out."), list.reload()), fail);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} what="Sessions" />;
  if (!list.data) return <Loading rows={2} />;
  if (!list.data.sessions.length) return <Empty title="No apps signed in" />;
  return (
    <List label="Signed-in apps">
      {list.data.sessions.map((s) => (
        <Row
          key={s.id}
          mark={<RepoMark name={s.client} />}
          title={s.label || s.client}
          meta={[s.client, `signed in ${s.createdAt.slice(0, 10)}`, `last used ${s.lastUsedAt.slice(0, 10)}`]}
          end={
            <Button variant="secondary" onClick={() => end(s)}>
              Sign out
            </Button>
          }
        />
      ))}
    </List>
  );
}

function Danger({ refreshMe }) {
  const [asking, setAsking] = useState(null);
  const leave = () =>
    api("/api/code/leave-orgs", { method: "POST", body: {} }).then((r) => {
      setAsking(null);
      toast(r.kept.length ? `Left ${r.left.length}. Still the only admin of ${r.kept.join(", ")}.` : `Left ${r.left.length}.`);
      refreshMe();
    }, fail);
  const reset = () => savePrefs({ bio: "", prefs: { theme: "site", motion: "site", density: "comfortable", diff: "auto", tabSize: 4, codeFont: "mono", focus: "keyboard", inbox: Object.fromEntries(REASONS.map(([r]) => [r, true])), rules: [] } }).then(() => (setAsking(null), toast("KS_Cloud settings reset.")), fail);
  return (
    <>
      <div class="callout code-danger">
        <p class="code-state-title">Leave every organization</p>
        <p class="code-state-text">Ones you are the only admin of stay.</p>
        <Button variant="secondary" onClick={() => setAsking("leave")}>
          Leave all
        </Button>
      </div>
      <div class="callout code-danger">
        <p class="code-state-title">Reset KS_Cloud settings</p>
        <p class="code-state-text">Appearance, accessibility, notifications, rules and bio.</p>
        <Button variant="secondary" onClick={() => setAsking("reset")}>
          Reset
        </Button>
      </div>
      {asking ? (
        <Dialog
          title={asking === "leave" ? "Leave every organization" : "Reset KS_Cloud settings"}
          onClose={() => setAsking(null)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setAsking(null)}>
                Cancel
              </Button>
              <Button onClick={asking === "leave" ? leave : reset}>{asking === "leave" ? "Leave all" : "Reset"}</Button>
            </>
          }
        >
          <p>{asking === "leave" ? "You lose access to their repos. An admin can invite you again." : "Your git tokens, agents and organizations stay."}</p>
        </Dialog>
      ) : null}
    </>
  );
}

const PAGES = {
  profile: Profile,
  appearance: Appearance,
  accessibility: Accessibility,
  notifications: Notifications,
  rules: Rules,
  tokens: Tokens,
  "ssh-keys": () => <KeyList api="/api/code/ssh-keys" label="SSH keys" />,
  "gpg-keys": GpgKeys,
  "model-keys": ModelKeys,
  connections: () => <Connections repos />,
  "agent-log": () => <Log agent />,
  organizations: Organizations,
  invitations: Invitations,
  runners: Runners,
  storage: Storage,
  "security-log": () => <Log agent={false} />,
  sessions: Sessions,
  applications: () => <Connections repos={false} />,
  danger: Danger,
};
