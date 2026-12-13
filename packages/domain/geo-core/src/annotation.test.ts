import assert from "node:assert/strict";
import { test } from "node:test";
import {
  annotationBounds,
  annotationsAreNotObservations,
  annotationsBy,
  annotationsTagged,
  assertAnnotationGeometry,
  type GeoAnnotation,
} from "./annotation.js";

function mark(over: Partial<GeoAnnotation> = {}): GeoAnnotation {
  return {
    id: "n1",
    author: "acct:user:jf",
    createdAt: 1_000,
    geometry: { kind: "circle", center: { lat: 51.95, lon: 4.14 }, radiusM: 5_000 },
    text: "suspected transfer zone",
    tags: ["review"],
    confidence: "suspected",
    ...over,
  };
}

test("an annotation carries an AUTHOR and no provenance — it can never back a layer", () => {
  const a = mark();
  assert.equal(annotationsAreNotObservations(a), true);
  assert.equal((a as { provenance?: unknown }).provenance, undefined);
  assert.equal((a as { grade?: unknown }).grade, undefined);
  assert.ok(a.author.length > 0);
  // A future refactor that bolted provenance onto an annotation fails here, loudly.
  assert.throws(
    () => annotationsAreNotObservations({ ...a, provenance: {} } as GeoAnnotation),
    /must never be mistakable for an instrument reading/,
  );
});

test("confidence is a required field — a guess and an assertion must not render the same", () => {
  const guess = mark({ confidence: "suspected" });
  const claim = mark({ confidence: "asserted" });
  const question = mark({ confidence: "question" });
  assert.notEqual(guess.confidence, claim.confidence);
  assert.equal(question.confidence, "question");
});

test("annotationBounds covers every geometry variant", () => {
  const point = annotationBounds(mark({ geometry: { kind: "point", point: { lat: 1, lon: 2 } } }));
  assert.deepEqual(point, { west: 2, south: 1, east: 2, north: 1 });

  const line = annotationBounds(
    mark({ geometry: { kind: "line", points: [{ lat: 0, lon: 0 }, { lat: 3, lon: 4 }] } }),
  );
  assert.deepEqual(line, { west: 0, south: 0, east: 4, north: 3 });

  const poly = annotationBounds(
    mark({
      geometry: {
        kind: "polygon",
        ring: [{ lat: 0, lon: 0 }, { lat: 0, lon: 5 }, { lat: 5, lon: 5 }],
      },
    }),
  );
  assert.deepEqual(poly, { west: 0, south: 0, east: 5, north: 5 });

  const circle = annotationBounds(mark());
  assert.ok(circle.north > 51.95 && circle.south < 51.95);
  // 5 km is ~0.045° of latitude.
  assert.ok(Math.abs(circle.north - 51.95 - 0.0449) < 0.001, `${circle.north}`);
  // …and MORE degrees of longitude at 52° N, because a degree of longitude is shorter there.
  assert.ok(circle.east - 4.14 > circle.north - 51.95);

  const label = annotationBounds(mark({ geometry: { kind: "label", point: { lat: 9, lon: 9 } } }));
  assert.deepEqual(label, { west: 9, south: 9, east: 9, north: 9 });
});

test("assertAnnotationGeometry rejects degenerate marks", () => {
  assert.throws(() => assertAnnotationGeometry({ kind: "line", points: [{ lat: 0, lon: 0 }] }), /at least 2/);
  assert.throws(
    () => assertAnnotationGeometry({ kind: "circle", center: { lat: 0, lon: 0 }, radiusM: -1 }),
    /radiusM/,
  );
  assert.throws(() => assertAnnotationGeometry({ kind: "point", point: { lat: 0, lon: 999 } }), /lon/);
});

test("annotationsBy is newest-first on updatedAt, falling back to createdAt", () => {
  const a = mark({ id: "a", createdAt: 100 });
  const b = mark({ id: "b", createdAt: 50, updatedAt: 300 });
  const c = mark({ id: "c", createdAt: 200, author: "acct:user:other" });
  assert.deepEqual(annotationsBy("acct:user:jf", [a, b, c]).map((x) => x.id), ["b", "a"]);
});

test("annotationsTagged requires EVERY tag, not any", () => {
  const a = mark({ id: "a", tags: ["review", "urgent"] });
  const b = mark({ id: "b", tags: ["review"] });
  assert.deepEqual(annotationsTagged(["review"], [a, b]).map((x) => x.id), ["a", "b"]);
  assert.deepEqual(annotationsTagged(["review", "urgent"], [a, b]).map((x) => x.id), ["a"]);
  assert.deepEqual(annotationsTagged([], [a, b]).map((x) => x.id), ["a", "b"]);
});
