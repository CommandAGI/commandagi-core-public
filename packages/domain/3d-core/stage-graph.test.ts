// THE 3D HALF of the stage graph: how a `ThreeDDocument` describes its features, and what graph a
// document with no authored routing implies.
//
// The substrate's own behaviour — bundles, ladders, routing, the fold, the plan compiler — is tested in
// `@commandagi/document/stage`. What is asserted here is only what names this document format: the
// feature → representation-kind reading, and the single derivation of the flat `DynamicsSpec`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { stage, stageGraph, stagePlan } from "@commandagi/document/stage";
import { wiresInto } from "@commandagi/document/graph";
import type { ScaleLevel, SolverStage, StagePlan } from "@commandagi/document/stage";
import { defaultActivation } from "./phase.js";
import { CONTINUUM_FAMILIES } from "./dynamics.js";
import type { ThreeDDocument } from "./types";
import {
  defaultStageGraph,
  documentStageCtx,
  documentStagePlan,
  featureReader,
} from "./stage-graph";

function doc(
  features: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): ThreeDDocument {
  return {
    id: "d",
    name: "t",
    units: "mm",
    planes: {},
    features,
    order: Object.keys(features),
    parameters: {},
    bodyMeta: {},
    ...extra,
  } as unknown as ThreeDDocument;
}

test("a feature reader describes each feature type as the thing it actually is", () => {
  // The pairing that matters, and the reason it cannot live in the substrate: two features of the same
  // document are described by DIFFERENT representation kinds, read off a `type` only this format has.
  // A ball-and-stick molecule is `atoms`, a scan is a `volume`, an extrude is exact surfaces.
  const read = featureReader(
    doc({
      solid1: { id: "solid1", name: "block", type: "extrude" },
      mesh1: { id: "mesh1", name: "flag", type: "meshBody" },
      mol1: { id: "mol1", name: "caffeine", type: "molecule" },
      scan1: { id: "scan1", name: "ct", type: "volume" },
      tree1: { id: "tree1", name: "vessels", type: "graph" },
      cloud1: { id: "cloud1", name: "splat", type: "gaussianSplat" },
    }),
  );
  const kindOf = (id: string): string | undefined => read(id)?.representations[0]?.kind;
  assert.equal(kindOf("solid1"), "brep");
  assert.equal(kindOf("mesh1"), "mesh");
  assert.equal(kindOf("mol1"), "atoms");
  assert.equal(kindOf("scan1"), "volume");
  assert.equal(kindOf("tree1"), "medial");
  assert.equal(kindOf("cloud1"), "particles");
  // An id this document does not contain is NOT PRESENT, not a member described by nothing.
  assert.equal(read("nope"), null);
});

test("a group reads feature ids through the document's reader", () => {
  const d = doc({ box1: { id: "box1", name: "Block", type: "box" } });
  const g = stage.group({ features: ["box1"] }, [], "Body", "g");
  const out = stage.output({ role: "viewport" }, ["g"], "Viewport", "o");
  const plan = stagePlan(stageGraph("s", [g, out]), documentStageCtx(d));

  const box = plan.outputs[0]!.members.find((m) => m.id === "box1")!;
  assert.equal(box.representation.kind, "brep");
  assert.equal(box.representation.feature, "box1");
});

test("a plain document implies a graph with a bundle and a viewport output and no stages", () => {
  const plan = documentStagePlan(doc({ box1: { id: "box1", name: "B", type: "box" } }));
  assert.deepEqual(plan.stages, []);
  assert.equal(plan.outputs.length, 1);
  assert.equal(plan.outputs[0]!.role, "viewport");
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["box1"],
  );
});

test("the implied graph reads the flat dynamics spec in exactly one place", () => {
  const d = doc(
    {
      solid1: { id: "solid1", name: "block", type: "extrude" },
      mesh1: { id: "mesh1", name: "flag", type: "meshBody" },
      mol1: { id: "mol1", name: "caffeine", type: "molecule" },
      sk1: { id: "sk1", name: "sketch", type: "sketch" },
    },
    {
      dynamics: {
        activation: {
          rigid: "simulation",
          cloth: "simulation",
          fluid: "simulation",
          molecular: "simulation",
        },
        bindings: [{ feature: "mesh1", solver: "cloth" }],
        sources: [{ id: "hose", kind: "fluid", at: [0, 0, 100] }],
      },
    },
  );
  const plan = stagePlan(defaultStageGraph(d), documentStageCtx(d));

  // `particles` is here without appearing in `activation`, and that is the point rather than an
  // oversight. `activation` is a SPARSE OVERRIDE MAP: `defaultActivation` in `sim-core/phase.ts` says
  // every family but `constraint` defaults to `"simulation"`, so an unlisted family is ON at the
  // simulation phase — which is what `SimWorld` reads when it builds one instance per enabled kind,
  // and what `compileSimSpec` reports in `spec.dynamics.enabled`. This graph used to read
  // `dyn.activation` raw and get the opposite answer to both.
  //
  // It is emitted because it has something to govern: `particles` consumes colliders and this
  // document wires a fluid emitter. The families still absent — `soft`, `field`, `em`, `physiology` —
  // are equally activated and govern nothing here, which is why they are not drawn.
  assert.deepEqual(
    plan.stages.map((s) => s.solver),
    ["rigid", "cloth", "particles", "fluid", "molecular"],
  );
  // The anchor, stated against the module that OWNS the default rather than against this list: if
  // `defaultActivation` ever stops defaulting to `simulation`, this expectation is wrong and says so
  // here rather than in a diff nobody can interpret.
  assert.equal(defaultActivation("particles"), "simulation");
  assert.equal(defaultActivation("constraint"), "always");
  // Construction geometry is never a member.
  assert.ok(!plan.outputs[0]!.members.some((m) => m.id === "sk1"));
  // A molecule is a member but not a collidable surface.
  const fluid = plan.stages.find((s) => s.solver === "fluid")!;
  assert.ok(fluid.colliders.some((c) => c.id === "solid1"));
  assert.ok(!fluid.colliders.some((c) => c.id === "mol1"));
  assert.deepEqual(
    fluid.sources.map((s) => s.id),
    ["hose"],
  );
  assert.deepEqual(
    plan.stages.find((s) => s.solver === "cloth")!.members.map((m) => m.id),
    ["mesh1"],
  );
  assert.deepEqual(
    plan.stages.find((s) => s.solver === "molecular")!.members.map((m) => m.id),
    ["mol1"],
  );
});

test("the collider group exists only where a stage consumes it — a node wired to nothing is a claim, not a spare part", () => {
  // The graph is the surface whose whole job is showing what the document IS, so a box in it that nothing
  // reads is that surface asserting something untrue. It was worse than decorative for a molecule: only
  // `fluid`/`particles` ever wire colliders, and `NON_COLLIDABLE` excludes molecules, so a molecular
  // document drew a "Collidable surfaces" node that was BOTH unwired AND empty.
  const features = {
    solid1: { id: "solid1", name: "block", type: "extrude" },
    mol1: { id: "mol1", name: "caffeine", type: "molecule" },
  };
  const molecular = defaultStageGraph(
    doc(features, { dynamics: { activation: { molecular: "simulation" } } }),
  );
  assert.equal(
    molecular.nodes["group_colliders"],
    undefined,
    "a molecular-only graph built a collider group nothing reads",
  );

  // The MUST-FAIL CONTROL: the same document with a family that DOES consume colliders keeps the node,
  // and the node is genuinely wired into that stage. Without this half, deleting the group outright
  // would pass just as well.
  // The control carries a fluid EMITTER, because "consumes it" now means a stage that will actually
  // instantiate. A `fluid` family that is activated and governs nothing is skipped by the runtime as
  // `no-members`, so drawing a collider group for it would be the same unwired claim in a new place.
  const withFluid = defaultStageGraph(
    doc(features, {
      dynamics: {
        activation: { molecular: "simulation", fluid: "simulation" },
        sources: [{ id: "hose", kind: "fluid", at: [0, 0, 100] }],
      },
    }),
  );
  assert.ok(
    withFluid.nodes["group_colliders"],
    "a fluid graph lost the collider group it flows over",
  );
  assert.deepEqual(wiresInto(withFluid.nodes["solver_fluid"]!, "colliders"), [
    { node: "group_colliders", port: "out" },
  ]);
});

test("an authored graph on the document replaces the implied one", () => {
  const d = doc({ box1: { id: "box1", name: "B", type: "box" } });
  const g = stage.group({ features: ["box1"] }, [], "Body", "g");
  const s = stage.solver({ solver: "soft" }, ["g"], {}, undefined, "s");
  const out = stage.output({ role: "export" }, ["s"], "STL", "o");
  const authored = doc(
    { box1: { id: "box1", name: "B", type: "box" } },
    { graph: stageGraph("s", [g, s, out]) },
  );

  assert.deepEqual(documentStagePlan(d).stages, []);
  const plan = documentStagePlan(authored);
  assert.deepEqual(
    plan.stages.map((x) => x.solver),
    ["soft"],
  );
  assert.equal(plan.outputs[0]!.role, "export");
});

// ── The viewport exit: the graph now produces the scene it draws ─────────────────────────────────────

test("the implied graph TESSELLATES on its way to the viewport, on both exits", () => {
  // The two exits from `defaultStageGraph` — with dynamics and without — differ only in what feeds the
  // tap. Asserting both is what stops them drifting, which is the reason the tap is built in one place.
  for (const [label, d] of [
    ["no dynamics", doc({ e1: { id: "e1", name: "block", type: "extrude" } })],
    [
      "with dynamics",
      doc(
        { e1: { id: "e1", name: "block", type: "extrude" } },
        { dynamics: { activation: { rigid: "on" } } },
      ),
    ],
  ] as const) {
    const g = defaultStageGraph(d);
    const mat = g.nodes["materialize_view"];
    assert.ok(
      mat,
      `${label}: the tessellation must be a NODE, not something that happens beside the graph`,
    );
    assert.equal(mat!.type, "materialize");
    assert.equal((mat!.inputs as { kind?: string }).kind, "mesh");

    const tap = g.nodes["out_viewport"]!;
    // BOTH ports wired. `in` keeps saying what each member is; `materialized` says what the surface eats.
    assert.ok(wiresInto(tap, "in").length, `${label}: the tap still carries the described bundle`);
    assert.deepEqual(
      wiresInto(tap, "materialized"),
      [{ node: "materialize_view", port: "out" }],
      `${label}: …and the materialized bundle beside it`,
    );
  }
});

test("a document of exact solids reaches the viewport as MESH, and still reports itself as brep", () => {
  const d = doc({ e1: { id: "e1", name: "block", type: "extrude" } });
  const tap = documentStagePlan(d).outputs.find((o) => o.role === "viewport")!;

  assert.equal(tap.members[0]!.representation.kind, "brep", "what it IS");
  const got = tap.materialized![0]!.representation;
  assert.equal(got.kind, "mesh", "what the viewport draws");
  assert.equal(got.derived!.via, "tessellate");
  assert.equal(got.derived!.from.kind, "brep");
  assert.equal(got.derived!.from.feature, "e1");
});

test("a document made only of meshes materializes NOTHING — the kernel-free case falls out of the graph", () => {
  // This is precisely the set `ThreeDScene` hand-checks today to skip the 63 MB kernel download. It is
  // now a consequence of `materialize`'s reuse rule rather than a second condition written beside it:
  // deriving a mesh from a mesh is work that produces nothing, so nothing is derived.
  const d = doc({
    m1: { id: "m1", name: "flag", type: "meshBody" },
    b1: { id: "b1", name: "torso", type: "makeHuman" },
    p1: { id: "p1", name: "scan", type: "pointCloud" },
  });
  const tap = documentStagePlan(d).outputs.find((o) => o.role === "viewport")!;

  assert.equal(tap.materialized!.length, 3, "every member still reaches the surface…");
  for (const m of tap.materialized!) {
    assert.equal(m.representation.derived, undefined, `${m.id} must be reused, not re-derived`);
  }
  // The point-cloud keeps its OWN kind rather than being coerced into triangles — materialize reuses
  // what a member already has and only derives when it must.
  const byId = new Map(tap.materialized!.map((m) => [m.id, m.representation.kind]));
  assert.equal(byId.get("m1"), "mesh");
  assert.equal(byId.get("p1"), "particles");
});

test("only the EXACT members are named for tessellation — a point cloud is not triangles", () => {
  // The defect this pins: an unrestricted `materialize({kind:"mesh"})` on the viewport tap hands a
  // gaussian splat, a scan volume, a molecule and a centerline graph to a tessellator. Each has its own
  // renderer, and coercing them into triangles destroys exactly what makes them worth having. The
  // failure would also be quiet — a tessellator asked for the impossible fails per member.
  const d = doc({
    e1: { id: "e1", name: "block", type: "extrude" },
    r1: { id: "r1", name: "shaft", type: "revolve" },
    m1: { id: "m1", name: "flag", type: "meshBody" },
    p1: { id: "p1", name: "scan", type: "pointCloud" },
    g1: { id: "g1", name: "splat", type: "gaussianSplat" },
    v1: { id: "v1", name: "ct", type: "volume" },
    mol1: { id: "mol1", name: "caffeine", type: "molecule" },
    sk1: { id: "sk1", name: "rig", type: "skeleton" },
  });
  const named = (defaultStageGraph(d).nodes["materialize_view"]!.inputs as { members?: string[] })
    .members;
  assert.deepEqual(
    [...named!].sort(),
    ["e1", "r1"],
    "exactly the b-rep features, read back off featureReader so the list cannot drift from it",
  );

  // And the consequence at the tap: everything still arrives, each as what it actually is.
  const tap = documentStagePlan(d).outputs.find((o) => o.role === "viewport")!;
  const byId = new Map(tap.materialized!.map((m) => [m.id, m.representation]));
  assert.equal(byId.get("e1")!.kind, "mesh", "the extrude is tessellated…");
  assert.equal(byId.get("e1")!.derived!.via, "tessellate");
  for (const id of ["p1", "g1", "v1", "mol1", "sk1"]) {
    assert.equal(byId.get(id)!.derived, undefined, `${id} must reach the viewport as itself`);
  }
  assert.equal(byId.get("v1")!.kind, "volume");
  assert.equal(byId.get("mol1")!.kind, "atoms");
  assert.equal(byId.get("sk1")!.kind, "medial");
});

// ── ONE EMITTER, ONE CONTINUUM STAGE ────────────────────────────────────────────────────────────────
//
// The four families the removed `field` became share one implementation and each builds its own voxel
// grid over the WHOLE domain. This graph decided whether to emit a stage by asking which emitter kinds
// a family READS, and `heat` is read by two of them — so a document with a single heat source emitted
// BOTH a `thermal` and a `scalar-transport` stage over the same members, two grids and two rendered
// volumes for a document that named neither. `SimWorld`'s `familyIsAsked` makes the ASKED-FOR
// distinction; this graph is the plan-side description of that same run and must not disagree with it.
test("a lone heat source emits ONE continuum stage, and a binding is what adds the second", () => {
  const features = { solid1: { id: "solid1", name: "block", type: "extrude" } };
  const heatOnly = doc(features, {
    dynamics: { sources: [{ id: "burner", kind: "heat", at: [0, 0, 0] }] },
  });
  const continuum = (d: ThreeDDocument): string[] =>
    stagePlan(defaultStageGraph(d), documentStageCtx(d))
      .stages.map((s) => s.solver)
      .filter((s) => ["thermal", "scalar-transport", "electroquasistatic", "reaction"].includes(s));

  assert.deepEqual(
    continuum(heatOnly),
    ["thermal"],
    "a bare heat source asks for heat conduction and nothing else — that is what the pre-split " +
      "kernel resolved it to, and two grids over one domain is a guess made on the author's behalf",
  );

  // …AND IT IS NOT A BLANKET REFUSAL. The same source with an explicit binding emits the second stage,
  // so the decline above is about who ASKED, not about what the kernel can read.
  assert.deepEqual(
    continuum(
      doc(features, {
        dynamics: {
          sources: [{ id: "burner", kind: "heat", at: [0, 0, 0] }],
          bindings: [{ feature: "solid1", solver: "scalar-transport" }],
        },
      }),
    ),
    ["thermal", "scalar-transport"],
  );

  // A `wind` is the one emitter that asks for passive scalar transport alone.
  assert.deepEqual(
    continuum(
      doc(features, {
        dynamics: { sources: [{ id: "gust", kind: "wind", at: [0, 0, 0], dir: [1, 0, 0] }] },
      }),
    ),
    ["scalar-transport"],
  );
});

// ── EVERY CONTINUUM FAMILY THIS EDITOR CAN AUTHOR HAS A STAGE TO BE ENGAGED INTO ────────────────────
//
// `ORDER` is `CONTINUUM_FAMILIES.filter(f => f !== "reaction")` — read from the kernel's own frozen
// registration list rather than spelled out here, so a fifth continuum family reaches this graph
// without anyone remembering. Dropping one from that list is silent: a family absent from `ORDER` has
// no stage to be engaged into, so a document binding a feature to it simply does not simulate.
test("every continuum family but `reaction` can be emitted, and `reaction` deliberately cannot", () => {
  const features = { solid1: { id: "solid1", name: "block", type: "extrude" } };
  const emitted = (solver: string): string[] =>
    stagePlan(
      defaultStageGraph(doc(features, { dynamics: { bindings: [{ feature: "solid1", solver }] } })),
      documentStageCtx(doc(features, { dynamics: { bindings: [{ feature: "solid1", solver }] } })),
    ).stages.map((s) => s.solver);

  for (const family of CONTINUUM_FAMILIES) {
    const has = emitted(family).includes(family);
    if (family === "reaction") {
      assert.equal(
        has,
        false,
        "`reaction` is excluded from ORDER on purpose — it was a family of this engine before the " +
          "2026-09-03 split and the CAD document still has no way to author a reaction stage. If this " +
          "starts passing, that decision has been made silently.",
      );
      continue;
    }
    assert.equal(
      has,
      true,
      `a document binding a feature to "${family}" emits no stage for it, so it does not simulate — ` +
        `the family is missing from this graph's ORDER`,
    );
  }
});

// ── THE LIFTED RUNG MUST ACTUALLY BE SERVED — a rung with no kernel is a silent regression ───────────
//
// `featureReader` names ONE rung for every lifted CAD feature (see its own doc comment for why `part`
// replaced `organ` on 2026-09-09). That constant is only a name unless a kernel resolves it: pick a
// rung nothing declares and every CAD-driven run stops being a real choice and becomes
// `implementation: null, outcome: "impossible"` — SILENTLY, because `lower.ts`'s own
// `no-registered-kernel` note is `severity: "info"` and `assertLowered` does not throw on it (it only
// throws on `refused`/`dropped`). The manifest — what a run actually pins — is where that silence
// would surface, so it is asserted there directly rather than trusted from the lowering's notes alone.
//
// Built as a manual `StagePlan` (the same shape `lower-asked-protocol.test.ts` uses) rather than
// through a document, so the MUST-FAIL control below can ask the identical question at a rung the
// rover fixture never exercises — proving the positive assertion is not vacuously true.
function rigidPlanAt(rung: ScaleLevel): StagePlan {
  const solverStage: SolverStage = {
    id: "s1",
    solver: "rigid",
    level: rung,
    members: [{ id: "m1", representation: { level: rung, kind: "mesh" } }],
    colliders: [],
    sources: [],
  };
  return { stages: [solverStage], couplings: [], outputs: [], errors: {}, routing: [], loops: [] };
}

