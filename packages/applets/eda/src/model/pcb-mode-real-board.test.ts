/**
 * PCB MODE ON A REAL BOARD — the caller-grade half of W7/W8, on a file nobody here wrote.
 *
 * `src/model/__fixtures__/interf_u.kicad_pcb` is a KiCad demo, downloaded unmodified: 25 footprints,
 * 174 nets, 731 segments, 84 vias and a zone. See that directory's README and
 * `kicad-roundtrip.test.ts`, which anchors its counts on the file's own raw s-expressions.
 *
 * Every other PCB-mode test builds its document in memory. Three adversarial verifiers made the same
 * measurement about that, in three shapes, and they were right at the time:
 *
 *   • "on the only documents production can produce it reports nothing at all and holds nothing at
 *     all" — `projectPcbToThreeD` authored no `ComponentFootprint`, so `holdFootprintsOnLayerPlanes`
 *     took its silent `continue` for every component and returned `held: []`, `skipped: []`;
 *   • "the fixture is a symmetric 0805, which is precisely why the mutation was KILLED" — both
 *     autoplacement fixtures had their pads at −1 and +1 about the origin, so the courtyard's OFFSET
 *     from the part origin could be discarded and no test could see it.
 *
 * This file closes both against the real board. It is not a second copy of the unit suite: what it
 * asserts is that the production PROJECTION and the mode agree, and the numbers it uses come from
 * the fixture, from KiCad's own conventions, or from a second derivation over the raw text.
 */

import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { documentPads } from "@commandagi/3d-core/terminals";
import { planarMates, unheldComponents } from "@commandagi/3d-core/planar-mate";

import { rawKicadBoard } from "./kicad-raw.test-util";
import { importKicad } from "./kicad-import";
import { projectPcbToThreeD } from "../lib/model/board-3d-bridge";
import { enterPcbMode } from "./pcb-mode";
import { footprintCourtyard, planarAutoplaceProblem, planarLayout, type PlanarAutoplaceProblem } from "./planar-autoplace";
import { padPoint, ratsnestAnnotations, ratsnestDiff } from "./ratsnest";
import { documentPlane } from "@commandagi/3d-core/datum-planes";
import { placeParts } from "../lib/layout/place";
import { projectBoard } from "../lib/model/board-view";
import { computeRatsnest } from "../lib/engine/ratsnest";
import { CONDUCTOR_NODE_TYPE } from "./circuit";

const BOARD = readFileSync(
  fileURLToPath(new URL("./__fixtures__/interf_u.kicad_pcb", import.meta.url)),
  "utf8",
);

/** Footprint count straight off the raw text — the same second derivation `kicad-roundtrip` uses. */
const FOOTPRINTS = BOARD.split("\n").filter((l) => l.trim().startsWith("(footprint ")).length;

/**
 * THE ANCHOR IS THE PROJECTION'S OWN, and every test in this file is entered at it.
 *
 * It was a module constant `{ base: "plane_xy", datumOffsetMm: 0 }` — the literal the sibling test
 * below PROVES is wrong by a foil thickness (−0.035 mm on this board). So the "real board" evidence
 * for held components, courtyards and crosshairs was gathered on planes one foil away from the ones
 * the surface generates, which is the same defect the surface is forbidden from making.
 */
function realBoard() {
  const graph = importKicad({ pcbText: BOARD }, { id: "interf_u" }).graph;
  const projection = projectPcbToThreeD(graph, { name: "interf_u" });
  assert.equal(projection.layers.refusal, null, "the board must derive a cross-section");
  const stack = projection.layers.stack!;
  const options = projection.layers.planeOptions!;
  return { projection, stack, options, entry: enterPcbMode(projection.document, stack, options) };
}

test("the fixture is the board the roundtrip suite describes", () => {
  assert.equal(FOOTPRINTS, 25);
});

test("W7 ON A REAL BOARD — every footprint the projection produces is HELD, and the one it cannot is named", () => {
  const { projection, entry } = realBoard();

  // The projection refuses exactly ONE footprint, by name, before the mode is ever entered: `G1` is
  // a logo with no pad on any copper layer, so it produces no terminal and nothing can bind to it.
  assert.equal(projection.pads.refusals.length, 1);
  assert.match(projection.pads.refusals[0]!.reason, /no pad on any copper layer/);
  assert.equal(projection.pads.featureIds.length, FOOTPRINTS - 1);

  // AND THE MODE HOLDS EVERY ONE OF THEM. This was `held: []` / `skipped: []` — a silent no-op on
  // the only input production can produce.
  assert.equal(entry.held.length, FOOTPRINTS - 1, "one placement per footprint that has copper");
  assert.deepEqual(entry.skipped, []);
  assert.deepEqual([...new Set(entry.held.map((h) => h.layer))].sort(), ["B.Cu", "F.Cu"]);
  assert.equal(planarMates(entry.doc).length, FOOTPRINTS - 1);

  // Held means held: nothing carries a pose the constraint does not hold, on a 25-part board.
  assert.deepEqual(unheldComponents(entry.doc), []);
  // …and the pads are still there afterwards, which is what "the mode moves nothing" has to mean.
  assert.equal(documentPads(entry.doc).length, documentPads(projection.document).length);
  assert.ok(documentPads(entry.doc).length > 0);
});

test("W7 ON A REAL BOARD — re-entering the mode is idempotent", () => {
  const { stack, options, entry } = realBoard();
  const again = enterPcbMode(entry.doc, stack, options);
  assert.deepEqual(again.held, entry.held);
  assert.deepEqual(again.skipped, []);
  assert.equal(planarMates(again.doc).length, planarMates(entry.doc).length);
});

/**
 * THE MATE PARAMETER IS THE POSITION — checked against the FILE, not against this code.
 *
 * It was not. `footprintPlacementFeature` minted every placement at IDENTITY with its pads carried in
 * absolute BOARD coordinates, so on this board all 24 mates read `u = 0, v = 0, rotationDeg = 0` — ONE
 * distinct triple across 24 parts. The mate parameter was a displacement from wherever the part
 * happened to be; its rotation degree of freedom spun the part about the BOARD origin rather than its
 * own; `courtyardOffset` had to carry the whole position; and there was no way to write a mate
 * parameter back into a `(at x y rot)`. Four of W7/W8's clauses rest on this equality, so it is
 * asserted against the raw s-expressions of a file nobody here wrote.
 */
test("clause 4 ON A REAL BOARD — a mate's (u, v, theta) IS the footprint's own (at x y rot)", () => {
  const { projection, entry } = realBoard();
  const raw = rawKicadBoard(BOARD);
  const byUuid = new Map(raw.footprints.map((f) => [f.uuid, f]));
  const placementOf = new Map(
    projection.components.filter((c) => c.placementId).map((c) => [c.placementId!, c.footprintUuid]),
  );

  const mates = planarMates(entry.doc);
  assert.equal(mates.length, FOOTPRINTS - 1);
  // POSITIVE CONTROL, and the measurement that made this test necessary: 24 parts, 24 DISTINCT
  // parameter triples. Under the identity placement there was exactly one.
  assert.equal(new Set(mates.map((m) => `${m.u},${m.v},${m.rotationDeg}`)).size, mates.length);

  for (const mate of mates) {
    const fp = byUuid.get(placementOf.get(mate.component)!)!;
    assert.ok(fp, mate.component);
    // u = at.x, v = -at.y — the one y-flip this projection applies everywhere — and the rotation is
    // the footprint's own, normalised into [0, 360) the way KiCad's own rotate does.
    assert.ok(Math.abs(mate.u - fp.at.x) < 1e-9, `${fp.ref}: u=${mate.u} at.x=${fp.at.x}`);
    assert.ok(Math.abs(mate.v + fp.at.y) < 1e-9, `${fp.ref}: v=${mate.v} at.y=${fp.at.y}`);
    const rot = ((fp.at.rot % 360) + 360) % 360;
    assert.ok(Math.abs(mate.rotationDeg - rot) < 1e-9, `${fp.ref}: ${mate.rotationDeg} vs ${rot}`);
  }
  // …and at least one part is genuinely rotated, or the rotation half of the claim is untested.
  assert.ok(mates.filter((m) => m.rotationDeg !== 0).length > 3);
});

/**
 * AND MOVING THE PADS OUT OF WORLD COORDINATES DID NOT MOVE THEM. An identity over every pad of the
 * board, against a second derivation the projection does not use.
 */
test("clause 3 ON A REAL BOARD — every pad lands exactly where KiCad puts it, all 862 of them", () => {
  const { projection, entry } = realBoard();
  const raw = rawKicadBoard(BOARD);
  const key = (u: number, v: number) => `${u.toFixed(6)},${v.toFixed(6)}`;
  // COMPARED AS A SET PER FOOTPRINT, because a pad NUMBER is not unique: a KiCad footprint has any
  // number of pads numbered "" (mechanical / thermal), and a through-hole pad on `*.Cu` becomes one
  // document pad per copper layer under one terminal. Keying on the number silently compared two
  // different pads and passed on most of them.
  const uuidOf = new Map(
    projection.components.filter((c) => c.placementId).map((c) => [c.placementId!, c.footprintUuid]),
  );
  const fromKicad = new Map<string, Set<string>>();
  for (const fp of raw.footprints)
    fromKicad.set(fp.uuid, new Set(fp.pads.map((pad) => key(pad.board.x, -pad.board.y))));

  const fromDocument = new Map<string, Set<string>>();
  let checked = 0;
  for (const pad of documentPads(entry.doc)) {
    const uuid = uuidOf.get(pad.producer);
    if (uuid === undefined) continue; // a via barrel, not a component pad
    const set = fromDocument.get(uuid) ?? new Set<string>();
    set.add(key(pad.at[0], pad.at[1]));
    fromDocument.set(uuid, set);
    checked++;
  }
  // 696 component pads; the remaining ~166 of the board's pads are VIA BARRELS, which have no
  // footprint and are produced by `generateVia` rather than by a placement.
  assert.ok(checked > 600, `only ${checked} pads were compared`);
  assert.equal(fromDocument.size, FOOTPRINTS - 1);
  for (const [uuid, positions] of fromDocument) {
    assert.deepEqual(
      [...positions].sort(),
      [...fromKicad.get(uuid)!].sort(),
      `footprint ${uuid}: the document's pads and KiCad's own are not the same points`,
    );
  }
  // POSITIVE CONTROL: at least one ROTATED footprint took part, or the rotation half of the identity
  // is untested and a pure translation would satisfy this.
  const rotated = raw.footprints.filter((f) => f.at.rot % 360 !== 0);
  assert.ok(rotated.length > 3);
  assert.ok(rotated.some((f) => (fromDocument.get(f.uuid)?.size ?? 0) > 1));
});

/**
 * THE COURTYARD OFFSET, ON A MANUFACTURED LAYOUT.
 *
 * Both autoplacement fixtures were symmetric 0805s — pads at −1 and +1 about the origin — so the
 * courtyard's OFFSET from the part origin could be discarded and no test could see it. This board has
 * connectors and headers whose pad box sits up to 20.5 mm from the part's own origin.
 */
test("clause 4 ON A REAL BOARD — discarding the courtyard offset invents overlap on a routed board", () => {
  const { entry } = realBoard();
  const fcu = planarMates(entry.doc).find((m) => m.plane.includes("F_Cu"))!.plane;
  const bounds = { minX: -200, minY: -200, maxX: 200, maxY: 200 };
  const problem = planarAutoplaceProblem(entry.doc, {
    plane: fcu,
    board: bounds,
    courtyardClearanceMm: 0.25,
  });
  assert.ok(problem.footprints.length > 15, `${problem.footprints.length} on F.Cu`);

  // The decision variables are the real positions now, and the offsets are real land-pattern offsets:
  // most parts are symmetric about their origin and several are emphatically not.
  assert.ok(problem.footprints.some((f) => Math.hypot(...(f.courtyardOffset ?? [0, 0])) > 5));
  assert.ok(
    problem.footprints.every((f) => Math.hypot(...(f.courtyardOffset ?? [0, 0])) < 30),
    "an offset is a land pattern, not a board position",
  );

  // The placer as `optimizePlanarPlacement` runs it: every part free to move, from where it is.
  const place = (p: PlanarAutoplaceProblem) => {
    const { parts, model, movable } = planarLayout(p);
    const r = placeParts(parts, bounds, model, { seed: 5, movesPerPart: 100, parts: movable, channel: 0, edgeGap: 0 });
    return { ...r, improvement: r.before.total > 0 ? (r.before.total - r.after.total) / r.before.total : 0 };
  };
  const held = place(problem);
  const discarded = place({ ...problem, footprints: problem.footprints.map((f) => ({ ...f, courtyardOffset: [0, 0] as [number, number] })) });

  // THE ANCHOR IS THE BOARD ITSELF: this is a routed, manufactured layout, so its courtyards do not
  // overlap and there is nothing for the placer to improve. That is a fact about the FIXTURE.
  assert.equal(held.before.overlap, 0, "a shipped layout has no courtyard overlap");
  assert.equal(held.improvement, 0, "so the placer correctly finds nothing to do");

  // Discard the offset and the SAME manufactured board reports overlap that is not there — every
  // asymmetric part's box is re-centred on its origin — and the placer "improves" it by scattering
  // a finished layout.
  assert.ok(discarded.before.overlap > 40, `phantom overlap = ${discarded.before.overlap}`);
  assert.ok(discarded.improvement > 0.5, `phantom improvement = ${discarded.improvement}`);
});

test("clause 4 ON A REAL BOARD — a courtyard is the pad box, offset and all", () => {
  const { entry } = realBoard();
  const placements = Object.values(entry.doc.features).filter(
    (f): f is ExternalPartRef => f?.type === "externalPart" && !!f.footprint,
  );
  assert.equal(placements.length, FOOTPRINTS - 1);

  for (const feature of placements) {
    const pads = feature.footprint!.pads;
    const courtyard = footprintCourtyard(pads, 0.25, feature.id);
    // A second derivation of the same box, written here rather than called: min/max over the pads.
    const xs = pads.flatMap((p) => [p.at[0] - (p.size?.[0] ?? 0) / 2, p.at[0] + (p.size?.[0] ?? 0) / 2]);
    const ys = pads.flatMap((p) => [p.at[1] - (p.size?.[1] ?? 0) / 2, p.at[1] + (p.size?.[1] ?? 0) / 2]);
    const expected = [
      (Math.min(...xs) + Math.max(...xs)) / 2,
      (Math.min(...ys) + Math.max(...ys)) / 2,
    ];
    assert.ok(Math.abs(courtyard.offsetMm[0] - expected[0]!) < 1e-9, feature.id);
    assert.ok(Math.abs(courtyard.offsetMm[1] - expected[1]!) < 1e-9, feature.id);
    assert.ok(Math.abs(courtyard.widthMm - (Math.max(...xs) - Math.min(...xs) + 0.5)) < 1e-9);
  }
});

/* ── W7 THE MODE HAS A SURFACE ───────────────────────────────────────────────────────────────────── */

/**
 * `enterPcbMode` had NO PRODUCTION CALLER, which three verifiers measured independently: a repo-wide
 * grep excluding tests returned one code comment. `Board3D` — EDA's 3D board tab — is the one surface
 * in the product that holds both halves of the mode, a `LayerStack` and a `ThreeDDocument`.
 *
 * THE GUARD USED TO BE A SOURCE SCAN OVER THAT COMPONENT'S BYTES, AND IT HAD THREE BLIND SPOTS.
 * A verifier kept every literal the regexes assert and (1) made the surface never enter the mode,
 * (2) swallowed the refusal the file's own docblock calls "SHOWN, NOT SWALLOWED", (3) returned
 * `skipped: []` at the producer — each SURVIVED the whole suite, because a scan cannot distinguish
 * "the call site exists" from "the call site runs", and the four mutations the previous report cited
 * as KILLED were edits to the exact strings the regexes look for.
 *
 * So the decision is out of the component and in `ui/lib/pcb-mode-view.ts`, and the tests below CALL
 * it. What is left in `Board3D.tsx` is JSX handing this value to a panel.
 */
test("W7 — the projection carries the ANCHOR its planes were generated at, and it is not zero", () => {
  const { projection, stack } = realBoard();
  const options = projection.layers.planeOptions!;
  assert.equal(options.base, "plane_xy");

  // `plane_xy` in this projection is the bottom of the SUBSTRATE slab; the datum conductor's bottom
  // face hangs one foil thickness BELOW it. So the anchor is minus the bottom copper's own declared
  // thickness — a number off the cross-section, asserted against the cross-section.
  const bottomCopper = [...stack.layers].reverse().find((l) => l.role === "conductor")!;
  assert.equal(bottomCopper.name, "B.Cu");
  assert.ok(Math.abs(options.datumOffsetMm! + bottomCopper.thickness!) < 1e-12, `${options.datumOffsetMm}`);
  assert.notEqual(options.datumOffsetMm, 0, "and a surface that guessed zero would be wrong by it");

  // A caller that guessed `0` regenerates EVERY layer plane one foil thickness away from the copper
  // tagged onto the same layer — and everything still looks right, which is why the anchor is
  // carried rather than restated.
  const right = enterPcbMode(projection.document, stack, options);
  const guessed = enterPcbMode(projection.document, stack, { base: "plane_xy", datumOffsetMm: 0 });
  const fcu = Object.keys(right.doc.planes!).find((id) => id.includes("F_Cu"))!;
  assert.deepEqual(right.doc.planes![fcu]!.origin, projection.document.planes![fcu]!.origin);
  assert.ok(
    Math.abs(
      guessed.doc.planes![fcu]!.origin[2] -
        right.doc.planes![fcu]!.origin[2] -
        bottomCopper.thickness!,
    ) < 1e-12,
    "the guess is off by exactly the foil",
  );
});

/* ── (c) ON THE SAME REAL BOARD ───────────────────────────────────────────────────────────────────── */

test("W12 ON A REAL BOARD — the ratsnest produces crosshairs, on planes that are FEATURES", () => {
  // THE MEASUREMENT THE (c) CLAUSE LACKED. Every other ratsnest test builds its board in memory with
  // the copper plane sitting in `doc.planes`, which is the one state a generated board is never in:
  // `generateLayerPlanes` emits `datumPlane` FEATURES. That is why reverting `padPoint` to a
  // `doc.planes`-only lookup — the exact defect that made surface (c) throw on every W4-generated
  // board — survived the whole suite. Here the planes are features, the board is a KiCad demo nobody
  // in this repo wrote, and the numbers below are the file's own.
  const { projection, entry } = realBoard();

  // Every footprint is either a terminal producer or a NAMED refusal — none is silently dropped.
  assert.equal(
    projection.pads.featureIds.length + projection.pads.refusals.length,
    FOOTPRINTS,
    "a footprint that mints no pads must be reported, not skipped",
  );
  assert.equal(projection.pads.refusals.length, 1);
  assert.match(projection.pads.refusals[0]!.reason, /no pad on any copper layer/);

  // THE STATE A PRODUCTION BOARD IS ACTUALLY IN, and it is not the one the in-memory suite fixtures
  // are: `generateLayerPlanes` emits each copper layer as a `datumPlane` FEATURE and `board-3d-bridge`
  // then runs `withResolvedDatumPlanes`, so one id names the layer TWICE — the feature that derives it
  // and the materialisation of that feature. The pad's (u,v) is minted against one and the crosshair
  // is drawn against the other, and until 2026-09-03 those two resolved the id in OPPOSITE orders.
  const pads = documentPads(entry.doc);
  assert.ok(pads.length > 0, "the projection mints real pads");
  const planeIds = [...new Set(pads.map((p) => p.plane))];
  assert.equal(planeIds.length, 2, "two copper layers");
  for (const id of planeIds) {
    assert.equal(entry.doc.features[id]?.type, "datumPlane", `${id} is a generated feature`);
    assert.ok(entry.doc.planes?.[id], `${id} is ALSO materialised — both entries exist`);
    assert.deepEqual(documentPlane(entry.doc, id)!.origin, entry.doc.planes![id]!.origin);
  }


  const routed = importKicad({ pcbText: BOARD }, { id: "interf_u" }).graph;
  // The routed board's copper is read as the 2D ratsnest reads it (`copperTopology`: the import's admitted contacts,
  // copper joined where it is drawn, pour fills), so the 3D view's airwires are the 2D ratsnest's nets, net for net.
  const routedDiff = ratsnestDiff(routed, entry.doc);
  const board = projectBoard(routed);
  const names = board.nets();
  assert.deepEqual(
    [...new Set(routedDiff.airwires.map((w) => w.net))].sort(),
    [...new Set(computeRatsnest(board).map((w) => w.netName || names.get(w.net)))].sort(),
  );
  assert.ok(routedDiff.routedNets.length > 20, `${routedDiff.routedNets.length} nets routed`);

  // The same placements with no copper at all: every multi-pin net is a hop to route.
  const circuit = { ...routed, nodes: Object.fromEntries(Object.entries(routed.nodes).filter(([, n]) => n.type !== CONDUCTOR_NODE_TYPE)) };
  const diff = ratsnestDiff(circuit, entry.doc);
  assert.ok(diff.airwires.length > 0, "an unrouted board has hops still to route");
  assert.deepEqual(diff.routedNets, []);
  assert.deepEqual(diff.undeclared, [], "every placement declares the part it realises");

  const anns = ratsnestAnnotations(circuit, entry.doc);
  assert.ok(anns.length > 0, "surface (c) draws crosshairs on this board");

  // A SECOND DERIVATION of the same claim: one crosshair per pad that terminates an airwire, computed
  // here from `diff.airwires` rather than read back from `ratsnestAnnotations`.
  const endpoints = new Set<string>();
  for (const w of diff.airwires) {
    endpoints.add(w.from);
    endpoints.add(w.to);
  }
  assert.equal(anns.length, endpoints.size);

  // …and every crosshair is drawn AT its pad, ON the plane it names. Both are geometric facts checked
  // against the plane's own frame, not against this module's output.
  const byId = new Map(pads.map((p) => [p.id, p]));
  for (const a of anns) {
    assert.equal(a.anchor.type, "topo");
    if (a.anchor.type !== "topo") continue;
    const pad = byId.get(a.anchor.ref.label!);
    assert.ok(pad, `crosshair ${a.anchor.ref.label} names no pad of this document`);
    const point = a.anchor.ref.signature.point!;
    assert.deepEqual(point, padPoint(entry.doc, pad));
    const plane = documentPlane(entry.doc, pad.plane)!;
    const d = [0, 1, 2].map((i) => point[i]! - plane.origin[i]!);
    const off = d[0]! * plane.normal[0]! + d[1]! * plane.normal[1]! + d[2]! * plane.normal[2]!;
    assert.ok(Math.abs(off) < 1e-9, `crosshair is ${off}mm off the copper plane it names`);
  }

  // AND THE TWO STATES AGREE. `enterPcbMode` MATERIALISES the generated planes into `doc.planes`, so
  // the board a user is looking at holds each copper layer TWICE under one id — as the feature that
  // derives it and as the materialisation of that feature. Every crosshair must land in the same place
  // in both, which is the whole content of "one precedence": `documentPads` mints the pad's (u,v) and
  // `padPoint` draws it, and until 2026-09-03 those two resolved the id in OPPOSITE orders.
  // AND THE FEATURE IS THE AUTHORITY WHEN THEY DISAGREE. Edit the cross-section — F.Cu's datum feature
  // drops by 0.4 mm — and leave the stale materialisation exactly where it was, which is the document a
  // board is in between a stack edit and the next rebuild. Every crosshair on that layer must follow
  // the copper. Under the two precedences half of them followed the stale entry and half did not, and
  // nothing said so.
  const fcu = planeIds.find((id) => (entry.doc.features[id] as { name: string }).name === "F.Cu")!;
  const feature = entry.doc.features[fcu] as unknown as { offset: number };
  const edited = {
    ...entry.doc,
    features: {
      ...entry.doc.features,
      [fcu]: { ...(feature as object), offset: feature.offset - 0.4 },
    },
  } as typeof entry.doc;
  assert.deepEqual(
    edited.planes![fcu]!.origin,
    entry.doc.planes![fcu]!.origin,
    "the materialisation is deliberately STALE — that is the state under test",
  );
  const movedZ = documentPlane(edited, fcu)!.origin[2];
  assert.ok(
    Math.abs(movedZ - (documentPlane(entry.doc, fcu)!.origin[2] - 0.4)) < 1e-9,
    "the ONE lookup follows the feature",
  );
  const onFcu = ratsnestAnnotations(circuit, edited).filter((a) => {
    if (a.anchor.type !== "topo") return false;
    return byId.get(a.anchor.ref.label!)?.plane === fcu;
  });
  assert.ok(onFcu.length > 0, "there are crosshairs on the layer that moved");
  for (const a of onFcu) {
    if (a.anchor.type !== "topo") continue;
    assert.ok(
      Math.abs(a.anchor.ref.signature.point![2]! - movedZ) < 1e-9,
      "a crosshair stayed at the elevation the cross-section no longer states",
    );
  }
});
