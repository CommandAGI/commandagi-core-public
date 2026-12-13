/**
 * MACHINING PARAMETERS — tested on the refusals and on the arithmetic, never on this module's own
 * output.
 *
 * Three things are asserted against something that is not this code:
 *
 *   - the BOUNDS, against the same table on the Worker (`deployments/platform/cloudflare/api-worker/src/cam-params.ts`), which is the
 *     authority and which every request still round-trips through;
 *   - the PLUNGE relation, at its exact boundary — equal is fine, one more is not, because the reason
 *     is physical (an endmill's centre has no cutting edge) and not a margin;
 *   - the WIRE, against the query names `/fab/cam` actually reads.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CAM_BOUNDS,
  DISAGREEMENT_RATIO,
  adviseCut,
  CAM_POSTS,
  camProblemsFrom,
  camRequestPath,
  isUnvalidated,
  problemsFor,
  validateCamMachine,
  validateCamParams,
} from "./cam-params.js";
import { evaluateCut } from "./feeds.js";
import { DEFAULT_POST, type CamMachine, type CamStock } from "./doc.js";

const STOCK: CamStock = { materialId: "aluminium", thicknessMm: 12, xMm: null, yMm: null };
const NO_LIMITS: CamMachine = {
  post: "grbl",
  maxSpindleRpm: null,
  maxFeedMmPerMin: null,
  spindlePowerKw: null,
  travelMm: null,
};

const codes = (ps: { code: string }[]) => ps.map((p) => p.code);

// ─── Bounds ──────────────────────────────────────────────────────────────────────────────────────

test("the bounds are the Worker's bounds", () => {
  // The pairs that carry a physical claim, written out rather than compared to themselves. A drift on
  // either side of the wire fails here instead of arriving as a 400 nobody expected.
  assert.deepEqual(CAM_BOUNDS.toolDiameterMm, [0.1, 50]);
  assert.deepEqual(CAM_BOUNDS.flutes, [1, 12]);
  assert.deepEqual(CAM_BOUNDS.stepoverFrac, [0.01, 1], "engagement is a FRACTION of the diameter");
  assert.deepEqual(CAM_BOUNDS.spindleRpm, [100, 80000]);
  assert.deepEqual(CAM_BOUNDS.feedMmPerMin, [1, 20000]);
  assert.deepEqual(CAM_BOUNDS.plungeMmPerMin, [1, 10000]);
});

test("a value outside its bounds is reported with the bounds, and every one is reported", () => {
  const problems = validateCamParams({ toolDiameterMm: 0, flutes: 40, stepoverFrac: 2 });
  assert.equal(problems.length, 3, "every problem, not the first");
  const tool = problemsFor(problems, "toolDiameterMm")[0]!;
  assert.deepEqual(tool, {
    field: "toolDiameterMm",
    code: "out-of-range",
    min: 0.1,
    max: 50,
    got: 0,
  });
});

test("a half-typed number is NaN and is reported, not dropped", () => {
  assert.deepEqual(codes(validateCamParams({ feedMmPerMin: Number.NaN })), ["not-a-number"]);
});

test("you cannot have two and a half cutting edges", () => {
  assert.deepEqual(codes(validateCamParams({ flutes: 2.5 })), ["not-an-integer"]);
  assert.deepEqual(validateCamParams({ flutes: 3 }), []);
});

test("a plunge faster than the cutting feed is refused AT the boundary, not near it", () => {
  // Every value here is in range, which is exactly why a bounds check alone passes it.
  assert.deepEqual(validateCamParams({ feedMmPerMin: 500, plungeMmPerMin: 500 }), []);
  const one = validateCamParams({ feedMmPerMin: 500, plungeMmPerMin: 501 });
  assert.deepEqual(codes(one), ["plunge-over-feed"]);
  assert.equal(
    one[0]!.field,
    "plungeMmPerMin",
    "reported under the field the operator must change",
  );
});

test("the machine's own ceilings are checked against the same table", () => {
  assert.deepEqual(
    codes(validateCamMachine({ ...NO_LIMITS, maxSpindleRpm: 10, spindlePowerKw: 0 })),
    ["out-of-range", "out-of-range"],
  );
  assert.deepEqual(validateCamMachine(NO_LIMITS), [], "an unstated ceiling is not a problem");
});

// ─── The feeds engine, where the numbers are ─────────────────────────────────────────────────────

test("a recommendation is refused rather than invented when nothing describes a cut", () => {
  assert.equal(
    adviseCut({ toolDiameterMm: 6 }, { ...STOCK, materialId: "unobtainium" }, NO_LIMITS).blocked,
    "no-material",
  );
  assert.equal(adviseCut({}, STOCK, NO_LIMITS).blocked, "no-tool-diameter");
  // The engine's own refusal is carried through with its own words — it names the input to change.
  const refused = adviseCut({ toolDiameterMm: 6, flutes: 0 }, STOCK, NO_LIMITS);
  assert.equal(refused.blocked, "engine-refused");
  assert.match(refused.refusal!, /flute/);
  assert.equal(refused.recommendation, null);
});

test("the recommendation is the ENGINE's, not a second copy of it", () => {
  // The Worker imports the same `evaluateCut`; asserting equality with a direct call is what makes
  // "one engine, no drift" a fact rather than a comment.
  const params = { toolDiameterMm: 6, flutes: 3, stepdownMm: 1, stepoverFrac: 0.5 };
  const advice = adviseCut(params, STOCK, NO_LIMITS);
  const direct = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 1,
    widthOfCutMm: 3,
    limits: {},
  });
  assert.deepEqual(advice.recommendation, direct);
});

test("a clamped machine gets a recommendation it can run, and says it was clamped", () => {
  // A 3 mm carbide cutter in aluminium wants ~31,800 rpm. A Bridgeport tops out at 4,200 — so the
  // answer must be 4,200 with the feed recomputed from it, and the clamp must be visible.
  const advice = adviseCut({ toolDiameterMm: 3, flutes: 2 }, STOCK, {
    ...NO_LIMITS,
    maxSpindleRpm: 4200,
  });
  const rec = advice.recommendation!;
  assert.equal(rec.spindleRpm, 4200);
  assert.deepEqual(rec.limits, ["clamped_rpm_max"]);
  // Chip load preserved through the clamp is the whole promise: feed = chipLoad x flutes x rpm.
  assert.ok(Math.abs(rec.feedMmPerMin - rec.chipLoadMm * 2 * 4200) < 1);
});

test("a stated number always wins, and the disagreement is REPORTED rather than refused", () => {
  const params = { toolDiameterMm: 6, flutes: 2 };
  const recommended = adviseCut(params, STOCK, NO_LIMITS).recommendation!.feedMmPerMin;

  // Exactly at the ratio is not a disagreement; one step past it is.
  const atRatio = adviseCut(
    { ...params, feedMmPerMin: recommended * DISAGREEMENT_RATIO },
    STOCK,
    NO_LIMITS,
  );
  assert.deepEqual(atRatio.disagreements, []);

  const tooFast = adviseCut(
    { ...params, feedMmPerMin: Math.ceil(recommended * DISAGREEMENT_RATIO) + 1 },
    STOCK,
    NO_LIMITS,
  );
  assert.deepEqual(codes(tooFast.disagreements), ["feed-too-fast"]);
  // Reported, never fatal: the recommendation still comes back, and nothing here rewrites the feed.
  assert.ok(tooFast.recommendation);

  const tooSlow = adviseCut({ ...params, feedMmPerMin: 10 }, STOCK, NO_LIMITS);
  assert.deepEqual(codes(tooSlow.disagreements), ["feed-too-slow"]);
});

test("a spindle speed far from the recommendation is reported in BOTH directions", () => {
  const params = { toolDiameterMm: 6, flutes: 2 };
  const rec = adviseCut(params, STOCK, NO_LIMITS).recommendation!.spindleRpm;
  assert.deepEqual(
    codes(adviseCut({ ...params, spindleRpm: rec * 3 }, STOCK, NO_LIMITS).disagreements),
    ["rpm-differs"],
  );
  assert.deepEqual(
    codes(
      adviseCut({ ...params, spindleRpm: Math.round(rec / 3) }, STOCK, NO_LIMITS).disagreements,
    ),
    ["rpm-differs"],
  );
  assert.deepEqual(adviseCut({ ...params, spindleRpm: rec }, STOCK, NO_LIMITS).disagreements, []);
});

// ─── The wire ────────────────────────────────────────────────────────────────────────────────────

test("the request path carries the names /fab/cam reads, and omits what was not stated", () => {
  const path = camRequestPath({
    op: "mill_contour",
    profile: "contour_alu",
    params: { toolDiameterMm: 6, flutes: 2, stepdownMm: 0.5 },
    stock: STOCK,
    machine: { post: "linuxcnc", maxSpindleRpm: 4200, maxFeedMmPerMin: 3000, spindlePowerKw: 1.5, travelMm: null },
  });
  const q = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  assert.equal(path.startsWith("/platform/v1/fab/cam?"), true);
  assert.equal(q.get("op"), "mill_contour");
  assert.equal(q.get("profile"), "contour_alu");
  assert.equal(q.get("post"), "linuxcnc");
  assert.equal(q.get("toolDiameter"), "6");
  assert.equal(q.get("flutes"), "2");
  assert.equal(q.get("stepdown"), "0.5");
  assert.equal(q.get("material"), "aluminium");
  assert.equal(q.get("maxRpm"), "4200");
  assert.equal(q.get("maxFeed"), "3000");
  assert.equal(q.get("spindleKw"), "1.5");
  // Absent stays ABSENT — the service takes an unstated parameter from the validated bundle, and
  // filling one in here would silently override a number somebody measured on real hardware.
  assert.equal(q.has("feed"), false);
  assert.equal(q.has("rpm"), false);
  assert.equal(q.has("peck"), false);
});

test("the request path carries the machine's travel, and omits one that is not stated", () => {
  const ask = (travelMm: CamMachine["travelMm"]) =>
    new URLSearchParams(
      camRequestPath({ op: "drill", profile: "drill_std", params: {}, stock: STOCK, machine: { ...NO_LIMITS, travelMm } })
        .split("?")[1],
    );
  assert.equal(ask([300, 200, 60]).get("travel"), "300,200,60");
  assert.equal(ask(null).has("travel"), false);
});

test("zero is a stated number, not an absent one", () => {
  const path = camRequestPath({
    op: "drill",
    profile: "drill_std",
    params: { stepoverFrac: 0 },
    stock: STOCK,
    machine: NO_LIMITS,
  });
  assert.equal(new URLSearchParams(path.slice(path.indexOf("?") + 1)).get("stepover"), "0");
});

test("an unstated machine ceiling is left off entirely", () => {
  const q = new URLSearchParams(
    camRequestPath({
      op: "drill",
      profile: "drill_std",
      params: {},
      stock: STOCK,
      machine: NO_LIMITS,
    }).split("?")[1]!,
  );
  assert.equal(q.has("maxRpm"), false);
  assert.equal(q.has("maxFeed"), false);
  assert.equal(q.has("spindleKw"), false);
});

// ─── What comes back ─────────────────────────────────────────────────────────────────────────────

test("a bad-params 400 becomes per-field problems, and nothing else does", () => {
  const problems = camProblemsFrom({
    error: "bad_cam_params",
    problems: [
      { field: "plungeMmPerMin", detail: "600 mm/min is faster than the cutting feed of 500" },
      { field: "post", detail: 'unknown post-processor "fanuk"' },
    ],
  })!;
  assert.equal(problems.length, 2);
  assert.deepEqual(problemsFor(problems, "post"), [
    { field: "post", code: "from-server", detail: 'unknown post-processor "fanuk"' },
  ]);
  // A different failure must NOT be re-labelled as a parameter mistake.
  assert.equal(camProblemsFrom({ status: "failed", reason: "the STEP has no solid" }), null);
  assert.equal(camProblemsFrom({ error: "bad_cam_params" }), null);
  assert.equal(camProblemsFrom(null), null);
});

test("`unvalidated` is true unless the response explicitly said false", () => {
  // The flag means "these toolpaths have never been confirmed against a real part". It defaults to
  // true on the service, so a response shape that lost it must not read as a claim that somebody
  // checked — the safe direction is the only acceptable one here.
  assert.equal(isUnvalidated({ unvalidated: true }), true);
  assert.equal(isUnvalidated({}), true);
  assert.equal(isUnvalidated({ unvalidated: undefined }), true);
  assert.equal(isUnvalidated({ unvalidated: false }), false);
});

// ─── The controller ──────────────────────────────────────────────────────────────────────────────

test("every post-processor the service accepts is offerable, and the default is one of them", () => {
  // 28, matching `CAM_POSTS` on the Worker and `POSTS` in deployments/workloads/functions/cam-eval/profiles.py. Counted here
  // because this list is a third copy (see the module note) and a silently shorter one is a controller
  // somebody owns that this workspace cannot address.
  assert.equal(CAM_POSTS.length, 28);
  assert.equal(new Set(CAM_POSTS.map((p) => p.id)).size, 28, "no duplicate ids");
  assert.ok(CAM_POSTS.some((p) => p.id === DEFAULT_POST));
  // The ids are FreeCAD module names (`<id>_post.py`) — a translated or prettified one resolves to
  // nothing on the far side, so they must stay exactly as spelled.
  assert.ok(CAM_POSTS.some((p) => p.id === "linuxcnc"));
  assert.ok(CAM_POSTS.some((p) => p.id === "KineticNCBeamicon2"));
});

test("a document always names a controller, so no program has an undecided dialect", () => {
  const q = new URLSearchParams(
    camRequestPath({
      op: "mill_contour",
      profile: "contour_alu",
      params: {},
      stock: STOCK,
      machine: NO_LIMITS,
    }).split("?")[1]!,
  );
  assert.equal(q.get("post"), "grbl");
});
