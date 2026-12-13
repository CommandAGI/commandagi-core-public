// THE VIEWER SURFACES for (c) and (d) — what can be asserted about a renderer with no DOM, and what
// therefore has to be asserted about its SOURCE.
//
// Two kinds of guard, and the split is deliberate:
//
//   • PURE LOGIC that decides what the reader is told — `movedFields`, which turns a `DigestDelta`
//     into the key suffixes a stale row names. It is a plain function precisely so it can be tested
//     without React, and so the panel never receives a translator it would have to be given words by
//     (`src/messages.ts` records why a `t` passed as a parameter is invisible to the catalog checker).
//
//   • SOURCE SCANS, for the claims no unit test can reach. "A derived annotation cannot be saved" is
//     a claim about SHAPE that W11 proves at the model layer; the corresponding claim at the VIEWER
//     layer is that the renderer receives them from a caller and can never obtain one from a
//     document. `derived-annotations.test.ts` scans the evaluation half for the same reason and says
//     so: a claim about who READS a thing is not enforceable by freezing it.
//
// Each scan carries its own POSITIVE CONTROL — a string it must find — because a scan that finds
// nothing is indistinguishable from a scan that ran against the wrong file, which is exactly the
// green tick that means "not examined".

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { DerivedRead } from "@commandagi/3d-core/derived-annotations";
import { movedFields } from "./DerivedOverlayPanel";

const UI = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(UI, p), "utf8");

/**
 * The file with its COMMENTS REMOVED.
 *
 * Every scan below that forbids an identifier runs on this, because these files document what they
 * must not do — the `derivedAnnotations` prop's own JSDoc names `DerivedAnnotationLayer` in the
 * sentence explaining why the viewport does not hold one. Scanning the raw text made the guard fire
 * on its own rationale, which is a false positive that would have been "fixed" by deleting the
 * explanation.
 */
const code = (p: string) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

function stale(
  changed: Partial<DerivedRead & { status: "stale" }>["changed"],
): Extract<DerivedRead, { status: "stale" }> {
  return {
    status: "stale",
    producer: { id: "p", label: "P", inputs: [] },
    changed: changed!,
  };
}

const EMPTY = {
  added: [],
  removed: [],
  changed: [],
  planes: [],
  parameters: [],
  document: [],
} as const;

// ── What a stale row says ──────────────────────────────────────────────────────────────────────────

test("movedFields names EVERY field that moved, and only those", () => {
  assert.deepEqual(movedFields(stale({ ...EMPTY })), [], "an empty delta names nothing");
  assert.deepEqual(movedFields(stale({ ...EMPTY, planes: ["cu_top"] })), ["planes"]);
  assert.deepEqual(
    movedFields(stale({ ...EMPTY, added: ["a"], parameters: ["w"], document: ["environment"] })),
    ["added", "parameters", "document"],
  );
  // All six at once — a delta where several axes moved must not report only the first.
  assert.deepEqual(
    movedFields(
      stale({
        added: ["a"],
        removed: ["b"],
        changed: ["c"],
        planes: ["p"],
        parameters: ["w"],
        document: ["dynamics"],
      }),
    ),
    ["added", "removed", "changed", "planes", "parameters", "document"],
  );
});

test("every suffix movedFields can emit has a catalog key — a stale row cannot render a raw key", () => {
  const all = movedFields(
    stale({
      added: ["a"],
      removed: ["b"],
      changed: ["c"],
      planes: ["p"],
      parameters: ["w"],
      document: ["dynamics"],
    }),
  );
  const en = JSON.parse(read("../../../messages/en/editors.3d-design.json")) as {
    derivedOverlayPanel: { moved: Record<string, string> };
  };
  for (const suffix of all)
    assert.ok(
      typeof en.derivedOverlayPanel.moved[suffix] === "string",
      `moved.${suffix} has no English string, so a stale producer would render its own key`,
    );
});

// ── The renderer receives them; it cannot fetch them ───────────────────────────────────────────────

test("the viewport draws derived annotations from a PROP and never reads the derived layer itself", () => {
  const src = read("Viewport.tsx");
  // POSITIVE CONTROL: the scan is looking at the file that actually draws them.
  assert.match(src, /setDerivedAnnotations\(/, "Viewport.tsx no longer draws derived annotations");
  assert.match(src, /derivedAnnotations\?: readonly DerivedAnnotation\[\]/);
  const body = code("Viewport.tsx");

  // It must not reach into the session layer. A viewport that could obtain a derived annotation for
  // itself would make the annotations available wherever a viewport is, including in a saved
  // document's own render path — the state the whole layer exists to make unreachable.
  for (const forbidden of ["derivedLayer", "derivedReads(", "DerivedAnnotationLayer"])
    assert.ok(
      !body.includes(forbidden),
      `Viewport.tsx now references "${forbidden}". The renderer must be handed derived annotations ` +
        `by a caller that holds the layer, never fetch them.`,
    );
});

test("nothing under ui/ writes a derived annotation into the document's annotation list", () => {
  // The shape guarantee is W11's (`doc.annotations` is `Annotation[]` and the derived discriminants
  // are disjoint from `AnnotationType`), so this cannot compile. The scan is here because the ONE way
  // round a compile-time shape is a cast, and the UI layer is where casts live.
  for (const file of [
    "Viewport.tsx",
    "DerivedOverlayPanel.tsx",
    "RightPanel.tsx",
  ]) {
    const src = read(file);
    assert.ok(
      !/annotations:\s*\[[^\]]*derived/i.test(src),
      `${file} appears to build an annotations array containing a derived annotation`,
    );
    assert.ok(
      !/as unknown as\s*(readonly\s*)?Annotation\b/.test(src),
      `${file} casts something to Annotation — the one way round the shape that stops this`,
    );
  }
  // POSITIVE CONTROL for the regex pair: it fires on the shape it is meant to catch.
  const decoy = "const doc = { ...d, annotations: [...prev, derivedMarker(x)] };";
  assert.ok(/annotations:\s*\[[^\]]*derived/i.test(decoy), "the scan's own pattern is inert");
});

// The sim panel's field overlays ("the sim panel publishes an overlay …", "(d) PROJECTING IS NOT PUBLISHING") went with
// SimPanel.tsx in wave G: the 3D app's simulation is the one engine (sim/engine-world.ts), which has no 3-D field to project.

test("the panel offers no 'recompute' it cannot perform", () => {
  const src = read("DerivedOverlayPanel.tsx");
  assert.match(src, /onDismiss\?:/);
  assert.ok(
    !/onRepublish|recompute/i.test(code("DerivedOverlayPanel.tsx")),
    "a control that looks like it re-runs a solve and only clears a row is worse than none",
  );
});
