/** A repo: Overview (README, latest commits, clone, about), its working sections, and Settings (repo-settings.jsx). */
import { useEffect, useState } from "preact/hooks";
import { api, ago, bytes, enc, rememberInfo, rememberRepo, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { GlobalPage, RepoFrame } from "../components/frame.jsx";
import { Black, Button, Dialog, Empty, ErrorState, List, Loading, NotFound, Row, Select, toast } from "../components/ui.jsx";
import { Markdown } from "../markdown.jsx";
import { Field, SaveRow, useData } from "./common.jsx";
import { CodeSection } from "./code.jsx";
import { IssuesSection } from "./issues.jsx";
import { PullsSection } from "./pulls.jsx";
import { AgentsSection } from "./agents.jsx";
import { ActionsSection } from "./actions.jsx";
import { ProjectsSection } from "./projects.jsx";
import { SecuritySection } from "./security.jsx";
import { RepoSettings } from "./repo-settings.jsx";
import { InsightsSection } from "./insights.jsx";
import { InboxPage } from "./inbox.jsx";
import { DiscussionsSection, WikiSection } from "./wiki.jsx";

export function Repo({ me, params, refreshMe }) {
  const { owner, repo, section } = params;
  const info = useData(() => api(repoApi(owner, repo)), `${owner}/${repo}`);
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    if (info.data) rememberRepo(owner, repo);
    if (info.error && info.error.status === 404) {
      // A renamed or moved repo (or owner) leads to where it is now.
      api(`/api/code/redirect?owner=${enc(owner)}&repo=${enc(repo)}`)
        .catch(() => api(`/api/code/redirect?owner=${enc(owner)}`))
        .then((to) => navigate(repoPath(to.owner, to.repo || repo, section === "overview" ? "" : section), { replace: true }), () => setMoved(true));
    }
  }, [info.data, info.error]);
  if (info.data) rememberInfo(owner, repo, info.data);
  if (moved) return <GlobalPage title="Not found"><NotFound /></GlobalPage>;
  if (!info.data) return <RepoFrame owner={owner} repo={repo} section={section}>{info.error && info.error.status !== 404 ? <ErrorState error={info.error} onRetry={info.reload} what={repo} /> : <Loading rows={4} />}</RepoFrame>;
  const off = info.data.settings?.features && { issues: !info.data.settings.features.issues, projects: !info.data.settings.features.projects, actions: !info.data.settings.features.actions, wiki: info.data.settings.features.wiki === false, discussions: info.data.settings.features.discussions === false }[section];
  if (off)
    return (
      <RepoFrame owner={owner} repo={repo} section={section}>
        <Empty title="Turned off in this repo" action={info.data.level === "admin" ? { label: "Features", href: `${repoPath(owner, repo, "settings")}/features` } : null} />
      </RepoFrame>
    );
  if (section === "overview") return <Overview owner={owner} repo={repo} info={info.data} />;
  if (section === "code") return <CodeSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "issues") return <IssuesSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} me={me} />;
  if (section === "inbox") return <InboxPage me={me} owner={owner} repo={repo} />;
  if (section === "projects") return <ProjectsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "security") return <SecuritySection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "insights") return <InsightsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "actions") return <ActionsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "agents") return <AgentsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "wiki") return <WikiSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} />;
  if (section === "discussions") return <DiscussionsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} me={me} />;
  if (section === "pulls") return <PullsSection owner={owner} repo={repo} info={info.data} rest={params.rest || []} me={me} />;
  if (section === "settings") return <RepoSettings me={me} owner={owner} repo={repo} info={info.data} reload={info.reload} refreshMe={refreshMe} rest={params.rest || []} />;
  return (
    <RepoFrame owner={owner} repo={repo} section={section}>
      <NotFound />
    </RepoFrame>
  );
}

function Overview({ owner, repo, info }) {
  const readme = useData(() => api(`${repoApi(owner, repo, "blob")}?path=README.md`).catch((e) => (e.status === 404 ? { missing: true } : Promise.reject(e))), `${owner}/${repo}-readme`);
  const log = useData(() => api(`${repoApi(owner, repo, "log")}?limit=5`), `${owner}/${repo}-log`);
  const clone = `${location.origin}/git/${owner}/${repo}.git`;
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
        <p class="code-mono">git config core.excludesFile .ksignore</p>
      </section>
      <section>
        <h2>About</h2>
        {info.description ? <p>{info.description}</p> : null}
        <p class="code-mono">
          {info.format === "sha256" ? "SHA-256" : "SHA-1"} · {info.head} · {info.branches.length} {info.branches.length === 1 ? "branch" : "branches"} · {bytes(info.bytes)} of {bytes(info.quota)}
        </p>
        <p>
          <span class="badge">Private</span>
        </p>
      </section>
    </>
  );
  return (
    <RepoFrame owner={owner} repo={repo} section="overview" side={side}>
      <section aria-label="Latest commits">
        <h2 class="code-section-title">Latest</h2>
        {log.error ? (
          <ErrorState error={log.error} onRetry={log.reload} what="History" />
        ) : !log.data ? (
          <Loading rows={3} label="Loading history" />
        ) : log.data.commits.length === 0 ? (
          <div class="code-state">
            <p class="code-state-title">Empty repo</p>
            <Black label="Push an existing project">{`git remote add origin ${clone}\ngit push -u origin ${info.head}`}</Black>
          </div>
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
        ) : readme.data.encoding === "utf8" ? (
          <Markdown source={readme.data.content} class="prose code-readme" />
        ) : (
          <Empty title="The README is not text" />
        )}
      </section>
    </RepoFrame>
  );
}
