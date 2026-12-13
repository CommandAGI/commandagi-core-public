import { test } from "node:test";
import assert from "node:assert/strict";
import { emptySketch, type Sketch } from "./model.js";
import { prepareMountedSketch, type SketchFixer, type SketchMount } from "./mount.js";

/**
 * The mount boundary's rules, each against a fixer built to break exactly one of them. What a fixer
 * RESOLVES is the mounting domain's business (app-3d-design's pins and projections, tested there
 * against a real rebuild); what the contract promises the solve is tested here.
 */

type Mount = SketchMount<{ origin: number }, { id: string }>;
const PLANE: Mount = { kind: "plane", frame: { origin: 0 } };
const ATLAS: Mount = { kind: "unwrap", domain: { id: "barrel" } };

function sketch(): Sketch {
  const s = emptySketch();
  for (const id of ["a", "b", "c"]) {
    s.points[id] = { id, x: 0, y: 0 };
    s.pointOrder.push(id);
  }
  return s;
}

/** A fixer that places point `id` at x = 7, is declared when `declared`, and runs only on a plane. */
function planeOnly(name: string, id: string, declared: boolean, log: string[], fail = false): SketchFixer<Mount> {
  return {
    name,
    declaredIn: () => declared,
    refuses: (m) => (m.kind === "plane" ? null : `${name} need one plane`),
    apply: (s) => {
      log.push(name);
      if (fail) throw new Error(`${name} lost its target`);
      s.points[id]!.x = 7;
    },
    fixedBy: () => (declared ? [id] : []),
  };
}

test("fixers run in order on a plane, write into the sketch, and their points become the fixed set", () => {
  const s = sketch();
  const log: string[] = [];
  const out = prepareMountedSketch(s, PLANE, [planeOnly("projections", "a", true, log), planeOnly("pins", "b", true, log)]);
  assert.deepEqual(log, ["projections", "pins"]);
  assert.equal(s.points.a!.x, 7);
  assert.deepEqual([...out.fixed].sort(), ["a", "b"]);
  assert.deepEqual(out.failures, []);
});

test("a mount that refuses a fixer fails ONLY a sketch that declares something for it", () => {
  const log: string[] = [];
  const plain = prepareMountedSketch(sketch(), ATLAS, [planeOnly("pins", "b", false, log)]);
  assert.deepEqual(plain.failures, [], "a plain sketch sits on an atlas");
  const pinned = prepareMountedSketch(sketch(), ATLAS, [planeOnly("pins", "b", true, log)]);
  assert.equal(pinned.failures.length, 1);
  assert.match(String(pinned.failures[0]), /pins need one plane/);
  assert.deepEqual(log, [], "a refused fixer is never applied");
  assert.deepEqual([...pinned.fixed], ["b"], "its points still hold where they were last resolved");
});

test("one fixer's failure neither stops the next nor drops its own points from the fixed set", () => {
  const s = sketch();
  const log: string[] = [];
  const out = prepareMountedSketch(s, PLANE, [planeOnly("projections", "a", true, log, true), planeOnly("pins", "b", true, log)]);
  assert.deepEqual(log, ["projections", "pins"]);
  assert.equal(out.failures.length, 1);
  assert.match(String(out.failures[0]), /projections lost its target/);
  assert.deepEqual([...out.fixed].sort(), ["a", "b"]);
});
