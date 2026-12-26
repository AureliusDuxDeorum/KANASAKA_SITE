/**
 * A repo's projects (plan Phase 3, redesign R5): boards with columns of cards (issues, pull requests, notes), as a board or a table; closed
 * projects, a project's columns, archived cards, insights and settings on pages of their own.
 *   /cloud/<o>/<r>/projects[/closed|/new]     /cloud/<o>/<r>/projects/<id>[?view=table|roadmap]     /cloud/<o>/<r>/projects/<id>/columns | archived | insights | settings
 * Cards move by dragging or with their column menu and arrows. Reading needs read; changing needs write.
 */
import { useState } from "preact/hooks";
import { api, ago, repoApi, repoPath } from "../lib.js";
import { navigate } from "../router.js";
import { RepoFrame } from "../components/frame.jsx";
import { Button, Dialog, Empty, ErrorState, Facts, List, Loading, NotFound, Row, Select, StatusMark, Toggle, toast } from "../components/ui.jsx";
import { Field, useData } from "./common.jsx";

const LEVELS = ["read", "write", "maintain", "admin"];
const may = (info, level) => LEVELS.indexOf(info.level) >= LEVELS.indexOf(level);
const markOf = (c) => (c.kind === "note" ? "draft" : c.state === "merged" ? "merged" : c.state === "open" ? "open" : "closed");

const BOARD_PAGES = [
  ["", "Board"],
  ["columns", "Columns"],
  ["archived", "Archived"],
  ["insights", "Insights"],
  ["settings", "Settings"],
];

export function ProjectsSection({ owner, repo, info, rest }) {
  const [id, part] = rest;
  const base = repoPath(owner, repo, "projects");
  const props = { owner, repo, info };
  let body;
  if (!id || (id === "closed" && !part)) body = <Boards {...props} state={id === "closed" ? "closed" : "open"} key={id || "open"} />;
  else if (id === "new" && !part) body = <NewProject {...props} />;
  else if (/^\d+$/.test(id) && (!part || (BOARD_PAGES.some(([x]) => x === part) && rest.length === 2))) body = <Project {...props} id={Number(id)} part={part || ""} />;
  else body = <NotFound />;
  return (
    <RepoFrame owner={owner} repo={repo} section="projects">
      {!id || id === "closed" ? (
        <nav class="code-subnav code-scroll" aria-label="Projects">
          <a href={base} aria-current={!id ? "page" : undefined}>
            Open
          </a>
          <a href={`${base}/closed`} aria-current={id === "closed" ? "page" : undefined}>
            Closed
          </a>
        </nav>
      ) : null}
      {body}
    </RepoFrame>
  );
}

function NewProject({ owner, repo, info }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  if (!may(info, "write")) return <Empty title="You may only read this repo" />;
  const submit = (e) => {
    e.preventDefault();
    setBusy(true);
    api(repoApi(owner, repo, "projects"), { method: "POST", body: { name } })
      .then((b) => (description.trim() ? api(repoApi(owner, repo, `projects/${b.id}`), { method: "POST", body: { description } }) : b))
      .then(
        (b) => navigate(`${repoPath(owner, repo, "projects")}/${b.id}`),
        (err) => (toast(err.message, "error"), setBusy(false)),
      );
  };
  return (
    <form class="code-form" onSubmit={submit}>
      <Field label="Name" id="np-name">
        <input id="np-name" class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={100} autoFocus />
      </Field>
      <Field label="Description" id="np-desc" hint={`${description.length} / 350`}>
        <input id="np-desc" class="code-input" value={description} onInput={(e) => setDescription(e.currentTarget.value)} maxLength={350} />
      </Field>
      <div class="code-form-actions">
        <Button type="submit" disabled={busy || !name.trim()}>
          {busy ? "Creating" : "Create project"}
        </Button>
        <Button variant="secondary" onClick={() => history.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** One project, its sub-menu, and the page asked for. */
function Project({ owner, repo, info, id, part }) {
  const loaded = useData(() => api(repoApi(owner, repo, `projects/${id}`)), `${owner}/${repo}:project:${id}`);
  const [live, setLive] = useState(null);
  const b = live || loaded.data;
  const call = (path, body, method = "POST") => api(repoApi(owner, repo, `projects/${id}${path}`), { method, body }).then(setLive, (e) => (toast(e.message, "error"), Promise.reject(e)));
  if (loaded.error) return loaded.error.status === 404 ? <NotFound /> : <ErrorState error={loaded.error} onRetry={loaded.reload} what="This project" />;
  if (!b) return <Loading rows={6} />;
  const base = `${repoPath(owner, repo, "projects")}/${id}`;
  const props = { owner, repo, info, id, b, call: (...a) => call(...a).catch(() => undefined) };
  return (
    <>
      <div class="code-toolbar">
        <h2 class="code-section-title">
          {b.name} {b.closed ? <span class="badge">Closed</span> : null}
        </h2>
      </div>
      <nav class="code-subnav code-scroll" aria-label={b.name}>
        {BOARD_PAGES.map(([x, label]) => (
          <a key={x} href={x ? `${base}/${x}` : base} aria-current={x === part ? "page" : undefined}>
            {label}
            {x === "archived" && b.archived?.length ? ` ${b.archived.length}` : ""}
          </a>
        ))}
      </nav>
      {part === "" ? <Board {...props} /> : part === "columns" ? <Columns {...props} /> : part === "archived" ? <Archived {...props} /> : part === "insights" ? <ProjectInsights {...props} /> : <ProjectSettings {...props} />}
    </>
  );
}

function Boards({ owner, repo, info, state = "open" }) {
  const list = useData(() => api(`${repoApi(owner, repo, "projects")}${state === "closed" ? "?state=closed" : ""}`), `${owner}/${repo}:projects:${state}`);
  const base = repoPath(owner, repo, "projects");
  return (
    <>
      {may(info, "write") ? (
        <div class="code-toolbar">
          <span />
          <Button href={`${base}/new`}>New project</Button>
        </div>
      ) : null}
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} what="Projects" />
      ) : !list.data ? (
        <Loading rows={3} />
      ) : list.data.boards.length === 0 ? (
        <Empty title={state === "closed" ? "No closed projects" : "No projects"} action={state === "open" && may(info, "write") ? { label: "New project", href: `${base}/new` } : null} />
      ) : (
        <List label="Projects">
          {list.data.boards.map((b) => (
            <Row key={b.id} href={`${base}/${b.id}`} mark={<span class="code-mono">▦</span>} title={b.name} meta={[`${b.cards} ${b.cards === 1 ? "card" : "cards"}`, b.description || null]} end={ago(b.updated_at)} />
          ))}
        </List>
      )}
    </>
  );
}

function Board({ owner, repo, info, id, b, call }) {
  const [view, setView] = useState(() => {
    const v = new URLSearchParams(location.search).get("view");
    return v === "table" || v === "roadmap" ? v : "board";
  });
  const [drag, setDrag] = useState(null);
  const write = may(info, "write") && !b.closed;
  const pick = (v) => (setView(v), history.replaceState(null, "", `${repoPath(owner, repo, "projects")}/${id}${v === "board" ? "" : `?view=${v}`}`));
  const move = (card, column, index) => call(`/cards/${card}`, { column, index });
  const link = (c) => (c.kind === "note" ? null : `${repoPath(owner, repo, c.kind === "pull" ? "pulls" : "issues")}/${c.number}`);
  return (
    <>
      <div class="code-toolbar">
        <span />
        <Toggle label="View" value={view} onChange={pick} options={[["board", "Board"], ["table", "Table"], ["roadmap", "Roadmap"]]} />
      </div>
      {view === "roadmap" ? (
        <Roadmap b={b} write={write} call={call} link={link} />
      ) : view === "table" ? (
        <div class="code-scroll">
        <table class="data-table code-table">
          <thead>
            <tr>
              <th>Card</th>
              <th>Column</th>
            </tr>
          </thead>
          <tbody>
            {b.columns.flatMap((col) =>
              col.cards.map((c) => (
                <tr key={c.id}>
                  <td>
                    <StatusMark status={markOf(c)} /> {link(c) ? <a href={link(c)}>{c.title}</a> : c.title} {c.number ? <span class="code-mono">#{c.number}</span> : null}
                  </td>
                  <td>
                    {write ? (
                      <Select class="code-select" value={col.id} onChange={(e) => move(c.id, Number(e.currentTarget.value))} aria-label={`Column of ${c.title}`}>
                        {b.columns.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      col.name
                    )}
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
        </div>
      ) : (
        <div class="code-board" role="list" aria-label="Columns">
          {b.columns.map((col) => (
            <section
              key={col.id}
              class={`code-column${drag ? " is-target" : ""}`}
              role="listitem"
              aria-label={col.name}
              onDragOver={(e) => drag && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (drag) move(drag, col.id);
                setDrag(null);
              }}
            >
              <ColumnHead col={col} write={write} call={call} />
              <ol class="code-cards">
                {col.cards.map((c, i) => (
                  <li key={c.id} class="code-card" draggable={write} onDragStart={() => setDrag(c.id)} onDragEnd={() => setDrag(null)}>
                    <p class="code-card-title">
                      <StatusMark status={markOf(c)} /> {link(c) ? <a href={link(c)}>{c.title}</a> : c.title}
                    </p>
                    {c.number ? <p class="code-mono">#{c.number}</p> : null}
                    {write ? (
                      <p class="code-card-tools">
                        <button type="button" class="code-linkbtn" disabled={i === 0} onClick={() => move(c.id, col.id, i - 1)} aria-label="Up">
                          ↑
                        </button>
                        <button type="button" class="code-linkbtn" disabled={i === col.cards.length - 1} onClick={() => move(c.id, col.id, i + 1)} aria-label="Down">
                          ↓
                        </button>
                        <Select class="code-select code-select--small" value={col.id} onChange={(e) => move(c.id, Number(e.currentTarget.value))} aria-label={`Move ${c.title}`}>
                          {b.columns.map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                        </Select>
                        <button type="button" class="code-linkbtn" onClick={() => call(`/cards/${c.id}`, { archived: true })}>
                          Archive
                        </button>
                        <button type="button" class="code-linkbtn" onClick={() => call(`/cards/${c.id}`, undefined, "DELETE")}>
                          Remove
                        </button>
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
              {write ? <AddCard col={col} call={call} /> : null}
            </section>
          ))}
          {write ? <AddColumn call={call} /> : null}
        </div>
      )}
    </>
  );
}

const DAY_MS = 86_400_000;
const dayOf = (d) => Date.parse(`${d}T00:00:00Z`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Roadmap: dated cards as bars across the months they span (a card with one date is a single day); undated cards below, to be dated. */
function Roadmap({ b, write, call, link }) {
  const cards = b.columns.flatMap((col) => col.cards.map((c) => ({ ...c, column: col.name })));
  const dated = cards.filter((c) => c.start || c.due).map((c) => ({ ...c, from: dayOf(c.start || c.due), to: dayOf(c.due || c.start) }));
  const undated = cards.filter((c) => !c.start && !c.due);
  const setDate = (c, k, v) => call(`/cards/${c.id}`, { [k]: v || null });
  const dates = (c) =>
    write ? (
      <span class="code-roadmap-dates">
        <input type="date" class="code-input code-input--short" value={c.start || ""} onChange={(e) => setDate(c, "start", e.currentTarget.value)} aria-label={`Start of ${c.title}`} />
        <input type="date" class="code-input code-input--short" value={c.due && !c.milestone ? c.due : ""} placeholder={c.milestone ? c.due : ""} onChange={(e) => setDate(c, "due", e.currentTarget.value)} aria-label={`Target of ${c.title}`} />
      </span>
    ) : (
      <span class="code-mono">{[c.start, c.due].filter(Boolean).join(" → ")}</span>
    );
  if (!cards.length) return <Empty title="No cards" />;
  let months = [];
  let start = 0;
  let span = 1;
  if (dated.length) {
    const lo = new Date(Math.min(...dated.map((c) => c.from)));
    const hi = new Date(Math.max(...dated.map((c) => c.to)));
    start = Date.UTC(lo.getUTCFullYear(), lo.getUTCMonth(), 1);
    const end = Date.UTC(hi.getUTCFullYear(), hi.getUTCMonth() + 1, 1);
    span = end - start;
    for (let t = start; t < end; ) {
      const d = new Date(t);
      const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      months.push({ label: `${MONTHS[d.getUTCMonth()]}${d.getUTCMonth() === 0 || !months.length ? ` ${d.getUTCFullYear()}` : ""}`, width: ((next - t) / span) * 100 });
      t = next;
    }
  }
  return (
    <>
      {dated.length ? (
        <div class="code-roadmap" role="table" aria-label="Roadmap">
          <div class="code-roadmap-row code-roadmap-head" role="row">
            <span role="columnheader">Card</span>
            <span class="code-roadmap-track" role="columnheader">
              {months.map((m) => (
                <span key={m.label} class="code-roadmap-month" style={{ width: `${m.width}%` }}>
                  {m.label}
                </span>
              ))}
            </span>
          </div>
          {dated
            .sort((x, y) => x.from - y.from || x.to - y.to)
            .map((c) => (
              <div key={c.id} class="code-roadmap-row" role="row">
                <span class="code-roadmap-name" role="cell">
                  <StatusMark status={markOf(c)} /> {link(c) ? <a href={link(c)}>{c.title}</a> : c.title}
                  {dates(c)}
                </span>
                <span class="code-roadmap-track" role="cell">
                  <span
                    class={`code-roadmap-bar${c.state === "closed" || c.state === "merged" ? " is-done" : ""}`}
                    style={{ left: `${((c.from - start) / span) * 100}%`, width: `${Math.max(((c.to - c.from + DAY_MS) / span) * 100, 1)}%` }}
                    title={`${c.title}: ${[c.start, c.due].filter(Boolean).join(" → ")}${c.milestone && !c.start ? ` (${c.milestone})` : ""}`}
                  />
                </span>
              </div>
            ))}
        </div>
      ) : (
        <Empty title="No dates yet" />
      )}
      {undated.length ? (
        <section class="code-section" aria-label="No dates">
          <h2 class="code-section-title">No dates</h2>
          <List label="Cards without dates">
            {undated.map((c) => (
              <Row key={c.id} href={write ? null : link(c)} mark={<StatusMark status={markOf(c)} />} title={c.title} meta={[c.column, c.number ? `#${c.number}` : null]} end={write ? dates(c) : null} />
            ))}
          </List>
        </section>
      ) : null}
    </>
  );
}

function ColumnHead({ col, write, call }) {
  const [name, setName] = useState(null);
  if (name !== null)
    return (
      <form
        class="code-filter"
        onSubmit={(e) => {
          e.preventDefault();
          call("/columns", { id: col.id, name }).then(() => setName(null));
        }}
      >
        <input class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={100} aria-label="Column name" autoFocus />
      </form>
    );
  return (
    <header class="code-column-head">
      <h3 class="code-subtitle">
        {col.name} <span class="code-mono">{col.cards.length}</span>
      </h3>
      {write ? (
        <span class="code-actions">
          <button type="button" class="code-linkbtn" onClick={() => setName(col.name)}>
            Rename
          </button>
          {col.cards.length === 0 ? (
            <button type="button" class="code-linkbtn" onClick={() => call(`/columns/${col.id}`, undefined, "DELETE")}>
              Delete
            </button>
          ) : null}
        </span>
      ) : null}
    </header>
  );
}

function AddCard({ col, call }) {
  const [text, setText] = useState("");
  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    const m = t.match(/^#?(\d{1,9})$/);
    call("/cards", m ? { column: col.id, number: Number(m[1]) } : { column: col.id, note: t }).then(() => setText(""));
  };
  return (
    <form class="code-filter" onSubmit={submit}>
      <input class="code-input" value={text} onInput={(e) => setText(e.currentTarget.value)} placeholder="#12 or a note" aria-label={`Add to ${col.name}`} maxLength={2000} />
    </form>
  );
}

function AddColumn({ call }) {
  const [name, setName] = useState("");
  return (
    <form
      class="code-column code-column--new"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) call("/columns", { name }).then(() => setName(""));
      }}
    >
      <input class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value)} placeholder="New column" aria-label="New column" maxLength={100} />
    </form>
  );
}

/** The columns as a list: rename, move left or right, delete (with its cards), add. */
function Columns({ info, b, call }) {
  const write = may(info, "write") && !b.closed;
  const [names, setNames] = useState({});
  return (
    <>
      <List label="Columns">
        {b.columns.map((col, i) => (
          <Row
            key={col.id}
            mark={<span class="code-mono">{i + 1}</span>}
            title={
              write ? (
                <input class="code-input" value={names[col.id] ?? col.name} onInput={(e) => setNames({ ...names, [col.id]: e.currentTarget.value })} maxLength={100} aria-label={`Name of ${col.name}`} />
              ) : (
                col.name
              )
            }
            meta={[`${col.cards.length} ${col.cards.length === 1 ? "card" : "cards"}`]}
            end={
              write ? (
                <span class="code-actions">
                  {names[col.id] !== undefined && names[col.id].trim() && names[col.id] !== col.name ? (
                    <Button variant="secondary" onClick={() => call("/columns", { id: col.id, name: names[col.id] }).then(() => setNames({ ...names, [col.id]: undefined }))}>
                      Save
                    </Button>
                  ) : null}
                  <button type="button" class="code-iconbtn" aria-label={`Delete ${col.name}`} title="Delete" disabled={b.columns.length === 1} onClick={() => call(`/columns/${col.id}`, undefined, "DELETE")}>
                    ✕
                  </button>
                </span>
              ) : null
            }
          />
        ))}
      </List>
      {write ? <AddColumn call={call} /> : null}
    </>
  );
}

/** Cards taken off the board, newest first; each comes back to its column. */
function Archived({ owner, repo, info, b, call }) {
  const write = may(info, "write") && !b.closed;
  if (!b.archived?.length) return <Empty title="No archived cards" />;
  return (
    <List label="Archived cards">
      {b.archived.map((c) => (
        <Row
          key={c.id}
          href={c.kind === "note" ? undefined : `${repoPath(owner, repo, c.kind === "pull" ? "pulls" : "issues")}/${c.number}`}
          mark={<StatusMark status={markOf(c)} />}
          title={c.title}
          meta={[c.number ? `#${c.number}` : "note", c.column, `archived ${ago(c.archived_at)}`]}
          end={
            write ? (
              <span class="code-actions" onClick={(e) => e.preventDefault()}>
                <Button variant="secondary" onClick={() => call(`/cards/${c.id}`, { archived: false })}>
                  Restore
                </Button>
              </span>
            ) : null
          }
        />
      ))}
    </List>
  );
}

/** How the project stands: cards per column, and of the issues and pulls on it how many are open, closed or merged. */
function ProjectInsights({ b }) {
  const cards = b.columns.flatMap((c) => c.cards);
  const tally = (f) => cards.filter(f).length;
  const total = cards.length || 1;
  return (
    <>
      <Facts items={[["Cards", cards.length], ["Open", tally((c) => c.state === "open")], ["Closed", tally((c) => c.state === "closed")], ["Merged", tally((c) => c.state === "merged")], ["Notes", tally((c) => c.kind === "note")]]} />
      <List label="By column">
        {b.columns.map((col) => (
          <Row
            key={col.id}
            mark={<span class="code-mono">▥</span>}
            title={col.name}
            meta={[`${col.cards.length} ${col.cards.length === 1 ? "card" : "cards"}`]}
            end={
              <span class="code-meter" role="meter" aria-label={col.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((col.cards.length / total) * 100)}>
                <span style={{ transform: `scaleX(${col.cards.length / total})` }} />
              </span>
            }
          />
        ))}
      </List>
    </>
  );
}

/** Name, description, closing and deleting. */
function ProjectSettings({ owner, repo, info, id, b, call }) {
  const write = may(info, "write");
  const [name, setName] = useState(b.name);
  const [description, setDescription] = useState(b.description || "");
  const [confirm, setConfirm] = useState(false);
  if (!write) return <Empty title="You may only read this repo" />;
  return (
    <>
      <form
        class="code-form"
        onSubmit={(e) => {
          e.preventDefault();
          call("", { name, description }).then(() => toast("Saved."));
        }}
      >
        <Field label="Name" id="ps-name">
          <input id="ps-name" class="code-input" value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={100} />
        </Field>
        <Field label="Description" id="ps-desc" hint={`${description.length} / 350`}>
          <input id="ps-desc" class="code-input" value={description} onInput={(e) => setDescription(e.currentTarget.value)} maxLength={350} />
        </Field>
        <div class="code-form-actions">
          <Button type="submit" disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
      <div class="callout code-danger">
        <p class="code-state-title">{b.closed ? "Reopen" : "Close"}</p>
        <Button variant="secondary" onClick={() => call("", { closed: !b.closed })}>
          {b.closed ? "Reopen project" : "Close project"}
        </Button>
      </div>
      <div class="callout code-danger">
        <p class="code-state-title">Delete</p>
        <Button variant="secondary" onClick={() => setConfirm(true)}>
          Delete project
        </Button>
      </div>
      {confirm ? (
        <Dialog
          title={`Delete ${b.name}?`}
          onClose={() => setConfirm(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
              <Button onClick={() => api(repoApi(owner, repo, `projects/${id}`), { method: "DELETE" }).then(() => navigate(repoPath(owner, repo, "projects")), (e) => toast(e.message, "error"))}>Delete</Button>
            </>
          }
        >
          <p>Its columns and cards go with it.</p>
        </Dialog>
      ) : null}
    </>
  );
}
