/**
 * A cloud task's run, read only: the run track, the assessment badge, the outcome, the task graph, the sub-agent lanes and the checklist,
 * as KS_C draws them (KS_C1 src/components/orchestra/, the owner-approved mockup), with the same glyphs and info tags. The view logic is
 * lib.js's (ported from KS_C's view.ts); styles in assets/css/code.css (".oc-"). Status is shape, fill, weight and motion, never hue. The
 * model's words are text children only, never markup. No inline styles: per-element values are data attributes.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { ELEMENT_NAME, INFO, LAYOUT, assessmentBadge, checklist, graphLayout, lanes, outcomeView, trackCounts, trackStations } from "../lib.js";

// ── Glyphs and marks: straight strokes on a 24 grid, square caps, no circles (KS_C's glyphs.tsx) ──
const GLYPH_PATHS = {
  lens: "M5 5H15V15H5Z M15 15L19 19",
  pencil: "M5 19V15L15 5L19 9L9 19Z",
  check: "M5 12L10 17L19 8",
  eye: "M4 12L9 7H15L20 12L15 17H9Z M12 10L14 12L12 14L10 12Z",
  merge: "M7 4V11L12 16 M17 4V11L12 16 M12 16V21",
  flag: "M7 21V4 M7 4H17L13 8L17 12H7",
  web: "M5 5H19V19H5Z M12 5V19 M5 12H19",
  file: "M6 4H14L18 8V20H6Z M14 4V8H18",
  prompt: "M5 7L10 12L5 17 M13 17H19",
  shield: "M12 4L19 11V13L12 20L5 13V11Z",
  plug: "M9 3V8 M15 3V8 M6 8H18V14L15 17H9L6 14Z M12 17V21",
  commit: "M12 3V8 M12 8L16 12L12 16L8 12Z M12 16V21",
  direct: "M3 12H20 M14 6L20 12L14 18",
  light: "M3 9H9V15H3Z M9 12H15 M15 9H21V15H15Z",
  strategic: "M2 10H6V14H2Z M6 12H10 M10 6V18 M10 6H14 M10 18H14 M14 3H21V9H14Z M14 15H21V21H14Z",
};
const KIND_GLYPH = { investigate: "lens", implement: "pencil", test: "check", review: "eye", integrate: "merge", checkpoint: "flag", research: "web", document: "file" };
const ROLE_GLYPH = { explorer: "lens", coder: "prompt", tester: "check", reviewer: "shield", researcher: "web" };
const TOOL_GLYPH = { read: "file", search: "lens", edit: "pencil", run: "prompt", test: "check", web: "web", plugin: "plug", git: "commit" };
const MODE_GLYPH = { direct: "direct", lightweight: "light", strategic: "strategic" };
const OUTCOME_WORD = { completed: "Completed", completed_with_limitations: "Completed with limitations", blocked: "Blocked", failed: "Failed", cancelled: "Cancelled", running: "Running" };

function Glyph({ name, size = 18, label }) {
  return (
    <svg class="oc-g" width={size} height={size} viewBox="0 0 24 24" {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": "true" })}>
      <path d={GLYPH_PATHS[name] || GLYPH_PATHS.prompt} />
    </svg>
  );
}

/** A task's status as a 14 px square: outline, inner square, half fill, solid, cut-out cross, bar, slash or struck small square. */
function StatusMark({ status, label }) {
  const inner =
    status === "running" ? (
      <>
        <rect x="1.5" y="1.5" width="11" height="11" />
        <rect class="f" x="4.5" y="4.5" width="5" height="5" />
      </>
    ) : status === "validating" ? (
      <>
        <rect x="1.5" y="1.5" width="11" height="11" />
        <path class="f" d="M1.5 12.5L12.5 1.5V12.5Z" />
      </>
    ) : status === "completed" ? (
      <rect class="f" x="1" y="1" width="12" height="12" />
    ) : status === "failed" ? (
      <>
        <rect class="f" x="1" y="1" width="12" height="12" />
        <path class="k" d="M4 4L10 10 M10 4L4 10" />
      </>
    ) : status === "blocked" ? (
      <>
        <rect x="1.5" y="1.5" width="11" height="11" />
        <rect class="f" x="1.5" y="5.5" width="11" height="3" />
      </>
    ) : status === "skipped" ? (
      <>
        <rect x="1.5" y="1.5" width="11" height="11" />
        <path d="M1.5 12.5L12.5 1.5" />
      </>
    ) : status === "cancelled" ? (
      <>
        <rect x="3.5" y="3.5" width="7" height="7" />
        <path d="M0 7H14" />
      </>
    ) : (
      <rect x="1.5" y="1.5" width="11" height="11" />
    );
  return (
    <svg class="oc-sm" data-s={status} width="14" height="14" viewBox="0 0 14 14" {...(label === "" ? { "aria-hidden": "true" } : { role: "img", "aria-label": label ?? status })}>
      {inner}
    </svg>
  );
}

/** How a run ended, at 56 px (or 20 px on the track). Running is a dashed empty square. */
function OutcomeMark({ outcome, size = 56 }) {
  const inner = {
    completed: <rect class="f" x="4" y="4" width="48" height="48" />,
    completed_with_limitations: (
      <>
        <rect x="5.5" y="5.5" width="45" height="45" />
        <path class="f" d="M4 52V4H52L4 52Z" />
      </>
    ),
    blocked: (
      <>
        <rect x="5.5" y="5.5" width="45" height="45" />
        <rect class="f" x="4" y="22" width="48" height="12" />
      </>
    ),
    failed: (
      <>
        <rect class="f" x="4" y="4" width="48" height="48" />
        <path class="k" d="M16 16L40 40 M40 16L16 40" />
      </>
    ),
    cancelled: (
      <>
        <rect x="14" y="14" width="28" height="28" />
        <path d="M0 28H56" />
      </>
    ),
    running: <rect class="open" x="5.5" y="5.5" width="45" height="45" />,
  }[outcome];
  return (
    <svg class="oc-om" data-o={outcome} width={size} height={size} viewBox="0 0 56 56" aria-hidden="true">
      {inner}
    </svg>
  );
}

// ── An element's label and its info tag: hover and focus show it (CSS), a tap or a long press opens it, Escape or a press elsewhere closes it ──
const LONG_PRESS_MS = 450;

function InfoTag({ prefix, el, extra }) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const timer = useRef(undefined);
  const held = useRef(false);
  const box = useRef(null);
  useEffect(() => {
    const away = (e) => {
      if (!box.current?.contains(e.target)) setOpen(false);
    };
    const key = (e) => {
      if (e.key === "Escape") (setOpen(false), setDismissed(true));
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => (document.removeEventListener("pointerdown", away), document.removeEventListener("keydown", key));
  }, []);
  const clear = () => clearTimeout(timer.current);
  const name = ELEMENT_NAME[el];
  return (
    <div class="oc-label" ref={box} data-dismissed={dismissed ? "true" : undefined} onPointerEnter={() => setDismissed(false)} onFocusIn={() => setDismissed(false)}>
      <span id={`${prefix}-${el}-name`}>{name}</span>
      <button
        type="button"
        class="oc-i"
        aria-label={`About ${name}`}
        aria-describedby={`${prefix}-${el}-tag`}
        aria-expanded={open ? "true" : "false"}
        onPointerDown={() => {
          held.current = false;
          clear();
          timer.current = setTimeout(() => ((held.current = true), setOpen(true), setDismissed(false)), LONG_PRESS_MS);
        }}
        onPointerUp={clear}
        onPointerLeave={clear}
        onPointerCancel={clear}
        onContextMenu={(e) => e.preventDefault()}
        onClick={() => {
          if (held.current) held.current = false;
          else (setOpen((o) => !o), setDismissed(false));
        }}
      >
        i
      </button>
      <span class="oc-tag" role="tooltip" id={`${prefix}-${el}-tag`}>
        {INFO[el]}
        {extra}
      </span>
    </div>
  );
}

function Element({ prefix, el, extra, children }) {
  return (
    <section class="oc-el" data-el={el} aria-labelledby={`${prefix}-${el}-name`} aria-describedby={`${prefix}-${el}-tag`}>
      <InfoTag prefix={prefix} el={el} extra={extra} />
      {children}
    </section>
  );
}

// ── 1 The run track ──
const STATION = { assessing: "Assess", planning: "Plan", awaiting_approval: "Approve", executing: "Execute", verifying: "Verify", closed: "Done", done: "Done" };
const END = { completed: "Done", completed_with_limitations: "Done", blocked: "Blocked", failed: "Failed", cancelled: "Cancelled" };
const WORD = { passed: "passed", current: "now", next: "ahead" };

export function RunTrack({ run, prefix }) {
  const all = trackStations(run);
  const main = all.filter((s) => s.state !== "branch");
  const branches = all.filter((s) => s.state === "branch");
  const counts = trackCounts(run);
  const closed = run.stage === "closed" && run.outcome;
  const plural = branches.length === 1 ? "replan" : "replans";
  return (
    <Element prefix={prefix} el="track">
      <ol class="oc-track" data-n={main.length}>
        {main.map((s) => {
          const end = s.id === "done" && closed;
          const name = end ? END[run.outcome] : STATION[s.id];
          const sub = s.id === "planning" && branches.length ? `v${run.graph.version}` : s.id === "executing" && counts.total ? `${counts.done}/${counts.total}` : "";
          return (
            <li key={s.id} class="oc-st" data-p={end ? "end" : s.state} aria-label={`${name}, ${end ? OUTCOME_WORD[run.outcome] : WORD[s.state]}${sub ? `, ${sub}` : ""}`}>
              <span class="oc-st-mark">{end ? <OutcomeMark outcome={run.outcome} size={20} /> : null}</span>
              <span class="oc-st-name">{name}</span>
              <span class="oc-st-sub">{sub}</span>
            </li>
          );
        })}
      </ol>
      {branches.length ? (
        <div class="oc-replan" data-n={main.length} role="img" aria-label={`${branches.length} ${plural}: ${branches.map((r) => `v${r.version}${r.reason ? `, ${r.reason}` : ""}`).join("; ")}`}>
          <span class="oc-replan-mark">
            {branches.map((r, i) => (
              <i key={i} class={i === branches.length - 1 ? "f" : ""} title={r.reason ? `v${r.version}: ${r.reason}` : `v${r.version}`} />
            ))}
            <span>
              {branches.length} {plural}
            </span>
          </span>
        </div>
      ) : null}
    </Element>
  );
}

// ── 2 The assessment badge ──
const STEP = { low: 1, medium: 2, high: 3 };

function Pips({ on, of, tall }) {
  return (
    <span class={`oc-pips${tall ? " lv" : ""}`} aria-hidden="true">
      {Array.from({ length: of }, (_, i) => (
        <i key={i} class={i < on ? "on" : ""} />
      ))}
    </span>
  );
}

export function AssessmentBadge({ run, prefix }) {
  if (!run.assessment)
    return (
      <Element prefix={prefix} el="badge">
        <p class="oc-none">Assessing</p>
      </Element>
    );
  const b = assessmentBadge(run.assessment);
  const reasons = (
    <ul>
      {b.reasons.map((r) => (
        <li key={r}>
          <b>{r.slice(0, r.indexOf(":"))}</b>
          {r.slice(r.indexOf(":") + 1)}
        </li>
      ))}
    </ul>
  );
  return (
    <Element prefix={prefix} el="badge" extra={reasons}>
      <div class="oc-badge" role="img" aria-label={`${b.mode} mode, ${b.risk} risk, ${b.reversibility} reversibility, budget ${b.budget} of 5`}>
        <div class="oc-badge-mode">
          <Glyph name={MODE_GLYPH[b.mode] || "direct"} size={28} />
          <b>{b.mode}</b>
        </div>
        <div class="oc-badge-rows">
          <div class="oc-badge-row">
            <span>risk</span>
            <Pips on={STEP[b.risk]} of={3} tall />
          </div>
          <div class="oc-badge-row">
            <span>reversible</span>
            <Pips on={STEP[b.reversibility]} of={3} tall />
          </div>
          <div class="oc-badge-row">
            <span>budget</span>
            <Pips on={b.budget} of={5} />
          </div>
        </div>
      </div>
    </Element>
  );
}

// ── 4 The task graph ──
const TOP = 18;
const PAD = 2;
const cutText = (s, n = 25) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const dropped = (s) => s === "cancelled" || s === "skipped";

export function TaskGraph({ run, prefix }) {
  const tasks = run.graph.tasks;
  const by = new Map(tasks.map((t) => [t.id, t]));
  const g = graphLayout(tasks);
  const at = new Map(g.nodes.map((n) => [n.id, n]));
  const { nodeW: W, nodeH: H, gapX } = LAYOUT;
  const width = Math.max(0, ...g.nodes.map((n) => n.x + W)) + PAD * 2;
  const height = Math.max(0, ...g.nodes.map((n) => n.y + H)) + PAD * 2 + TOP;
  const x = (id) => at.get(id).x + PAD;
  const y = (id) => at.get(id).y + PAD + TOP;
  return (
    <Element prefix={prefix} el="graph">
      <div class="oc-graphwrap">
        <svg class="oc-graph" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="list" aria-label={`Task graph, version ${run.graph.version}, ${tasks.length} tasks`}>
          <defs>
            <pattern id={`${prefix}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="1.5" height="6" fill="currentColor" opacity=".35" />
            </pattern>
          </defs>
          <text class="oc-gver" x={PAD} y="11">
            v{run.graph.version} · {tasks.length} tasks
          </text>
          {g.edges.map((e) => {
            const from = by.get(e.from);
            const to = by.get(e.to);
            const x1 = x(e.from) + W;
            const y1 = y(e.from) + H / 2;
            const x2 = x(e.to);
            const y2 = y(e.to) + H / 2;
            const cls = `oc-edge${e.dashed ? " dash" : from.status === "completed" ? " done" : ""}${dropped(from.status) || dropped(to.status) ? " faded" : ""}`;
            return <path key={`${e.from}-${e.to}`} class={cls} d={`M${x1} ${y1}H${x2 - gapX / 2}V${y2}H${x2}`} />;
          })}
          {tasks.map((t) => {
            const why = t.endedReason || t.createdReason;
            return (
              <g key={t.id} class="oc-node" data-s={t.status} transform={`translate(${x(t.id)} ${y(t.id)})`} tabIndex={0} role="listitem" aria-label={`${t.id}, ${t.kind}, ${t.status}: ${t.objective}.${why ? ` ${why}` : ""}`}>
                <title>{why ? `${t.objective} — ${why}` : t.objective}</title>
                <path class="fr" d={`M0.5 0.5H${W - 8.5}L${W - 0.5} 8.5V${H - 0.5}H0.5Z`} />
                {t.status === "validating" ? <path class="hatch" fill={`url(#${prefix}-hatch)`} d={`M0 0H${W}V${H}H0Z`} /> : null}
                <svg class="oc-g gl" x="10" y="8" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                  <path d={GLYPH_PATHS[KIND_GLYPH[t.kind] || "pencil"]} />
                </svg>
                <text class="id" x="32" y="20">
                  {t.id}
                  {t.role ? `  ${t.role}` : ""}
                </text>
                <text class="tx" x="10" y="42">
                  {cutText(t.objective)}
                </text>
                <g class="gl" transform={`translate(${W - 24} 12)`}>
                  <StatusMark status={t.status} label="" />
                </g>
                {t.status === "running" ? <rect class="scan" x="1" y={H - 3} width="26" height="2" /> : null}
              </g>
            );
          })}
        </svg>
      </div>
    </Element>
  );
}

// ── 5 The checklist ──
export function Checklist({ run, prefix }) {
  const objective = new Map(run.graph.tasks.map((t) => [t.id, t.objective]));
  const rows = checklist(run);
  return (
    <Element prefix={prefix} el="list">
      {rows.length === 0 ? (
        <p class="oc-none">No tasks yet</p>
      ) : (
        <ul class="oc-list">
          {rows.map((r) => (
            <li key={r.id} class="oc-row" tabIndex={0} data-s={r.status} data-d={Math.min(r.depth, 8)} title={r.why} aria-label={`${r.id}, ${r.status}: ${objective.get(r.id)}.${r.why ? ` ${r.why}` : ""}`}>
              <StatusMark status={r.status} label="" />
              <Glyph name={KIND_GLYPH[r.glyph] || "pencil"} size={16} />
              <span class="tx">
                <span class="id">{r.id}</span>
                {objective.get(r.id)}
              </span>
              <span class="st">{r.status}</span>
            </li>
          ))}
        </ul>
      )}
    </Element>
  );
}

// ── 6 The sub-agent lanes (machine view, black in both themes) ──
const RING = 88;
const LANE_WORD = { passed: "passed", incomplete: "incomplete", failed: "failed" };

function Ring({ lane }) {
  const len = lane.rounds !== null && lane.budget ? Math.min(RING, (lane.rounds / lane.budget) * RING) : 0;
  return (
    <span class="oc-ring">
      <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
        <rect class="t" x="2" y="2" width="22" height="22" />
        <rect class="v" x="2" y="2" width="22" height="22" stroke-dasharray={`${len.toFixed(1)} ${RING}`} />
      </svg>
      {lane.rounds ?? "–"}
      {lane.budget !== null ? `/${lane.budget}` : ""}
    </span>
  );
}

export function SubagentLanes({ run, prefix }) {
  const all = lanes(run);
  const live = all.filter((l) => l.state === "running");
  const chips = all.filter((l) => l.state !== "running");
  const [shown, setShown] = useState(null);
  const summary = (taskId) => run.graph.tasks.find((t) => t.id === taskId)?.result?.summary;
  const open = shown !== null ? chips[shown] : undefined;
  return (
    <Element prefix={prefix} el="lanes">
      <div class="oc-black oc-lanes">
        {all.length === 0 ? <p class="oc-none">No sub-agents: done inline</p> : null}
        {live.length ? (
          <ul class="oc-lane-list">
            {live.map((l, i) => (
              <li key={i} class="oc-lane" aria-label={`${l.role} on ${l.taskId}, ${l.modelId}, ${l.rounds ?? "unknown"}${l.budget !== null ? ` of ${l.budget}` : ""} rounds, ${l.waiting ? "waiting for approval" : "running"}`}>
                <Glyph name={ROLE_GLYPH[l.role] || "prompt"} size={22} />
                <span class="oc-lane-who">
                  <b>{l.role}</b>
                  <span>
                    {l.taskId} {l.objective}
                  </span>
                  <span>{l.modelId}</span>
                </span>
                <span class="oc-staff" aria-hidden="true">
                  {l.ticks.map((k, j) => (
                    <span key={j} class={`oc-tick${!l.waiting && j === l.ticks.length - 1 ? " live" : ""}`} title={k}>
                      <Glyph name={TOOL_GLYPH[k]} size={12} />
                    </span>
                  ))}
                  {l.waiting ? (
                    <span class="oc-tick ask" title="Approval">
                      <Glyph name="prompt" size={12} />
                    </span>
                  ) : null}
                </span>
                <Ring lane={l} />
              </li>
            ))}
          </ul>
        ) : null}
        {chips.length ? (
          <div class="oc-chips">
            {chips.map((l, i) => {
              const label = `${l.role} ${l.taskId} ${LANE_WORD[l.state]}`;
              const inner = (
                <>
                  <Glyph name={ROLE_GLYPH[l.role] || "prompt"} size={14} />
                  <b>{LANE_WORD[l.state]}</b>
                  {l.taskId} {l.role}
                </>
              );
              return summary(l.taskId) ? (
                <button key={i} type="button" class="oc-chip" data-r={l.state === "passed" ? "done" : l.state} aria-expanded={shown === i ? "true" : "false"} aria-label={`${label}, its result`} onClick={() => setShown(shown === i ? null : i)}>
                  {inner}
                </button>
              ) : (
                <span key={i} class="oc-chip" data-r={l.state === "passed" ? "done" : l.state} role="img" aria-label={label}>
                  {inner}
                </span>
              );
            })}
          </div>
        ) : null}
        {open ? <p class="oc-chip-result">{summary(open.taskId)}</p> : null}
      </div>
    </Element>
  );
}

// ── 12 The outcome ──
export function Outcome({ run, prefix }) {
  const v = outcomeView(run);
  return (
    <Element prefix={prefix} el="outcome">
      <div class="oc-outcome" data-o={v.outcome}>
        <OutcomeMark outcome={v.outcome} />
        <span class="oc-outcome-word">{OUTCOME_WORD[v.outcome]}</span>
        {v.limitations.length ? (
          <ul class="oc-limits">
            {v.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </Element>
  );
}

/** The run on a cloud task's page: the six elements in KS_C's narrow order. */
export function CloudRun({ run, prefix = "cloud-run" }) {
  return (
    <div class="oc-run" aria-label="Run">
      <RunTrack run={run} prefix={prefix} />
      <AssessmentBadge run={run} prefix={prefix} />
      <Outcome run={run} prefix={prefix} />
      <TaskGraph run={run} prefix={prefix} />
      <SubagentLanes run={run} prefix={prefix} />
      <Checklist run={run} prefix={prefix} />
    </div>
  );
}
