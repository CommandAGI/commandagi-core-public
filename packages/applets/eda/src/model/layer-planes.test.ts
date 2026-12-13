/**
 * THE GENERATOR, ANCHORED ON A PUBLISHED CROSS-SECTION.
 *
 * The offsets here are NOT read back from this code. They are the partial sums of JLCPCB's published
 * `JLC04161H-7628` four-layer 1.6 mm stackup — 1 oz outer copper 0.035 mm, 7628 prepreg 0.2104 mm,
 * 0.5 oz inner copper 0.0152 mm, core 1.065 mm — computed by hand in the assertions. The transcription
 * has its own check: those seven plies sum to 1.5862 mm, which with solder mask is the 1.6 mm finished
 * board the part number names, so a mistyped digit does not land near 1.6 and the sum test catches it.
 *
 * That matters because a test that only counted planes would pass on a four-layer board whose every
 * plane sat at z = 0.
 *
 * ── WHAT THE STRUCTURAL ASSERTIONS ARE FOR ────────────────────────────────────────────────────────
 *
 * Clause 3 has two halves: the list is ORDERED BY THE STACK, and the order is NOT STORED A SECOND TIME
 * on the tag tree. The first half is checked by reversing the group insertion order and asserting the
 * rows do not move. The second used to be checked by a regex over key NAMES — `/order|index|position|
 * rank|z/i` — and a mutation that wrote `stackDepth: layer.index` onto every layer group SURVIVED it,
 * because the guard was spelling and the law is structure. So the stored group and the stored plane
 * are now compared WHOLE against what the stack independently implies: a field that is not derived
 * from the stack cannot be written under any name, and a derived field cannot be frozen to a constant.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { danglingReferences, featureAncestors } from "@commandagi/3d-core/feature-graph";
import { emptySketch } from "@commandagi/3d-core/sketch/types";

import { layerColor } from "./layer-color";
import {
  datumElevations,
  undatumableReason,
  unextrudableReason,
  type LayerStack,
  type StackLayer,
} from "./layer-stack";
import {
  assignFeatureToLayer,
  derivedLayers,
  generateLayerPlanes,
  layerPositions,
  LayerStackRefusal,
  pcbLayerRows,
  setLayerVisible,
  type LayerPlaneOptions,
} from "./layer-planes";

// ── The published cross-section ────────────────────────────────────────────────────────────────────

/** JLCPCB JLC04161H-7628, copper + dielectric only: four conductors, three plies between them. */
const JLC_CORE: StackLayer[] = [
  { name: "F.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1 },
  { name: "PP1", role: "dielectric", ply: "prepreg", thickness: 0.2104 },
  { name: "In1.Cu", role: "conductor", thickness: 0.0152, copperWeightOz: 0.5 },
  { name: "CORE", role: "dielectric", ply: "core", thickness: 1.065 },
  { name: "In2.Cu", role: "conductor", thickness: 0.0152, copperWeightOz: 0.5 },
  { name: "PP2", role: "dielectric", ply: "prepreg", thickness: 0.2104 },
  { name: "B.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1 },
];

function coreStack(): LayerStack {
  return { id: "jlc04161h", domain: "pcb", units: "mm", layers: JLC_CORE.map((l) => ({ ...l })) };
}

/** The same board as a real `.kicad_pcb` states it: mask and silkscreen present, mostly thickness-less. */
function kicadStack(): LayerStack {
  return {
    id: "jlc04161h",
    domain: "pcb",
    units: "mm",
    layers: [
      { name: "F.SilkS", role: "silkscreen" },
      { name: "F.Paste", role: "paste" },
      { name: "F.Mask", role: "mask", thickness: 0.01 },
      ...JLC_CORE.map((l) => ({ ...l })),
      { name: "B.Mask", role: "mask", thickness: 0.01 },
      { name: "B.Paste", role: "paste" },
      { name: "B.SilkS", role: "silkscreen" },
    ],
  };
}

/** The cross-section is anchored where the document's own XY plane is, unless a test says otherwise. */
const AT_XY: LayerPlaneOptions = { base: "plane_xy", datumOffsetMm: 0 };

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

/** The ids are DERIVED, so a test asks the derivation for them rather than rebuilding the scheme. */
function layerOf(stack: LayerStack, name: string) {
  const layer = derivedLayers(stack).find((l) => l.name === name);
  assert.ok(layer, `${name} is not in the stack`);
  return layer;
}
const planeIdOf = (stack: LayerStack, name: string): string => {
  const id = layerOf(stack, name).planeId;
  assert.ok(id, `${name} has no plane`);
  return id;
};
const groupIdOf = (stack: LayerStack, name: string): string => {
  const id = layerOf(stack, name).groupId;
  assert.ok(id, `${name} has no group`);
  return id;
};

const meshBody = (id: string) =>
  ({ id, name: id, type: "meshBody", positions: [], indices: [] }) as never;

function closeTo(actual: number | null, expected: number, what: string): void {
  assert.equal(typeof actual, "number", `${what}: expected a number, got ${actual}`);
  assert.ok(
    Math.abs((actual as number) - expected) < 1e-12,
    `${what}: expected ${expected}, got ${actual}`,
  );
}

// ── The transcription checks itself ────────────────────────────────────────────────────────────────

test("the transcribed stackup sums to the 1.5862 mm of copper and laminate JLC publishes", () => {
  const total = JLC_CORE.reduce((a, l) => a + (l.thickness ?? 0), 0);
  closeTo(total, 1.5862, "sum of plies");
  // …and that is the 1.6 mm finished board of the part number, once solder mask is on it.
  assert.ok(1.6 - total > 0 && 1.6 - total < 0.03, `mask allowance ${1.6 - total} mm`);
});

// ── Clause 1: four planes, four groups, AT THE RIGHT PLACES ───────────────────────────────────────

test("a four-layer stack yields four planes and four tag groups", () => {
  const stack = coreStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);

  assert.equal(gen.planeIds.length, 4);
  const planes = Object.values(gen.doc.features).filter((f) => f.type === "datumPlane");
  assert.equal(planes.length, 4);

  // The stack group plus one per layer. Only the four conductors here — a prepreg is bulk.
  assert.deepEqual(gen.groupIds, [
    gen.groupIds[0],
    groupIdOf(stack, "F.Cu"),
    groupIdOf(stack, "In1.Cu"),
    groupIdOf(stack, "In2.Cu"),
    groupIdOf(stack, "B.Cu"),
  ]);
  assert.equal(Object.keys(gen.doc.semanticVisibility!.groups).length, 5);
});

test("every plane sits at the stack's own accumulated thickness, not at a spacing", () => {
  const stack = coreStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const offset = (layer: string) => {
    const f = gen.doc.features[planeIdOf(stack, layer)];
    assert.equal(f?.type, "datumPlane");
    return (f as { offset: number }).offset;
  };

  // Hand-computed partial sums from the published table, datum = B.Cu's bottom face:
  //   B.Cu    0
  //   In2.Cu  0.035 + 0.2104                       = 0.2454
  //   In1.Cu  0.2454 + 0.0152 + 1.065              = 1.3256
  //   F.Cu    1.3256 + 0.0152 + 0.2104             = 1.5512
  closeTo(offset("B.Cu"), 0, "B.Cu");
  closeTo(offset("In2.Cu"), 0.2454, "In2.Cu");
  closeTo(offset("In1.Cu"), 1.3256, "In1.Cu");
  closeTo(offset("F.Cu"), 1.5512, "F.Cu");

  // …and the top conductor's plane is one copper thickness below the finished copper surface, which
  // is the same 1.5862 mm total read a different way.
  closeTo(offset("F.Cu") + 0.035, 1.5862, "F.Cu top face");

  // NO TWO PLANES COINCIDE. A four-plane board with every plane at z = 0 would satisfy a count.
  const zs = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map(offset);
  assert.equal(new Set(zs).size, 4);
});

test("a generated plane is EXACTLY the datum plane the stack implies and carries nothing else", () => {
  const stack = kicadStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  for (const layer of derivedLayers(stack)) {
    if (!layer.planeId) continue;
    assert.deepEqual(
      gen.doc.features[layer.planeId],
      {
        id: layer.planeId,
        name: layer.name,
        type: "datumPlane",
        base: "plane_xy",
        offset: layer.offsetMm,
      },
      `${layer.name}'s plane`,
    );
  }
});

test("the offsets are in MILLIMETRES whatever unit the stack states", () => {
  const um: LayerStack = {
    id: "ic",
    domain: "ic",
    units: "um",
    layers: [
      { name: "M2", role: "conductor", thickness: 0.9 },
      { name: "IMD1", role: "dielectric", thickness: 1.1 },
      { name: "M1", role: "conductor", thickness: 0.6 },
    ],
  };
  const gen = generateLayerPlanes(emptyDoc(), um, AT_XY);
  // M2 sits 0.6 + 1.1 = 1.7 µm above M1's bottom face → 0.0017 mm in the document's units.
  closeTo((gen.doc.features[planeIdOf(um, "M2")] as { offset: number }).offset, 0.0017, "M2");
  closeTo((gen.doc.features[planeIdOf(um, "M1")] as { offset: number }).offset, 0, "M1");
});

test("a layer BELOW the datum converts its units too, so an IC front-end is not 1000x too deep", () => {
  // The datum is the bottom-most CONDUCTOR, so a PDK's poly and substrate hang below it — which is
  // exactly the branch the µm test above never reaches, and where dropping the `* mm` conversion
  // survived every assertion this file used to make.
  const um: LayerStack = {
    id: "sky130-ish",
    domain: "ic",
    units: "um",
    layers: [
      { name: "M2", role: "conductor", thickness: 0.9 },
      { name: "IMD1", role: "dielectric", thickness: 1.1 },
      { name: "M1", role: "conductor", thickness: 0.6 },
      { name: "POLY", role: "poly", thickness: 0.18 },
      { name: "NWELL", role: "implant", thickness: 1.5 },
      { name: "SUB", role: "substrate", thickness: 300 },
    ],
  };
  const at = (name: string) => datumElevations(um).find((e) => e.name === name)!.offsetMm;
  // Downward from M1's bottom face, in millimetres: 0.18 µm, then a further 1.5 µm, then 300 µm.
  closeTo(at("POLY"), -0.00018, "POLY");
  closeTo(at("NWELL"), -0.00018 - 0.0015, "NWELL");
  closeTo(at("SUB"), -0.00018 - 0.0015 - 0.3, "SUB");
  // And it reaches the generated document: the poly level is a tagged layer with a real offset.
  const gen = generateLayerPlanes(emptyDoc(), um, AT_XY);
  closeTo(
    pcbLayerRows(um, gen.doc.semanticVisibility).find((r) => r.name === "POLY")!.offsetMm,
    -0.00018,
    "POLY row",
  );
});

// ── Clause 2: a fifth layer, and no other edit ────────────────────────────────────────────────────

test("adding a fifth conductor yields a fifth plane and a fifth group, from the stack alone", () => {
  const four = coreStack();
  const before = generateLayerPlanes(emptyDoc(), four, AT_XY);

  const five = coreStack();
  // Split PP2 into PP3 + In3.Cu + PP2 — a 6-layer build with the same plies.
  five.layers.splice(5, 0, { name: "PP3", role: "dielectric", ply: "prepreg", thickness: 0.2104 });
  five.layers.splice(6, 0, { name: "In3.Cu", role: "conductor", thickness: 0.0152 });

  const after = generateLayerPlanes(before.doc, five, AT_XY);
  assert.equal(after.planeIds.length, 5);
  assert.equal(after.groupIds.length, 6); // the stack group plus five layers
  assert.deepEqual(after.removedPlaneIds, []);
  assert.deepEqual(after.removedGroupIds, []);

  const offset = (layer: string) =>
    (after.doc.features[planeIdOf(five, layer)] as { offset: number }).offset;
  // Hand-computed again, datum = B.Cu:
  //   B.Cu   0
  //   In3.Cu 0.035 + 0.2104            = 0.2454
  //   In2.Cu 0.2454 + 0.0152 + 0.2104  = 0.4710
  //   In1.Cu 0.4710 + 0.0152 + 1.065   = 1.5512
  //   F.Cu   1.5512 + 0.0152 + 0.2104  = 1.7768
  closeTo(offset("B.Cu"), 0, "B.Cu");
  closeTo(offset("In3.Cu"), 0.2454, "In3.Cu");
  closeTo(offset("In2.Cu"), 0.471, "In2.Cu");
  closeTo(offset("In1.Cu"), 1.5512, "In1.Cu");
  closeTo(offset("F.Cu"), 1.7768, "F.Cu");

  // The layers that were already there MOVED, because the cross-section did.
  const beforeIn1 = (before.doc.features[planeIdOf(four, "In1.Cu")] as { offset: number }).offset;
  assert.notEqual(beforeIn1, offset("In1.Cu"));
});

// ── Only a conductor gets a plane ─────────────────────────────────────────────────────────────────

test("a layer that is not a conductor gets NO plane", () => {
  const stack = kicadStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  assert.equal(gen.planeIds.length, 4);
  const planeIds = new Set(gen.planeIds);
  for (const layer of derivedLayers(stack)) {
    if (layer.role === "conductor") {
      assert.ok(layer.planeId && planeIds.has(layer.planeId), `${layer.name} must have a plane`);
    } else {
      assert.equal(layer.planeId, null, `${layer.name} must have no plane`);
    }
  }
});

test("the layers artwork is authored on get a tag group; the bulk does not", () => {
  const stack = kicadStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const groups = gen.doc.semanticVisibility!.groups;
  // 13 layers, three of them dielectric bulk → 10 layer groups plus the stack group.
  assert.equal(Object.keys(groups).length, 11);
  for (const name of ["F.SilkS", "F.Paste", "F.Mask", "B.Mask", "B.Paste", "B.SilkS"]) {
    assert.ok(groups[groupIdOf(stack, name)], `${name} must have a tag group`);
  }
  for (const name of ["PP1", "CORE", "PP2"]) {
    assert.equal(layerOf(stack, name).groupId, null, `${name} must have no tag group`);
  }
});

// ── Clause 4: a missing thickness is refused, naming the layer ────────────────────────────────────

test("a stack missing a thickness between two conductors REFUSES, naming the layer", () => {
  const stack = coreStack();
  delete stack.layers[3]!.thickness; // CORE
  assert.throws(
    () => generateLayerPlanes(emptyDoc(), stack, AT_XY),
    (error: unknown) => {
      assert.ok(error instanceof LayerStackRefusal);
      assert.match(error.message, /CORE/);
      assert.match(error.message, /In1\.Cu/); // the conductor it blocked
      assert.match(error.message, /F\.Cu/);
      assert.ok(error.layers.includes("CORE"));
      return true;
    },
  );
});

test("a conductor with no thickness of its own refuses too — it is between the others", () => {
  const stack = coreStack();
  delete stack.layers[4]!.thickness; // In2.Cu
  assert.throws(
    () => derivedLayers(stack),
    (error: unknown) => error instanceof LayerStackRefusal && /In2\.Cu/.test(error.message),
  );
});

test("a stack with no conductor at all is refused, because there is no datum", () => {
  const stack: LayerStack = {
    id: "mask-only",
    domain: "pcb",
    units: "mm",
    layers: [{ name: "F.Mask", role: "mask", thickness: 0.01 }],
  };
  assert.throws(
    () => derivedLayers(stack),
    (error: unknown) => error instanceof LayerStackRefusal && /no conductor layer/.test(error.message),
  );
  assert.match(undatumableReason(stack) ?? "", /no conductor layer/);
});

test("two layers of one name are refused, because the name is the join key", () => {
  const stack = coreStack();
  stack.layers[2]!.name = "F.Cu";
  assert.throws(
    () => derivedLayers(stack),
    (error: unknown) => error instanceof LayerStackRefusal && /more than once/.test(error.message),
  );
});

test("two names that collide once made id-safe are refused, not merged", () => {
  const stack = coreStack();
  stack.layers[2]!.name = "F-Cu"; // segments to "F_Cu", same as "F.Cu"
  assert.throws(
    () => derivedLayers(stack),
    (error: unknown) =>
      error instanceof LayerStackRefusal && /collide once made id-safe/.test(error.message),
  );
});

test("a base plane the document does not have is refused, never defaulted to XY", () => {
  assert.throws(
    () => generateLayerPlanes(emptyDoc(), coreStack(), { ...AT_XY, base: "plane_that_is_not_there" }),
    (error: unknown) =>
      error instanceof LayerStackRefusal && /no plane "plane_that_is_not_there"/.test(error.message),
  );
});

// ── Where the cross-section sits is a NUMBER, not a meaning attached to a plane ───────────────────

test("the datum's place in the document is stated, and every plane moves with it rigidly", () => {
  const stack = coreStack();
  const atXy = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  // The one production caller anchors the cross-section on the bottom copper's bottom face, which in
  // its own mesh geometry hangs one foil below XY. Stating that number is the whole mechanism.
  const lowered = generateLayerPlanes(emptyDoc(), stack, { base: "plane_xy", datumOffsetMm: -0.035 });
  for (const name of ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]) {
    const before = (atXy.doc.features[planeIdOf(stack, name)] as { offset: number }).offset;
    const after = (lowered.doc.features[planeIdOf(stack, name)] as { offset: number }).offset;
    closeTo(after - before, -0.035, name);
  }
  // The SEPARATIONS are the stack's and do not move with the anchor.
  const gap = (doc: ThreeDDocument, a: string, b: string) =>
    (doc.features[planeIdOf(stack, a)] as { offset: number }).offset -
    (doc.features[planeIdOf(stack, b)] as { offset: number }).offset;
  closeTo(gap(lowered.doc, "F.Cu", "B.Cu"), gap(atXy.doc, "F.Cu", "B.Cu"), "F.Cu → B.Cu");
});

test("a datum offset that is not a number is refused rather than assumed to be zero", () => {
  assert.throws(
    () => generateLayerPlanes(emptyDoc(), coreStack(), { base: "plane_xy", datumOffsetMm: NaN }),
    (error: unknown) =>
      error instanceof LayerStackRefusal && /no finite datumOffsetMm/.test(error.message),
  );
});

// ── The datum is NOT a weakened copy of the solid's elevations ────────────────────────────────────

test("an ordinary KiCad stackup cannot be extruded, and CAN be given planes", () => {
  const stack = kicadStack();
  // The solid refuses: silkscreen and paste state no thickness, so the board's Z extent is unknown.
  const solid = unextrudableReason(stack);
  assert.ok(solid && /F\.SilkS/.test(solid) && /B\.SilkS/.test(solid));
  // The datum does not, because none of those numbers stands between a conductor and the datum.
  assert.equal(undatumableReason(stack), null);

  // The conductors land in exactly the same places as in the copper-only stack — the mask and
  // silkscreen around them change nothing, which is the whole point of the datum.
  const core = generateLayerPlanes(emptyDoc(), coreStack(), AT_XY);
  const full = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  for (const name of ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]) {
    closeTo(
      (full.doc.features[planeIdOf(stack, name)] as { offset: number }).offset,
      (core.doc.features[planeIdOf(stack, name)] as { offset: number }).offset,
      name,
    );
  }
});

test("a layer below the datum whose thickness is stated still gets an offset; one beyond it is null", () => {
  const elevations = datumElevations(kicadStack());
  const at = (name: string) => elevations.find((e) => e.name === name)!;
  closeTo(at("B.Mask").offsetMm, -0.01, "B.Mask");
  assert.equal(at("B.Paste").offsetMm, null);
  assert.equal(at("B.SilkS").offsetMm, null);
  // Above the top conductor: F.Mask states a thickness so F.Paste is placed; F.SilkS is beyond it.
  closeTo(at("F.Mask").offsetMm, 1.5862, "F.Mask");
  closeTo(at("F.Paste").offsetMm, 1.5962, "F.Paste");
  assert.equal(at("F.SilkS").offsetMm, null);
});

// ── Idempotence ───────────────────────────────────────────────────────────────────────────────────

test("re-running on an unchanged stack changes nothing", () => {
  const stack = kicadStack();
  const once = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const twice = generateLayerPlanes(once.doc, stack, AT_XY);
  assert.deepEqual(twice.doc, once.doc);
  assert.deepEqual(twice.removedPlaneIds, []);
  assert.deepEqual(twice.removedGroupIds, []);
});

test("a hand edit to a generated plane or group is overwritten — it is derived, not authored", () => {
  const stack = coreStack();
  const once = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const tampered: ThreeDDocument = {
    ...once.doc,
    features: {
      ...once.doc.features,
      [planeIdOf(stack, "F.Cu")]: {
        ...(once.doc.features[planeIdOf(stack, "F.Cu")] as unknown as Record<string, unknown>),
        offset: 99,
      } as never,
    },
  };
  const again = generateLayerPlanes(tampered, stack, AT_XY);
  closeTo((again.doc.features[planeIdOf(stack, "F.Cu")] as { offset: number }).offset, 1.5512, "F.Cu");
});

test("the EYE survives regeneration, because visibility is a view state and not derived", () => {
  const stack = coreStack();
  const once = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const hidden = setLayerVisible(once.doc, stack, "In1.Cu", false);
  const again = generateLayerPlanes(hidden, stack, AT_XY);
  assert.equal(again.doc.semanticVisibility!.groups[groupIdOf(stack, "In1.Cu")]!.visible, false);
  assert.equal(pcbLayerRows(stack, again.doc.semanticVisibility).find((r) => r.name === "In1.Cu")!.visible, false);
});

// ── Clause 5: removal, and the two ways a layer is BOUND ──────────────────────────────────────────

test("removing a layer removes its plane and its group", () => {
  const stack = coreStack();
  const once = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const goneId = planeIdOf(stack, "In2.Cu");
  const groupGone = groupIdOf(stack, "In2.Cu");

  const thinner = coreStack();
  thinner.layers.splice(4, 2); // drop In2.Cu and PP2 — a two-layer-plus-one build
  const after = generateLayerPlanes(once.doc, thinner, AT_XY);

  assert.deepEqual(after.removedPlaneIds, [goneId]);
  assert.deepEqual(after.removedGroupIds, [groupGone]);
  assert.equal(after.doc.features[goneId], undefined);
  assert.equal(after.doc.semanticVisibility!.groups[groupGone], undefined);
  assert.equal(after.planeIds.length, 3);
  assert.deepEqual(danglingReferences(after.doc), []);
  // …and no membership is left pointing at a group that is gone. `danglingReferences` cannot see
  // this — it walks feature dependencies and never reads the tag tree — so it is asserted here.
  for (const membership of after.doc.semanticVisibility!.memberships) {
    assert.ok(after.doc.semanticVisibility!.groups[membership.groupId], membership.groupId);
  }
});

test("removing a layer something is standing on is a NAMED refusal, not a silent drop", () => {
  const stack = coreStack();
  const once = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const planeId = planeIdOf(stack, "In2.Cu");
  const withSketch: ThreeDDocument = {
    ...once.doc,
    features: {
      ...once.doc.features,
      trace_sketch: {
        id: "trace_sketch",
        name: "Inner trace",
        type: "sketch",
        plane: { type: "datum", plane: planeId },
        sketch: emptySketch(),
      } as never,
    },
  };

  const thinner = coreStack();
  thinner.layers.splice(4, 2);
  assert.throws(
    () => generateLayerPlanes(withSketch, thinner, AT_XY),
    (error: unknown) => {
      assert.ok(error instanceof LayerStackRefusal);
      assert.match(error.message, new RegExp(planeId));
      assert.match(error.message, /trace_sketch/);
      return true;
    },
  );
  // And the document is untouched: a refusal never half-applies.
  assert.ok(withSketch.features[planeId]);
});

test("removing a layer something is TAGGED ONTO is a named refusal too — the case the product makes", () => {
  // This is the binding every body in the shipped projection actually has. `projectPcbToThreeD`
  // authors mesh bodies that reference no plane at all, so the refusal above can NEVER fire for them;
  // their only tie to a layer is the membership, and dropping it left copper in the document
  // belonging to no layer with nothing anywhere reporting it.
  const stack = coreStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const withBody: ThreeDDocument = {
    ...gen.doc,
    features: { ...gen.doc.features, inner_copper: meshBody("inner_copper") },
  };
  const tagged = assignFeatureToLayer(withBody, stack, "In2.Cu", "inner_copper");
  assert.equal(tagged.semanticVisibility!.memberships.length, 1);

  const thinner = coreStack();
  thinner.layers.splice(4, 2);
  assert.throws(
    () => generateLayerPlanes(tagged, thinner, AT_XY),
    (error: unknown) => {
      assert.ok(error instanceof LayerStackRefusal);
      assert.match(error.message, new RegExp(groupIdOf(stack, "In2.Cu")));
      assert.match(error.message, /inner_copper/);
      return true;
    },
  );
  // The input is untouched: the membership is still there and still binds.
  assert.equal(tagged.semanticVisibility!.memberships.length, 1);
});

test("a SILKSCREEN layer's tag is protected as well, and it has no plane for the other refusal to see", () => {
  const stack = kicadStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  assert.equal(layerOf(stack, "F.SilkS").planeId, null, "silkscreen has no plane at all");
  const withBody: ThreeDDocument = {
    ...gen.doc,
    features: { ...gen.doc.features, legend: meshBody("legend") },
  };
  const tagged = assignFeatureToLayer(withBody, stack, "F.SilkS", "legend");

  const stripped = kicadStack();
  stripped.layers.splice(0, 1); // drop F.SilkS
  assert.throws(
    () => generateLayerPlanes(tagged, stripped, AT_XY),
    (error: unknown) =>
      error instanceof LayerStackRefusal &&
      /legend/.test(error.message) &&
      /membership is a reference/.test(error.message),
  );
});

test("the generator only ever touches its own namespace", () => {
  const stack = coreStack();
  const doc = emptyDoc();
  doc.features.user_datum = {
    id: "user_datum",
    name: "My plane",
    type: "datumPlane",
    base: "plane_xy",
    offset: 3,
  } as never;
  const gen = generateLayerPlanes(doc, stack, AT_XY);
  assert.deepEqual(gen.doc.features.user_datum, doc.features.user_datum);

  const thinner = coreStack();
  thinner.layers.splice(4, 2);
  const after = generateLayerPlanes(gen.doc, thinner, AT_XY);
  assert.ok(after.doc.features.user_datum, "an unowned plane must survive a layer removal");
});

// ── The namespace is the whole ownership claim, so it must be unambiguous ─────────────────────────

function oneLevelStack(id: string): LayerStack {
  return {
    id,
    domain: "ic",
    units: "um",
    layers: [{ name: "M1", role: "conductor", thickness: 0.6 }],
  };
}

test("a stack whose id is a PREFIX of another's does not own — or delete — the other's planes", () => {
  // With a single-underscore delimiter, stack "a" owned every id belonging to stack "a_b", so
  // regenerating "a" found `layer_a_b_M1_plane` owned-and-not-wanted and deleted it, silently.
  const inner = oneLevelStack("a_b");
  const outer = oneLevelStack("a");
  const first = generateLayerPlanes(emptyDoc(), inner, AT_XY);
  const second = generateLayerPlanes(first.doc, outer, AT_XY);

  assert.deepEqual(second.removedPlaneIds, [], "the other stack's plane must not be removed");
  assert.deepEqual(second.removedGroupIds, [], "the other stack's groups must not be removed");
  assert.equal(
    Object.values(second.doc.features).filter((f) => f.type === "datumPlane").length,
    2,
    "both stacks keep a plane",
  );
  assert.ok(second.doc.features[planeIdOf(inner, "M1")], "a_b's plane survives");
  assert.ok(second.doc.features[planeIdOf(outer, "M1")], "a's plane is generated");
});

test("two stack ids that collapse to one namespace are REFUSED, not silently merged", () => {
  const dotted = oneLevelStack("a.b");
  const scored = oneLevelStack("a_b");
  const first = generateLayerPlanes(emptyDoc(), dotted, AT_XY);
  assert.throws(
    () => generateLayerPlanes(first.doc, scored, AT_XY),
    (error: unknown) =>
      error instanceof LayerStackRefusal &&
      /already holds/.test(error.message) &&
      /a\.b/.test(error.message),
  );
});

// ── Membership ────────────────────────────────────────────────────────────────────────────────────

test("a conductor is tagged onto its layer at the moment it is authored", () => {
  const stack = coreStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const doc: ThreeDDocument = {
    ...gen.doc,
    features: { ...gen.doc.features, track_1: meshBody("track_1") },
  };
  const tagged = assignFeatureToLayer(doc, stack, "F.Cu", "track_1");
  assert.deepEqual(tagged.semanticVisibility!.memberships, [
    { groupId: groupIdOf(stack, "F.Cu"), target: { kind: "feature", featureId: "track_1" } },
  ]);
  assert.equal(pcbLayerRows(stack, tagged.semanticVisibility).find((r) => r.name === "F.Cu")!.memberCount, 1);

  // Tagging is idempotent, and it refuses what cannot bind.
  assert.deepEqual(
    assignFeatureToLayer(tagged, stack, "F.Cu", "track_1").semanticVisibility!.memberships.length,
    1,
  );
  assert.throws(
    () => assignFeatureToLayer(doc, stack, "F.Cu", "no_such_feature"),
    (error: unknown) => error instanceof LayerStackRefusal && /has no such/.test(error.message),
  );
  assert.throws(
    () => assignFeatureToLayer(doc, stack, "PP1", "track_1"),
    (error: unknown) => error instanceof LayerStackRefusal && /nothing is\s+authored on one/.test(error.message),
  );
});

test("a generated plane is an ORDINARY datumPlane a sketch can be placed on", () => {
  const stack = coreStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const planeId = planeIdOf(stack, "In1.Cu");
  const sketch = {
    id: "trace",
    name: "Trace",
    type: "sketch",
    plane: { type: "datum", plane: planeId },
    sketch: emptySketch(),
  };
  const doc: ThreeDDocument = {
    ...gen.doc,
    features: { ...gen.doc.features, trace: sketch as never },
  };
  // The reference RESOLVES like any other datum reference — no special case, no dangling edge — and
  // the plane is now an ancestor of the sketch drawn on it.
  assert.deepEqual(danglingReferences(doc), []);
  assert.ok(featureAncestors(doc, "trace").has(planeId));
  // A layer that is not a conductor has no plane to place it on, and says so by having none.
  assert.equal(layerOf(stack, "PP1").planeId, null);
});

// ── Clause 3: the list is a projection, and the ORDER is not on the tag tree ───────────────────────

test("the PCB layer list renders top-first from the stack, with the stack's colour", () => {
  const stack = kicadStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const rows = pcbLayerRows(stack, gen.doc.semanticVisibility);

  assert.deepEqual(
    rows.map((r) => r.name),
    ["F.SilkS", "F.Paste", "F.Mask", "F.Cu", "In1.Cu", "In2.Cu", "B.Cu", "B.Mask", "B.Paste", "B.SilkS"],
  );
  assert.deepEqual(
    rows.map((r) => r.sketchable),
    [false, false, false, true, true, true, true, false, false, false],
  );
  assert.ok(rows.every((r) => r.generated));
  assert.ok(rows.every((r) => r.visible));
  assert.equal(rows.find((r) => r.name === "F.Cu")!.color, layerColor("F.Cu"));
  assert.equal(rows.find((r) => r.name === "B.Cu")!.color, layerColor("B.Cu"));
});

test("the ORDER is not stored on the tag tree — shuffling the groups does not move a row", () => {
  const stack = kicadStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const state = gen.doc.semanticVisibility!;
  const reversed = {
    ...state,
    groups: Object.fromEntries(Object.entries(state.groups).reverse()),
  };
  assert.deepEqual(pcbLayerRows(stack, reversed), pcbLayerRows(stack, state));
});

test("a layer group carries EXACTLY what the stack states about it, and nothing that could be an order", () => {
  // The whole group is compared, not its key names: a second account of the cross-section cannot hide
  // under a name a regex does not know (`stackDepth`, `sortKey`, `tier`, `ply`, `above`), and a
  // derived field cannot be frozen to a constant either, because the expectation is recomputed from
  // the stack rather than read back from the document.
  const stack = kicadStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const groups = gen.doc.semanticVisibility!.groups;
  const rootId = gen.groupIds[0]!;

  assert.deepEqual(groups[rootId], { id: rootId, name: stack.id, category: "Layer stack" });
  for (const layer of derivedLayers(stack)) {
    if (!layer.groupId) continue;
    assert.deepEqual(
      groups[layer.groupId],
      {
        id: layer.groupId,
        name: layer.name,
        color: layer.color,
        category: layer.role,
        parentId: rootId,
      },
      `${layer.name}'s group`,
    );
  }
  // The eye is the ONE field a person may add, and it is a view state rather than a derived one.
  const hidden = setLayerVisible(gen.doc, stack, "In1.Cu", false);
  assert.deepEqual(hidden.semanticVisibility!.groups[groupIdOf(stack, "In1.Cu")], {
    id: groupIdOf(stack, "In1.Cu"),
    name: "In1.Cu",
    color: layerOf(stack, "In1.Cu").color,
    category: "conductor",
    parentId: rootId,
    visible: false,
  });
});

test("hiding the stack group hides every layer row, through the tag hierarchy", () => {
  const stack = coreStack();
  const gen = generateLayerPlanes(emptyDoc(), stack, AT_XY);
  const state = gen.doc.semanticVisibility!;
  const rootId = gen.groupIds[0]!;
  const hidden = {
    ...state,
    groups: { ...state.groups, [rootId]: { ...state.groups[rootId]!, visible: false } },
  };
  assert.ok(pcbLayerRows(stack, hidden).every((r) => !r.visible));
  for (const group of Object.values(state.groups)) {
    if (group.id !== rootId) assert.equal(group.parentId, rootId);
  }
});

test("a document the generator has not run on renders rows that say so", () => {
  const rows = pcbLayerRows(coreStack(), undefined);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => !r.generated));
  assert.ok(rows.every((r) => r.memberCount === 0));
});

// ── Order and colour without a single thickness ───────────────────────────────────────────────────

test("layerPositions is total: a stack that states no thickness still has an order and a colour", () => {
  // This is what the 2D canvas's overlay list reads, and it must render for the ordinary board that
  // states a stackup with no numbers in it at all — otherwise that list keeps its own ordering table
  // and the package is back to two accounts of one cross-section.
  const silent: LayerStack = {
    id: "no numbers",
    domain: "pcb",
    units: "mm",
    layers: [
      { name: "F.SilkS", role: "silkscreen" },
      { name: "F.Cu", role: "conductor" },
      { name: "dielectric 1", role: "dielectric" },
      { name: "B.Cu", role: "conductor" },
    ],
  };
  assert.throws(() => derivedLayers(silent), LayerStackRefusal);
  assert.deepEqual(
    layerPositions(silent).map((p) => [p.name, p.index, p.conductorIndex]),
    [
      ["F.SilkS", 0, -1],
      ["F.Cu", 1, 0],
      ["dielectric 1", 2, -1],
      ["B.Cu", 3, 1],
    ],
  );
  assert.equal(layerPositions(silent)[1]!.color, layerColor("F.Cu"));
});

test("colour is a function of the layer, so two layers never share one by accident", () => {
  const stack = kicadStack();
  const layers = derivedLayers(stack).filter((l) => l.groupId);
  assert.equal(new Set(layers.map((l) => l.color)).size, layers.length);
});
