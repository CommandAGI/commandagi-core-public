/**
 * W7/W8 CLAUSE 3 ON A REAL BOARD — the 3D-viewport drag, from a world delta to saved bytes.
 *
 * The fixture is `src/model/__fixtures__/interf_u.kicad_pcb`, a KiCad demo downloaded unmodified: 25
 * footprints, 174 nets, 731 segments. Every expected number below is either the FILE'S OWN (read back
 * out of the raw s-expressions) or a closed form written here; nothing is a reading of this code's
 * output. `pcb-mode-real-board.test.ts` is the sibling that anchors the projection itself, and this
 * file starts where that one stops: at a gesture.
 *
 * The four claims of the clause, and where each is:
 *
 *   1. the drag WRITES BACK to the placement the mate holds  — "the mate parameter is the footprint's
 *      own (at x y)", plus the must-fail control at the bottom;
 *   2. interaction previews, commit evaluates                — the preview is three.js and is scanned
 *      in `app-3d-design/ui/ui/viewport-planar-drag.test.ts`; what is here is that the COMMIT is one
 *      function call and produces the whole answer;
 *   3. the projected pads follow                             — "every pad of the dragged component";
 *   4. the bound trace re-routes                             — "a pinned endpoint follows in the same
 *      commit".
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import { documentPads, padId, padProducer, planeBasis } from "@commandagi/3d-core/terminals";
import { documentPlane } from "@commandagi/3d-core/datum-planes";
import { applyPlanarMates, planarMates, unheldComponents } from "@commandagi/3d-core/planar-mate";
import type { SketchFeature } from "@commandagi/3d-core/types";

import type { OpGraph } from "@commandagi/document/graph";
import { projectBoard } from "../../lib/model/board-view";
import { importKicad } from "../../model/kicad-import";
import { projectPcbToThreeD } from "../../lib/model/board-3d-bridge";
import { pcbModeView, graphWithMates } from "./pcb-mode-view";
import { pcbDragCommit, pcbDragSurface } from "./pcb-drag";

const BOARD = readFileSync(
  fileURLToPath(new URL("../../model/__fixtures__/interf_u.kicad_pcb", import.meta.url)),
  "utf8",
);
const FOOTPRINTS = BOARD.split("\n").filter((line) => line.trim().startsWith("(footprint ")).length;

const GRAPH = importKicad({ pcbText: BOARD }, { id: "interf_u" }).graph;

/** Each placed part's pose, by part id, read off the circuit through the board projection. */
const poses = (graph: OpGraph) => new Map(projectBoard(graph).footprints().map((f) => [f.id, f]));

function realBoard(graph: OpGraph = GRAPH) {
  const projection = projectPcbToThreeD(graph, { name: "interf_u" });
  const view = pcbModeView(projection);
  assert.equal(view.refusal, null);
  assert.ok(view.doc);
  const placementOf = new Map(
    projection.components
      .filter((c) => c.placementId)
      .map((c) => [c.placementId!, c.footprintId]),
  );
  return { graph, projection, view, doc: view.doc!, placementOf };
}

/** The placement feature a reference designator became, in the projection's own declaration. */
function placementFor(
  projection: ReturnType<typeof realBoard>["projection"],
  ref: string,
): { component: string; featureIds: readonly string[] } {
  const component = projection.components.find((c) => c.footprintRef === ref);
  assert.ok(component?.placementId, `no placement for ${ref}`);
  return { component: component.placementId, featureIds: component.featureIds };
}

/* ── THE SURFACE ─────────────────────────────────────────────────────────────────────────────────── */

test("the surface covers the real board, and the ONE part it will not drag is named", () => {
  const { projection, doc } = realBoard();
  const surface = pcbDragSurface(doc, projection.components);

  assert.equal(FOOTPRINTS, 25);
  // 24 held (the 25th is the logo the projection already refuses for having no copper pad), of which
  // 23 are draggable. The 24th is the one footprint with no linkable 3D model, and the projection
  // says so INDEPENDENTLY: `proceduralFallbackCount` counts exactly the same part.
  assert.equal(planarMates(doc).length, 24);
  assert.equal(surface.targets.size, 23);
  assert.equal(surface.excluded.length, 1);
  assert.equal(projection.proceduralFallbackCount, 1);
  assert.equal(surface.excluded[0]!.label, "BUS1");
  assert.match(surface.excluded[0]!.reason, /generated box baked in board coordinates/);
  // 23 + 1 = every held component. Nothing is silently missing from BOTH lists, which is the shape
  // that would make a grab do nothing with nobody able to say why.
  assert.equal(surface.targets.size + surface.excluded.length, planarMates(doc).length);

  // POSITIVE CONTROL on the excluded one: it IS held, so the panel's numeric fields still move it.
  assert.ok(planarMates(doc).some((mate) => mate.component === surface.excluded[0]!.component));
});

test("every draggable body resolves to its own component, and every plane is the one its pads sit on", () => {
  const { projection, doc } = realBoard();
  const surface = pcbDragSurface(doc, projection.components);
  const pads = documentPads(doc);

  let checked = 0;
  let tht = 0;
  for (const [component, target] of surface.targets) {
    assert.equal(target.component, component);
    // The body list is the component's own placement plus the model bodies that DECLARE they follow
    // it. A body that declares neither cannot be moved by a mate and must not be in here.
    assert.ok(target.bodies.includes(component));
    for (const body of target.bodies) {
      if (body === component) continue;
      const feature = doc.features[body] as ExternalPartRef | undefined;
      assert.equal(feature?.type, "externalPart", body);
      assert.equal(feature?.component, component, body);
      assert.ok(feature?.localPlacement, `${body} declares a component and no local placement`);
      // …and the map answers for it, which is the only question the viewport asks.
      assert.equal(surface.targetOf(body), target);
      checked++;
    }
    // THE PLANE IS COPPER THIS COMPONENT IS ON — checked off the PADS rather than off the mate, so
    // the two derivations have to agree.
    //
    // "EVERY pad is on the drag plane" is FALSE on a real board and was the first claim written here:
    // a THROUGH-HOLE footprint declares its pads on `*.Cu`, which becomes one document pad per copper
    // layer, so its pads sit 1.545 mm apart — the board thickness. What must hold is that every pad
    // plane is PARALLEL to the drag plane (a component is not held across a bend) and that at least
    // one is COINCIDENT with it. Sliding in the F.Cu plane carries the B.Cu pads with it, which is
    // what a through-hole part does.
    const offsetOf = (planeId: string): number => {
      const padPlane = documentPlane(doc, planeId);
      assert.ok(padPlane, planeId);
      const cross = Math.hypot(
        padPlane.normal[1] * target.planeNormal[2] - padPlane.normal[2] * target.planeNormal[1],
        padPlane.normal[2] * target.planeNormal[0] - padPlane.normal[0] * target.planeNormal[2],
        padPlane.normal[0] * target.planeNormal[1] - padPlane.normal[1] * target.planeNormal[0],
      );
      assert.ok(cross < 1e-12, `${component}: a pad plane is not parallel to the drag plane`);
      return (
        (padPlane.origin[0] - target.planeOrigin[0]) * target.planeNormal[0] +
        (padPlane.origin[1] - target.planeOrigin[1]) * target.planeNormal[1] +
        (padPlane.origin[2] - target.planeOrigin[2]) * target.planeNormal[2]
      );
    };
    const offsets = [
      ...new Set(pads.filter((pad) => pad.producer === component).map((pad) => pad.plane)),
    ].map(offsetOf);
    assert.ok(offsets.length > 0, `${component} produces no pads`);
    assert.ok(
      offsets.some((offset) => Math.abs(offset) < 1e-9),
      `${component}: no pad is on the plane it is dragged in (offsets ${offsets})`,
    );
    tht += offsets.length > 1 ? 1 : 0;
  }
  // POSITIVE CONTROL for the paragraph above: at least one component on this board really is
  // through-hole, or "parallel but not coincident" is an untested branch.
  assert.ok(tht > 0, "no through-hole component took part");
  assert.ok(checked >= 23, `only ${checked} model bodies were checked`);

  // MUST-FAIL CONTROL: a body nobody declared is not draggable, and neither is nothing.
  assert.equal(surface.targetOf("eda_no_such_body"), null);
  assert.equal(pcbDragSurface(null, projection.components).targets.size, 0);
});

/* ── THE COMMIT ──────────────────────────────────────────────────────────────────────────────────── */

/** A deliberately awkward in-plane delta: neither axis-aligned nor a round number. */
const DX = 3.25;
const DY = -1.75;

test("A DRAG MOVES THE MATE PARAMETER, and the mate parameter IS the part's own placement", () => {
  const { projection, doc, placementOf } = realBoard();
  const { component } = placementFor(projection, "C1");
  const raw = poses(GRAPH);
  const before = raw.get(placementOf.get(component)!)!;
  assert.ok(before, "C1 must be on the board");

  const result = pcbDragCommit({
    doc,
    graph: GRAPH,
    component,
    translation: [DX, DY, 0],
    placementOf,
  });

  // The plane's basis is (U, V, N); a delta lying in it moves (u, v) by its components along U and V.
  const plane = documentPlane(doc, planarMates(doc).find((m) => m.component === component)!.plane)!;
  const { u: U, v: V } = planeBasis(plane);
  const mateBefore = planarMates(doc).find((m) => m.component === component)!;
  assert.ok(Math.abs(result.u - (mateBefore.u + DX * U[0] + DY * U[1])) < 1e-9, `${result.u}`);
  assert.ok(Math.abs(result.v - (mateBefore.v + DX * V[0] + DY * V[1])) < 1e-9, `${result.v}`);
  assert.equal(result.rotationDeg, mateBefore.rotationDeg, "a translate must not spin the part");

  // AND IT REACHED THE CIRCUIT. The board is y-down, so `at.y` moves by −DY where `v` moved by +DY.
  // That single sign is the whole of the frame contract.
  const savedAll = poses(result.graph);
  const saved = savedAll.get(before.id)!;
  assert.ok(
    Math.abs(saved.at.x - (before.at.x + DX)) < 1e-6,
    `${saved.at.x} vs ${before.at.x + DX}`,
  );
  assert.ok(
    Math.abs(saved.at.y - (before.at.y - DY)) < 1e-6,
    `${saved.at.y} vs ${before.at.y - DY}`,
  );
  assert.equal(saved.rot, before.rot);

  // …and NOTHING ELSE MOVED: 24 footprints keep the position the file gave them.
  let untouched = 0;
  for (const footprint of raw.values()) {
    if (footprint.id === before.id) continue;
    const after = savedAll.get(footprint.id)!;
    assert.ok(Math.abs(after.at.x - footprint.at.x) < 1e-9, footprint.ref);
    assert.ok(Math.abs(after.at.y - footprint.at.y) < 1e-9, footprint.ref);
    untouched++;
  }
  assert.equal(untouched, FOOTPRINTS - 1);
});

test("IT SURVIVES A REBUILD — re-imported, re-projected, the part is where the drag left it", () => {
  const first = realBoard();
  const { component } = placementFor(first.projection, "C1");
  const part = first.placementOf.get(component)!;
  const mateBefore = planarMates(first.doc).find((m) => m.component === component)!;

  const result = pcbDragCommit({
    doc: first.doc,
    graph: GRAPH,
    component,
    translation: [DX, DY, 0],
    placementOf: first.placementOf,
  });

  // (a) the in-memory document is HELD: `applyPlanarMates` is what a rebuild runs first, and it
  //     re-derives every pose. A gesture that wrote anything the mate does not hold loses it here.
  const rebuilt = applyPlanarMates(result.doc);
  assert.deepEqual(unheldComponents(result.doc), []);
  assert.deepEqual(
    (rebuilt.features[component] as ExternalPartRef).placement,
    (result.doc.features[component] as ExternalPartRef).placement,
  );

  // (b) the FULL round trip — the saved circuit re-projected from scratch, which is what `Board3D`
  //     actually does on the next render. The join back is the part id, exactly as the write-back's is.
  const second = realBoard(result.graph);
  const again = [...second.placementOf].find(([, id]) => id === part)![0];
  const mateAfter = planarMates(second.doc).find((m) => m.component === again)!;
  assert.ok(Math.abs(mateAfter.u - (mateBefore.u + DX)) < 1e-6, `${mateAfter.u}`);
  assert.ok(Math.abs(mateAfter.v - (mateBefore.v + DY)) < 1e-6, `${mateAfter.v}`);
  assert.equal(second.view.held.length, first.view.held.length);
  assert.deepEqual(second.view.skipped, []);
});

test("THE PROJECTED PADS FOLLOW — every pad of the dragged part, and no other part's", () => {
  const { projection, doc, placementOf } = realBoard();
  const { component } = placementFor(projection, "C1");
  const key = (pad: { at: readonly number[] }) =>
    `${pad.at[0]!.toFixed(6)},${pad.at[1]!.toFixed(6)}`;

  /**
   * COMPARED AS A MULTISET PER PRODUCER, and that is not tidiness.
   *
   * MEASURED on this board: `padId` is NOT UNIQUE. `interf_u.kicad_pcb` produces 864 document pads
   * under 862 distinct ids — P1's two unnamed mechanical pads both derive `#0@F.Cu` (and `#0@B.Cu`).
   * Keying a comparison on the id therefore compares two different pads and "passes" on most of them,
   * which is exactly the defect `pcb-mode-real-board.test.ts` avoided the same way. It is a real
   * finding about the terminal model rather than about this gesture — see
   * `docs/records/findings/2026-09-03-the-viewport-drag-writes-a-mate-and-two-pads-share-an-id.md` — so it
   * is worked AROUND here and not asserted, because a test that encoded the collision would lock it in.
   */
  const byProducer = (from: ThreeDDocument): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const pad of documentPads(from)) {
      const list = out.get(pad.producer) ?? [];
      list.push(`${pad.plane}|${key(pad)}`);
      out.set(pad.producer, list);
    }
    for (const list of out.values()) list.sort();
    return out;
  };

  const before = byProducer(doc);
  const result = pcbDragCommit({
    doc,
    graph: GRAPH,
    component,
    translation: [DX, DY, 0],
    placementOf,
  });
  const after = byProducer(result.doc);

  // (a) THE DRAGGED PART'S PADS ALL MOVED, by exactly the delta, each one checked individually.
  const dragged = documentPads(doc).filter((pad) => pad.producer === component);
  const draggedAfter = documentPads(result.doc).filter((pad) => pad.producer === component);
  assert.ok(dragged.length >= 2, `C1 has ${dragged.length} pads`);
  assert.equal(draggedAfter.length, dragged.length);
  for (let i = 0; i < dragged.length; i++) {
    assert.equal(draggedAfter[i]!.id, dragged[i]!.id);
    assert.ok(
      Math.abs(draggedAfter[i]!.at[0] - (dragged[i]!.at[0] + DX)) < 1e-9,
      `${dragged[i]!.id}: u`,
    );
    assert.ok(
      Math.abs(draggedAfter[i]!.at[1] - (dragged[i]!.at[1] + DY)) < 1e-9,
      `${dragged[i]!.id}: v`,
    );
  }

  // (b) AND NOTHING ELSE MOVED — every other producer's pad multiset is identical.
  assert.equal(after.size, before.size);
  let still = 0;
  for (const [producer, positions] of after) {
    if (producer === component) continue;
    assert.deepEqual(positions, before.get(producer), `${producer}'s pads moved`);
    still += positions.length;
  }
  assert.ok(still > 600, `only ${still} pads were checked for standing still`);
});

test("THE BOUND TRACE RE-ROUTES — a pinned endpoint follows in the SAME commit", () => {
  const { projection, doc, placementOf } = realBoard();
  const { component } = placementFor(projection, "C1");
  const pad = documentPads(doc).find((p) => p.producer === component)!;
  assert.ok(pad);

  // An AUTHORED trace: a sketch whose first point is pinned to that pad. An imported `.kicad_pcb`
  // carries its copper as fixed geometry (measured: 0 pad-pinned points in this projection), so the
  // edge that makes the chain a chain is added here — in the model's own shape, the one
  // `resolveSketchPins` reads.
  const pinned: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      trace_sketch: {
        id: "trace_sketch",
        name: "trace_sketch",
        type: "sketch",
        plane: { type: "datum", plane: pad.plane },
        sketch: {
          points: {
            a: {
              id: "a",
              x: pad.at[0],
              y: pad.at[1],
              pin: { target: { kind: "pad", pad: pad.id, producer: component }, anchor: "center" },
            },
          },
          pointOrder: ["a"],
          entities: {},
          entityOrder: [],
          constraints: {},
          constraintOrder: [],
        },
      } as unknown as SketchFeature,
    },
  };

  const result = pcbDragCommit({
    doc: pinned,
    graph: GRAPH,
    component,
    translation: [DX, DY, 0],
    placementOf,
  });
  assert.equal(result.movedPoints, 1);
  const point = (result.doc.features.trace_sketch as SketchFeature).sketch.points.a!;
  assert.ok(Math.abs(point.x - (pad.at[0] + DX)) < 1e-9, `${point.x}`);
  assert.ok(Math.abs(point.y - (pad.at[1] + DY)) < 1e-9, `${point.y}`);

  // MUST-FAIL CONTROL: with no pin, the same drag moves no sketch point at all — so the assertion
  // above is about the pin and not about `projectPadPins` writing something regardless.
  const unpinned = pcbDragCommit({
    doc,
    graph: GRAPH,
    component,
    translation: [DX, DY, 0],
    placementOf,
  });
  assert.equal(unpinned.movedPoints, 0);
});

/* ── THE MUST-FAIL CONTROL THE CLAUSE NAMES ──────────────────────────────────────────────────────── */

/**
 * "Write a 2D position the mate does not hold → the component snaps back and a test catches it."
 *
 * `3d-core/planar-drag-commit.test.ts` catches it at the rebuild. This is the same defect
 * one layer out, where it is even quieter: `graphWithMates` reads MATES, so a placement written
 * behind the mate's back produces a circuit identical to the untouched one. The user drags, the
 * picture moves, the file is saved, and the save contains nothing.
 */
test("A PLACEMENT WRITTEN BEHIND THE MATE'S BACK REACHES THE CIRCUIT AS NOTHING", () => {
  const { projection, doc, placementOf } = realBoard();
  const { component } = placementFor(projection, "C1");
  const feature = doc.features[component] as ExternalPartRef;

  const strayed: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      [component]: {
        ...feature,
        placement: {
          ...feature.placement,
          position: [
            feature.placement.position[0] + DX,
            feature.placement.position[1] + DY,
            feature.placement.position[2],
          ],
        },
      },
    },
  };

  // IT IS NAMED BEFORE ANYTHING IS SAVED — and TWICE, which is the honest count and was not the one
  // this test first asserted. The component is `placement-disagrees`; its linked model body is
  // `body-detached`, because a body whose pose is derived from its component's is now displaced from
  // where the mate puts that component. Both are consequences of one stray write, and the second is
  // the half a user would see as the package floating away from its own copper.
  const unheld = unheldComponents(strayed);
  assert.equal(unheld.length, 2);
  assert.deepEqual(unheld.map((entry) => entry.kind).sort(), [
    "body-detached",
    "placement-disagrees",
  ]);
  assert.equal(unheld.find((entry) => entry.kind === "placement-disagrees")!.component, component);

  // The save is a no-op: identical to the circuit with no gesture at all.
  assert.deepEqual(
    graphWithMates(GRAPH, strayed, placementOf),
    graphWithMates(GRAPH, doc, placementOf),
  );
  // …and the rebuild puts the part back where the mate says.
  assert.deepEqual(
    (applyPlanarMates(strayed).features[component] as ExternalPartRef).placement.position,
    feature.placement.position,
  );

  // POSITIVE CONTROL — the SAME move through the drag door does change the circuit.
  const result = pcbDragCommit({
    doc,
    graph: GRAPH,
    component,
    translation: [DX, DY, 0],
    placementOf,
  });
  assert.notDeepEqual(result.graph, graphWithMates(GRAPH, doc, placementOf));
});

test("a mate whose plane this rebuild does not hold is EXCLUDED by name, never silently undraggable", () => {
  const { projection, doc } = realBoard();
  const mate = planarMates(doc)[0]!;
  const broken: ThreeDDocument = {
    ...doc,
    assembly: {
      ...doc.assembly!,
      planar: planarMates(doc).map((m) =>
        m.component === mate.component ? { ...m, plane: "plane_that_is_not_here" } : m,
      ),
    },
  };
  const surface = pcbDragSurface(broken, projection.components);
  assert.equal(surface.targetOf(mate.component), null);
  const excluded = surface.excluded.find((entry) => entry.component === mate.component);
  assert.ok(excluded, "a dangling mate must be reported, not dropped");
  assert.match(excluded.reason, /this rebuild does not hold/);
  // POSITIVE CONTROL: the other 22 are unaffected — one broken mate does not disarm the board.
  assert.equal(surface.targets.size, 22);
});

test("a pad id names its producer, so the drag's join back to a component is derived and not matched", () => {
  const { projection, doc } = realBoard();
  const { component } = placementFor(projection, "C1");
  const pads = documentPads(doc).filter((pad) => pad.producer === component);
  assert.ok(pads.length >= 2);
  for (const pad of pads) {
    assert.equal(padProducer(pad.id), component);
    assert.equal(pad.id, padId(component, pad.layer, pad.terminal ?? ""), pad.id);
  }
});
