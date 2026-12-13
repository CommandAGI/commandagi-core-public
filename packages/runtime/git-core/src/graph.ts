/**
 * **Commit-graph layout** — turning a commit DAG into the lanes and curves a `git log --graph` style
 * visualization draws (the shape git-graph / GitKraken / `tig` render).
 *
 * Pure, synchronous, and dependency-free: in → an ordered commit list with parent sets, out → per-row
 * lane assignments and per-edge routing. It lives beside the reader rather than in the web app because
 * the layout IS the answer to "what does this history look like" — the same answer a terminal renderer,
 * an image export, or an agent describing a repo needs. A component that computed lanes inline could
 * never be tested against a known-hard DAG; this can.
 *
 * ## The algorithm
 *
 * One pass down the commit list, maintaining a set of active LANES. A lane is a vertical track holding
 * the oid it is currently "waiting for". At each commit:
 *
 *  1. Every lane waiting for this commit becomes an incoming edge; the leftmost of them is the commit's
 *     own lane (so a long-lived branch keeps one column instead of drifting).
 *  2. A commit no lane was waiting for is a tip — it opens a new lane.
 *  3. The commit's first parent inherits its lane (this is what makes mainline history a straight
 *     line). Each additional parent takes an existing lane already waiting for it, or opens a new one —
 *     which is what draws a merge's second leg curving back.
 *  4. Lanes whose oid nothing will reach again are freed, and their columns become reusable.
 *
 * Colour is by lane index, so a branch keeps its colour for as long as it keeps its column.
 */
import type { GitHistory, HistoryCommit } from "./types";

export interface GraphEdge {
  /** Column the edge leaves from (the row above's lane). */
  fromLane: number;
  /** Column the edge arrives at (this row's lane). */
  toLane: number;
  /** The lane's colour index — stable for as long as the branch holds its column. */
  color: number;
  /**
   * True when this edge is just passing through the row (a branch continuing alongside), rather than
   * terminating at this row's commit. Renderers draw these as straight verticals.
   */
  passthrough: boolean;
}

export interface GraphRow {
  sha: string;
  /** Column this commit's dot sits in. */
  lane: number;
  /** Colour index for the dot (the lane's colour). */
  color: number;
  /** Edges entering this row from the row above. */
  edges: GraphEdge[];
  /**
   * Lanes this commit's parents occupy — the legs LEAVING the dot downward. A renderer needs these to
   * draw the bottom half of the row: the incoming edges only describe what arrives from above, and
   * without the outgoing set a merge's second leg has no start point and the line appears to begin
   * from nowhere in the row below.
   */
  outLanes: number[];
  /** True when the commit has more than one parent. */
  merge: boolean;
  /** True when nothing in the walk references this commit — a branch tip. */
  tip: boolean;
  /**
   * True when a parent is not present in the walked set (the history was truncated, or the parent is
   * beyond the limit). Renderers should fade the outgoing edge rather than draw it into nothing.
   */
  danglingParent: boolean;
}

export interface CommitGraph {
  rows: GraphRow[];
  /** Total columns used — how wide the gutter must be. */
  width: number;
}

/**
 * Lay out a commit list. `commits` must be in display order (newest first), which is the order
 * {@link readHistory} returns.
 */
export function layoutGraph(commits: HistoryCommit[]): CommitGraph {
  /** lanes[i] = the oid lane i is currently waiting for, or null when free. */
  const lanes: Array<string | null> = [];
  const present = new Set(commits.map((c) => c.sha));
  const rows: GraphRow[] = [];
  let width = 0;

  /** Put `oid` in the leftmost free lane (reusing columns keeps the graph narrow). */
  const openLane = (oid: string): number => {
    const free = lanes.indexOf(null);
    if (free !== -1) {
      lanes[free] = oid;
      return free;
    }
    lanes.push(oid);
    return lanes.length - 1;
  };

  for (const commit of commits) {
    // 1. Which lanes were waiting for this commit?
    const waiting: number[] = [];
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === commit.sha) waiting.push(i);

    // 2. A commit nothing was waiting for is a tip — give it a lane of its own.
    const tip = waiting.length === 0;
    const lane = tip ? openLane(commit.sha) : waiting[0]!;
    if (tip) waiting.push(lane);

    // Edges entering this row: every waiting lane converges on `lane`; every other active lane passes
    // straight through. `color` follows the SOURCE lane, so a branch keeps its colour as it merges in.
    const edges: GraphEdge[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === null) continue;
      if (waiting.includes(i))
        edges.push({ fromLane: i, toLane: lane, color: i, passthrough: false });
      else edges.push({ fromLane: i, toLane: i, color: i, passthrough: true });
    }

    // 3. Free every lane that converged here; the commit's own lane is reassigned below.
    for (const i of waiting) lanes[i] = null;

    // 4. First parent inherits this commit's lane — the reason mainline history draws straight.
    //
    // Every parent is tracked even when another lane is ALREADY waiting for it. Skipping the duplicate
    // looks like a tidy optimization and is a rendering bug: this lane's connection to that parent
    // simply vanishes, so the branch's line stops in mid-air instead of curving back to the commit it
    // descends from. Duplicates are how convergence is DRAWN — they all sit in `waiting` when the
    // shared parent comes up, become one edge each, and free their columns there.
    const parents = commit.parents;
    let danglingParent = false;
    const outLanes: number[] = [];
    if (parents.length > 0) {
      const first = parents[0]!;
      if (!present.has(first)) danglingParent = true;
      lanes[lane] = first;
      outLanes.push(lane);
    }
    for (const parent of parents.slice(1)) {
      if (!present.has(parent)) danglingParent = true;
      outLanes.push(openLane(parent));
    }

    width = Math.max(
      width,
      lanes.length,
      lane + 1,
      ...edges.map((e) => Math.max(e.fromLane, e.toLane) + 1),
    );
    rows.push({
      sha: commit.sha,
      lane,
      color: lane,
      edges,
      outLanes,
      merge: parents.length > 1,
      tip,
      danglingParent,
    });
  }

  return { rows, width };
}

/** Refs pointing at each commit, the way `git log --decorate` labels them. */
export type RefBadgeKind = "head" | "branch" | "remote" | "tag";
export interface RefBadge {
  name: string;
  kind: RefBadgeKind;
}

export function refBadges(history: GitHistory): Map<string, RefBadge[]> {
  const map = new Map<string, RefBadge[]>();
  const add = (sha: string, name: string, kind: RefBadgeKind) => {
    const list = map.get(sha) ?? [];
    list.push({ name, kind });
    map.set(sha, list);
  };
  for (const b of history.branches)
    add(b.sha, b.name, b.name === history.head.branch ? "head" : "branch");
  for (const r of history.remoteBranches) add(r.sha, `origin/${r.name}`, "remote");
  for (const t of history.tags) add(t.sha, t.name, "tag");
  return map;
}
