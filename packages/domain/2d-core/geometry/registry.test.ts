/**
 * THE REGISTRY — the resolution shape, shared with the raster registry and not folded into it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GeometryOperatorRegistry,
  type GeometryImplementation,
  evaluateGeometry,
  refuse,
} from "./index.js";
import { builtinGeometryOperators, PORTABLE_ONLY } from "./builtin.js";
import { chainValue, polylineChain, points, regionValue } from "./values.js";
import { externalBooleanImplementation } from "./boolean.js";

const CHAIN = polylineChain([
  { x: 0, y: 0 },
  { x: 10, y: 0 },
]);
const D1 = { dim: "1D" as const, vertexCount: 2, closed: false, simple: true };

function stub(
  over: Partial<GeometryImplementation> & { id: string; operator: string },
): GeometryImplementation {
  return {
    version: "1",
    class: "A",
    requires: [],
    deterministic: true,
    dataLocality: "local",
    expectedError: null,
    run: () => refuse("stub", "stub"),
    ...over,
  } as GeometryImplementation;
}

test("the geometry registry is a SECOND registry, not the raster one with a discriminant", () => {
  const geometry = builtinGeometryOperators()
    .listOperators()
    .map((o) => o.id)
    .sort();
  assert.deepEqual(geometry, [
    "arcThroughThreePoints",
    "area",
    "bbox",
    "boolean",
    "centroid",
    "cornerTreatment",
    "inset",
    "length",
    "nurbs",
    "offset",
    "outset",
    "polyline",
    "route",
    "spline",
  ]);
  // Every geometry op declares BOTH rungs — the axis a raster operator has no concept of.
  for (const op of builtinGeometryOperators().listOperators()) {
    assert.ok(op.consumes && op.produces, `${op.id} must declare its rungs`);
  }
});

test("an implementation of an undefined operator is refused at REGISTRATION, not at call time", () => {
  const r = new GeometryOperatorRegistry();
  assert.throws(
    () => r.register(stub({ id: "x", operator: "medialAxis" })),
    /define the SEMANTICS/,
  );
});

test("class C must NAME what it requires, and class A/B must require nothing", () => {
  const r = builtinGeometryOperators();
  assert.throws(
    () => r.register(stub({ id: "x", operator: "offset", class: "C", requires: [] })),
    /cannot say WHAT is missing/,
  );
  assert.throws(
    () => r.register(stub({ id: "y", operator: "offset", class: "A", requires: ["clipper"] })),
    /is class C/,
  );
});

test("a value handed to the wrong RUNG is rejected before any implementation is consulted", () => {
  const r = builtinGeometryOperators();
  const { implementation, rejected } = r.select(
    "offset",
    { width: 1 },
    { dim: "0D", vertexCount: 2 },
    PORTABLE_ONLY,
  );
  assert.equal(implementation, null);
  assert.match(rejected[0]!.reason, /consumes 1D and was handed 0D/);
});

test("each policy gate rejects with a reason a person can act on", () => {
  // A registry with ONLY the stubs, because `select` returns on the first ADMISSIBLE candidate — with
  // the real `length-exact` present it would be chosen and the other four never examined, which is
  // correct behaviour and useless as a test of the gates.
  const r = new GeometryOperatorRegistry();
  r.defineOperator({
    id: "length",
    summary: "x",
    consumes: "1D",
    produces: "scalar",
    params: {},
    intrinsicallyDeterministic: true,
  });
  r.register(stub({ id: "t/remote", operator: "length", dataLocality: "remote" }));
  r.register(stub({ id: "t/random", operator: "length", deterministic: false }));
  r.register(stub({ id: "t/small", operator: "length", validity: { maxVertices: 1 } }));
  r.register(stub({ id: "t/slow", operator: "length", cost: { fixedMs: 500, perVertexMs: 0 } }));
  const { implementation, rejected } = r.select("length", {}, D1, {
    allowNonPortable: false,
    allowRemote: false,
    determinism: "required",
    deadlineMs: 10,
  });
  assert.equal(implementation, null, "none of the four is admissible under this policy");
  const reasons = Object.fromEntries(rejected.map((x) => [x.id, x.reason]));
  assert.match(reasons["t/remote"]!, /forbids remote/);
  assert.match(reasons["t/random"]!, /requires determinism/);
  assert.match(reasons["t/small"]!, /2 vertices, more than 1/);
  assert.match(reasons["t/slow"]!, /past the 10ms deadline/);
});

test("a descriptor that never DECIDED whether the chain is simple cannot admit an implementation that depends on it", () => {
  // "Not examined" is not "fine". This is the same rule the mutation harness enforces on itself.
  const r = builtinGeometryOperators();
  const { implementation, rejected } = r.select(
    "offset",
    { width: 1 },
    { dim: "1D", vertexCount: 2, closed: false },
    PORTABLE_ONLY,
  );
  assert.equal(implementation, null);
  assert.match(rejected[0]!.reason, /does not say whether the chain is simple/);
});

test("a NULL expectedError is NOT CALIBRATED and sorts LAST, never first", () => {
  const r = builtinGeometryOperators();
  r.register(
    stub({
      id: "t/uncalibrated",
      operator: "length",
      cost: { fixedMs: 0, perVertexMs: 0 },
      expectedError: null,
    }),
  );
  const { implementation } = r.select("length", {}, D1, PORTABLE_ONLY);
  // The uncalibrated stub is CHEAPER, and still loses to the calibrated exact one.
  assert.equal(implementation!.id, "graphics/length-exact");

  // But it is still SELECTABLE when it is the only admissible one — "not calibrated" ranks last, it
  // does not disqualify.
  const alone = new GeometryOperatorRegistry();
  alone.defineOperator({
    id: "length",
    summary: "x",
    consumes: "1D",
    produces: "scalar",
    params: {},
    intrinsicallyDeterministic: true,
  });
  alone.register(stub({ id: "t/only", operator: "length", expectedError: null }));
  assert.equal(alone.select("length", {}, D1, PORTABLE_ONLY).implementation!.id, "t/only");
});

test("between two implementations calibrated on the SAME metric, the more accurate one wins", () => {
  const define = (): GeometryOperatorRegistry => {
    const reg = new GeometryOperatorRegistry();
    reg.defineOperator({
      id: "length",
      summary: "x",
      consumes: "1D",
      produces: "scalar",
      params: {},
      intrinsicallyDeterministic: true,
    });
    return reg;
  };
  const r = define();
  r.register(
    stub({
      id: "t/coarse",
      operator: "length",
      expectedError: { metric: "max-abs", value: 0.1 },
      cost: { fixedMs: 0, perVertexMs: 0 },
    }),
  );
  r.register(
    stub({
      id: "t/fine",
      operator: "length",
      expectedError: { metric: "max-abs", value: 0.001 },
      cost: { fixedMs: 50, perVertexMs: 0 },
    }),
  );
  assert.equal(r.select("length", {}, D1, PORTABLE_ONLY).implementation!.id, "t/fine");

  // Metrics that are not the same UNIT are not compared; cost decides instead of arithmetic on
  // incommensurable numbers dressed up as a decision.
  const r2 = define();
  r2.register(
    stub({
      id: "t/a",
      operator: "length",
      expectedError: { metric: "max-abs", value: 0.1 },
      cost: { fixedMs: 1, perVertexMs: 0 },
    }),
  );
  r2.register(
    stub({
      id: "t/b",
      operator: "length",
      expectedError: { metric: "rms-rel", value: 0.001 },
      cost: { fixedMs: 50, perVertexMs: 0 },
    }),
  );
  assert.equal(r2.select("length", {}, D1, PORTABLE_ONLY).implementation!.id, "t/a");
});

test("boolean is DECLARED with no implementation, and refuses naming that", () => {
  const r = builtinGeometryOperators();
  assert.ok(r.operator("boolean"));
  assert.equal(r.listImplementations("boolean").length, 0);
  const out = evaluateGeometry(
    r,
    "boolean",
    { op: "union" },
    regionValue({
      rings: [
        [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
        ],
      ],
    }),
    { dim: "2D", vertexCount: 3 },
    PORTABLE_ONLY,
  );
  assert.equal(out.kind, "refuse");
  assert.equal((out as { code: string }).code, "no-admissible-implementation");
  assert.match((out as { detail: string }).detail, /no implementation is registered/);
});

test("an injected polygon kernel supplies boolean, and refuses the op it does not implement", () => {
  const r = builtinGeometryOperators();
  const calls: string[] = [];
  r.register(
    externalBooleanImplementation({
      id: "test/clipper",
      version: "1",
      requires: ["clipper-lib"],
      union: (s) => (calls.push("union"), [...s]),
      difference: (s) => (calls.push("difference"), [...s]),
      intersect: (s) => (calls.push("intersect"), [...s]),
      // no xor
    }),
  );
  const region = regionValue({
    rings: [
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
      ],
    ],
  });
  const policy = { ...PORTABLE_ONLY, allowNonPortable: true };
  const d = { dim: "2D" as const, vertexCount: 3 };

  assert.equal(evaluateGeometry(r, "boolean", { op: "union" }, region, d, policy).kind, "value");
  assert.deepEqual(calls, ["union"]);

  const noClip = evaluateGeometry(r, "boolean", { op: "difference" }, region, d, policy);
  assert.equal((noClip as { code: string }).code, "missing-clip");

  const noXor = evaluateGeometry(
    r,
    "boolean",
    {
      op: "xor",
      clip: {
        rings: [
          [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
          ],
        ],
      },
    },
    region,
    d,
    policy,
  );
  assert.equal((noXor as { code: string }).code, "kernel-cannot-do-this-op");
  assert.match((noXor as { detail: string }).detail, /degeneracies differently/);
});

test("evaluateGeometry runs the chosen implementation and returns its value", () => {
  const r = builtinGeometryOperators();
  const out = evaluateGeometry(r, "length", {}, chainValue(CHAIN), D1, PORTABLE_ONLY);
  assert.equal(out.kind, "value");
  assert.deepEqual((out as { value: unknown }).value, { dim: "scalar", value: 10 });

  const undefinedOp = evaluateGeometry(
    r,
    "medialAxis",
    {},
    points([]),
    { dim: "2D", vertexCount: 0 },
    PORTABLE_ONLY,
  );
  assert.equal((undefinedOp as { code: string }).code, "operator-undefined");
});
