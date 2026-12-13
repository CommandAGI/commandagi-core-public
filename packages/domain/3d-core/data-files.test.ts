// THE 3D DOCUMENT AS ITS GRAPH, AND ITS DATA FILES. THE load-bearing invariant: the FULL document survives the
// graph round-trip DEEP-EQUAL (graph-body.ts; the graph a `.3d.tsx` declares and the 3D service exchanges) — every
// document field (features incl. mesh arrays, plus annotations, dynamics, armatures, skins, decals, animation,
// assembly, fabrication, optimization, parameters, bodyMeta). Also: large arrays go to `.f64` data files, exactly, the
// text is byte-stable, and a missing data file is an error.
//
// Run:  cd packages/domain/3d-core && node --import tsx --test data-files.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { numbersFromFiles, numbersToFiles, readDataFiles } from "./data-files";
import { serializeDocument, deserializeDocument } from "./io";
import { threeDFromGraph, threeDToGraph } from "./graph-body";
import { stage, stageGraph } from "@commandagi/document/stage";
import { documentStagePlan } from "./stage-graph";
import {
  evaluationOrder,
  featureDependencies,
  featureEdges,
  presentationOrder,
} from "./feature-graph";
import type { ThreeDDocument } from "./types";

const MESH_ID = "mesh_1";

/** A big flat numeric array (> the 128 hoist threshold) so the mesh's arrays are hoisted to `.f64` blobs. */
function bigArray(n: number, f: (i: number) => number): number[] {
  return Array.from({ length: n }, (_, i) => f(i));
}

/**
 * A document populated across EVERY field of {@link ThreeDDocument} — including all the fields (armatures,
 * skins, annotations, dynamics, decals, animation, fabrication, optimization) added AFTER the package
 * adapter existed. If the adapter's `doc` carrier drops any of them, the deep-equal round-trip fails.
 */
function fullDoc(): ThreeDDocument {
  const doc = {
    id: "doc_1",
    name: "Everything",
    units: "mm",
    planes: {
      plane_xy: {
        id: "plane_xy",
        name: "Top (XY)",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
        builtin: "XY",
      },
    },
    features: {
      [MESH_ID]: {
        id: MESH_ID,
        name: "Imported mesh",
        type: "meshBody",
        // >128 numbers → hoisted to assets/mesh_1/positions.f64 (must survive deep-equal).
        positions: bigArray(300, (i) => i * 0.5 - 3.14159),
        indices: bigArray(300, (i) => i % 97),
        source: { prompt: "a bracket", expert: "gen3d", fileName: "bracket.glb" },
      },
      // A BODY the sketches below hold onto.
      box_1: {
        id: "box_1",
        name: "Block",
        type: "box",
        center: [0, 0, 0],
        size: [10, 10, 10],
        operation: "new",
      },
      // THE INVISIBLE EDGES. A pin and a live projection both name `box_1` from two levels down
      // inside the sketch, where a top-level field scan cannot see them. Round-tripping the bytes is
      // not enough — the test below re-derives the GRAPH from the reloaded document and holds it to
      // the original's, so a codec that dropped a pin would be caught by a changed evaluation order.
      sketch_1: {
        id: "sketch_1",
        name: "Sketch1",
        type: "sketch",
        plane: { type: "datum", plane: "plane_xy" },
        sketch: {
          points: {
            p1: {
              id: "p1",
              x: 1,
              y: 2,
              pin: { target: { kind: "body", feature: "box_1" }, anchor: "center" },
            },
          },
          segments: {},
          constraints: {},
          pointOrder: ["p1"],
          segmentOrder: [],
          constraintOrder: [],
          projections: {
            proj_1: {
              id: "proj_1",
              ref: { feature: "box_1", kind: "edge", signature: { point: [0, 0, 0] } },
              feature: "box_1",
              label: "Block edge",
            },
          },
          projectionOrder: ["proj_1"],
        },
      },
      sketch_2: {
        id: "sketch_2",
        name: "Sketch2",
        type: "sketch",
        plane: { type: "datum", plane: "plane_xy" },
        sketch: {
          points: {},
          segments: {},
          constraints: {},
          pointOrder: [],
          segmentOrder: [],
          constraintOrder: [],
        },
      },
      // FAN-IN: one node consuming two sketches, with no list anywhere holding the members.
      loft_1: {
        id: "loft_1",
        name: "Loft",
        type: "loft",
        profiles: [{ sketch: "sketch_1" }, { sketch: "sketch_2" }],
        operation: "new",
      },
      // THE BODY-STATE EDGE, which a timeline used to supply as "whatever came before".
      cut_1: {
        id: "cut_1",
        name: "Bore",
        type: "cylinder",
        center: [0, 0, 0],
        axis: [0, 0, 1],
        radius: 2,
        height: 20,
        operation: "cut",
        consumes: ["box_1", "loft_1"],
      },
    },
    presentation: {
      order: ["box_1", "sketch_1", "sketch_2", "loft_1", "cut_1", MESH_ID],
      groups: [{ id: "band_a", name: "Sketches", members: ["sketch_1", "sketch_2"] }],
    },
    parameters: { width: { name: "width", value: 42, unit: "mm" } },
    bodyMeta: { body_a: { name: "Body A", visible: true, material: "steel" } },
    isAssembly: true,
    assembly: {
      mates: [
        {
          id: "m1",
          kind: "concentric",
          a: { comp: "c1", axis: "Z" },
          b: { comp: "c2", axis: "Z" },
        },
      ],
    },
    decals: [{ id: "d1", image: "sticker", at: [0, 0, 0], size: [10, 10] }],
    animation: {
      duration: 5,
      tracks: [{ target: "body_a", channel: "position", keys: [{ t: 0, value: [0, 0, 0] }] }],
    },
    armatures: [
      {
        id: "arm1",
        name: "Rig",
        bones: [{ id: "b0", name: "root", head: [0, 0, 0], tail: [0, 1, 0] }],
      },
    ],
    skins: [
      {
        id: "sk1",
        target: MESH_ID,
        armature: "arm1",
        weights: [{ bone: "b0", vertexWeights: [[0, 1]] }],
      },
    ],
    fabrication: [
      { id: "fab1", role: "fabrication", kind: "gcode", partId: "body_a", fileId: "file_x" },
    ],
    optimization: { parameters: ["width"], targets: [{ metric: "mass", op: "min" }] },
    annotations: [
      {
        id: "an1",
        kind: "dimension",
        subtype: "linear",
        value: 42,
        anchors: [{ feature: MESH_ID, kind: "edge", signature: { point: [0, 0, 0] } }],
      },
    ],
    dynamics: {
      enabled: true,
      bodies: { body_a: { solver: "rigid", mass: 1 } },
      sources: [],
    },
  };
  return doc as unknown as ThreeDDocument;
}

test("FULL document round-trips DEEP-EQUAL — no field silently dropped by the document body", () => {
  const doc = fullDoc();
  const original = structuredClone(doc);

  const back = deserializeDocument(serializeDocument(doc));

  assert.deepEqual(back, original, "the whole document survives the container round-trip");
  // serializeDocument must NOT mutate the caller's live document (it JSON-clones internally).
  assert.deepEqual(doc, original, "source document untouched by serialization");

  // Explicitly assert each post-adapter field is present (a targeted tripwire if the allowlist regresses).
  for (const field of [
    "armatures",
    "skins",
    "annotations",
    "dynamics",
    "decals",
    "animation",
    "fabrication",
    "optimization",
    "assembly",
  ] as const) {
    assert.deepEqual(
      (back as unknown as Record<string, unknown>)[field],
      (original as unknown as Record<string, unknown>)[field],
      `field "${field}" survived`,
    );
  }
});

test("the reloaded document rebuilds to the SAME GRAPH — edges, order and all", () => {
  // Deep-equal over the bytes is necessary and not sufficient: it says the fields came back, not that
  // they still MEAN the same thing. The graph is what the rebuild obeys, so it is the graph that has
  // to survive — including the two edges (a pin and a live projection) that live two levels down
  // inside `sketch_1` and are invisible to any top-level scan.
  const doc = fullDoc();
  const back = deserializeDocument(serializeDocument(doc));

  const edges = (d: ThreeDDocument) => Object.fromEntries(featureEdges(d));
  assert.deepEqual(edges(back), edges(doc), "every edge survived");
  assert.deepEqual(evaluationOrder(back), evaluationOrder(doc), "and so did the evaluation order");

  // The edges themselves, stated so a silent loss cannot pass as "unchanged from current output".
  assert.deepEqual(
    featureDependencies(back.features.sketch_1!).sort(),
    ["box_1", "plane_xy"],
    "the pin and the projection both name the block",
  );
  assert.deepEqual(
    featureDependencies(back.features.loft_1!).sort(),
    ["sketch_1", "sketch_2"],
    "the fan-in survives as two edges, with no list holding the members",
  );
  assert.deepEqual(
    featureDependencies(back.features.cut_1!).sort(),
    ["box_1", "loft_1"],
    "and the body-state edge is still what the cut cuts",
  );
  // Among features that depend on nothing, the file's order holds: the mesh is written first and built first; the
  // block the sketches hold onto comes before them.
  const order = evaluationOrder(back);
  assert.deepEqual(order.slice(0, 2), [MESH_ID, "box_1"]);
  assert.ok(order.indexOf("sketch_1") > order.indexOf("box_1"), "the sketch follows the block it is pinned to");

  // The LIST is a view, and it round-trips as one — arrangement and bands intact.
  assert.deepEqual(presentationOrder(back), presentationOrder(doc));
  assert.deepEqual(back.presentation?.groups, doc.presentation?.groups);
});

test("the graph is the document's text; huge arrays go to .f64 data files only when asked", async () => {
  const doc = fullDoc();
  const json = JSON.parse(serializeDocument(doc));
  assert.equal(json.nodes[MESH_ID].type, "meshBody", "the feature is a node of the graph");
  assert.equal(json.nodes[MESH_ID].inputs.positions.length, 300, "numbers stay inline");

  // With a small inline limit the mesh's arrays become data files in `<stem>.assets/`.
  const spilled = numbersToFiles(doc, "Everything.assets", 128);
  assert.ok(spilled.files[`Everything.assets/${MESH_ID}/positions.f64`], "positions to a data file");
  const node = threeDToGraph(spilled.doc).nodes[MESH_ID]!.inputs as Record<string, { $file: string; len: number }>;
  assert.equal(node.positions!.$file, `Everything.assets/${MESH_ID}/positions.f64`);
  assert.equal(node.positions!.len, 300);
  const read = await readDataFiles(threeDToGraph(spilled.doc), async (p) => spilled.files[p] ?? null);
  assert.deepEqual(read.missing, []);
  const back = threeDFromGraph(numbersFromFiles(threeDToGraph(spilled.doc), read.files)) as unknown as { features: Record<string, { positions: number[] }> };
  const src = (doc as unknown as { features: Record<string, { positions: number[] }> }).features;
  assert.deepEqual(back.features[MESH_ID]!.positions, src[MESH_ID]!.positions, "exact");
});

test("the graph's text is BYTE-STABLE", () => {
  const doc = fullDoc();
  assert.equal(serializeDocument(doc), serializeDocument(doc));
});

test("a missing .f64 data file is an ERROR, never an empty mesh", () => {
  const spilled = numbersToFiles(fullDoc(), "E.assets", 128);
  assert.throws(() => numbersFromFiles(threeDToGraph(spilled.doc), {}), /missing/);
});

test("the text is the graph, and nothing else reads", () => {
  const minimal = {
    id: "m",
    name: "Min",
    units: "mm",
    planes: {},
    features: {},
  } as unknown as ThreeDDocument;
  const back = deserializeDocument(serializeDocument(minimal));
  assert.deepEqual((back as unknown as { bodyMeta: unknown }).bodyMeta, {}, "bodyMeta backfilled");
  assert.deepEqual((back as unknown as { parameters: unknown }).parameters, {});
  assert.throws(() => deserializeDocument(JSON.stringify({ format: "commandagi-document", kind: "3d", body: threeDToGraph(minimal) })));
});

test("the STAGE GRAPH survives the graph round-trip", () => {
  // `doc.graph` says which bodies simulate together, at what fidelity, in what order and where the
  // result comes out. Losing it in the graph would silently return a document to its implied routing —
  // the same class of failure the document body exists to prevent.
  const g = stage.group({ features: ["box1"] }, [], "Body", "g");
  const s = stage.solver({ solver: "soft" }, ["g"], {}, "Deform", "s");
  const o = stage.output({ role: "export" }, ["s"], "STL", "o");
  const doc = {
    id: "d",
    name: "t",
    units: "mm",
    planes: {},
    parameters: {},
    bodyMeta: {},
    features: {
      box1: {
        id: "box1",
        name: "B",
        type: "box",
        center: [0, 0, 0],
        size: [1, 1, 1],
        operation: "new",
      },
    },
    order: ["box1"],
    graph: stageGraph("stage:d", [g, s, o]),
  } as unknown as ThreeDDocument;

  const back = deserializeDocument(serializeDocument(doc));
  assert.deepEqual(back.graph, doc.graph, "the authored routing must survive verbatim");
  const plan = documentStagePlan(back);
  assert.deepEqual(
    plan.stages.map((x) => x.solver),
    ["soft"],
  );
  assert.equal(plan.outputs[0]?.role, "export");
});
