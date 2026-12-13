// ============================================================================
// THE SHAPE PROOF — a derived annotation must not be REPRESENTABLE in a saved document
// ============================================================================
//
// "Not filtered out on save — UNREPRESENTABLE, so that no future code path can put one there."
// This file states that as executable evidence. `derived-annotations.reject.test.ts` runs
// `tsc` over it and asserts:
//
//   • every region between `@ts-expect-fail` and `@ts-expect-fail-end` produces AT LEAST ONE error;
//   • no line outside those regions, in this file OR in `derived-annotations.ts`, produces
//     any error at all.
//
// The second half is what makes "add a path that writes a derived annotation into the persisted layer"
// a test FAILURE rather than an invisible convention: such a path does not typecheck, and this program
// is where that is noticed. The first half is what makes widening `ThreeDDocument.annotations` to admit
// a derived annotation a test failure: the marked line starts compiling.
//
// This directory is OUTSIDE `src/`, so the package's own `tsconfig.json` (`include: src/**/*.ts`) never
// sees it and `pnpm typecheck` stays clean. `tsconfig.type-reject.json` is the program that does.
//
// NOTE: `@ts-expect-error` is deliberately NOT used. It inverts to an error when the line COMPILES,
// which is the right direction — but it would make `pnpm typecheck` the guard rather than a test, and
// the mutation harness reads a test count. Explicit markers keep the evidence inside the suite.

import { addAnnotation, anchorPoint, type Annotation } from "../annotations";
import {
  derivedFromStepReport,
  derivedMarker,
  surfaceField,
  type DerivedAnnotation,
  type DerivedMarker,
} from "../derived-annotations";
import { newDocument } from "../document";
import type { ThreeDDocument, TopoRef } from "../types";
import { emptyStepReport } from "../step-report.js";

// ── Setup. Every line here MUST compile — it is the positive control. ───────────────────────────────

const doc: ThreeDDocument = newDocument("reject fixture");

const face: TopoRef = {
  kind: "face",
  signature: { point: [0, 0, 0], normal: [0, 0, 1], area: 1 },
};

const marker: DerivedMarker = derivedMarker({
  id: "d1",
  producer: "routing",
  anchor: { type: "point", at: [1, 2, 3] },
  text: "a route is needed here",
});

const overlay: DerivedAnnotation = derivedFromStepReport({
  id: "d2",
  producer: "thermal",
  field: surfaceField({
    faces: [face],
    sampling: { kind: "perFace" },
    values: [300],
    quantity: { name: "temperature", unit: "K" },
  }),
  report: emptyStepReport(0.01),
});

const authored: Annotation = { id: "a1", type: "note", text: "hi", anchor: { type: "point", at: [0, 0, 0] } };
const authoredList: Annotation[] = [authored];
const savedDoc: ThreeDDocument = { ...doc, annotations: authoredList };
void savedDoc;
void addAnnotation(doc, authored);
void anchorPoint({ type: "topo", ref: face });

// ── 1. A derived annotation is not an authored one. ─────────────────────────────────────────────────
// @ts-expect-fail: the `type` discriminants are disjoint, so a derived marker is not an `Annotation`.
const asAuthored: Annotation = marker;
// @ts-expect-fail-end
void asAuthored;

// ── 2. It cannot be put in the document's persisted annotation array. ───────────────────────────────
// @ts-expect-fail: `ThreeDDocument.annotations` is `Annotation[]`, and there is no widening of it.
const withDerived: ThreeDDocument = { ...doc, annotations: [marker] };
// @ts-expect-fail-end
void withDerived;

// ── 3. Nor through the authored layer's own writer. ─────────────────────────────────────────────────
// @ts-expect-fail: `addAnnotation` takes an `Annotation`; there is no second writer that takes both.
void addAnnotation(doc, overlay);
// @ts-expect-fail-end

// ── 4. There is no other field on the document that could hold one. ─────────────────────────────────
// @ts-expect-fail: `ThreeDDocument` has no derived-annotation field, and adding one is the mutation.
const smuggled: ThreeDDocument = { ...doc, derivedAnnotations: [marker, overlay] };
// @ts-expect-fail-end
void smuggled;

// ── 5. A surface field is NOT an `Anchor`, so a point consumer cannot be handed one. ────────────────
// @ts-expect-fail: this is the "silently rendered as a point" failure, refused at compile time.
void anchorPoint({
  type: "surfaceField",
  field: surfaceField({
    faces: [face],
    sampling: { kind: "perFace" },
    values: [1],
    quantity: { name: "temperature", unit: "K" },
  }),
});
// @ts-expect-fail-end

// ── 6. A derived annotation cannot be written as a literal — only a constructor makes one. ──────────
// The brand is a module-private `unique symbol`, so no object literal anywhere can supply it. This is
// also why a value read out of a document's graph can never BE one: JSON has no symbols.
// @ts-expect-fail: the brand property is missing and unnameable from here.
const forged: DerivedMarker = {
  type: "derivedMarker",
  id: "d3",
  producer: "routing",
  severity: "warning",
  glyph: "crosshair",
  anchor: { type: "point", at: [0, 0, 0] },
  text: "forged",
  provenance: { kind: "computed" },
  degradations: [],
};
// @ts-expect-fail-end
void forged;
