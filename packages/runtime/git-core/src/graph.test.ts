/**
 * Tests for the commit-graph layout.
 *
 * The oracle problem here is different from the rest of the package: `git log --graph` draws ASCII with
 * its own aesthetic choices, so matching it character-for-character would test our imitation of git's
 * taste rather than the correctness of the layout. What IS objectively checkable are the invariants a
 * drawn graph must satisfy for it to mean anything — and those are what a renderer would silently
 * violate:
 *
 *  - every commit gets exactly one lane, and no two commits sharing a row-range collide in it
 *  - a commit's lane is reachable from its children (edges connect, no floating segments)
 *  - first-parent chains keep their lane (mainline reads as a straight line, the whole point)
 *  - lanes are freed and reused, so an old finished branch doesn't leak a column forever
 *  - a merge has one incoming edge per parent that is present in the walk
 *
 * The DAGs below are built by hand precisely so their correct shape is knowable without an oracle.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutGraph, refBadges } from "./graph";
import type { HistoryCommit, GitHistory } from "./types";

/** Terse DAG builder: `c("d", "c")` = commit d with parent c. Order is newest-first, as the UI gets it. */
function c(sha: string, ...parents: string[]): HistoryCommit {
  return { sha, parents, author: "a", email: "a@b.c", at: 0, subject: sha, body: "" };
}

/** Every edge must start where something above it ended — no segment may float. */
function assertEdgesConnect(commits: HistoryCommit[]) {
  const g = layoutGraph(commits);
  const byIndex = new Map(commits.map((x, i) => [x.sha, i]));
  for (const row of g.rows) {
    for (const e of row.edges) {
      assert.ok(e.fromLane >= 0 && e.toLane >= 0, `negative lane in ${row.sha}`);
      assert.ok(e.fromLane < g.width && e.toLane < g.width, `lane past width in ${row.sha}`);
      if (!e.passthrough)
        assert.equal(
          e.toLane,
          row.lane,
          `converging edge must land on the commit's lane (${row.sha})`,
        );
    }
    // A commit's parents must each be represented, unless truncated out of the walk.
    const commit = commits[byIndex.get(row.sha)!]!;
    const presentParents = commit.parents.filter((p) => byIndex.has(p));
    if (presentParents.length > 1)
      assert.ok(
        row.merge,
        `${row.sha} has ${presentParents.length} parents but isn't marked a merge`,
      );
  }
  return g;
}

test("a linear history is one straight lane", () => {
  const commits = [c("d", "c"), c("c", "b"), c("b", "a"), c("a")];
  const g = assertEdgesConnect(commits);
  assert.equal(g.width, 1, "a linear history must not use more than one column");
  assert.deepEqual(
    g.rows.map((r) => r.lane),
    [0, 0, 0, 0],
  );
  assert.ok(g.rows[0]!.tip, "the newest commit is a tip");
  assert.ok(!g.rows[3]!.merge);
});

test("a branch and a merge occupy distinct lanes and rejoin", () => {
  //   m        merge of f (feature) and c (main)
  //   |\
  //   c f
  //   |/
  //   b
  //   a
  const commits = [c("m", "c", "f"), c("c", "b"), c("f", "b"), c("b", "a"), c("a")];
  const g = assertEdgesConnect(commits);

  const row = (sha: string) => g.rows.find((r) => r.sha === sha)!;
  assert.ok(row("m").merge, "m is a merge");
  assert.notEqual(row("c").lane, row("f").lane, "the two branches must not share a column");
  assert.equal(
    row("m").lane,
    row("c").lane,
    "the merge keeps its first parent's lane (mainline stays straight)",
  );
  assert.ok(g.width >= 2, "a branch needs a second column");

  // Where the branches rejoin at `b`, both lanes converge onto b's single lane.
  const converging = row("b").edges.filter((e) => !e.passthrough);
  assert.equal(converging.length, 2, "both branch lanes converge at the common ancestor");
  assert.equal(new Set(converging.map((e) => e.toLane)).size, 1, "…onto exactly one lane");
});

test("first-parent chains keep their lane across a merge", () => {
  // A long mainline with a side branch merged in: the mainline must never change column, which is the
  // property that makes a graph readable at all.
  const commits = [c("e", "d", "x"), c("d", "c"), c("x", "c"), c("c", "b"), c("b", "a"), c("a")];
  const g = assertEdgesConnect(commits);
  const mainline = ["e", "d", "c", "b", "a"].map((sha) => g.rows.find((r) => r.sha === sha)!.lane);
  assert.equal(new Set(mainline).size, 1, `mainline drifted across columns: ${mainline.join(",")}`);
});

test("a finished branch frees its column for reuse", () => {
  // Two branches that both end (their tips are old), then later independent tips. Without lane reuse
  // the graph grows a new column forever and the gutter becomes unreadable.
  const commits = [c("t2"), c("t1"), c("m", "a", "b"), c("a", "root"), c("b", "root"), c("root")];
  const g = assertEdgesConnect(commits);
  assert.ok(g.width <= 3, `expected columns to be reused, got width ${g.width}`);
});

test("a parent outside the walked set is flagged rather than drawn into nothing", () => {
  // What a truncated history looks like: the oldest commit references a parent we never walked.
  const commits = [c("b", "a"), c("a", "missing-parent")];
  const g = layoutGraph(commits);
  assert.ok(
    g.rows.find((r) => r.sha === "a")!.danglingParent,
    "the dangling parent must be reported",
  );
  assert.ok(!g.rows.find((r) => r.sha === "b")!.danglingParent);
});

test("an octopus merge gets an edge per present parent", () => {
  const commits = [
    c("o", "p1", "p2", "p3"),
    c("p1", "base"),
    c("p2", "base"),
    c("p3", "base"),
    c("base"),
  ];
  const g = assertEdgesConnect(commits);
  assert.ok(g.rows[0]!.merge);
  // All three parents must end up tracked in lanes, so each draws its own leg.
  const lanesAfter = new Set(g.rows.slice(1, 4).map((r) => r.lane));
  assert.equal(lanesAfter.size, 3, "each parent of an octopus merge needs its own column");
});

test("an empty history lays out to nothing (and does not throw)", () => {
  const g = layoutGraph([]);
  assert.deepEqual(g.rows, []);
  assert.equal(g.width, 0);
});

test("refBadges labels the checked-out branch differently from the rest", () => {
  const history: GitHistory = {
    head: { branch: "main", sha: "aaa", detached: false },
    commits: [],
    branches: [
      { name: "main", sha: "aaa" },
      { name: "feature", sha: "bbb" },
    ],
    remoteBranches: [{ name: "main", sha: "aaa" }],
    tags: [{ name: "v1", sha: "bbb" }],
    truncated: false,
    roundTrips: 0,
  };
  const badges = refBadges(history);
  assert.deepEqual(badges.get("aaa"), [
    { name: "main", kind: "head" },
    { name: "origin/main", kind: "remote" },
  ]);
  assert.deepEqual(badges.get("bbb"), [
    { name: "feature", kind: "branch" },
    { name: "v1", kind: "tag" },
  ]);
});

test("outgoing legs are reported so the row's bottom half can be drawn", () => {
  //   m       merge: one leg continues down its own lane, one leg opens a second
  //   |\
  //   c f
  const commits = [c("m", "c", "f"), c("c", "b"), c("f", "b"), c("b")];
  const g = layoutGraph(commits);
  const m = g.rows[0]!;
  assert.equal(m.outLanes.length, 2, "a two-parent merge leaves the dot by two legs");
  assert.ok(m.outLanes.includes(m.lane), "the first-parent leg continues in the commit's own lane");

  // Each outgoing leg must be picked up by a row below — no leg may lead nowhere.
  for (const lane of m.outLanes) {
    const landsSomewhere = g.rows
      .slice(1)
      .some((r) => r.lane === lane || r.edges.some((e) => e.fromLane === lane));
    assert.ok(landsSomewhere, `leg in lane ${lane} leads nowhere`);
  }

  // A commit with no parents (the root) has no outgoing legs at all.
  assert.deepEqual(g.rows.at(-1)!.outLanes, []);
});
