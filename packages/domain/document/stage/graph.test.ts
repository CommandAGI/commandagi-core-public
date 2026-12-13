// The stage graph: bundles, representation routing, ordered solver stages, cross-level coupling, outputs.
// These assert the things the old flat binding table could not express — ORDER, TRAVELLING TOGETHER, and
// THE SAME THING AT TWO FIDELITIES — plus the loud failure when a routed level does not exist.

import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateGraph, type CachedNode, type GraphNode } from "../graph/index.js";
import {
  LOOP_CONTROL_PORTS,
  MAX_LOOP_ITERATIONS,
  MAX_LOOP_STEPS,
  MAX_PRODUCED_MEMBERS,
  LADDER_NAMES,
  MECHANICAL_SCALES,
  MEDIA_SCALES,
  REPR_KINDS,
  SCALE_LEVELS,
  STAGE_REGISTRY,
  assertBoundarySymmetry,
  bundleSummary,
  createStageRegistry,
  commonChain,
  commonChains,
  ladderChain,
  indexOfScale,
  inGroup,
  ladderNameOf,
  routeGraph,
  sameLadder,
  selectRepresentation,
  stage,
  stageGraph,
  stagePlan,
  type BundleMember,
  type ResolvedMember,
  type FeatureReader,
  type RouterCase,
  type StructureReader,
} from "./graph.js";
import { STAGE_BYPASS, applyGating, collapseGroups, nodesByGroup, stageGroups } from "./routing.js";
import { wiresInto } from "../graph/index.js";
import { stageInputs } from "./graph.js";

/** A node's declared input ports: channel sets (as ports), then single ports. */
function declared(def: { inputs: readonly { id: string; type: string }[]; variadic?: readonly { id: string; type: string }[] }) {
  return [...(def.variadic ?? []), ...def.inputs];
}

/** Rewrite a port's wires: a channel set's channels `port.1…N` (the old ones removed), or one single port. */
function setWires(node: GraphNode, port: string, wires: { node: string; port: string }[]): void {
  for (const k of Object.keys(node.inputs)) if (k === port || k.startsWith(port + ".")) delete node.inputs[k];
  Object.assign(node.inputs, stageInputs({ [port]: wires }));
}


/** A heart described three ways: one lumped ODE, one organ mesh, one tissue-scale tet mesh. */
function heart(): BundleMember {
  return {
    id: "organ:heart",
    name: "Heart",
    layer: "system:circulatory",
    representations: [
      { level: "lumped", kind: "state", asset: "physiology:heart", cost: 1 },
      { level: "organ", kind: "mesh", asset: "atlas:heart", cost: 40_000 },
      { level: "tissue", kind: "mesh", asset: "fem:myocardium", cost: 400_000 },
    ],
  };
}

/** The aorta as a medial centerline tree — the representation a dilating vessel actually wants. */
function aorta(): BundleMember {
  return {
    id: "vessel:aorta",
    name: "Aorta",
    layer: "system:circulatory",
    representations: [
      { level: "lumped", kind: "state", asset: "windkessel:aorta", cost: 1 },
      { level: "organ", kind: "medial", asset: "adan:aorta", cost: 120 },
    ],
  };
}

/**
 * A stand-in document: three ids, each describing itself differently. Deliberately NOT a 3D feature map —
 * the substrate must not be able to tell what kind of document is behind a {@link FeatureReader}, and a
 * test that handed it one would be asserting the coupling this module exists without.
 */
const CATALOGUE: Record<string, BundleMember> = {
  "part-a": {
    id: "part-a",
    name: "Block",
    representations: [{ level: "organ", kind: "brep", feature: "part-a" }],
  },
  "part-b": {
    id: "part-b",
    name: "Panel",
    layer: "shell",
    representations: [{ level: "organ", kind: "mesh", feature: "part-b" }],
  },
  "part-c": { id: "part-c", name: "Ghost", representations: [] },
};
const catalogue: FeatureReader = (id) => CATALOGUE[id] ?? null;

test("a group bundles read-in ids and declared members into one connection", () => {
  const g = stage.group({ features: ["part-a"], members: [heart()] }, [], "Body", "g");
  const out = stage.output({ role: "viewport" }, ["g"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, out]), { features: catalogue });

  assert.equal(plan.outputs.length, 1);
  assert.deepEqual(plan.outputs[0]!.members.map((m) => m.id).sort(), ["organ:heart", "part-a"]);
  // The read member keeps the description ITS OWN DOMAIN gave it; a declared member keeps its own.
  const box = plan.outputs[0]!.members.find((m) => m.id === "part-a")!;
  assert.equal(box.representation.kind, "brep");
  assert.equal(box.representation.feature, "part-a");
});

test("a FeatureReader's answer is carried whole — the substrate adds no description of its own", () => {
  // The MUST-FAIL control for the test above: if the substrate were still lifting ids itself, every read
  // member would come out `organ·brep` with no layer, and this second id would be indistinguishable from
  // the first. What comes back is what the domain said, including a layer the substrate never invents.
  const g = stage.group({ features: ["part-b"] }, [], "Body", "g");
  const out = stage.output({ role: "viewport" }, ["g"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, out]), { features: catalogue });
  const m = plan.outputs[0]!.members[0]!;
  assert.equal(m.representation.kind, "mesh");
  assert.equal(m.layer, "shell");
  assert.equal(m.name, "Panel");
});

test("an id the reader does not know, and one it describes with nothing, are both skipped not faked", () => {
  // `null` is "not in this document" and an empty representation list is "here, but described by nothing".
  // Neither may become a member: a member with no description is one every `resolution` node downstream
  // would have to invent an answer for.
  const g = stage.group({ features: ["part-a", "nope", "part-c"] }, [], "Body", "g");
  const out = stage.output({ role: "viewport" }, ["g"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, out]), { features: catalogue });
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["part-a"],
  );
});

test("chained solver stages fix EXECUTION ORDER — the thing a flat binding table cannot say", () => {
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const constraints = stage.solver({ solver: "constraint" }, ["g"], {}, undefined, "s1");
  const contact = stage.solver({ solver: "rigid" }, ["s1"], {}, undefined, "s2");
  const flow = stage.solver({ solver: "fluid" }, ["s2"], {}, undefined, "s3");
  const out = stage.output({ role: "viewport" }, ["s3"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, constraints, contact, flow, out]), {});

  assert.deepEqual(
    plan.stages.map((s) => s.solver),
    ["constraint", "rigid", "fluid"],
  );
  // Every stage sees both members: the bundle flows THROUGH, it is not consumed.
  for (const s of plan.stages) assert.equal(s.members.length, 2);
});

test("a solver stage governs only the members it names; the rest flow past ungoverned", () => {
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const s = stage.solver({ solver: "fluid", members: ["vessel:aorta"] }, ["g"], {}, undefined, "s");
  const out = stage.output({ role: "viewport" }, ["s"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, s, out]), {});

  assert.deepEqual(
    plan.stages[0]!.members.map((m) => m.id),
    ["vessel:aorta"],
  );
  // Both still reach the output — restricting a stage does not drop anything from the scene.
  assert.equal(plan.outputs[0]!.members.length, 2);
});

test("a solver with an EMPTY member list governs nothing (a source-fed fluid integrates no body)", () => {
  const g = stage.group({ members: [heart()] }, [], "Body", "g");
  const s = stage.solver({ solver: "fluid", members: [] }, ["g"], {}, undefined, "s");
  const out = stage.output({ role: "viewport" }, ["s"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, s, out]), {});
  assert.deepEqual(plan.stages[0]!.members, []);
});

test("a resolution node routes each member to a representation level", () => {
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const r = stage.resolution({ level: "tissue", policy: "at-most" }, ["g"], "Tissue", "r");
  const out = stage.output({ role: "viewport" }, ["r"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, r, out]), {});

  const by = new Map(plan.outputs[0]!.members.map((m) => [m.id, m]));
  // The heart HAS a tissue representation → it routes there.
  assert.equal(by.get("organ:heart")!.representation.level, "tissue");
  // The aorta does not → "at-most" takes the finest it has that is not finer than tissue.
  assert.equal(by.get("vessel:aorta")!.representation.level, "organ");
  assert.equal(by.get("vessel:aorta")!.representation.kind, "medial");
});

test("an unsatisfiable EXACT route is a named error, never a silent pass-through", () => {
  const g = stage.group({ members: [aorta()] }, [], "Body", "g");
  const r = stage.resolution({ level: "molecular", policy: "exact" }, ["g"], "Molecular", "r");
  const out = stage.output({ role: "viewport" }, ["r"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, r, out]), {});

  assert.match(plan.errors.r ?? "", /vessel:aorta/);
  assert.match(plan.errors.r ?? "", /molecular/);
});

test("a budget demotes members past the ceiling one level coarser", () => {
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  // 400k for the heart's tissue mesh blows a 1000 budget → it demotes to its organ mesh… which also
  // exceeds it, so the declared policy is one level coarser, not "keep demoting until it fits".
  const r = stage.resolution({ level: "tissue", budget: 1000 }, ["g"], "Budgeted", "r");
  const out = stage.output({ role: "viewport" }, ["r"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, r, out]), {});

  const by = new Map(plan.outputs[0]!.members.map((m) => [m.id, m]));
  assert.equal(by.get("organ:heart")!.representation.level, "organ");
});

test("couple links two stages at different scales over their shared members", () => {
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const coarse = stage.resolution({ level: "lumped" }, ["g"], "Lumped", "rc");
  const fine = stage.resolution({ level: "organ" }, ["g"], "Organ", "rf");
  const macro = stage.solver({ solver: "physiology" }, ["rc"], {}, undefined, "sc");
  const micro = stage.solver({ solver: "soft" }, ["rf"], {}, undefined, "sf");
  const c = stage.couple(
    { quantity: "pressure", combine: "estimate", unit: "mmHg", direction: "two-way", gain: 1 },
    ["sc"],
    ["sf"],
    "P",
    "c",
  );
  const out = stage.output({ role: "viewport" }, ["sf"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, coarse, fine, macro, micro, c, out]), {});

  assert.equal(plan.couplings.length, 1);
  assert.equal(plan.couplings[0]!.quantity, "pressure");
  assert.deepEqual(plan.couplings[0]!.members.sort(), ["organ:heart", "vessel:aorta"]);
  // The two stages really are at different scales.
  const macroStage = plan.stages.find((s) => s.solver === "physiology")!;
  const microStage = plan.stages.find((s) => s.solver === "soft")!;
  assert.equal(macroStage.level, "lumped");
  assert.equal(microStage.level, "organ");
});

test("selectRepresentation picks the finest level not finer than the target", () => {
  const m: ResolvedMember = { ...heart(), active: heart().representations[0]!, governedBy: [] };
  assert.equal(selectRepresentation(m, { level: "cell" })!.level, "tissue");
  assert.equal(selectRepresentation(m, { level: "organ" })!.level, "organ");
  assert.equal(selectRepresentation(m, { level: "lumped" })!.level, "lumped");
  assert.equal(selectRepresentation(m, { level: "cell", policy: "exact" }), null);
  // A kind filter narrows before the level search.
  assert.equal(selectRepresentation(m, { level: "cell", kind: "state" })!.level, "lumped");
});

test("a group that declares features with no reader fails loudly rather than resolving to nothing", () => {
  // Asking to look something up with nowhere to look is a mistake. A bundle that quietly comes back empty
  // is indistinguishable from a subject that genuinely has no parts, and every stage downstream would
  // then report zero members as though that were the answer.
  const graph = stageGraph("g", [
    stage.group({ features: ["feat-a", "feat-b"] }, [], "Body", "g1"),
    stage.output({ role: "viewport" }, ["g1"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.ok(plan.errors["g1"], "no error was recorded for an unread feature lookup");
  assert.match(plan.errors["g1"]!, /no document reader/);
});

test("a domain whose members are declared needs no reader at all", () => {
  // The atlas case, and the case any domain whose members are countries, firms or people is in. This is
  // what let the human-body studio stop constructing an empty 3D document purely to satisfy a type.
  const graph = stageGraph("g", [
    stage.group(
      {
        members: [
          {
            id: "thing:a",
            representations: [{ level: "lumped", kind: "state", source: "inline:a" }],
          },
        ],
      },
      [],
      "Things",
      "g1",
    ),
    stage.resolution({ level: "lumped" }, ["g1"], "Lumped", "r1"),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.equal(plan.outputs[0]?.members.length, 1);
});

test("scale ordering is per-ladder — a firm is not finer than an organ", () => {
  // An index into the concatenated union would make `nation` "finer than" `quantum` by accident of
  // declaration order, and every comparison built on it would be confidently wrong. The rank is a single
  // global numbering, but it is only ever consulted between rungs `sameLadder` admits — so the ONLY
  // assertions worth making about it are relative ones, within a ladder.
  assert.ok(indexOfScale("individual") > indexOfScale("nation"));
  assert.ok(indexOfScale("quantum") > indexOfScale("organ"));
  assert.ok(indexOfScale("lumped") < indexOfScale("organism"));
  assert.ok(indexOfScale("bloc") < indexOfScale("nation"));
  assert.equal(sameLadder("organ", "firm"), false);
  assert.equal(sameLadder("nation", "individual"), true);
  assert.equal(indexOfScale("not-a-scale" as never), -1);
  // Every declared rung ranks at or above 0, because -1 is the "no such scale" answer every caller tests
  // for. A join offsets a ladder's rungs, so this is the invariant that offsetting must never break.
  for (const level of SCALE_LEVELS)
    assert.ok(indexOfScale(level) >= 0, `${level} ranks below zero`);
});

test("the electronic ladder CONTINUES into the physical one — device→molecular is one refinement", () => {
  // A transistor's device physics IS the physics of a doped lattice. Refusing that comparison, the way
  // ladder-name equality did, makes the electronic ladder unusable at exactly the rung it exists for.
  assert.equal(sameLadder("device", "molecular"), true);
  assert.equal(sameLadder("device", "quantum"), true);
  assert.ok(
    indexOfScale("device") < indexOfScale("molecular"),
    "device must be COARSER than molecular",
  );
  assert.ok(indexOfScale("molecular") < indexOfScale("quantum"));
  // …and the whole electronic ladder stays ordered across the seam, not just the joining rung. Note the
  // two SUBSTRATE rungs sitting together: a die is a smaller substrate than a board, and a die design's
  // own nets and cells are things inside it — which is why `die` is coarser than `net`, not finer than
  // `component`.
  assert.ok(indexOfScale("system") < indexOfScale("board"));
  assert.ok(indexOfScale("board") < indexOfScale("die"));
  assert.ok(indexOfScale("die") < indexOfScale("net"));
  assert.ok(indexOfScale("net") < indexOfScale("component"));
  assert.ok(indexOfScale("component") < indexOfScale("device"));

  // The refusal that matters is UNTOUCHED, and it is untouched for a structural reason: no chain holds
  // both rungs. That is also why comparability is NOT transitive across a join — organ~molecular and
  // molecular~device, and organ~device is still false.
  assert.equal(sameLadder("organ", "firm"), false);
  assert.equal(sameLadder("organ", "device"), false);
  assert.equal(sameLadder("nation", "device"), false);
  assert.equal(sameLadder("organ", "molecular"), true);
  assert.equal(
    commonChain(["organ", "molecular", "device"]),
    null,
    "no chain holds an organ and a device",
  );
  assert.ok(
    commonChain(["die", "device", "quantum"]),
    "…but one holds a die, a device and an orbital",
  );

  // A rung has exactly ONE home ladder even when several chains contain it, so "which vocabulary is this"
  // never becomes a guess. `molecular` is the physical ladder's rung that the electronic chain borrows.
  assert.equal(ladderNameOf("molecular"), "physical");
  assert.equal(ladderNameOf("device"), "electronic");
  assert.deepEqual(commonChains("device", "molecular"), ["electronic"]);
  assert.deepEqual(commonChains("organ", "molecular"), ["physical"]);
});

test("a JOINED ladder is reachable by routing, not just by arithmetic", () => {
  // The point of the join is that a real document can walk it. A transistor described BOTH as a compact
  // device model and as a lattice: "at most molecular" must select the lattice, and "at most device" must
  // select the compact model rather than reporting a ladder mismatch nobody can fix.
  const mosfet = {
    id: "component:Q1",
    representations: [
      { level: "device" as const, kind: "state" as const, asset: "bsim:nmos" },
      {
        level: "molecular" as const,
        kind: "atoms" as const,
        asset: "lattice:si-channel",
        cost: 250_000,
      },
    ],
  };
  assert.equal(
    selectRepresentation(
      { ...mosfet, active: mosfet.representations[0]!, governedBy: [] },
      { level: "molecular", policy: "at-most" },
    )?.level,
    "molecular",
  );
  assert.equal(
    selectRepresentation(
      { ...mosfet, active: mosfet.representations[0]!, governedBy: [] },
      { level: "device", policy: "at-most" },
    )?.level,
    "device",
  );

  const graph = stageGraph("g", [
    stage.group({ members: [mosfet] }, [], "Devices", "g1"),
    stage.resolution({ level: "molecular", policy: "at-most" }, ["g1"], "Lattice", "r1"),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.equal(plan.outputs[0]?.members[0]?.representation.level, "molecular");

  // A device-rung member asked for an ECONOMIC rung is still a ladder mismatch, with the same wording as
  // before — the join widened one chain, it did not weaken the refusal.
  const crossed = stageGraph("g", [
    stage.group({ members: [mosfet] }, [], "Devices", "g1"),
    stage.resolution({ level: "household", policy: "at-most" }, ["g1"], "Households", "r1"),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  assert.match(stagePlan(crossed, {}).errors["r1"] ?? "", /LADDER MISMATCH/);
});

test("the two new representation kinds are first-class, not strings that happen to pass", () => {
  // A netlist is a `graph` (no geometry at all) and a copper layer is `planar` (geometry on ONE named
  // plane). Both must survive an authored producer's validation, ride a bundle, and reach a plan.
  assert.ok(REPR_KINDS.includes("graph"));
  assert.ok(REPR_KINDS.includes("planar"));
  const graph = stageGraph("g", [
    stage.produce(
      {
        code: `[{ key: "U1", representations: [
                  { level: "component", kind: "graph",  params: { pins: 8 } },
                  { level: "component", kind: "planar", params: { layer: "F.Cu" } } ] }]`,
        prefix: "part",
      },
      {},
      "Parts",
      "p1",
    ),
    stage.resolution(
      { level: "component", policy: "exact", kind: "planar" },
      ["p1"],
      "Layout",
      "r1",
    ),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.equal(plan.outputs[0]?.members[0]?.representation.kind, "planar");
  assert.deepEqual(plan.outputs[0]?.members[0]?.representation.params, { layer: "F.Cu" });
});

test("`at-most` never crosses ladders, even when a member carries both", () => {
  // A country legitimately has an economic state AND a border mesh. "No finer than nation" has no
  // opinion about the mesh; picking it would be arithmetic on incommensurable rungs.
  const member = {
    id: "country:FR",
    representations: [
      { level: "nation" as const, kind: "state" as const, source: "wb:FR" },
      { level: "organ" as const, kind: "mesh" as const, source: "ne:FR" },
    ],
  };
  const graph = stageGraph("g", [
    stage.group({ members: [member] }, [], "Countries", "g1"),
    stage.resolution({ level: "nation", policy: "at-most" }, ["g1"], "National", "r1"),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.equal(plan.outputs[0]?.members[0]?.representation.level, "nation");
});

test("a level on the WRONG LADDER is a named ladder mismatch, not a missing-representation error", () => {
  // These are different mistakes with different fixes, and the body-document case is why: the resolution
  // dropdown lists all fourteen rungs, so `household` is one click away in a document made of organs.
  // "no representation at household" sends the author looking for an asset that could never exist; the
  // real answer is that the document is not described in economic units at all.
  const graph = stageGraph("g", [
    stage.group({ members: [heart()] }, [], "Body", "g1"),
    stage.resolution({ level: "household", policy: "at-most" }, ["g1"], "Households", "r1"),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  const err = stagePlan(graph, {}).errors["r1"] ?? "";
  assert.match(err, /LADDER MISMATCH/);
  assert.match(err, /household/);
  assert.match(err, /economic/, "the error must name the ladder the requested level is on");
  assert.match(err, /physical/, "…and the ladder the member is actually described on");
  assert.match(err, /organ:heart/);

  // The OTHER mistake — a member on the right ladder with no rung that deep — keeps its own wording, so
  // the two are never confused in a log or in the node dock.
  const missing = stageGraph("g", [
    stage.group({ members: [aorta()] }, [], "Body", "g1"),
    stage.resolution({ level: "molecular", policy: "exact" }, ["g1"], "Molecular", "r1"),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  const missingErr = stagePlan(missing, {}).errors["r1"] ?? "";
  assert.doesNotMatch(missingErr, /LADDER MISMATCH/);
  assert.match(missingErr, /no representation at "molecular" for: vessel:aorta/);
});

test("`exact` on a ladder a member does not have is an error naming the member", () => {
  const graph = stageGraph("g", [
    stage.group(
      {
        members: [
          {
            id: "country:FR",
            representations: [{ level: "organ", kind: "mesh", source: "ne:FR" }],
          },
        ],
      },
      [],
      "Countries",
      "g1",
    ),
    stage.resolution({ level: "firm", policy: "exact" }, ["g1"], "Firms", "r1"),
    stage.output({ role: "viewport" }, ["r1"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.ok(plan.errors["r1"], "asking for a rung a member does not have passed silently");
  assert.match(plan.errors["r1"]!, /country:FR/);
});

test("a member restriction is read ONCE PER NODE, not once per member", () => {
  // The node dock re-projects on every document change, and the default graph names EVERY body in every
  // stage, so consulting the restriction list per member (`members.includes(id)`) is O(n·k) with k = n:
  // at 2000 members over a dozen stages, 66ms of a projection nobody asked for.
  //
  // Asserted by COUNTING how often the restriction array is consulted rather than by timing it. A wall
  // clock measures the machine and, run alongside the rest of this suite, the contention flattens the
  // very ratio it is trying to see — a quadratic build passed a 14x bound under full-suite load. The
  // count is exact, machine-independent, and it also catches the wrong fix: hoisting the Set into the
  // per-member predicate instead of per node evaluation reads the array n times again, and shows up here
  // as the same number a scan does. (Timed separately, 250 → 2000 members: 6.0–8.9x with the hoisted
  // Set, 23.0–27.6x with the scan.)
  const n = 200;
  const members: BundleMember[] = [];
  for (let i = 0; i < n; i++) {
    members.push({
      id: `organ:s${i}`,
      layer: i % 2 === 0 ? "system:skeletal" : "system:circulatory",
      representations: [{ level: "organ", kind: "mesh", cost: 1000 }],
    });
  }

  let reads = 0;
  const ids = members.map((m) => m.id);
  // Every way an array can be searched or walked. The point is not which one the implementation picks —
  // it is that the whole list is touched a bounded number of times per node, whatever the method.
  const SEARCH = new Set<string | symbol>([
    "includes",
    "indexOf",
    "lastIndexOf",
    "find",
    "findIndex",
    "some",
    "every",
    "filter",
    "forEach",
    "keys",
    "values",
    "entries",
    Symbol.iterator,
  ]);
  const watched = new Proxy(ids, {
    get(target, key, receiver) {
      if (SEARCH.has(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });

  const families = [
    "constraint",
    "rigid",
    "soft",
    "cloth",
    "particles",
    "fluid",
    "field",
    "em",
    "molecular",
    "physiology",
    "thermal",
    "acoustic",
  ];
  const nodes = [stage.group({ members }, [], "All bodies", "g")];
  let head = "g";
  nodes.push(stage.resolution({ level: "organ", members: watched }, [head], "Res", "r"));
  head = "r";
  for (const family of families) {
    nodes.push(
      stage.solver({ solver: family, members: watched }, [head], {}, undefined, `s_${family}`),
    );
    head = `s_${family}`;
  }
  nodes.push(stage.output({ role: "viewport" }, [head], "Viewport", "o"));

  const plan = stagePlan(stageGraph("scaling", nodes), {});
  // The restriction still means what it meant: every stage governs every named member.
  assert.equal(plan.stages.length, families.length);
  for (const s of plan.stages) assert.equal(s.members.length, n);
  // …and it cost a handful of reads per restricted node, not one per member per node.
  const restricted = families.length + 1;
  assert.ok(
    reads <= restricted * 4,
    `the restriction list was read ${reads} times across ${restricted} nodes carrying ${n} members ` +
      `(budget ${restricted * 4}) — it is being consulted per MEMBER again`,
  );
});

// ── The CODE node: a subsystem's logic, authored in the document ────────────────────────────────────

test("a code node computes a value from the bundle and publishes it for downstream nodes to read", () => {
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const c = stage.expr(
    {
      code:
        "let vessels = filter(members, m -> m.layer == 'system:circulatory'); " +
        "{ n: count(vessels), totalCost: sum(map(vessels, m -> m.cost)) }",
      name: "census",
    },
    ["g"],
    {},
    "Census",
    "c",
  );
  const out = stage.output({ role: "viewport" }, ["c"], "Viewport", "o");
  const graph = stageGraph("s", [g, c, out]);

  // No solver family had to be registered, no TypeScript changed: the behaviour IS the document.
  assert.deepEqual(stagePlan(graph, {}).errors, {});
  // The bundle passes through untouched — a code node is a node on the wire, not a fork off it.
  assert.equal(stagePlan(graph, {}).outputs[0]!.members.length, 2);
  assert.equal(bundleSummary(graph, {})["c"]!.members, 2);
});

test("a MEMBER-scope code node writes quantities that ride the wire into the stage that needs them", () => {
  // The thing that makes a code node first-class rather than a calculator off to the side: four equations
  // in the document produce the boundary conditions a downstream solver stage receives.
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const c = stage.expr(
    {
      scope: "member",
      code: "let dp = params.map - params.cvp; { perfusion: dp, resistance: dp / max(member.cost, 1) }",
      constants: { map: 93, cvp: 4 },
      members: ["vessel:aorta"],
    },
    ["g"],
    {},
    "Haemodynamics",
    "c",
  );
  const s = stage.solver(
    { solver: "vessel", members: ["vessel:aorta"] },
    ["c"],
    {},
    undefined,
    "s",
  );
  const out = stage.output({ role: "viewport" }, ["s"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, c, s, out]), {});

  assert.deepEqual(plan.errors, {});
  const governed = plan.stages[0]!.members[0]!;
  assert.equal(governed.id, "vessel:aorta");
  assert.equal(governed.quantities!.perfusion, 89);
  // …and a member the node did not select carries nothing, rather than a zero that reads like a measurement.
  const heartAtOutput = plan.outputs[0]!.members.find((m) => m.id === "organ:heart")!;
  assert.equal(heartAtOutput.quantities, undefined);
});

test("SECURITY: a code node refuses every language but the one that needs no trust decision", () => {
  // A document is data a stranger can send, and this evaluates automatically. The refusal is STRUCTURAL:
  // there is no host-language backend registered anywhere for `evaluate` to fall back to, so the only
  // possible outcome is this named error — never a downgrade, never a "run it anyway" path.
  for (const language of ["javascript", "js", "python", "bash", "repl"]) {
    const graph = stageGraph("s", [
      stage.group({ members: [heart()] }, [], "Body", "g"),
      stage.expr({ language, code: "1" }, ["g"], {}, "Escape", "c"),
      stage.output({ role: "viewport" }, ["c"], "Viewport", "o"),
    ]);
    const err = stagePlan(graph, {}).errors["c"] ?? "";
    assert.match(
      err,
      new RegExp(`cannot run "${language}"`),
      `"${language}" was not refused by name`,
    );
    assert.match(err, /cagi-expr/, "the refusal must name the language that IS accepted");
  }
});

test("SECURITY: a code node that tries to leave the interpreter fails on the node, and the graph survives", () => {
  const escapes = [
    "member.constructor",
    "globalThis",
    "params.constructor.constructor('return process')()",
  ];
  for (const code of escapes) {
    const graph = stageGraph("s", [
      stage.group({ members: [heart()] }, [], "Body", "g"),
      stage.expr({ scope: "member", code }, ["g"], {}, "Escape", "c"),
      stage.output({ role: "viewport" }, ["c"], "Viewport", "o"),
    ]);
    const plan = stagePlan(graph, {});
    assert.ok(plan.errors["c"], `"${code}" did not fail`);
    assert.match(plan.errors["c"]!, /code node "Escape"/, "the failure must name the node");
  }
  // A runaway node is bounded too, so a hostile document cannot hang the dock it was opened in.
  const many: BundleMember[] = Array.from({ length: 200 }, (_, i) => ({
    id: `m${i}`,
    representations: [{ level: "organ", kind: "mesh", cost: 1 }],
  }));
  const hang = stageGraph("s", [
    stage.group({ members: many }, [], "Body", "g"),
    stage.expr(
      { scope: "member", code: "{ x: sum(map(members, a -> sum(map(members, b -> b.cost)))) }" },
      ["g"],
      {},
      "Hang",
      "c",
    ),
    stage.output({ role: "viewport" }, ["c"], "Viewport", "o"),
  ]);
  assert.match(stagePlan(hang, {}).errors["c"] ?? "", /exceeded its evaluation budget/);
});

test("a member-scope code node must produce numbers, not a plausible-looking anything", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.expr({ scope: "member", code: "'fine'" }, ["g"], {}, "Bad", "c"),
    stage.output({ role: "viewport" }, ["c"], "Viewport", "o"),
  ]);
  assert.match(stagePlan(graph, {}).errors["c"] ?? "", /record of numbers/);
});

// ── The PRODUCE node: objects that did not exist before this node ───────────────────────────────────

/** A producer that makes `n` identical widgets, so the tests can vary one number. */
function widgets(
  n: number,
  extra: Partial<Record<string, unknown>> = {},
): ReturnType<typeof stage.produce> {
  return stage.produce(
    {
      prefix: "widget",
      code:
        "map(range(1, params.n), i -> { key: 'w' + str(i), name: 'Widget ' + str(i), layer: 'parts', " +
        "representations: [{ level: 'organ', kind: 'mesh', asset: 'lib:w', cost: 10 }] })",
      constants: { n },
      ...extra,
    },
    {},
    "Widgets",
    "p",
  );
}

test("a produce node CONSTRUCTS its bundle — the upstream half stops assuming a feature tree", () => {
  // The gap this closes: a bundle's members could only ever come from a document's features or from a
  // literal list someone typed. A region whose contents are a RULE was unsayable, so every domain whose
  // things are not CAD features had to hand-declare them.
  const graph = stageGraph("s", [
    widgets(3),
    stage.output({ role: "viewport" }, ["p"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["widget:w1", "widget:w2", "widget:w3"],
  );
  const first = plan.outputs[0]!.members[0]!;
  assert.equal(first.name, "Widget 1");
  assert.equal(first.layer, "parts");
  assert.deepEqual(first.representation, {
    level: "organ",
    kind: "mesh",
    asset: "lib:w",
    cost: 10,
  });
});

test("produced ids are REPRODUCIBLE — same program, same ids, evaluation after evaluation", () => {
  // Ids must survive re-evaluation or every downstream reference (a stage's subject, a coupling, a saved
  // selection) breaks when the document is reopened. They do because both halves are deterministic: the
  // language has no clock and no randomness, and the prefix is an authored string.
  const ids = (): string[] =>
    stagePlan(
      stageGraph("s", [widgets(5), stage.output({}, ["p"], "V", "o")]),
      {},
    ).outputs[0]!.members.map((m) => m.id);
  assert.deepEqual(ids(), ids());
  assert.deepEqual(ids(), ["widget:w1", "widget:w2", "widget:w3", "widget:w4", "widget:w5"]);

  // The prefix — not the node id — is what an id is namespaced by, so a produced id does not silently
  // change when the node it came from is renamed.
  const renamed = stage.produce(
    {
      prefix: "widget",
      code: "[{ key: 'w1', representations: [{ level: 'organ', kind: 'mesh' }] }]",
    },
    {},
    "Widgets",
    "some_other_node_id",
  );
  const plan = stagePlan(
    stageGraph("s", [renamed, stage.output({}, ["some_other_node_id"], "V", "o")]),
    {},
  );
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["widget:w1"],
  );
});

test("a producer is BOUNDED — the one node type that can blow up a scene has a hard ceiling", () => {
  // Refused, never truncated: a producer that quietly stops part-way has built a scene that is wrong in
  // a way no error names.
  const capped = stageGraph("s", [widgets(50, { limit: 10 }), stage.output({}, ["p"], "V", "o")]);
  assert.match(
    stagePlan(capped, {}).errors["p"] ?? "",
    /produced 50 objects and its ceiling is 10/,
  );
  assert.match(stagePlan(capped, {}).errors["p"] ?? "", /refused rather than/);

  // A node may LOWER the cap. It may not raise it past the hard ceiling…
  assert.equal(MAX_PRODUCED_MEMBERS, 10_000);
  const huge = stageGraph("s", [
    stage.produce(
      {
        prefix: "w",
        limit: 1e9,
        code: "map(range(1, 40000), i -> { key: 'w' + str(i), representations: [{ level: 'organ', kind: 'mesh' }] })",
      },
      {},
      "Huge",
      "p",
    ),
    stage.output({}, ["p"], "V", "o"),
  ]);
  // …and the language's own list cap stops it long before anything is allocated at that scale.
  assert.ok(stagePlan(huge, {}).errors["p"], "an unbounded producer was not stopped");
});

test("a produced object must be DESCRIBED — a name with nothing behind it is a named error", () => {
  const cases: [string, RegExp][] = [
    ["[{ key: 'a' }]", /declares no representations/],
    ["[{ key: 'a', representations: [] }]", /declares no representations/],
    [
      "[{ key: 'a b', representations: [{ level: 'organ', kind: 'mesh' }] }]",
      /not a usable object key/,
    ],
    ["[{ representations: [{ level: 'organ', kind: 'mesh' }] }]", /has no `key`/],
    ["{ key: 'a' }", /must produce a LIST/],
    [
      "[{ key: 'a', representations: [{ level: 'planetary', kind: 'mesh' }] }]",
      /"planetary" is not a scale level/,
    ],
    [
      "[{ key: 'a', representations: [{ level: 'organ', kind: 'jpeg' }] }]",
      /not a representation kind/,
    ],
    [
      "[{ key: 'a', representations: [{ level: 'organ', kind: 'mesh' }] }, " +
        "{ key: 'a', representations: [{ level: 'organ', kind: 'mesh' }] }]",
      /produced the key "a" twice/,
    ],
  ];
  for (const [code, expected] of cases) {
    const graph = stageGraph("s", [
      stage.produce({ prefix: "x", code }, {}, "Bad", "p"),
      stage.output({}, ["p"], "V", "o"),
    ]);
    assert.match(stagePlan(graph, {}).errors["p"] ?? "", expected, `"${code}" was accepted`);
  }
});

test("SECURITY: a producer is the same capability-free language, refused by name for anything else", () => {
  // A producer authors OBJECTS, which is more consequential than authoring a number — so it gets exactly
  // the same trust model and no new capability: no host bridge, no second language, no escape hatch.
  for (const language of ["javascript", "python", "repl"]) {
    const graph = stageGraph("s", [
      stage.produce({ language, prefix: "x", code: "[ ]" }, {}, "Escape", "p"),
      stage.output({}, ["p"], "V", "o"),
    ]);
    const err = stagePlan(graph, {}).errors["p"] ?? "";
    assert.match(err, new RegExp(`cannot run "${language}"`));
    assert.match(err, /cagi-expr/);
  }
});

test("a producer reads SIGNALS, so a definition cluster is a DAG and not one giant node", () => {
  // The shape the domain half actually wants: parameters are worked out by one node from whatever is on
  // the wire, and the objects are generated from those parameters by another.
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const params = stage.expr(
    { name: "region", code: "{ count: memberCount * 2, cost: 5 }" },
    ["g"],
    {},
    "Region parameters",
    "c",
  );
  const prod = stage.produce(
    {
      prefix: "seg",
      code:
        "map(range(1, signals.region.count), i -> { key: 's' + str(i), " +
        "representations: [{ level: 'organ', kind: 'medial', cost: signals.region.cost }] })",
    },
    { signals: ["c"] },
    "Segments",
    "p",
  );
  const out = stage.output({}, ["p"], "V", "o");
  const plan = stagePlan(stageGraph("s", [g, params, prod, out]), {});
  assert.deepEqual(plan.errors, {});
  // Two members upstream → four segments. Change the upstream and the population follows.
  assert.equal(plan.outputs[0]!.members.length, 4);
});

// ── EXPAND / AGGREGATE: population change, which `resolution` deliberately cannot express ───────────

/** One country described only in economic units — the case a physical ladder has no opinion about. */
function france(): BundleMember {
  return {
    id: "country:FR",
    name: "France",
    layer: "bloc:eu",
    representations: [{ level: "nation", kind: "state", source: "wb:FR", cost: 1 }],
  };
}

/** nation → firms, the economic ladder's population change. */
function firms(n: number): ReturnType<typeof stage.expand> {
  return stage.expand(
    {
      code:
        "map(range(1, params.n), i -> { key: 'firm-' + str(i), name: member.name + ' firm ' + str(i), " +
        "representations: [{ level: 'firm', kind: 'state', cost: 1 }] })",
      constants: { n },
    },
    ["g"],
    {},
    "Firms",
    "x",
  );
}

test("expand changes the POPULATION — one member out, many in, and the parent is gone", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [france()] }, [], "Nations", "g"),
    firms(3),
    stage.output({}, ["x"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["country:FR/firm-1", "country:FR/firm-2", "country:FR/firm-3"],
  );
  // The parent is REPLACED, never also kept: "the nation and its firms are both here" double-counts, and
  // every sum downstream would be twice what it should be.
  assert.ok(!plan.outputs[0]!.members.some((m) => m.id === "country:FR"));
  // Parts inherit the parent's layer, and their id carries their provenance where a reader can see it.
  assert.equal(plan.outputs[0]!.members[0]!.layer, "bloc:eu");
  assert.equal(plan.outputs[0]!.members[0]!.name, "France firm 1");
});

test("a member `resolution` and a member `expand` are DIFFERENT questions, and stay different nodes", () => {
  // The conflation this whole separation exists to prevent. Routing France to `nation` re-describes ONE
  // country; expanding it produces three firms. Same wire, same member, and a count that only the second
  // one changes — which is precisely why one node type could not honestly do both.
  const base = [stage.group({ members: [france()] }, [], "Nations", "g")];
  const described = stagePlan(
    stageGraph("s", [
      ...base,
      stage.resolution({ level: "nation", policy: "exact" }, ["g"], "National", "r"),
      stage.output({}, ["r"], "V", "o"),
    ]),
    {},
  );
  const repopulated = stagePlan(
    stageGraph("s", [...base, firms(3), stage.output({}, ["x"], "V", "o")]),
    {},
  );

  assert.equal(described.outputs[0]!.members.length, 1);
  assert.equal(described.outputs[0]!.members[0]!.id, "country:FR");
  assert.equal(repopulated.outputs[0]!.members.length, 3);
  // …and a `resolution` node is still strictly 1:1 for a member with several rungs.
  const many = stagePlan(
    stageGraph("s", [
      stage.group({ members: [heart()] }, [], "Body", "g"),
      stage.resolution({ level: "tissue" }, ["g"], "Tissue", "r"),
      stage.output({}, ["r"], "V", "o"),
    ]),
    {},
  );
  assert.equal(many.outputs[0]!.members.length, 1);
});

test("aggregate rolls a population up, and only what was NAMED is summed", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [france()] }, [], "Nations", "g"),
    firms(4),
    stage.expr(
      { scope: "member", code: "{ revenue: 10, margin: 0.1 }" },
      ["x"],
      {},
      "Accounts",
      "acct",
    ),
    stage.aggregate(
      { code: "'FR'", level: "nation", kind: "state", prefix: "rollup", sum: ["revenue"] },
      ["acct"],
      {},
      "National accounts",
      "ag",
    ),
    stage.output({}, ["ag"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  const [agg, ...rest] = plan.outputs[0]!.members;
  assert.deepEqual(rest, []);
  assert.equal(agg!.id, "rollup:FR");
  assert.equal(agg!.representation.level, "nation");
  // Costs add up because they are a resource measure; QUANTITIES do not, unless the node named them.
  assert.equal(agg!.representation.cost, 4);
  assert.equal(agg!.quantities!.revenue, 40);
  assert.equal(
    agg!.quantities!.margin,
    undefined,
    "an unnamed quantity must not be summed — averaging and adding are different, and both are wrong by default",
  );
});

test("an aggregate is COARSER than its parts and on THEIR ladder, or it is a named error", () => {
  const bad = (level: string, member: BundleMember): string =>
    stagePlan(
      stageGraph("s", [
        stage.group({ members: [member] }, [], "In", "g"),
        stage.aggregate(
          { code: "'k'", level: level as never, prefix: "a" },
          ["g"],
          {},
          "Roll",
          "ag",
        ),
        stage.output({}, ["ag"], "V", "o"),
      ]),
      {},
    ).errors["ag"] ?? "";

  // Rolling organs up into a `firm` is arithmetic across two vocabularies that happens to typecheck.
  assert.match(bad("firm", heart()), /LADDER MISMATCH/);
  assert.match(bad("firm", heart()), /organ:heart/);
  // An "aggregate" that lands finer than its parts is the word being used for something else.
  assert.match(bad("individual", france()), /FINER than its own parts/);
  assert.match(bad("individual", france()), /country:FR \(nation\)/);
});

test("aggregate leaves alone whatever its program returns `null` for", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart(), aorta()] }, [], "Body", "g"),
    // Routed to organ scale first, so the parts really are finer than the organism-scale aggregate. (An
    // undeclared member's ACTIVE rung is the first one it declares, and for the aorta that is `lumped` —
    // which the coarser-than-its-parts check rightly refuses to roll up into `organism`.)
    stage.resolution({ level: "organ", policy: "exact" }, ["g"], "Organ", "r"),
    stage.aggregate(
      {
        code: "member.id == 'vessel:aorta' ? 'vessels' : null",
        level: "organism",
        kind: "medial",
        prefix: "agg",
      },
      ["r"],
      {},
      "Vessels",
      "ag",
    ),
    stage.output({}, ["ag"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["organ:heart", "agg:vessels"],
  );
  // An aggregate that spans one layer keeps it; nothing else about the parts is inherited.
  assert.equal(plan.outputs[0]!.members[1]!.layer, "system:circulatory");
});

test("couple reports IDENTITY and LINEAGE as two different lists — an aggregate is not its parts", () => {
  // The trap: `couple` matches members present on both sides, and after a population change the ids on
  // the two sides are genuinely different things. Folding lineage into `members` would hand a runtime a
  // list it reads as identities and exchange pressure between a nation and a firm as though they were
  // one object.
  const graph = stageGraph("s", [
    stage.group({ members: [france()] }, [], "Nations", "g"),
    firms(2),
    stage.solver({ solver: "macro" }, ["g"], {}, "Macro", "s_macro"),
    stage.solver({ solver: "agents" }, ["x"], {}, "Agents", "s_micro"),
    stage.couple(
      { quantity: "demand", combine: "estimate", unit: "mmHg", direction: "coarse-to-fine" },
      ["s_macro"],
      ["s_micro"],
      "Demand",
      "c",
    ),
    stage.output({}, ["s_micro"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  const link = plan.couplings[0]!;
  assert.deepEqual(link.members, [], "a firm is not a nation under another name");
  assert.deepEqual(link.across, [
    { coarse: "country:FR", fine: "country:FR/firm-1" },
    { coarse: "country:FR", fine: "country:FR/firm-2" },
  ]);

  // A coupling with NO population operator between its two sides says nothing about lineage at all —
  // absent, not empty, so a reader can tell the two situations apart.
  const identity = stagePlan(
    stageGraph("s", [
      stage.group({ members: [heart()] }, [], "Body", "g"),
      stage.resolution({ level: "lumped" }, ["g"], "Lumped", "rc"),
      stage.resolution({ level: "organ" }, ["g"], "Organ", "rf"),
      stage.solver({ solver: "physiology" }, ["rc"], {}, "Macro", "sc"),
      stage.solver({ solver: "soft" }, ["rf"], {}, "Micro", "sf"),
      stage.couple({ quantity: "pressure", combine: "estimate", unit: "mmHg"}, ["sc"], ["sf"], "P", "c"),
      stage.output({}, ["sf"], "V", "o"),
    ]),
    {},
  );
  assert.deepEqual(identity.couplings[0]!.members, ["organ:heart"]);
  assert.equal(identity.couplings[0]!.across, undefined);
});

test("an expansion that produces NOTHING is an error — it would silently delete the member", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [france()] }, [], "Nations", "g"),
    stage.expand({ code: "[ ]" }, ["g"], {}, "Nothing", "x"),
    stage.output({}, ["x"], "V", "o"),
  ]);
  assert.match(stagePlan(graph, {}).errors["x"] ?? "", /produced no parts/);
});

test("expand and aggregate honour `select` exactly as every other node does", () => {
  const graph = stageGraph("s", [
    stage.group(
      { members: [france(), { ...france(), id: "country:DE", name: "Germany" }] },
      [],
      "Nations",
      "g",
    ),
    stage.group({ members: [france()] }, [], "Just France", "sel"),
    stage.expand(
      {
        code: "[{ key: 'firm-1', representations: [{ level: 'firm', kind: 'state' }] }]",
      },
      ["g"],
      { select: ["sel"] },
      "Firms",
      "x",
    ),
    stage.output({}, ["x"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["country:FR/firm-1", "country:DE"],
  );
});

test("a gated population operator leaves the population ALONE — it does not empty the wire", () => {
  // The bypass reading that matters: muting "break the nation into firms" must mean the nation flows past
  // intact, not that the scene disappears. A producer has no such reading and correctly has no bypass.
  const cases: RouterCase[] = [{ when: "false", enable: ["x"] }];
  const graph = stageGraph("s", [
    stage.group({ members: [france()] }, [], "Nations", "g"),
    stage.router({ cases }, ["g"], {}, "Router", "router"),
    stage.expand(
      { code: "[{ key: 'f1', representations: [{ level: 'firm', kind: 'state' }] }]" },
      ["router"],
      {},
      "Firms",
      "x",
    ),
    stage.output({}, ["x"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["country:FR"],
  );
  assert.equal(STAGE_BYPASS["expand"]!["out"], "in");
  assert.equal(STAGE_BYPASS["aggregate"]!["out"], "in");
  assert.equal(
    STAGE_BYPASS["produce"],
    undefined,
    "a producer synthesizes; there is nothing to flow past",
  );
});

test("a gated PRODUCER contributes nothing, and its consumer keeps every other branch", () => {
  const cases: RouterCase[] = [{ when: "false", enable: ["p_off"] }];
  const graph = stageGraph("s", [
    stage.produce(
      { prefix: "a", code: "[{ key: 'x', representations: [{ level: 'organ', kind: 'mesh' }] }]" },
      {},
      "Off",
      "p_off",
    ),
    stage.produce(
      { prefix: "b", code: "[{ key: 'y', representations: [{ level: 'organ', kind: 'mesh' }] }]" },
      {},
      "On",
      "p_on",
    ),
    stage.group({}, ["p_off", "p_on"], "Consolidated", "g"),
    stage.router({ cases }, ["g"], {}, "Router", "router"),
    stage.solver({ solver: "rigid" }, ["router"], {}, "Contact", "s"),
    stage.output({}, ["s"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["b:y"],
  );
  // The chain downstream of the consolidation is untouched — a gated producer is a missing contribution,
  // never a break.
  assert.deepEqual(
    plan.stages.map((s) => s.id),
    ["s"],
  );
  assert.deepEqual(
    plan.stages[0]!.members.map((m) => m.id),
    ["b:y"],
  );
});

// ── The ROUTER node: which stages engage, decided in the graph ──────────────────────────────────────

/** A three-stage chain gated by a router reading the level the bundle was routed to. */
function routedChain(level: "lumped" | "organ"): ReturnType<typeof stageGraph> {
  const cases: RouterCase[] = [
    { label: "Spatial", when: "levelIndex >= scale.organ", enable: ["s_spatial"] },
    { label: "Lumped", when: "levelIndex < scale.organ", enable: ["s_lumped"] },
  ];
  return stageGraph("s", [
    stage.group({ members: [heart(), aorta()] }, [], "Body", "g"),
    stage.resolution({ level, policy: "at-most" }, ["g"], `Detail: ${level}`, "r"),
    stage.router({ cases }, ["r"], {}, "Engaged stages", "router"),
    stage.solver({ solver: "soft" }, ["router"], {}, "Deformation", "s_spatial"),
    stage.solver({ solver: "physiology" }, ["s_spatial"], {}, "Lumped physiology", "s_lumped"),
    stage.output({ role: "viewport" }, ["s_lumped"], "Viewport", "o"),
  ]);
}

test("a router engages downstream stages from the DETAIL the bundle was routed to", () => {
  assert.deepEqual(
    stagePlan(routedChain("organ"), {}).stages.map((s) => s.id),
    ["s_spatial"],
  );
  assert.deepEqual(
    stagePlan(routedChain("lumped"), {}).stages.map((s) => s.id),
    ["s_lumped"],
  );
});

test("a router turns a stage off through the substrate's OWN `disabled` flag — not a second mechanism", () => {
  const routed = routeGraph(routedChain("organ"), {});
  assert.equal(
    routed.graph.nodes["s_lumped"]!.disabled,
    true,
    "the gated node is not muted the standard way",
  );
  assert.equal(routed.graph.nodes["s_spatial"]!.disabled, undefined);
  // The original graph is untouched — gating is a projection of it, so an author's document never changes
  // because a router looked at it.
  assert.equal(routedChain("organ").nodes["s_lumped"]!.disabled, undefined);
  // …and the decision is reported, so a view can say WHY a stage is missing rather than leaving a hole.
  const decision = stagePlan(routedChain("organ"), {}).routing[0]!;
  assert.equal(decision.node, "router");
  assert.deepEqual(decision.off, ["s_lumped"]);
  assert.deepEqual(
    decision.cases.map((c) => [c.label, c.matched]),
    [
      ["Spatial", true],
      ["Lumped", false],
    ],
  );
  assert.equal(bundleSummary(routedChain("organ"), {})["s_lumped"]!.disabled, true);
});

test("a gated stage in the MIDDLE of a chain is bypassed — the scene flows past it, the chain does not break", () => {
  // The one thing the generic substrate cannot decide for a domain: a muted node's consumers resolve to
  // `undefined`, which is right for a graph of distinct values and wrong for a bundle wire carrying the
  // same scene through governing stages. `STAGE_BYPASS` is the stage domain saying which output is a
  // pass-through of which input.
  const plan = stagePlan(routedChain("organ"), {});
  assert.equal(
    plan.outputs[0]!.members.length,
    2,
    "the viewport lost the scene when a mid-chain stage was gated",
  );
  assert.equal(STAGE_BYPASS["solver"]!["out"], "in");
  // A `group` has NO bypass, because it synthesizes a bundle rather than passing one along — muting one
  // really does mean "this contributes nothing", and its consumer honestly gets nothing.
  assert.equal(STAGE_BYPASS["group"], undefined);
});

test("a router names only its own nodes; a node no case mentions is left exactly as authored", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.router(
      { cases: [{ when: "false", enable: ["s_gated"] }] },
      ["g"],
      {},
      "Router",
      "router",
    ),
    stage.solver({ solver: "soft" }, ["router"], {}, "Gated", "s_gated"),
    stage.solver({ solver: "rigid" }, ["s_gated"], {}, "Untouched", "s_free"),
    stage.output({ role: "viewport" }, ["s_free"], "Viewport", "o"),
  ]);
  assert.deepEqual(
    stagePlan(graph, {}).stages.map((s) => s.id),
    ["s_free"],
  );
});

test("a router that cannot decide gates NOTHING, loudly — an undecided graph stays as authored", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.router(
      { cases: [{ when: "count(members)", enable: ["s"] }] },
      ["g"],
      {},
      "Router",
      "router",
    ),
    stage.solver({ solver: "soft" }, ["router"], {}, "Stage", "s"),
    stage.output({ role: "viewport" }, ["s"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.match(plan.errors["router"] ?? "", /must decide true or false/);
  assert.deepEqual(
    plan.stages.map((x) => x.id),
    ["s"],
    "a broken router silently switched a stage off",
  );
});

test("a router case naming a node that is not in the graph is reported, not ignored", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.router(
      { cases: [{ when: "false", enable: ["s_deleted"] }] },
      ["g"],
      {},
      "Router",
      "router",
    ),
    stage.output({ role: "viewport" }, ["router"], "Viewport", "o"),
  ]);
  assert.match(stagePlan(graph, {}).errors["router"] ?? "", /not in this graph: s_deleted/);
});

test("routers see the UNGATED graph, so two routers can never depend on the order they are visited in", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart(), aorta()] }, [], "Body", "g"),
    stage.router(
      { cases: [{ when: "memberCount == 2", enable: ["s_a"] }] },
      ["g"],
      {},
      "A",
      "router_a",
    ),
    stage.solver({ solver: "soft" }, ["router_a"], {}, "A stage", "s_a"),
    stage.router(
      { cases: [{ when: "memberCount == 2", enable: ["s_b"] }] },
      ["s_a"],
      {},
      "B",
      "router_b",
    ),
    stage.solver({ solver: "rigid" }, ["router_b"], {}, "B stage", "s_b"),
    stage.output({ role: "viewport" }, ["s_b"], "Viewport", "o"),
  ]);
  assert.deepEqual(
    stagePlan(graph, {}).stages.map((s) => s.id),
    ["s_a", "s_b"],
  );
});

// ── The `select` port: a stage's member set as a WIRE ───────────────────────────────────────────────

test("wiring a group into `select` restricts a stage — the same restriction, now visible", () => {
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const sel = stage.group({ members: [aorta()] }, [], "Vessels", "sel");
  const s = stage.solver({ solver: "vessel" }, ["g"], { select: ["sel"] }, "Flow", "s");
  const out = stage.output({ role: "viewport" }, ["s"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, sel, s, out]), {});

  assert.deepEqual(
    plan.stages[0]!.members.map((m) => m.id),
    ["vessel:aorta"],
  );
  assert.equal(
    plan.outputs[0]!.members.length,
    2,
    "restricting a stage must not drop anything from the scene",
  );
});

test("a CONNECTED-but-empty `select` selects nothing, exactly as `members: []` does", () => {
  // The invariant the params restrictions already carry, extended to the wire: present-but-empty is a real
  // answer. An unconnected port is the ONLY thing that means "everything".
  const g = stage.group({ members: [heart(), aorta()] }, [], "Body", "g");
  const empty = stage.group({ members: [] }, [], "Nothing", "sel");
  const s = stage.solver({ solver: "fluid" }, ["g"], { select: ["sel"] }, "Fluid", "s");
  const free = stage.solver({ solver: "rigid" }, ["s"], {}, "Everything", "s2");
  const out = stage.output({ role: "viewport" }, ["s2"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, empty, s, free, out]), {});

  assert.deepEqual(plan.stages.find((x) => x.id === "s")!.members, []);
  assert.equal(plan.stages.find((x) => x.id === "s2")!.members.length, 2);
});

test("a `select` group a router switched off leaves its stage governing NOTHING, never everything", () => {
  // The trap this avoids: if gating dropped the dangling wire, an unconnected `select` would mean "every
  // member", and switching a stage's subject off would silently widen it to the whole scene.
  const graph = stageGraph("s", [
    stage.group({ members: [heart(), aorta()] }, [], "Body", "g"),
    inGroup(stage.group({ members: [aorta()] }, [], "Vessels", "sel"), "circ"),
    stage.router({ cases: [{ when: "false", enable: ["sel"] }] }, ["g"], {}, "Router", "router"),
    stage.solver({ solver: "vessel" }, ["router"], { select: ["sel"] }, "Flow", "s"),
    stage.output({ role: "viewport" }, ["s"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.stages[0]!.members, []);
  assert.equal(plan.outputs[0]!.members.length, 2);
});

// ── Detail without unreadability: clusters ──────────────────────────────────────────────────────────

test("a graph declares a cluster hierarchy, and collapsing one folds it into ONE node with its wiring", () => {
  const graph = stageGraph(
    "s",
    [
      inGroup(stage.group({ members: [heart(), aorta()] }, [], "Body", "g"), "structures"),
      inGroup(
        stage.resolution({ level: "organ", kind: "medial" }, ["g"], "Vessels", "r"),
        "dyn/circ",
      ),
      inGroup(stage.solver({ solver: "vessel" }, ["r"], {}, "Flow", "s1"), "dyn/circ"),
      inGroup(stage.solver({ solver: "rigid" }, ["s1"], {}, "Contact", "s2"), "dyn/skel"),
      inGroup(stage.output({ role: "viewport" }, ["s2"], "Viewport", "o"), "out"),
    ],
    {
      groups: {
        structures: { label: "Structures" },
        dyn: { label: "Dynamics" },
        "dyn/circ": { label: "Circulation", parent: "dyn" },
        "dyn/skel": { label: "Skeleton", parent: "dyn" },
        out: { label: "Output" },
      },
    },
  );
  assert.equal(stageGroups(graph)["dyn/circ"]!.label, "Circulation");
  assert.deepEqual(nodesByGroup(graph)["dyn/circ"], ["r", "s1"]);

  // Collapsing ONE subsystem hides its two nodes behind a single box that keeps both boundary wires.
  const one = collapseGroups(graph, ["dyn/circ"]);
  assert.equal(one.nodes["r"], undefined);
  assert.equal(one.nodes["cluster:dyn/circ"]!.label, "Circulation · 2");
  assert.deepEqual(wiresInto(one.nodes["cluster:dyn/circ"]!, "in"), [{ node: "g", port: "out" }]);
  assert.deepEqual(wiresInto(one.nodes["s2"]!, "in"), [{ node: "cluster:dyn/circ", port: "out" }]);

  // Collapsing the PARENT swallows both subsystems into one box — the graph is four nodes, and the detail
  // is still there to open.
  const all = collapseGroups(graph, ["dyn"]);
  assert.deepEqual(Object.keys(all.nodes).sort(), ["cluster:dyn", "g", "o"]);
  assert.deepEqual(wiresInto(all.nodes["o"]!, "in"), [{ node: "cluster:dyn", port: "out" }]);
});

test("bundleSummary says what fidelity each node is carrying, not just how many things", () => {
  // A count alone is still lump-sum: "Blood flow · 22" could be anything. The histogram is the difference
  // between seeing a box and seeing how the thing is actually being simulated.
  const graph = stageGraph("s", [
    stage.group({ members: [heart(), aorta()] }, [], "Body", "g"),
    stage.resolution({ level: "organ", policy: "at-most" }, ["g"], "Organ", "r"),
    stage.solver({ solver: "vessel", members: ["vessel:aorta"] }, ["r"], {}, "Flow", "s"),
    stage.output({ role: "viewport" }, ["s"], "Viewport", "o"),
  ]);
  const summary = bundleSummary(graph, {});
  assert.deepEqual(summary["r"]!.representations, { "organ·mesh": 1, "organ·medial": 1 });
  assert.equal(summary["s"]!.governed, 1, "the stage's own subject, not the traffic on its wire");
  assert.equal(summary["s"]!.members, 2);
});

// ── CHOOSING: which VALUE flows, as distinct from which nodes RUN ────────────────────────────────────
//
// The existing `router` gates: it names nodes and switches them off. A `choose` node multiplexes: many
// bundles arrive, a categorically-typed signal names one case, and exactly that one leaves. These tests
// are about the seam between them — a chooser that only forwarded a value would leave the alternative it
// discarded still in the plan, still being stepped by the runtime, which is the opposite of what "choose
// which dynamics apply" means.

/** A group / two solver alternatives / a chooser fed by a code node that names the case. */
function dynamicsChoice(mode: string): ReturnType<typeof stageGraph> {
  return stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.expr({ code: `"${mode}"`, scope: "graph" }, ["g"], {}, "Mode", "mode"),
    stage.solver({ solver: "rigid" }, ["g"], {}, "As a rigid body", "as_rigid"),
    stage.solver({ solver: "soft" }, ["g"], {}, "As soft tissue", "as_soft"),
    stage.choose(
      {
        cases: [
          { name: "rigid", node: "as_rigid" },
          { name: "soft", node: "as_soft" },
        ],
      },
      { signal: ["mode"] },
      "Dynamics",
      "pick",
    ),
    stage.output({ role: "viewport" }, ["pick"], "Viewport", "o"),
  ]);
}

test("a chooser SWITCHES WHICH DYNAMICS RUN — the branch it did not take is not in the plan", () => {
  // The whole point. Forwarding one bundle is not enough: `stagePlan` collects every live solver node, so
  // an ungated alternative would still be compiled and still be stepped. The choice has to reach the plan.
  const soft = stagePlan(dynamicsChoice("soft"), {});
  assert.deepEqual(soft.errors, {});
  assert.deepEqual(
    soft.stages.map((s) => s.solver),
    ["soft"],
  );
  assert.deepEqual(
    soft.stages[0]!.members.map((m) => m.id),
    ["organ:heart"],
  );

  // Change ONLY the signal, and the other family runs instead. Nothing about the wiring moved.
  const rigid = stagePlan(dynamicsChoice("rigid"), {});
  assert.deepEqual(
    rigid.stages.map((s) => s.solver),
    ["rigid"],
  );

  // …and the decision is REPORTED, not merely obeyed: a stage absent because a chooser passed over it is
  // a decision the document made, and a view has to be able to say which case made it.
  const decision = rigid.routing.find((r) => r.node === "pick")!;
  assert.equal(decision.picked, "rigid");
  assert.deepEqual(decision.off, ["as_soft"]);
  assert.deepEqual(
    decision.cases.map((c) => [c.when, c.matched]),
    [
      ["rigid", true],
      ["soft", false],
    ],
  );
});

test("a chooser gates the WHOLE discarded branch, but never a node something live still needs", () => {
  // A case root is rarely the whole branch. Gating only the root would leave the rest of a discarded
  // alternative running — here, the first of two chained stages. And the group both branches read from
  // must survive, because the branch that WAS chosen is still reading it.
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.expr({ code: '"cheap"', scope: "graph" }, ["g"], {}, "Mode", "mode"),
    stage.solver({ solver: "rigid" }, ["g"], {}, "Cheap", "cheap"),
    stage.solver({ solver: "soft" }, ["g"], {}, "Expensive · 1", "exp1"),
    stage.solver({ solver: "cloth" }, ["exp1"], {}, "Expensive · 2", "exp2"),
    stage.choose(
      {
        cases: [
          { name: "cheap", node: "cheap" },
          { name: "detailed", node: "exp2" },
        ],
      },
      { signal: ["mode"] },
      "Fidelity",
      "pick",
    ),
    stage.output({}, ["pick"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.stages.map((s) => s.id),
    ["cheap"],
    "both links of the dead branch are off",
  );
  assert.deepEqual(plan.routing[0]!.off.sort(), ["exp1", "exp2"]);
  // The shared upstream is untouched — gating never removes something the rest of the document is using.
  assert.equal(plan.outputs[0]!.members.length, 1);
});

test("the routing signal is CATEGORICAL: a name that matches no case is a named error, not the first branch", () => {
  const graph = dynamicsChoice("turbo");
  const plan = stagePlan(graph, {});
  assert.match(plan.errors["pick"]!, /take the case "turbo", which it does not have/);
  assert.match(plan.errors["pick"]!, /rigid, soft/);
  // Nothing is forwarded — the chooser produced no bundle at all, so nothing reaches the tap…
  assert.deepEqual(plan.outputs[0]!.members, []);
  // …and, exactly as with a router that cannot decide, NOTHING is gated: an undecided decision must not
  // decide by default, and a graph left as authored is the only state a reader can reason about.
  assert.deepEqual(plan.routing, []);
  assert.deepEqual(plan.stages.map((s) => s.id).sort(), ["as_rigid", "as_soft"]);
});

test("a NUMBER is refused as a case: selecting by position makes reordering the cases change the physics", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.expr({ code: "1", scope: "graph" }, ["g"], {}, "Mode", "mode"),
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
  assert.match(stagePlan(graph, {}).errors["pick"]!, /a case has to be NAMED/);
});

test("a chooser with nothing wired into its Case port refuses to pick for itself", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.solver({ solver: "rigid" }, ["g"], {}, "A", "a"),
    stage.solver({ solver: "soft" }, ["g"], {}, "B", "b"),
    stage.choose(
      {
        cases: [
          { name: "a", node: "a" },
          { name: "b", node: "b" },
        ],
      },
      {},
      "Pick",
      "pick",
    ),
    stage.output({}, ["pick"], "V", "o"),
  ]);
  assert.match(stagePlan(graph, {}).errors["pick"]!, /is TOLD which alternative to take/);
});

test("a chooser's cases and its wires must agree in BOTH directions", () => {
  const base = (extra: GraphNode[], cases: { name: string; node: string }[]) =>
    stageGraph("s", [
      stage.group({ members: [heart()] }, [], "Body", "g"),
      stage.expr({ code: '"a"', scope: "graph" }, ["g"], {}, "Mode", "mode"),
      stage.solver({ solver: "rigid" }, ["g"], {}, "A", "a"),
      ...extra,
      stage.choose({ cases }, { signal: ["mode"] }, "Pick", "pick"),
      stage.output({}, ["pick"], "V", "o"),
    ]);

  // A case whose branch is not wired in has nothing to forward.
  const dangling = base(
    [],
    [
      { name: "a", node: "a" },
      { name: "ghost", node: "gone" },
    ],
  );
  setWires(dangling.nodes["pick"]!, "options", [{ node: "a", port: "out" }]);
  assert.match(stagePlan(dangling, {}).errors["pick"]!, /not wired\s+into its Options/);

  // A wire no case names is a branch the author believes is reachable and is not.
  const orphan = base(
    [stage.solver({ solver: "soft" }, ["g"], {}, "B", "b")],
    [{ name: "a", node: "a" }],
  );
  setWires(orphan.nodes["pick"]!, "options", [
    { node: "a", port: "out" },
    { node: "b", port: "out" },
  ]);
  assert.match(stagePlan(orphan, {}).errors["pick"]!, /named by no\s+case/);
});

test("the cases must be ALTERNATIVES — a branch carrying different THINGS is a population change, not a choice", () => {
  // The same distinction `resolution` and `expand` are kept apart by, one level up. Choosing between "the
  // heart, softly" and "the heart AND the aorta" is not a choice of description; it is a choice of scene,
  // and a node that answered both questions would produce an output nothing downstream could reason about.
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "One", "g1"),
    stage.group({ members: [heart(), aorta()] }, [], "Two", "g2"),
    stage.expr({ code: '"one"', scope: "graph" }, ["g1"], {}, "Mode", "mode"),
    stage.solver({ solver: "rigid" }, ["g1"], {}, "A", "a"),
    stage.solver({ solver: "soft" }, ["g2"], {}, "B", "b"),
    stage.choose(
      {
        cases: [
          { name: "one", node: "a" },
          { name: "two", node: "b" },
        ],
      },
      { signal: ["mode"] },
      "Pick",
      "pick",
    ),
    stage.output({}, ["pick"], "V", "o"),
  ]);
  const message = stagePlan(graph, {}).errors["pick"]!;
  assert.match(message, /not alternatives of one another/);
  assert.match(message, /vessel:aorta/);
});

test("a chooser named by a signal several nodes publish must say WHICH — it never picks for itself", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.expr({ code: '"a"', scope: "graph" }, ["g"], {}, "One", "m1"),
    stage.expr({ code: '"b"', scope: "graph" }, ["g"], {}, "Two", "m2"),
    stage.solver({ solver: "rigid" }, ["g"], {}, "A", "a"),
    stage.solver({ solver: "soft" }, ["g"], {}, "B", "b"),
    stage.choose(
      {
        cases: [
          { name: "a", node: "a" },
          { name: "b", node: "b" },
        ],
      },
      { signal: ["m1", "m2"] },
      "Pick",
      "pick",
    ),
    stage.output({}, ["pick"], "V", "o"),
  ]);
  assert.match(stagePlan(graph, {}).errors["pick"]!, /does not say\s+which one names its case/);

  // Naming one resolves it, and the OTHER signal is simply not this node's business.
  graph.nodes["pick"]!.inputs = { ...graph.nodes["pick"]!.inputs, signal: "m2" };
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.stages.map((s) => s.solver),
    ["soft"],
  );
});

// ── CONTAINMENT: a subgraph as one node ─────────────────────────────────────────────────────────────

/** The inside of a container: boundary in → one stage → boundary out. */
function insideOneStage(solver: string, id = "s"): GraphNode[] {
  return [
    stage.inlet("In", "i"),
    stage.solver({ solver }, ["i"], {}, "Inner", id),
    stage.outlet([id], "Out", "ot"),
  ];
}

test("a container HOLDS its nodes, and its stages are spliced into the plan at its own position", () => {
  // Containment has to reach the runtime or it is decoration: the stages inside a container are real
  // stages, they run where the container sits in the chain, and their ids say where they came from.
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(insideOneStage("constraint"), ["g"], {}, "Assembly", "asm"),
    stage.solver({ solver: "rigid" }, ["asm"], {}, "Contact", "contact"),
    stage.output({ role: "viewport" }, ["contact"], "Viewport", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.stages.map((s) => s.id),
    ["asm/s", "contact"],
    "inner first — it is wired first",
  );
  assert.deepEqual(
    plan.stages.map((s) => s.solver),
    ["constraint", "rigid"],
  );
  assert.deepEqual(
    plan.stages[0]!.members.map((m) => m.id),
    ["organ:heart"],
  );
  // The scene flows OUT of the container intact, and downstream governs it as usual.
  assert.deepEqual(
    plan.stages[1]!.members.map((m) => m.id),
    ["organ:heart"],
  );
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["organ:heart"],
  );
});

test("a container's contents are NOT in the document's node map — which is what makes it a boundary", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(insideOneStage("rigid"), ["g"], {}, "Box", "box"),
    stage.output({}, ["box"], "V", "o"),
  ]);
  assert.deepEqual(Object.keys(graph.nodes).sort(), ["box", "g", "o"]);

  // A router in the PARENT cannot reach in. This is the existing "names a node that is not in this graph"
  // error doing exactly the job it was written for — a router's domain stops at the wall.
  const withRouter = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(insideOneStage("rigid"), ["g"], {}, "Box", "box"),
    stage.router(
      { cases: [{ when: "true", enable: ["s"] } satisfies RouterCase] },
      ["g"],
      {},
      "Reach in",
      "r",
    ),
    stage.output({}, ["box"], "V", "o"),
  ]);
  assert.match(stagePlan(withRouter, {}).errors["r"]!, /not in this graph/);
});

test("a container's BOUNDARY is explicit: one outlet, and an inlet only inside", () => {
  const container = (inside: GraphNode[]): ReturnType<typeof stageGraph> =>
    stageGraph("s", [
      stage.group({ members: [heart()] }, [], "Body", "g"),
      stage.container(inside, ["g"], {}, "Box", "box"),
      stage.output({}, ["box"], "V", "o"),
    ]);

  // Nothing leaves: the scene entering it would simply disappear, so it is refused rather than emptied.
  assert.match(stagePlan(container([stage.inlet("In", "i")]), {}).errors["box"]!, /has no outlet/);

  // Two outlets and one `out` port: which one leaves is not something to guess at.
  const two = container([
    stage.inlet("In", "i"),
    stage.outlet(["i"], "A", "a"),
    stage.outlet(["i"], "B", "b"),
  ]);
  assert.match(stagePlan(two, {}).errors["box"]!, /has 2 outlets/);

  // And an inlet with no container around it is a boundary node with no boundary.
  const loose = stageGraph("s", [stage.inlet("In", "i"), stage.output({}, ["i"], "V", "o")]);
  assert.match(stagePlan(loose, {}).errors["i"]!, /only means something INSIDE a container/);
});

test("a failure INSIDE a container surfaces at the boundary, naming the inner node", () => {
  // Half a plan is worse than none: the stages downstream of an inner failure would be silently missing.
  // The boundary is the only place a reader can still see, so the message has to name what broke behind it.
  const graph = stageGraph("s", [
    stage.group({ members: [aorta()] }, [], "Body", "g"),
    stage.container(
      [
        stage.inlet("In", "i"),
        stage.resolution({ level: "quantum", policy: "exact" }, ["i"], "Impossible", "r"),
        stage.outlet(["r"], "Out", "ot"),
      ],
      ["g"],
      {},
      "Box",
      "box",
    ),
    stage.output({}, ["box"], "V", "o"),
  ]);
  const message = stagePlan(graph, {}).errors["box"]!;
  assert.match(message, /"r":/);
  assert.match(message, /quantum/);
});

test("containers NEST, and nesting past the cap is a named error rather than a bog", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(
      [
        stage.inlet("In", "i"),
        stage.container(insideOneStage("soft"), ["i"], {}, "Inner", "inner"),
        stage.outlet(["inner"], "Out", "ot"),
      ],
      ["g"],
      {},
      "Outer",
      "outer",
    ),
    stage.output({}, ["outer"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.stages.map((s) => s.id),
    ["outer/inner/s"],
    "provenance survives every boundary",
  );
  assert.deepEqual(
    plan.stages[0]!.members.map((m) => m.id),
    ["organ:heart"],
  );

  // Five levels deep, and the cap is four: the innermost one refuses, and the refusal is reported all the
  // way out rather than the evaluation quietly taking exponentially longer.
  let inside = insideOneStage("rigid");
  for (let i = 0; i < 5; i++) {
    inside = [
      stage.inlet("In", "i"),
      stage.container(inside, ["i"], {}, `L${i}`, "nested"),
      stage.outlet(["nested"], "Out", "ot"),
    ];
  }
  const deep = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(inside, ["g"], {}, "Deep", "deep"),
    stage.output({}, ["deep"], "V", "o"),
  ]);
  assert.match(stagePlan(deep, {}).errors["deep"]!, /container boundaries deep and the limit is 4/);
});

test("a container is memoized like any other node: an untouched one never runs its inside", () => {
  // The outer cache is what makes containment cheap, and it works because a container's whole subgraph is
  // part of its params — so an inner edit dirties it, and nothing else does.
  const inside = insideOneStage("rigid");
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(inside, ["g"], {}, "Box", "box"),
    stage.output({}, ["box"], "V", "o"),
  ]);
  // Instrumented through the PUBLIC observables — the referential identity of the output (a re-run
  // would return a fresh object) and `contentHashes`. It used to read `cache.get("box").hash`, which
  // stopped meaning anything when the memo became content-addressed: the cache is keyed by an input
  // hash now, not by node id, precisely so identical work in different places shares one entry.
  const cache = new Map<string, CachedNode>();
  const first = evaluateGraph(graph, STAGE_REGISTRY, {}, { cache });
  const again = evaluateGraph(graph, STAGE_REGISTRY, {}, { cache });
  assert.equal(
    again.outputs["box"]!.out,
    first.outputs["box"]!.out,
    "a memo hit reuses the same bundle",
  );

  // Edit ONE node inside, and the container is dirty — the hash is over the whole subgraph.
  const edited = structuredClone(graph);
  (edited.nodes["box"]!.inputs as { graph: { nodes: Record<string, GraphNode> } }).graph.nodes[
    "s"
  ]!.inputs = {
    solver: "soft",
  };
  const third = evaluateGraph(edited, STAGE_REGISTRY, {}, { cache });
  assert.notEqual(
    third.outputs["box"]!.out,
    first.outputs["box"]!.out,
    "an inner edit re-ran the container — its subgraph is part of what identifies it",
  );
});

test("a chooser can select between CONTAINERS — which is what 'which dynamics under which circumstances' is", () => {
  // The two features together, and the shape the ask actually describes: each alternative is a whole
  // subsystem behind one box, and a signal decides which subsystem the document runs.
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.expr({ code: '"detailed"', scope: "graph" }, ["g"], {}, "Regime", "regime"),
    stage.container(insideOneStage("rigid"), ["g"], {}, "Coarse", "coarse"),
    stage.container(
      [
        stage.inlet("In", "i"),
        stage.solver({ solver: "constraint" }, ["i"], {}, "Settle", "settle"),
        stage.solver({ solver: "soft" }, ["settle"], {}, "Deform", "deform"),
        stage.outlet(["deform"], "Out", "ot"),
      ],
      ["g"],
      {},
      "Detailed",
      "detailed",
    ),
    stage.choose(
      {
        cases: [
          { name: "coarse", node: "coarse" },
          { name: "detailed", node: "detailed" },
        ],
      },
      { signal: ["regime"] },
      "Regime",
      "pick",
    ),
    stage.output({}, ["pick"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.stages.map((s) => s.id),
    ["detailed/settle", "detailed/deform"],
  );
  assert.equal(plan.routing.find((r) => r.node === "pick")!.picked, "detailed");
  // The container the chooser passed over contributes NOTHING — not one of its inner stages.
  assert.ok(!plan.stages.some((s) => s.id.startsWith("coarse/")));
});

// ── THE FOLD: a temporal container ──────────────────────────────────────────────────────────────────

test("the container boundary's FOUR SIDES carry the same value — checked, and the check has teeth", () => {
  // The loop invariant. An iteration's outlet becomes the next iteration's inlet and, at termination, the
  // container's own output, so the four sides are four views of one value. `createStageRegistry` refuses
  // to build a registry in which they have drifted, which is why this passes at import time…
  assert.doesNotThrow(() => createStageRegistry());
  assert.deepEqual(LOOP_CONTROL_PORTS, { inlet: "time", outlet: "done", container: "plan" });

  const shape = (ports: readonly { id: string; type: string }[]): string[] =>
    ports.map((p) => p.type);
  const container = STAGE_REGISTRY.get("container")!;
  const inlet = STAGE_REGISTRY.get("inlet")!;
  const outlet = STAGE_REGISTRY.get("outlet")!;
  assert.deepEqual(shape(declared(container)), ["bundle", "signal"]);
  assert.deepEqual(shape(inlet.outputs.filter((p) => p.id !== "time")), ["bundle", "signal"]);
  assert.deepEqual(shape(declared(outlet).filter((p) => p.id !== "done")), ["bundle", "signal"]);
  assert.deepEqual(shape(container.outputs.filter((p) => p.id !== "plan")), ["bundle", "signal"]);

  // …and the MUST-FAIL CONTROL, because a symmetry check that cannot fail is a comment. Drop the signal
  // port from ONE side and the registry is refused, naming both sides and what each carries.
  const broken = createStageRegistry();
  broken.register({
    ...outlet,
    variadic: outlet.variadic!.filter((p) => p.id !== "signals"),
  });
  assert.throws(() => assertBoundarySymmetry(broken), /boundary is not symmetric/);
  assert.throws(() => assertBoundarySymmetry(broken), /the outlet's inputs/);
});

/** A fold that accumulates: `acc = acc + 1` each iteration, seeded from outside, read back out. */
function counterLoop(extra: { maxSteps?: number; dt?: number }, done?: GraphNode[]): GraphNode[] {
  return [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.expr({ code: "0", scope: "graph", name: "acc" }, ["g"], {}, "Seed", "seed"),
    stage.container(
      [
        stage.inlet("In", "i"),
        stage.expr(
          { code: 'get(signals, "acc", 0) + 1', scope: "graph", name: "acc" },
          ["i"],
          { signals: [] },
          "Step",
          "acc",
        ),
        ...(done ?? []),
        stage.outlet(["acc"], "Out", "ot", {
          signals: ["acc"],
          ...(done?.length ? { done: done[done.length - 1]!.id } : {}),
        }),
      ],
      ["g"],
      { signals: ["seed"], ...extra },
      "Loop",
      "loop",
    ),
    stage.output({}, ["loop"], "V", "o"),
  ];
}

/** Wire the inner code node's `signals` at the inlet — the feedback edge the helper cannot express. */
function closeFeedback(nodes: GraphNode[], containerId = "loop", inner = "acc"): GraphNode[] {
  const box = nodes.find((n) => n.id === containerId)!;
  const sub = (box.inputs as { graph: { nodes: Record<string, GraphNode> } }).graph;
  setWires(sub.nodes[inner]!, "signals", [{ node: "i", port: "signals" }]);
  return nodes;
}

test("a fold carries a value round the loop and hands out the LAST one, not the first", () => {
  // The whole shape in one graph: the container's `signals` input seeds iteration 0, the outlet's
  // `signals` become the next iteration's inlet, and at termination they leave through the container's
  // own `signals` output. Four sides, one value.
  const graph = stageGraph("s", closeFeedback(counterLoop({ maxSteps: 4 })));
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.loops.map((l) => [l.node, l.iterations, l.terminatedBy]),
    [["loop", 4, "maxSteps"]],
  );

  const { outputs } = evaluateGraph(routeGraph(graph, {}).graph, STAGE_REGISTRY, {});
  const out = outputs["loop"]!.signals as { name: string; value: unknown }[];
  assert.deepEqual(
    out,
    [{ name: "acc", value: 4 }],
    "four iterations of `acc + 1` from a seed of 0",
  );

  // And the SCENE flows through untouched — a fold is not a population change.
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["organ:heart"],
  );
});

test("max steps as CONFIG and as a `gte` from the clock into `done` are the same statement", () => {
  // The user-facing claim this design rests on: time is an ordinary value, so the convenience dial and
  // the expression that reimplements it must agree — on the count, on the folded value, and on the plan.
  const byConfig = stagePlan(stageGraph("s", closeFeedback(counterLoop({ maxSteps: 4 }))), {});

  const gate = stage.expr(
    // `step` is a 0-BASED index, so "four iterations" is the fourth one being index 3.
    { code: "signals.time.step >= params.n", scope: "graph", constants: { n: 3 }, name: "stop" },
    [],
    {},
    "Four steps",
    "gte",
  );
  setWires(gate, "signals", [{ node: "i", port: "time" }]);
  const byExpr = stagePlan(
    stageGraph("s", closeFeedback(counterLoop({ maxSteps: 32 }, [gate]))),
    {},
  );

  assert.deepEqual(byExpr.errors, {});
  assert.equal(
    byExpr.loops[0]!.iterations,
    byConfig.loops[0]!.iterations,
    "same number of iterations",
  );
  assert.equal(byExpr.loops[0]!.iterations, 4);
  // The two are NOT indistinguishable, and should not be: one met a condition, the other ran out of room.
  assert.equal(byConfig.loops[0]!.terminatedBy, "maxSteps");
  assert.equal(byExpr.loops[0]!.terminatedBy, "done");
});

test("a `done` that never fires hits its bound LOUDLY — it never reports a non-converged state as final", () => {
  const never = stage.expr(
    { code: "false", scope: "graph", name: "stop" },
    [],
    {},
    "Never",
    "never",
  );
  setWires(never, "signals", [{ node: "i", port: "time" }]);
  const graph = stageGraph("s", closeFeedback(counterLoop({ maxSteps: 5 }, [never])));
  const message = stagePlan(graph, {}).errors["loop"]!;
  assert.match(message, /ran its full 5 iteration\(s\) and its Done test never held/);

  // A `done` with NO ceiling is refused before a single iteration runs — that is the shape that hangs.
  const unbounded = stageGraph("s", closeFeedback(counterLoop({}, [never])));
  assert.match(
    stagePlan(unbounded, {}).errors["loop"]!,
    /wires a Done test but declares no `maxSteps`/,
  );

  // And a ceiling past the hard cap is refused rather than attempted.
  const huge = stageGraph("s", closeFeedback(counterLoop({ maxSteps: MAX_LOOP_STEPS + 1 })));
  assert.match(stagePlan(huge, {}).errors["loop"]!, new RegExp(`the ceiling is ${MAX_LOOP_STEPS}`));
});

test("NESTED folds at two rates multiply — which is what multi-rate integration is", () => {
  // A 3-step inner loop inside a 4-step outer one: the inner stage runs 12 times per world step, and its
  // clock's dt is the outer's divided again. Nobody kept a ratio in sync; it is the nesting.
  const inner = stage.container(
    [
      stage.inlet("In", "i"),
      stage.solver({ solver: "molecular" }, ["i"], {}, "Fast", "fast"),
      stage.outlet(["fast"], "Out", "io"),
    ],
    ["i"],
    { maxSteps: 3 },
    "Fast",
    "inner",
  );
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(
      [stage.inlet("In", "i"), inner, stage.outlet(["inner"], "Out", "ot")],
      ["g"],
      { maxSteps: 4, dt: 1 },
      "Slow",
      "outer",
    ),
    stage.output({}, ["outer"], "V", "o"),
  ]);
  const plan = stagePlan(graph, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.stages.map((s) => [s.id, s.substeps]),
    [["outer/inner/fast", 12]],
  );

  // Both loops are reported, with the dt each ran at: 1 s outer, 1/3 s inner.
  const loops = Object.fromEntries(
    plan.loops.map((l) => [l.node, { iterations: l.iterations, dt: l.dt }]),
  );
  assert.deepEqual(loops["outer"], { iterations: 4, dt: 1 });
  assert.deepEqual(loops["outer/inner"], { iterations: 3, dt: 1 / 3 });

  // An authored `substeps` is the ONE-STAGE form of the same thing, so it COMPOSES rather than competing.
  const sugar = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(
      [
        stage.inlet("In", "i"),
        stage.solver({ solver: "molecular", substeps: 2 }, ["i"], {}, "Fast", "fast"),
        stage.outlet(["fast"], "Out", "ot"),
      ],
      ["g"],
      { maxSteps: 3 },
      "Loop",
      "box",
    ),
    stage.output({}, ["box"], "V", "o"),
  ]);
  assert.deepEqual(
    stagePlan(sugar, {}).stages.map((s) => s.substeps),
    [6],
  );
});

test("nesting cannot multiply its way past the loop budget — the fuel is SHARED, and naming who spent it", () => {
  // The per-container ceiling is not the binding bound: four levels of a thousand steps is a trillion
  // evaluations with every level individually legal. One tank for the whole evaluation is what holds.
  let inside: GraphNode[] = [
    stage.inlet("In", "i"),
    stage.solver({ solver: "rigid" }, ["i"], {}, "S", "s"),
    stage.outlet(["s"], "Out", "ot"),
  ];
  for (let i = 0; i < 3; i++) {
    inside = [
      stage.inlet("In", "i"),
      stage.container(inside, ["i"], { maxSteps: 64 }, `L${i}`, "nested"),
      stage.outlet(["nested"], "Out", "ot"),
    ];
  }
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(inside, ["g"], { maxSteps: 64 }, "Deep", "deep"),
    stage.output({}, ["deep"], "V", "o"),
  ]);
  assert.match(
    stagePlan(graph, {}).errors["deep"]!,
    new RegExp(`exhausted the ${MAX_LOOP_ITERATIONS}-iteration budget`),
  );
});

test("the clock is ABSOLUTE and composes through a wall — a nested fold does not restart time", () => {
  // Time as an ordinary value only pays off if it means the same thing on both sides of a boundary.
  // Inner iteration 0 of outer iteration 2 sits at 2·dt_outer, not at 0.
  const seen: number[] = [];
  const probe = stage.expr(
    { code: "signals.time.time", scope: "graph", name: "t" },
    [],
    {},
    "Clock",
    "probe",
  );
  setWires(probe, "signals", [{ node: "i", port: "time" }]);
  const inner = stage.container(
    [stage.inlet("In", "i"), probe, stage.outlet(["i"], "Out", "io", { signals: ["probe"] })],
    ["i"],
    { maxSteps: 2 },
    "Inner",
    "inner",
  );
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(
      [stage.inlet("In", "i"), inner, stage.outlet(["inner"], "Out", "ot", { signals: [] })],
      ["g"],
      { maxSteps: 3, dt: 1 },
      "Outer",
      "outer",
    ),
    stage.output({}, ["outer"], "V", "o"),
  ]);
  setWires((graph.nodes["outer"]!.inputs as { graph: { nodes: Record<string, GraphNode> } }).graph.nodes[
    "ot"
  ]!, "signals", [{ node: "inner", port: "signals" }]);

  const { outputs, errors } = evaluateGraph(graph, STAGE_REGISTRY, {});
  assert.deepEqual(errors, {});
  const out = outputs["outer"]!.signals as { name: string; value: number }[];
  seen.push(out[0]!.value);
  // The last thing observed is the inner loop's LAST iteration inside the outer loop's LAST iteration:
  // outer step 2 at dt 1 ⇒ t = 2, plus inner step 1 at dt ½ ⇒ t = 2.5.
  assert.deepEqual(seen, [2.5]);
});

test("a container with no `maxSteps` is EXACTLY what it always was — one pass, `done` not consulted", () => {
  // The fold is the same node type, so the non-temporal reading has to survive untouched or every graph
  // ever authored changed meaning. It also refuses the two half-stated shapes rather than ignoring them.
  const plain = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(insideOneStage("rigid"), ["g"], {}, "Box", "box"),
    stage.output({}, ["box"], "V", "o"),
  ]);
  const plan = stagePlan(plain, {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(plan.loops, [], "a container that runs once records no loop run");
  assert.deepEqual(
    plan.stages.map((s) => [s.id, s.substeps]),
    [["box/s", undefined]],
  );

  const dtOnly = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(insideOneStage("rigid"), ["g"], { dt: 0.5 }, "Box", "box"),
    stage.output({}, ["box"], "V", "o"),
  ]);
  assert.match(stagePlan(dtOnly, {}).errors["box"]!, /declares a `dt` but no `maxSteps`/);
});

test("a fold's `done` must be a decision, from exactly one place", () => {
  const notBoolean = stage.expr(
    { code: "1", scope: "graph", name: "stop" },
    [],
    {},
    "Number",
    "num",
  );
  setWires(notBoolean, "signals", [{ node: "i", port: "time" }]);
  assert.match(
    stagePlan(stageGraph("s", closeFeedback(counterLoop({ maxSteps: 3 }, [notBoolean]))), {})
      .errors["loop"]!,
    /its Done test produced a number and a loop stops or it does not/,
  );

});

test("a fold does not accumulate governance — a stage governs a member once, however many times it ran", () => {
  // The value going round the loop is state; "which stages govern this" is a property of the graph. A
  // four-step loop that stamped its solver four times would put the loop's step count into every output
  // tap and into every expression that reads `member.governedBy`.
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(insideOneStage("soft"), ["g"], { maxSteps: 4 }, "Loop", "loop"),
    stage.output({}, ["loop"], "V", "o"),
  ]);
  const { outputs, errors } = evaluateGraph(graph, STAGE_REGISTRY, {});
  assert.deepEqual(errors, {});
  const members = (outputs["loop"]!.out as { members: ResolvedMember[] }).members;
  assert.deepEqual(members[0]!.governedBy, [{ solver: "soft", stage: "loop/s" }]);
  assert.deepEqual(
    stagePlan(graph, {}).stages.map((s) => [s.id, s.substeps]),
    [["loop/s", 4]],
  );
});

test("a fold is memoized like any other container — and its loop params are part of what dirties it", () => {
  const graph = stageGraph("s", [
    stage.group({ members: [heart()] }, [], "Body", "g"),
    stage.container(insideOneStage("rigid"), ["g"], { maxSteps: 3 }, "Loop", "loop"),
    stage.output({}, ["loop"], "V", "o"),
  ]);
  const cache = new Map<string, CachedNode>();
  const first = evaluateGraph(graph, STAGE_REGISTRY, {}, { cache });
  const again = evaluateGraph(graph, STAGE_REGISTRY, {}, { cache });
  assert.equal(
    again.outputs["loop"]!.out,
    first.outputs["loop"]!.out,
    "an untouched fold never re-runs",
  );

  const edited = structuredClone(graph);
  (edited.nodes["loop"]!.inputs as { maxSteps: number }).maxSteps = 5;
  const third = evaluateGraph(edited, STAGE_REGISTRY, {}, { cache });
  assert.notEqual(
    third.outputs["loop"]!.out,
    first.outputs["loop"]!.out,
    "changing the step count dirties the container",
  );
  assert.deepEqual(
    stagePlan(edited, {}).stages.map((s) => s.substeps),
    [5],
  );
});

// ── THE MEDIA LADDER: a fourth vocabulary, and the island it deliberately is ─────────────────────────
//
// A media document was the first subject that arrived with a genuine multi-rung structure and NO dynamics
// at all, so these tests are as much about what the ladder refuses as about what it orders. The rungs are
// not a containment hierarchy (a composition holding tracks holding clips is a POPULATION, and walking it
// is `expand`); they are what an operation at each rung is written over. And the ladder joins nothing, so
// none of the comparability the electronic→physical continuation bought is allowed to leak into it.

/** A clip: one placed piece of content, described as its placement and as its samples. */
function shot(id: string, samples: number): BundleMember {
  return {
    id,
    name: id,
    layer: "media:clip",
    representations: [
      { level: "frame", kind: "raster", asset: `media:${id}`, cost: samples },
      { level: "shot", kind: "state", cost: 1 },
    ],
  };
}

test("the media ladder orders its own rungs and is comparable to nothing else", () => {
  assert.deepEqual([...MEDIA_SCALES], ["composition", "sequence", "shot", "frame"]);
  for (const r of MEDIA_SCALES) assert.equal(ladderNameOf(r), "media");

  // Coarsest → finest, and every pair of its own rungs is comparable.
  const ranks = MEDIA_SCALES.map((r) => indexOfScale(r));
  assert.deepEqual(
    ranks,
    [...ranks].sort((a, b) => a - b),
  );
  assert.ok(
    new Set(ranks).size === ranks.length,
    "the rungs must be distinct positions, not aliases",
  );
  for (const a of MEDIA_SCALES)
    for (const b of MEDIA_SCALES) assert.ok(sameLadder(a, b), `${a} ~ ${b}`);

  // MUST-FAIL CONTROL. If any of these started passing, "media" would have stopped being a vocabulary and
  // become four more rows of one meaningless global ordering.
  for (const other of [
    "organ",
    "molecular",
    "quantum",
    "firm",
    "nation",
    "board",
    "die",
    "device",
  ]) {
    for (const mine of MEDIA_SCALES) {
      assert.equal(sameLadder(mine, other), false, `${mine} must not be comparable to ${other}`);
      assert.deepEqual(commonChains(mine, other), [], `${mine}/${other} lie on no shared chain`);
    }
  }
});

test("the media ladder is an ISLAND — the electronic join buys it nothing", () => {
  // The join that DOES exist still works, and still does not become transitive.
  assert.ok(sameLadder("device", "molecular"));
  assert.ok(commonChain(["device", "molecular"]));
  assert.equal(
    commonChain(["organ", "device"]),
    null,
    "comparability is a chain, never reachability",
  );

  // …and no chain anywhere in the system mixes a media rung with a non-media one. This is the property a
  // future `continues: { ladder: "media", … }` would break, stated so that adding one has to face it.
  const media = new Set<string>(MEDIA_SCALES);
  for (const name of ["physical", "economic", "electronic", "media"]) {
    const chain = ladderChain(name)!;
    assert.ok(chain, `${name} is a ladder`);
    const inMedia = chain.filter((r) => media.has(r)).length;
    assert.ok(
      inMedia === 0 || inMedia === chain.length,
      `the ${name} chain mixes media rungs with others: ${chain.join(" → ")}`,
    );
  }
  assert.deepEqual([...ladderChain("media")!], [...MEDIA_SCALES], "media continues into nothing");
});

test("`raster` is a first-class kind, distinguishable from every other, not a string that passes", () => {
  assert.ok(REPR_KINDS.includes("raster"));
  // A producer authoring one is accepted; a kind that merely looks plausible is a NAMED error listing the
  // real ones — the control that stops "raster2d" or "pixels" from quietly becoming a second spelling.
  const good = stage.produce(
    {
      prefix: "page",
      code: "[{ key: 'p1', representations: [{ level: 'frame', kind: 'raster', cost: 2073600 }] }]",
    },
    {},
    "Pages",
    "p",
  );
  const plan = stagePlan(stageGraph("s", [good, stage.output({}, ["p"], "V", "o")]), {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(plan.outputs[0]!.members[0]!.representation, {
    level: "frame",
    kind: "raster",
    cost: 2073600,
  });

  const bogus = stage.produce(
    {
      prefix: "page",
      code: "[{ key: 'p1', representations: [{ level: 'frame', kind: 'pixels' }] }]",
    },
    {},
    "Pages",
    "p",
  );
  const err =
    stagePlan(stageGraph("s", [bogus, stage.output({}, ["p"], "V", "o")]), {}).errors["p"] ?? "";
  assert.match(err, /"pixels" is not a representation kind/);
  assert.match(err, /raster/, "the message must list the kind that WAS meant");
});

test("a media member routes 1:1 between its placement and its samples, and a budget demotes the rest", () => {
  // The claim the whole media mapping rests on: a clip described as a schedule and the same clip described
  // as pixels are ONE thing described twice, so switching between them is a wire and not a rebuild.
  const g = stage.group(
    { members: [shot("clip:a", 800), shot("clip:b", 800)] },
    [],
    "Timeline",
    "g",
  );
  const schedule = stage.resolution(
    { level: "shot", policy: "at-most" },
    ["g"],
    "Schedule",
    "sched",
  );
  const out = stage.output({ role: "viewport" }, ["sched"], "Viewport", "o");
  const cheap = stagePlan(stageGraph("s", [g, schedule, out]), {});
  assert.deepEqual(cheap.errors, {});
  assert.deepEqual(
    cheap.outputs[0]!.members.map(
      (m) => `${m.id}·${m.representation.level}·${m.representation.kind}`,
    ),
    ["clip:a·shot·state", "clip:b·shot·state"],
  );

  // Route to `frame` with room for ONE of them: the first is sampled, the second falls back to its
  // placement. That is what a proxy is on this substrate — a budget, reported per member, not a rung.
  const render = stage.resolution(
    { level: "frame", policy: "at-most", budget: 1000 },
    ["g"],
    "Render",
    "rend",
  );
  const plan = stagePlan(stageGraph("s", [g, render, stage.output({}, ["rend"], "V", "o2")]), {});
  assert.deepEqual(plan.errors, {});
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => `${m.id}·${m.representation.level}`),
    ["clip:a·frame", "clip:b·shot"],
  );

  // MUST-FAIL CONTROL: the same members asked for a rung on somebody else's ladder. No asset fixes this,
  // and the message has to say so rather than reading as missing data.
  const wrong = stage.resolution({ level: "tissue", policy: "at-most" }, ["g"], "Tissue", "bad");
  const err =
    stagePlan(stageGraph("s", [g, wrong, stage.output({}, ["bad"], "V", "o3")]), {}).errors[
      "bad"
    ] ?? "";
  assert.match(err, /LADDER MISMATCH/);
  assert.match(err, /described only on the media ladder/);
});

// ────────────────────────────────────────────────────────────────────────────────────────────────────
// `structure`: objects read out of a NOTATION, and the typed particle population they carry
//
// The reader below is a TOY — six lines, one notation, no chemistry — and that is deliberate: what these
// assert is the SUBSTRATE's contract with a reader (who supplies it, what it may declare, what happens
// when it is missing), not whether any particular reader is right about anything. The real reader is
// exercised against real molecules, through the real parser, in `../chem/chem-stage-graph.test.ts`.
// ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A notation: `name@x,y,z` per line. Enough to be a parse, small enough to be obviously not the point. */
const dots: StructureReader = (text, params) => {
  const rows = text.split(";").filter((r) => r.trim().length > 0);
  const particles = rows.map((row) => {
    const [name, at] = row.split("@");
    const [x, y, z] = (at ?? "0,0,0").split(",").map(Number);
    return {
      id: name!.trim(),
      type: String(params.species ?? "dot"),
      state: { position: [x ?? 0, y ?? 0, z ?? 0] as [number, number, number] },
    };
  });
  return {
    members: [
      {
        id: String(params.id ?? "cloud"),
        representations: [
          {
            level: "molecular",
            kind: "particles",
            cost: particles.length,
            particles: { particles, links: [] },
          },
        ],
      },
    ],
    signal: { count: particles.length },
  };
};

/** The graph the tests below vary: a text param node, a structure node reading it, and a tap. */
function dotGraph(text: string, params: Record<string, string> = {}): GraphNode[] {
  const src = stage.expr(
    { scope: "graph", name: "text", code: "params.text", constants: { text } },
    [],
    {},
    "Text",
    "src",
  );
  const parse = stage.structure(
    { notation: "dots", from: "text", name: "read", constants: params },
    { signals: ["src"] },
    "Parse",
    "parse",
  );
  return [src, parse, stage.output({ role: "viewport" }, ["parse"], "Out", "o")];
}

test("a structure node parses the text ON ITS WIRE, so editing the param changes what leaves the document", () => {
  const readers = { dots };
  const nodes = dotGraph("a@0,0,0;b@1,0,0");
  const plan = stagePlan(stageGraph("s", nodes), { readers });
  assert.deepEqual(plan.errors, {});
  const rep = plan.outputs[0]!.members[0]!.representation;
  assert.equal(rep.particles!.particles.length, 2);
  assert.deepEqual(
    rep.particles!.particles.map((p) => p.id),
    ["a", "b"],
  );

  // ONE param edit, nothing rebuilt: the population downstream follows the text.
  const edited = stageGraph("s", dotGraph("a@0,0,0;b@1,0,0;c@2,0,0;d@3,0,0"));
  const after = stagePlan(edited, { readers });
  assert.deepEqual(after.errors, {});
  assert.equal(after.outputs[0]!.members[0]!.representation.particles!.particles.length, 4);

  // The reader's own derivation reaches downstream expressions as an ordinary signal.
  const { outputs } = evaluateGraph(edited, STAGE_REGISTRY, { readers });
  assert.deepEqual(outputs.parse!.value, { name: "read", value: { count: 4 } });
});

test("a notation with no reader is a named error, and NOT an empty bundle", () => {
  // The failure mode this refuses: a document that quietly compiles to nothing, which is indistinguishable
  // from a document whose subject genuinely has no parts.
  const plan = stagePlan(stageGraph("s", dotGraph("a@0,0,0")), {});
  assert.match(plan.errors.parse ?? "", /no reader for it/);
  assert.match(plan.errors.parse ?? "", /"dots"/);
  assert.equal(plan.outputs[0]!.members.length, 0);

  // …and it says what it DOES have, so a caller that passed the wrong domain's readers can see that.
  const wrong = stagePlan(stageGraph("s", dotGraph("a@0,0,0")), { readers: { other: dots } });
  assert.match(wrong.errors.parse ?? "", /it has: other/);

  // MUST-FAIL CONTROL — the same graph with the reader compiles clean.
  assert.deepEqual(
    stagePlan(stageGraph("s", dotGraph("a@0,0,0")), { readers: { dots } }).errors,
    {},
  );
});

test("a structure node says where its text comes from exactly once", () => {
  const both = stage.structure(
    { notation: "dots", from: "text", text: "a@0,0,0" },
    {},
    "Both",
    "parse",
  );
  assert.match(
    stagePlan(stageGraph("s", [both]), { readers: { dots } }).errors.parse ?? "",
    /carries its own `text` AND reads the signal/,
  );
  const neither = stage.structure({ notation: "dots" }, {}, "Neither", "parse");
  assert.match(
    stagePlan(stageGraph("s", [neither]), { readers: { dots } }).errors.parse ?? "",
    /neither a `text` of its own nor a `from`/,
  );
  // A signal that is not text is refused rather than stringified — a node that printed a number and parsed
  // the result would read whatever `1e21` happens to look like.
  const number = [
    stage.expr({ scope: "graph", name: "text", code: "1" }, [], {}, "N", "src"),
    stage.structure({ notation: "dots", from: "text" }, { signals: ["src"] }, "Parse", "parse"),
  ];
  assert.match(
    stagePlan(stageGraph("s", number), { readers: { dots } }).errors.parse ?? "",
    /is a number and a notation is TEXT/,
  );
});

test("a constructed population is checked where it is cheap to see, not where it is expensive to diagnose", () => {
  const bad = (particles: unknown[], links: unknown[] = []): string => {
    const reader: StructureReader = () => ({
      members: [
        {
          id: "m",
          representations: [
            { level: "molecular", kind: "atoms", particles: { particles, links } as never },
          ],
        },
      ],
      signal: null,
    });
    const nodes = [
      stage.structure({ notation: "n", text: "x" }, {}, "Parse", "parse"),
      stage.output({}, ["parse"], "Out", "o"),
    ];
    // The population is authored through an `expand` program, which is the path a reader's output has to
    // survive too — both go through the same reader.
    return stagePlan(stageGraph("s", nodes), { readers: { n: reader } }).errors.parse ?? "";
  };
  assert.match(bad([]), /a particle graph with no particles/);
  assert.match(bad([{ id: "a", type: "x", state: {} }]), /no 3-component `state.position`/);
  assert.match(bad([{ id: "a", type: "", state: { position: [0, 0, 0] } }]), /has no `type`/);
  assert.match(
    bad([
      { id: "a", type: "x", state: { position: [0, 0, 0] } },
      { id: "a", type: "x", state: { position: [1, 0, 0] } },
    ]),
    /appears twice/,
  );
  assert.match(
    bad([{ id: "a", type: "x", state: { position: [0, 0, 0] } }], [{ a: 0, b: 4 }]),
    /and this population has 1 particles/,
  );
  assert.match(
    bad([{ id: "a", type: "x", state: { position: [0, 0, 0] } }], [{ a: 0, b: 0 }]),
    /joins particle 0 to itself/,
  );
});

test("only a kind that IS a population may carry one", () => {
  // A mesh generated FROM particles and a volume sampled AT them are different quantities. Hanging the
  // points off either would claim the mesh is the particles, and every consumer reading `particles` off an
  // active representation would then be reading a description that is not one.
  const reader: StructureReader = () => ({
    members: [
      {
        id: "m",
        representations: [
          {
            level: "molecular",
            kind: "mesh",
            particles: {
              particles: [{ id: "a", type: "x", state: { position: [0, 0, 0] } }],
              links: [],
            },
          },
        ],
      },
    ],
    signal: null,
  });
  const nodes = [
    stage.structure({ notation: "n", text: "x" }, {}, "Parse", "parse"),
    stage.output({}, ["parse"], "O", "o"),
  ];
  assert.match(
    stagePlan(stageGraph("s", nodes), { readers: { n: reader } }).errors.parse ?? "",
    /a "mesh" description carries a particle population/,
  );

  // MUST-FAIL CONTROL — the two kinds that ARE a population accept one.
  for (const kind of ["atoms", "particles"] as const) {
    const ok: StructureReader = () => ({
      members: [
        {
          id: "m",
          representations: [
            {
              level: "molecular",
              kind,
              particles: {
                particles: [{ id: "a", type: "x", state: { position: [0, 0, 0] } }],
                links: [],
              },
            },
          ],
        },
      ],
      signal: null,
    });
    assert.deepEqual(stagePlan(stageGraph("s", nodes), { readers: { n: ok } }).errors, {}, kind);
  }
});

test("a reader that declares nothing is a failed read, not an empty subject", () => {
  const empty: StructureReader = () => ({ members: [], signal: null });
  const nodes = [stage.structure({ notation: "n", text: "x" }, {}, "Parse", "parse")];
  assert.match(
    stagePlan(stageGraph("s", nodes), { readers: { n: empty } }).errors.parse ?? "",
    /declared no objects/,
  );
  // A reader that throws is reported ON THE NODE, with its own message — the notation's own diagnostic is
  // the useful one and must not be swallowed.
  const angry: StructureReader = () => {
    throw new Error("that ring closure is unfinished");
  };
  assert.match(
    stagePlan(stageGraph("s", nodes), { readers: { n: angry } }).errors.parse ?? "",
    /that ring closure is unfinished/,
  );
});

// ── The MECHANICAL ladder, and its join into the physical one ────────────────────────────────────────

test("a CAD document has rungs of its own rather than borrowing biology's", () => {
  // The physical ladder is biology-shaped: `organism`, `organ`, `tissue`. A gearbox does technically fit
  // "the whole body / assembly as a single articulated object", and an author should still not have to
  // describe it as an organism to say which rung it is at. A vocabulary that only reads correctly if you
  // translate it is not a shared vocabulary.
  assert.deepEqual([...MECHANICAL_SCALES], ["machine", "assembly", "part", "feature"]);
  assert.ok(LADDER_NAMES.includes("mechanical"));
  for (const rung of MECHANICAL_SCALES) assert.ok(SCALE_LEVELS.includes(rung));
});

test("the mechanical ladder JOINS the physical one at the continuum, not at the lattice", () => {
  // Below a modelled feature there is no manufacturing left, only material — and a part's stress,
  // fatigue and thermal expansion are all continuum questions, which the physical ladder calls `tissue`.
  assert.ok(
    sameLadder("part", "tissue"),
    "a part must be comparable with the material it is cut from",
  );
  assert.ok(
    sameLadder("machine", "molecular"),
    "the join must carry all the way down the physical ladder",
  );

  // The join contract: the joining ladder's FINEST own rung sits exactly one step coarser than the rung
  // it continues at. Off by one here silently reorders every route that crosses the seam.
  assert.equal(indexOfScale("tissue") - indexOfScale("feature"), 1);
  // Coarse-to-fine ordering survives the seam in both directions.
  assert.ok(indexOfScale("machine") < indexOfScale("part"));
  assert.ok(indexOfScale("part") < indexOfScale("feature"));
  assert.ok(indexOfScale("feature") < indexOfScale("tissue"));
  assert.ok(indexOfScale("tissue") < indexOfScale("molecular"));
});

test("joining did not make the mechanical ladder comparable with an unrelated one", () => {
  // The control. A join is a claim about ONE pair of ladders; it must not quietly make everything
  // comparable with everything, which is exactly what a global rank would do if the guard were dropped.
  assert.equal(sameLadder("part", "firm"), false, "a part is not coarser or finer than a firm");
  assert.equal(sameLadder("assembly", "nation"), false);
  assert.equal(sameLadder("machine", "shot"), false, "media joins nothing, deliberately");
  // ...while the electronic join, which predates this one, is unaffected.
  assert.ok(sameLadder("board", "molecular"), "the existing electronic join regressed");
});

// ── materialize: the node that changes a member's KIND ───────────────────────────────────────────────
//
// Every other bundle node either selects among descriptions a member already declares, changes the
// member population, or authors members from nothing. This is the only one that produces a description
// that did not exist — which is what "turn this exact b-rep into triangles" actually is, and what the
// graph could not say until now.

test("materialize DERIVES a description that did not exist, and the originals survive it", () => {
  const g = stage.group({ features: ["part-a"] }, [], "Bodies", "g");
  const m = stage.materialize({ kind: "mesh" }, ["g"], "Materialize mesh", "m");
  const out = stage.output({ role: "viewport" }, ["g"], "Viewport", "o", { materialized: ["m"] });
  const plan = stagePlan(stageGraph("s", [g, m, out]), { features: catalogue });

  assert.deepEqual(plan.errors, {});
  const tap = plan.outputs[0]!;

  // The abstract list still says what the thing IS — an exact b-rep. That is the half a viewport handed
  // only triangles can no longer answer.
  assert.equal(tap.members[0]!.representation.kind, "brep");

  // The materialized list says what the surface eats, and records where it came from.
  const got = tap.materialized![0]!.representation;
  assert.equal(got.kind, "mesh");
  assert.equal(got.level, "organ", "materializing does not re-rung unless asked to");
  assert.equal(got.derived!.via, "tessellate", "the canonical route to `mesh`");
  assert.equal(got.derived!.from.kind, "brep");
  assert.equal(got.derived!.from.feature, "part-a", "the source is carried whole, not summarised");
});

test("a member already described in the target kind is REUSED — deriving a mesh from a mesh is a no-op", () => {
  const g = stage.group({ features: ["part-b"] }, [], "Bodies", "g"); // part-b is already a mesh
  const m = stage.materialize({ kind: "mesh" }, ["g"], "Materialize", "m");
  const out = stage.output({}, ["g"], "Viewport", "o", { materialized: ["m"] });
  const plan = stagePlan(stageGraph("s", [g, m, out]), { features: catalogue });

  const got = plan.outputs[0]!.materialized![0]!.representation;
  assert.equal(got.kind, "mesh");
  assert.equal(
    got.derived,
    undefined,
    "reuse must route to the existing description, not derive a new one",
  );
  assert.equal(got.feature, "part-b", "…and it is still the document's own feature");
});

test("`force` re-derives anyway — which is what re-tessellating at a finer deflection means", () => {
  const g = stage.group({ features: ["part-b"] }, [], "Bodies", "g");
  const m = stage.materialize(
    { kind: "mesh", existing: "force", options: { deflection: 0.01 } },
    ["g"],
    "Re-tessellate",
    "m",
  );
  const out = stage.output({}, ["g"], "Viewport", "o", { materialized: ["m"] });
  const plan = stagePlan(stageGraph("s", [g, m, out]), { features: catalogue });

  const got = plan.outputs[0]!.materialized![0]!.representation;
  assert.equal(got.derived!.via, "tessellate");
  assert.deepEqual(got.derived!.params, { deflection: 0.01 });
  assert.equal(got.derived!.from.kind, "mesh", "a mesh CAN be the source of a finer mesh");
});

test("an output tap's materialized list is ABSENT when unwired, never an empty one", () => {
  const g = stage.group({ features: ["part-a"] }, [], "Bodies", "g");
  const out = stage.output({ role: "viewport" }, ["g"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, out]), { features: catalogue });

  // Absent means "this tap never asked to be materialized" — the state every domain but 3D is in.
  // Empty would mean "a materialize node produced nothing", which is a fault. Collapsing the two would
  // make a real fault indistinguishable from the ordinary case.
  assert.equal(plan.outputs[0]!.materialized, undefined);
  assert.equal(plan.outputs[0]!.members.length, 1);
});

test("a RESTRICTED materialize makes the two lists differ in length — the reason they are two lists", () => {
  const g = stage.group({ features: ["part-a", "part-b"] }, [], "Bodies", "g");
  // Only part-a is materialized; part-b is not this node's business.
  const m = stage.materialize({ kind: "mesh", members: ["part-a"] }, ["g"], "Materialize", "m");
  const out = stage.output({}, ["g"], "Viewport", "o", { materialized: ["m"] });
  const plan = stagePlan(stageGraph("s", [g, m, out]), { features: catalogue });

  const tap = plan.outputs[0]!;
  assert.equal(tap.members.length, 2, "the scene still contains both");
  // part-b flows past untouched (it is already a mesh and was not selected); part-a is derived.
  const byId = new Map(tap.materialized!.map((x) => [x.id, x.representation]));
  assert.equal(byId.get("part-a")!.derived!.via, "tessellate");
  assert.equal(
    byId.get("part-b")!.derived,
    undefined,
    "an unselected member is not an error and not derived",
  );
});

test("a target kind with no canonical route and no `via` is a NAMED error, not a silent pass-through", () => {
  const g = stage.group({ features: ["part-a"] }, [], "Bodies", "g");
  // `atoms` has no default transform — you cannot tessellate your way to a molecule.
  const m = stage.materialize({ kind: "atoms" }, ["g"], "Materialize", "m");
  const out = stage.output({}, ["g"], "Viewport", "o", { materialized: ["m"] });
  const plan = stagePlan(stageGraph("s", [g, m, out]), { features: catalogue });

  const err = plan.errors["m"];
  assert.ok(err, "the failure must reach the plan's errors, never be swallowed");
  assert.match(err!, /no transform is registered as the canonical route/);
  assert.match(err!, /"atoms"/);
});

test("an explicit `via` overrides the canonical route — a kind does not determine the route to it", () => {
  const g = stage.group({ members: [aorta()] }, [], "Vessels", "g");
  const r = stage.resolution({ level: "organ" }, ["g"], "Organ scale", "r");
  // A mesh from a centerline is INFLATION, not tessellation. Same target kind, different operation.
  const m = stage.materialize({ kind: "mesh", via: "inflate" }, ["r"], "Inflate", "m");
  const out = stage.output({}, ["r"], "Viewport", "o", { materialized: ["m"] });
  const plan = stagePlan(stageGraph("s", [g, r, m, out]), { features: catalogue });

  const got = plan.outputs[0]!.materialized![0]!.representation;
  assert.equal(got.kind, "mesh");
  assert.equal(got.derived!.via, "inflate");
  assert.equal(got.derived!.from.kind, "medial");
  assert.equal(
    got.derived!.from.asset,
    "adan:aorta",
    "provenance survives so the export can cite it",
  );
});

test("a materialize node's budget rides the derived representation's own cost", () => {
  const g = stage.group({ features: ["part-a"] }, [], "Bodies", "g");
  const m = stage.materialize({ kind: "mesh", budget: 50_000 }, ["g"], "Materialize", "m");
  const out = stage.output({}, ["g"], "Viewport", "o", { materialized: ["m"] });
  const plan = stagePlan(stageGraph("s", [g, m, out]), { features: catalogue });

  // Carried as `cost` rather than a bespoke field, so the SAME ceiling machinery a resolution node
  // applies works downstream, and a consumer can refuse the work before paying for it.
  assert.equal(plan.outputs[0]!.materialized![0]!.representation.cost, 50_000);
});

test("GATING a materialize node leaves the exact description flowing, it does not empty the scene", () => {
  const graph = stageGraph("s", [
    stage.group({ features: ["part-a"] }, [], "Bodies", "g"),
    stage.materialize({ kind: "mesh" }, ["g"], "Materialize", "m"),
    stage.output({}, ["g"], "Viewport", "o", { materialized: ["m"] }),
  ]);

  // Gating is what a router/choose decision does to a branch — it is the mechanism STAGE_BYPASS serves,
  // and it is distinct from an author's own `disabled` flag (which `evaluateGraph` resolves to nothing).
  const gated = applyGating(graph, new Set(["m"]));
  assert.deepEqual(
    wiresInto(gated.nodes["o"]!, "materialized"),
    [{ node: "g", port: "out" }],
    "the tap must be re-pointed at what the materialize node was reading",
  );

  // The honest end state: "I have b-reps and no mesh" — legible and fixable. An empty tap would read as
  // an empty document, which is exactly the failure the bypass entry exists to prevent.
  const plan = stagePlan(gated, { features: catalogue });
  const got = plan.outputs[0]!.materialized;
  assert.equal(got!.length, 1, "the scene flows past the gated node, it does not vanish");
  assert.equal(got![0]!.representation.kind, "brep");
  assert.equal(got![0]!.representation.derived, undefined);
});

test("a stage's authored METHOD reaches the plan, and absence stays absent", () => {
  // `SolverParams.method` is the ALGORITHM ask — the sister of `protocol`, and the enforcement half of
  // "3D solving is the baseline and a 2D closed form must earn its use". The plan compiler's only job
  // here is to CARRY it: the refusal lives on the solver seam (`laneMethodFor`), in the one function
  // both drivers dispatch through, so that a check cannot be skipped by whichever driver did not read
  // the document.
  const g = stage.group({ members: [heart()] }, [], "Body", "g");
  const asked = stage.solver(
    { solver: "em", method: "Hammerstad-Jensen microstrip closed form", protocol: "solve" },
    ["g"],
    {},
    undefined,
    "s1",
  );
  const silent = stage.solver({ solver: "em" }, ["s1"], {}, undefined, "s2");
  const out = stage.output({ role: "viewport" }, ["s2"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, asked, silent, out]), {});

  assert.equal(plan.stages[0]!.method, "Hammerstad-Jensen microstrip closed form");
  assert.equal(plan.stages[0]!.protocol, "solve");
  // ABSENT MEANS "whichever method this family's lane runs", and it must stay ABSENT rather than
  // becoming an empty string a consumer would then have to special-case.
  assert.equal("method" in plan.stages[1]!, false);
});
