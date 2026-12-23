/**
 * The Code app's pages for Phase 1: Code home, the repo directory, a repo's overview, the design reference, and the shared frame for
 * every page that later phases fill. Each page uses only the components in components/ and the data the site already serves.
 */
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import { api, ago, bytes, ownerOf } from "./lib.js";
import { GlobalPage, RepoFrame, SECTIONS } from "./components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, Facts, FilterBar, Icon, IconButton, List, Loading, NotFound, RepoMark, Row, StatusMark, toast } from "./components/ui.jsx";

/** Loads once per key; gives { data, error, reload }. */
function useData(load, key) {
  const [state, setState] = useState({ data: null, error: null });
  const run = useCallback(() => {
    setState({ data: null, error: null });
    load().then(
      (data) => setState({ data, error: null }),
      (error) => setState({ data: null, error }),
    );
  }, [key]);
  useEffect(run, [run]);
  return { ...state, reload: run };
}

const repoHref = (owner, name, section) => `/code/${encodeURIComponent(owner)}/${encodeURIComponent(name)}${section ? `/${section}` : ""}`;
const JOB_STATUS = { queued: "running", running: "running", done: "passed", failed: "failed", timeout: "failed", error: "failed", stopped: "closed" };

// ── Code home ──

export function Home({ me }) {
  const owner = ownerOf(me);
  const repos = useData(() => api("/api/repos"), "repos");
  const jobs = useData(() => api("/api/jobs?limit=20"), "jobs");
  const recent = useMemo(() => (repos.data ? [...repos.data.repos].sort((a, b) => b.created_at - a.created_at).slice(0, 6) : []), [repos.data]);
  return (
    <GlobalPage
      title="Code"
      actions={
        <Button href="/code/new">New repo</Button>
      }
    >
      {repos.error ? <ErrorState error={repos.error} onRetry={repos.reload} what="Your repos" /> : null}
      <Facts
        items={[
          ["Repos", repos.data ? repos.data.repos.length : "·"],
          ["Runs this month", jobs.data ? jobs.data.jobs.length : "·"],
          ["Running", jobs.data ? jobs.data.usage.running : "·"],
          ["Runner time", jobs.data ? `${Math.round(jobs.data.usage.seconds / 60)} / ${Math.round(jobs.data.usage.limit / 60)} min` : "·"],
        ]}
      />
      <section class="code-section" aria-label="Recent repos">
        <h2 class="code-section-title">Recent repos</h2>
        {!repos.data && !repos.error ? (
          <Loading rows={3} label="Loading repos" />
        ) : recent.length === 0 ? (
          <Empty title="No repos yet" action={{ label: "New repo", href: "/code/new" }} />
        ) : (
          <List label="Recent repos">
            {recent.map((r) => (
              <Row key={r.name} href={repoHref(owner, r.name)} mark={<RepoMark name={r.name} />} title={r.name} meta={[owner]} end={ago(r.created_at)} />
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
        ) : jobs.data.jobs.length === 0 ? (
          <Empty title="Nothing yet" />
        ) : (
          <List label="Activity">
            {jobs.data.jobs.map((j) => (
              <Row key={j.id} href={repoHref(owner, j.repo, "actions")} mark={<StatusMark status={JOB_STATUS[j.status] || "open"} />} title={j.command} meta={[`${owner}/${j.repo}`, j.branch, j.status]} end={ago(j.created_at)} />
            ))}
          </List>
        )}
      </section>
    </GlobalPage>
  );
}

// ── Repo directory ──

export function Repos({ me }) {
  const owner = ownerOf(me);
  const repos = useData(() => api("/api/repos"), "repos");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("name");
  const shown = useMemo(() => {
    if (!repos.data) return [];
    const f = repos.data.repos.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()));
    return f.sort((a, b) => (sort === "name" ? a.name.localeCompare(b.name) : b.created_at - a.created_at));
  }, [repos.data, q, sort]);
  const restore = (name) => api(`/api/repos/${encodeURIComponent(name)}/restore`, { method: "POST", body: {} }).then(() => (toast(`${name} restored.`), repos.reload()), (e) => toast(e.message, "error"));
  return (
    <GlobalPage title="Repos" actions={<Button href="/code/new">New repo</Button>}>
      <FilterBar query={q} onQuery={setQ} placeholder="Find a repo" sort={{ value: sort, onChange: setSort, options: [["name", "Name"], ["new", "Newest"]] }} />
      {repos.error ? (
        <ErrorState error={repos.error} onRetry={repos.reload} what="Your repos" />
      ) : !repos.data ? (
        <Loading rows={5} label="Loading repos" />
      ) : repos.data.repos.length === 0 ? (
        <Empty title="No repos yet" action={{ label: "New repo", href: "/code/new" }} />
      ) : shown.length === 0 ? (
        <Empty title="No repo matches" />
      ) : (
        <List label="Repos">
          {shown.map((r) => (
            <Row key={r.name} href={repoHref(owner, r.name)} mark={<RepoMark name={r.name} />} title={r.name} meta={[owner]} end={ago(r.created_at)} />
          ))}
        </List>
      )}
      {repos.data && repos.data.trash.length ? (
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

// ── A repo ──

export function Repo({ me, params }) {
  const { owner, repo, section } = params;
  if (owner !== ownerOf(me)) return <GlobalPage title="Not found"><NotFound /></GlobalPage>;
  if (section === "overview") return <Overview owner={owner} repo={repo} />;
  return (
    <RepoFrame owner={owner} repo={repo} section={section}>
      <Later section={section} />
    </RepoFrame>
  );
}

function Overview({ owner, repo }) {
  const enc = encodeURIComponent(repo);
  const info = useData(() => api(`/api/repos/${enc}`), repo);
  const readme = useData(() => api(`/api/repos/${enc}/blob?path=README.md`).catch((e) => (e.status === 404 ? { missing: true } : Promise.reject(e))), `${repo}-readme`);
  const log = useData(() => api(`/api/repos/${enc}/log?limit=5`), `${repo}-log`);
  const clone = `${location.origin}/git/${repo}.git`;
  if (info.error && info.error.status === 404) return <GlobalPage title="Not found"><NotFound /></GlobalPage>;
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
      </section>
      <section>
        <h2>About</h2>
        {info.data ? (
          <p class="code-mono">
            {bytes(info.data.bytes)} of {bytes(info.data.quota)} · {info.data.branches.length} {info.data.branches.length === 1 ? "branch" : "branches"} · SHA-1
          </p>
        ) : (
          <Loading rows={1} label="Loading" />
        )}
      </section>
    </>
  );
  return (
    <RepoFrame owner={owner} repo={repo} section="overview" side={side}>
      {info.error ? <ErrorState error={info.error} onRetry={info.reload} what={repo} /> : null}
      <section aria-label="Latest commits">
        <h2 class="code-section-title">Latest</h2>
        {log.error ? (
          <ErrorState error={log.error} onRetry={log.reload} what="History" />
        ) : !log.data ? (
          <Loading rows={3} label="Loading history" />
        ) : log.data.commits.length === 0 ? (
          <Empty title="Empty repo">Push to it with git, using the clone address.</Empty>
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
        ) : (
          <div class="prose code-readme">{readme.data.encoding === "utf8" ? readme.data.content : ""}</div>
        )}
      </section>
    </RepoFrame>
  );
}

/** The frame of a section a later phase fills: it is reachable and laid out now, so navigation is complete from the start. */
function Later({ section }) {
  const PHASE = { code: 3, issues: 3, pulls: 3, agents: 3, actions: 3, projects: 3, security: 3, insights: 3, settings: 3, inbox: 4 };
  return <Empty title="Not built yet">{`Phase ${PHASE[section] || 3}`}</Empty>;
}

export function Placeholder({ title, phase }) {
  return (
    <GlobalPage title={title}>
      <Empty title="Not built yet">{`Phase ${phase}`}</Empty>
    </GlobalPage>
  );
}

// ── Design reference: every component in every state, in the current theme ──

export function Design() {
  const [dialog, setDialog] = useState(false);
  const [view, setView] = useState("open");
  const [q, setQ] = useState("");
  const spec = (label, node) => (
    <div class="code-specimen">
      <span class="code-specimen-label">{label}</span>
      {node}
    </div>
  );
  return (
    <GlobalPage title="Design">
      <section class="code-section" aria-label="Type">
        <h2 class="code-section-title">Type</h2>
        {spec("Display / Tektur", <span class="code-head"><h1>Repo title</h1></span>)}
        {spec("Body / Chakra Petch", <span>The quick brown fox.</span>)}
        {spec("Mono / Share Tech Mono", <span class="code-mono">a3f9c21 · main · 12 min ago</span>)}
      </section>
      <section class="code-section" aria-label="Buttons and icons">
        <h2 class="code-section-title">Buttons and icons</h2>
        {spec("Primary, secondary", <><Button>New repo</Button><Button variant="secondary">Cancel</Button></>)}
        {spec("Icon buttons", <><IconButton icon="search" label="Search" /><IconButton icon="add" label="Create" /><IconButton icon="issue" label="Issues" count={3} /><IconButton icon="pull" label="Pull requests" count={1} /><IconButton icon="repo" label="Repos" /><IconButton icon="inbox" label="Inbox" dot /></>)}
        {spec("Status marks", <>{["open", "closed", "merged", "draft", "running", "passed", "failed"].map((s) => <StatusMark status={s} key={s} size={20} />)}</>)}
        {spec("Repo mark", <RepoMark name="site" />)}
        {spec("Badges", <><span class="badge badge--ok">Passed</span><span class="badge">SHA-256</span></>)}
      </section>
      <section class="code-section" aria-label="Lists and filters">
        <h2 class="code-section-title">Lists and filters</h2>
        <FilterBar query={q} onQuery={setQ} placeholder="Filter" toggle={{ label: "State", options: [["open", "Open"], ["closed", "Closed"]], value: view, onChange: setView }} sort={{ value: "new", onChange: () => undefined, options: [["new", "Newest"], ["old", "Oldest"]] }} />
        <List label="Example rows">
          <Row href="#" mark={<StatusMark status="open" />} title="The login form forgets the address" meta={["#12", "bug", "opened by Lena"]} end="2 h ago" />
          <Row href="#" mark={<StatusMark status="merged" />} title="Fix the login form" meta={["#13", "agent/claude/fix-login → main"]} end="1 d ago" />
          <Row mark={<StatusMark status="failed" />} title="npm test" meta={["main", "exit 1"]} end="3 d ago" />
        </List>
        <table class="data-table">
          <thead>
            <tr>
              <th>Branch</th>
              <th>Ahead</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="code-mono">main</td>
              <td>0</td>
              <td>today</td>
            </tr>
          </tbody>
        </table>
      </section>
      <section class="code-section" aria-label="States">
        <h2 class="code-section-title">States</h2>
        <Loading rows={2} label="Loading example" />
        <Empty title="No issues yet" action={{ label: "New issue", onClick: () => undefined }} />
        <ErrorState error={{ status: 500, message: "The repo service did not answer." }} onRetry={() => undefined} what="Issues" />
        <ErrorState error={{ status: 0, message: "No connection. Check your network and try again." }} onRetry={() => undefined} />
      </section>
      <section class="code-section" aria-label="Machine output">
        <h2 class="code-section-title">Machine output</h2>
        <Black label="Example log">{"$ npm test\n> node --test\n\n# pass 42\n# fail 0"}</Black>
      </section>
      <section class="code-section" aria-label="Overlays">
        <h2 class="code-section-title">Overlays</h2>
        {spec("Dialog", <Button variant="secondary" onClick={() => setDialog(true)}>Open dialog</Button>)}
        {spec("Toast", <Button variant="secondary" onClick={() => toast("Saved.")}>Show toast</Button>)}
        {dialog ? (
          <Dialog
            title="Delete site?"
            onClose={() => setDialog(false)}
            actions={
              <>
                <Button variant="secondary" onClick={() => setDialog(false)}>Cancel</Button>
                <Button onClick={() => setDialog(false)}>Delete</Button>
              </>
            }
          >
            <p class="code-state-text">It stays in Deleted for 14 days, then it is erased.</p>
          </Dialog>
        ) : null}
      </section>
      <section class="code-section" aria-label="Repo sections">
        <h2 class="code-section-title">Repo sections</h2>
        {spec("Sidebar order", <span class="code-mono">{SECTIONS.map((s, i) => `//${String(i + 1).padStart(2, "0")} ${s[1]}`).join("  ")}</span>)}
        {spec("Icons", <>{SECTIONS.map((s) => <Icon name={s[2]} label={s[1]} key={s[0]} />)}</>)}
      </section>
    </GlobalPage>
  );
}

