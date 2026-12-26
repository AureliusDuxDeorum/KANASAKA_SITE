/**
 * Organizations: New organization, and an organization's settings for its admins in the void layout:
 * General · Members · Invitations · Teams · Repos & access · Limits · Agents · Audit · Danger zone.
 */
import { useEffect, useState } from "preact/hooks";
import { api, enc } from "../lib.js";
import { navigate } from "../router.js";
import { GlobalPage } from "../components/frame.jsx";
import { Button, Dialog, Empty, ErrorState, Icon, List, Loading, NotFound, RepoMark, Row, Select, toast } from "../components/ui.jsx";
import { Field, NeedsAccountId, SaveRow, SectionFrame, useData } from "./common.jsx";

export const ORG_SECTIONS = [
  ["general", "General", "settings"],
  ["members", "Members", "account"],
  ["invitations", "Invitations", "send"],
  ["teams", "Teams", "entity"],
  ["access", "Repos & access", "key"],
  ["limits", "Limits", "usage"],
  ["agents", "Agents", "plugins"],
  ["audit", "Audit", "audit"],
  ["danger", "Danger zone", "delete"],
];

export function NewOrg({ me, refreshMe }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!name) return setCheck(null);
    const t = setTimeout(() => api(`/api/code/names/${enc(name)}`).then(setCheck, () => setCheck(null)), 300);
    return () => clearTimeout(t);
  }, [name]);
  if (!me.accountId) return <GlobalPage title="New organization"><NeedsAccountId /></GlobalPage>;
  const submit = async (e) => {
    e.preventDefault();
    if (!check?.free) return;
    setBusy(true);
    try {
      const made = await api("/api/code/orgs", { method: "POST", body: { name, description } });
      await refreshMe();
      toast(`Created ${made.name}.`);
      navigate(`/cloud/organizations/${enc(made.name)}/members`);
    } catch (err) {
      toast(err.message, "error");
      setBusy(false);
    }
  };
  return (
    <GlobalPage title="New organization">
      <form class="code-form" onSubmit={submit} novalidate>
        <section class="code-form-section" aria-label="Organization">
          <Field label="Name" id="no-name" error={check && !check.free ? check.error : null} hint={check?.free ? "Available." : "3–32 lowercase letters, digits, - and _."}>
            <input id="no-name" class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value.trim().toLowerCase())} maxLength={32} autoComplete="off" spellcheck={false} />
          </Field>
          {check?.free ? <p class="code-mono">kanasaka.com/code/{check.name}</p> : null}
          <Field label="Description" id="no-desc" hint={`${description.length} / 350`}>
            <input id="no-desc" class="code-input" value={description} onInput={(e) => setDescription(e.currentTarget.value)} maxLength={350} />
          </Field>
          <p class="code-fixed">You become its admin. Invite members next.</p>
        </section>
        <div class="code-form-actions code-form-actions--sticky">
          <Button type="submit" disabled={busy || !check?.free}>
            {busy ? "Creating" : "Create organization"}
          </Button>
          <Button variant="secondary" onClick={() => history.back()}>
            Cancel
          </Button>
        </div>
      </form>
    </GlobalPage>
  );
}

export function OrgSettings({ me, org, section, refreshMe }) {
  const info = useData(() => api(`/api/code/orgs/${enc(org)}`), `${org}-info`);
  const base = `/cloud/organizations/${enc(org)}`;
  if (info.error && info.error.status === 404) return <GlobalPage title="Not found"><NotFound /></GlobalPage>;
  if (!info.data) return <GlobalPage title={org}>{info.error ? <ErrorState error={info.error} onRetry={info.reload} what={org} /> : <Loading rows={4} />}</GlobalPage>;
  if (info.data.role !== "admin")
    return (
      <GlobalPage title={info.data.name}>
        <Empty title="Only admins change an organization's settings" action={{ label: "Organization page", href: `/cloud/${enc(org)}` }} />
      </GlobalPage>
    );
  const s = ORG_SECTIONS.some((x) => x[0] === section) ? section : "general";
  const props = { org: info.data.name, info: info.data, reload: info.reload, me, refreshMe };
  return (
    <SectionFrame title={info.data.name} subtitle="organization" sections={ORG_SECTIONS} current={s} base={base}>
      {s === "general" ? <General {...props} /> : null}
      {s === "members" ? <Members {...props} /> : null}
      {s === "invitations" ? <Invitations {...props} /> : null}
      {s === "teams" ? <Teams {...props} /> : null}
      {s === "access" ? <Access {...props} /> : null}
      {s === "limits" ? <Limits {...props} /> : null}
      {s === "agents" ? <Agents {...props} /> : null}
      {s === "audit" ? <Audit {...props} /> : null}
      {s === "danger" ? <Danger {...props} /> : null}
    </SectionFrame>
  );
}

const post = (org, what, body) => api(`/api/code/orgs/${enc(org)}/${what}`, { method: "POST", body });

function General({ org, info, reload }) {
  const [description, setDescription] = useState(info.description || "");
  const [busy, setBusy] = useState(false);
  const save = (e) => {
    e.preventDefault();
    setBusy(true);
    post(org, "settings", { description })
      .then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error"))
      .finally(() => setBusy(false));
  };
  return (
    <form class="code-form" onSubmit={save}>
      <Field label="Description" id="og-desc" hint={`${description.length} / 350`}>
        <input id="og-desc" class="code-input" value={description} onInput={(e) => setDescription(e.currentTarget.value)} maxLength={350} />
      </Field>
      <SaveRow busy={busy} />
      <label class="code-check">
        <input type="checkbox" checked={Boolean(info.settings?.allowForks)} onChange={(e) => post(org, "settings", { allowForks: e.currentTarget.checked }).then(() => reload(), (err) => toast(err.message, "error"))} /> Repos may be forked out of {org}
      </label>
    </form>
  );
}

function Members({ org, info, reload, me }) {
  const update = (accountId, body) => post(org, `members/${enc(accountId)}`, body).then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error"));
  const remove = (accountId) => api(`/api/code/orgs/${enc(org)}/members/${enc(accountId)}`, { method: "DELETE" }).then(() => (toast(`Removed ${accountId}.`), reload()), (err) => toast(err.message, "error"));
  return (
    <>
      <p>
        <Button href={`/cloud/organizations/${enc(org)}/invitations`}>Invite</Button>
      </p>
      <List label="Members">
        {info.members.map((m) => (
          <Row
            key={m.accountId}
            mark={<RepoMark name={m.accountId} />}
            title={m.name}
            meta={[m.accountId, m.role, m.role === "member" && m.mayCreate ? "may create repos" : null]}
            end={
              <span class="code-actions">
                <Select class="code-select" value={m.role} onChange={(e) => update(m.accountId, { role: e.currentTarget.value })} aria-label={`${m.accountId}'s role`}>
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </Select>
                {m.role === "member" ? (
                  <label class="code-check">
                    <input type="checkbox" checked={m.mayCreate} onChange={(e) => update(m.accountId, { mayCreate: e.currentTarget.checked })} /> Creates repos
                  </label>
                ) : null}
                <Button variant="secondary" onClick={() => remove(m.accountId)}>
                  {m.accountId === me.accountId ? "Leave" : "Remove"}
                </Button>
              </span>
            }
          />
        ))}
      </List>
    </>
  );
}

function Invitations({ org, info, reload }) {
  const [invitee, setInvitee] = useState("");
  const [role, setRole] = useState("member");
  const invite = (e) => {
    e.preventDefault();
    post(org, "invites", { accountId: invitee.trim(), role }).then(
      () => (toast(`Invited ${invitee}.`), setInvitee(""), reload()),
      (err) => toast(err.message, "error"),
    );
  };
  const cancel = (accountId) => api(`/api/code/orgs/${enc(org)}/invites/${enc(accountId)}`, { method: "DELETE" }).then(reload, (err) => toast(err.message, "error"));
  return (
    <>
      <form class="code-filter" onSubmit={invite} aria-label="Invite a member">
        <input class="code-input" value={invitee} onInput={(e) => setInvitee(e.currentTarget.value)} placeholder="account id" aria-label="Account id to invite" autoComplete="off" />
        <Select class="code-select" value={role} onChange={(e) => setRole(e.currentTarget.value)} aria-label="Role">
          <option value="member">Member</option>
          <option value="admin">Admin</option>
        </Select>
        <Button type="submit" disabled={!invitee.trim()}>
          Invite
        </Button>
      </form>
      {info.invites?.length ? (
        <List label="Invited">
          {info.invites.map((i) => (
            <Row key={i.account_id} mark={<RepoMark name={i.account_id} />} title={i.account_id} meta={[i.role, "waiting"]} end={<Button variant="secondary" onClick={() => cancel(i.account_id)}>Cancel</Button>} />
          ))}
        </List>
      ) : (
        <Empty title="No one invited" />
      )}
    </>
  );
}

/** Teams: groups of members given repos together. A member gets the highest of their own access and their teams'. */
function Teams({ org, info }) {
  const data = useData(() => Promise.all([api(`/api/code/orgs/${enc(org)}/teams`), api(`/api/code/orgs/${enc(org)}/access`)]).then(([t, a]) => ({ teams: t.teams, repos: a.repos })), `${org}-teams`);
  const [name, setName] = useState("");
  const [open, setOpen] = useState(null);
  const base = `/api/code/orgs/${enc(org)}/teams`;
  const run = (p, msg) => p.then(() => (msg ? toast(msg) : null, data.reload()), (err) => toast(err.message, "error"));
  const create = (e) => {
    e.preventDefault();
    run(api(base, { method: "POST", body: { name: name.trim() } }).then((t) => (setName(""), setOpen(t.id))), "Team created.");
  };
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Teams" />;
  if (!data.data) return <Loading rows={4} />;
  const team = data.data.teams.find((t) => t.id === open);
  return (
    <>
      <form class="code-filter" onSubmit={create} aria-label="New team">
        <input class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="Team name" aria-label="Team name" maxLength={60} autoComplete="off" />
        <Button type="submit" disabled={!name.trim()}>
          New team
        </Button>
      </form>
      {!data.data.teams.length ? (
        <Empty title="No teams" />
      ) : (
        <List label="Teams">
          {data.data.teams.map((t) => (
            <Row
              key={t.id}
              mark={<RepoMark name={t.name} />}
              title={t.name}
              meta={[`${t.members.length} ${t.members.length === 1 ? "member" : "members"}`, `${t.repos.length} ${t.repos.length === 1 ? "repo" : "repos"}`]}
              end={
                <span class="code-actions">
                  <Button variant="secondary" onClick={() => setOpen(open === t.id ? null : t.id)} aria-expanded={open === t.id}>
                    {open === t.id ? "Close" : "Open"}
                  </Button>
                </span>
              }
            />
          ))}
        </List>
      )}
      {team ? <TeamDetail key={team.id} team={team} base={`${base}/${team.id}`} members={info.members} repos={data.data.repos} run={run} onDeleted={() => setOpen(null)} /> : null}
    </>
  );
}

function TeamDetail({ team, base, members, repos, run, onDeleted }) {
  const [who, setWho] = useState("");
  const [repo, setRepo] = useState("");
  const [level, setLevel] = useState("read");
  const outside = members.filter((m) => !team.members.some((x) => x.accountId === m.accountId));
  return (
    <section class="code-section" aria-label={team.name}>
      <h2 class="code-section-title">{team.name}</h2>
      <form class="code-filter" onSubmit={(e) => (e.preventDefault(), who && run(api(`${base}/members`, { method: "POST", body: { accountId: who } }).then(() => setWho("")), "Added."))} aria-label="Add a member">
        <Select class="code-select" value={who} onChange={(e) => setWho(e.currentTarget.value)} aria-label="Member to add">
          <option value="">Add a member</option>
          {outside.map((m) => (
            <option value={m.accountId} key={m.accountId}>
              {m.accountId}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={!who}>
          Add
        </Button>
      </form>
      {team.members.length ? (
        <List label={`${team.name} members`}>
          {team.members.map((m) => (
            <Row key={m.accountId} mark={<RepoMark name={m.accountId} />} title={m.name} meta={[m.accountId]} end={<Button variant="secondary" onClick={() => run(api(`${base}/members/${enc(m.accountId)}`, { method: "DELETE" }), "Removed.")}>Remove</Button>} />
          ))}
        </List>
      ) : (
        <Empty title="No members" />
      )}
      <form class="code-filter" onSubmit={(e) => (e.preventDefault(), repo && run(api(`${base}/repos`, { method: "POST", body: { repo, level } }).then(() => setRepo("")), "Saved."))} aria-label="Give a repo">
        <Select class="code-select" value={repo} onChange={(e) => setRepo(e.currentTarget.value)} aria-label="Repo">
          <option value="">Give a repo</option>
          {repos.map((r) => (
            <option value={r} key={r}>
              {r}
            </option>
          ))}
        </Select>
        <Select class="code-select" value={level} onChange={(e) => setLevel(e.currentTarget.value)} aria-label="Access">
          {LEVELS.slice(1).map(([v, l]) => (
            <option value={v} key={v}>
              {l}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={!repo}>
          Give
        </Button>
      </form>
      {team.repos.length ? (
        <List label={`${team.name} repos`}>
          {team.repos.map((r) => (
            <Row key={r.repo} mark={<Icon name="folder" size={16} />} title={r.repo} meta={[r.level]} end={<Button variant="secondary" onClick={() => run(api(`${base}/repos/${enc(r.repo)}`, { method: "DELETE" }), "Removed.")}>Remove</Button>} />
          ))}
        </List>
      ) : (
        <Empty title="No repos" />
      )}
      <p>
        <Button variant="secondary" onClick={() => run(api(base, { method: "DELETE" }).then(onDeleted), "Team deleted.")}>
          Delete team
        </Button>
      </p>
    </section>
  );
}

const LEVELS = [
  ["none", "None"],
  ["read", "Read"],
  ["write", "Write"],
  ["maintain", "Maintain"],
];

function Access({ org, info, reload }) {
  const data = useData(() => api(`/api/code/orgs/${enc(org)}/access`), `${org}-access`);
  const [def, setDef] = useState(info.settings.defaultAccess);
  const level = (repo, user) => data.data.grid.find((g) => g.repo.toLowerCase() === repo.toLowerCase() && g.account_id === user)?.level || "";
  const set = (repo, accountId, lvl) => post(org, "access", { repo, accountId, level: lvl || "none" }).then(() => (toast("Saved."), data.reload()), (err) => toast(err.message, "error"));
  const saveDefault = (v) => (setDef(v), post(org, "settings", { defaultAccess: v }).then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error")));
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Access" />;
  if (!data.data) return <Loading rows={4} />;
  const members = data.data.members.filter((m) => m.role === "member");
  return (
    <>
      <Field label="Default access for members" id="oa-def" hint="For repos where a member has no access of their own. Admins always have full access.">
        <Select id="oa-def" class="code-select" value={def} onChange={(e) => saveDefault(e.currentTarget.value)}>
          {LEVELS.map(([v, l]) => (
            <option value={v} key={v}>
              {l}
            </option>
          ))}
        </Select>
      </Field>
      {data.data.repos.length === 0 || members.length === 0 ? (
        <Empty title={data.data.repos.length === 0 ? "No repos yet" : "No members besides admins"} />
      ) : (
        <div class="code-table-wrap">
          <table class="data-table code-matrix">
            <thead>
              <tr>
                <th>Repo</th>
                {members.map((m) => (
                  <th key={m.account_id} class="code-mono">
                    {m.account_id}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.data.repos.map((r) => (
                <tr key={r}>
                  <td class="code-mono">{r}</td>
                  {members.map((m) => (
                    <td key={m.account_id}>
                      <span class="code-matrix-who code-mono">{m.account_id}</span>
                      <Select class="code-select" value={level(r, m.account_id)} onChange={(e) => set(r, m.account_id, e.currentTarget.value)} aria-label={`${m.account_id} on ${r}`}>
                        <option value="">Default</option>
                        {LEVELS.map(([v, l]) => (
                          <option value={v} key={v}>
                            {l}
                          </option>
                        ))}
                      </Select>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Limits({ org, info, reload }) {
  const [month, setMonth] = useState(info.settings.runnerMonthSeconds == null ? "" : String(Math.round(info.settings.runnerMonthSeconds / 60)));
  const jobs = useData(() => api(`/api/code/jobs/${enc(org)}?limit=1`), `${org}-jobs`);
  const saveMonth = (e) => {
    e.preventDefault();
    post(org, "settings", { runnerMonthSeconds: month === "" ? null : Number(month) * 60 }).then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error"));
  };
  const cap = (accountId, minutes) => post(org, `members/${enc(accountId)}`, { runnerCapSeconds: minutes === "" ? null : Number(minutes) * 60 }).then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error"));
  return (
    <>
      <form class="code-form" onSubmit={saveMonth}>
        <Field label="Runner minutes / month" id="ol-month" hint={jobs.data ? `Used this month: ${Math.round(jobs.data.usage.seconds / 60)} min` : null}>
          <input id="ol-month" class="code-input" inputMode="numeric" value={month} placeholder="Default" onInput={(e) => setMonth(e.currentTarget.value.replace(/\D/g, ""))} />
        </Field>
        <SaveRow />
      </form>
      <section class="code-section" aria-label="Per member">
        <h2 class="code-section-title">Per member</h2>
        <List label="Member runner caps">
          {info.members
            .filter((m) => m.role === "member")
            .map((m) => (
              <Row
                key={m.accountId}
                mark={<RepoMark name={m.accountId} />}
                title={m.name}
                meta={[m.runnerCapSeconds == null ? "no cap" : `${Math.round(m.runnerCapSeconds / 60)} min / month`]}
                end={
                  <input
                    class="code-input code-input--short"
                    inputMode="numeric"
                    placeholder="min"
                    defaultValue={m.runnerCapSeconds == null ? "" : String(Math.round(m.runnerCapSeconds / 60))}
                    aria-label={`${m.accountId}'s runner minutes / month`}
                    onChange={(e) => cap(m.accountId, e.currentTarget.value.replace(/\D/g, ""))}
                  />
                }
              />
            ))}
        </List>
      </section>
    </>
  );
}

function Agents({ org, info, reload }) {
  const [allowed, setAllowed] = useState(info.settings.agentsAllowed);
  const [tier, setTier] = useState(info.settings.agentTier);
  const save = (e) => {
    e.preventDefault();
    post(org, "settings", { agentsAllowed: allowed, agentTier: tier }).then(() => (toast("Saved."), reload()), (err) => toast(err.message, "error"));
  };
  return (
    <form class="code-form" onSubmit={save}>
      <label class="code-check">
        <input type="checkbox" checked={allowed} onChange={(e) => setAllowed(e.currentTarget.checked)} /> Members' agents may work in this organization's repos
      </label>
      <Field label="Highest agent access" id="oag-tier" hint="Never more than the member's own access.">
        <Select id="oag-tier" class="code-select" value={tier} onChange={(e) => setTier(e.currentTarget.value)} disabled={!allowed}>
          <option value="read">Read</option>
          <option value="write">Change files</option>
          <option value="admin">Run commands</option>
        </Select>
      </Field>
      <SaveRow />
    </form>
  );
}

function Audit({ org }) {
  const data = useData(() => api(`/api/code/orgs/${enc(org)}/audit`), `${org}-audit`);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="The audit trail" />;
  if (!data.data) return <Loading rows={5} />;
  if (!data.data.entries.length) return <Empty title="Nothing yet" />;
  return (
    <List label="Audit trail">
      {data.data.entries.map((e, i) => (
        <Row key={i} mark={<span class="code-mono">{e.action}</span>} title={e.target || e.action} meta={[e.actor || "removed account"]} end={e.at?.slice(0, 16).replace("T", " ")} />
      ))}
    </List>
  );
}

function Danger({ org, refreshMe }) {
  const [rename, setRename] = useState(false);
  const [del, setDel] = useState(false);
  const [newName, setNewName] = useState("");
  const [typed, setTyped] = useState("");
  return (
    <>
      <div class="callout code-danger">
        <p class="code-state-title">Rename</p>
        <p class="code-state-text">The old name keeps leading here.</p>
        <Button variant="secondary" onClick={() => setRename(true)}>
          Rename {org}
        </Button>
      </div>
      <div class="callout code-danger">
        <p class="code-state-title">Delete</p>
        <p class="code-state-text">Only when it holds no repos (deleted repos are kept 14 days).</p>
        <Button variant="secondary" onClick={() => setDel(true)}>
          Delete {org}
        </Button>
      </div>
      {rename ? (
        <Dialog
          title={`Rename ${org}`}
          onClose={() => setRename(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setRename(false)}>
                Cancel
              </Button>
              <Button onClick={() => post(org, "rename", { name: newName }).then((r) => (refreshMe(), toast("Renamed."), navigate(`/cloud/organizations/${enc(r.name)}/danger`)), (err) => toast(err.message, "error"))}>Rename</Button>
            </>
          }
        >
          <Field label="New name" id="od-name">
            <input id="od-name" class="code-input" value={newName} onInput={(e) => setNewName(e.currentTarget.value.trim().toLowerCase())} maxLength={32} />
          </Field>
        </Dialog>
      ) : null}
      {del ? (
        <Dialog
          title={`Delete ${org}?`}
          onClose={() => setDel(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setDel(false)}>
                Cancel
              </Button>
              <Button disabled={typed !== org} onClick={() => api(`/api/code/orgs/${enc(org)}`, { method: "DELETE" }).then(() => (refreshMe(), toast(`${org} deleted.`), navigate("/cloud/")), (err) => toast(err.message, "error"))}>
                Delete
              </Button>
            </>
          }
        >
          <Field label={`Type ${org} to confirm`} id="od-confirm">
            <input id="od-confirm" class="code-input" value={typed} onInput={(e) => setTyped(e.currentTarget.value)} autoComplete="off" />
          </Field>
        </Dialog>
      ) : null}
    </>
  );
}

