/**
 * Insights (plan Phase 3, redesign R6), each on its own page: Pulse (the last week or month), contributors, the community files, commits,
 * lines added and removed, languages over the default branch's last 52 weeks, the dependency graph (packages by lockfile), the network of
 * branches, runner time, what agents did, and (for writers) traffic: views and clones over 14 days. Each chart has its numbers beside it.
 *   /cloud/<o>/<r>/insights[/contributors|/community|/commits|/frequency|/languages|/dependencies|/network|/runners|/agents|/traffic]
 */
import { useMemo, useState } from "preact/hooks";
import { api, ago, bytes, repoApi, repoPath } from "../lib.js";
import { RepoFrame } from "../components/frame.jsx";
import { Button, Empty, ErrorState, Facts, List, Loading, NotFound, Row, StatusMark, Toggle } from "../components/ui.jsx";
import { useData } from "./common.jsx";
import { Graph } from "./code-more.jsx";
import { Forks } from "./forks.jsx";

const WEEK = 7 * 24 * 3600 * 1000;
const day = (t) => new Date(t).toISOString().slice(0, 10);

/** Bars, weekly unless `step` says otherwise; `down` draws a second series below the line (removed lines). */
function Bars({ label, up, down, since, unit, step = WEEK }) {
  const max = Math.max(1, ...up, ...(down || []));
  const W = 520;
  const H = down ? 120 : 80;
  const mid = down ? H / 2 : H;
  const bw = W / up.length;
  return (
    <figure class="code-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} preserveAspectRatio="none">
        {up.map((v, i) => {
          const h = (v / max) * (mid - 2);
          return v ? (
            <rect key={`u${i}`} x={i * bw + 1} y={mid - h} width={bw - 2} height={h} class="code-chart-bar">
              <title>{`${day(since + i * step)}: ${v}${unit ? ` ${unit}` : ""}`}</title>
            </rect>
          ) : null;
        })}
        {(down || []).map((v, i) => {
          const h = (v / max) * (mid - 2);
          return v ? (
            <rect key={`d${i}`} x={i * bw + 1} y={mid} width={bw - 2} height={h} class="code-chart-bar code-chart-bar--down">
              <title>{`${day(since + i * step)}: −${v}`}</title>
            </rect>
          ) : null;
        })}
        <line x1="0" x2={W} y1={mid} y2={mid} class="code-chart-axis" />
      </svg>
      <figcaption class="code-mono">
        {day(since)} — {day(since + (up.length - (step === WEEK ? 0 : 1)) * step)}
      </figcaption>
    </figure>
  );
}

const PAGES = [
  ["", "Pulse"],
  ["contributors", "Contributors"],
  ["community", "Community"],
  ["commits", "Commits"],
  ["frequency", "Code frequency"],
  ["languages", "Languages"],
  ["dependencies", "Dependency graph"],
  ["network", "Network"],
  ["runners", "Runner time"],
  ["agents", "Agents"],
  ["forks", "Forks"],
  ["stargazers", "Stargazers"],
  ["watchers", "Watchers"],
  ["traffic", "Traffic"],
];
const WRITE = new Set(["write", "maintain", "admin"]);
const NEEDS_STATS = new Set(["contributors", "commits", "frequency", "languages", "runners"]);

export function InsightsSection({ owner, repo, info, rest = [] }) {
  const [part, more] = rest;
  const shown = PAGES.filter(([p]) => p !== "traffic" || WRITE.has(info.level));
  const page = shown.some(([p]) => p === (part || "")) && !more ? part || "" : null;
  const base = repoPath(owner, repo, "insights");
  let body;
  if (page === null) body = <NotFound />;
  else if (NEEDS_STATS.has(page)) body = <Stats owner={owner} repo={repo} page={page} />;
  else if (page === "") body = <Pulse owner={owner} repo={repo} />;
  else if (page === "community") body = <Community owner={owner} repo={repo} info={info} />;
  else if (page === "dependencies") body = <DependencyGraph owner={owner} repo={repo} />;
  else if (page === "forks") body = <Forks owner={owner} repo={repo} />;
  else if (page === "stargazers" || page === "watchers") body = <People owner={owner} repo={repo} what={page} key={page} />;
  else if (page === "traffic") body = <Traffic owner={owner} repo={repo} />;
  else if (page === "network") body = <Graph owner={owner} repo={repo} base={repoPath(owner, repo, "code")} />;
  else body = <AgentInsights owner={owner} repo={repo} />;
  return (
    <RepoFrame owner={owner} repo={repo} section="insights">
      <nav class="code-subnav code-scroll" aria-label="Insights">
        {shown.map(([p, label]) => (
          <a key={p} href={`${base}${p ? `/${p}` : ""}`} aria-current={p === page ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {body}
    </RepoFrame>
  );
}

/** Traffic: the repo's page opened, and git fetches, per day over 14 days, with how many different people. */
function Traffic({ owner, repo }) {
  const d = useData(() => api(repoApi(owner, repo, "traffic")), `${owner}/${repo}:traffic`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Traffic" />;
  if (!d.data) return <Loading rows={4} label="Counting" />;
  const part = (title, x, unit) => (
    <section class="code-section" aria-label={title}>
      <h2 class="code-section-title">{title}</h2>
      <Facts items={[["Total", String(x.count)], ["People", String(x.uniques)]]} />
      <Bars label={`${title} per day`} up={x.days.map((v) => v.count)} since={Date.parse(`${x.days[0].day}T00:00:00Z`)} step={DAY} unit={unit} />
    </section>
  );
  return (
    <>
      {part("Views", d.data.views, "views")}
      {part("Clones", d.data.clones, "clones")}
    </>
  );
}

/** The pages drawn from the default branch's statistics (hub insights). */
function Stats({ owner, repo, page }) {
  const d = useData(() => api(repoApi(owner, repo, "insights")), `${owner}/${repo}:insights`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Insights" />;
  if (!d.data) return <Loading rows={6} label="Counting" />;
  const x = d.data;
  if (page === "commits") {
    const year = x.commits.reduce((a, b) => a + b, 0);
    return (
      <>
        <Facts items={[["Commits", String(x.total)], ["This year", String(year)], ["Branch", x.branch]]} />
        <Bars label="Commits per week" up={x.commits} since={x.since} unit="commits" />
      </>
    );
  }
  if (page === "frequency") {
    const added = x.frequency.reduce((n, f) => n + f.added, 0);
    const removed = x.frequency.reduce((n, f) => n + f.removed, 0);
    return (
      <>
        <Facts items={[["Added", `+${added}`], ["Removed", `−${removed}`]]} />
        <Bars label="Lines added and removed per week" up={x.frequency.map((f) => f.added)} down={x.frequency.map((f) => f.removed)} since={x.since} unit="added" />
      </>
    );
  }
  if (page === "runners") {
    const runner = x.runner.reduce((a, b) => a + b, 0);
    return (
      <>
        <Facts items={[["Runner time", `${Math.round(runner / 60)} min`]]} />
        <Bars label="Runner minutes per week" up={x.runner.map((s) => Math.round(s / 60))} since={x.since} unit="min" />
        <p>
          <Button variant="secondary" href={`${repoPath(owner, repo, "actions")}/usage`}>
            Usage by workflow
          </Button>
        </p>
      </>
    );
  }
  if (page === "languages") {
    const langTotal = x.languages.reduce((a, l) => a + l.bytes, 0) || 1;
    if (!x.languages.length) return <Empty title="No code yet" />;
    return (
      <>
        <div class="code-langbar" role="img" aria-label="Languages by size">
          {x.languages.map((l, i) => (
            <span key={l.name} style={{ flexGrow: l.bytes, opacity: 1 - Math.min(i, 6) * 0.13 }} title={`${l.name} ${((l.bytes / langTotal) * 100).toFixed(1)}%`} />
          ))}
        </div>
        <div class="code-scroll">
          <table class="data-table code-table">
            <tbody>
              {x.languages.map((l) => (
                <tr key={l.name}>
                  <td>{l.name}</td>
                  <td class="code-num">{((l.bytes / langTotal) * 100).toFixed(1)}%</td>
                  <td class="code-num code-mono code-col-secondary">{bytes(l.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }
  return (
    <>
      <Facts items={[["Contributors", String(x.contributors.length)], ["Commits", String(x.total)]]} />
      <div class="code-scroll">
        <table class="data-table code-table">
          <thead>
            <tr>
              <th>Name</th>
              <th class="code-num">Commits</th>
              <th class="code-col-secondary">Last</th>
            </tr>
          </thead>
          <tbody>
            {x.contributors.map((c) => (
              <tr key={c.name}>
                <td>{c.name}</td>
                <td class="code-num">{c.commits}</td>
                <td class="code-mono code-col-secondary">{c.last ? ago(c.last) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        <Button variant="secondary" href={`${repoPath(owner, repo, "code")}/contributors`}>
          By path
        </Button>
      </p>
    </>
  );
}

const DAY = 24 * 3600 * 1000;

/** The last week or month: issues and pull requests opened, closed and merged, and commits on the default branch by whom. */
function Pulse({ owner, repo }) {
  const [days, setDays] = useState(7);
  const d = useData(
    () =>
      Promise.all([
        api(`${repoApi(owner, repo, "issues")}?state=all&sort=updated&limit=100`),
        api(`${repoApi(owner, repo, "pulls")}?state=all&sort=updated&limit=100`),
        api(`${repoApi(owner, repo, "log")}?limit=300`),
      ]),
    `${owner}/${repo}:pulse`,
  );
  const x = useMemo(() => {
    if (!d.data) return null;
    const since = Date.now() - days * DAY;
    const [issues, pulls, log] = d.data;
    const commits = log.commits.filter((c) => c.at >= since);
    const authors = new Map();
    for (const c of commits) authors.set(c.author, (authors.get(c.author) || 0) + 1);
    return {
      opened: issues.issues.filter((i) => i.created_at >= since),
      closed: issues.issues.filter((i) => i.state === "closed" && (i.closed_at || 0) >= since),
      pullsOpened: pulls.pulls.filter((p) => p.created_at >= since),
      merged: pulls.pulls.filter((p) => p.state === "merged" && (p.updated_at || 0) >= since),
      commits,
      authors: [...authors].sort((a, b) => b[1] - a[1]),
    };
  }, [d.data, days]);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Pulse" />;
  if (!x) return <Loading rows={6} />;
  const row = (kind) => (i) => <Row key={i.number} href={`${repoPath(owner, repo, kind)}/${i.number}`} mark={<StatusMark status={i.state === "merged" ? "merged" : i.state === "open" ? "open" : "closed"} />} title={i.title} meta={[`#${i.number}`, i.author.name]} end={ago(i.updated_at)} />;
  return (
    <>
      <div class="code-toolbar">
        <Toggle label="Period" value={days} onChange={setDays} options={[[7, "Week"], [30, "Month"]]} />
      </div>
      <Facts items={[["Merged", x.merged.length], ["Pull requests opened", x.pullsOpened.length], ["Issues closed", x.closed.length], ["Issues opened", x.opened.length], ["Commits", x.commits.length], ["Authors", x.authors.length]]} />
      {x.merged.length ? (
        <section class="code-section" aria-label="Merged">
          <h2 class="code-section-title">Merged</h2>
          <List label="Merged">{x.merged.map(row("pulls"))}</List>
        </section>
      ) : null}
      {x.closed.length ? (
        <section class="code-section" aria-label="Closed issues">
          <h2 class="code-section-title">Closed issues</h2>
          <List label="Closed issues">{x.closed.map(row("issues"))}</List>
        </section>
      ) : null}
      {x.opened.length ? (
        <section class="code-section" aria-label="New issues">
          <h2 class="code-section-title">New issues</h2>
          <List label="New issues">{x.opened.map(row("issues"))}</List>
        </section>
      ) : null}
      {x.authors.length ? (
        <section class="code-section" aria-label="Authors">
          <h2 class="code-section-title">Commits by</h2>
          <List label="Authors">
            {x.authors.map(([name, n]) => (
              <Row key={name} mark={<span class="code-mono">{name.slice(0, 2).toUpperCase()}</span>} title={name} end={`${n} ${n === 1 ? "commit" : "commits"}`} />
            ))}
          </List>
        </section>
      ) : null}
      {!x.merged.length && !x.closed.length && !x.opened.length && !x.commits.length ? <Empty title="Quiet" /> : null}
    </>
  );
}

const COMMUNITY = [
  ["README", /^README(\.|$)/i],
  ["License", /^(LICEN[CS]E|COPYING)(\.|$)/i],
  ["Contributing", /^CONTRIBUTING(\.|$)/i],
  ["Code of conduct", /^CODE_OF_CONDUCT(\.|$)/i],
  ["Security policy", /^SECURITY(\.|$)/i],
];

/** The files a project's community looks for, at the root or under .cloud/ or .github/, and whether issue templates and a description exist. */
function Community({ owner, repo, info }) {
  const d = useData(async () => {
    const at = async (path) => (await api(`${repoApi(owner, repo, "tree")}?path=${encodeURIComponent(path)}`).catch(() => null))?.entries || [];
    const [root, cloudDir, gh] = await Promise.all([at(""), at(".cloud"), at(".github")]);
    const tpl = (await at(".cloud/ISSUE_TEMPLATE")).length || (await at(".github/ISSUE_TEMPLATE")).length;
    return { files: [...root, ...cloudDir, ...gh].filter((e) => e.kind === "file"), templates: tpl };
  }, `${owner}/${repo}:community`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Community" />;
  if (!d.data) return <Loading rows={6} />;
  const code = repoPath(owner, repo, "code");
  const items = [
    ...COMMUNITY.map(([label, re]) => {
      const f = d.data.files.find((e) => re.test(e.name));
      return { label, ok: Boolean(f), href: f ? `${code}/blob?path=${encodeURIComponent(f.path)}` : `${code}/new` };
    }),
    { label: "Issue templates", ok: d.data.templates > 0, href: `${repoPath(owner, repo, "issues")}/templates` },
    { label: "Description", ok: Boolean(info?.description), href: repoPath(owner, repo, "settings") },
  ];
  const done = items.filter((i) => i.ok).length;
  return (
    <>
      <Facts items={[["Done", `${done} of ${items.length}`]]} />
      <List label="Community">
        {items.map((i) => (
          <Row key={i.label} href={i.href} mark={<StatusMark status={i.ok ? "passed" : "closed"} />} title={i.label} meta={[i.ok ? "there" : "missing"]} />
        ))}
      </List>
    </>
  );
}

/** The packages of the default branch, by lockfile. */
function DependencyGraph({ owner, repo }) {
  const d = useData(() => api(repoApi(owner, repo, "security/packages")), `${owner}/${repo}:packages`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Dependencies" />;
  if (!d.data) return <Loading rows={6} />;
  if (!d.data.packages.length) return <Empty title="No lockfiles" />;
  const by = new Map();
  for (const p of d.data.packages) by.set(p.path, [...(by.get(p.path) || []), p]);
  const sec = repoPath(owner, repo, "security");
  return (
    <>
      <Facts items={[["Packages", d.data.packages.length], ["Lockfiles", by.size], ["With advisories", d.data.packages.filter((p) => p.open).length]]} />
      {[...by].map(([path, list]) => (
        <section class="code-section" key={path} aria-label={path}>
          <h2 class="code-section-title">
            {path} <span class="code-mono">{list[0].ecosystem} · {list.length}</span>
          </h2>
          <List label={path}>
            {list.slice(0, 100).map((p) => (
              <Row key={`${p.name}@${p.version}`} href={p.open ? `${sec}/dependencies` : undefined} mark={<StatusMark status={p.open ? "failed" : "passed"} />} title={p.name} meta={[p.version, p.open ? `${p.open} open` : null]} />
            ))}
          </List>
          {list.length > 100 ? (
            <p class="code-mono">
              <a href={`${sec}/packages`}>All {list.length}</a>
            </p>
          ) : null}
        </section>
      ))}
    </>
  );
}

/** Each agent in this repo, and what it has made here. */
function AgentInsights({ owner, repo }) {
  const d = useData(() => api(repoApi(owner, repo, "agents")), `${owner}/${repo}:agents`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what="Agents" />;
  if (!d.data) return <Loading rows={3} />;
  const list = d.data.agents;
  if (!list.length) return <Empty title="No agents" />;
  const base = repoPath(owner, repo, "agents");
  return (
    <>
      <Facts items={[["Agents", list.length], ["Branches", list.reduce((n, a) => n + a.branches.length, 0)], ["Pull requests", list.reduce((n, a) => n + a.pulls.length, 0)], ["Jobs", list.reduce((n, a) => n + a.jobs.length, 0)]]} />
      <List label="Agents">
        {list.map((a) => (
          <Row
            key={a.family}
            href={`${base}/${encodeURIComponent(a.id)}`}
            mark={<StatusMark status={a.paused ? "draft" : a.level ? "open" : "closed"} />}
            title={a.name}
            meta={[a.person.name, `${a.branches.length} branches`, `${a.pulls.length} pull requests`, `${a.jobs.length} jobs`]}
            end={
              <span>
                {a.pulls.filter((p) => p.state === "merged").length} merged
              </span>
            }
          />
        ))}
      </List>
      <p>
        <Button variant="secondary" href={`${base}/activity`}>
          Activity
        </Button>
      </p>
    </>
  );
}

/** Who starred the repo, or who watches all its activity. */
function People({ owner, repo, what }) {
  const d = useData(() => api(repoApi(owner, repo, what)), `${owner}/${repo}:${what}`);
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} what={what === "stargazers" ? "Stargazers" : "Watchers"} />;
  if (!d.data) return <Loading rows={3} />;
  const list = what === "stargazers" ? d.data.people : d.data.watchers;
  if (!list.length) return <Empty title={what === "stargazers" ? "No stars yet" : "Nobody watches all activity"} />;
  return (
    <List label={what === "stargazers" ? "Stargazers" : "Watchers"}>
      {list.map((p) => (
        <Row key={p.accountId} href={`/cloud/${encodeURIComponent(p.accountId)}`} mark={<span class="code-mono">{p.accountId.slice(0, 2).toUpperCase()}</span>} title={p.name} meta={[p.accountId]} />
      ))}
    </List>
  );
}
