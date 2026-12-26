/**
 * The inbox (plan Phase 4): what happened in your repos that concerns you -- assignments, mentions, comments on what you took part in,
 * reviews, state changes, your runs, your agents' pull requests. Also the global Issues and Pull requests pages, and a repo's own inbox.
 *   /cloud/inbox[/issues|/pulls|/mentions|/reviews|/actions|/agents|/done]     /cloud/issues     /cloud/pulls     /cloud/<o>/<r>/inbox
 * Keyboard: j / k move, x selects, e marks done, Enter opens.
 */
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, ago, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { GlobalPage, RepoFrame } from "../components/frame.jsx";
import { Button, Empty, ErrorState, FilterBar, Loading, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { runMark } from "./actions.jsx";

const FILTERS = [
  ["all", "All", {}],
  ["issues", "Issues", { kind: "issue" }],
  ["pulls", "Pull requests", { kind: "pull" }],
  ["mentions", "Mentions", { reason: "mentioned" }],
  ["reviews", "Reviews", { reason: "review" }],
  ["actions", "Actions", { kind: "run" }],
  ["agents", "Agents", { reason: "agent" }],
];
const REASON_WORDS = { assigned: "assigned", mentioned: "mentioned", author: "yours", comment: "comment", review: "review", state: "state", run: "run", agent: "agent", watching: "watching" };

/** Tells the Code bar to count again (after reading or clearing items). */
export const countsChanged = () => window.dispatchEvent(new Event("code-counts"));

const hrefOf = (i) => (i.kind === "run" ? `${repoPath(i.owner, i.repo, "actions")}/runs/${i.ref}` : `${repoPath(i.owner, i.repo, i.kind === "pull" ? "pulls" : "issues")}/${i.ref}`);
const markOf = (i) => {
  const s = i.subject;
  if (i.kind === "run") return runMark(s.status);
  if (s.state === "merged") return "merged";
  if (s.state === "closed") return "closed";
  return s.draft ? "draft" : "open";
};

export function InboxPage({ me, kind = null, owner = null, repo = null, view = "", nav = null }) {
  const search = new URLSearchParams(location.search);
  // The global inbox's views are addresses (/cloud/inbox/mentions, /cloud/inbox/done); the old ?f= and ?done=1 still work.
  const fromView = FILTERS.some(([id]) => id === view) ? view : null;
  const [filter, setFilter] = useState(kind === "issue" ? "issues" : kind === "pull" ? "pulls" : fromView || search.get("f") || "all");
  const [done, setDone] = useState(view === "done" || search.get("done") === "1");
  const [unread, setUnread] = useState(false);
  const [sort, setSort] = useState("newest");
  const [text, setText] = useState("");
  const [repoPick, setRepoPick] = useState(owner && repo ? `${owner}/${repo}` : "");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [picked, setPicked] = useState(new Set());
  const [cursor, setCursor] = useState(0);
  const listRef = useRef(null);
  const base = owner && repo ? repoPath(owner, repo, "inbox") : kind === "issue" ? "/cloud/issues" : kind === "pull" ? "/cloud/pulls" : "/cloud/inbox";
  const query = useMemo(() => {
    const q = new URLSearchParams({ ...FILTERS.find(([id]) => id === filter)[2], sort, ...(done ? { done: "1" } : {}), ...(unread ? { unread: "1" } : {}) });
    if (repoPick) {
      const [o, r] = repoPick.split("/");
      q.set("owner", o);
      q.set("repo", r);
    }
    return q.toString();
  }, [filter, done, unread, sort, repoPick]);
  const load = () =>
    api(`/api/code/inbox?${query}`).then(
      (d) => (setData(d), setError(null)),
      (e) => setError(e),
    );
  useEffect(() => {
    setData(null);
    setPicked(new Set());
    setCursor(0);
    load();
    if (!kind && !(owner && repo)) history.replaceState(null, "", done ? `${base}/done${filter !== "all" ? `?f=${filter}` : ""}` : `${base}${filter !== "all" ? `/${filter}` : ""}`);
  }, [query]);
  const items = (data?.items || []).filter((i) => !text || `${i.subject.title || i.subject.workflow || ""} ${i.owner}/${i.repo} #${i.ref}`.toLowerCase().includes(text.toLowerCase()));
  const repos = useMemo(() => [...new Set((data?.items || []).map((i) => `${i.owner}/${i.repo}`))].sort(), [data]);
  const mark = (keys, flags) =>
    api("/api/code/inbox/mark", { method: "POST", body: { keys, ...flags } }).then(
      () => (setPicked(new Set()), countsChanged(), load()),
      (e) => toast(e.message, "error"),
    );
  const open = (i) => {
    if (!i.read) api("/api/code/inbox/mark", { method: "POST", body: { keys: [i.key], read: true } }).then(countsChanged, () => undefined);
    navigate(hrefOf(i));
  };
  const toggle = (key) => {
    const next = new Set(picked);
    next.has(key) ? next.delete(key) : next.add(key);
    setPicked(next);
  };
  // Keyboard, while focus is not in a field.
  useEffect(() => {
    const on = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) return;
      const i = items[cursor];
      if (e.key === "j") setCursor(Math.min(cursor + 1, items.length - 1));
      else if (e.key === "k") setCursor(Math.max(cursor - 1, 0));
      else if (e.key === "x" && i) toggle(i.key);
      else if (e.key === "e" && (picked.size || i)) mark(picked.size ? [...picked] : [i.key], { done: !done });
      else if (e.key === "Enter" && i && listRef.current?.contains(document.activeElement)) open(i);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [items, cursor, picked, done]);
  useEffect(() => {
    listRef.current?.querySelectorAll(".code-inbox-row")[cursor]?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const rail = !kind ? (
    <nav class="code-inbox-rail" aria-label="Filters">
      {FILTERS.map(([id, label]) => (
        <a key={id} class="code-inbox-filter" href={`/cloud/inbox${id === "all" ? "" : `/${id}`}`} aria-current={filter === id && !done ? "page" : undefined}>
          {label}
        </a>
      ))}
      <a class="code-inbox-filter" href="/cloud/inbox/done" aria-current={done ? "page" : undefined}>
        Done
      </a>
    </nav>
  ) : null;
  const body = (
    <div class={`code-inbox${rail ? " code-inbox--rail" : ""}`}>
      {rail}
      <div>
        <div class="code-toolbar">
          <Toggle
            label="Inbox or done"
            value={done ? "done" : "inbox"}
            onChange={(v) => setDone(v === "done")}
            options={[
              ["inbox", `Inbox${data?.counts && !done && filter === "all" && !repoPick ? ` ${data.counts.issues + data.counts.pulls + data.counts.runs}` : data && !done ? ` ${items.length}` : ""}`],
              ["done", "Done"],
            ]}
          />
          {picked.size ? (
            <span class="code-actions">
              <Button variant="secondary" onClick={() => mark([...picked], { done: !done })}>
                {done ? "Back to inbox" : "Done"} ({picked.size})
              </Button>
              <Button variant="secondary" onClick={() => mark([...picked], { read: true })}>
                Read
              </Button>
              <Button variant="secondary" onClick={() => mark([...picked], { read: false })}>
                Unread
              </Button>
            </span>
          ) : null}
        </div>
        <FilterBar query={text} onQuery={setText} placeholder="Filter" sort={{ value: sort, onChange: setSort, options: [["newest", "Newest"], ["oldest", "Oldest"]] }} />
        <div class="code-filter">
          {!(owner && repo) ? (
            <Select class="code-select" value={repoPick} onChange={(e) => setRepoPick(e.currentTarget.value)} aria-label="Repo">
              <option value="">All repos</option>
              {[...new Set([...repos, ...(repoPick ? [repoPick] : [])])].map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </Select>
          ) : null}
          <label class="code-check">
            <input type="checkbox" checked={unread} onChange={(e) => setUnread(e.currentTarget.checked)} /> Unread
          </label>
          {items.length ? (
            <label class="code-check">
              <input type="checkbox" checked={picked.size === items.length} onChange={(e) => setPicked(e.currentTarget.checked ? new Set(items.map((i) => i.key)) : new Set())} /> All
            </label>
          ) : null}
        </div>
        {error ? (
          <ErrorState error={error} onRetry={load} what="Your inbox" />
        ) : !data ? (
          <Loading rows={6} label="Loading your inbox" />
        ) : items.length === 0 ? (
          <Empty title={done ? "Nothing done yet" : text ? "Nothing matches" : "All clear"} />
        ) : (
          <ul class="code-list" aria-label="Inbox" ref={listRef}>
            {items.map((i, n) => (
              <li key={i.key} class={`code-inbox-row${i.read ? "" : " is-unread"}${n === cursor ? " is-cursor" : ""}`}>
                <input type="checkbox" checked={picked.has(i.key)} onChange={() => toggle(i.key)} aria-label={`Select ${i.subject.title || i.subject.workflow}`} />
                <span class="code-inbox-dot" aria-label={i.read ? undefined : "Unread"} />
                <a
                  class="code-row"
                  href={hrefOf(i)}
                  onClick={(e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    open(i);
                  }}
                  onFocus={() => setCursor(n)}
                >
                  <span class="code-row-mark">
                    <StatusMark status={markOf(i)} />
                  </span>
                  <span class="code-row-main">
                    <span class="code-row-title">{i.kind === "run" ? `${i.subject.workflow} · ${i.detail || i.subject.status}` : i.subject.title}</span>
                    <span class="code-row-meta">
                      {[`${i.owner}/${i.repo}${i.kind === "run" ? "" : ` #${i.ref}`}`, REASON_WORDS[i.reason], i.actor.name, i.kind !== "run" && i.subject.assignees?.some((a) => a.id === me.userKey) ? "you" : null, i.kind !== "run" && i.subject.assignees?.some((a) => a.id.startsWith("agent:")) ? "an agent" : null]
                        .filter(Boolean)
                        .map((m, k) => (
                          <span key={k}>{m}</span>
                        ))}
                    </span>
                  </span>
                  <span class="code-row-end">{ago(i.at)}</span>
                </a>
                {!done ? (
                  <button type="button" class="code-linkbtn" onClick={() => mark([i.key], { done: true })} aria-label="Done">
                    Done
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
  if (owner && repo)
    return (
      <RepoFrame owner={owner} repo={repo} section="inbox">
        {body}
      </RepoFrame>
    );
  return (
    <GlobalPage title={kind === "issue" ? "Issues" : kind === "pull" ? "Pull requests" : "Inbox"}>
      {nav}
      {body}
    </GlobalPage>
  );
}

/** The Code bar's counts: one source (the inbox), refreshed on navigation, every minute, and when items change. */
export function useCounts(loc) {
  const [counts, setCounts] = useState({});
  useEffect(() => {
    let alive = true;
    const get = () => api("/api/code/inbox/counts").then((c) => alive && setCounts(c), () => undefined);
    get();
    const t = setInterval(get, 60_000);
    window.addEventListener("code-counts", get);
    return () => ((alive = false), clearInterval(t), window.removeEventListener("code-counts", get));
  }, [loc]);
  return counts;
}
