/** KS_Cloud: mounts into cloud/index.html under the site's own header and routes every /cloud/ address. */
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { account } from "./lib.js";
import { installLinkHandler, match, navigate, useLocation } from "./router.js";
import { CodeShell } from "./components/frame.jsx";
import { ErrorState, Loading, NotFound, Toasts } from "./components/ui.jsx";
import { GlobalPage } from "./components/frame.jsx";
import { Home } from "./pages/home.jsx";
import { Owner, Repos } from "./pages/repos.jsx";
import { NewRepo } from "./pages/new.jsx";
import { NewOrg, OrgSettings } from "./pages/orgs.jsx";
import { Repo } from "./pages/repo.jsx";
import { CodeSettings } from "./pages/settings.jsx";
import { Design } from "./pages/design.jsx";
import { InboxPage, useCounts } from "./pages/inbox.jsx";
import { offerReposToConsole } from "./pages/search.jsx";
import { GistsPage } from "./pages/gists.jsx";
import { AcrossPage, AllProjects, Organizations, SearchPage, Stars } from "./pages/global.jsx";
import { loadPrefs } from "./prefs.js";

const TITLES = { home: "KS_Cloud", inbox: "Inbox", issues: "Issues", pulls: "Pull requests", repos: "Repos", new: "New repo", search: "Search", projects: "Projects", organizations: "Organizations", stars: "Your stars", gists: "Gists", settings: "KS_Cloud settings", design: "Design", "org-new": "New organization", "org-settings": "Organization settings" };

function App() {
  const loc = useLocation();
  const route = match(location.pathname);
  const [me, setMe] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    account().then((m) => (setMe(m), offerReposToConsole(navigate), loadPrefs()), setError);
  }, []);
  const refreshMe = () => account(true).then(setMe, () => undefined);
  const counts = useCounts(loc);
  useEffect(() => {
    const t = route.name === "repo" ? `${route.params.owner}/${route.params.repo}` : route.name === "owner" ? route.params.owner : TITLES[route.name] || "KS_Cloud";
    document.title = `${t} | KANASAKA`;
  }, [loc]);

  const context = route.name === "repo" ? { owner: route.params.owner, repo: route.params.repo } : { title: route.name === "owner" ? route.params.owner : route.name === "org-settings" ? `${route.params.org} · settings` : TITLES[route.name] || "" };
  let page;
  if (error) page = <GlobalPage title="KS_Cloud"><ErrorState error={error} onRetry={() => location.reload()} what="Your account" /></GlobalPage>;
  else if (!me) page = <GlobalPage title="KS_Cloud"><Loading rows={4} /></GlobalPage>;
  else if (route.name === "home") page = <Home me={me} refreshMe={refreshMe} />;
  else if (route.name === "repos") page = <Repos me={me} />;
  else if (route.name === "repo") page = <Repo me={me} params={route.params} refreshMe={refreshMe} />;
  else if (route.name === "owner") page = <Owner me={me} owner={route.params.owner} />;
  else if (route.name === "new") page = <NewRepo me={me} />;
  else if (route.name === "org-new") page = <NewOrg me={me} refreshMe={refreshMe} />;
  else if (route.name === "org-settings") page = <OrgSettings me={me} org={route.params.org} section={route.params.section} refreshMe={refreshMe} />;
  else if (route.name === "settings") page = <CodeSettings me={me} section={route.params.section} refreshMe={refreshMe} />;
  else if (route.name === "design") page = <Design />;
  else if (route.name === "inbox") page = <InboxPage me={me} view={route.params.view || ""} key={`inbox:${route.params.view || ""}`} />;
  else if (route.name === "issues") page = <AcrossPage me={me} kind="issue" view={route.params.view || ""} key={`issues:${route.params.view || ""}`} />;
  else if (route.name === "pulls") page = <AcrossPage me={me} kind="pull" view={route.params.view || ""} key={`pulls:${route.params.view || ""}`} />;
  else if (route.name === "search") page = <SearchPage me={me} view={route.params.view || ""} key={`search:${route.params.view || ""}`} />;
  else if (route.name === "projects") page = <AllProjects me={me} />;
  else if (route.name === "organizations") page = <Organizations me={me} />;
  else if (route.name === "stars") page = <Stars />;
  else if (route.name === "gists") page = <GistsPage view={route.params.view} id={route.params.id} key={`${route.params.id}:${route.params.view}`} />;
  else page = <GlobalPage title="Not found"><NotFound /></GlobalPage>;

  return (
    <>
      {me ? (
        <CodeShell me={me} route={route} context={context} counts={counts}>
          {page}
        </CodeShell>
      ) : (
        page
      )}
      <Toasts />
    </>
  );
}

/** Where the site's sticky header ends (it slides away on phones): the left menu and the repo tabs stick just below it. */
function followSiteHeader() {
  const header = document.querySelector(".site-header, #site-header");
  if (!header) return;
  let queued = false;
  const set = () => {
    queued = false;
    const bottom = Math.max(0, Math.round(header.getBoundingClientRect().bottom));
    document.documentElement.style.setProperty("--code-top", `${bottom}px`);
  };
  const queue = () => {
    if (!queued) (queued = true), requestAnimationFrame(set);
  };
  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", queue);
  new ResizeObserver(queue).observe(header);
  header.addEventListener("transitionend", queue);
  set();
}

installLinkHandler();
followSiteHeader();
render(<App />, document.getElementById("code-app"));
