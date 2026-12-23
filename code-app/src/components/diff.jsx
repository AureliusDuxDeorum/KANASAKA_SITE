/**
 * Diffs (commits, compares, pull requests): one block per file with its status and +/− counts, collapsible; lines in black, unified on
 * phones and tablets, side by side from 1280 px. Binary and too-large files say so instead of showing lines.
 * Pull requests pass `lines`: { below(path, side, line) → what to show under that line (its comment thread), onAdd(path, side, line) } and each
 * line number becomes a button that starts a comment there.
 */
import { useEffect, useState } from "preact/hooks";
import { Icon } from "./ui.jsx";
import { usePrefs } from "../prefs.js";

const wide = () => typeof matchMedia === "function" && matchMedia("(min-width: 1280px)").matches;

export function DiffSummary({ diff }) {
  return (
    <p class="code-mono">
      {diff.changed} {diff.changed === 1 ? "file" : "files"} changed · <span class="code-add">+{diff.added}</span> <span class="code-del">−{diff.removed}</span>
      {diff.truncated ? " · only the first 300 files are shown" : ""}
    </p>
  );
}

export function Diff({ diff, lines = null }) {
  const [split, setSplit] = useState(wide());
  useEffect(() => {
    const m = typeof matchMedia === "function" ? matchMedia("(min-width: 1280px)") : null;
    const on = () => setSplit(m.matches);
    m?.addEventListener("change", on);
    return () => m?.removeEventListener("change", on);
  }, []);
  // Code settings may fix the view; "auto" is unified below 1280 px and side by side from there.
  const view = usePrefs()?.prefs.diff || "auto";
  const both = view === "auto" ? split : view === "split";
  if (!diff.files.length) return <p class="code-state-text">No changes.</p>;
  return (
    <div class="code-diff">
      <DiffSummary diff={diff} />
      {diff.files.map((f) => (
        <FileDiff key={f.path} file={f} split={both} lines={lines} />
      ))}
    </div>
  );
}

function FileDiff({ file, split, lines }) {
  const [open, setOpen] = useState(true);
  const word = { added: "added", deleted: "deleted", modified: "", mode: "mode changed" }[file.status] || "";
  return (
    <section class="code-diff-file" aria-label={file.path}>
      <button type="button" class="code-diff-head" aria-expanded={open ? "true" : "false"} onClick={() => setOpen(!open)}>
        <Icon name={open ? "down" : "right"} size={16} />
        <span class="code-diff-path">{file.path}</span>
        {word ? <span class="code-mono">{word}</span> : null}
        {file.added !== undefined ? (
          <span class="code-mono">
            <span class="code-add">+{file.added}</span> <span class="code-del">−{file.removed}</span>
          </span>
        ) : null}
      </button>
      {open ? (
        file.binary ? (
          <p class="code-diff-note">Binary file</p>
        ) : file.tooLarge ? (
          <p class="code-diff-note">Too large to show here</p>
        ) : !file.hunks?.length ? (
          <p class="code-diff-note">No line changes</p>
        ) : split ? (
          <SplitLines hunks={file.hunks} path={file.path} lines={lines} />
        ) : (
          <UnifiedLines hunks={file.hunks} path={file.path} lines={lines} />
        )
      ) : null}
    </section>
  );
}

/** A line number; in a pull request it is also the button that starts a comment on that line. */
function Num({ value, side, path, lines }) {
  if (!lines || value === "" || value === undefined) return <td class="code-diff-num">{value}</td>;
  return (
    <td class="code-diff-num">
      <button type="button" class="code-diff-numbtn" onClick={() => lines.onAdd(path, side, value)} aria-label={`Comment on line ${value}`}>
        {value}
      </button>
    </td>
  );
}

const below = (lines, path, side, line, cols, key) => {
  const b = lines && line !== "" ? lines.below(path, side, line) : null;
  return b ? (
    <tr class="code-diff-thread" key={key}>
      <td colSpan={cols}>{b}</td>
    </tr>
  ) : null;
};

function UnifiedLines({ hunks, path, lines }) {
  const rows = [];
  for (const h of hunks) {
    rows.push(
      <tr class="code-diff-hunk" key={`h${h.oldStart}-${h.newStart}`}>
        <td colSpan={3}>{`@@ −${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`}</td>
      </tr>,
    );
    let o = h.oldStart;
    let n = h.newStart;
    h.lines.forEach(([op, text], i) => {
      rows.push(
        <tr class={op === "+" ? "code-diff-add" : op === "-" ? "code-diff-del" : ""} key={`${h.oldStart}-${i}`}>
          <Num value={op === "+" ? "" : o} side="old" path={path} lines={op === "-" ? lines : null} />
          <Num value={op === "-" ? "" : n} side="new" path={path} lines={lines} />
          <td class="code-diff-text">
            <span class="code-diff-op" aria-hidden="true">
              {op === "=" ? " " : op === "+" ? "+" : "−"}
            </span>
            {text}
          </td>
        </tr>,
      );
      rows.push(op === "-" ? below(lines, path, "old", o, 3, `t${h.oldStart}-${i}`) : below(lines, path, "new", n, 3, `t${h.oldStart}-${i}`));
      if (op !== "+") o++;
      if (op !== "-") n++;
    });
  }
  return (
    <div class="code-diff-body">
      <table class="code-diff-table">
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}

function SplitLines({ hunks, path, lines }) {
  const rows = [];
  for (const h of hunks) {
    rows.push(
      <tr class="code-diff-hunk" key={`h${h.oldStart}-${h.newStart}`}>
        <td colSpan={4}>{`@@ −${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`}</td>
      </tr>,
    );
    let o = h.oldStart;
    let n = h.newStart;
    // Pair each run of removals with the run of additions after it, so changed lines sit side by side.
    for (let i = 0; i < h.lines.length; ) {
      if (h.lines[i][0] === "=") {
        rows.push(
          <tr key={`${h.oldStart}-${i}`}>
            <td class="code-diff-num">{o}</td>
            <td class="code-diff-text">{h.lines[i][1]}</td>
            <Num value={n} side="new" path={path} lines={lines} />
            <td class="code-diff-text">{h.lines[i][1]}</td>
          </tr>,
        );
        rows.push(below(lines, path, "new", n, 4, `t${h.oldStart}-${i}`));
        o++;
        n++;
        i++;
        continue;
      }
      const del = [];
      const add = [];
      while (i < h.lines.length && h.lines[i][0] === "-") del.push(h.lines[i++][1]);
      while (i < h.lines.length && h.lines[i][0] === "+") add.push(h.lines[i++][1]);
      for (let k = 0; k < Math.max(del.length, add.length); k++) {
        const [ol, nl] = [k < del.length ? o : "", k < add.length ? n : ""];
        rows.push(
          <tr key={`${h.oldStart}-${i}-${k}`}>
            <Num value={ol} side="old" path={path} lines={lines} />
            <td class={`code-diff-text${k < del.length ? " code-diff-del" : " code-diff-empty"}`}>{k < del.length ? del[k] : ""}</td>
            <Num value={nl} side="new" path={path} lines={lines} />
            <td class={`code-diff-text${k < add.length ? " code-diff-add" : " code-diff-empty"}`}>{k < add.length ? add[k] : ""}</td>
          </tr>,
        );
        rows.push(below(lines, path, "old", ol, 4, `to${h.oldStart}-${i}-${k}`), below(lines, path, "new", nl, 4, `tn${h.oldStart}-${i}-${k}`));
        if (k < del.length) o++;
        if (k < add.length) n++;
      }
    }
  }
  return (
    <div class="code-diff-body">
      <table class="code-diff-table code-diff-table--split">
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}
