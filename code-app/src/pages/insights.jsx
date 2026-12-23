/**
 * Insights (plan Phase 3): the default branch over the last 52 weeks -- commits, lines added and removed, contributors, languages -- and the
 * repo's runner time. Each chart has its numbers in a table beside it.
 */
import { api, ago, bytes, repoApi } from "../lib.js";
import { RepoFrame } from "../components/frame.jsx";
import { ErrorState, Facts, Loading } from "../components/ui.jsx";
import { useData } from "./common.jsx";

const WEEK = 7 * 24 * 3600 * 1000;
const day = (t) => new Date(t).toISOString().slice(0, 10);

/** 52 weekly bars; `down` draws a second series below the line (removed lines). */
function Bars({ label, up, down, since, unit }) {
  const max = Math.max(1, ...up, ...(down || []));
  const W = 520;
  const H = down ? 120 : 80;
  const mid = down ? H / 2 : H;
  const bw = W / up.length;
  return (
    <figure class="code-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} preserveAspectRatio="none">
        {up.map((v, i) => {
          const h = (v / max) * (mid - 2);
          return v ? (
            <rect key={`u${i}`} x={i * bw + 1} y={mid - h} width={bw - 2} height={h} class="code-chart-bar">
              <title>{`${day(since + i * WEEK)}: ${v}${unit ? ` ${unit}` : ""}`}</title>
            </rect>
          ) : null;
        })}
        {(down || []).map((v, i) => {
          const h = (v / max) * (mid - 2);
          return v ? (
            <rect key={`d${i}`} x={i * bw + 1} y={mid} width={bw - 2} height={h} class="code-chart-bar code-chart-bar--down">
              <title>{`${day(since + i * WEEK)}: −${v}`}</title>
            </rect>
          ) : null;
        })}
        <line x1="0" x2={W} y1={mid} y2={mid} class="code-chart-axis" />
      </svg>
      <figcaption class="code-mono">
        {day(since)} — {day(since + 52 * WEEK)}
      </figcaption>
    </figure>
  );
}

export function InsightsSection({ owner, repo }) {
  const d = useData(() => api(repoApi(owner, repo, "insights")), `${owner}/${repo}:insights`);
  let body;
  if (d.error) body = <ErrorState error={d.error} onRetry={d.reload} what="Insights" />;
  else if (!d.data) body = <Loading rows={6} label="Counting" />;
  else {
    const x = d.data;
    const year = x.commits.reduce((a, b) => a + b, 0);
    const langTotal = x.languages.reduce((a, l) => a + l.bytes, 0) || 1;
    const runner = x.runner.reduce((a, b) => a + b, 0);
    body = (
      <>
        <Facts
          items={[
            ["Commits", String(x.total)],
            ["This year", String(year)],
            ["Contributors", String(x.contributors.length)],
            ["Runner time", `${Math.round(runner / 60)} min`],
          ]}
        />
        <section class="code-section" aria-label="Commits">
          <h2 class="code-section-title">Commits on {x.branch}</h2>
          <Bars label="Commits per week" up={x.commits} since={x.since} unit="commits" />
        </section>
        <section class="code-section" aria-label="Code frequency">
          <h2 class="code-section-title">Lines added and removed</h2>
          <Bars label="Lines added and removed per week" up={x.frequency.map((f) => f.added)} down={x.frequency.map((f) => f.removed)} since={x.since} unit="added" />
        </section>
        <section class="code-section" aria-label="Contributors">
          <h2 class="code-section-title">Contributors</h2>
          <div class="code-scroll">
          <table class="data-table code-table">
            <thead>
              <tr>
                <th>Name</th>
                <th class="code-num">Commits</th>
                <th class="code-col-secondary">Last</th>
              </tr>
            </thead>
            <tbody>
              {x.contributors.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td class="code-num">{c.commits}</td>
                  <td class="code-mono code-col-secondary">{c.last ? ago(c.last) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
        {x.languages.length ? (
          <section class="code-section" aria-label="Languages">
            <h2 class="code-section-title">Languages</h2>
            <div class="code-langbar" role="img" aria-label="Languages by size">
              {x.languages.map((l, i) => (
                <span key={l.name} style={{ flexGrow: l.bytes, opacity: 1 - Math.min(i, 6) * 0.13 }} title={`${l.name} ${((l.bytes / langTotal) * 100).toFixed(1)}%`} />
              ))}
            </div>
            <div class="code-scroll">
            <table class="data-table code-table">
              <tbody>
                {x.languages.map((l) => (
                  <tr key={l.name}>
                    <td>{l.name}</td>
                    <td class="code-num">{((l.bytes / langTotal) * 100).toFixed(1)}%</td>
                    <td class="code-num code-mono code-col-secondary">{bytes(l.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </section>
        ) : null}
        <section class="code-section" aria-label="Runner time">
          <h2 class="code-section-title">Runner time</h2>
          <Bars label="Runner minutes per week" up={x.runner.map((s) => Math.round(s / 60))} since={x.since} unit="min" />
        </section>
      </>
    );
  }
  return (
    <RepoFrame owner={owner} repo={repo} section="insights">
      {body}
    </RepoFrame>
  );
}
