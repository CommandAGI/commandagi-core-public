// (c) — THE VIEW BOARD3D RENDERS, driven directly.
//
// The anchor is not this function's own output: the diff it must carry is `ratsnestDiff`'s, computed
// independently in each test from the same two documents, and the refusal it must carry is the exact
// sentence `ratsnestDiff` throws. Every assertion here is therefore "the surface says what the model
// says", which is the only claim this seam is allowed to make.
//
// It exists because BOTH halves of it had already been wrong once in `Board3D.tsx` — the diff was read
// and discarded, and the catch was a bare `catch {}` that did not even bind the error — and both were
// repaired in the source with no test anywhere in the package importing that file.

import assert from "node:assert/strict";
import test from "node:test";

import { DerivedAnnotationLayer } from "@commandagi/3d-core/derived-annotations";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import { buildCircuit } from "../../model/circuit";
import { RatsnestOverlay, ratsnestDiff } from "../../model/ratsnest";
import { ratsnestView } from "./ratsnest-view";

const CU_TOP = {
  id: "cu_top",
  name: "F.Cu",
  origin: [0, 0, 1.6] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
  xAxis: [1, 0, 0] as [number, number, number],
};

function chip(id: string, part: string, x: number): ExternalPartRef {
  return {
    id,
    name: id,
    type: "externalPart",
    fileName: `${id}.step`,
    importer: "step",
    placement: { position: [x, 0, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      libId: "Resistor_SMD:R_0805_2012Metric",
      layers: [{ name: "F.Cu", plane: "cu_top" }],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-1, 0] },
        { terminal: "2", layer: "F.Cu", at: [1, 0] },
      ],
      part,
    },
    operation: "new",
  };
}

/** Two parts, no copper at all: SIG is intent with no realisation, so there is one airwire. */
function board(second = "part_R2"): ThreeDDocument {
  return {
    id: "board",
    name: "board",
    units: "mm",
    planes: { cu_top: CU_TOP },
    features: { r1_place: chip("r1_place", "part_R1", -10), r2_place: chip("r2_place", second, 10) },
    parameters: {},
    bodyMeta: {},
  };
}

function schematic() {
  return buildCircuit({
    id: "divider",
    parts: [
      { ref: "R1", pins: [{ id: "p1", number: "1" }, { id: "p2", number: "2" }] },
      { ref: "R2", pins: [{ id: "p1", number: "1" }, { id: "p2", number: "2" }] },
    ],
    nets: [
      {
        name: "SIG",
        contacts: [
          { ref: "R1", pin: "p2" },
          { ref: "R2", pin: "p1" },
        ],
      },
    ],
  });
}

const fresh = () => {
  const layer = new DerivedAnnotationLayer();
  return { layer, overlay: new RatsnestOverlay(layer) };
};

test("THE DIFF REACHES THE SURFACE — every list the panel renders is carried, not discarded", () => {
  const { layer, overlay } = fresh();
  const doc = board();
  const circuit = schematic();
  // The anchor: the model's own answer, computed here from the same two documents.
  const expected = ratsnestDiff(circuit, doc);
  assert.equal(expected.airwires.length, 1, "the fixture really is an unrouted net");

  const view = ratsnestView({ overlay, layer, circuit, doc, lastDiff: null });
  assert.equal(view.refusal, null);
  assert.equal(view.annotations.length, 2, "one crosshair per pad the route still has to reach");
  assert.ok(view.diff, "the diff was computed and then thrown away — this is the defect, restored");
  assert.deepEqual(view.diff.airwires, expected.airwires);
  assert.deepEqual(view.diff.unrealised, expected.unrealised);
  assert.deepEqual(view.diff.unclaimed, expected.unclaimed);
});

test("A RENDER THAT RECOMPUTED NOTHING STILL SAYS WHAT THE DESIGN SAYS", () => {
  // `refresh` returns a diff only when it republished — recomputing to say the same thing is the
  // cache this design removes. So the surface carries the last COMPUTED diff forward; without that,
  // the panel goes blank on the second render of an unchanged board, which reads as "clean".
  const { layer, overlay } = fresh();
  const doc = board();
  const circuit = schematic();
  const first = ratsnestView({ overlay, layer, circuit, doc, lastDiff: null });
  assert.ok(first.diff);

  // POSITIVE CONTROL: the second refresh genuinely does NOT recompute.
  assert.equal(overlay.refresh(circuit, doc).diff, null);

  const second = ratsnestView({ overlay, layer, circuit, doc, lastDiff: first.diff });
  assert.equal(second.refusal, null);
  assert.deepEqual(second.diff, first.diff, "the last computed answer is still on screen");
});

test("A REFUSAL'S OWN SENTENCE REACHES THE SURFACE — this was a bare `catch {}`", () => {
  // Two placements declaring one schematic part: a question with two answers, which `ratsnestDiff`
  // refuses by name. Swallowed, a board in that state renders identically to a clean one — no
  // crosshairs, no panel, no message and no console line.
  const { layer, overlay } = fresh();
  const doc = board("part_R1");
  const circuit = schematic();
  let thrown: Error | null = null;
  try {
    ratsnestDiff(circuit, doc);
  } catch (e) {
    thrown = e as Error;
  }
  assert.ok(thrown, "the fixture really is the state the model refuses");

  const view = ratsnestView({ overlay, layer, circuit, doc, lastDiff: null });
  assert.equal(view.diff, null, "there is no diff to show");
  assert.ok(view.refusal, "and the reason there is none must be sayable");
  assert.equal(view.refusal, thrown.message, "the model's own sentence, not a summary of it");
  assert.match(view.refusal, /both declare that they realise schematic part/);
  assert.deepEqual(view.annotations, []);
});

test("A REFUSAL DROPS THE LAST DIFF — a panel must not describe a document that no longer produces it", () => {
  const { layer, overlay } = fresh();
  const good = ratsnestView({
    overlay,
    layer,
    circuit: schematic(),
    doc: board(),
    lastDiff: null,
  });
  assert.ok(good.diff);
  const bad = ratsnestView({
    overlay,
    layer,
    circuit: schematic(),
    doc: board("part_R1"),
    lastDiff: good.diff,
  });
  assert.equal(bad.diff, null);
  assert.ok(bad.refusal);
});

test("NO SCHEMATIC IS A REAL STATE — no diff, no crosshairs, and no refusal either", () => {
  const { layer, overlay } = fresh();
  const view = ratsnestView({ overlay, layer, circuit: undefined, doc: board(), lastDiff: null });
  assert.deepEqual(view, { annotations: [], reads: [], diff: null, refusal: null });
});
