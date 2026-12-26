/**
 * Code's global pages beyond the inbox (plan docs/plans/2026-12-23-code-redesign.md, Phase R7): issues and pull requests across every repo
 * you can open (created by you, assigned to you, mentioning you, closed or merged, review requests), search in issues and pull requests,
 * every project, and your organizations. Lists across repos read the first 30 repos, newest change first.
 *   /cloud/issues[/created|/assigned|/mentioned|/closed]     /cloud/pulls[/created|/assigned|/review-requests|/mentioned|/merged]
 *   /cloud/search[/code|/issues|/pulls]?q=     /cloud/projects     /cloud/organizations
 */
import { useEffect, useMemo, useState } from "preact/hooks";
import { ago, api, enc, repoApi, repoPath } from "../lib.js";
import { GlobalPage } from "../components/frame.jsx";
import { Button, Empty, ErrorState, FilterBar, Icon, List, Loading, RepoMark, Row, StatusMark } from "../components/ui.jsx";
import { useData } from "./common.jsx";
import { allRepos } from "./home.jsx";
import { InboxPage } from "./inbox.jsx";
import { Search } from "./search.jsx";
import { SearchHits } from "./code-more.jsx";

const REPO_LIMIT = 30;

export const ISSUE_VIEWS = [
  ["", "Inbox"],
  ["created", "Created by you"],
  ["assigned", "Assigned to you"],
  ["mentioned", "Mentioning you"],
  ["closed", "Closed"],
];
export const PULL_VIEWS = [
  ["", "Inbox"],
  ["created", "Created by you"],
  ["assigned", "Assigned to you"],
  ["review-requests", "Review requests"],
  ["mentioned", "Mentioning you"],
  ["merged", "Merged"],
];
const SEARCH_VIEWS = [
  ["", "Repos"],
  ["code", "Code"],
  ["issues", "Issues"],
  ["pulls", "Pull requests"],
];

/** A row of links to a global page's views. */
export function ViewNav({ base, views, view, label }) {
  return (
    <nav class="code-subnav code-scroll" aria-label={label}>
      {views.map(([id, l]) => (
        <a key={id} href={`${base}${id ? `/${id}` : ""}`} aria-current={id === view ? "page" : undefined}>
          {l}
        </a>
      ))}
    </nav>
  );
}

/** What each view asks every repo for (and, for review requests, what it leaves out afterwards). */
function queryFor(kind, view, me) {
  const you = me.userKey;
  if (kind === "issue")
    return { created: { author: you, state: "open" }, assigned: { assignee: you, state: "open" }, mentioned: { mention: you, state: "open" }, closed: { author: you, state: "closed" } }[view];
  return {
    created: { author: you, state: "open" },
    assigned: { assignee: you, state: "open" },
    "review-requests": { state: "open", draft: "0", decision: "none" },
    mentioned: { mention: you, state: "open" },
    merged: { author: you, state: "merged" },
  }[view];
}

/** Issues or pull requests from every repo you can open, one query each, merged newest first. */
function useAcross(me, kind, query, key) {
  return useData(async () => {
    const repos = (await allRepos(me)).slice(0, REPO_LIMIT);
    const what = kind === "issue" ? "issues" : "pulls";
    const params = new URLSearchParams({ ...query, limit: "50" }).toString();
    const lists = await Promise.all(repos.map((r) => api(`${repoApi(r.owner, r.name, what)}?${params}`).then((d) => (d.issues || d.pulls || []).map((i) => ({ ...i, owner: r.owner, repo: r.name })), () => [])));
    return { items: lists.flat().sort((a, b) => b.updated_at - a.updated_at), repos: repos.length };
  }, key);
}

function AcrossList({ data, kind, empty, filter }) {
  if (data.error) return <ErrorState error={data.error} onRetry={data.reload} what={kind === "issue" ? "Issues" : "Pull requests"} />;
  if (!data.data) return <Loading rows={5} />;
  const items = filter ? data.data.items.filter(filter) : data.data.items;
  if (!items.length) return <Empty title={empty} />;
  const section = kind === "issue" ? "issues" : "pulls";
  return (
    <List label={kind === "issue" ? "Issues" : "Pull requests"}>
      {items.map((i) => (
        <Row
          key={`${i.owner}/${i.repo}#${i.number}`}
          href={`${repoPath(i.owner, i.repo, section)}/${i.number}`}
          mark={<StatusMark status={i.state === "merged" ? "merged" : i.state === "closed" ? "closed" : i.draft ? "draft" : "open"} />}
          title={i.title}
          meta={[`${i.owner}/${i.repo} #${i.number}`, ...(i.labels || []), `by ${i.author.name}`]}
          end={`${i.comments ? `${i.comments} · ` : ""}${ago(i.updated_at)}`}
        />
      ))}
    </List>
  );
}

const EMPTY = {
  created: "None of yours",
  assigned: "Nothing assigned to you",
  mentioned: "No mentions of you",
  closed: "Nothing closed",
  "review-requests": "Nothing waits for a review",
  merged: "Nothing merged",
};

/** /cloud/issues and /cloud/pulls: the inbox's view, or one view across every repo. */
export function AcrossPage({ me, kind, view = "" }) {
  const views = kind === "issue" ? ISSUE_VIEWS : PULL_VIEWS;
  const base = kind === "issue" ? "/cloud/issues" : "/cloud/pulls";
  const known = views.some(([id]) => id === view);
  if (!view || !known) return <InboxPage me={me} kind={kind} key={kind} nav={<ViewNav base={base} views={views} view="" label={kind === "issue" ? "Issues" : "Pull requests"} />} />;
  return <AcrossView me={me} kind={kind} view={view} base={base} views={views} key={`${kind}:${view}`} />;
}

function AcrossView({ me, kind, view, base, views }) {
  const data = useAcross(me, kind, queryFor(kind, view, me), `${kind}:${view}:${me.userKey}`);
  return (
    <GlobalPage title={kind === "issue" ? "Issues" : "Pull requests"}>
      <ViewNav base={base} views={views} view={view} label={kind === "issue" ? "Issues" : "Pull requests"} />
      <AcrossList data={data} kind={kind} empty={EMPTY[view]} filter={view === "review-requests" ? (p) => p.author.id !== me.userKey : null} />
    </GlobalPage>
  );
}

/** /cloud/search[/issues|/pulls]: repos (the existing page), or text in issues and pull requests across every repo. */
export function SearchPage({ me, view = "" }) {
  if (!view) return <Search nav={<ViewNav base="/cloud/search" views={SEARCH_VIEWS} view="" label="Search" />} />;
  if (view === "code") return <SearchCodeAcross me={me} />;
  return <SearchAcross me={me} kind={view === "pulls" ? "pull" : "issue"} key={view} view={view} />;
}

/** Code across every repo you can open (each repo's default branch), one query each, repos in order. */
function SearchCodeAcross({ me }) {
  const [text, setText] = useState(new URLSearchParams(location.search).get("q") || "");
  const [q, setQ] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    history.replaceState(null, "", `/cloud/search/code${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  }, [q]);
  const data = useData(async () => {
    if (!q) return [];
    const repos = (await allRepos(me)).slice(0, REPO_LIMIT);
    const lists = await Promise.all(repos.map((r) => api(`${repoApi(r.owner, r.name, "search")}?q=${encodeURIComponent(q)}`).then((d) => d.results.map((f) => ({ ...f, owner: r.owner, repo: r.name, key: `${r.owner}/${r.name}/${f.path}`, label: `${r.owner}/${r.name} · ${f.path}` })), () => [])));
    return lists.flat();
  }, `search:code:${q}`);
  return (
    <GlobalPage title="Search">
      <ViewNav base="/cloud/search" views={SEARCH_VIEWS} view="code" label="Search" />
      <FilterBar query={text} onQuery={setText} placeholder="Search code · path: ext:" />
      {!q ? (
        <Empty title="Type to search" />
      ) : data.error ? (
        <ErrorState error={data.error} onRetry={data.reload} what="Search" />
      ) : !data.data ? (
        <Loading rows={5} label="Searching" />
      ) : !data.data.length ? (
        <Empty title="Nothing matches" />
      ) : (
        <SearchHits hits={data.data} href={(f) => `${repoPath(f.owner, f.repo, "code")}/blob?path=${encodeURIComponent(f.path)}`} />
      )}
    </GlobalPage>
  );
}

function SearchAcross({ me, kind, view }) {
  const [text, setText] = useState(new URLSearchParams(location.search).get("q") || "");
  const [q, setQ] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    history.replaceState(null, "", `/cloud/search/${view}${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  }, [q]);
  const data = useAcross(me, kind, { q, state: "all" }, `search:${kind}:${q}`);
  return (
    <GlobalPage title="Search">
      <ViewNav base="/cloud/search" views={SEARCH_VIEWS} view={view} label="Search" />
      <FilterBar query={text} onQuery={setText} placeholder={kind === "issue" ? "Search issues" : "Search pull requests"} />
      {q ? <AcrossList data={data} kind={kind} empty="Nothing matches" /> : <Empty title="Type to search" />}
    </GlobalPage>
  );
}

/** /cloud/projects: every project in the repos you can open, open ones first. */
export function AllProjects({ me }) {
  const data = useData(async () => {
    const repos = (await allRepos(me)).slice(0, REPO_LIMIT);
    const lists = await Promise.all(repos.map((r) => api(`${repoApi(r.owner, r.name, "projects")}?state=all`).then((d) => d.boards.map((b) => ({ ...b, owner: r.owner, repo: r.name })), () => [])));
    return lists.flat().sort((a, b) => Number(a.closed) - Number(b.closed) || b.updated_at - a.updated_at);
  }, `projects:${me.owners.map((o) => o.name).join(",")}`);
  return (
    <GlobalPage title="Projects">
      {data.error ? (
        <ErrorState error={data.error} onRetry={data.reload} what="Projects" />
      ) : !data.data ? (
        <Loading rows={4} />
      ) : !data.data.length ? (
        <Empty title="No projects" />
      ) : (
        <List label="Projects">
          {data.data.map((b) => (
            <Row
              key={`${b.owner}/${b.repo}/${b.id}`}
              href={`${repoPath(b.owner, b.repo, "projects")}/${b.id}`}
              mark={<Icon name="table" size={16} />}
              title={b.name}
              meta={[`${b.owner}/${b.repo}`, `${b.cards} ${b.cards === 1 ? "card" : "cards"}`, b.closed ? "closed" : null]}
              end={ago(b.updated_at)}
            />
          ))}
        </List>
      )}
    </GlobalPage>
  );
}

/** /cloud/organizations: the organizations you belong to. */
export function Organizations({ me }) {
  const orgs = me.owners.filter((o) => o.kind === "org");
  return (
    <GlobalPage title="Organizations" actions={<Button href="/cloud/organizations/new">New organization</Button>}>
      {!orgs.length ? (
        <Empty title="No organizations" />
      ) : (
        <List label="Organizations">
          {orgs.map((o) => (
            <Row
              key={o.name}
              href={`/cloud/${enc(o.name)}`}
              mark={<RepoMark name={o.name} />}
              title={o.name}
              meta={[o.role, o.mayCreate ? "creates repos" : null]}
              end={
                o.role === "admin" ? (
                  <span class="code-actions" onClick={(e) => e.preventDefault()}>
                    <Button variant="secondary" href={`/cloud/organizations/${enc(o.name)}`}>
                      Settings
                    </Button>
                  </span>
                ) : null
              }
            />
          ))}
        </List>
      )}
    </GlobalPage>
  );
}

/** /cloud/stars: the repos you starred and can still open, newest star first. */
export function Stars() {
  const data = useData(() => api("/api/code/stars"), "stars");
  return (
    <GlobalPage title="Your stars">
      {data.error ? (
        <ErrorState error={data.error} onRetry={data.reload} what="Your stars" />
      ) : !data.data ? (
        <Loading rows={4} />
      ) : !data.data.repos.length ? (
        <Empty title="No stars yet" />
      ) : (
        <List label="Your stars">
          {data.data.repos.map((r) => (
            <Row key={`${r.owner}/${r.name}`} href={repoPath(r.owner, r.name)} mark={<RepoMark name={r.name} />} title={`${r.owner}/${r.name}`} end={ago(Date.parse(r.starred_at.replace(" ", "T") + "Z"))} />
          ))}
        </List>
      )}
    </GlobalPage>
  );
}
