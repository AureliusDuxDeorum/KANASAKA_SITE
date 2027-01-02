/**
 * Three-way merge of one text file, line by line (diff3): the changes `ours` and `theirs` each made to `base` are combined when they touch
 * different lines; where both changed the same lines differently, that region is a conflict. Used by merges, squashes and rebases, so two
 * branches that edit different parts of one file merge cleanly.
 */
import { editScript } from "./diff.js";

const split = (t) => (t === "" ? [] : t.replace(/\n$/, "").split("\n"));

/** The regions of `base` a side changed: [{ start, end, lines }] (base lines start..end-1 replaced by `lines`). */
function changes(base, side) {
  const out = [];
  let i = 0;
  let cur = null;
  for (const [op, text] of editScript(base, side)) {
    if (op === "=") {
      if (cur) (out.push(cur), (cur = null));
      i++;
    } else {
      if (!cur) cur = { start: i, end: i, lines: [] };
      if (op === "-") (i++, (cur.end = i));
      else cur.lines.push(text);
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Merges three texts. Returns { text, conflicts } where conflicts counts the regions both sides changed differently; when there are any,
 * `text` is null. Line endings follow the base (a final newline is kept when either side has one).
 */
export function merge3(baseText, oursText, theirsText) {
  if (oursText === theirsText) return { text: oursText, conflicts: 0 };
  if (baseText === oursText) return { text: theirsText, conflicts: 0 };
  if (baseText === theirsText) return { text: oursText, conflicts: 0 };
  const base = split(baseText);
  const a = changes(base, split(oursText));
  const b = changes(base, split(theirsText));
  // Every changed region from either side, in base order. Regions that overlap or touch form one group (as git does): a group with
  // changes from only one side takes them; a group with both sides is a conflict unless both did exactly the same thing.
  const all = [...a.map((r) => ({ ...r, side: "a" })), ...b.map((r) => ({ ...r, side: "b" }))].sort((x, y) => x.start - y.start || x.end - y.end);
  const out = [];
  let pos = 0;
  let conflicts = 0;
  for (let i = 0; i < all.length; ) {
    const group = [all[i]];
    let end = all[i].end;
    let j = i + 1;
    while (j < all.length && all[j].start <= end) {
      group.push(all[j]);
      end = Math.max(end, all[j].end);
      j++;
    }
    const start = group[0].start;
    const sides = new Set(group.map((g) => g.side));
    out.push(...base.slice(pos, start));
    if (sides.size === 1) {
      // One side's own regions never overlap each other: apply them in order.
      let at = start;
      for (const g of group) (out.push(...base.slice(at, g.start), ...g.lines), (at = g.end));
      out.push(...base.slice(at, end));
    } else {
      const ga = group.filter((g) => g.side === "a");
      const gb = group.filter((g) => g.side === "b");
      const same = ga.length === gb.length && ga.every((x, k) => x.start === gb[k].start && x.end === gb[k].end && x.lines.join("\n") === gb[k].lines.join("\n"));
      if (same) {
        let at = start;
        for (const g of ga) (out.push(...base.slice(at, g.start), ...g.lines), (at = g.end));
        out.push(...base.slice(at, end));
      } else conflicts++;
    }
    pos = end;
    i = j;
  }
  out.push(...base.slice(pos));
  if (conflicts) return { text: null, conflicts };
  const newline = /\n$/.test(oursText) || /\n$/.test(theirsText) || (!out.length && baseText === "");
  return { text: out.join("\n") + (out.length && newline ? "\n" : ""), conflicts: 0 };
}
