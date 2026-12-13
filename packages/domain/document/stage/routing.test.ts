// GATING — the one thing the generic substrate cannot decide for the stage domain.
//
// `evaluateGraph` already excludes a `disabled` node and resolves its consumers to `undefined`. That is
// right for a graph where each node produces a distinct value, and wrong for a bundle wire, where the SAME
// scene flows through governing stages. `STAGE_BYPASS` is the domain's answer, per node type, and these
// tests are about the one judgement in it: which node types are LINKS the scene should flow past, and
// which are SOURCES whose muting genuinely means "this contributes nothing".
//
// The distinction became load-bearing when the graph gained nodes that CONSTRUCT members. A gated
// producer must contribute nothing (there is no input to pass through, and pretending otherwise would
// leave a hole where a definition cluster was); a gated population operator must leave the population it
// was going to change exactly as it found it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { STAGE_REGISTRY, stage, stageGraph, stagePlan, type BundleMember } from "./graph.js";
import {
  STAGE_BYPASS,
  STAGE_PINNED_INPUTS,
  applyGating,
  collapseGroups,
  gatedCone,
  nodesByGroup,
  stageGroups,

} from "./routing.js";
import { wiresInto } from "../graph/index.js";

function thing(id: string, level = "organ", kind = "mesh"): BundleMember {
  return { id, layer: "parts", representations: [{ level, kind } as never] };
}

test("the bypass table splits node types into CHAIN LINKS and SOURCES, and nothing is unclassified", () => {
  // Every type a scene can flow THROUGH declares which output is a pass-through of which input…
  for (const type of [
    "solver",
    "resolution",
    "materialize",
    "expand",
    "aggregate",
    "expr",
    "router",
  ]) {
    assert.equal(
      STAGE_BYPASS[type]!["out"],
      "in",
      `"${type}" is a chain link and must pass the scene along`,
    );
  }
  assert.deepEqual(STAGE_BYPASS["couple"], { coarse: "coarse", fine: "fine" });

  // …and every type that SYNTHESIZES rather than forwards is deliberately absent, because there is no
  // input for a bypass to name. Muting one really does mean "this contributes nothing".
  for (const type of ["group", "produce", "structure", "source", "output"]) {
    assert.equal(
      STAGE_BYPASS[type],
      undefined,
      `"${type}" synthesizes; it must have no pass-through`,
    );
  }

  // THE CLAIM IN THE TEST NAME, ENFORCED — not restated. The two lists above are hand-written, so on
  // their own they prove only that the types someone remembered are classified. A node type added to the
  // registry without a decision here is EXACTLY the failure this test is named for, and until now it
  // would have sailed past: an unclassified chain link silently deletes the scene when it is muted.
  //
  // So ask the registry. Every type it knows must be classified one way or the other, and a type with a
  // bundle inlet and a bundle outlet is a chain link by construction — that is what "the scene flows
  // through it" MEANS — so it must have a pass-through. Boundary types (`inlet`/`outlet`/`container`)
  // are exempt by name because their gating is the fold's, not the chain's.
  const BOUNDARY = new Set(["inlet", "outlet", "container"]);
  for (const def of STAGE_REGISTRY.list()) {
    if (BOUNDARY.has(def.type)) continue;
    const takesBundle = [...(def.variadic ?? []), ...def.inputs].some((p) => p.id === "in" && p.type === "bundle");
    const emitsBundle = def.outputs.some((p) => p.id === "out" && p.type === "bundle");
    if (takesBundle && emitsBundle) {
      assert.equal(
        STAGE_BYPASS[def.type]?.["out"],
        "in",
        `"${def.type}" carries a bundle straight through and MUST declare a pass-through — ` +
          `without one, muting it deletes the scene instead of leaving it alone`,
      );
    } else if (!emitsBundle || !takesBundle) {
      // A node that synthesizes (no bundle inlet) or consumes (no bundle outlet) must NOT declare an
      // `out: "in"` bypass — there is nothing coherent for it to forward.
      assert.equal(
        STAGE_BYPASS[def.type]?.["out"],
        undefined,
        `"${def.type}" does not carry a bundle through; it must not declare an out→in pass-through`,
      );
    }
  }
});

test("gating rewires consumers ACROSS a muted chain link, and leaves them AT a muted source", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [thing("a:1")] }, [], "Source", "g"),
    stage.expand({ code: "[ ]" }, ["g"], {}, "Expand", "x"),
    stage.solver({ solver: "rigid" }, ["x"], {}, "Contact", "s"),
    stage.output({}, ["s"], "V", "o"),
  ]);

  // A muted link: its consumer is re-pointed at what IT was reading, so the chain closes over the hole.
  const overLink = applyGating(graph, new Set(["x"]));
  assert.equal(overLink.nodes["x"]!.disabled, true);
  assert.deepEqual(wiresInto(overLink.nodes["s"]!, "in"), [{ node: "g", port: "out" }]);

  // A muted source: nothing to re-point at, so the binding stays and resolves to no members.
  const overSource = applyGating(graph, new Set(["g"]));
  assert.deepEqual(wiresInto(overSource.nodes["x"]!, "in"), [{ node: "g", port: "out" }]);

  // Gating is a PROJECTION — the authored graph is never mutated by looking at it.
  assert.equal(graph.nodes["x"]!.disabled, undefined);
  assert.equal(applyGating(graph, new Set()), graph, "an ungated graph must pay nothing");
});

test("a muted PRODUCER drops out of a channel set without disturbing the other branches", () => {
  // The shape a gated definition cluster actually has: several producers consolidating into one group.
  // Switching one off must remove its objects and nothing else — this is what makes "which objects exist"
  // a routing decision rather than a rebuild.
  const nodes = [
    stage.produce(
      { prefix: "a", code: "[{ key: 'x', representations: [{ level: 'organ', kind: 'mesh' }] }]" },
      {},
      "A",
      "p_a",
    ),
    stage.produce(
      { prefix: "b", code: "[{ key: 'y', representations: [{ level: 'organ', kind: 'mesh' }] }]" },
      {},
      "B",
      "p_b",
    ),
    stage.group({ members: [thing("lit:1")] }, ["p_a", "p_b"], "Consolidated", "g"),
    stage.output({}, ["g"], "V", "o"),
  ];
  const graph = stageGraph("s", nodes);
  assert.deepEqual(
    stagePlan(graph, {})
      .outputs[0]!.members.map((m) => m.id)
      .sort(),
    ["a:x", "b:y", "lit:1"],
  );

  const gated = applyGating(graph, new Set(["p_a"]));
  // The wire is KEPT (a producer has no pass-through), and the consumer simply gets nothing from it.
  assert.ok(
    wiresInto(gated.nodes["g"]!, "in").some((b) => b.node === "p_a"),
    "the dangling wire must stay, so the dock still shows what was switched off",
  );
  assert.deepEqual(
    stagePlan(gated, {})
      .outputs[0]!.members.map((m) => m.id)
      .sort(),
    ["b:y", "lit:1"],
  );
});

test("a muted POPULATION OPERATOR leaves the population as it was — it does not empty the wire", () => {
  // The reading that matters, and the reason `expand`/`aggregate` are links rather than sources: muting
  // "break this into parts" must mean the whole flows past, not that the whole disappears.
  const graph = stageGraph("s", [
    stage.group({ members: [thing("country:FR", "nation", "state")] }, [], "Nations", "g"),
    stage.expand(
      { code: "[{ key: 'f1', representations: [{ level: 'firm', kind: 'state' }] }]" },
      ["g"],
      {},
      "Firms",
      "x",
    ),
    stage.aggregate({ code: "'all'", level: "bloc", prefix: "agg" }, ["x"], {}, "Bloc", "ag"),
    stage.output({}, ["ag"], "V", "o"),
  ]);
  assert.deepEqual(
    stagePlan(graph, {}).outputs[0]!.members.map((m) => m.id),
    ["agg:all"],
  );

  // Mute the expansion: the nation never becomes firms, and the aggregate rolls up the nation instead.
  const noExpand = stagePlan(applyGating(graph, new Set(["x"])), {});
  assert.deepEqual(noExpand.errors, {});
  assert.deepEqual(
    noExpand.outputs[0]!.members.map((m) => m.id),
    ["agg:all"],
  );

  // Mute BOTH: the population is exactly what the source declared. Nothing was deleted by switching two
  // transformations off, which is the whole invariant.
  const neither = stagePlan(applyGating(graph, new Set(["x", "ag"])), {});
  assert.deepEqual(neither.errors, {});
  assert.deepEqual(
    neither.outputs[0]!.members.map((m) => m.id),
    ["country:FR"],
  );
});

test("bypassing a muted channel set keeps EVERY upstream it was merging, de-duplicated", () => {
  // Skipping a muted merge point must not silently pick one of its inputs.
  const graph = stageGraph("s", [
    stage.group({ members: [thing("a:1")] }, [], "A", "g1"),
    stage.group({ members: [thing("b:1")] }, [], "B", "g2"),
    stage.expr({ code: "1" }, ["g1", "g2"], {}, "Merge", "c"),
    stage.solver({ solver: "rigid" }, ["c"], {}, "Contact", "s"),
    stage.output({}, ["s"], "V", "o"),
  ]);
  const gated = applyGating(graph, new Set(["c"]));
  assert.deepEqual(wiresInto(gated.nodes["s"]!, "in"), [
    { node: "g1", port: "out" },
    { node: "g2", port: "out" },
  ]);
  assert.equal(stagePlan(gated, {}).outputs[0]!.members.length, 2);
});

// ── Hierarchy: the same graph, folded ───────────────────────────────────────────────────────────────

test("a nested display group folds into its OUTERMOST collapsed ancestor", () => {
  // Detail is only usable if it can be collapsed, and a definition cluster nested inside "structures" has
  // to disappear when "structures" does — otherwise collapsing the parent leaves its children orphaned on
  // the canvas.
  const graph = stageGraph(
    "s",
    [
      stage.produce(
        {
          prefix: "a",
          code: "[{ key: 'x', representations: [{ level: 'organ', kind: 'mesh' }] }]",
        },
        {},
        "Series",
        "p",
      ),
      stage.group({}, ["p"], "Bodies", "g"),
      stage.output({}, ["g"], "V", "o"),
    ],
    {
      groups: {
        structures: { label: "Structures" },
        series: { label: "Series", parent: "structures" },
      },
    },
  );
  graph.nodes["p"]!.meta = { ...graph.nodes["p"]!.meta, group: "series" };
  graph.nodes["g"]!.meta = { ...graph.nodes["g"]!.meta, group: "structures" };

  assert.deepEqual(nodesByGroup(graph)["series"], ["p"]);
  assert.equal(stageGroups(graph)["series"]!.parent, "structures");

  // Collapsing the CHILD folds only it…
  const child = collapseGroups(graph, ["series"]);
  assert.equal(child.nodes["cluster:series"]!.label, "Series · 1");
  assert.deepEqual(wiresInto(child.nodes["g"]!, "in"), [{ node: "cluster:series", port: "out" }]);

  // …and collapsing the PARENT swallows both, leaving one box and the output.
  const parent = collapseGroups(graph, ["structures"]);
  assert.deepEqual(Object.keys(parent.nodes).sort(), ["cluster:structures", "o"]);
  assert.equal(parent.nodes["cluster:structures"]!.label, "Structures · 2");
});

// ── Containment + choice: the two rewrites the new node types need ───────────────────────────────────

test("a CONTAINER is a chain link, and a CHOOSER is not — muting one is not muting the other", () => {
  // A muted container means "do not run these stages", never "delete the scene they were going to run
  // on", so the scene flows past exactly as it does past a muted solver — and BOTH loop-carried ports
  // flow past, because a container's four boundary sides carry the same `bundle` + `signal` set. Passing
  // only the bundle would make muting a temporal container delete the accumulator beside it.
  assert.deepEqual(STAGE_BYPASS["container"], { out: "in", signals: "signals" });

  // A chooser deliberately has NO pass-through. Its output is ONE of its inputs, and muted there is no
  // basis to say which — merging them would emit a bundle that is every alternative at once, which is the
  // one thing a chooser exists to prevent. Its boundary nodes synthesize (`inlet`) or terminate
  // (`outlet`), so neither is a link either.
  for (const type of ["choose", "inlet", "outlet"]) {
    assert.equal(STAGE_BYPASS[type], undefined, `"${type}" must have no pass-through`);
  }
});

test("gating a container switches off everything inside it in ONE flag, and the scene flows past", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [thing("organ:heart")] }, [], "Body", "g"),
    stage.container(
      [
        stage.inlet("In", "i"),
        stage.solver({ solver: "soft" }, ["i"], {}, "Inner", "s"),
        stage.outlet(["s"], "Out", "ot"),
      ],
      ["g"],
      {},
      "Box",
      "box",
    ),
    stage.solver({ solver: "rigid" }, ["box"], {}, "Contact", "contact"),
    stage.output({}, ["contact"], "V", "o"),
  ]);
  assert.deepEqual(
    stagePlan(graph, {}).stages.map((s) => s.id),
    ["box/s", "contact"],
  );

  const gated = applyGating(graph, new Set(["box"]));
  assert.equal(gated.nodes["box"]!.disabled, true);
  assert.deepEqual(
    wiresInto(gated.nodes["contact"]!, "in"),
    [{ node: "g", port: "out" }],
    "the chain closes",
  );
  const plan = stagePlan(gated, {});
  assert.deepEqual(plan.errors, {});
  // Every inner stage is gone — the inside is not separately addressable, which is what a boundary means —
  // and the members are still there for the stage that follows.
  assert.deepEqual(
    plan.stages.map((s) => s.id),
    ["contact"],
  );
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["organ:heart"],
  );
});

test("a chooser's Options wires are PINNED — bypassing one would re-point a case at something it never named", () => {
  // Every other consumer here treats its inputs as anonymous traffic to merge, so rewiring across a muted
  // node is safe for them. A chooser's cases name their branch by node id, so the same rewiring would
  // silently make a case select whatever its branch was reading.
  assert.deepEqual(STAGE_PINNED_INPUTS["choose"], ["options"]);

  const graph = stageGraph("s", [
    stage.group({ members: [thing("organ:heart")] }, [], "Body", "g"),
    stage.expr({ code: '"a"', scope: "graph" }, ["g"], {}, "Mode", "mode"),
    stage.solver({ solver: "rigid" }, ["g"], {}, "A", "a"),
    stage.solver({ solver: "soft" }, ["g"], {}, "B", "b"),
    stage.choose(
      {
        cases: [
          { name: "a", node: "a" },
          { name: "b", node: "b" },
        ],
      },
      { signal: ["mode"] },
      "Pick",
      "pick",
    ),
    stage.output({}, ["pick"], "V", "o"),
  ]);
  const gated = applyGating(graph, new Set(["b"]));
  assert.deepEqual(wiresInto(gated.nodes["pick"]!, "options"), [
    { node: "a", port: "out" },
    { node: "b", port: "out" },
  ]);
  // The pinned wire to a muted branch resolves to nothing, which the chooser reads as "switched off" —
  // and it happily takes the case that is still there.
  const plan = stagePlan(gated, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.stages.map((s) => s.solver),
    ["rigid"],
  );
});

test("gatedCone sweeps everything that exists ONLY to feed a discarded branch, and nothing else", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [thing("organ:heart")] }, [], "Shared", "shared"),
    stage.resolution({ level: "organ" }, ["shared"], "Only for B", "prep"),
    stage.solver({ solver: "soft" }, ["prep"], {}, "B", "b"),
    stage.solver({ solver: "rigid" }, ["shared"], {}, "A", "a"),
    stage.output({}, ["shared"], "Always", "o"),
  ]);

  // Discarding B takes its preparation with it…
  assert.deepEqual([...gatedCone(graph, ["b"], "pick")].sort(), ["b", "prep"]);
  // …but discarding A takes only A: the group it reads is still feeding B and the output tap.
  assert.deepEqual([...gatedCone(graph, ["a"], "pick")], ["a"]);
  // A node with no consumers at all is nobody's branch and is left alone.
  assert.deepEqual([...gatedCone(graph, [], "pick")], []);
});
