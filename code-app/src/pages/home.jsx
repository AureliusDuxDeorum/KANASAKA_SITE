/** Code home: invitations waiting, figures, recently opened repos, quick actions, a search over every repo you can reach, and activity. */
import { useMemo, useState } from "preact/hooks";
import { api, ago, enc, recentRepos, repoPath } from "../lib.js";
import { GlobalPage } from "../components/frame.jsx";
import { Button, Empty, ErrorState, Facts, FilterBar, List, Loading, RepoMark, Row, StatusMark, toast } from "../components/ui.jsx";
import { DeleteRepoX, NeedsAccountId, useData } from "./common.jsx";

const JOB_STATUS = { queued: "running", running: "running", done: "passed", failed: "failed", timeout: "failed", error: "failed", stopped: "closed" };

/** Every repo the person can reach, across their owners. */
export async function allRepos(me) {
  const lists = await Promise.all(me.owners.map((o) => api(`/api/code/repos?owner=${enc(o.name)}`).catch(() => ({ owner: o.name, repos: [], trash: [] }))));
  return lists.flatMap((l) => l.repos.map((r) => ({ ...r, owner: l.owner, kind: l.kind, level: l.level })));
}

export function Home({ me, refreshMe }) {
  const repos = useData(() => allRepos(me), me.owners.map((o) => o.name).join(","));
  const jobs = useData(() => Promise.all(me.owners.map((o) => api(`/api/code/jobs/${enc(o.name)}?limit=10`).then((j) => j.jobs.map((x) => ({ ...x, owner: o.name })), () => []))).then((l) => l.flat().sort((a, b) => b.created_at - a.created_at).slice(0, 15)), me.owners.length);
  const mine = useData(() => (me.accountId ? api(`/api/code/jobs/${enc(me.accountId)}?limit=1`) : Promise.resolve(null)), me.accountId);
  const invites = useData(() => api("/api/code/invites"), "invites");
  const [q, setQ] = useState("");
  const recent = useMemo(() => {
    if (!repos.data) return [];
    const have = new Set(repos.data.map((r) => `${r.owner}/${r.name}`));
    const seen = recentRepos().filter((r) => have.has(`${r.owner}/${r.repo}`)).map((r) => ({ owner: r.owner, name: r.repo, at: r.at }));
    const fill = [...repos.data].sort((a, b) => b.created_at - a.created_at).filter((r) => !seen.some((s) => s.owner === r.owner && s.name === r.name)).map((r) => ({ owner: r.owner, name: r.name, at: r.created_at }));
    return [...seen, ...fill].slice(0, 6);
  }, [repos.data]);
  const found = useMemo(() => (repos.data && q.trim() ? repos.data.filter((r) => `${r.owner}/${r.name}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 20) : []), [repos.data, q]);
  const answer = (org, a) =>
    api(`/api/code/invites/${enc(org)}/${a}`, { method: "POST", body: {} }).then(
      () => (toast(a === "accept" ? `You joined ${org}.` : "Declined."), invites.reload(), refreshMe()),
      (e) => toast(e.message, "error"),
    );

  if (!me.accountId) return <GlobalPage title="KS_Cloud"><NeedsAccountId /></GlobalPage>;
  const orgs = me.owners.filter((o) => o.kind === "org");
  return (
    <GlobalPage
      title="KS_Cloud"
      actions={
        <span class="code-actions">
          <Button variant="secondary" href="/cloud/organizations/new">
            New organization
          </Button>
          <Button href="/cloud/new">New repo</Button>
        </span>
      }
    >
      {invites.data && invites.data.invites.length ? (
        <section class="code-section code-section--first" aria-label="Invitations">
          <h2 class="code-section-title">Invitations</h2>
          <List label="Invitations">
            {invites.data.invites.map((i) => (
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
        </section>
      ) : null}
      <Facts
        items={[
          ["Repos", repos.data ? repos.data.length : "·"],
          ["Organizations", orgs.length],
          ["Running", mine.data ? mine.data.usage.running : "·"],
          ["Your runner time", mine.data ? `${Math.round(mine.data.usage.seconds / 60)} / ${Math.round(mine.data.usage.limit / 60)} min` : "·"],
        ]}
      />
      <section class="code-section" aria-label="Find a repo">
        <h2 class="code-section-title">Find a repo</h2>
        <FilterBar query={q} onQuery={setQ} placeholder="owner/name" />
        {q.trim() ? (
          found.length ? (
            <List label="Matching repos">
              {found.map((r) => (
                <Row key={`${r.owner}/${r.name}`} href={repoPath(r.owner, r.name)} mark={<RepoMark name={r.name} />} title={`${r.owner}/${r.name}`} end={<RowEnd r={r} onDone={repos.reload} />} />
              ))}
            </List>
          ) : (
            <Empty title="No repo matches" />
          )
        ) : null}
      </section>
      <section class="code-section" aria-label="Recent">
        <h2 class="code-section-title">Recent</h2>
        {repos.error ? (
          <ErrorState error={repos.error} onRetry={repos.reload} what="Your repos" />
        ) : !repos.data ? (
          <Loading rows={3} label="Loading repos" />
        ) : recent.length === 0 ? (
          <Empty title="No repos yet" action={{ label: "New repo", href: "/cloud/new" }} />
        ) : (
          <List label="Recent repos">
            {recent.map((r) => (
              <Row key={`${r.owner}/${r.name}`} href={repoPath(r.owner, r.name)} mark={<RepoMark name={r.name} />} title={r.name} meta={[r.owner]} end={ago(r.at)} />
            ))}
          </List>
        )}
      </section>
      <section class="code-section" aria-label="Activity">
        <h2 class="code-section-title">Activity</h2>
        {jobs.error ? (
          <ErrorState error={jobs.error} onRetry={jobs.reload} what="Activity" />
        ) : !jobs.data ? (
          <Loading rows={3} label="Loading activity" />
        ) : jobs.data.length === 0 ? (
          <Empty title="Nothing yet" />
        ) : (
          <List label="Activity">
            {jobs.data.map((j) => (
              <Row key={j.id} href={repoPath(j.owner, j.repo, "actions")} mark={<StatusMark status={JOB_STATUS[j.status] || "open"} />} title={j.command} meta={[`${j.owner}/${j.repo}`, j.branch, j.status]} end={ago(j.created_at)} />
            ))}
          </List>
        )}
      </section>
    </GlobalPage>
  );
}

/** A repo row's end: when it was made, and the X to delete it where this person may (their own repos; an organization's as its admin). */
export function RowEnd({ r, onDone }) {
  return (
    <span class="code-actions code-row-tail">
      <span>{ago(r.created_at)}</span>
      {r.level === "admin" ? <DeleteRepoX owner={r.owner} repo={r.name} onDone={onDone} /> : null}
    </span>
  );
}
