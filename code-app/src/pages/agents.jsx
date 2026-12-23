/**
 * A repo's agents (plan Phase 3): the connected agents that may work in it, what each may do now, and its branches, pull requests and jobs.
 * Own repo: as granted when the agent was connected, changed here per repo. Organization repo: members add their own agents; maintainers
 * pause, change or remove any. A person may end their own agent's connection entirely.
 */
import { useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { RepoFrame } from "../components/frame.jsx";
import { Button, Dialog, Empty, ErrorState, List, Loading, Row, Select, StatusMark, toast } from "../components/ui.jsx";
import { useData } from "./common.jsx";

const LEVEL_WORDS = { none: "No access", read: "Read", write: "Write own branches", admin: "Write and run" };

export function AgentsSection({ owner, repo }) {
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
        {d.addable.length ? (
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
        {d.agents.length === 0 ? (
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
  return (
    <RepoFrame owner={owner} repo={repo} section="agents">
      {body}
    </RepoFrame>
  );
}

function Agent({ a, d, owner, repo, send, onEnd }) {
  const mayChange = a.mine || d.maintain;
  const status = a.paused ? "draft" : a.level ? "open" : "closed";
  return (
    <section class="code-section code-agent" aria-label={a.name}>
      <header class="code-agent-head">
        <h2 class="code-section-title">
          <StatusMark status={status} /> {a.name}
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
      <div class="code-agent-work">
        <div>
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
        <div>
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
        <div>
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
