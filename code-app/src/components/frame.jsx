/**
 * The frames every Code page sits in, under the site's own header (which shows Code's entries on /cloud/ pages, shell.js):
 *   CodeShell   -- the left menu (Code's pages, your repos, your avatar with the account menu, the Code settings gear) and the page beside it;
 *                  below 1024 px the menu is a drawer. It also wires the header's "+ New" and "//" search to Code.
 *   GlobalPage  -- a global page (home, inbox, repos, new ...): a title row and the content
 *   RepoFrame   -- a repo: owner / repo with the switcher, the tab bar of its sections, the content and an optional side column; on phones a
 *                  bottom bar for the main sections
 * Plan: docs/plans/2026-12-23-code-redesign.md (Phase R1).
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { allRepos, api, enc, infoOf, rankedRepos, recentRepos, rememberInfo, repoApi } from "../lib.js";
import { Icon, Menu, Sheet, toast } from "./ui.jsx";

export const SECTIONS = [
  ["overview", "Overview", "overview"],
  ["code", "Code", "code"],
  ["issues", "Issues", "issue"],
  ["pulls", "Pull requests", "pull"],
  ["discussions", "Discussions", "chat"],
  ["agents", "Agents", "key"],
  ["actions", "Actions", "play"],
  ["projects", "Projects", "table"],
  ["wiki", "Wiki", "library"],
  ["security", "Security & quality", "shield"],
  ["insights", "Insights", "graph"],
  ["settings", "Settings", "settings"],
];

const CREATE = [
  { href: "/cloud/new", label: "New repo", icon: "repo" },
  { href: "/cloud/organizations/new", label: "New organization", icon: "add" },
];

/** What + New offers: inside a repo, things for that repo first. */
export function createItems(context) {
  if (!context?.owner || !context?.repo) return CREATE;
  const base = `/cloud/${enc(context.owner)}/${enc(context.repo)}`;
  return [
    { href: `${base}/issues/new`, label: "New issue", icon: "issue" },
    { href: `${base}/pulls/new`, label: "New pull request", icon: "pull" },
    { href: `${base}/cloud/new`, label: "New file", icon: "code" },
    ...CREATE,
  ];
}

const GLOBAL = [
  ["home", "/cloud/", "Home", "overview"],
  ["inbox", "/cloud/inbox", "Inbox", "inbox"],
  ["issues", "/cloud/issues", "Issues", "issue"],
  ["pulls", "/cloud/pulls", "Pull requests", "pull"],
  ["repos", "/cloud/repos", "Repositories", "repo"],
  ["projects", "/cloud/projects", "Projects", "table"],
  ["orgs", "/cloud/organizations", "Organizations", "account"],
];

/** The session the site knows (avatar, initials, display name), for the account block. */
export const session = () => (window.KanasakaAuth?.getSession ? window.KanasakaAuth.getSession() : {}) || {};

/**
 * The application shell: the left menu and the page. `route` decides which menu entry is current; `context` ({ owner, repo }) the + New
 * items. It also connects the site header's "+ New" (a menu instead of a page) and "//" search (opened on your repos), and marks the header
 * entry of the current page.
 */
export function CodeShell({ me, route, context, counts = {}, children }) {
  const [drawer, setDrawer] = useState(false);
  const [newMenu, setNewMenu] = useState(null);
  useEffect(() => setDrawer(false), [location.pathname]);
  // The header (outside the app): + New opens the Create menu under it; // opens the console on repos; the current entry is marked.
  useEffect(() => {
    const cta = document.querySelector(".header-cta--new");
    const onNew = (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      // Hung from the header's frame: the menu's top border is the header's bottom line, its right edge the header's.
      const r = (cta.closest(".site-header") || cta).getBoundingClientRect();
      setNewMenu((m) => (m ? null : { top: r.bottom - 1, right: Math.max(8, document.documentElement.clientWidth - r.right) }));
    };
    const search = document.querySelector(".site-header .terminal-link");
    const onSearch = (e) => {
      if (!window.KanasakaConsole?.open) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      window.KanasakaConsole.open({ scope: "repos" });
    };
    cta?.addEventListener("click", onNew);
    search?.addEventListener("click", onSearch, true);
    return () => (cta?.removeEventListener("click", onNew), search?.removeEventListener("click", onSearch, true));
  }, []);
  useEffect(() => {
    const here = location.pathname.replace(/\/+$/, "") || "/cloud";
    document.querySelectorAll(".header-primary--code a").forEach((a) => {
      const to = new URL(a.href).pathname.replace(/\/+$/, "");
      a.toggleAttribute("aria-current", to === here || (to !== "/cloud" && here.startsWith(to + "/")));
      if (a.hasAttribute("aria-current")) a.setAttribute("aria-current", "page");
    });
  }, [location.pathname]);
  return (
    <div class={`code-shell${drawer ? " is-drawer" : ""}`}>
      <LeftMenu me={me} route={route} context={context} counts={counts} onClose={() => setDrawer(false)} />
      {drawer ? <div class="code-scrim code-shell-scrim" onClick={() => setDrawer(false)} /> : null}
      <div class="code-main">
        <button type="button" class="code-iconbtn code-menu-open" aria-label="Menu" title="Menu" aria-expanded={drawer ? "true" : "false"} onClick={() => setDrawer(true)}>
          <Icon name="menu" />
        </button>
        {children}
      </div>
      {newMenu
        ? createPortal(
            <div class="code-newmenu" style={{ top: `${newMenu.top}px`, right: `${newMenu.right}px` }}>
              <Menu items={createItems(context)} onClose={() => setNewMenu(null)} />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** The left menu: Code's own pages, your repos, and you. */
function LeftMenu({ me, route, context, counts, onClose }) {
  const [repos, setRepos] = useState(null);
  const [filter, setFilter] = useState(null);
  const [more, setMore] = useState(false);
  const [account, setAccount] = useState(false);
  const field = useRef(null);
  useEffect(() => {
    allRepos().then(setRepos, () => setRepos([]));
  }, []);
  useEffect(() => {
    if (filter !== null) field.current?.focus();
  }, [filter !== null]);
  const here = route.name === "home" ? "home" : route.name === "org-settings" || route.name === "organizations" ? "orgs" : route.name;
  const shown = repos ? rankedRepos(repos, filter || "") : [];
  const s = session();
  const name = s.displayLabel || me.accountId || me.email;
  const countOf = { inbox: counts.unread, issues: counts.issues, pulls: counts.pulls };
  return (
    <aside class="code-leftmenu" aria-label="KS_Cloud">
      <nav class="code-leftmenu-global" aria-label="Code pages">
        {GLOBAL.map(([id, href, label, icon]) => (
          <a key={id} href={href} aria-current={here === id ? "page" : undefined} onClick={onClose}>
            <Icon name={icon} size={18} />
            <span>{label}</span>
            {countOf[id] ? <span class="code-leftmenu-count">{countOf[id]}</span> : null}
          </a>
        ))}
      </nav>
      <section class="code-leftmenu-repos" aria-label="Your repos">
        <div class="code-leftmenu-head">
          <h2>Your repos</h2>
          <button type="button" class="code-iconbtn" aria-label="Find a repo" title="Find a repo" aria-pressed={filter !== null ? "true" : "false"} onClick={() => setFilter(filter === null ? "" : null)}>
            <Icon name="search" size={16} />
          </button>
        </div>
        {filter !== null ? (
          <input ref={field} class="code-input code-leftmenu-filter" value={filter} onInput={(e) => setFilter(e.currentTarget.value)} placeholder="Find a repo" aria-label="Find a repo" onKeyDown={(e) => e.key === "Escape" && setFilter(null)} />
        ) : null}
        {!repos ? (
          <p class="code-leftmenu-note">Loading</p>
        ) : shown.length === 0 ? (
          <p class="code-leftmenu-note">{filter ? "No repo matches" : "No repos yet"}</p>
        ) : (
          <ul>
            {shown.slice(0, more || filter ? 40 : 7).map((r) => {
              const current = context?.owner === r.owner && context?.repo === r.repo;
              return (
                <li key={`${r.owner}/${r.repo}`}>
                  <a href={`/cloud/${enc(r.owner)}/${enc(r.repo)}`} aria-current={current ? "page" : undefined} onClick={onClose} title={`${r.owner}/${r.repo}`}>
                    <span class="code-leftmenu-mark" aria-hidden="true">
                      {r.repo.slice(0, 2).toUpperCase()}
                    </span>
                    <span class="code-leftmenu-repo">
                      {r.owner}/<strong>{r.repo}</strong>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
        {repos && !filter && shown.length > 7 ? (
          <button type="button" class="code-linkbtn code-leftmenu-more" onClick={() => setMore(!more)}>
            {more ? "Show fewer" : "Show more"}
          </button>
        ) : null}
      </section>
      <div class="code-leftmenu-you">
        <button type="button" class="code-leftmenu-account" aria-haspopup="menu" aria-expanded={account ? "true" : "false"} onClick={() => setAccount(!account)}>
          <span class="code-avatar" aria-hidden="true">
            {s.hasAvatar && s.avatarUrl ? <img src={s.avatarUrl} alt="" /> : s.initials || "KS"}
          </span>
          <span class="code-leftmenu-name">
            <strong>{name}</strong>
            {me.accountId ? <span>{me.accountId}</span> : null}
          </span>
        </button>
        <a class="code-iconbtn" href="/cloud/settings" aria-label="KS_Cloud settings" title="KS_Cloud settings" aria-current={route.name === "settings" ? "page" : undefined} onClick={onClose}>
          <Icon name="settings" size={18} />
        </a>
        {account ? <AccountMenu me={me} onClose={() => setAccount(false)} /> : null}
      </div>
    </aside>
  );
}

/** The account menu at the bottom of the left menu. */
function AccountMenu({ me, onClose }) {
  const items = [
    ...(me.accountId ? [{ href: `/cloud/${enc(me.accountId)}`, label: "Your Code profile", icon: "account" }] : []),
    { href: "/cloud/repos", label: "Your repositories", icon: "repo" },
    { href: "/cloud/stars", label: "Your stars", icon: "bookmark" },
    { href: "/cloud/gists", label: "Your gists", icon: "code" },
    { href: "/cloud/settings/organizations", label: "Your organizations", icon: "account" },
    { href: "/cloud/settings", label: "KS_Cloud settings", icon: "settings" },
    { href: "/account/settings/", label: "Account Settings", icon: "external" },
  ];
  const signOut = () => {
    const done = () => (location.href = "/");
    if (window.KanasakaAuth?.logout) window.KanasakaAuth.logout().then(done, done);
    else done();
  };
  return (
    <>
      <div class="code-scrim code-scrim--clear" onClick={onClose} />
      <div class="code-menu code-accountmenu" role="menu" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        {items.map((it) => (
          <a href={it.href} role="menuitem" key={it.href} onClick={onClose}>
            <Icon name={it.icon} size={18} />
            {it.label}
          </a>
        ))}
        <button type="button" role="menuitem" onClick={signOut}>
          <Icon name="close" size={18} />
          Sign out
        </button>
      </div>
    </>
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
          <a href={`/cloud/${enc(r.owner)}/${enc(r.repo)}`} key={`${r.owner}/${r.repo}`} onClick={onClose}>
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
      <div class="code-menu code-switcher" role="dialog" aria-label="Switch repo">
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

/** A repo: owner / repo (with the switcher) and its tab bar, then the section's content. */
const WATCH = [
  ["participating", "Participating"],
  ["all", "All activity"],
  ["ignore", "Ignore"],
];

/** Star (with the count) and Watch, at the end of the repo's name line. */
function RepoSocial({ owner, repo }) {
  const info = infoOf(owner, repo);
  const [star, setStar] = useState(info ? { stars: info.stars || 0, starred: Boolean(info.starred) } : null);
  const [watch, setWatch] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => setStar(info ? { stars: info.stars || 0, starred: Boolean(info.starred) } : null), [owner, repo, info?.stars, info?.starred]);
  if (!star) return null;
  const toggleStar = () =>
    api(repoApi(owner, repo, "star"), { method: star.starred ? "DELETE" : "POST", body: star.starred ? undefined : {} }).then(
      (r) => (setStar(r), info && rememberInfo(owner, repo, { ...info, ...r })),
      (e) => toast(e.message, "error"),
    );
  const openWatch = () => {
    setOpen(!open);
    if (!watch) api(repoApi(owner, repo, "watchers")).then((r) => setWatch(r.mine), () => setWatch("participating"));
  };
  const pick = (level) =>
    api(repoApi(owner, repo, "watchers"), { method: "POST", body: { level } }).then(
      (r) => (setWatch(r.mine), setOpen(false)),
      (e) => toast(e.message, "error"),
    );
  return (
    <span class="code-repohead-social">
      <button type="button" class="code-chip" aria-pressed={star.starred ? "true" : "false"} aria-label={star.starred ? "Starred" : "Star"} onClick={toggleStar}>
        <Icon name="bookmark" size={14} /> <span class="code-chip-label">{star.starred ? "Starred" : "Star"}</span> <span class="code-tabs-count">{star.stars}</span>
      </button>
      <a class="code-chip" href={`/cloud/${enc(owner)}/${enc(repo)}/cloud/fork`} aria-label="Fork">
        <Icon name="source" size={14} /> <span class="code-chip-label">Fork</span>
      </a>
      <span class="code-menu-anchor">
        <button type="button" class="code-chip" aria-haspopup="menu" aria-expanded={open ? "true" : "false"} aria-label="Watch" onClick={openWatch}>
          <Icon name="watch" size={14} /> <span class="code-chip-label">{watch && watch !== "participating" ? WATCH.find((w) => w[0] === watch)[1] : "Watch"}</span>
        </button>
        {open ? (
          <Menu
            onClose={() => setOpen(false)}
            items={WATCH.map(([id, label]) => ({ label: `${watch === id ? "● " : ""}${label}`, onClick: () => pick(id) }))}
          />
        ) : null}
      </span>
    </span>
  );
}

export function RepoFrame({ owner, repo, section, counts = {}, side, children }) {
  const [switching, setSwitching] = useState(false);
  const [sections, setSections] = useState(false);
  const base = `/cloud/${enc(owner)}/${enc(repo)}`;
  const href = (id) => (id === "overview" ? base : `${base}/${id}`);
  const title = SECTIONS.find((s) => s[0] === section)?.[1] || "";
  const tabs = useRef(null);
  useEffect(() => {
    tabs.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [section]);
  // Issues, Projects and Actions leave the tabs when the repo turns them off (Settings → Features).
  const features = infoOf(owner, repo)?.settings?.features;
  const shown = (id) => !features || !(id in features) || features[id] || id === section;
  return (
    <div class="code-repo">
      <header class="code-repohead">
        <p class="code-repohead-name">
          <a href={`/cloud/${enc(owner)}`}>{owner}</a>
          <span class="code-repohead-sep">/</span>
          <a href={base}>
            <strong>{repo}</strong>
          </a>
          <span class="code-menu-anchor">
            <button type="button" class="code-iconbtn code-repohead-switch" aria-label="Switch repo" aria-haspopup="dialog" aria-expanded={switching ? "true" : "false"} onClick={() => setSwitching(!switching)}>
              <Icon name="down" size={16} />
            </button>
            {switching ? <RepoSwitcher onClose={() => setSwitching(false)} /> : null}
          </span>
          <span class="badge">Private</span>
          {infoOf(owner, repo)?.settings?.archived ? <span class="badge">Archived</span> : null}
          {infoOf(owner, repo)?.forkedFrom?.owner ? (
            <span class="code-mono code-repohead-fork">
              forked from{" "}
              {infoOf(owner, repo).forkedFrom.readable ? (
                <a href={`/cloud/${enc(infoOf(owner, repo).forkedFrom.owner)}/${enc(infoOf(owner, repo).forkedFrom.name)}`}>
                  {infoOf(owner, repo).forkedFrom.owner}/{infoOf(owner, repo).forkedFrom.name}
                </a>
              ) : (
                `${infoOf(owner, repo).forkedFrom.owner}/${infoOf(owner, repo).forkedFrom.name}`
              )}
            </span>
          ) : null}
          <RepoSocial owner={owner} repo={repo} />
        </p>
        <nav class="code-tabs" aria-label={`${repo} sections`} ref={tabs}>
          {SECTIONS.filter(([id]) => shown(id)).map(([id, label, icon]) => (
            <a key={id} href={href(id)} aria-current={id === section ? "page" : undefined}>
              <Icon name={icon} size={16} />
              <span>{label}</span>
              {counts[id] ? <span class="code-tabs-count">{counts[id]}</span> : null}
            </a>
          ))}
        </nav>
      </header>
      <section class={`code-workspace${side ? " code-workspace--side" : ""}`} aria-label={title}>
        <div class="code-page" key={location.pathname}>
          <header class="code-head">
            <h1>{title}</h1>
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
        <button type="button" onClick={() => setSections(true)} aria-label="All sections">
          <Icon name="menu" size={20} />
          More
        </button>
      </nav>
      {sections ? (
        <Sheet title={repo} onClose={() => setSections(false)}>
          {SECTIONS.filter(([id]) => shown(id)).map(([id, label, icon]) => (
            <a href={href(id)} key={id} aria-current={id === section ? "page" : undefined} onClick={() => setSections(false)}>
              <Icon name={icon} size={18} />
              {label}
            </a>
          ))}
        </Sheet>
      ) : null}
    </div>
  );
}
