/**
 * Line diffs for commits, compares and pull requests: Myers' O(ND) algorithm over lines, grouped into unified hunks with three lines of
 * context. A file over the limits is reported as too large instead of being diffed, so one huge file cannot stall a request.
 */
export const DIFF_MAX_LINES = 20_000;
export const DIFF_MAX_BYTES = 1024 * 1024;

const dec = new TextDecoder("utf-8", { fatal: true });

/** Text of a blob, or null when it is binary (not UTF-8, or has NUL bytes). */
export function asText(bytes) {
  if (!bytes) return "";
  if (bytes.includes(0)) return null;
  try {
    return dec.decode(bytes);
  } catch {
    return null;
  }
}

const split = (t) => (t === "" ? [] : t.replace(/\n$/, "").split("\n"));

/** The edit script between two line arrays: [["=", line] | ["-", line] | ["+", line], ...]. */
export function editScript(a, b) {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const v = new Int32Array(2 * max + 2);
  const trace = [];
  const off = max + 1;
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) x++, y++;
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  // Walk back through the trace to recover the path.
  const out = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && vd[off + k - 1] < vd[off + k + 1]) ? k + 1 : k - 1;
    const prevX = vd[off + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) out.push(["=", a[--x]]), y--;
    if (d > 0) {
      if (x === prevX) out.push(["+", b[--y]]);
      else out.push(["-", a[--x]]);
    }
  }
  return out.reverse();
}

/** Unified hunks: [{ oldStart, oldLines, newStart, newLines, lines: [[op, text], ...] }]. */
export function hunks(oldText, newText, context = 3) {
  const script = editScript(split(oldText), split(newText));
  const out = [];
  let o = 1;
  let nn = 1;
  let i = 0;
  while (i < script.length) {
    if (script[i][0] === "=") {
      i++, o++, nn++;
      continue;
    }
    // A change: back up `context` lines, then run until `2*context` unchanged lines in a row.
    const startI = Math.max(0, i - context);
    const back = i - startI;
    const h = { oldStart: o - back, newStart: nn - back, oldLines: 0, newLines: 0, lines: [] };
    let j = startI;
    let quiet = 0;
    for (; j < script.length; j++) {
      const [op, text] = script[j];
      if (op === "=") {
        quiet++;
        if (quiet > 2 * context && j > i) break;
      } else quiet = 0;
      h.lines.push([op, text]);
    }
    // Trim trailing context beyond `context`.
    let trail = 0;
    for (let t = h.lines.length - 1; t >= 0 && h.lines[t][0] === "="; t--) trail++;
    if (trail > context) h.lines.splice(h.lines.length - (trail - context));
    for (const [op] of h.lines) {
      if (op !== "+") h.oldLines++;
      if (op !== "-") h.newLines++;
    }
    out.push(h);
    // Advance the counters over what the hunk covered.
    for (let t = i; t < startI + h.lines.length; t++) {
      const op = script[t][0];
      if (op !== "+") o++;
      if (op !== "-") nn++;
    }
    i = startI + h.lines.length;
  }
  return out;
}

/** One file's diff for the API, within the limits. */
export function fileDiff(path, status, oldBytes, newBytes, extra = {}) {
  const size = Math.max(oldBytes?.length || 0, newBytes?.length || 0);
  const a = asText(oldBytes);
  const b = asText(newBytes);
  if (a === null || b === null) return { path, status, binary: true, ...extra };
  if (size > DIFF_MAX_BYTES || split(a).length + split(b).length > DIFF_MAX_LINES) return { path, status, tooLarge: true, ...extra };
  const h = hunks(a, b);
  const added = h.reduce((s, x) => s + x.lines.filter((l) => l[0] === "+").length, 0);
  const removed = h.reduce((s, x) => s + x.lines.filter((l) => l[0] === "-").length, 0);
  return { path, status, added, removed, hunks: h, ...extra };
}
