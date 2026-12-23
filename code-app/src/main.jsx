/** The Code app: mounts into code/index.html under the site's own header and routes every /code/ address. */
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { account } from "./lib.js";
import { installLinkHandler, match, useLocation } from "./router.js";
import { CodeBar } from "./components/frame.jsx";
import { ErrorState, Loading, NotFound, Toasts } from "./components/ui.jsx";
import { GlobalPage } from "./components/frame.jsx";
import { Design, Home, Placeholder, Repo, Repos } from "./pages.jsx";

const TITLES = { home: "Code", inbox: "Inbox", issues: "Issues", pulls: "Pull requests", repos: "Repos", new: "New repo", search: "Search", settings: "Code settings", design: "Design", "org-new": "New organization" };

function App() {
  const loc = useLocation();
  const route = match(location.pathname);
  const [me, setMe] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    account().then(setMe, setError);
  }, []);
  useEffect(() => {
    const t = route.name === "repo" ? `${route.params.owner}/${route.params.repo}` : TITLES[route.name] || "Code";
    document.title = `${t} | KANASAKA`;
  }, [loc]);

  const context = route.name === "repo" ? { owner: route.params.owner, repo: route.params.repo } : { title: TITLES[route.name] || "" };
  let page;
  if (error) page = <GlobalPage title="Code"><ErrorState error={error} onRetry={() => location.reload()} what="Your account" /></GlobalPage>;
  else if (!me) page = <GlobalPage title="Code"><Loading rows={4} /></GlobalPage>;
  else if (route.name === "home") page = <Home me={me} />;
  else if (route.name === "repos") page = <Repos me={me} />;
  else if (route.name === "repo") page = <Repo me={me} params={route.params} />;
  else if (route.name === "design") page = <Design />;
  else if (route.name === "inbox") page = <Placeholder title="Inbox" phase={4} />;
  else if (route.name === "issues") page = <Placeholder title="Issues" phase={4} />;
  else if (route.name === "pulls") page = <Placeholder title="Pull requests" phase={4} />;
  else if (route.name === "new") page = <Placeholder title="New repo" phase={2} />;
  else if (route.name === "org-new") page = <Placeholder title="New organization" phase={2} />;
  else if (route.name === "search") page = <Placeholder title="Search" phase={5} />;
  else if (route.name === "settings") page = <Placeholder title="Code settings" phase={2} />;
  else if (route.name === "owner") page = <Placeholder title={route.params.owner} phase={2} />;
  else page = <GlobalPage title="Not found"><NotFound /></GlobalPage>;

  return (
    <>
      <CodeBar route={route} context={context} />
      {page}
      <Toasts />
    </>
  );
}

/** Where the site's sticky header ends (it slides away on phones): the Code bar and the repo sidebar stick just below it. */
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
