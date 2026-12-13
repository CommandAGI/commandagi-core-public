import { conductorPlan, viaPlan } from "@commandagi/3d-core/conductor";
import { demoBoard } from "../../demoBoard";
import { featureList } from "@commandagi/3d-core/feature-graph";
import assert from "node:assert/strict";
import test from "node:test";
import type { ExternalPartRef, MeshBodyFeature } from "@commandagi/3d-core/types";
import {
  footprintModelReferences,
  modelImporterForSource,
  pcbToThreeDDocument,
  pairFootprintsWithParts,
  projectPcbToThreeD,
} from "./board-3d-bridge";
import { documentPads, padId } from "@commandagi/3d-core/terminals";
import { importedBoard } from "../../model/kicad-raw.test-util";
import { projectBoard } from "./board-view";
import { boardProfile } from "./board-outline";
import { loopPolygon } from "../export/step-assembly";
import { derivePadRenderProfile } from "./board3d-render";
import { importKicad } from "../../model/kicad-import";
import { exportKicadPcb } from "../../model/kicad-export";
import { readParts } from "../../model/circuit";
import type { EdaDocument } from "../../model/package";
import { derivedLayers, pcbLayerRows } from "../../model/layer-planes";
import type { LayerStack } from "../../model/layer-stack";

import { literals } from "@commandagi/document/graph";
/**
 * The fixtures below are KiCad text, and the projection takes the DOCUMENT — so they go through the
 * importer, which is the same door every KiCad input goes through. That is not a wrapper for the
 * test's convenience: it is what the product does, and a test that reached the projection some other
 * way would be exercising a path nothing calls.
 */
function circuitOf(pcbText: string): EdaDocument {
  return importKicad({ pcbText }, { id: "fixture" }).graph;
}

const BOARD = `(kicad_pcb
  (version 20240108)
  (generator eda-threed-test)
  (general (thickness 1.6))
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user))
  (gr_poly
    (pts (xy 0 0) (xy 30 0) (xy 30 20) (xy 18 20) (xy 18 12) (xy 0 12))
    (stroke (width 0.1) (type default))
    (fill none)
    (layer "Edge.Cuts"))
  (gr_line
    (start 2 2) (end 12 2)
    (stroke (width 0.18) (type default))
    (layer "F.SilkS"))
  (segment (start 3 4) (end 15 4) (width 0.3) (layer "F.Cu") (net 1))
  (segment (start 3 5) (end 15 5) (width 0.25) (layer "B.Cu") (net 1))
  (via (at 15 4) (size 0.8) (drill 0.35) (layers "F.Cu" "B.Cu") (net 1))
  (footprint "Package_SO:SOIC-8"
    (layer "F.Cu")
    (at 10 20 90)
    (uuid "fp-top")
    (property "Reference" "U1")
    (model "\${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step"
      (offset (xyz 1 2 3))
      (scale (xyz 1 1 1))
      (rotate (xyz 0 0 10)))
    (model "vendor/SOIC-decoration.wrl"
      (at (xyz 0 0 0))
      (scale (xyz 1 1 1))
      (rotate (xyz 0 0 0)))
    (pad "1" smd rect (at -2 0) (size 1 1) (layers "F.Cu" "F.Mask")))
  (footprint "Connector:USB"
    (layer "B.Cu")
    (at 25 9 0)
    (uuid "fp-bottom")
    (property "Reference" "J1")
    (model "models/usb.glb"
      (offset (xyz 0 0 0))
      (scale (xyz 1 2 3))
      (rotate (xyz 0 0 0)))
    (pad "1" thru_hole circle (at 0 0) (size 2 2) (drill 1) (layers "*.Cu")))
  (footprint "Device:R_0603"
    (layer "F.Cu")
    (at 7 6 30)
    (uuid "fp-fallback")
    (property "Reference" "R1")
    (pad "1" smd rect (at -0.8 0) (size 0.8 0.8) (layers "F.Cu" "F.Mask"))
    (pad "2" smd rect (at 0.8 0) (size 0.8 0.8) (layers "F.Cu" "F.Mask")))
  (footprint "Odd:Part"
    (layer "F.Cu")
    (at 14 6 0)
    (uuid "fp-odd")
    (property "Reference" "X1")
    (model "models/not-a-model.foo")
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask"))))`;

test("3D importer inference covers general model formats and aliases", () => {
  assert.equal(modelImporterForSource("thing.STEP"), "step");
  assert.equal(modelImporterForSource("thing.stp?revision=2"), "step");
  assert.equal(modelImporterForSource("thing.igs"), "iges");
  assert.equal(modelImporterForSource("thing.VRML"), "wrl");
  assert.equal(modelImporterForSource("thing.glb"), "glb");
  assert.equal(modelImporterForSource("thing.gltf"), "gltf");
  assert.equal(modelImporterForSource("thing.obj"), "obj");
  assert.equal(modelImporterForSource("thing.stl"), "stl");
  assert.equal(modelImporterForSource("thing.3d.tsx"), "3d");
  assert.equal(modelImporterForSource("thing.foo"), null);
});

test("KiCad footprint model references preserve source and model transforms", () => {
  const footprint = importedBoard(BOARD)
    .footprints()
    .find((f) => f.ref === "U1")!;
  const refs = footprintModelReferences(footprint);
  assert.equal(refs.length, 2);
  assert.deepEqual(refs[0], {
    footprintUuid: "fp-top",
    footprintRef: "U1",
    footprintLibraryId: "Package_SO:SOIC-8",
    side: "top",
    source: "${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step",
    importer: "step",
    transform: {
      offset: [1, 2, 3],
      rotationDegrees: [0, 0, 10],
      scale: [1, 1, 1],
    },
  });
  // Legacy KiCad used `at` where modern files use `offset`.
  assert.deepEqual(refs[1]!.transform.offset, [0, 0, 0]);
  assert.equal(refs[1]!.importer, "wrl");
});

test("PCB projection is a standard 3D assembly with linked models and honest fallbacks", () => {
  const seen: string[] = [];
  const projection = projectPcbToThreeD(circuitOf(BOARD), {
    name: "Controller board",
    resolveModel(model) {
      seen.push(model.source);
      return model.importer === "step" ? { fileId: "drive-step-1" } : null;
    },
  });

  assert.equal(projection.document.name, "Controller board");
  assert.equal(projection.document.units, "mm");
  assert.equal(projection.document.isAssembly, true);
  assert.deepEqual(projection.document.assembly, { mates: [] });
  assert.equal(projection.linkedModelCount, 3);
  assert.equal(projection.proceduralFallbackCount, 2);
  assert.equal(projection.unsupportedModelCount, 1);
  assert.equal(seen.length, 3);

  const features = featureList(projection.document);
  const links = features.filter(
    (feature): feature is ExternalPartRef => feature.type === "externalPart",
  );
  assert.equal(links.length, 3);

  const step = links.find((feature) => feature.importer === "step")!;
  assert.equal(step.fileId, "drive-step-1");
  assert.equal(step.fileName, "${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8.step");
  assert.ok(Math.abs(step.placement.position[0] - 8) < 1e-9);
  assert.ok(Math.abs(step.placement.position[1] + 21) < 1e-9);
  assert.ok(Math.abs(step.placement.position[2] - 4.6) < 1e-9);

  const wrl = links.find((feature) => feature.importer === "wrl") as ExternalPartRef & {
    unitScaleMm: number;
  };
  assert.equal(wrl.unitScaleMm, 2.54);

  const glb = links.find((feature) => feature.importer === "glb") as ExternalPartRef & {
    unitScaleMm: number;
    placement: ExternalPartRef["placement"] & { scaleXYZ: [number, number, number] };
  };
  assert.equal(glb.unitScaleMm, 1000);
  assert.deepEqual(glb.placement.position, [25, -9, 0]);
  assert.deepEqual(glb.placement.scaleXYZ, [1, 2, 3]);
  assert.ok(Math.abs(Math.abs(glb.placement.quaternion[0]) - 1) < 1e-9);

  assert.equal(
    projection.components.find((component) => component.footprintRef === "U1")?.representation,
    "linked",
  );
  assert.equal(
    projection.components.find((component) => component.footprintRef === "R1")?.representation,
    "procedural",
  );
  assert.equal(
    projection.components.find((component) => component.footprintRef === "X1")?.modelReferences[0]
      ?.importer,
    null,
  );
});

test("board and fallback geometry are ordinary materialized 3D mesh features", () => {
  const document = pcbToThreeDDocument(circuitOf(BOARD));
  const board = document.features.eda_board_substrate as MeshBodyFeature;
  assert.equal(board.type, "meshBody");
  assert.ok(board.positions.length >= 36);
  assert.ok(board.indices.length >= 36);
  assert.ok(board.positions.some((value, index) => index % 3 === 2 && value === 1.6));
  assert.ok(board.indices.every((index) => index < board.positions.length / 3));
  assert.equal(document.bodyMeta.mesh_eda_board_substrate?.material?.color, "#17613a");
  for (const id of [
    "eda_bottom_mask",
    "eda_top_mask",
    "eda_top_copper",
    "eda_bottom_copper",
    "eda_plated_barrels",
    "eda_drills",
    "eda_top_silkscreen",
  ]) {
    const feature = document.features[id] as MeshBodyFeature;
    assert.equal(feature.type, "meshBody", `${id} should be standard 3D mesh geometry`);
    assert.ok(feature.positions.length > 0, `${id} should contain geometry`);
    assert.ok(document.bodyMeta[`mesh_${id}`]?.material, `${id} should have a PBR material`);
  }

  const fallback = featureList(document).find(
    (feature): feature is MeshBodyFeature =>
      feature.type === "meshBody" && feature.id.startsWith("eda_fallback_"),
  );
  assert.ok(fallback);
  assert.equal(fallback.positions.length, 24);
  assert.equal(fallback.indices.length, 36);
  assert.ok(document.bodyMeta[`mesh_${fallback.id}`]?.material);
});

/**
 * ONE READING OF Edge.Cuts: the substrate, the masks and the STEP assembly are one shape.
 *
 * The 3D view used to chain Edge.Cuts itself — it took the FIRST rectangle, circle or polygon it met and stitched
 * only lines — while the STEP assembly chained every line and arc into loops and kept the largest. A board with an
 * arc outline was therefore two different boards in the two pictures, and a cutout was not read by the view at all.
 * The outline is `boardProfile`'s now; this is the assertion that the view draws what the profile says.
 */
const STADIUM = `(kicad_pcb (version 20240108) (generator pcbnew)
 (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
 (gr_line (start 0 0) (end 30 0) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid e1))
 (gr_arc (start 30 0) (mid 35 5) (end 30 10) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid e2))
 (gr_line (start 30 10) (end 0 10) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid e3))
 (gr_line (start 0 10) (end 0 0) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid e4))
 (gr_rect (start 10 3) (end 20 7) (stroke (width 0.1) (type default)) (layer "Edge.Cuts") (uuid cut))
)`;

test("the 3D view draws the substrate from the one board profile, arc and cutout included", () => {
  const document = circuitOf(STADIUM);
  const profile = boardProfile(projectBoard(document));
  assert.equal(profile.source, "edge cuts", "lines and an arc close the outline");
  assert.equal(profile.cutouts.length, 1, "the rectangle inside the stadium is a cutout");

  // The profile is in world coordinates (x, -y); so are the mesh positions, which flip y themselves.
  const expected = loopPolygon(profile.outer).map((p) => `${p.x},${p.y}`);
  assert.ok(expected.length > 5, "the arc is sampled, so the outline is not the bounding rectangle");
  const substrate = pcbToThreeDDocument(document).features.eda_board_substrate as MeshBodyFeature;
  const drawn = new Set<string>();
  for (let index = 0; index < substrate.positions.length; index += 3)
    drawn.add(`${substrate.positions[index]},${substrate.positions[index + 1]}`);
  assert.deepEqual([...drawn].sort(), [...new Set(expected)].sort());
});

test("procedural package fallbacks can be omitted for exact-only consumers", () => {
  const projection = projectPcbToThreeD(circuitOf(BOARD), {
    includeProceduralFallbacks: false,
  });
  assert.equal(projection.proceduralFallbackCount, 0);
  assert.equal(
    projection.components.find((component) => component.footprintRef === "R1")?.representation,
    "omitted",
  );
  assert.equal(
    Object.keys(projection.document.features).some((id) => id.startsWith("eda_fallback_")),
    false,
  );
});

// ── The layer stack becomes planes and tags in the projection itself ───────────────────────────────

/**
 * The same board, with the `(setup (stackup …))` block KiCad writes once an author has filled in the
 * Board Setup dialog. Two-layer 1.6 mm: 0.035 mm outer copper, a 1.51 mm FR4 core, 0.01 mm mask, and
 * silkscreen / paste stating no thickness at all — which is what every real board looks like, and
 * what `unextrudableReason` refuses on.
 */
const STACKED_BOARD = BOARD.replace(
  "(general (thickness 1.6))",
  `(general (thickness 1.6))
  (setup
    (stackup
      (layer "F.SilkS" (type "Top Silk Screen"))
      (layer "F.Paste" (type "Top Solder Paste"))
      (layer "F.Mask" (type "Top Solder Mask") (thickness 0.01))
      (layer "F.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 1" (type "core") (thickness 1.51) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "B.Cu" (type "copper") (thickness 0.035))
      (layer "B.Mask" (type "Bottom Solder Mask") (thickness 0.01))
      (layer "B.Paste" (type "Bottom Solder Paste"))
      (layer "B.SilkS" (type "Bottom Silk Screen"))))`,
);

/** The ids are DERIVED, so a test asks the derivation for them rather than rebuilding the scheme. */
function layerOf(stack: LayerStack, name: string) {
  const layer = derivedLayers(stack).find((l) => l.name === name);
  assert.ok(layer, `${name} is not in the stack`);
  return layer;
}
const groupOf = (stack: LayerStack, name: string): string => {
  const id = layerOf(stack, name).groupId;
  assert.ok(id, `${name} has no group`);
  return id;
};
function planeOf(
  projection: ReturnType<typeof projectPcbToThreeD>,
  stack: LayerStack,
  name: string,
): number {
  const id = layerOf(stack, name).planeId;
  assert.ok(id, `${name} has no plane`);
  const feature = projection.document.features[id] as { type: string; offset: number };
  assert.equal(feature.type, "datumPlane");
  return feature.offset;
}

/** The lowest z of one mesh body's own vertices — where the geometry actually is, not where it is said to be. */
function meshBottom(projection: ReturnType<typeof projectPcbToThreeD>, featureId: string): number {
  const feature = projection.document.features[featureId] as { positions: number[] };
  assert.ok(feature?.positions?.length, `${featureId} has no mesh`);
  let lowest = Infinity;
  for (let i = 2; i < feature.positions.length; i += 3)
    lowest = Math.min(lowest, feature.positions[i]!);
  return lowest;
}

test("a board that states a cross-section gets its planes and its layer tags", () => {
  const projection = projectPcbToThreeD(circuitOf(STACKED_BOARD), { name: "Stacked" });
  const stack = projection.layers.stack;
  assert.ok(stack, "the stackup block must be read");
  assert.equal(projection.layers.refusal, null);

  // Two conductors → two planes; nine layers minus one dielectric → eight groups plus the stack group.
  assert.equal(projection.layers.planeIds.length, 2);
  assert.equal(projection.layers.groupIds.length, 9);

  // F.Cu sits one core plus one foil above B.Cu's bottom face: 0.035 + 1.51 = 1.545 mm — and the
  // whole cross-section is anchored on where the bottom copper's bottom face actually is in this
  // document, which is one foil BELOW `plane_xy` (see the coplanarity test below).
  const fCu = planeOf(projection, stack, "F.Cu");
  const bCu = planeOf(projection, stack, "B.Cu");
  assert.ok(Math.abs(fCu - (1.545 - 0.035)) < 1e-12, `F.Cu at ${fCu}`);
  assert.ok(Math.abs(bCu - -0.035) < 1e-12, `B.Cu at ${bCu}`);

  // Every body the projection authors on a named layer carries that layer's tag, written in the same
  // step that created it.
  const memberships = projection.document.semanticVisibility!.memberships;
  const tagged = new Map(
    memberships.map((m) => [(m.target as { featureId: string }).featureId, m.groupId]),
  );
  assert.equal(tagged.get("eda_top_copper"), groupOf(stack, "F.Cu"));
  assert.equal(tagged.get("eda_bottom_copper"), groupOf(stack, "B.Cu"));
  assert.equal(tagged.get("eda_top_mask"), groupOf(stack, "F.Mask"));
  assert.equal(tagged.get("eda_bottom_mask"), groupOf(stack, "B.Mask"));
  assert.equal(tagged.get("eda_top_silkscreen"), groupOf(stack, "F.SilkS"));
  // The substrate belongs to no layer, so it carries no tag.
  assert.equal(tagged.has("eda_board_substrate"), false);
  assert.deepEqual(projection.layers.untaggedLayers, []);

  // And the list renders top-first off those groups, with the stack's colour.
  const rows = pcbLayerRows(stack, projection.document.semanticVisibility);
  assert.deepEqual(
    rows.map((row) => row.name),
    ["F.SilkS", "F.Paste", "F.Mask", "F.Cu", "B.Cu", "B.Mask", "B.Paste", "B.SilkS"],
  );
  assert.ok(rows.every((row) => row.generated));
  // THREE bodies on F.Cu, not one, and the difference is W5. There is the pad-copper mesh
  // (`eda_top_copper`), the F.Cu RUN, and the via — each an ordinary conductor feature rather than a
  // merged layer mesh. The board states one segment per layer and one via touching both.
  assert.equal(rows.find((row) => row.name === "F.Cu")!.memberCount, 3);
  assert.equal(
    rows.find((row) => row.name === "B.Cu")!.memberCount,
    2,
    "the B.Cu run plus its pads",
  );
});

test("W5 — the copper is CONDUCTORS, and each one is an ordinary body with copper on it", () => {
  const projection = projectPcbToThreeD(circuitOf(STACKED_BOARD), { name: "Stacked" });
  assert.deepEqual(projection.conductors.refusals, [], "every piece of copper lowered");
  assert.equal(projection.conductors.featureIds.length, 3, "two runs and a via");

  const types = projection.conductors.featureIds
    .map((id) => projection.document.features[id]!.type)
    .sort();
  assert.deepEqual(types, ["generateVia", "pcbTrace", "pcbTrace"]);

  // THE MERGED LAYER MESHES ARE GONE. `eda_top_copper` survives as the PAD copper only, and a board
  // whose only F.Cu copper was a track would now have no such body at all.
  const trace = projection.document.features[
    projection.conductors.featureIds.find(
      (id) => projection.document.features[id]!.type === "pcbTrace",
    )!
  ] as {
    conductor: { finishedThicknessMm: number; dielectricEpsR: number };
    layer: { name: string };
  };
  // The electrical half comes from the CROSS-SECTION the board states — 35 µm of copper against the
  // 4.5 the `(epsilon_r 4.5)` core declares — and nothing here is defaulted.
  assert.equal(trace.conductor.finishedThicknessMm, 0.035);
  assert.equal(trace.conductor.dielectricEpsR, 4.5);
});

test("W5 — copper with NO cross-section produces no body, and says so per conductor", () => {
  // `BOARD` states no stackup, so there is no elevation and no foil thickness. Drawing the copper
  // anyway is what the mesh path did, at invented 0.035/1.6 mm numbers that looked right.
  const projection = projectPcbToThreeD(circuitOf(BOARD), { name: "Plain" });
  assert.equal(projection.layers.stack, null);
  assert.deepEqual(projection.conductors.featureIds, []);
  assert.equal(projection.conductors.refusals.length, 3, "one per piece of copper, named");
  assert.match(projection.conductors.refusals[0]!.reason, /no cross-section/);
});

test("the datum conductor's plane is COPLANAR with the copper tagged onto it, by construction", () => {
  // L4: where the cross-section sits in this document used to be a sentence — `plane_xy` was
  // documented as "meaning" the datum conductor's bottom face and was nothing of the kind, so every
  // generated plane was one foil thickness out. It is `datumOffsetMm` now, computed from the same
  // `deriveBoardLayerStack` values the meshes are built from, and this measures the result against
  // the mesh's OWN VERTICES rather than against either path's arithmetic.
  const projection = projectPcbToThreeD(circuitOf(STACKED_BOARD), { name: "Stacked" });
  const stack = projection.layers.stack!;
  const bottomCopper = meshBottom(projection, "eda_bottom_copper");
  assert.ok(
    Math.abs(planeOf(projection, stack, "B.Cu") - bottomCopper) < 1e-12,
    `B.Cu plane ${planeOf(projection, stack, "B.Cu")} vs copper bottom ${bottomCopper}`,
  );
});

test("top pad copper and its conductor plane share the declared stack elevation", () => {
  const projection = projectPcbToThreeD(circuitOf(STACKED_BOARD), { name: "Stacked" });
  const stack = projection.layers.stack!;
  const topCopper = meshBottom(projection, "eda_top_copper");
  const plane = planeOf(projection, stack, "F.Cu");
  assert.ok(Math.abs(topCopper - plane) < 1e-9, `disagreement ${topCopper - plane} mm`);
  const substrate = projection.document.features.eda_board_substrate as MeshBodyFeature;
  const zs = substrate.positions.filter((_, index) => index % 3 === 2);
  assert.ok(
    Math.abs(Math.max(...zs) - 1.51) < 1e-9,
    "dielectric slab is the declared core, not the finished-board thickness",
  );
});

test("a layer the board DRAWS on that the stackup omits is reported, not skipped quietly", () => {
  // `LayerTags.untagged` was only ever asserted to be empty, so deleting the line that records it
  // changed nothing anybody could see. This is the other half.
  const withoutSilk = STACKED_BOARD.replace(
    '      (layer "F.SilkS" (type "Top Silk Screen"))\n',
    "",
  );
  assert.notEqual(withoutSilk, STACKED_BOARD, "the fixture edit must actually apply");
  const projection = projectPcbToThreeD(circuitOf(withoutSilk), { name: "Silk off the stackup" });
  const stack = projection.layers.stack!;
  assert.equal(
    stack.layers.some((l) => l.name === "F.SilkS"),
    false,
    "the stackup no longer declares the silkscreen",
  );
  // The board still draws a legend on it, so the projection still authors the body — and says so.
  assert.ok(
    projection.document.features.eda_top_silkscreen,
    "the silkscreen body is still authored",
  );
  assert.deepEqual(projection.layers.untaggedLayers, ["F.SilkS"]);
  const tagged = projection.document.semanticVisibility!.memberships.map(
    (m) => (m.target as { featureId: string }).featureId,
  );
  assert.equal(
    tagged.includes("eda_top_silkscreen"),
    false,
    "it is untagged, and that is REPORTED",
  );
});

test("a board that states NO cross-section reports the absence and generates nothing", () => {
  const projection = projectPcbToThreeD(circuitOf(BOARD), { name: "Plain" });
  assert.equal(projection.layers.stack, null);
  assert.deepEqual(projection.layers.planeIds, []);
  assert.deepEqual(projection.layers.groupIds, []);
  assert.equal(projection.layers.refusal, null);
  assert.equal(
    Object.values(projection.document.features).some((f) => f.type === "datumPlane"),
    false,
    "no plane may be invented for a board that states no thickness",
  );
});

test("a cross-section that cannot place its conductors is REPORTED, not substituted", () => {
  const broken = STACKED_BOARD.replace(
    `(layer "dielectric 1" (type "core") (thickness 1.51) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))`,
    `(layer "dielectric 1" (type "core") (material "FR4") (epsilon_r 4.5))`,
  );
  const projection = projectPcbToThreeD(circuitOf(broken), { name: "Silent core" });
  assert.ok(projection.layers.stack);
  assert.match(projection.layers.refusal ?? "", /dielectric 1/);
  assert.match(projection.layers.refusal ?? "", /F\.Cu/);
  assert.deepEqual(projection.layers.planeIds, []);
  assert.equal(
    Object.values(projection.document.features).some((f) => f.type === "datumPlane"),
    false,
  );
  // The board still opens: geometry is unaffected by the absence of a datum.
  assert.ok(projection.document.features.eda_board_substrate);
});

// ── BAND ②: the projection produces TERMINALS, not just bodies ──────────────────────────────────────
//
// Until 2026-09-03 it produced none. `linkedPartFeature` emitted an `ExternalPartRef` with no
// `footprint`, so `documentPads` on the only PCB-carrying document that ships returned [] — and every
// consumer downstream of a pad answered EMPTY rather than MISSING: `realisedNets` found nothing, the
// ratsnest published an empty annotation list, and the derived-overlay panel rendered
// "Ratsnest · trusted · 0 marks" on a board whose entire schematic intent was unrealised, pixel-
// identical to a fully routed one. That is the acceptance bar's own must-fail hazard arriving through
// the front door.

test("every placed footprint becomes a TERMINAL PRODUCER carrying its pads and its declared part", () => {
  const circuit = circuitOf(STACKED_BOARD);
  const projection = projectPcbToThreeD(circuit, { name: "Stacked" });
  assert.deepEqual(projection.pads.refusals, []);
  assert.equal(projection.pads.featureIds.length, 4, "U1, J1, R1 and X1 all place pads");

  const pads = documentPads(projection.document);
  const byId = new Map(pads.map((p) => [p.id, p]));

  // R1 IS ROTATED 30°, and that is the point of choosing it. The expectations below are stated so
  // they hold under EITHER sign convention for KiCad's rotation, because the thing being tested is
  // that the rotation reached the pad at all — reading the footprint's origin and ignoring `rot`
  // (which is what `componentPlacement`'s translation half alone would do) puts both pads on v = -6
  // and 1.6 mm apart in u, and every assertion here fails.
  const r1 = projection.pads.featureIds.find((id) => id.includes("fp_fallback"))!;
  const p1 = byId.get(padId(r1, "F.Cu", "1"))!;
  const p2 = byId.get(padId(r1, "F.Cu", "2"))!;
  assert.ok(p1 && p2, "R1's two pads are in the census");
  const cos30 = Math.cos((30 * Math.PI) / 180);
  const sin30 = Math.sin((30 * Math.PI) / 180);
  // The footprint declares its pads at ±0.8 mm about its own origin: 1.6 mm apart, centred on (7, -6)
  // in the document's y-up frame, at 30° to the plane's u.
  assert.ok(Math.abs(Math.hypot(p2.at[0] - p1.at[0], p2.at[1] - p1.at[1]) - 1.6) < 1e-9);
  assert.ok(
    Math.abs((p1.at[0] + p2.at[0]) / 2 - 7) < 1e-9,
    `u midpoint ${(p1.at[0] + p2.at[0]) / 2}`,
  );
  assert.ok(
    Math.abs((p1.at[1] + p2.at[1]) / 2 - -6) < 1e-9,
    `v midpoint ${(p1.at[1] + p2.at[1]) / 2}`,
  );
  assert.ok(Math.abs(Math.abs(p2.at[0] - p1.at[0]) - 1.6 * cos30) < 1e-9, "|du| = 1.6 cos30");
  assert.ok(Math.abs(Math.abs(p2.at[1] - p1.at[1]) - 1.6 * sin30) < 1e-9, "|dv| = 1.6 sin30");

  // …and the exact numbers are the SAME arithmetic the pad COPPER is drawn with — a second derivation
  // in this package that knows nothing about terminals — which is the property that makes a crosshair
  // land on the metal rather than near it.
  const meshPads = importedBoard(STACKED_BOARD)
    .footprints()
    .find((f) => f.ref === "R1")!.pads;
  for (const [pad, terminal] of [
    [p1, "1"],
    [p2, "2"],
  ] as const) {
    const mesh = derivePadRenderProfile(meshPads.find((m) => m.number === terminal)!);
    assert.ok(
      Math.abs(pad.at[0] - mesh.cx) < 1e-12 && Math.abs(pad.at[1] - mesh.cy) < 1e-12,
      `pad ${terminal}: terminal (${pad.at}) vs copper (${mesh.cx}, ${mesh.cy})`,
    );
  }

  // J1's pad is `*.Cu` — a through-hole pin. ONE terminal, one pad per copper layer.
  const j1 = projection.pads.featureIds.find((id) => id.includes("fp_bottom"))!;
  const through = pads.filter((p) => p.producer === j1);
  assert.deepEqual(
    through.map((p) => p.layer).sort(),
    ["B.Cu", "F.Cu"],
    "a *.Cu pad is on every copper layer the cross-section declares",
  );
  assert.deepEqual([...new Set(through.map((p) => p.terminal))], ["1"], "and it is ONE pin");
});

test("the placement DECLARES which schematic part it realises — never a designator match", () => {
  const circuit = circuitOf(STACKED_BOARD);
  const projection = projectPcbToThreeD(circuit, { name: "Stacked" });
  const parts = new Map(readParts(circuit).map((p) => [p.node.id, p.params.ref]));
  const placements = projection.pads.featureIds.map(
    (id) => projection.document.features[id] as ExternalPartRef,
  );
  for (const placement of placements) {
    const part = placement.footprint?.part;
    assert.ok(part, `${placement.id} declares no part`);
    assert.ok(parts.has(part), `${placement.id} names "${part}", which is not a part NODE id`);
    // A node id, not a reference designator: the two are different strings on purpose.
    assert.ok(!parts.get(part)!.startsWith(part), `${part} looks like a designator`);
  }
  assert.deepEqual(
    placements.map((p) => parts.get(p.footprint!.part!)).sort(),
    ["J1", "R1", "U1", "X1"],
    "every part on the board is realised by exactly one placement",
  );
});

test("a board with no cross-section REPORTS that its pads have no plane, rather than minting none", () => {
  // `BOARD` states no stackup, so there are no layer planes and a pad has nowhere to be. The absence
  // is named per footprint — an empty pad census with no reason is the failure this whole test block
  // is about.
  const projection = projectPcbToThreeD(circuitOf(BOARD), { name: "Plain" });
  assert.deepEqual(projection.pads.featureIds, []);
  assert.equal(projection.pads.refusals.length, 4);
  for (const refusal of projection.pads.refusals)
    assert.match(refusal.reason, /no cross-section|has no pad on any copper layer/);
  assert.deepEqual(documentPads(projection.document), []);
});

test("the footprint↔part pairing is an IDENTITY JOIN, and an unjoinable one REFUSES", () => {
  // It used to be POSITIONAL across a text seam: `exportKicadPcb` wrote one footprint form per part
  // in `readParts` order and `PcbDocument` read them back in that order, so the two lists were "the
  // same list" only for as long as nobody changed the exporter's emission order — and a part that
  // could not be exported at all (an unplaced one) made the whole projection throw.
  //
  // The projection reads the DOCUMENT now, so a footprint carries the id of the part node it came
  // from and the join is exact. The designator check survives as a FALSIFIER — it can only ever
  // disagree — because a wrong correspondence is silent: every net through a mis-paired part would be
  // diffed against the wrong copper and the board would look routed.
  const circuit = circuitOf(STACKED_BOARD);
  const board = projectBoard(circuit);
  const footprints = board.footprints();
  const parts = readParts(circuit);
  assert.ok(parts.length >= 2);

  const paired = pairFootprintsWithParts(footprints, parts);
  assert.equal(paired.length, footprints.length);
  for (const [footprint, part] of paired) {
    assert.equal(footprint.id, part.node.id, "the join key is the part node's id");
    assert.equal(footprint.ref, part.params.ref);
  }

  // A footprint whose part is NOT in the roster cannot be paired, and must not fall back to the
  // reference designator — which would find one, because the swapped roster still holds every ref.
  assert.throws(
    () => pairFootprintsWithParts(footprints, parts.slice(1)),
    (error: unknown) => {
      const message = String((error as Error).message);
      assert.match(message, /names no part node in this circuit/);
      assert.ok(
        message.includes(`"${footprints[0]!.id}"`),
        `the refusal must name the footprint it could not join, said: ${message}`,
      );
      return true;
    },
  );

  // And a part node whose designator no longer matches the footprint derived from it is a stale
  // document, named on BOTH sides rather than quietly preferred one way.
  const renamed = parts.map((part, index) =>
    index === 0 ? { ...part, params: { ...part.params, ref: `${part.params.ref}_MOVED` } } : part,
  );
  assert.throws(
    () => pairFootprintsWithParts(footprints, renamed),
    (error: unknown) => {
      const message = String((error as Error).message);
      assert.ok(
        message.includes(`"${footprints[0]!.ref}"`) && message.includes(`_MOVED"`),
        `the refusal must name BOTH sides of the disagreement, said: ${message}`,
      );
      return true;
    },
  );
});

test("the shipped native board places all copper inside its board XY bounds", () => {
  const projection = projectPcbToThreeD(demoBoard());
  const { document, boardBounds: b } = projection;
  let traceCount = 0;
  let viaCount = 0;
  for (const feature of Object.values(document.features)) {
    if (feature.type === "pcbTrace" || feature.type === "copperPour") {
      const plan = conductorPlan(document, feature);
      assert.ok(!("kind" in plan), `conductor ${feature.id} refused`);
      for (const chain of plan.centrelines)
        for (const segment of chain.segments) {
          for (const p of [segment.from, segment.to]) {
            assert.ok(
              p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY,
              `${feature.id} at (${p.x},${p.y}) outside ${JSON.stringify(b)}`,
            );
          }
        }
      traceCount++;
    } else if (feature.type === "generateVia") {
      const plan = viaPlan(document, feature);
      assert.ok(!("kind" in plan));
      for (const {
        at: [x, y],
      } of plan.barrels)
        assert.ok(
          x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY,
          `${feature.id} at (${x},${y}) outside board`,
        );
      viaCount++;
    }
  }
  assert.ok(
    traceCount > 20 && viaCount >= 10,
    "actual native demo conductors reached the production projection",
  );
});

test("unequal outer foils keep both pad meshes on their own planes and preserve finished thickness", () => {
  const text = STACKED_BOARD.replace(
    '(layer "F.Cu" (type "copper") (thickness 0.035))',
    '(layer "F.Cu" (type "copper") (thickness 0.070))',
  )
    .replace(
      '(layer "B.Cu" (type "copper") (thickness 0.035))',
      '(layer "B.Cu" (type "copper") (thickness 0.018))',
    )
    .replace("(thickness 1.51)", "(thickness 1.492)");
  assert.notEqual(text, STACKED_BOARD);
  const projection = projectPcbToThreeD(circuitOf(text));
  assert.equal(projection.layers.refusal, null);
  const zs = (id: string) =>
    (projection.document.features[id] as MeshBodyFeature).positions.filter((_, i) => i % 3 === 2);
  for (const [name, id, foil] of [
    ["F.Cu", "eda_top_copper", 0.07],
    ["B.Cu", "eda_bottom_copper", 0.018],
  ] as const) {
    const points = zs(id);
    assert.ok(
      Math.abs(Math.min(...points) - planeOf(projection, projection.layers.stack!, name)) < 1e-9,
    );
    assert.ok(
      Math.abs(Math.max(...points) - Math.min(...points) - foil) < 1e-9,
      `${name} actual pad foil thickness`,
    );
  }
  assert.ok(
    Math.abs(Math.max(...zs("eda_top_mask")) - Math.min(...zs("eda_bottom_mask")) - 1.6) < 1e-9,
  );
});
