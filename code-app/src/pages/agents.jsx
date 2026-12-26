/**
 * A repo's agents (plan Phase 3): the connected agents that may work in it, what each may do now, and its branches, pull requests and jobs.
 * Own repo: as granted when the agent was connected, changed here per repo. Organization repo: members add their own agents; maintainers
 * pause, change or remove any. A person may end their own agent's connection entirely (redesign R5: pages of their own).
 *   /cloud/<o>/<r>/agents     /cloud/<o>/<r>/agents/<id>[/branches|/pulls|/jobs]     /cloud/<o>/<r>/agents/add | activity | policies
 */
import { useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { Facts, NotFound } from "../components/ui.jsx";
import { RepoFrame } from "../components/frame.jsx";
import { Button, Dialog, Empty, ErrorState, List, Loading, Row, Select, StatusMark, toast } from "../components/ui.jsx";
import { useData } from "./common.jsx";

const LEVEL_WORDS = { none: "No access", read: "Read", write: "Write own branches", admin: "Write and run" };

const AGENT_PAGES = [
  ["", "Overview"],
  ["add", "Add agent"],
  ["activity", "Activity"],
  ["policies", "Policies"],
];

export function AgentsSection({ owner, repo, info, rest = [] }) {
  const [part, tab] = rest;
  const page = useData(() => api(repoApi(owner, repo, "agents")), `${owner}/${repo}:agents`);
  const [ending, setEnding] = useState(null);
  const send = (path, body, method = "POST") => api(repoApi(owner, repo, `agents${path}`), { method, body }).then(() => page.reload(), (e) => toast(e.message, "error"));
  let body;
  if (page.error) body = <ErrorState error={page.error} onRetry={page.reload} what="Agents" />;
  else if (!page.data) body = <Loading rows={3} label="Loading agents" />;
  else {
    const d = page.data;
    body = (
      <>
        {!d.allowed ? <p class="code-state-text">This organization allows no agents.</p> : null}
        {part === "add" ? <AddAgents d={d} send={send} /> : null}
        {part === "activity" ? <AgentActivity owner={owner} repo={repo} /> : null}
        {part === "policies" ? <Policies d={d} owner={owner} info={info} /> : null}
        {part && !["add", "activity", "policies"].includes(part) ? <OneAgent d={d} id={part} tab={tab} owner={owner} repo={repo} send={send} onEnd={(a) => setEnding(a)} /> : null}
        {!part && d.addable.length ? (
          <section class="code-section code-section--first" aria-label="Add an agent">
            <h2 class="code-section-title">Your agents</h2>
            <List label="Your agents">
              {d.addable.map((a) => (
                <Row
                  key={a.family}
                  mark={<StatusMark status="closed" />}
                  title={a.name}
                  meta={[`connected ${ago(Date.parse(a.since.replace(" ", "T") + "Z"))}`]}
                  end={
                    <Button variant="secondary" onClick={() => send("", { family: a.family, level: "write" })}>
                      Add
                    </Button>
                  }
                />
              ))}
            </List>
          </section>
        ) : null}
        {part ? null : d.agents.length === 0 ? (
          <Empty title="No agents" />
        ) : (
          d.agents.map((a) => <Agent key={a.family} a={a} d={d} owner={owner} repo={repo} send={send} onEnd={() => setEnding(a)} />)
        )}
        {ending ? (
          <Dialog
            title={`End ${ending.name}'s connection?`}
            onClose={() => setEnding(null)}
            actions={
              <>
                <Button variant="secondary" onClick={() => setEnding(null)}>
                  Cancel
                </Button>
                <Button onClick={() => send(`/${ending.family}/end`, {}).then(() => setEnding(null))}>End connection</Button>
              </>
            }
          >
            <p>Every repo and database it could reach.</p>
          </Dialog>
        ) : null}
      </>
    );
  }
  const base = repoPath(owner, repo, "agents");
  const current = AGENT_PAGES.some(([x]) => x === (part || "")) ? part || "" : null;
  return (
    <RepoFrame owner={owner} repo={repo} section="agents">
      <nav class="code-subnav code-scroll" aria-label="Agents">
        {AGENT_PAGES.map(([pid, label]) => (
          <a key={pid} href={`${base}${pid ? `/${pid}` : ""}`} aria-current={pid === current ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
      {body}
    </RepoFrame>
  );
}

/** Your connected agents that are not in this repo yet. */
function AddAgents({ d, send }) {
  if (!d.allowed) return <Empty title="This organization allows no agents" />;
  if (!d.addable.length) return <Empty title="No agents to add" action={{ label: "Agents & connections", href: "/cloud/settings/connections" }} />;
  return (
    <List label="Your agents">
      {d.addable.map((a) => (
        <Row
          key={a.family}
          mark={<StatusMark status="closed" />}
          title={a.name}
          meta={[`connected ${ago(Date.parse(a.since.replace(" ", "T") + "Z"))}`]}
          end={
            <Button variant="secondary" onClick={() => send("", { family: a.family, level: "write" })}>
              Add
            </Button>
          }
        />
      ))}
    </List>
  );
}

/** What agents did here: their branches made, moved and deleted (the push log, for agent/ branches). */
function AgentActivity({ owner, repo }) {
  const log = useData(() => api(repoApi(owner, repo, "activity")), `${owner}/${repo}:activity`);
  if (log.error) return <ErrorState error={log.error} onRetry={log.reload} what="Agent activity" />;
  if (!log.data) return <Loading rows={4} />;
  const list = log.data.pushes.filter((p) => p.ref.startsWith("refs/heads/agent/"));
  if (!list.length) return <Empty title="No agent activity" />;
  const code = repoPath(owner, repo, "code");
  return (
    <List label="Agent activity">
      {list.map((p) => {
        const ref = p.ref.slice(11);
        const made = /^0+$/.test(p.old);
        const gone = /^0+$/.test(p.new);
        return (
          <Row
            key={p.id}
            href={gone ? undefined : `${code}?ref=${encodeURIComponent(ref)}`}
            mark={<StatusMark status={gone ? "closed" : "open"} />}
            title={`${gone ? "Deleted" : made ? "Made" : "Pushed to"} ${ref}`}
            meta={[`agent ${ref.split("/")[1]}`, (gone ? p.old : p.new).slice(0, 7)]}
            end={ago(p.at)}
          />
        );
      })}
    </List>
  );
}

/** The rules agents work under here. */
function Policies({ d, owner, info }) {
  const org = info?.ownerKind === "org";
  return (
    <>
      <Facts items={[["Agents", d.allowed ? "Allowed" : "Not allowed"], ["At most", LEVEL_WORDS[d.cap] || d.cap], ["Branches", "agent/<id>/ only"], ["Merging", "People only"]]} />
      {org && info.level === "admin" ? (
        <p>
          <Button variant="secondary" href={`/cloud/organizations/${encodeURIComponent(owner)}/agents`}>
            Organization agent settings
          </Button>
        </p>
      ) : null}
      {!org ? (
        <p>
          <Button variant="secondary" href="/cloud/settings/connections">
            Agents & connections
          </Button>
        </p>
      ) : null}
    </>
  );
}

/** One agent: its access, and its branches, pull requests or jobs in full. */
function OneAgent({ d, id, tab, owner, repo, send, onEnd }) {
  const a = d.agents.find((x) => x.id === id);
  if (!a) return <NotFound />;
  const base = `${repoPath(owner, repo, "agents")}/${encodeURIComponent(id)}`;
  const t = ["branches", "pulls", "jobs"].includes(tab) ? tab : tab ? null : "branches";
  if (!t) return <NotFound />;
  const tabs = (
      <nav class="code-tabs code-ownertabs" aria-label={a.name}>
        {[
          ["branches", `Branches ${a.branches.length}`],
          ["pulls", `Pull requests ${a.pulls.length}`],
          ["jobs", `Jobs ${a.jobs.length}`],
        ].map(([x, label]) => (
          <a key={x} href={x === "branches" ? base : `${base}/${x}`} aria-current={x === t ? "page" : undefined}>
            {label}
          </a>
        ))}
      </nav>
  );
  return <Agent a={a} d={d} owner={owner} repo={repo} send={send} onEnd={() => onEnd(a)} only={t} tabs={tabs} />;
}

function Agent({ a, d, owner, repo, send, onEnd, only = null, tabs = null }) {
  const mayChange = a.mine || d.maintain;
  const status = a.paused ? "draft" : a.level ? "open" : "closed";
  return (
    <section class="code-section code-agent" aria-label={a.name}>
      <header class="code-agent-head">
        <h2 class="code-section-title">
          <StatusMark status={status} /> {only ? a.name : <a href={`${repoPath(owner, repo, "agents")}/${encodeURIComponent(a.id)}`}>{a.name}</a>}
        </h2>
        <p class="code-mono">
          {a.person.name} · agent/{a.id}/ · {a.paused ? "paused" : a.level ? LEVEL_WORDS[a.level] : "no access"}
        </p>
      </header>
      {mayChange ? (
        <div class="code-filter">
          <Select class="code-select" value={a.set ?? a.granted ?? "none"} onChange={(e) => send("", { family: a.family, level: e.currentTarget.value })} aria-label={`What ${a.name} may do`}>
            {["none", "read", "write", "admin"].map((l) => (
              <option key={l} value={l}>
                {LEVEL_WORDS[l]}
              </option>
            ))}
          </Select>
          <Button variant="secondary" onClick={() => send("", { family: a.family, paused: !a.paused })}>
            {a.paused ? "Resume" : "Pause"}
          </Button>
          <Button variant="secondary" onClick={() => send(`/${a.family}`, undefined, "DELETE")}>
            Remove
          </Button>
          {a.mine ? (
            <Button variant="secondary" onClick={onEnd}>
              End connection
            </Button>
          ) : null}
        </div>
      ) : null}
      {a.set && a.level && a.set !== a.level ? <p class="code-mono">Limited to {LEVEL_WORDS[a.level]}</p> : null}
      {tabs}
      <div class={only ? "code-agent-work code-agent-work--one" : "code-agent-work"}>
        <div hidden={only && only !== "branches"}>
          <h3 class="code-subtitle">Branches</h3>
          {a.branches.length ? (
            <List label="Branches">
              {a.branches.map((b) => (
                <Row key={b.name} href={`${repoPath(owner, repo, "code")}?ref=${encodeURIComponent(b.name)}`} mark={<span class="code-mono">⎇</span>} title={b.name} meta={[b.message]} end={b.at ? ago(b.at) : ""} />
              ))}
            </List>
          ) : (
            <p class="code-state-text">None</p>
          )}
        </div>
        <div hidden={only && only !== "pulls"}>
          <h3 class="code-subtitle">Pull requests</h3>
          {a.pulls.length ? (
            <List label="Pull requests">
              {a.pulls.map((p) => (
                <Row key={p.number} href={`${repoPath(owner, repo, "pulls")}/${p.number}`} mark={<StatusMark status={p.state === "open" ? "open" : p.state === "merged" ? "merged" : "closed"} />} title={p.title} meta={[`#${p.number}`]} />
              ))}
            </List>
          ) : (
            <p class="code-state-text">None</p>
          )}
        </div>
        <div hidden={only && only !== "jobs"}>
          <h3 class="code-subtitle">Jobs</h3>
          {a.jobs.length ? (
            <List label="Jobs">
              {a.jobs.map((j) => (
                <Row key={j.id} href={`${repoPath(owner, repo, "actions")}/runs/${j.id}`} mark={<StatusMark status={j.status === "done" ? "passed" : j.status === "failed" || j.status === "error" ? "failed" : "running"} />} title={j.command} meta={[j.branch]} end={ago(j.created_at)} />
              ))}
            </List>
          ) : (
            <p class="code-state-text">None</p>
          )}
        </div>
      </div>
    </section>
  );
}
