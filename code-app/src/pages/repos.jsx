/** The repo directory (every repo you can reach, by owner) and an owner's page in tabs (a person's or an organization's). */
import { useMemo, useState } from "preact/hooks";
import { api, ago, enc, repoApi, repoPath } from "../lib.js";
import { GlobalPage, session } from "../components/frame.jsx";
import { Button, Empty, ErrorState, Facts, FilterBar, Icon, List, Loading, NotFound, RepoMark, Row, Select, StatusMark, toast } from "../components/ui.jsx";
import { usePrefs } from "../prefs.js";
import { NeedsAccountId, useData } from "./common.jsx";
import { allRepos, RowEnd } from "./home.jsx";

export function Repos({ me }) {
  const repos = useData(() => allRepos(me), me.owners.map((o) => o.name).join(","));
  const [q, setQ] = useState("");
  const [owner, setOwner] = useState("all");
  const [sort, setSort] = useState("name");
  const shown = useMemo(() => {
    if (!repos.data) return [];
    const needle = q.trim().toLowerCase();
    return repos.data
      .filter((r) => (owner === "all" || r.owner === owner) && r.name.toLowerCase().includes(needle))
      .sort((a, b) => (sort === "name" ? `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`) : b.created_at - a.created_at));
  }, [repos.data, q, owner, sort]);
  if (!me.accountId) return <GlobalPage title="Repos"><NeedsAccountId /></GlobalPage>;
  return (
    <GlobalPage title="Repos" actions={<Button href="/cloud/new">New repo</Button>}>
      <div class="code-filter">
        <FilterBar query={q} onQuery={setQ} placeholder="Find a repo" sort={{ value: sort, onChange: setSort, options: [["name", "Name"], ["new", "Newest"]] }} />
        <Select class="code-select" value={owner} onChange={(e) => setOwner(e.currentTarget.value)} aria-label="Owner">
          <option value="all">All owners</option>
          {me.owners.map((o) => (
            <option value={o.name} key={o.name}>
              {o.name}
            </option>
          ))}
        </Select>
      </div>
      {repos.error ? (
        <ErrorState error={repos.error} onRetry={repos.reload} what="Your repos" />
      ) : !repos.data ? (
        <Loading rows={5} label="Loading repos" />
      ) : repos.data.length === 0 ? (
        <Empty title="No repos yet" action={{ label: "New repo", href: "/cloud/new" }} />
      ) : shown.length === 0 ? (
        <Empty title="No repo matches" />
      ) : (
        <List label="Repos">
          {shown.map((r) => (
            <Row key={`${r.owner}/${r.name}`} href={repoPath(r.owner, r.name)} mark={<RepoMark name={r.name} />} title={r.name} meta={[r.owner, r.kind === "org" ? "organization" : null]} end={<RowEnd r={r} onDone={repos.reload} />} />
          ))}
        </List>
      )}
    </GlobalPage>
  );
}

const PERSON_TABS = [
  ["overview", "Overview", "overview"],
  ["repositories", "Repositories", "repo"],
  ["projects", "Projects", "table"],
  ["organizations", "Organizations", "account"],
];
const ORG_TABS = [
  ["overview", "Overview", "overview"],
  ["repositories", "Repositories", "repo"],
  ["projects", "Projects", "table"],
  ["people", "People", "account"],
  ["teams", "Teams", "entity"],
];

/** /cloud/<owner>[?tab=…]: a person's own page (only they reach it) or an organization's page (its members reach it), in tabs. */
export function Owner({ me, owner }) {
  const repos = useData(() => api(`/api/code/repos?owner=${enc(owner)}`), owner);
  const isOrg = repos.data?.kind === "org";
  const org = useData(() => (isOrg ? api(`/api/code/orgs/${enc(owner)}`) : Promise.resolve(null)), `${owner}-${isOrg}`);
  if (repos.error && repos.error.status === 404) return <GlobalPage title="Not found"><NotFound /></GlobalPage>;
  const admin = repos.data?.level === "admin";
  const canCreate = me.owners.some((o) => o.name.toLowerCase() === owner.toLowerCase() && o.mayCreate);
  const tabs = isOrg ? ORG_TABS : PERSON_TABS;
  const asked = new URLSearchParams(location.search).get("tab") || "overview";
  const tab = tabs.some((t) => t[0] === asked) ? asked : "overview";
  const name = repos.data?.owner || owner;
  const props = { me, owner: name, repos, org, admin, isOrg };
  return (
    <GlobalPage
      title={name}
      actions={
        <span class="code-actions">
          {isOrg && admin ? (
            <Button variant="secondary" href={`/cloud/organizations/${enc(name)}`}>
              Settings
            </Button>
          ) : null}
          {canCreate ? <Button href={`/cloud/new?owner=${enc(name)}`}>New repo</Button> : null}
        </span>
      }
    >
      <nav class="code-tabs code-ownertabs" aria-label={`${name} sections`}>
        {tabs.map(([id, label, icon]) => (
          <a key={id} href={`/cloud/${enc(name)}${id === "overview" ? "" : `?tab=${id}`}`} aria-current={id === tab ? "page" : undefined}>
            <Icon name={icon} size={16} />
            {label}
            {id === "repositories" && repos.data ? <span class="code-tabs-count">{repos.data.repos.length}</span> : null}
            {id === "people" && org.data ? <span class="code-tabs-count">{org.data.members.length}</span> : null}
          </a>
        ))}
      </nav>
      {repos.error ? (
        <ErrorState error={repos.error} onRetry={repos.reload} what={name} />
      ) : !repos.data ? (
        <Loading rows={4} label="Loading" />
      ) : tab === "repositories" ? (
        <OwnerRepos {...props} />
      ) : tab === "projects" ? (
        <OwnerProjects {...props} />
      ) : tab === "organizations" ? (
        <OwnerOrgs {...props} />
      ) : tab === "people" ? (
        <OwnerPeople {...props} />
      ) : tab === "teams" ? (
        <OwnerTeams {...props} />
      ) : (
        <OwnerOverview {...props} />
      )}
    </GlobalPage>
  );
}

function RepoRows({ owner, list, level, reload }) {
  return (
    <List label="Repos">
      {list.map((r) => (
        <Row key={r.name} href={repoPath(owner, r.name)} mark={<RepoMark name={r.name} />} title={r.name} meta={[owner]} end={<RowEnd r={{ ...r, owner, level }} onDone={reload} />} />
      ))}
    </List>
  );
}

function OwnerOverview({ me, owner, repos, org, isOrg }) {
  const prefs = usePrefs();
  const s = session();
  const list = [...repos.data.repos].sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, 6);
  const orgs = me.owners.filter((o) => o.kind === "org");
  return (
    <>
      {isOrg ? (
        org.data?.description ? <p class="code-lead">{org.data.description}</p> : null
      ) : (
        <div class="code-profile">
          <span class="code-avatar code-avatar--large" aria-hidden="true">
            {s.hasAvatar && s.avatarUrl ? <img src={s.avatarUrl} alt="" /> : s.initials || "KS"}
          </span>
          <div>
            <p class="code-profile-name">{s.displayName || owner}</p>
            {prefs?.bio ? <p>{prefs.bio}</p> : null}
          </div>
          <Button variant="secondary" href="/cloud/settings/profile">
            Edit profile
          </Button>
        </div>
      )}
      <Facts items={isOrg ? [["Repos", repos.data.repos.length], ["People", org.data ? org.data.members.length : "·"]] : [["Repos", repos.data.repos.length], ["Organizations", orgs.length]]} />
      <section class="code-section" aria-label="Repos">
        <div class="code-toolbar">
          <h2 class="code-section-title">Newest repos</h2>
          {repos.data.repos.length > list.length ? (
            <a class="code-linkbtn" href={`/cloud/${enc(owner)}?tab=repositories`}>
              All {repos.data.repos.length}
            </a>
          ) : null}
        </div>
        {list.length ? <RepoRows owner={owner} list={list} level={repos.data.level} reload={repos.reload} /> : <Empty title="No repos" />}
      </section>
    </>
  );
}

function OwnerRepos({ owner, repos, admin }) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("name");
  const restore = (name) => api(repoApi(owner, name, "restore"), { method: "POST", body: {} }).then(() => (toast(`${name} restored.`), repos.reload()), (e) => toast(e.message, "error"));
  const needle = q.trim().toLowerCase();
  const shown = repos.data.repos.filter((r) => r.name.toLowerCase().includes(needle)).sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : (b.created_at || 0) - (a.created_at || 0)));
  return (
    <>
      <div class="code-filter">
        <FilterBar query={q} onQuery={setQ} placeholder="Find a repo" sort={{ value: sort, onChange: setSort, options: [["name", "Name"], ["new", "Newest"]] }} />
      </div>
      {repos.data.repos.length === 0 ? <Empty title="No repos" /> : shown.length === 0 ? <Empty title="No repo matches" /> : <RepoRows owner={owner} list={shown} level={repos.data.level} reload={repos.reload} />}
      {admin && repos.data.trash?.length ? (
        <section class="code-section" aria-label="Deleted">
          <h2 class="code-section-title">Deleted</h2>
          <List label="Deleted repos">
            {repos.data.trash.map((r) => (
              <Row
                key={r.name}
                mark={<StatusMark status="closed" />}
                title={r.name}
                meta={[`erased ${new Date(r.purge_at).toISOString().slice(0, 10)}`]}
                end={
                  <Button variant="secondary" onClick={() => restore(r.name)}>
                    Restore
                  </Button>
                }
              />
            ))}
          </List>
        </section>
      ) : null}
    </>
  );
}

/** Every project in the owner's repos (the first 30 repos), newest first. */
function OwnerProjects({ owner, repos }) {
  const names = repos.data.repos.slice(0, 30).map((r) => r.name);
  const boards = useData(
    () => Promise.all(names.map((n) => api(repoApi(owner, n, "projects")).then((d) => d.boards.map((b) => ({ ...b, repo: n })), () => []))).then((all) => all.flat().sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))),
    `${owner}-projects-${names.join(",")}`,
  );
  if (boards.error) return <ErrorState error={boards.error} onRetry={boards.reload} what="Projects" />;
  if (!boards.data) return <Loading rows={3} />;
  if (!boards.data.length) return <Empty title="No projects" />;
  return (
    <List label="Projects">
      {boards.data.map((b) => (
        <Row key={`${b.repo}-${b.id}`} href={`${repoPath(owner, b.repo, "projects")}/${b.id}`} mark={<Icon name="table" size={16} />} title={b.name} meta={[b.repo, `${b.cards} ${b.cards === 1 ? "card" : "cards"}`]} end={ago(b.updated_at)} />
      ))}
    </List>
  );
}

function OwnerOrgs({ me }) {
  const orgs = me.owners.filter((o) => o.kind === "org");
  if (!orgs.length) return <Empty title="No organizations" action={{ label: "New organization", href: "/cloud/organizations/new" }} />;
  return (
    <List label="Organizations">
      {orgs.map((o) => (
        <Row key={o.name} href={`/cloud/${enc(o.name)}`} mark={<RepoMark name={o.name} />} title={o.name} meta={[o.role]} />
      ))}
    </List>
  );
}

function OwnerTeams({ owner, admin }) {
  const data = useData(() => api(`/api/code/orgs/${enc(owner)}/teams`), `${owner}-teams`);
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what="Teams" />;
  if (!data.data) return <Loading rows={3} />;
  return (
    <>
      {admin ? (
        <p>
          <Button variant="secondary" href={`/cloud/organizations/${enc(owner)}/teams`}>
            Manage teams
          </Button>
        </p>
      ) : null}
      {!data.data.teams.length ? (
        <Empty title="No teams" />
      ) : (
        <List label="Teams">
          {data.data.teams.map((t) => (
            <Row key={t.id} mark={<RepoMark name={t.name} />} title={t.name} meta={[t.members.map((m) => m.accountId).join(", ") || "no members", ...t.repos.map((r) => `${r.repo} · ${r.level}`)]} />
          ))}
        </List>
      )}
    </>
  );
}

function OwnerPeople({ owner, org, admin }) {
  if (org.error) return <ErrorState error={org.error} onRetry={org.reload} what="People" />;
  if (!org.data) return <Loading rows={3} />;
  return (
    <>
      {admin ? (
        <p>
          <Button variant="secondary" href={`/cloud/organizations/${enc(owner)}/members`}>
            Manage members
          </Button>
        </p>
      ) : null}
      <List label="People">
        {org.data.members.map((m) => (
          <Row key={m.accountId} mark={<RepoMark name={m.accountId} />} title={m.name} meta={[m.accountId, m.role]} />
        ))}
      </List>
    </>
  );
}
