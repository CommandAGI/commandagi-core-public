// A DERIVED ANNOTATION IS NEVER AN INPUT — the one part of that law which is a MECHANISM.
//
// Split out of `@commandagi/3d-core`'s derived-annotations.test.ts on 2026-09-13, when the document
// model left this package. The claim spans BOTH halves — the document model in 3d-core and the rebuild
// in this package's ui/ — so it lives in the one package allowed to know both: this package depends on
// 3d-core, and 3d-core must never read an applet's files.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

/** The repository root: the guard names files in two packages, so it cannot be rooted at either. */
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");

// ── 5. A DERIVED ANNOTATION IS NEVER AN INPUT — the only half of it that is a MECHANISM ─────────

/**
 * The document model and the rebuild. Nothing here may import the derived layer.
 *
 * Freezing an annotation stops you EDITING it; it does nothing about reading one back into an
 * evaluation, which is the failure the law names. The mechanism is this: the half of the 3D stack that
 * turns a document into geometry cannot see the derived layer at all. W12's viewer surfaces and its
 * two PRODUCERS are consumers and are not listed here — a producer reads the graph and writes
 * annotations, which is the correct direction.
 */
const EVALUATION_HALF = [
  "packages/domain/3d-core/types.ts",
  "packages/domain/3d-core/document.ts",
  "packages/domain/3d-core/data-files.ts",
  "packages/domain/3d-core/annotations.ts",
  "packages/domain/3d-core/feature-graph.ts",
  "packages/applets/3d-design/src/ui/model/rebuild.ts",
  "packages/applets/3d-design/src/ui/model/rebuild-thin.ts",
  "packages/applets/3d-design/src/ui/model/fieldPath.ts",
  "packages/applets/3d-design/src/ui/model/opgraph-projection.ts",
];

test("the evaluation half does not import the derived layer — a projection is never an input", () => {
  const missing = EVALUATION_HALF.filter((p) => {
    try {
      readFileSync(join(REPO, p), "utf8");
      return false;
    } catch {
      return true;
    }
  });
  // A renamed file would empty this guard silently, which is the same green tick that means
  // "not examined". The list must name files that exist.
  assert.deepEqual(missing, [], "EVALUATION_HALF names a file that no longer exists");

  const importers = EVALUATION_HALF.filter((p) =>
    readFileSync(join(REPO, p), "utf8").includes("derived-annotations"),
  );
  assert.deepEqual(
    importers,
    [],
    "a module that computes geometry from the document now reads the derived layer. A derived " +
      "annotation is a projection for a human; if something downstream wants the number it must read " +
      "the producer.",
  );
});
