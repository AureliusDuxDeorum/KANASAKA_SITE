// The KS icon set (synced from KS_D, ks-icons.js) plus the repo platform's own glyphs in the same vocabulary: straight strokes on a 24
// grid, horizontal, vertical or 45 degrees only. Drawn by <Icon>.
import { KS_ICONS } from "./ks-icons.js";

const line = (...points) => ({ points });
const shape = (...points) => ({ points, closed: true });

export const CODE_ICONS = {
  /** An issue: a square with a mark in its middle. */
  issue: [shape([5, 5], [19, 5], [19, 19], [5, 19]), line([12, 9], [12, 13]), line([12, 15], [12, 16])],
  /** A pull request: two branches, one bending into the other. */
  pull: [line([7, 4], [7, 20]), line([17, 20], [17, 9], [13, 5], [10, 5]), line([12, 3], [10, 5], [12, 7])],
  /** The inbox: a tray. */
  inbox: [line([4, 13], [9, 13], [10, 15], [14, 15], [15, 13], [20, 13]), shape([4, 6], [20, 6], [20, 19], [4, 19])],
  /** A repo: a book with a spine. */
  repo: [shape([6, 4], [18, 4], [18, 20], [6, 20]), line([9, 4], [9, 20]), line([12, 8], [15, 8])],
  /** A menu: three lines. */
  menu: [line([4, 7], [20, 7]), line([4, 12], [20, 12]), line([4, 17], [20, 17])],
  /** An overview: four squares. */
  overview: [shape([4, 4], [11, 4], [11, 11], [4, 11]), shape([13, 4], [20, 4], [20, 11], [13, 11]), shape([4, 13], [11, 13], [11, 20], [4, 20]), shape([13, 13], [20, 13], [20, 20], [13, 20])],
};

export const ICONS = { ...KS_ICONS, ...CODE_ICONS };

export function iconPath(name) {
  const strokes = ICONS[name];
  if (!strokes) throw new Error(`no icon ${name}`);
  return strokes.map((s) => `M${s.points.map(([x, y]) => `${x} ${y}`).join(" L")}${s.closed ? " Z" : ""}`).join(" ");
}
