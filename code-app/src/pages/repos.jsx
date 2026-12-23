/** The repo directory (every repo you can reach, by owner) and an owner's page (a person's repos, or an organization's repos and members). */
import { useMemo, useState } from "preact/hooks";
import { api, ago, enc, repoApi, repoPath } from "../lib.js";
import { GlobalPage } from "../components/frame.jsx";
import { Button, Empty, ErrorState, FilterBar, List, Loading, NotFound, RepoMark, Row, Select, StatusMark, toast } from "../components/ui.jsx";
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
    <GlobalPage title="Repos" actions={<Button href="/code/new">New repo</Button>}>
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
        <Empty title="No repos yet" action={{ label: "New repo", href: "/code/new" }} />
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

/** /code/<owner>: a person's own page (only they reach it) or an organization's page (its members reach it). */
export function Owner({ me, owner }) {
  const repos = useData(() => api(`/api/code/repos?owner=${enc(owner)}`), owner);
  const isOrg = repos.data?.kind === "org";
  const org = useData(() => (isOrg ? api(`/api/code/orgs/${enc(owner)}`) : Promise.resolve(null)), `${owner}-${isOrg}`);
  const restore = (name) => api(repoApi(owner, name, "restore"), { method: "POST", body: {} }).then(() => (toast(`${name} restored.`), repos.reload()), (e) => toast(e.message, "error"));
  if (repos.error && repos.error.status === 404) return <GlobalPage title="Not found"><NotFound /></GlobalPage>;
  const admin = repos.data?.level === "admin";
  const canCreate = me.owners.some((o) => o.name.toLowerCase() === owner.toLowerCase() && o.mayCreate);
  return (
    <GlobalPage
      title={repos.data?.owner || owner}
      actions={
        <span class="code-actions">
          {isOrg && admin ? (
            <Button variant="secondary" href={`/code/organizations/${enc(owner)}`}>
              Settings
            </Button>
          ) : null}
          {canCreate ? <Button href={`/code/new?owner=${enc(owner)}`}>New repo</Button> : null}
        </span>
      }
    >
      {org.data?.description ? <p class="code-lead">{org.data.description}</p> : null}
      {repos.error ? (
        <ErrorState error={repos.error} onRetry={repos.reload} what="The repos" />
      ) : !repos.data ? (
        <Loading rows={4} label="Loading repos" />
      ) : repos.data.repos.length === 0 ? (
        <Empty title="No repos" />
      ) : (
        <List label="Repos">
          {repos.data.repos.map((r) => (
            <Row key={r.name} href={repoPath(owner, r.name)} mark={<RepoMark name={r.name} />} title={r.name} meta={[repos.data.owner]} end={<RowEnd r={{ ...r, owner: repos.data.owner, level: repos.data.level }} onDone={repos.reload} />} />
          ))}
        </List>
      )}
      {isOrg && org.data ? (
        <section class="code-section" aria-label="Members">
          <h2 class="code-section-title">Members</h2>
          <List label="Members">
            {org.data.members.map((m) => (
              <Row key={m.accountId} mark={<RepoMark name={m.accountId} />} title={m.name} meta={[m.accountId, m.role]} />
            ))}
          </List>
        </section>
      ) : null}
      {admin && repos.data?.trash?.length ? (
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
    </GlobalPage>
  );
}
