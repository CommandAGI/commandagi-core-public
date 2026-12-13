/**
 * W7's SURFACE, DRIVEN — the guard that replaces a source-text scan over `Board3D.tsx`.
 *
 * ── WHY THIS FILE EXISTS, MEASURED ──────────────────────────────────────────────────────────────────
 *
 * The previous guard was `assert.match(board3dSource, /enterPcbMode\(projection\.document, stack,
 * planeOptions\)/)` and three siblings. A verifier kept every one of those literals intact and killed
 * the surface three ways — the memo never entering the mode, the catch returning `refusal: null`, the
 * producer returning `skipped: []` — and ALL THREE SURVIVED the package's whole 689-test suite. The
 * four mutations the repair report cited as KILLED were edits to the exact strings the regexes assert,
 * so their verdicts were tautological: the test asserts the presence of the very bytes being changed.
 *
 * Everything a scan was being asked to prove is a claim about behaviour, and `pcbModeView` is that
 * behaviour as a function. Every test below CALLS it, on the real board wherever the claim is about a
 * real board.
 */

import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { planarMates, setPlanarMateParams, unheldComponents } from "@commandagi/3d-core/planar-mate";
import { documentPads } from "@commandagi/3d-core/terminals";
import type { ExternalPartRef } from "@commandagi/3d-core/types";

import { importKicad } from "../../model/kicad-import";
import { projectPcbToThreeD, type PcbThreeDProjection } from "../../lib/model/board-3d-bridge";
import type { OpGraph } from "@commandagi/document/graph";
import { projectBoard } from "../../lib/model/board-view";
import { graphWithMates, pcbModeView } from "./pcb-mode-view";

const BOARD = readFileSync(
  fileURLToPath(new URL("../../model/__fixtures__/interf_u.kicad_pcb", import.meta.url)),
  "utf8",
);

const GRAPH = importKicad({ pcbText: BOARD }, { id: "interf_u" }).graph;

function project(graph: OpGraph = GRAPH): PcbThreeDProjection {
  return projectPcbToThreeD(graph, { name: "interf_u" });
}

const footprintOf = (graph: OpGraph, id: string) =>
  projectBoard(graph).footprints().find((f) => f.id === id)!;

const placementOf = (projection: PcbThreeDProjection): Map<string, string> =>
  new Map(
    projection.components.filter((c) => c.placementId).map((c) => [c.placementId!, c.footprintId]),
  );

test("the surface ENTERS the mode on a real board, and the value it returns is the held one", () => {
  const projection = project();
  const view = pcbModeView(projection);

  assert.equal(view.refusal, null);
  assert.ok(view.doc, "the surface produced no held document at all");
  // The held document is NOT the projected one — the mutation "enter the mode and throw it away"
  // returned `projection.document` and survived a source scan.
  assert.notEqual(view.doc, projection.document);
  assert.equal(planarMates(view.doc!).length, 24);
  assert.equal(planarMates(projection.document).length, 0);

  assert.equal(view.held.length, 24);
  assert.deepEqual(view.skipped, []);
  // The 23 model bodies are COUNTED, not silently passed over, and nothing on this board is
  // genuinely mechanical.
  assert.equal(view.bodyCount, 23);
  assert.deepEqual(view.mechanical, []);
  // …and the one procedural fallback is named as a body that cannot follow its component.
  assert.equal(view.unmovableBodyCount, 1);
  assert.deepEqual(unheldComponents(view.doc!), []);
});

test("ENTERING THE MODE MOVES NOTHING — every placement is where the projection put it", () => {
  // "The constraint records where the part already is, it does not decide where it goes"
  // (`holdFootprintsOnLayerPlanes`'s own docstring). The absolute poses are the claim: a placement
  // minted at z = 0 and LIFTED onto its layer plane by the mate satisfies every relative assertion in
  // this file and moves all 23 model bodies 1.5512 mm up with it, because a body's pose is composed
  // from its component's. Nothing else in the suite reads an absolute z.
  const projection = project();
  const view = pcbModeView(projection);
  let compared = 0;
  for (const [id, before] of Object.entries(projection.document.features)) {
    if (before?.type !== "externalPart") continue;
    const after = view.doc!.features[id] as ExternalPartRef;
    assert.deepEqual(after.placement.position, before.placement.position, id);
    assert.deepEqual(after.placement.quaternion, before.placement.quaternion, id);
    compared++;
  }
  assert.equal(compared, 47, "24 placements and 23 model bodies");
  // POSITIVE CONTROL: the mode really did do something to this document.
  assert.equal(planarMates(view.doc!).length, 24);
});

test("CLAUSE 1 — the surface hands a feature list four BANDS with their members, not one flat list", () => {
  const view = pcbModeView(project());
  assert.deepEqual(
    view.bands.map((b) => b.id),
    ["pcb_base", "pcb_terminals", "pcb_trace_sketches", "pcb_conductors"],
  );
  // Every band is non-empty on a real board, and every feature is in exactly one of them.
  assert.ok(view.bands.every((b) => b.count > 0), JSON.stringify(view.bands));
  assert.equal(
    view.bands.reduce((sum, b) => sum + b.count, 0),
    Object.keys(view.doc!.features).length,
  );
  // The names are the BAND'S OWN, which is what a header can render without a table keyed by id.
  assert.deepEqual(
    view.bands.map((b) => b.name),
    ["Base objects", "Terminal producers", "Trace sketches", "Conductors"],
  );
});

test("a board whose components are on a layer that does not exist does NOT render like a clean one", () => {
  // The mode's whole advertised property. `skipped` reaching the surface is what makes it true, and a
  // mutation returning `skipped: []` at the producer survived the source scan.
  const projection = project();
  const doc = projection.document;
  const placement = Object.values(doc.features).find(
    (f): f is ExternalPartRef => f?.type === "externalPart" && !!f.footprint,
  )!;
  const broken = {
    ...projection,
    document: {
      ...doc,
      features: {
        ...doc.features,
        [placement.id]: {
          ...placement,
          footprint: {
            ...placement.footprint!,
            layers: [{ name: "Nonexistent.Cu", plane: "layer__nonexistent__plane" }],
            pads: placement.footprint!.pads.map((p) => ({ ...p, layer: "Nonexistent.Cu" })),
          },
        },
      },
    },
  };
  const view = pcbModeView(broken);
  assert.equal(view.held.length, 23);
  assert.equal(view.skipped.length, 1);
  assert.equal(view.skipped[0]!.component, placement.id);
  assert.match(view.skipped[0]!.reason, /does not declare/);
  // POSITIVE CONTROL: the same board without the edit reports nothing.
  assert.deepEqual(pcbModeView(projection).skipped, []);
});

test("a refusal reaches the surface in its own words, never as an empty scene", () => {
  const projection = project();
  // A stack whose layer names collide once made id-safe: `derivedLayers` refuses BY NAME, and
  // `enterPcbMode` throws rather than returning a partial mode.
  const broken = {
    ...projection,
    layers: {
      ...projection.layers,
      stack: {
        ...projection.layers.stack!,
        layers: projection.layers.stack!.layers.map((l) => ({ ...l, name: "F.Cu" })),
      },
    },
  };
  const view = pcbModeView(broken);
  assert.equal(view.doc, null);
  assert.ok(view.refusal, "the refusal was swallowed — the board renders identically to a clean one");
  assert.match(view.refusal!, /more than once|collide/);
  // And it is not the empty string, which a `catch` returning `String(undefined)` would produce.
  assert.ok(view.refusal!.length > 40);
});

test("a board with no cross-section is a real state, not a refusal", () => {
  // The control that keeps the refusal meaningful. `stack` absent means the board states no
  // cross-section: nothing is held, nothing is skipped, and nothing is WRONG.
  const projection = project();
  const view = pcbModeView({ ...projection, layers: { ...projection.layers, stack: null } });
  assert.equal(view.doc, null);
  assert.equal(view.refusal, null);
  assert.deepEqual(view.bands, []);
});

/* ── THE WRITE-BACK — what makes the mode a MODE rather than a computation ────────────────────────── */

test("CLAUSE 3 — a placement gesture moves the mate, and the CIRCUIT carries it", () => {
  const projection = project();
  const view = pcbModeView(projection);
  const mates = planarMates(view.doc!);
  const target = mates.find((m) => m.rotationDeg === 0)!;

  const moved = setPlanarMateParams(view.doc!, target.component, {
    u: target.u + 5,
    v: target.v - 3,
    rotationDeg: 90,
  });
  const saved = graphWithMates(GRAPH, moved, placementOf(projection));
  assert.notDeepEqual(saved, GRAPH);

  // THE CHAIN CLOSES. Re-project the saved circuit and re-enter the mode: the mate reads back with the
  // parameters the gesture wrote, which is the whole content of "the drag writes the mate".
  const reprojected = project(saved);
  const reentered = pcbModeView(reprojected);
  const back = planarMates(reentered.doc!).find((m) => m.component === target.component)!;
  assert.ok(Math.abs(back.u - (target.u + 5)) < 1e-6, `${back.u}`);
  assert.ok(Math.abs(back.v - (target.v - 3)) < 1e-6, `${back.v}`);
  assert.equal(back.rotationDeg, 90);

  // …and NOTHING ELSE MOVED. Every other component's parameters are identical, so a save writes one
  // gesture rather than re-serialising a whole layout through a lossy round trip.
  const before = new Map(mates.map((m) => [m.component, m]));
  for (const m of planarMates(reentered.doc!)) {
    if (m.component === target.component) continue;
    const was = before.get(m.component)!;
    assert.ok(Math.abs(m.u - was.u) < 1e-9 && Math.abs(m.v - was.v) < 1e-9, m.component);
    assert.equal(m.rotationDeg, was.rotationDeg);
  }
});

test("CLAUSE 3 — the pads AND the component's model body follow the same gesture", () => {
  const projection = project();
  const view = pcbModeView(projection);
  const target = planarMates(view.doc!)[0]!;
  const bodyId = Object.values(view.doc!.features).find(
    (f): f is ExternalPartRef => f?.type === "externalPart" && f.component === target.component,
  )!.id;

  const padBefore = documentPads(view.doc!).find((p) => p.producer === target.component)!;
  const modelBefore = (view.doc!.features[bodyId] as ExternalPartRef).placement.position;

  const moved = setPlanarMateParams(view.doc!, target.component, { u: target.u + 5 });
  const padAfter = documentPads(moved).find((p) => p.id === padBefore.id)!;
  const modelAfter = (moved.features[bodyId] as ExternalPartRef).placement.position;

  assert.ok(Math.abs(padAfter.at[0] - padBefore.at[0] - 5) < 1e-9, "the pad moved 5 mm");
  assert.ok(Math.abs(padAfter.at[1] - padBefore.at[1]) < 1e-9);
  // MEASURED before the `component`/`localPlacement` relation: the pad moved and this did not, while
  // `unheldComponents` reported the document clean. That is copper and model disagreeing.
  assert.ok(Math.abs(modelAfter[0] - modelBefore[0]! - 5) < 1e-9, `${modelBefore} → ${modelAfter}`);
  assert.ok(Math.abs(modelAfter[1] - modelBefore[1]!) < 1e-9);
  assert.ok(Math.abs(modelAfter[2] - modelBefore[2]!) < 1e-9);
  assert.deepEqual(unheldComponents(moved), []);
});

test("the write-back REFUSES a document it can only half write", () => {
  const projection = project();
  const view = pcbModeView(projection);
  // A join that names a part the board does not carry: writing the others would save a board
  // that is half of two different layouts.
  const bad = new Map(placementOf(projection));
  bad.set([...bad.keys()][0]!, "not-a-part");
  assert.throws(() => graphWithMates(GRAPH, view.doc!, bad), /has no part "not-a-part"/);
  // …and a document with no held component at all is refused rather than saved unchanged.
  assert.throws(
    () => graphWithMates(GRAPH, projection.document, placementOf(projection)),
    /Enter PCB mode first/,
  );
});

test("the write-back carries a ROTATION into the pads' absolute angles", () => {
  // The proof is that the RE-PROJECTED board's pads are where the rotated document put them.
  const projection = project();
  const view = pcbModeView(projection);
  const target = planarMates(view.doc!).find((m) => m.rotationDeg === 0)!;
  const spun = setPlanarMateParams(view.doc!, target.component, { rotationDeg: 90 });
  const expected = documentPads(spun)
    .filter((p) => p.producer === target.component)
    .map((p) => `${p.at[0].toFixed(6)},${p.at[1].toFixed(6)}`)
    .sort();

  const graph = graphWithMates(GRAPH, spun, placementOf(projection));
  const reprojected = project(graph);
  const reentered = pcbModeView(reprojected);
  const part = placementOf(projection).get(target.component)!;
  const again = placementOf(reprojected);
  const component = [...again].find(([, u]) => u === part)![0];
  const actual = documentPads(reentered.doc!)
    .filter((p) => p.producer === component)
    .map((p) => `${p.at[0].toFixed(6)},${p.at[1].toFixed(6)}`)
    .sort();
  assert.deepEqual(actual, expected);
  // POSITIVE CONTROL: the rotation actually moved the pads, so this is not comparing two copies of
  // an unchanged layout.
  const unrotated = documentPads(view.doc!)
    .filter((p) => p.producer === target.component)
    .map((p) => `${p.at[0].toFixed(6)},${p.at[1].toFixed(6)}`)
    .sort();
  assert.notDeepEqual(actual, unrotated);
  // …and the part's placement really did change.
  const saved = footprintOf(graph, part);
  assert.notEqual(saved.rot, 0);

  // AND EVERY PAD'S ABSOLUTE ANGLE ADVANCED BY THE SAME 90°. This is the half `documentPads` cannot
  // see — a `FootprintPad` carries a position and no orientation — so a write-back that turned the
  // outline and left every rectangular pad pointing the old way would pass the positions above.
  const wasByNumber = new Map(footprintOf(GRAPH, part).pads.map((p) => [p.number, p]));
  let comparedAngles = 0;
  for (const pad of saved.pads) {
    const was = wasByNumber.get(pad.number);
    if (!was) continue;
    assert.equal(
      (((pad.rot - was.rot) % 360) + 360) % 360,
      90,
      `pad ${pad.number}: its angle did not follow the footprint`,
    );
    comparedAngles++;
  }
  assert.ok(comparedAngles > 0, "no pad angle was actually compared");
});
