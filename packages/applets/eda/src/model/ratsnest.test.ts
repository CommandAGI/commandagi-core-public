// (c) — THE RATSNEST, AS A NAMED DIFF.
//
// What each test is anchored on, since a diff is exactly the kind of thing whose test can be written
// from its own output and lock the bug in:
//
//   • The FIXTURE is a real two-resistor board: two placements with real footprints on a real copper
//     plane, and a real `pcbTrace` whose bindings are written by `bindTraceEndpoint` — the door L3
//     provides — rather than by hand. So "the crosshair vanishes when the trace binds" is driven by
//     the same call the viewport makes, not by editing a `bindings` array in the test.
//   • The EXPECTED COUNTS come from the schematic, which the test states independently: a net with
//     three pins and no copper has three islands and therefore two hops (a spanning tree over n nodes
//     has n-1 edges — an arithmetic fact, not this module's opinion).
//   • The MUST-FAIL CONTROLS are explicit. `noIntent` proves that removing the schematic's wire
//     removes the diff rather than the geometry; `sameRefDifferentPart` proves the correspondence is
//     the DECLARATION and not the reference designator, which is the one place this could quietly
//     have become KiCad's name match.

import assert from "node:assert/strict";
import test from "node:test";

import type { OpGraph } from "@commandagi/document/graph";
import { DerivedAnnotationLayer } from "@commandagi/3d-core/derived-annotations";
import { bindTraceEndpoint, realisedNets } from "@commandagi/3d-core/binding";
import { documentPads, padId } from "@commandagi/3d-core/terminals";
import type {
  ExternalPartRef,
  PcbTraceFeature,
  SketchFeature,
  ThreeDDocument,
} from "@commandagi/3d-core/types";
import { buildCircuit, readParts } from "./circuit";
import {
  RATSNEST_PRODUCER_ID,
  RatsnestError,
  RatsnestOverlay,
  partCorrespondence,
  padPoint,
  ratsnestAnnotations,
  ratsnestDiff,
  ratsnestMarkers,
  ratsnestProducer,
} from "./ratsnest";

import { literals } from "@commandagi/document/graph";
// ── The board ───────────────────────────────────────────────────────────────────────────────────────

const CU_TOP = {
  id: "cu_top",
  name: "F.Cu",
  origin: [0, 0, 1.6] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
  xAxis: [1, 0, 0] as [number, number, number],
};

const LAYER = { name: "F.Cu", plane: "cu_top" };

function placement(x: number, y: number) {
  return {
    position: [x, y, 1.6] as [number, number, number],
    quaternion: [0, 0, 0, 1] as [number, number, number, number],
    scale: 1,
  };
}

/** A two-pad SMD part at (x, y), realising circuit part node `part`. */
function chip(id: string, part: string | undefined, x: number, y: number): ExternalPartRef {
  return {
    id,
    name: id,
    type: "externalPart",
    fileName: `${id}.step`,
    importer: "step",
    placement: placement(x, y),
    footprint: {
      libId: "Resistor_SMD:R_0805_2012Metric",
      layers: [LAYER],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-1, 0] },
        { terminal: "2", layer: "F.Cu", at: [1, 0] },
      ],
      ...(part ? { part } : {}),
    },
    operation: "new",
  };
}

/** A sketch on the copper plane carrying the run's two endpoints. */
function traceSketch(id: string, points: Record<string, { x: number; y: number }>): SketchFeature {
  return {
    id,
    name: id,
    type: "sketch",
    plane: { type: "datum", plane: "cu_top" },
    sketch: {
      points: Object.fromEntries(
        Object.entries(points).map(([k, p]) => [k, { id: k, x: p.x, y: p.y }]),
      ),
      segments: {},
      constraints: {},
      pointOrder: Object.keys(points),
      segmentOrder: [],
      constraintOrder: [],
    },
  } as unknown as SketchFeature;
}

function trace(id: string, sketch: string, points: string[]): PcbTraceFeature {
  return {
    id,
    name: id,
    type: "pcbTrace",
    path: { sketch, points },
    layer: LAYER,
    rule: "any",
    width: 0.25,
    conductor: { conductivity: 5.8e7, thicknessMm: 0.035 },
    operation: "add",
  } as unknown as PcbTraceFeature;
}

/**
 * R1 at (-10, 0) and R2 at (10, 0), plus a trace sketch whose two points sit on R1.2 and R2.1. The
 * trace is present but UNBOUND: this is a board someone has drawn a run on and not snapped.
 */
function board(opts?: { r1Part?: string; r2Part?: string; withTrace?: boolean }): ThreeDDocument {
  const r1 = chip("r1_place", opts?.r1Part ?? "part_R1", -10, 0);
  const r2 = chip("r2_place", opts?.r2Part ?? "part_R2", 10, 0);
  const features: ThreeDDocument["features"] = { [r1.id]: r1, [r2.id]: r2 };
  if (opts?.withTrace !== false) {
    const sketch = traceSketch("run_sketch", { p_a: { x: -9, y: 0 }, p_b: { x: 9, y: 0 } });
    features[sketch.id] = sketch;
    features["run"] = trace("run", "run_sketch", ["p_a", "p_b"]);
  }
  return {
    id: "board",
    name: "board",
    units: "mm",
    planes: { cu_top: CU_TOP },
    features,
    parameters: {},
    bodyMeta: {},
  };
}

// ── The schematic ───────────────────────────────────────────────────────────────────────────────────

/** R1.2 — R2.1 on net SIG; R1.1 on VIN and R2.2 on GND so every pin is claimed. */
function schematic(): OpGraph {
  return buildCircuit({
    id: "divider",
    parts: [
      {
        ref: "R1",
        value: "10k",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
      {
        ref: "R2",
        value: "10k",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
    ],
    nets: [
      { name: "VIN", contacts: [{ ref: "R1", pin: "p1" }] },
      {
        name: "SIG",
        contacts: [
          { ref: "R1", pin: "p2" },
          { ref: "R2", pin: "p1" },
        ],
      },
      { name: "GND", contacts: [{ ref: "R2", pin: "p2" }] },
    ],
  });
}

const R1_2 = padId("r1_place", "F.Cu", "2");
const R2_1 = padId("r2_place", "F.Cu", "1");

/** Snap both ends of the run through the door L3 provides. Returns the document with the bindings. */
function bindRun(doc: ThreeDDocument): ThreeDDocument {
  let out = doc;
  for (const [point, pad] of [
    ["p_a", R1_2],
    ["p_b", R2_1],
  ] as const) {
    const outcome = bindTraceEndpoint(out, { trace: "run", point, hit: { kind: "pad", pad } });
    assert.equal(outcome.kind, "bound", `binding ${point} to ${pad}: ${JSON.stringify(outcome)}`);
    if (outcome.kind === "bound") out = outcome.doc;
  }
  return out;
}

// ── The fixture itself is checked before anything is claimed about it ───────────────────────────────

test("the fixture is a real board: four pads on the copper plane, at the placement coordinates", () => {
  const pads = documentPads(board()).filter((p) => p.kind === "component");
  assert.deepEqual(
    pads.map((p) => p.id).sort(),
    [padId("r1_place", "F.Cu", "1"), R1_2, R2_1, padId("r2_place", "F.Cu", "2")].sort(),
  );
  const doc = board();
  const byId = new Map(pads.map((p) => [p.id, p]));
  // R1 sits at x = -10 and its pad 2 is +1 mm along the part's local u.
  assert.deepEqual(padPoint(doc, byId.get(R1_2)!), [-9, 0, 1.6]);
  assert.deepEqual(padPoint(doc, byId.get(R2_1)!), [9, 0, 1.6]);
});

// ── CLAUSE 1: a crosshair appears for an unrouted net and vanishes when the trace binds ────────────

test("an unrouted net produces exactly one airwire between its two islands", () => {
  const diff = ratsnestDiff(schematic(), board());
  assert.deepEqual(
    diff.airwires.map((w) => `${w.net} ${w.from} -> ${w.to}`),
    [`SIG ${R1_2} -> ${R2_1}`],
  );
  // The two islands are 18 mm apart: (-9,0,1.6) to (9,0,1.6).
  assert.equal(diff.airwires[0]!.lengthMm, 18);
  // VIN and GND have ONE realised pad each: neither an airwire nor a routed claim.
  assert.ok(!diff.routedNets.includes("VIN") && !diff.airwires.some((w) => w.net === "VIN"));
  assert.deepEqual([...diff.routedNets], [], "no net is routed on a board with no bindings");
});

test("the crosshairs are one per pad the route still has to reach", () => {
  const anns = ratsnestAnnotations(schematic(), board());
  assert.equal(anns.length, 2);
  for (const a of anns) {
    assert.equal(a.type, "derivedMarker");
    assert.equal(a.glyph, "crosshair");
    assert.equal(a.producer, RATSNEST_PRODUCER_ID);
    assert.match(a.text, /SIG — 1 connection still to route/);
  }
  assert.deepEqual(
    anns.map((a) => (a.anchor.type === "topo" ? a.anchor.ref.label : null)).sort(),
    [R1_2, R2_1].sort(),
  );
});

test("BINDING THE RUN MAKES THE CROSSHAIRS VANISH — and it is the binding that does it", () => {
  const before = ratsnestAnnotations(schematic(), board());
  assert.equal(before.length, 2);

  const bound = bindRun(board());
  const diff = ratsnestDiff(schematic(), bound);
  assert.deepEqual(diff.airwires, []);
  assert.deepEqual(diff.routedNets, ["SIG"]);
  assert.deepEqual(ratsnestAnnotations(schematic(), bound), []);

  // The geometry did not move: the same four pads, in the same places.
  assert.deepEqual(
    documentPads(bound)
      .map((p) => p.id)
      .sort(),
    documentPads(board())
      .map((p) => p.id)
      .sort(),
  );
});

test("a THREE-pin net with no copper needs two hops, because a spanning tree over n nodes has n-1 edges", () => {
  const circuit = buildCircuit({
    id: "star",
    parts: [
      {
        ref: "R1",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
      {
        ref: "R2",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
    ],
    // Three of the four pads on one net.
    nets: [
      {
        name: "GND",
        contacts: [
          { ref: "R1", pin: "p1" },
          { ref: "R1", pin: "p2" },
          { ref: "R2", pin: "p1" },
        ],
      },
    ],
  });
  const diff = ratsnestDiff(circuit, board({ withTrace: false }));
  assert.equal(diff.airwires.length, 2);
  assert.ok(diff.airwires.every((w) => w.net === "GND"));
  // The pads are at x = -11, -9 (R1) and +9 (R2), all on the copper plane. Prim's takes the two
  // shortest hops that span them: R1.1—R1.2 is 2 mm, and the cheapest reach to R2.1 is 18 mm from
  // R1.2. Both numbers are arithmetic on the fixture's own coordinates.
  assert.deepEqual(
    diff.airwires.map((w) => w.lengthMm).sort((a, b) => a - b),
    [2, 18],
  );
});

// ── MUST-FAIL CONTROLS on the correspondence ───────────────────────────────────────────────────────

test("MUST-FAIL CONTROL — with no schematic wire there is no diff, though the geometry is identical", () => {
  const noIntent = buildCircuit({
    id: "bare",
    parts: [
      {
        ref: "R1",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
      {
        ref: "R2",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
    ],
    nets: [],
  });
  const diff = ratsnestDiff(noIntent, board());
  assert.deepEqual(diff.airwires, []);
  assert.deepEqual(ratsnestAnnotations(noIntent, board()), []);
  // …and the copper is reported as unclaimed rather than silently ignored.
  assert.equal(diff.unclaimed.length, 4);
});

test("MUST-FAIL CONTROL — the correspondence is the DECLARATION, never the reference designator", () => {
  // The placements name schematic parts that do not exist. Their `name`s are still r1_place/r2_place
  // and the circuit still calls its parts R1/R2, so a name match would still find them.
  const diff = ratsnestDiff(schematic(), board({ r1Part: "part_QQ", r2Part: "part_ZZ" }));
  assert.deepEqual(
    diff.airwires,
    [],
    "nothing is diffed against a placement that declares another part",
  );
  assert.equal(diff.unrealised.length, 4);
  for (const u of diff.unrealised)
    assert.match(
      u.reason,
      /no placement in this document declares that it realises schematic part/,
    );
});

test("a placement with a footprint and no declared part is REPORTED, not matched by name", () => {
  const doc = board({ r1Part: undefined as unknown as string });
  const withoutPart = {
    ...doc,
    features: {
      ...doc.features,
      r1_place: chip("r1_place", undefined, -10, 0),
    },
  };
  const { undeclared, placementOf } = partCorrespondence(withoutPart);
  assert.deepEqual(undeclared, ["r1_place"]);
  assert.deepEqual([...placementOf.keys()], ["part_R2"]);

  const diff = ratsnestDiff(schematic(), withoutPart);
  assert.deepEqual(diff.undeclared, ["r1_place"]);
  assert.ok(diff.unrealised.some((u) => u.ref === "R1"));
});

test("two placements claiming one schematic part is REFUSED — a question with two answers", () => {
  const doc = board();
  const dup: ThreeDDocument = {
    ...doc,
    features: { ...doc.features, r2_place: chip("r2_place", "part_R1", 10, 0) },
  };
  assert.throws(() => ratsnestDiff(schematic(), dup), RatsnestError);
  assert.throws(
    () => ratsnestDiff(schematic(), dup),
    /both declare that they realise schematic part/,
  );
});

test("an intent pin whose footprint has no such pad is reported with the terminal named", () => {
  const circuit = buildCircuit({
    id: "threepin",
    parts: [{ ref: "R1", pins: [{ id: "p3", number: "3" }] }],
    nets: [{ name: "X", contacts: [{ ref: "R1", pin: "p3" }] }],
  });
  const diff = ratsnestDiff(circuit, board({ withTrace: false }));
  assert.equal(diff.unrealised.length, 1);
  assert.match(diff.unrealised[0]!.reason, /declares no pad for terminal "3"/);
});

// ── Realisation with no intent ─────────────────────────────────────────────────────────────────────

test("copper joining two different schematic nets is reported as a SHORT, naming both", () => {
  // Bind the run to R1 pad 1 (which is on VIN) and R2 pad 1 (which is on SIG).
  let doc = board();
  for (const [point, pad] of [
    ["p_a", padId("r1_place", "F.Cu", "1")],
    ["p_b", R2_1],
  ] as const) {
    const outcome = bindTraceEndpoint(doc, { trace: "run", point, hit: { kind: "pad", pad } });
    assert.equal(outcome.kind, "bound");
    if (outcome.kind === "bound") doc = outcome.doc;
  }
  const diff = ratsnestDiff(schematic(), doc);
  assert.equal(diff.shorts.length, 1);
  assert.deepEqual(diff.shorts[0]!.nets, ["SIG", "VIN"]);

  const anns = ratsnestAnnotations(schematic(), doc);
  const short = anns.find((a) => a.glyph === "warning");
  assert.ok(short, "a short gets a marker of its own");
  assert.equal(short.severity, "error");
  assert.match(short.text, /copper joins 2 pads across 2 schematic nets \(SIG, VIN\)/);
});

// ── The producer, and W11's own machinery ──────────────────────────────────────────────────────────

test("the producer declares every terminal producer and conductor, and nothing else", () => {
  const producer = ratsnestProducer(board());
  assert.deepEqual(producer.inputs, ["r1_place", "r2_place", "run"]);
  assert.equal(producer.id, RATSNEST_PRODUCER_ID);
  // The sketch is NOT listed: W11 takes the ancestor closure, and listing it would be a second edge.
  assert.ok(!producer.inputs.includes("run_sketch"));
});

test("the crosshair's anchor is a dependency edge — publish refuses one outside the closure", () => {
  const layer = new DerivedAnnotationLayer();
  const doc = board();
  const anns = ratsnestAnnotations(schematic(), doc);
  // A producer that read nothing cannot publish an annotation pinned to a placement.
  assert.throws(
    () => layer.publish(doc, { id: RATSNEST_PRODUCER_ID, label: "Ratsnest", inputs: [] }, anns),
    /neither a plane of this document nor in eda\.ratsnest's input closure/,
  );
  layer.publish(doc, ratsnestProducer(doc), anns);
  assert.equal(layer.size, 1);
});

// ── The live overlay: three triggers, each proved by driving an actual edit ────────────────────────

test("the first refresh publishes; an unchanged pair of documents does NOT republish", () => {
  const overlay = new RatsnestOverlay(new DerivedAnnotationLayer());
  const doc = board();
  const circuit = schematic();

  const first = overlay.refresh(circuit, doc);
  assert.equal(first.republished, true);
  assert.equal(first.reason, "first");
  assert.equal(first.read.status, "fresh");
  assert.equal(ratsnestMarkers(first.read).length, 2);

  const again = overlay.refresh(circuit, doc);
  assert.equal(again.republished, false);
  assert.equal(again.reason, null);
  assert.equal(ratsnestMarkers(again.read).length, 2);
});

test("BINDING A TRACE moves the 3D half: W11 reports stale and the refresh recomputes to zero", () => {
  const overlay = new RatsnestOverlay(new DerivedAnnotationLayer());
  const circuit = schematic();
  overlay.refresh(circuit, board());

  const bound = bindRun(board());
  // W11's own answer first: the producer's input closure moved, so the old annotations are dead.
  assert.equal(overlay.read(bound)?.status, "stale");

  const after = overlay.refresh(circuit, bound);
  assert.equal(after.republished, true);
  assert.equal(after.reason, "stale");
  assert.deepEqual(ratsnestMarkers(after.read), []);
});

test("EDITING THE SCHEMATIC moves the intent half, which no digest of the 3D document can see", () => {
  const overlay = new RatsnestOverlay(new DerivedAnnotationLayer());
  const doc = bindRun(board());
  overlay.refresh(schematic(), doc);
  assert.deepEqual(ratsnestMarkers(overlay.read(doc)), [], "SIG is routed, so nothing is drawn");

  // Now the schematic says R1.1 is ALSO on SIG. The board has not changed at all.
  const rewired = buildCircuit({
    id: "divider",
    parts: [
      {
        ref: "R1",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
      {
        ref: "R2",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
        ],
      },
    ],
    nets: [
      {
        name: "SIG",
        contacts: [
          { ref: "R1", pin: "p1" },
          { ref: "R1", pin: "p2" },
          { ref: "R2", pin: "p1" },
        ],
      },
    ],
  });
  assert.equal(overlay.read(doc)?.status, "fresh", "the 3D document really did not move");

  const after = overlay.refresh(rewired, doc);
  assert.equal(after.reason, "schematic-changed");
  assert.equal(
    ratsnestMarkers(after.read).length,
    2,
    "R1.1 is now an island of SIG with no copper",
  );
});

test("ADDING THE FIRST PLACEMENT to an empty board is seen, though the old digest is still fresh", () => {
  const overlay = new RatsnestOverlay(new DerivedAnnotationLayer());
  const empty: ThreeDDocument = {
    id: "board",
    name: "board",
    units: "mm",
    planes: { cu_top: CU_TOP },
    features: {},
    parameters: {},
    bodyMeta: {},
  };
  const circuit = schematic();
  const first = overlay.refresh(circuit, empty);
  assert.equal(first.reason, "first");
  assert.deepEqual(ratsnestMarkers(first.read), []);
  assert.deepEqual(first.diff?.unrealised.length, 4);

  const populated = board({ withTrace: false });
  // W11's digest was taken over an EMPTY input set, so it is still fresh — the trigger has to be the
  // producer's own inputs, not the digest.
  assert.equal(overlay.read(populated)?.status, "fresh");
  const after = overlay.refresh(circuit, populated);
  assert.equal(after.reason, "producer-changed");
  assert.equal(ratsnestMarkers(after.read).length, 2);
});

test("a derived ratsnest marker cannot be written into the document — JSON drops the brand", () => {
  const overlay = new RatsnestOverlay(new DerivedAnnotationLayer());
  const doc = board();
  const read = overlay.refresh(schematic(), doc).read;
  assert.equal(read.status, "fresh");
  const saved = JSON.parse(JSON.stringify(doc)) as ThreeDDocument;
  assert.equal((saved as { annotations?: unknown[] }).annotations, undefined);
  // And the document the layer was published against is untouched by publishing.
  assert.deepEqual(Object.keys(doc.features).sort(), ["r1_place", "r2_place", "run", "run_sketch"]);
});

// ── The realised half is still the ONE derivation ──────────────────────────────────────────────────

test("the islands this module reports are exactly realisedNets', with no second opinion", () => {
  const bound = bindRun(board());
  const nets = realisedNets(bound);
  const joined = nets.find((n) => n.pads.includes(R1_2))!;
  assert.ok(joined.pads.includes(R2_1), "the binding graph joins the two pads the run binds");
  assert.deepEqual(ratsnestDiff(schematic(), bound).airwires, []);
});

// ── The blind spots three mutations found, and the fixtures that close them ────────────────────────
//
// Every test above ran on ONE copper plane whose (u,v) happened to be world (x,y). Three properties
// were therefore untested and three mutations walked straight through: a hop's length dropping z, a
// pad's position ignoring the plane's own frame, and a deleted plane being placed at the origin. The
// fixtures below are the ones that had to exist — a second layer, a rotated frame, and an absence.

/** The bottom copper, 1.6 mm below the top one. A hop between layers is not a hop in a plane. */
const CU_BOT = {
  id: "cu_bot",
  name: "B.Cu",
  origin: [0, 0, 0] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
  xAxis: [1, 0, 0] as [number, number, number],
};

/** A plane whose u is world +Y. `v = n x u` is then world -X, so nothing here is world (x,y). */
const CU_ROT = {
  id: "cu_rot",
  name: "Rot.Cu",
  origin: [0, 0, 3] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
  xAxis: [0, 1, 0] as [number, number, number],
};

/** A one-pad part on a named layer, at a named place in THAT layer's own (u,v). */
function onePadPart(
  id: string,
  part: string,
  layer: { name: string; plane: string },
  at: [number, number],
  z: number,
): ExternalPartRef {
  return {
    id,
    name: id,
    type: "externalPart",
    fileName: `${id}.step`,
    importer: "step",
    placement: {
      position: [at[0], at[1], z],
      quaternion: [0, 0, 0, 1],
      scale: 1,
    },
    footprint: { layers: [layer], pads: [{ terminal: "1", layer: layer.name, at: [0, 0] }], part },
    operation: "new",
  };
}

test("a pad's position is read in ITS OWN plane's frame, not in world XY", () => {
  // On CU_ROT, u is +Y and v is -X. A pad 2 mm along the placement's local +X therefore lands at
  // world (0, 2, 3) — NOT at (2, 0, 3), which is what reading the frame as world XY would give.
  const part = onePadPart("rot_place", "part_R1", { name: "Rot.Cu", plane: "cu_rot" }, [0, 2], 3);
  const doc: ThreeDDocument = {
    id: "b",
    name: "b",
    units: "mm",
    planes: { cu_rot: CU_ROT },
    features: { rot_place: part },
    parameters: {},
    bodyMeta: {},
  };
  const pad = documentPads(doc)[0]!;
  // `componentPads` projects the placement into the plane, so `pad.at` is already (u,v) = (2, 0).
  assert.deepEqual(pad.at, [2, 0]);
  assert.deepEqual(padPoint(doc, pad), [0, 2, 3]);
});

test("THE CROSSHAIR HAS TWO COORDINATES — v is DRAWN, not dropped", () => {
  // MEASURED: replacing `planePoint(plane, pad.at[0], pad.at[1])` with `planePoint(plane, pad.at[0], 0)`
  // — every crosshair collapsed onto the layer plane's u axis — survived the whole (c) suite. The cause
  // was a degenerate fixture set: every `chip(...)` above sits at y = 0 and every footprint pad is at
  // local [±1, 0], so v was identically 0 for every pad in the file and the second coordinate of the
  // marker's own position was pinned by nothing. `padPoint` IS the drawn position — `markerAt` puts it
  // in `anchor.ref.signature.point` — so WHERE a crosshair appears is the entire content of it.
  //
  // On CU_ROT u is +Y and v is -X. A part at world (-4, 2, 3) is therefore at (u, v) = (2, 4): both
  // coordinates non-zero, and neither equal to the other or to a world coordinate.
  const part = onePadPart("uv_place", "part_R1", { name: "Rot.Cu", plane: "cu_rot" }, [-4, 2], 3);
  const doc: ThreeDDocument = {
    id: "b",
    name: "b",
    units: "mm",
    planes: { cu_rot: CU_ROT },
    features: { uv_place: part },
    parameters: {},
    bodyMeta: {},
  };
  const pad = documentPads(doc)[0]!;
  assert.deepEqual(pad.at, [2, 4], "the fixture's pad is off-axis in BOTH plane coordinates");
  assert.deepEqual(padPoint(doc, pad), [-4, 2, 3]);
  // POSITIVE CONTROL: dropping v would put this pad at (0, 2, 3), which is a DIFFERENT point that
  // still lies on the plane and still looks like a crosshair on the board.
  assert.notDeepEqual(padPoint(doc, pad), [0, 2, 3]);

  // …AND IT IS THE MARKER'S OWN POINT, which is the thing a viewer draws: `markerAt` puts `padPoint`
  // into `anchor.ref.signature.point`. Two off-axis parts on one net, so there is an airwire and
  // therefore a crosshair at each end.
  const twoPart: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      far_place: onePadPart(
        "far_place",
        "part_R2",
        { name: "Rot.Cu", plane: "cu_rot" },
        [6, -3],
        3,
      ),
    },
  };
  const circuit = buildCircuit({
    id: "pair",
    parts: [
      { ref: "R1", pins: [{ id: "p1", number: "1" }] },
      { ref: "R2", pins: [{ id: "p1", number: "1" }] },
    ],
    nets: [
      {
        name: "N",
        contacts: [
          { ref: "R1", pin: "p1" },
          { ref: "R2", pin: "p1" },
        ],
      },
    ],
  });
  const anns = ratsnestAnnotations(circuit, twoPart);
  assert.equal(anns.length, 2, "one crosshair per pad the route still has to reach");
  const points = anns
    .map((a) => (a.anchor.type === "topo" ? a.anchor.ref.signature.point : null))
    .sort((a, b) => (a as number[])[0]! - (b as number[])[0]!);
  assert.deepEqual(points, [
    [-4, 2, 3],
    [6, -3, 3],
  ]);
});

test("A LAYER PLANE THAT IS A datumPlane FEATURE places the crosshair — W4's planes ARE features", () => {
  // The single defect that made surface (c) throw on every W4-generated board: `padPoint` resolved
  // `doc.planes` alone, and `generateLayerPlanes` emits `datumPlane` FEATURES that only reach
  // `doc.planes` once something has run `withResolvedDatumPlanes` or a kernel rebuild. Every fixture
  // above puts CU_TOP in `doc.planes`, so reverting the fix to `doc.planes?.[pad.plane] ?? null`
  // survived the whole suite — the repair was real in the source and invisible to the tests.
  //
  // Here the copper layer exists ONLY as a feature, exactly as a generated board holds it.
  const doc: ThreeDDocument = {
    id: "generated",
    name: "generated",
    units: "mm",
    planes: {
      plane_xy: {
        id: "plane_xy",
        name: "Board (XY)",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
    },
    features: {
      dp_fcu: { id: "dp_fcu", name: "F.Cu", type: "datumPlane", base: "plane_xy", offset: 1.6 },
      f_place: onePadPart("f_place", "part_R1", { name: "F.Cu", plane: "dp_fcu" }, [7, 0], 1.6),
    } as unknown as ThreeDDocument["features"],
    parameters: {},
    bodyMeta: {},
  };
  // POSITIVE CONTROL: the plane really is absent from `doc.planes`, so this fixture is the state the
  // defect was about rather than one that happens to hold both.
  assert.equal(doc.planes!["dp_fcu"], undefined);

  const pad = documentPads(doc)[0]!;
  assert.equal(pad.plane, "dp_fcu");
  assert.deepEqual(padPoint(doc, pad), [7, 0, 1.6]);
});

test("ONE ID, TWO ENTRIES: the FEATURE draws the crosshair and the stale materialisation does not", () => {
  // The precedence is the load-bearing half, and it was inverted between the two ends of one pad:
  // `documentPads` minted the (u,v) with `doc.planes` first and `padPoint` drew it with the feature
  // first. A board that has been materialised once and then had its cross-section edited carries BOTH
  // entries under one id — which is exactly the state `resolveDatumPlanes` documents — so the two
  // halves silently disagreed about where a board's copper lives.
  //
  // The stale entry is 5 mm off in x as well as 0.565 mm in z, so a disagreement is a crosshair BESIDE
  // its pad rather than merely at the wrong elevation.
  const doc: ThreeDDocument = {
    id: "both",
    name: "both",
    units: "mm",
    planes: {
      plane_xy: {
        id: "plane_xy",
        name: "Board (XY)",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
      dp_fcu: {
        id: "dp_fcu",
        name: "F.Cu (materialised before the stack edit)",
        origin: [5, 0, 1.5512],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
    },
    features: {
      dp_fcu: { id: "dp_fcu", name: "F.Cu", type: "datumPlane", base: "plane_xy", offset: 0.9862 },
      b_place: onePadPart("b_place", "part_R1", { name: "F.Cu", plane: "dp_fcu" }, [9, 0], 0.9862),
    } as unknown as ThreeDDocument["features"],
    parameters: {},
    bodyMeta: {},
  };
  // POSITIVE CONTROL: both entries exist and they disagree.
  assert.deepEqual(doc.planes!["dp_fcu"]!.origin, [5, 0, 1.5512]);

  const pad = documentPads(doc)[0]!;
  assert.deepEqual(pad.at, [9, 0], "minted in the FEATURE's frame");
  assert.deepEqual(padPoint(doc, pad), [9, 0, 0.9862], "and drawn in the same one");
  // …and the two halves agree, which is the claim. Under the inverted precedence the crosshair landed
  // at [14, 0, 1.5512]: 5 mm from its own pad, on a plane the cross-section no longer states.
  assert.notDeepEqual(padPoint(doc, pad), [14, 0, 1.5512]);
});

test("a hop between LAYERS carries its z — an airwire is not a distance in a plane", () => {
  const top = onePadPart("t_place", "part_R1", LAYER, [0, 0], 1.6);
  const bot = onePadPart("b_place", "part_R2", { name: "B.Cu", plane: "cu_bot" }, [11, 0], 0);
  const doc: ThreeDDocument = {
    id: "b",
    name: "b",
    units: "mm",
    planes: { cu_top: CU_TOP, cu_bot: CU_BOT },
    features: { t_place: top, b_place: bot },
    parameters: {},
    bodyMeta: {},
  };
  const circuit = buildCircuit({
    id: "twolayer",
    parts: [
      { ref: "R1", pins: [{ id: "p1", number: "1" }] },
      { ref: "R2", pins: [{ id: "p1", number: "1" }] },
    ],
    nets: [
      {
        name: "N",
        contacts: [
          { ref: "R1", pin: "p1" },
          { ref: "R2", pin: "p1" },
        ],
      },
    ],
  });
  const diff = ratsnestDiff(circuit, doc);
  assert.equal(diff.airwires.length, 1);
  // (0,0,1.6) to (11,0,0): sqrt(11^2 + 1.6^2) = 11.115754... The PLANAR answer would be 11 exactly,
  // so this number is what separates a 3D airwire from a 2D one.
  assert.ok(
    Math.abs(diff.airwires[0]!.lengthMm - Math.hypot(11, 0, 1.6)) < 1e-9,
    `expected ${Math.hypot(11, 0, 1.6)}, got ${diff.airwires[0]!.lengthMm}`,
  );
  assert.notEqual(diff.airwires[0]!.lengthMm, 11);
});

test("AN ISLAND'S REPRESENTATIVE IS ITS LOWEST PAD ID, so the crosshair does not move on recompute", () => {
  // The source states this invariant in a comment — "the lowest pad id, so the answer does not depend
  // on order" — and no fixture above could see it: every island in them holds exactly ONE intent pad,
  // so `.map(id)[0]` and `.map(id).sort()[0]` are the same value. Measured: deleting the `.sort()`
  // survived the whole suite. WHICH pad an airwire terminates at is WHICH PAD GETS THE CROSSHAIR, so
  // on a real board the crosshair would move between recomputations of an unchanged design — "a
  // picture that changes when nothing changed", which is the failure this whole layer exists to stop.
  //
  // R3 is a three-pad part whose pads 2 and 3 are joined by a bound run, so they are ONE island
  // holding TWO intent pads; the net lists p3 BEFORE p2, so insertion order and sorted order differ.
  const r3: ExternalPartRef = {
    id: "r3_place",
    name: "r3_place",
    type: "externalPart",
    fileName: "r3.step",
    importer: "step",
    placement: placement(0, 0),
    footprint: {
      libId: "Test:3PAD",
      layers: [LAYER],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-2, 0] },
        { terminal: "2", layer: "F.Cu", at: [0, 0] },
        { terminal: "3", layer: "F.Cu", at: [2, 0] },
      ],
      part: "part_R3",
    },
    operation: "new",
  };
  const r4 = chip("r4_place", "part_R4", 20, 0);
  const sketch = traceSketch("join_sketch", { j_a: { x: 0, y: 0 }, j_b: { x: 2, y: 0 } });
  let doc: ThreeDDocument = {
    id: "board",
    name: "board",
    units: "mm",
    planes: { cu_top: CU_TOP },
    features: {
      r3_place: r3,
      [r4.id]: r4,
      join_sketch: sketch,
      join: trace("join", "join_sketch", ["j_a", "j_b"]),
    },
    parameters: {},
    bodyMeta: {},
  };
  const R3_2 = padId("r3_place", "F.Cu", "2");
  const R3_3 = padId("r3_place", "F.Cu", "3");
  for (const [point, pad] of [
    ["j_a", R3_2],
    ["j_b", R3_3],
  ] as const) {
    const outcome = bindTraceEndpoint(doc, { trace: "join", point, hit: { kind: "pad", pad } });
    assert.equal(outcome.kind, "bound", JSON.stringify(outcome));
    if (outcome.kind === "bound") doc = outcome.doc;
  }
  // The fixture's own precondition: pads 2 and 3 really are one island, and 2 sorts below 3.
  const joined = realisedNets(doc).find((n) => n.pads.includes(R3_2));
  assert.ok(joined?.pads.includes(R3_3), "the run must join R3.2 and R3.3 into one island");
  assert.ok(R3_2 < R3_3, "the fixture only means something if 2 sorts below 3");

  const circuit = buildCircuit({
    id: "reps",
    parts: [
      {
        ref: "R3",
        pins: [
          { id: "p1", number: "1" },
          { id: "p2", number: "2" },
          { id: "p3", number: "3" },
        ],
      },
      { ref: "R4", pins: [{ id: "p1", number: "1" }] },
    ],
    // p3 FIRST: insertion order into the island is [pad 3, pad 2] and the sorted answer is pad 2.
    nets: [
      {
        name: "SIG",
        contacts: [
          { ref: "R3", pin: "p3" },
          { ref: "R3", pin: "p2" },
          { ref: "R4", pin: "p1" },
        ],
      },
    ],
  });
  const parts = readParts(circuit);
  const r3Node = parts.find((p) => p.params.ref === "R3")!.node.id;
  const r4Node = parts.find((p) => p.params.ref === "R4")!.node.id;
  doc = {
    ...doc,
    features: {
      ...doc.features,
      r3_place: { ...r3, footprint: { ...r3.footprint!, part: r3Node } },
      r4_place: { ...r4, footprint: { ...r4.footprint!, part: r4Node } },
    },
  };

  const diff = ratsnestDiff(circuit, doc);
  assert.equal(diff.airwires.length, 1, "two islands, so one hop");
  const ends = [diff.airwires[0]!.from, diff.airwires[0]!.to];
  assert.ok(ends.includes(R3_2), `the hop must terminate at the LOWEST pad id, got ${ends}`);
  assert.ok(!ends.includes(R3_3), `pad 3 is not the representative; got ${ends}`);
  // …and the crosshair follows the airwire, which is why the invariant is about pixels.
  const anns = ratsnestAnnotations(circuit, doc);
  const labels = anns.map((a) => (a.anchor.type === "topo" ? a.anchor.ref.label : null));
  assert.ok(labels.includes(R3_2));
  assert.ok(!labels.includes(R3_3));
});

test("a pad whose layer plane is GONE is refused by name — never placed at the origin", () => {
  const doc = board({ withTrace: false });
  const orphaned: ThreeDDocument = { ...doc, planes: {} };
  const pad = { ...documentPads(doc)[0]! };
  assert.throws(() => padPoint(orphaned, pad), RatsnestError);
  assert.throws(
    () => padPoint(orphaned, pad),
    /whose datum plane "cu_top" is neither a named plane of this document nor a datum-plane feature in it/,
  );
  // …and the whole diff refuses rather than drawing a board's worth of crosshairs at (0,0,0) —
  // though by `documentPads`' OWN `TerminalError`, which fires first and says the same thing. Two
  // refusals for one absence is correct here: `padPoint` guards a pad handed to it from anywhere,
  // and the pad census guards the document. Neither substitutes a plane.
  assert.throws(
    () => ratsnestDiff(schematic(), orphaned),
    /datum plane "cu_top" is neither a named plane of this document nor a datum-plane feature in it/,
  );
});

test("COPPER THAT DECLARES NO BINDING IS NAMED — the reason every net on an IMPORT reads unrouted", () => {
  // Realisation is a union-find over DECLARED bindings and nothing else, so a board whose copper
  // carries only net NUMBERS — which is every KiCad import — has NOTHING realised, and this diff
  // correctly and uselessly reports every net unrouted. Drawing those crosshairs without saying why
  // tells a user their finished board is empty. `unbound` is how the surface can say why, and it
  // empties itself the moment the copper carries bindings.
  const drawn = board(); // the run exists and is not snapped
  assert.deepEqual(ratsnestDiff(schematic(), drawn).unbound, ["run"]);
  assert.equal(ratsnestDiff(schematic(), drawn).airwires.length, 1);

  const bound = bindRun(drawn);
  assert.deepEqual(
    ratsnestDiff(schematic(), bound).unbound,
    [],
    "a bound run is not unbound copper",
  );
  assert.equal(ratsnestDiff(schematic(), bound).airwires.length, 0);

  // A board with no copper at all reports an empty list rather than a state: the absence of
  // conductors is not the same claim as conductors that bind nothing.
  assert.deepEqual(ratsnestDiff(schematic(), board({ withTrace: false })).unbound, []);
});

test("a fresh read's markers are the annotations; a STALE read's are none", () => {
  const overlay = new RatsnestOverlay(new DerivedAnnotationLayer());
  const doc = board();
  const fresh = overlay.refresh(schematic(), doc).read;
  assert.equal(fresh.status, "fresh");
  assert.equal(ratsnestMarkers(fresh).length, 2);

  // Move the 3D half without refreshing: W11 kills the entry and the read that comes back is stale.
  const bound = bindRun(doc);
  const stale = overlay.read(bound);
  assert.equal(stale?.status, "stale");
  assert.deepEqual(ratsnestMarkers(stale), []);
  assert.deepEqual(ratsnestMarkers(undefined), []);
});
