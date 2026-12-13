/**
 * THE OPERATIONS LIST — tested on the two things that decide whether the part survives the program:
 * that the ORDER can be built and reordered without losing a step, and that the order RULES fire on the
 * arrangements that ruin a part.
 *
 * Every expectation below is arithmetic over a list somebody could draw on paper, or an explicit
 * rejection. None of it is a snapshot of what these functions currently return.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CAM_OPS,
  CAM_OP_ORDER,
  addOperation,
  defaultProfileFor,
  emptyCamDoc,
  isCamSource,
  isRecordableDesign,
  moveOperation,
  nextOperationId,
  orderProblems,
  parseCamDoc,
  profilesFor,
  removeOperation,
  sortToCuttingOrder,
  updateOperation,
  type CamDoc,
  type CamOpId,
} from "./doc.js";

/** Build a document from a list of operation kinds, in the order given. */
function program(...ops: CamOpId[]): CamDoc {
  return ops.reduce<CamDoc>((d, op) => addOperation(d, op), emptyCamDoc());
}

const kinds = (doc: CamDoc) => doc.operations.map((o) => o.op);
const ids = (doc: CamDoc) => doc.operations.map((o) => o.id);

// ─── The nine operations, and the ids that reach the wire ────────────────────────────────────────

test("the catalog names exactly the nine operations /fab/cam implements", () => {
  // Counted, and named — a tenth appearing without a profile list would otherwise be a dropdown row
  // that 400s. The names are the service's own (deployments/workloads/functions/cam-eval/profiles.py OP_KIND).
  assert.equal(CAM_OPS.length, 9);
  assert.deepEqual(
    CAM_OPS.map((o) => o.id)
      .slice()
      .sort(),
    [
      "chamfer",
      "drill",
      "engrave",
      "laser",
      "mill_adaptive",
      "mill_contour",
      "mill_face",
      "mill_helix",
      "mill_pocket",
    ],
  );
  for (const op of CAM_OPS) assert.ok(op.profiles.length > 0, `${op.id} offers no profile`);
});

test("no operation or profile id contains a dot, so every one can be a catalog key", () => {
  // The failure this prevents is silent in both directions: a dotted id produces a template pattern
  // nothing can match AND a catalog entry nothing can ask for. See the finding note on the slicing setup.
  for (const op of CAM_OPS) {
    assert.ok(!op.id.includes("."), `operation id ${op.id} contains a dot`);
    for (const p of op.profiles) assert.ok(!p.includes("."), `profile id ${p} contains a dot`);
  }
});

test("the ordering ranks every operation exactly once", () => {
  assert.equal(CAM_OP_ORDER.length, CAM_OPS.length);
  assert.equal(new Set(CAM_OP_ORDER).size, CAM_OP_ORDER.length);
  for (const op of CAM_OPS) assert.ok(CAM_OP_ORDER.includes(op.id), `${op.id} has no rank`);
  // The two structural claims, asserted as claims rather than as positions in a list that could be
  // reshuffled around them: facing makes the datum, the contour frees the part.
  assert.equal(CAM_OP_ORDER[0], "mill_face");
  assert.ok(
    CAM_OP_ORDER.indexOf("mill_contour") > CAM_OP_ORDER.indexOf("mill_pocket"),
    "the contour must rank after the pocket — it frees the part",
  );
  assert.ok(
    CAM_OP_ORDER.indexOf("mill_contour") > CAM_OP_ORDER.indexOf("chamfer"),
    "the contour must rank after the chamfer — an edge broken on a loose part lands somewhere else",
  );
});

test("a new operation starts on the profile the service lists first, with NO overrides", () => {
  const doc = addOperation(emptyCamDoc(), "mill_pocket");
  assert.equal(doc.operations[0]!.profile, "pocket_alu");
  assert.equal(defaultProfileFor("mill_pocket"), "pocket_alu");
  // Empty on purpose: seeding these with the bundle's own numbers would convert every one into an
  // override that keeps overriding after the machine is re-measured.
  assert.deepEqual(doc.operations[0]!.params, {});
  assert.equal(doc.operations[0]!.enabled, true);
  assert.equal(doc.operations[0]!.tabs, null);
});

test("an unknown operation id offers no profiles rather than someone else's", () => {
  assert.deepEqual(profilesFor("mill_turn"), []);
});

// ─── Building and reordering ─────────────────────────────────────────────────────────────────────

test("ids are max-plus-one, so a delete never lets a later add collide with it", () => {
  let doc = program("mill_face", "mill_pocket", "mill_contour");
  assert.deepEqual(ids(doc), ["op-1", "op-2", "op-3"]);
  doc = removeOperation(doc, "op-2");
  assert.deepEqual(ids(doc), ["op-1", "op-3"]);
  doc = addOperation(doc, "drill");
  assert.deepEqual(ids(doc), ["op-1", "op-3", "op-4"], "the new id must not reuse op-2");
  assert.equal(nextOperationId(doc.operations), "op-5");
});

test("moving walks the list, and a move off either end does nothing at all", () => {
  const doc = program("mill_face", "mill_pocket", "mill_contour");
  assert.deepEqual(kinds(moveOperation(doc, "op-3", -1)), [
    "mill_face",
    "mill_contour",
    "mill_pocket",
  ]);
  assert.deepEqual(kinds(moveOperation(doc, "op-1", -1)), kinds(doc), "off the top is a no-op");
  assert.deepEqual(kinds(moveOperation(doc, "op-3", 1)), kinds(doc), "off the bottom is a no-op");
  assert.deepEqual(kinds(moveOperation(doc, "op-9", -1)), kinds(doc), "an unknown id is a no-op");
  // Nothing is lost or duplicated by any move.
  assert.equal(moveOperation(doc, "op-2", 1).operations.length, 3);
});

test("updating one operation leaves every other one identical", () => {
  const doc = program("mill_pocket", "mill_contour");
  const next = updateOperation(doc, "op-2", { params: { toolDiameterMm: 6 } });
  assert.deepEqual(next.operations[1]!.params, { toolDiameterMm: 6 });
  assert.equal(next.operations[0], doc.operations[0], "an untouched row is the same object");
});

test("the cutting-order sort is stable within a rank", () => {
  // Three pockets keep the order somebody put them in — that ordering is theirs, and the sort knows
  // nothing about which pocket has to be open before which.
  let doc = program("mill_contour", "mill_pocket", "mill_face", "mill_pocket", "mill_pocket");
  doc = updateOperation(doc, "op-2", { profile: "pocket_wood" });
  const sorted = sortToCuttingOrder(doc);
  assert.deepEqual(kinds(sorted), [
    "mill_face",
    "mill_pocket",
    "mill_pocket",
    "mill_pocket",
    "mill_contour",
  ]);
  assert.deepEqual(
    sorted.operations.filter((o) => o.op === "mill_pocket").map((o) => o.id),
    ["op-2", "op-4", "op-5"],
  );
});

// ─── The order rules ─────────────────────────────────────────────────────────────────────────────

test("nothing may run after the contour that freed the part", () => {
  const doc = program("mill_face", "mill_contour", "chamfer", "engrave");
  const problems = orderProblems(doc);
  assert.deepEqual(
    problems.filter((p) => p.code === "after-part-is-free").map((p) => p.id),
    ["op-3", "op-4"],
  );
  // …and the correct arrangement raises none of them.
  const good = program("mill_face", "engrave", "chamfer", "mill_contour");
  assert.deepEqual(
    orderProblems(good).filter((p) => p.code === "after-part-is-free"),
    [],
  );
});

test("a facing pass that is not first moves the datum out from under earlier depths", () => {
  const late = program("mill_pocket", "mill_face");
  assert.deepEqual(
    orderProblems(late)
      .filter((p) => p.code === "face-not-first")
      .map((p) => p.id),
    ["op-2"],
  );
  assert.deepEqual(
    orderProblems(program("mill_face", "mill_pocket")).filter((p) => p.code === "face-not-first"),
    [],
  );
});

test("a contour with no tabs is reported, and tabs clear it", () => {
  let doc = program("mill_contour");
  assert.deepEqual(
    orderProblems(doc).map((p) => p.code),
    ["contour-without-tabs"],
  );
  doc = updateOperation(doc, "op-1", { tabs: { count: 4, lengthMm: 4, heightMm: 0.8 } });
  assert.deepEqual(orderProblems(doc), []);
});

test("a DISABLED operation is not in the program, so the order rules do not speak about it", () => {
  // Reporting a step that is not being run would train people to ignore the report, which costs the
  // one case it exists for.
  let doc = program("mill_contour", "chamfer");
  doc = updateOperation(doc, "op-1", { tabs: { count: 4, lengthMm: 4, heightMm: 0.8 } });
  assert.equal(orderProblems(doc).length, 1, "the chamfer after the contour is a problem");
  doc = updateOperation(doc, "op-2", { enabled: false });
  assert.deepEqual(orderProblems(doc), []);
});

// ─── Serialization ───────────────────────────────────────────────────────────────────────────────

test("a setup reads back from the JSON its code declares", () => {
  let doc = program("mill_face", "mill_adaptive", "mill_contour");
  doc = updateOperation(doc, "op-3", { tabs: { count: 4, lengthMm: 4, heightMm: 1 } });
  doc = updateOperation(doc, "op-2", { params: { toolDiameterMm: 6, stepoverFrac: 0.1 } });
  doc = {
    ...doc,
    source: { fileId: "f1", name: "bracket.step" },
    design: { fileId: "f2", name: "bracket.3d.tsx" },
    stock: { materialId: "aluminium", thicknessMm: 12, xMm: 120, yMm: 80 },
    part: { footprintXMm: 100, footprintYMm: 60, atXMm: 10, atYMm: 10 },
    machine: { post: "linuxcnc", maxSpindleRpm: 4200, maxFeedMmPerMin: 3000, spindlePowerKw: 1.5, travelMm: null },
    fixtures: [{ name: "clamp", xMm: -20, yMm: 30, wMm: 15, dMm: 20, zMm: 5 }],
    runsOn: { unit: "local://h/home/shop/worlds/shop/world.tsx#mill-1", channel: "gcode", name: "mill 1" },
  };
  doc = updateOperation(doc, "op-2", {
    region: { boundary: [[20, 20], [60, 20], [60, 50], [20, 50]], depthMm: 4 },
  });
  assert.deepEqual(parseCamDoc(JSON.stringify(doc)), doc);
});

test("the target is a unit and a channel, never a kind of machine; regions and fixtures are checked", () => {
  const base = { operations: [] };
  assert.throws(
    () => parseCamDoc(JSON.stringify({ ...base, runsOn: { embodimentId: "e", threadId: "t", name: "x" } })),
    /runsOn/,
  );
  assert.throws(
    () => parseCamDoc(JSON.stringify({ ...base, runsOn: { unit: "no-world", channel: "g", name: "x" } })),
    /runsOn/,
  );
  assert.throws(() => parseCamDoc(JSON.stringify({ ...base, fixtures: [{ name: "c" }] })), /fixture 0/);
  assert.throws(
    () =>
      parseCamDoc(
        JSON.stringify({
          operations: [{ id: "a", op: "mill_pocket", profile: "pocket_alu", region: { boundary: [[0, 0], [1, 1]] } }],
        }),
      ),
    /at least three/,
  );
  const part = parseCamDoc(JSON.stringify({ ...base, part: { footprintXMm: 10, footprintYMm: 20 } })).part;
  assert.deepEqual(part, { footprintXMm: 10, footprintYMm: 20, atXMm: 0, atYMm: 0 });
});

test("a blank document is a real, openable setup", () => {
  const blank = emptyCamDoc();
  assert.deepEqual(parseCamDoc(JSON.stringify(blank)), blank);
  assert.deepEqual(blank.operations, []);
  assert.equal(blank.part, null, "a footprint nobody stated is null, never a size we invented");
});

test("a damaged setup is REFUSED, never opened as an empty one", () => {
  // Opening a damaged list as an empty list would let you edit that emptiness and save it over the
  // file — and what is lost is the ORDER, which is the part that keeps the part.
  assert.throws(() => parseCamDoc("not json"), /not valid JSON/);
  assert.throws(() => parseCamDoc("[]"), /JSON object/);
  assert.throws(() => parseCamDoc(JSON.stringify({})), /operations list/);
  assert.throws(
    () => parseCamDoc(JSON.stringify({ operations: [{ id: "a", op: "mill_turn" }] })),
    /unknown operation/,
  );
  assert.throws(
    () => parseCamDoc(JSON.stringify({ operations: [{ id: "a", op: "drill" }] })),
    /no profile/,
  );
  assert.throws(
    () =>
      parseCamDoc(
        JSON.stringify({
          operations: [{ id: "a", op: "drill", profile: "drill_std", params: { flutes: "two" } }],
        }),
      ),
    /must be a number/,
  );
  assert.throws(
    () =>
      parseCamDoc(
        JSON.stringify({ operations: [], machine: { maxSpindleRpm: "fast" } }),
      ),
    /maxSpindleRpm/,
  );
});

test("an operation with no `enabled` reads as enabled, so a saved list never silently empties", () => {
  const doc = parseCamDoc(
    JSON.stringify({
      operations: [{ id: "op-1", op: "drill", profile: "drill_std" }],
    }),
  );
  assert.equal(doc.operations[0]!.enabled, true);
});

test("NaN survives parsing so validation can reject it, rather than vanishing", () => {
  // A field that silently disappeared would re-inherit the profile's value while the input still
  // showed the number you typed.
  const doc = parseCamDoc(
    `{"operations":[{"id":"op-1","op":"drill","profile":"drill_std","params":{"feedMmPerMin":${"1e999"}}}]}`,
  );
  assert.equal(Number.isFinite(doc.operations[0]!.params.feedMmPerMin), false);
});

// ─── What the pickers accept ─────────────────────────────────────────────────────────────────────

test("the source is a STEP and nothing else; the recordable design is a .3d.tsx", () => {
  assert.equal(isCamSource("bracket.step"), true);
  assert.equal(isCamSource("bracket.STP"), true);
  assert.equal(isCamSource("bracket.stl"), false, "the route reads STEP bytes, not triangles");
  assert.equal(isCamSource("bracket.3d.tsx"), false);
  assert.equal(isRecordableDesign("bracket.3d.tsx"), true);
  assert.equal(isRecordableDesign("bracket.step"), false);
});
