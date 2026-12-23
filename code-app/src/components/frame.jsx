/**
 * The frames every Code page sits in, under the site's own header:
 *   CodeBar     -- the platform's top navigation: //CODE, where you are (owner / repo, a switcher, the branch), and Search (the site's
 *                  console, on repos), + (repo-aware), Issues, PRs, Repos, Inbox; on phones Search, Inbox and a sheet with the rest
 *   GlobalPage  -- a global page (home, inbox, repos, new ...): a title row and the content, at the site's container width
 *   RepoFrame   -- a repo's workspace: the void sidebar (sections //01-//10), the content, an optional side column; on tablets a rail
 *                  that opens over the content, on phones a bottom bar and a slide-out menu
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { allRepos, rankedRepos } from "../lib.js";
import { Icon, IconButton, Menu, Sheet } from "./ui.jsx";

export const SECTIONS = [
  ["overview", "Overview", "overview"],
  ["code", "Code", "code"],
  ["issues", "Issues", "issue"],
  ["pulls", "Pull requests", "pull"],
  ["agents", "Agents", "key"],
  ["actions", "Actions", "play"],
  ["projects", "Projects", "table"],
  ["security", "Security & quality", "shield"],
  ["insights", "Insights", "graph"],
  ["settings", "Settings", "settings"],
];

const CREATE = [
  { href: "/code/new", label: "New repo", icon: "repo" },
  { href: "/code/organizations/new", label: "New organization", icon: "add" },
];

/** What + offers: inside a repo, things for that repo first. */
function createItems(context) {
  if (!context?.owner || !context?.repo) return CREATE;
  const base = `/code/${encodeURIComponent(context.owner)}/${encodeURIComponent(context.repo)}`;
  return [
    { href: `${base}/issues/new`, label: "New issue", icon: "issue" },
    { href: `${base}/pulls/new`, label: "New pull request", icon: "pull" },
    { href: `${base}/code/new`, label: "New file", icon: "code" },
    ...CREATE,
  ];
}

/** Search: the site's console, opened on repos (Ctrl+K and / open it anywhere). Without it, the search page. */
function openSearch(e) {
  if (window.KanasakaConsole?.open) {
    e.preventDefault();
    window.KanasakaConsole.open({ scope: "repos" });
  }
}

export function CodeBar({ route, context, counts = {} }) {
  const [open, setOpen] = useState(null);
  const here = route.name;
  const ref = here === "repo" && route.params.section === "code" ? new URLSearchParams(location.search).get("ref") : null;
  return (
    <nav class="code-bar" aria-label="Code">
      <a class="code-bar-home" href="/code/">
        //CODE
      </a>
      <div class="code-bar-context">
        {context?.owner ? (
          <span class="code-menu-anchor code-bar-repo">
            <a href={`/code/${encodeURIComponent(context.owner)}`}>{context.owner}</a>
            <span class="code-bar-sep">/</span>
            <a href={`/code/${encodeURIComponent(context.owner)}/${encodeURIComponent(context.repo)}`}>{context.repo}</a>
            <button type="button" class="code-bar-switch" aria-label="Switch repo" aria-haspopup="dialog" aria-expanded={open === "switch" ? "true" : "false"} onClick={() => setOpen(open === "switch" ? null : "switch")}>
              <Icon name="down" size={16} />
            </button>
            {ref ? <span class="code-bar-ref code-mono">{ref}</span> : null}
            {open === "switch" ? <RepoSwitcher onClose={() => setOpen(null)} /> : null}
          </span>
        ) : (
          <span>{context?.title || ""}</span>
        )}
      </div>
      <div class="code-bar-icons">
        <IconButton icon="search" label="Search" href="/code/search" current={here === "search"} onClick={openSearch} />
        <span class="code-menu-anchor code-bar-wide">
          <IconButton icon="add" label="Create" aria-haspopup="menu" aria-expanded={open === "create" ? "true" : "false"} onClick={() => setOpen(open === "create" ? null : "create")} />
          {open === "create" ? <Menu items={createItems(context)} onClose={() => setOpen(null)} /> : null}
        </span>
        <span class="code-bar-wide">
          <IconButton icon="issue" label="Issues" href="/code/issues" count={counts.issues} current={here === "issues"} />
        </span>
        <span class="code-bar-wide">
          <IconButton icon="pull" label="Pull requests" href="/code/pulls" count={counts.pulls} current={here === "pulls"} />
        </span>
        <span class="code-bar-wide">
          <IconButton icon="repo" label="Repos" href="/code/repos" current={here === "repos"} />
        </span>
        <IconButton icon="inbox" label={counts.unread ? `Inbox, ${counts.unread} unread` : "Inbox"} href="/code/inbox" count={counts.unread} dot={counts.unread > 0} current={here === "inbox"} />
        <span class="code-bar-more">
          <IconButton icon="menu" label="More" aria-haspopup="menu" aria-expanded={open === "more" ? "true" : "false"} onClick={() => setOpen(open === "more" ? null : "more")} />
          {open === "more" ? (
            <Sheet title="Code" onClose={() => setOpen(null)}>
              {[
                ...createItems(context),
                { href: "/code/issues", label: `Issues${counts.issues ? ` ${counts.issues}` : ""}`, icon: "issue" },
                { href: "/code/pulls", label: `Pull requests${counts.pulls ? ` ${counts.pulls}` : ""}`, icon: "pull" },
                { href: "/code/repos", label: "Repos", icon: "repo" },
                { href: "/code/settings", label: "Code settings", icon: "settings" },
              ].map((it) => (
                <a href={it.href} key={it.href} onClick={() => setOpen(null)}>
                  <Icon name={it.icon} size={18} />
                  {it.label}
                </a>
              ))}
            </Sheet>
          ) : null}
        </span>
      </div>
    </nav>
  );
}

/** The repo switcher: recent repos first, then every repo you can open, with a filter. A menu on wide screens, a sheet on phones. */
function RepoSwitcher({ onClose }) {
  const [list, setList] = useState(null);
  const [q, setQ] = useState("");
  const field = useRef(null);
  useEffect(() => {
    allRepos().then(setList, () => setList([]));
    field.current?.focus();
  }, []);
  const shown = list ? rankedRepos(list, q).slice(0, 12) : [];
  const phone = typeof matchMedia === "function" && matchMedia("(max-width: 560px)").matches;
  const body = (
    <>
      <input ref={field} class="code-input" value={q} onInput={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} placeholder="Find a repo" aria-label="Find a repo" />
      {!list ? (
        <p class="code-state-text">Loading</p>
      ) : shown.length === 0 ? (
        <p class="code-state-text">No repo matches</p>
      ) : (
        shown.map((r) => (
          <a href={`/code/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`} key={`${r.owner}/${r.repo}`} onClick={onClose}>
            <Icon name="repo" size={18} />
            {r.owner}/{r.repo}
          </a>
        ))
      )}
    </>
  );
  if (phone)
    return (
      <Sheet title="Repos" onClose={onClose}>
        {body}
      </Sheet>
    );
  return (
    <>
      <div class="code-scrim code-scrim--clear" onClick={onClose} />
      <div class="code-menu code-switcher" role="dialog" aria-label="Switch repo" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        {body}
      </div>
    </>
  );
}

export function GlobalPage({ title, actions, children }) {
  // Keyed by the address, so a new page plays its entrance (code.css, Code motion).
  return (
    <div class="code-global" key={location.pathname}>
      <header class="code-head">
        <h1>{title}</h1>
        {actions ? <div>{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

export function RepoFrame({ owner, repo, section, counts = {}, side, children }) {
  const [open, setOpen] = useState(false);
  const base = `/code/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const href = (id) => (id === "overview" ? base : `${base}/${id}`);
  const title = SECTIONS.find((s) => s[0] === section)?.[1] || "";
  return (
    <div class={`code-repo${open ? " is-open" : ""}`}>
      <aside class="code-sidebar" aria-label={`${repo} sections`}>
        <p class="code-sidebar-name">{repo}</p>
        <p class="code-sidebar-owner">{owner}</p>
        <ul class="code-nav">
          {SECTIONS.map(([id, label, icon]) => (
            <li key={id}>
              <a href={href(id)} aria-current={id === section ? "page" : undefined} title={label} aria-label={label} onClick={() => setOpen(false)}>
                <span class="code-nav-icon">
                  <Icon name={icon} size={20} />
                </span>
                <span class="code-nav-label">{label}</span>
                {counts[id] ? <span class="code-nav-count">{counts[id]}</span> : null}
              </a>
            </li>
          ))}
        </ul>
      </aside>
      {open ? <div class="code-scrim" onClick={() => setOpen(false)} /> : null}
      <section class={`code-workspace${side ? " code-workspace--side" : ""}`} aria-label={title}>
        <div class="code-page" key={location.pathname}>
          <header class="code-head">
            <h1>{title}</h1>
            <button type="button" class="code-iconbtn code-rail-open" aria-label="Sections" title="Sections" onClick={() => setOpen(true)}>
              <Icon name="list" />
            </button>
          </header>
          {children}
        </div>
        {side ? <aside class="code-side">{side}</aside> : null}
      </section>
      <nav class="code-bottom" aria-label={`${repo} main sections`}>
        {[
          ["overview", "Overview", "overview"],
          ["code", "Code", "code"],
          ["issues", "Issues", "issue"],
          ["pulls", "PRs", "pull"],
        ].map(([id, label, icon]) => (
          <a href={href(id)} key={id} aria-current={id === section ? "page" : undefined}>
            <Icon name={icon} size={20} />
            {label}
          </a>
        ))}
        <button type="button" onClick={() => setOpen(true)} aria-label="All sections">
          <Icon name="menu" size={20} />
          More
        </button>
      </nav>
    </div>
  );
}
