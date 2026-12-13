// The result contract's ledger (./result-contract.ts): states across an edit sequence, answers out of order, failures
// that keep the last good result, and the rule that only an exact result serves an exact consumer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "./document";
import {
  answerResults,
  bodiesReached,
  bodyArrived,
  draftResults,
  editResults,
  emptyResults,
  failResults,
  provisionalResults,
  resolveRequest,
  shownState,
  staleResults,
  type BuildAnswer,
} from "./result-contract";

const built = (...ids: string[]): BuildAnswer => ({ bodies: ids.map((id) => ({ id, featureIds: [id], brep: true })), status: "built" });

test("an edit is pending, its provisional draw serves only the display, and its answer is exact", () => {
  let s = editResults(emptyResults());
  s = answerResults(s, 1, built("a", "b")).states;
  assert.deepEqual(resolveRequest(s, { product: "brep", body: "a" }), { ok: true, results: [{ body: "a", result: { state: "exact", revision: 1 } }] });

  s = editResults(s);
  assert.equal(s.revision, 2);
  const pending = resolveRequest(s, { product: "brep", body: "a" });
  assert.equal(pending.ok, false);
  assert.equal(!pending.ok && pending.state, "pending");
  assert.deepEqual(s.bodies.a!.products.brep!.lastGood, { state: "lastGood", revision: 1 }, "the exact result of 1 is kept as the last good one");
  assert.deepEqual(shownState(s, "a"), { state: "pending" });

  s = provisionalResults(s, 2, { drawn: [{ id: "b", featureIds: ["b"], how: "moved" }] });
  assert.deepEqual(shownState(s, "b"), { state: "provisional", how: "moved" });
  assert.deepEqual(shownState(s, "a"), { state: "provisional", how: "kept" });
  assert.ok(resolveRequest(s, { product: "display" }).ok, "the display of all is served by the draw");
  for (const product of ["brep", "mass", "export"] as const) {
    const r = resolveRequest(s, { product, body: "b" });
    assert.equal(r.ok, false, `${product} of a provisional body is refused`);
    assert.equal(!r.ok && r.state, "pending");
  }
  assert.equal(resolveRequest(s, { product: "checks" }).ok, false, "the checks wait for the exact build");
  // Even asked for an older revision, the provisional body has no exact result newer than that: the last good one is
  // not exact, and an exact of revision 1 serves only a request that names revision 1.
  assert.equal(resolveRequest(s, { product: "brep", body: "b", atLeast: 2 }).ok, false);
  assert.ok(resolveRequest(s, { product: "brep", body: "b", atLeast: 1 }).ok, "revision 1's exact BRep is still exact for revision 1");

  s = answerResults(s, 2, built("a", "b")).states;
  assert.deepEqual(shownState(s, "b"), { state: "exact" });
  assert.deepEqual(s.bodies.b!.products.display, { exact: { state: "exact", revision: 2 } }, "the provisional and the last good are dropped");
  assert.ok(resolveRequest(s, { product: "export" }).ok);
});

test("a failure keeps the last good result and names the error; an answer of an older revision is dropped", () => {
  let s = answerResults(editResults(emptyResults()), 1, built("a", "b")).states;
  s = editResults(s);
  s = editResults(s);
  // Revision 3's answer lands first; revision 2's lands after it and is dropped.
  const three = answerResults(s, 3, { ...built("a", "b"), failed: { b: "fillet: the radius is too large" }, status: "failed", error: "fillet: the radius is too large" });
  assert.equal(three.dropped, false);
  s = three.states;
  const late = answerResults(s, 2, built("a", "b"));
  assert.equal(late.dropped, true);
  assert.equal(late.states, s);
  assert.deepEqual(shownState(s, "b"), { state: "display" }, "the failed build's partial body is drawn, to look at");
  const b = resolveRequest(s, { product: "brep", body: "b" });
  assert.deepEqual(b, { ok: false, body: "b", state: "failed", revision: 3, error: "fillet: the radius is too large" });
  assert.deepEqual(s.bodies.b!.products.brep!.lastGood, { state: "lastGood", revision: 1 });
  assert.ok(resolveRequest(s, { product: "brep", body: "a" }).ok, "a body the failure does not reach is exact");
  assert.equal(resolveRequest(s, { product: "export" }).ok, false, "the document's export is refused while a feature fails");

  // A failure of the whole build: every exact product failed, the display's last good kept.
  s = editResults(s);
  s = failResults(s, 4, "the 3D service could not rebuild this document").states;
  assert.deepEqual(shownState(s, "a"), { state: "failed" });
  assert.deepEqual(s.bodies.a!.products.display!.lastGood, { state: "lastGood", revision: 3 });
  assert.equal(failResults(s, 3, "late").dropped, true, "a failure of an older revision is dropped too");
});

test("a body the answer did not make is gone, unless a newer edit drew it", () => {
  let s = answerResults(editResults(emptyResults()), 1, built("a", "b")).states;
  s = editResults(s);
  s = provisionalResults(s, 2, { removed: ["b"] });
  assert.ok(resolveRequest(s, { product: "display" }).ok, "a body the draw took away is passed over by the display");
  s = editResults(s);
  s = provisionalResults(s, 3, { drawn: [{ id: "c", featureIds: ["c"], how: "moved" }] });
  s = answerResults(s, 2, built("a")).states;
  assert.equal(s.bodies.b, undefined);
  assert.ok(s.bodies.c, "revision 3's draw stays until revision 3 answers");
  s = answerResults(s, 3, built("a", "c")).states;
  assert.deepEqual(Object.keys(s.bodies).sort(), ["a", "c"]);
});

test("a failed feature reaches the bodies it names, every body when it names none, and the bodies it made", () => {
  let doc = newDocument("Reach");
  doc = addFeature(doc, { id: "a", name: "a", type: "box", center: [0, 0, 0], size: [10, 10, 10], operation: "new" } as never);
  doc = addFeature(doc, { id: "b", name: "b", type: "box", center: [50, 0, 0], size: [10, 10, 10], operation: "new" } as never);
  doc = addFeature(doc, { id: "named", name: "named", type: "box", center: [0, 0, 0], size: [1, 1, 1], operation: "cut", consumes: ["a"] } as never);
  doc = addFeature(doc, { id: "all", name: "all", type: "box", center: [0, 0, 0], size: [1, 1, 1], operation: "cut" } as never);
  const bodies = [{ id: "a", featureIds: ["a"] }, { id: "b", featureIds: ["b"] }];
  assert.deepEqual(bodiesReached(doc, { named: "x" }, bodies), { a: "x" });
  assert.deepEqual(bodiesReached(doc, { all: "y" }, bodies), { a: "y", b: "y" });
  assert.deepEqual(bodiesReached(doc, { b: "z" }, bodies), { b: "z" }, "a body whose lineage holds the feature");
});

test("a body an edit cannot reach stays exact at the new revision; a reached one, and one no feature made, is pending", () => {
  const made = (id: string, featureIds: string[]) => ({ id, featureIds, brep: true });
  let s = answerResults(editResults(emptyResults()), 1, { bodies: [made("a", ["sa", "a"]), made("b", ["sb", "b"]), made("screw", [])], status: "built" }).states;
  s = editResults(s, undefined, new Set(["sb", "b"]));
  assert.equal(s.revision, 2);
  assert.deepEqual(resolveRequest(s, { product: "brep", body: "a" }), { ok: true, results: [{ body: "a", result: { state: "exact", revision: 2 } }] });
  assert.deepEqual(shownState(s, "a"), { state: "exact" });
  assert.equal(shownState(s, "b").state, "pending");
  assert.equal(shownState(s, "screw").state, "pending", "a body no feature made (a fastener's piece) may read any body");
  assert.equal(resolveRequest(s, { product: "checks" }).ok, false, "the document's own products are pending");
  // A draw of B leaves A exact, not provisional "kept".
  s = provisionalResults(s, 2, { drawn: [{ id: "b", featureIds: ["sb", "b"], how: "predicted" }] });
  assert.deepEqual(shownState(s, "a"), { state: "exact" });
  // A body that was not exact at the last revision is not carried: it waits for the build.
  s = editResults(s, undefined, new Set(["sb", "b"]));
  assert.deepEqual(shownState(s, "a"), { state: "exact" }, "still exact: carried from revision 2");
  assert.equal(shownState(s, "b").state, "pending");
  // Without a reach, every body is pending.
  assert.equal(shownState(editResults(s), "a").state, "pending");
});

test("a fastener's piece stays exact when the edit reaches neither its stack nor a body it bears on", () => {
  const answer: BuildAnswer = {
    bodies: [
      { id: "plate", featureIds: ["plate"], brep: true },
      { id: "arm", featureIds: ["arm"], brep: true },
      { id: "s1", featureIds: [], brep: true, bearsOn: ["plate"] },
      { id: "s1.nut", featureIds: [], brep: true, bearsOn: ["plate"] },
      { id: "s2", featureIds: [], brep: true, bearsOn: ["arm"] },
      { id: "loose", featureIds: [], brep: true },
    ],
    status: "built",
  };
  let s = answerResults(editResults(emptyResults()), 1, answer).states;
  assert.deepEqual(s.bodies.s1!.bearsOn, ["plate"], "the ledger keeps what a piece bears on");
  // An edit of the arm: s2 is seated on it again; s1 bears on the plate, which the edit does not reach.
  s = editResults(s, undefined, new Set(["arm"]));
  assert.deepEqual([shownState(s, "plate"), shownState(s, "s1"), shownState(s, "s1.nut")], [{ state: "exact" }, { state: "exact" }, { state: "exact" }]);
  assert.equal(shownState(s, "s2").state, "pending");
  assert.equal(shownState(s, "loose").state, "pending", "a piece that says nothing of what it bears on may read any body");
  s = answerResults(s, 2, answer).states;
  // An edit of the stack itself reaches its pieces by id, and nothing else.
  s = editResults(s, undefined, new Set(["s1", "s1.washer", "s1.nut"]));
  assert.deepEqual([shownState(s, "s1").state, shownState(s, "s1.nut").state, shownState(s, "plate").state, shownState(s, "s2").state], ["pending", "pending", "exact", "exact"]);
});

test("the page's draft before the first answer is provisional; a share's last build is a last good result; neither serves an exact consumer", () => {
  // The draft: drawn at the open's revision, before any answer.
  let s = editResults(emptyResults());
  s = draftResults(s, 1, [{ id: "mesh_scan", featureIds: ["scan"] }]);
  assert.deepEqual(shownState(s, "mesh_scan"), { state: "provisional", how: "draft" });
  for (const product of ["brep", "mass", "export"] as const) assert.equal(resolveRequest(s, { product, body: "mesh_scan" }).ok, false, `${product} of a draft is refused`);
  assert.ok(resolveRequest(s, { product: "display", body: "mesh_scan" }).ok, "a draft is drawn");
  assert.equal(draftResults(s, 0, [{ id: "x", featureIds: [] }]), s, "a draft of another revision changes nothing");
  s = answerResults(s, 1, { bodies: [{ id: "mesh_scan", featureIds: ["scan"], brep: true }], status: "built" }).states;
  assert.deepEqual(shownState(s, "mesh_scan"), { state: "exact" }, "the build replaces the draft");

  // A share's last build: drawn at once as the last good result of the revision before the one on screen.
  let t = editResults(emptyResults());
  t = staleResults(t, 0, [{ id: "plate", featureIds: ["plate"] }]);
  assert.deepEqual(shownState(t, "plate"), { state: "lastGood", revision: 0 });
  const brep = resolveRequest(t, { product: "brep", body: "plate" });
  assert.equal(brep.ok, false, "a share's last build serves no exact consumer");
  assert.equal(resolveRequest(t, { product: "mass", body: "plate", atLeast: 0 }).ok, false, "not even one that names its revision");
  const display = resolveRequest(t, { product: "display", body: "plate" });
  assert.deepEqual(display.ok && display.results.map((r) => r.result), [{ state: "lastGood", revision: 0 }]);
  assert.throws(() => staleResults(t, 1, []), /older than the document on screen/);
  t = answerResults(t, 1, { bodies: [{ id: "plate", featureIds: ["plate"], brep: true }], status: "built" }).states;
  assert.deepEqual(shownState(t, "plate"), { state: "exact" });
  assert.equal(t.bodies.plate!.products.display!.lastGood, undefined, "the build of the files as they are takes its place");
});

test("a share's last build drawn over a page that showed the body before is marked the last good result, not pending", () => {
  // The open page of a link drew the plate (revision 1); the file is edited, the page's document is revision 2, and the
  // link's door answers the last kept build at once: what is drawn now is that build, a last good result.
  let s = answerResults(editResults(emptyResults()), 1, { bodies: [{ id: "extrude1", featureIds: ["extrude1"], brep: true }], status: "built" }).states;
  s = editResults(s);
  assert.equal(shownState(s, "extrude1").state, "pending");
  s = staleResults(s, 1, [{ id: "extrude1", featureIds: ["extrude1"] }]);
  assert.deepEqual(shownState(s, "extrude1"), { state: "lastGood", revision: 1 });
  assert.equal(resolveRequest(s, { product: "brep", body: "extrude1" }).ok, false, "served to no exact consumer of the document on screen");
  const display = resolveRequest(s, { product: "display", body: "extrude1" });
  assert.deepEqual(display.ok && display.results.map((r) => r.result.state), ["lastGood"]);
  s = answerResults(s, 2, { bodies: [{ id: "extrude1", featureIds: ["extrude1"], brep: true }], status: "built" }).states;
  assert.deepEqual(shownState(s, "extrude1"), { state: "exact" });
});

test("a body that arrives before its build is whole is exact at that revision; the document's products and the other bodies wait", () => {
  let s = answerResults(editResults(emptyResults()), 1, built("a", "b")).states;
  s = editResults(s);
  s = bodyArrived(s, 2, { id: "b", featureIds: ["b"], brep: true });
  assert.ok(resolveRequest(s, { product: "brep", body: "b" }).ok, "the streamed body serves an exact consumer");
  assert.deepEqual(shownState(s, "b"), { state: "exact" });
  assert.equal(resolveRequest(s, { product: "brep", body: "a" }).ok, false, "a body not arrived is pending");
  assert.equal(resolveRequest(s, { product: "checks" }).ok, false, "the checks wait for the whole build");
  // A body of an older revision than the one acknowledged changes nothing; nor one of a revision not asked yet.
  const three = answerResults(editResults(s), 3, built("a", "b")).states;
  assert.equal(bodyArrived(three, 2, { id: "a", featureIds: ["a"], brep: true }), three);
  assert.equal(bodyArrived(three, 4, { id: "a", featureIds: ["a"], brep: true }), three);
  // The whole answer agrees with what streamed.
  s = answerResults(s, 2, built("a", "b")).states;
  assert.deepEqual(s.bodies.b!.products.display, { exact: { state: "exact", revision: 2 } });
});
