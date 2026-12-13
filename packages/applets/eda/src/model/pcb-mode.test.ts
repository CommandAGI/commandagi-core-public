/**
 * PCB MODE + PLANAR AUTOPLACEMENT — clauses 2 and 4 of the W7/W8 acceptance bar.
 *
 * The cross-section is the same published JLCPCB `JLC04161H-7628` four-layer 1.6 mm stackup
 * `layer-planes.test.ts` is anchored on, for the same reason: an offset read back from this code
 * proves nothing, and a board whose every plane sat at z = 0 would pass a test that only counted.
 *
 * The autoplacement clauses are anchored on properties the OPTIMISER's published objective already
 * guarantees, never on the numbers a particular seed produces: an overlapping pair separates, the
 * ratsnest total falls, a pinned part does not move, and — the clause itself — every one of those
 * outcomes is expressed as a MATE PARAMETER, so `unheldComponents` is empty afterwards and the next
 * rebuild changes nothing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type {
  ExternalPartRef,
  ThreeDDocument,
} from "@commandagi/3d-core/types";
import { addFeature } from "@commandagi/3d-core/document";
import { documentPads, padId } from "@commandagi/3d-core/terminals";
import {
  applyPlanarMates,
  planarMateOf,
  planarMates,
  setPlanarMateParams,
  unheldComponents,
} from "@commandagi/3d-core/planar-mate";
import { pcbBandOf } from "@commandagi/3d-core/pcb-bands";

import { derivedLayers, generateLayerPlanes, pcbLayerRows, setLayerVisible } from "./layer-planes";
import type { LayerStack, StackLayer } from "./layer-stack";
import { componentMateId, enterPcbMode, holdFootprintsOnLayerPlanes } from "./pcb-mode";
import {
  PlanarAutoplaceError,
  footprintCourtyard,
  optimizePlanarPlacement,
  planarAutoplaceProblem,
} from "./planar-autoplace";

/* ── the fixture ─────────────────────────────────────────────────────────────────────────────────── */

const JLC_CORE: StackLayer[] = [
  { name: "F.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1 },
  { name: "PP1", role: "dielectric", ply: "prepreg", thickness: 0.2104 },
  { name: "In1.Cu", role: "conductor", thickness: 0.0152, copperWeightOz: 0.5 },
  { name: "CORE", role: "dielectric", ply: "core", thickness: 1.065 },
  { name: "In2.Cu", role: "conductor", thickness: 0.0152, copperWeightOz: 0.5 },
  { name: "PP2", role: "dielectric", ply: "prepreg", thickness: 0.2104 },
  { name: "B.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1 },
];

function stack(): LayerStack {
  return {
    id: "jlc04161h",
    domain: "pcb",
    units: "mm",
    layers: [
      { name: "F.SilkS", role: "silkscreen" },
      ...JLC_CORE.map((l) => ({ ...l })),
    ],
  };
}

const AT_XY = { base: "plane_xy", datumOffsetMm: 0 };

function emptyDoc(): ThreeDDocument {
  return {
    id: "doc",
    name: "Board",
    units: "mm",
    planes: {
      plane_xy: {
        id: "plane_xy",
        name: "Board (XY)",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
        builtin: "XY",
      },
    },
    features: {},
    parameters: {},
    bodyMeta: {},
  };
}

const planeIdOf = (name: string): string => {
  const layer = derivedLayers(stack()).find((l) => l.name === name);
  assert.ok(layer?.planeId, `${name} has no plane`);
  return layer.planeId;
};

/** An 0805-ish two-pad part, positioned in WORLD coordinates like a fresh import would be. */
function part(id: string, at: [number, number, number], layer = "F.Cu"): ExternalPartRef {
  return {
    id,
    name: id.toUpperCase(),
    type: "externalPart",
    fileName: `${id}.3d.tsx`,
    placement: { position: at, quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      libId: "Resistor_SMD:R_0805_2012Metric",
      layers: [{ name: layer, plane: planeIdOf(layer) }],
      pads: [
        { terminal: "1", layer, at: [-1, 0], size: [1.2, 1.4] },
        { terminal: "2", layer, at: [1, 0], size: [1.2, 1.4] },
      ],
    },
    operation: "new",
  };
}

function board(parts: ExternalPartRef[] = []): ThreeDDocument {
  let doc = emptyDoc();
  for (const p of parts) doc = addFeature(doc, p as never);
  return doc;
}

/* ── CLAUSE 2 — layer enable/disable drives the W4 tag groups, with the stack's order and colour ─── */

test("clause 2 — entering PCB mode produces the layer list, ordered and coloured BY THE STACK", () => {
  const entry = enterPcbMode(board(), stack(), AT_XY);
  const rows = pcbLayerRows(stack(), entry.doc.semanticVisibility);

  // Top-first, straight off the cross-section — silkscreen above F.Cu above the inner layers.
  assert.deepEqual(
    rows.map((r) => r.name),
    ["F.SilkS", "F.Cu", "In1.Cu", "In2.Cu", "B.Cu"],
  );
  // Every drawn-on layer is generated and visible; only conductors are sketchable.
  assert.ok(rows.every((r) => r.generated && r.visible));
  assert.deepEqual(
    rows.filter((r) => r.sketchable).map((r) => r.name),
    ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"],
  );
  // The colour is the stack's, and the F.Cu answer is KiCad's published one.
  assert.equal(rows.find((r) => r.name === "F.Cu")!.color.toLowerCase(), "#c83434");
  // The offsets are the published stackup's partial sums, computed BY HAND. The datum is the
  // BOTTOM conductor (`docs/records/decisions/…-the-layer-datum-is-the-bottom-copper…`), so B.Cu's bottom
  // face is 0 and every offset is the plies BELOW that layer's own bottom face:
  //   In1.Cu = B.Cu(0.035) + PP2(0.2104) + In2.Cu(0.0152) + CORE(1.065) = 1.3256 mm
  //   F.Cu   = that + In1.Cu(0.0152) + PP1(0.2104)                      = 1.5512 mm
  // and F.Cu's own 0.035 mm foil on top makes the 1.5862 mm the transcription check pins.
  const offsetOf = (name: string) => rows.find((r) => r.name === name)!.offsetMm!;
  assert.ok(
    Math.abs(offsetOf("In1.Cu") - (0.035 + 0.2104 + 0.0152 + 1.065)) < 1e-12,
    `In1.Cu at ${offsetOf("In1.Cu")}`,
  );
  assert.ok(Math.abs(offsetOf("B.Cu") - 0) < 1e-12, `B.Cu at ${offsetOf("B.Cu")}`);
  assert.ok(
    Math.abs(offsetOf("F.Cu") - (offsetOf("In1.Cu") + 0.0152 + 0.2104)) < 1e-12,
    `F.Cu at ${offsetOf("F.Cu")}`,
  );
});

test("clause 2 — the eye toggles the W4 tag group, and nothing else changes", () => {
  const entry = enterPcbMode(board([part("r1", [10, 0, 0])]), stack(), AT_XY);
  const before = pcbLayerRows(stack(), entry.doc.semanticVisibility);
  assert.ok(before.every((r) => r.visible));

  const hidden = setLayerVisible(entry.doc, stack(), "In1.Cu", false);
  const after = pcbLayerRows(stack(), hidden.semanticVisibility);
  assert.deepEqual(
    after.filter((r) => !r.visible).map((r) => r.name),
    ["In1.Cu"],
  );
  // ORDER AND COLOUR ARE UNCHANGED — the eye lives on the tag group, the order comes from the stack.
  assert.deepEqual(after.map((r) => r.name), before.map((r) => r.name));
  assert.deepEqual(after.map((r) => r.color), before.map((r) => r.color));
  // Geometry, features and mates are untouched: visibility is a view preference, not an edit.
  assert.deepEqual(hidden.features, entry.doc.features);
  assert.deepEqual(hidden.planes, entry.doc.planes);
  assert.deepEqual(planarMates(hidden), planarMates(entry.doc));
});

/* ── W7 — "Add Planes", then hold the footprints ─────────────────────────────────────────────────── */

test("W7 — entering the mode holds every placed footprint on its layer plane, and MOVES NOTHING", () => {
  const doc = board([part("r1", [10, 0, 0]), part("r2", [25, 8, 0], "B.Cu")]);
  const entry = enterPcbMode(doc, stack(), AT_XY);

  assert.deepEqual(entry.held.map((h) => [h.component, h.layer, h.plane]), [
    ["r1", "F.Cu", planeIdOf("F.Cu")],
    ["r2", "B.Cu", planeIdOf("B.Cu")],
  ]);
  assert.deepEqual(entry.skipped, []);
  assert.equal(planarMateOf(entry.doc, "r1")!.id, componentMateId("r1"));

  // The mate RECORDS where the part already was; it does not decide where it goes. r1 was at
  // (10, 0) in world and F.Cu's plane is the datum, so u = 10, v = 0.
  const r1 = planarMateOf(entry.doc, "r1")!;
  assert.equal(r1.u, 10);
  assert.equal(r1.v, 0);
  assert.equal(r1.rotationDeg, 0);
  // r2 is on B.Cu, whose plane is the datum itself (offset 0 from `plane_xy`, since the datum
  // conductor is the BOTTOM copper). Its placement is snapped onto that plane — the constraint
  // doing its job on the gesture that establishes it — and its in-plane parameters are what it had.
  const r2 = planarMateOf(entry.doc, "r2")!;
  assert.equal(r2.u, 25);
  assert.equal(r2.v, 8);
  const r2Place = (entry.doc.features.r2 as ExternalPartRef).placement;
  assert.ok(Math.abs(r2Place.position[2] - 0) < 1e-12, `r2 z = ${r2Place.position[2]}`);
  assert.deepEqual([r2Place.position[0], r2Place.position[1]], [25, 8]);
  // …while F.Cu's plane is 1.5512 mm up, so a part on the top copper is placed there, not at z = 0.
  const r1Place = (entry.doc.features.r1 as ExternalPartRef).placement;
  assert.ok(Math.abs(r1Place.position[2] - 1.5512) < 1e-12, `r1 z = ${r1Place.position[2]}`);

  // Held means held: nothing is unheld, and a rebuild is a no-op.
  assert.deepEqual(unheldComponents(entry.doc), []);
  assert.equal(applyPlanarMates(entry.doc), entry.doc);
  // And the bands are recorded.
  assert.equal(pcbBandOf(entry.doc, entry.doc.features.r1!), "pcb_terminals");
  // The generated datum planes are band ① base objects and the two parts are band ②.
  assert.deepEqual(entry.doc.presentation?.groups?.map((g) => g.id), ["pcb_base", "pcb_terminals"]);
  assert.deepEqual(
    entry.doc.presentation?.groups?.find((g) => g.id === "pcb_terminals")?.members,
    ["r1", "r2"],
  );
});

test("W7 — entering the mode twice is idempotent", () => {
  const once = enterPcbMode(board([part("r1", [10, 0, 0])]), stack(), AT_XY);
  const twice = enterPcbMode(once.doc, stack(), AT_XY);
  assert.deepEqual(twice.doc, once.doc);
  assert.deepEqual(twice.held, once.held);
  assert.equal(planarMates(twice.doc).length, 1);
});

test("W7 — a component the mode cannot hold is REPORTED, with the reason, never skipped in silence", () => {
  let doc = board();
  // Mechanical: no footprint at all. Holds nothing, and that is a declaration rather than a defect.
  doc = addFeature(doc, {
    id: "screw",
    name: "M3",
    type: "externalPart",
    fileName: "m3.3d.tsx",
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    operation: "new",
  } as never);
  // On a layer the stack does not declare.
  doc = addFeature(doc, { ...part("ghost", [0, 0, 0]), footprint: {
    layers: [{ name: "In9.Cu", plane: "plane_nope" }],
    pads: [{ terminal: "1", layer: "In9.Cu", at: [0, 0] }],
  } } as never);
  // On a layer that is not a conductor — a silkscreen earns a tag and no plane.
  doc = addFeature(doc, { ...part("legend", [0, 0, 0]), footprint: {
    layers: [{ name: "F.SilkS", plane: "plane_silk" }],
    pads: [{ terminal: "1", layer: "F.SilkS", at: [0, 0] }],
  } } as never);
  // MOULDED: the layer ref declares no plane at all (W16's curved-surface conductor).
  doc = addFeature(doc, { ...part("moulded", [0, 0, 0]), footprint: {
    layers: [{ name: "F.Cu" }],
    pads: [{ terminal: "1", layer: "F.Cu", at: [0, 0] }],
  } } as never);

  const entry = enterPcbMode(doc, stack(), AT_XY);
  assert.deepEqual(entry.held, []);
  const reasons = new Map(entry.skipped.map((s) => [s.component, s.reason]));
  assert.equal(reasons.has("screw"), false, "a mechanical placement declares no footprint at all");
  assert.match(reasons.get("ghost")!, /does not declare/);
  assert.match(reasons.get("legend")!, /not a conductor/);
  assert.match(reasons.get("moulded")!, /UNWRAPPED curved surface/);
  assert.equal(entry.skipped.length, 3);
});

test("W7 — holding is independent of the plane generator having run in the same call", () => {
  // `holdFootprintsOnLayerPlanes` needs the planes to EXIST; on a bare document it says so rather
  // than inventing them, which is the honest half of "run the generator first".
  const bare = holdFootprintsOnLayerPlanes(board([part("r1", [10, 0, 0])]), stack());
  assert.deepEqual(bare.held, []);
  assert.match(bare.skipped[0]!.reason, /this document does not carry/);
});

test("REPAIR — W7 holds on a GENERATED but UNMATERIALISED plane, the state W4 actually leaves", () => {
  // W4's generator authors datum-plane FEATURES; `doc.planes` is a MATERIALISATION of them, written
  // by `withResolvedDatumPlanes`. This function read `doc.planes` raw, so on the document the
  // generator actually produces — features, no materialisation — it reported every component as
  // "this document does not carry that plane" while `addPlanarMate` two lines later would have
  // resolved it happily. The guard and the deriver disagreeing about the same document is the seam
  // `model/datum-planes.ts` exists to close, and it was reopened here.
  const generated = generateLayerPlanes(board([part("r1", [10, 0, 0])]), stack(), AT_XY);
  assert.equal(
    generated.doc.planes?.[planeIdOf("F.Cu")],
    undefined,
    "the generator writes FEATURES, and this is the state it leaves",
  );
  assert.ok(
    Object.values(generated.doc.features).some(
      (f) => f?.type === "datumPlane" && f.id === planeIdOf("F.Cu"),
    ),
  );

  const held = holdFootprintsOnLayerPlanes(generated.doc, stack());
  assert.deepEqual(held.skipped, []);
  assert.deepEqual(held.held.map((h) => [h.component, h.plane]), [["r1", planeIdOf("F.Cu")]]);
  // …and it lands at the elevation the FEATURE derives, not at the origin.
  const place = (held.doc.features.r1 as ExternalPartRef).placement;
  assert.ok(Math.abs(place.position[2] - 1.5512) < 1e-12, `r1 z = ${place.position[2]}`);
});

test("REPAIR — a footprint that MOVES LAYER re-plants the mate, and `held` says what the mate holds", () => {
  // MEASURED before the fix: R1 held on F.Cu, its footprint edited to B.Cu, the mode re-entered.
  // `held` reported the B.Cu plane; the mate still held the F.Cu one; the placement stayed at
  // F.Cu's 1.5512 mm; and `unheldComponents` returned [] because the derived placement was
  // self-consistent with the STALE plane. A nearest fit reported as a success, invisible to the one
  // guard the acceptance bar leans on. `holdFootprintsOnLayerPlanes` re-projects against the NEW
  // plane, so it must WRITE that plane too.
  const first = enterPcbMode(board([part("r1", [10, 4, 0])]), stack(), AT_XY);
  assert.equal(planarMateOf(first.doc, "r1")!.plane, planeIdOf("F.Cu"));

  const moved: ThreeDDocument = {
    ...first.doc,
    features: {
      ...first.doc.features,
      r1: { ...(first.doc.features.r1 as ExternalPartRef), footprint: part("r1", [0, 0, 0], "B.Cu").footprint },
    },
  };
  const again = enterPcbMode(moved, stack(), AT_XY);

  assert.deepEqual(again.held.map((h) => [h.layer, h.plane]), [["B.Cu", planeIdOf("B.Cu")]]);
  const mate = planarMateOf(again.doc, "r1")!;
  assert.equal(mate.plane, planeIdOf("B.Cu"), "the mate holds the plane `held` reported");
  // B.Cu's plane is the datum, so the part is now on the bottom copper at z = 0 — not still up at
  // F.Cu's 1.5512 mm with a report claiming otherwise.
  const place = (again.doc.features.r1 as ExternalPartRef).placement;
  assert.ok(Math.abs(place.position[2]) < 1e-12, `r1 z = ${place.position[2]}`);
  // The in-plane parameters are carried across unchanged: a layer change is not a move.
  assert.equal(mate.u, 10);
  assert.equal(mate.v, 4);
  assert.deepEqual(unheldComponents(again.doc), []);
});

test("REPAIR — a BOTTOM-MOUNTED part keeps its side, and the mode does not silently flip it", () => {
  // The `side` parameter is the one of the four that no test reached: every fixture part sat
  // face-up, so `side: 1 as const` in place of the projection SURVIVED the whole suite. A KiCad
  // B.Cu footprint is placed with a 180° rotation about X (`componentPlacement` in
  // `lib/model/board-3d-bridge.ts` does exactly that), i.e. its local Z points into the board.
  const flipped: ExternalPartRef = {
    ...part("r2", [25, 8, 0], "B.Cu"),
    // 180° about X: [x, y, z, w] = [1, 0, 0, 0].
    placement: { position: [25, 8, 0], quaternion: [1, 0, 0, 0], scale: 1 },
  };
  const entry = enterPcbMode(board([flipped]), stack(), AT_XY);
  assert.deepEqual(entry.skipped, []);
  assert.equal(planarMateOf(entry.doc, "r2")!.side, -1, "held FACE DOWN, on the bottom copper");

  // And the derived pose is still flipped — a mirrored footprint's pads are the mirror image, so a
  // part silently turned face-up would put every pad on the wrong side of its own origin.
  const place = (entry.doc.features.r2 as ExternalPartRef).placement;
  const q = place.quaternion;
  assert.ok(Math.abs(Math.abs(q[0]) - 1) < 1e-12 && Math.abs(q[3]) < 1e-12, `q = ${q.join(", ")}`);
  assert.deepEqual(unheldComponents(entry.doc), []);

  // A face-UP part on the same plane is side +1 — the control that keeps this from passing on a
  // constant.
  const up = enterPcbMode(board([part("r3", [25, 8, 0], "B.Cu")]), stack(), AT_XY);
  assert.equal(planarMateOf(up.doc, "r3")!.side, 1);
});

test("REPAIR — the copper layer is the one the PADS name, not whichever the footprint lists first", () => {
  // `footprintLayer` scans the pads and falls back to `layers[0]` only when no pad names a declared
  // layer. Deleting that scan — so a footprint always takes `layers[0]` — SURVIVED the whole suite,
  // because every fixture declares exactly one layer. A real two-sided part (a through-hole
  // connector, or any footprint whose `layers` carries both faces) is the case that separates them.
  const twoSided: ExternalPartRef = {
    ...part("j1", [12, 3, 0]),
    footprint: {
      libId: "Connector:Conn_01x02",
      // F.Cu is declared FIRST and no pad is on it: the pads are all on B.Cu.
      layers: [
        { name: "F.Cu", plane: planeIdOf("F.Cu") },
        { name: "B.Cu", plane: planeIdOf("B.Cu") },
      ],
      pads: [
        { terminal: "1", layer: "B.Cu", at: [-1.27, 0], size: [1.7, 1.7] },
        { terminal: "2", layer: "B.Cu", at: [1.27, 0], size: [1.7, 1.7] },
      ],
    },
  };
  const entry = enterPcbMode(board([twoSided]), stack(), AT_XY);
  assert.deepEqual(entry.held.map((h) => [h.layer, h.plane]), [["B.Cu", planeIdOf("B.Cu")]]);
  const place = (entry.doc.features.j1 as ExternalPartRef).placement;
  assert.ok(Math.abs(place.position[2]) < 1e-12, `j1 z = ${place.position[2]}`);

  // The fallback is still there and still means something: a footprint whose pads name NO declared
  // layer takes `layers[0]`, because that is the only statement it makes.
  const undeclared: ExternalPartRef = {
    ...twoSided,
    id: "j2",
    footprint: {
      ...twoSided.footprint!,
      pads: [{ terminal: "1", layer: "F.Paste", at: [0, 0], size: [1, 1] }],
    },
  };
  const other = enterPcbMode(board([undeclared]), stack(), AT_XY);
  assert.deepEqual(other.held.map((h) => h.layer), ["F.Cu"]);
});

/* ── CLAUSE 4 — THE OPTIMIZER'S OUTPUT IS MATE PARAMETERS ────────────────────────────────────────── */

const NETS = {
  [padId("r1", "F.Cu", "2")]: "N1",
  [padId("r2", "F.Cu", "1")]: "N1",
  [padId("r2", "F.Cu", "2")]: "N2",
  [padId("r3", "F.Cu", "1")]: "N2",
};

function threePartBoard(): ThreeDDocument {
  // Three parts stacked ON TOP of one another at the origin — a maximally overlapping start, so the
  // optimiser has something the objective can obviously improve.
  return enterPcbMode(
    board([part("r1", [0, 0, 0]), part("r2", [0.2, 0, 0]), part("r3", [0.4, 0, 0])]),
    stack(),
    AT_XY,
  ).doc;
}

const AUTOPLACE = {
  plane: planeIdOf("F.Cu"),
  board: { minX: 0, minY: 0, maxX: 40, maxY: 30 },
  courtyardClearanceMm: 0.25,
  nets: NETS,
  placer: { seed: 7 },
};

test("clause 4 — the decision variables ARE the mate parameters, read and written", () => {
  const doc = threePartBoard();
  const problem = planarAutoplaceProblem(doc, AUTOPLACE);

  // READ: every footprint's {x, y, rot} is its mate's {u, v, rotationDeg}, not a projection of the
  // placement. Move a mate and the problem moves with it.
  assert.deepEqual(
    problem.footprints.map((f) => [f.id, f.x, f.y, f.rot]),
    planarMates(doc).map((m) => [m.component, m.u, m.v, m.rotationDeg]),
  );
  // The courtyard is the pad bbox (2 mm × 1.4 mm for this land pattern: −1.6…+1.6 by −0.7…+0.7)
  // grown by the stated clearance on every side.
  assert.ok(Math.abs(problem.footprints[0]!.w - (3.2 + 0.5)) < 1e-12, `w = ${problem.footprints[0]!.w}`);
  assert.ok(Math.abs(problem.footprints[0]!.h - (1.4 + 0.5)) < 1e-12, `h = ${problem.footprints[0]!.h}`);
  // Nets arrive as numbers, deterministically ordered by NAME so a run is reproducible.
  assert.deepEqual([...problem.netNumbers], [["N1", 0], ["N2", 1]]);
  assert.deepEqual(problem.footprints.map((f) => f.nets), [[0], [0, 1], [1]]);
});

test("REPAIR — the courtyard's OFFSET from the part origin survives, for an asymmetric land pattern", () => {
  // `(u, v)` is the part ORIGIN; the courtyard is the box the PADS occupy. For anything not
  // symmetric about its origin those are different points, and this function returned the extents
  // and DISCARDED the offset while the placer centred every courtyard on `(x, y)`.
  //
  // THE ANCHOR IS A PUBLISHED LAND PATTERN, not this code's output: KiCad's
  // `PinHeader_1x02_P2.54mm_Vertical` puts its ORIGIN ON PAD 1 and pad 2 one 2.54 mm pitch away,
  // with 1.7 mm square pads. So the pad bounding box runs 0 − 0.85 … 2.54 + 0.85 in v and its
  // centre is exactly HALF A PITCH from the origin — 1.27 mm — whatever the pad size is.
  const header = [
    { at: [0, 0] as [number, number], size: [1.7, 1.7] as [number, number] },
    { at: [0, 2.54] as [number, number], size: [1.7, 1.7] as [number, number] },
  ];
  const courtyard = footprintCourtyard(header, 0.25, "j1");
  assert.deepEqual(courtyard.offsetMm, [0, 2.54 / 2]);
  assert.ok(Math.abs(courtyard.widthMm - (1.7 + 0.5)) < 1e-12, `w = ${courtyard.widthMm}`);
  assert.ok(Math.abs(courtyard.heightMm - (2.54 + 1.7 + 0.5)) < 1e-12, `h = ${courtyard.heightMm}`);

  // A part symmetric about its origin still reports no offset — the control that stops this passing
  // on a constant, and the reason the two 0805 fixtures could not see the defect.
  assert.deepEqual(footprintCourtyard(part("r1", [0, 0, 0]).footprint!.pads, 0.25, "r1").offsetMm, [0, 0]);
});

test("REPAIR — the optimiser keeps the asymmetric part's COURTYARD on the board, not its origin", () => {
  // The end-to-end half, and the one that would have caught it: the off-board term and the seed
  // pass's legalisation both reason about the courtyard. With the offset discarded, a part whose
  // ORIGIN is inside the outline is declared inside while most of its copper hangs over the edge.
  //
  // The assertion is against the BOARD OUTLINE — an input — rather than against any number this run
  // produces. The placer keeps the courtyard, not the origin, inside the outline.
  const headerPads = [
    { terminal: "1", layer: "F.Cu", at: [0, 0] as [number, number], size: [1.7, 1.7] as [number, number] },
    { terminal: "2", layer: "F.Cu", at: [8, 0] as [number, number], size: [1.7, 1.7] as [number, number] },
  ];
  const asymmetric = (id: string, at: [number, number, number]): ExternalPartRef => ({
    ...part(id, at),
    footprint: {
      libId: "Connector:Conn_01x02_long",
      layers: [{ name: "F.Cu", plane: planeIdOf("F.Cu") }],
      pads: headerPads,
    },
  });

  const bounds = { minX: 0, minY: 0, maxX: 20, maxY: 20 };
  // Both origins START inside the outline and both courtyards hang off its right-hand edge.
  const doc = enterPcbMode(
    board([asymmetric("j1", [19, 4, 0]), asymmetric("j2", [19, 12, 0])]),
    stack(),
    AT_XY,
  ).doc;

  const run = optimizePlanarPlacement(doc, {
    plane: planeIdOf("F.Cu"),
    board: bounds,
    courtyardClearanceMm: 0.25,
    placer: { seed: 3 },
  });

  const courtyard = footprintCourtyard(headerPads, 0.25, "j1");
  const halfW = courtyard.widthMm / 2;
  for (const mate of planarMates(run.doc)) {
    // The courtyard centre is the origin plus the offset, rotated by the part's own spin — the same
    // convention `planarPlacement` places a pad with.
    const a = (mate.rotationDeg * Math.PI) / 180;
    const cx = mate.u + courtyard.offsetMm[0] * Math.cos(a) - courtyard.offsetMm[1] * Math.sin(a);
    const cy = mate.v + courtyard.offsetMm[0] * Math.sin(a) + courtyard.offsetMm[1] * Math.cos(a);
    const rot90 = Math.abs(Math.round(mate.rotationDeg / 90) % 2) === 1;
    const hx = rot90 ? courtyard.heightMm / 2 : halfW;
    const hy = rot90 ? halfW : courtyard.heightMm / 2;
    assert.ok(
      cx - hx >= bounds.minX - 1e-6 && cx + hx <= bounds.maxX + 1e-6,
      `${mate.component}: courtyard [${cx - hx}, ${cx + hx}] is not inside [0, 20] (u = ${mate.u})`,
    );
    assert.ok(cy - hy >= bounds.minY - 1e-6 && cy + hy <= bounds.maxY + 1e-6, `${mate.component} in v`);
  }
  // And it is still a MATE result: nothing was written behind the constraint's back.
  assert.deepEqual(unheldComponents(run.doc), []);
});

test("clause 4 — the decision variables track the MATE even where they differ from the placement", () => {
  // ADVERSARIAL TO THE COINCIDENCE. On a board sitting on the world XY plane with the world x-axis,
  // a mate's (u, v) and its placement's (x, y) are the SAME NUMBERS — so the assertion above cannot
  // tell "reads the mate" from "reads the placement", and a mutation swapping them SURVIVED it.
  // Anchor the cross-section on a plane that is shifted AND turned instead: its U axis is world +y
  // and its V axis is world −x, so u and v are a different pair of numbers from x and y.
  let doc = emptyDoc();
  doc.planes.plane_board = {
    id: "plane_board",
    name: "Board datum",
    origin: [5, -3, 0],
    normal: [0, 0, 1],
    xAxis: [0, 1, 0],
  };
  doc = addFeature(doc, part("r1", [0, 0, 0]) as never);
  doc = addFeature(doc, part("r2", [0, 0, 0]) as never);
  const entry = enterPcbMode(doc, stack(), { base: "plane_board", datumOffsetMm: 0 });
  let held = entry.doc;
  // Put r1 somewhere the two coordinate systems disagree about, and turn it.
  held = setPlanarMateParams(held, "r1", { u: 12, v: 7, rotationDeg: 90 });

  const mate = planarMateOf(held, "r1")!;
  const placement = (held.features.r1 as ExternalPartRef).placement;
  // U = world +y and V = world −x, so the world position is (5 − 7, −3 + 12) = (−2, 9). The pair the
  // optimiser must see is (12, 7), not (−2, 9).
  assert.ok(Math.abs(placement.position[0] - -2) < 1e-9, `x = ${placement.position[0]}`);
  assert.ok(Math.abs(placement.position[1] - 9) < 1e-9, `y = ${placement.position[1]}`);

  const problem = planarAutoplaceProblem(held, {
    plane: planeIdOf("F.Cu"),
    board: { minX: -50, minY: -50, maxX: 50, maxY: 50 },
    courtyardClearanceMm: 0.25,
  });
  const r1 = problem.footprints.find((f) => f.id === "r1")!;
  assert.equal(r1.x, mate.u);
  assert.equal(r1.y, mate.v);
  assert.equal(r1.rot, mate.rotationDeg);
  assert.deepEqual([r1.x, r1.y, r1.rot], [12, 7, 90]);
  assert.notEqual(r1.x, placement.position[0]);
  assert.notEqual(r1.y, placement.position[1]);
});

test("clause 4 — the optimiser's result is written as MATE PARAMETERS, and nothing is unheld", () => {
  const doc = threePartBoard();
  const run = optimizePlanarPlacement(doc, AUTOPLACE);

  // THE CLAUSE. Every component moved, and every one is still held: the run wrote mate parameters,
  // not placements. An optimiser that wrote `feature.placement` would leave all three here.
  assert.deepEqual(unheldComponents(run.doc), []);
  // …which is the same thing as saying the next rebuild changes nothing.
  assert.equal(applyPlanarMates(run.doc), run.doc);

  // The mates really did move, and the placements followed them.
  for (const move of run.moves) {
    const mate = planarMateOf(run.doc, move.component)!;
    assert.equal(mate.u, move.to.u);
    assert.equal(mate.v, move.to.v);
    assert.equal(mate.rotationDeg, move.to.rotationDeg);
    const placement = (run.doc.features[move.component] as ExternalPartRef).placement;
    assert.ok(Math.abs(placement.position[0] - mate.u) < 1e-9);
    assert.ok(Math.abs(placement.position[1] - mate.v) < 1e-9);
  }
  assert.equal(run.moves.length, 3);

  // And the PADS moved with them — the whole point of the pose being derived.
  const padsBefore = new Map(documentPads(doc).map((p) => [p.id, p.at]));
  const padsAfter = new Map(documentPads(run.doc).map((p) => [p.id, p.at]));
  assert.notDeepEqual(padsAfter.get(padId("r3", "F.Cu", "1")), padsBefore.get(padId("r3", "F.Cu", "1")));
});

test("clause 4 — the objective improves: the overlapping stack separates and the ratsnest shortens", () => {
  const run = optimizePlanarPlacement(threePartBoard(), AUTOPLACE);
  // Anchored on the OPTIMISER's own published objective, not on this run's numbers: three courtyards
  // stacked on the origin overlap, and a placement that improved must have separated them.
  assert.ok(run.result.before.overlap > 0, "the fixture must actually start overlapping");
  assert.ok(
    run.result.after.overlap < run.result.before.overlap,
    `overlap ${run.result.before.overlap} → ${run.result.after.overlap}`,
  );
  assert.ok(run.result.after.total < run.result.before.total);
  assert.ok(run.improvement > 0);
  // Every part is inside the outline it was given.
  for (const p of run.result.placements) {
    assert.ok(p.x >= 0 && p.x <= 40 && p.y >= 0 && p.y <= 30, `${p.ref} at ${p.x}, ${p.y}`);
  }
});

test("clause 4 — a PINNED component's mate is not moved, and it anchors the rest", () => {
  const doc = threePartBoard();
  const pinned = { ...AUTOPLACE, intent: { r1: 1 } };
  const run = optimizePlanarPlacement(doc, pinned);
  const before = planarMateOf(doc, "r1")!;
  const after = planarMateOf(run.doc, "r1")!;
  assert.equal(after.u, before.u);
  assert.equal(after.v, before.v);
  assert.equal(after.rotationDeg, before.rotationDeg);
  // The others did move, so the pin is a constraint rather than a stalled run.
  assert.ok(run.moves.some((m) => m.component !== "r1" && (m.from.u !== m.to.u || m.from.v !== m.to.v)));
});

test("clause 4 — the run is DETERMINISTIC for a given seed and document", () => {
  const doc = threePartBoard();
  const a = optimizePlanarPlacement(doc, AUTOPLACE);
  const b = optimizePlanarPlacement(doc, AUTOPLACE);
  assert.deepEqual(planarMates(a.doc), planarMates(b.doc));
});

test("clause 4 — the problem refuses what it cannot state, by name", () => {
  const doc = threePartBoard();
  assert.throws(
    () => planarAutoplaceProblem(doc, { ...AUTOPLACE, plane: "plane_missing" }),
    /not in this document/,
  );
  assert.throws(
    () => planarAutoplaceProblem(doc, { ...AUTOPLACE, nets: { "nope#1@F.Cu": "N1" } }),
    /does not produce/,
  );
  assert.throws(
    () => planarAutoplaceProblem(doc, { ...AUTOPLACE, courtyardClearanceMm: Number.NaN }),
    PlanarAutoplaceError,
  );
  assert.throws(
    () => footprintCourtyard([], 0.25, "empty"),
    /no pads, so it has no extent/,
  );
  // No mate on the plane means nothing to optimise, and that is said rather than returned as an
  // improvement of zero. The planes EXIST here — only the constraints are missing — so this is the
  // refusal it claims to be rather than the plane lookup failing first.
  const empty = enterPcbMode(board(), stack(), AT_XY).doc;
  assert.ok(empty.planes?.[AUTOPLACE.plane], "the plane must exist for this to test what it says");
  assert.throws(
    () => optimizePlanarPlacement(empty, { ...AUTOPLACE, nets: {} }),
    /Enter PCB mode first/,
  );
});

test("clause 4 — a component held on a DIFFERENT plane does not take part", () => {
  const doc = enterPcbMode(
    board([part("r1", [0, 0, 0]), part("r2", [1, 0, 0]), part("b1", [5, 5, 0], "B.Cu")]),
    stack(),
    AT_XY,
  ).doc;
  const twoNets = {
    ...AUTOPLACE,
    nets: {
      [padId("r1", "F.Cu", "2")]: "N1",
      [padId("r2", "F.Cu", "1")]: "N1",
      [padId("b1", "B.Cu", "1")]: "N2",
    },
  };
  const problem = planarAutoplaceProblem(doc, twoNets);
  assert.deepEqual(problem.footprints.map((f) => f.id), ["r1", "r2"]);
  const run = optimizePlanarPlacement(doc, twoNets);
  assert.deepEqual(planarMateOf(run.doc, "b1"), planarMateOf(doc, "b1"));
});
