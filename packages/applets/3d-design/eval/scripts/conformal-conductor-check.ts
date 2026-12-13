// W6 — A CONDUCTOR CROSSING PLANE → BEVEL → PLANE IS ONE BODY, AGAINST A CLOSED FORM.
//
// This is the clause W5 reported NOT MET and deferred: *"a trace whose path crosses a curved face
// produces ONE body, through the SAME code path as a flat one."* It shipped `buildTraceSolid`
// throwing on any non-plane mount, because a prism swept along ONE CONSTANT normal is not the solid a
// patch thickened along a VARYING one is, and it declined to fake the clause with an arm.
//
// ── WHY THIS IS AN EVAL AND NOT A UNIT TEST ─────────────────────────────────────────────────────
//
// The unit suite runs `buildTraceSolid` against a FAKE kernel that records calls. That proves the
// decomposition — one patch per chart, no branch on the mount — and it cannot prove a solid. "The
// right calls were made" is exactly the evidence that let `wrapText` loft chords across a barrel and
// `thicken` return a shape with no volume: both made every call anyone expected.
//
// So the assertions below are against ARITHMETIC ANYONE CAN DO, not against what the engine returned:
//
//   a strip of width w and thickness t, length L on a PLANE           →  L * w * t
//   the same strip on a CYLINDER of radius r, grown OUTWARD by t      →  (theta/2)((r+t)^2 - r^2) * w
//                                                                     =  L * w * t * (1 + t/(2r))
//
// The cylindrical factor is what makes this a real check rather than a tautology: copper on the
// OUTSIDE of a 3 mm fillet is 0.58% more metal than the flat reading, and a body built by lifting the
// flat region onto a plane "near" the part would miss it — as would one that thickened INWARD.
//
// The whole thing runs through the PRODUCTION `rebuild()` with the real OCCT kernel, so what is
// measured is what a user's board would build.

import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import {
  BEVEL_FOOT,
  BEVEL_LENGTH,
  BEVEL_RADIUS,
  BEVEL_TOP,
  BEVEL_WEB,
  bevelAtlas,
  liftedNet,
} from "@commandagi/3d-core/unwrap";
import { conductorPlan } from "@commandagi/3d-core/conductor";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { getKernel } from "../src/kernel.js";

/** The run, in the flat domain: straight along +x at mid-height, crossing all five charts. */
const RUN_FROM = -5;
const RUN_TO = 15;
const RUN_Y = BEVEL_LENGTH / 2;
const WIDTH_MM = 0.2;
const THICKNESS_MM = 0.035;

function bevelBoard() {
  const sketch = emptySketch();
  for (const [id, x] of [
    ["p0", RUN_FROM],
    ["p1", RUN_TO],
  ] as [string, number][]) {
    (sketch.points as Record<string, unknown>)[id] = { id, x, y: RUN_Y };
    sketch.pointOrder.push(id);
  }
  let doc = newDocument("Conformal");
  doc = addFeature(doc, {
    id: "s_run",
    name: "Rail",
    type: "sketch",
    plane: { type: "unwrap", domain: bevelAtlas() },
    sketch,
  } as never);
  doc = addFeature(doc, {
    id: "t_run",
    name: "Conformal run",
    type: "pcbTrace",
    path: { sketch: "s_run", points: ["p0", "p1"] },
    layer: { name: "Surface.Cu" },
    rule: "any",
    width: WIDTH_MM,
    conductor: {
      conductivitySPerM: 5.8e7,
      finishedThicknessMm: THICKNESS_MM,
      dielectricEpsR: 4.4,
    },
    operation: "new",
  } as never);
  return doc;
}

/**
 * The copper's volume, from the BEND ALLOWANCE and two closed forms — computed here from the rail's
 * declared dimensions, and nowhere in the implementation.
 */
function expectedVolume(): { total: number; spans: Record<string, number> } {
  const r = BEVEL_RADIUS;
  const arc = (r * Math.PI) / 2;
  // The atlas is anchored on the UPPER FILLET, whose flat image is x in [-arc, 0].
  const bounds: [string, number, number][] = [
    ["top", -arc - BEVEL_TOP, -arc],
    ["fillet1", -arc, 0],
    ["web", 0, BEVEL_WEB],
    ["fillet2", BEVEL_WEB, BEVEL_WEB + arc],
    ["foot", BEVEL_WEB + arc, BEVEL_WEB + arc + BEVEL_FOOT],
  ];
  const spans: Record<string, number> = {};
  let total = 0;
  for (const [id, lo, hi] of bounds) {
    const span = Math.max(0, Math.min(hi, RUN_TO) - Math.max(lo, RUN_FROM));
    spans[id] = span;
    const curved = id.startsWith("fillet");
    // A cylinder's copper grows OUTWARD, so the strip is an annular sector rather than a slab.
    total += span * WIDTH_MM * THICKNESS_MM * (curved ? 1 + THICKNESS_MM / (2 * r) : 1);
  }
  return { total, spans };
}

export async function runConformalConductor(verbose = true): Promise<{ ok: boolean; summary: string }> {
  let failed = false;
  const say = (m: string) => {
    if (verbose) console.log(m);
  };
  const check = (name: string, ok: boolean, detail = "") => {
    if (ok) say(`  ok   ${name}`);
    else {
      failed = true;
      console.error(`  FAIL ${name} ${detail}`);
    }
  };
  const near = (a: number, b: number, rel = 1e-9) =>
    Math.abs(a - b) <= rel * Math.max(1e-12, Math.abs(a), Math.abs(b));

  // WHERE THE LIMIT ACTUALLY IS, measured rather than chosen. A PLANAR patch thickens to machine
  // precision (0.063 mm^3 against 0.063, 2.2e-16 relative); a CYLINDRICAL one is 5.5e-6 low, because
  // `MakeThickSolidBySimple` approximates the offset of a cylindrical surface rather than producing
  // the exact cylinder of radius r + t. So this bound is the kernel's, not a widened window: the two
  // candidate answers it has to tell apart — the part's volume and the flat reading — are 2.7e-3
  // apart relatively, 130 times this.
  const KERNEL_OFFSET_TOLERANCE = 2e-5;

  const kernel = await getKernel();
  const doc = bevelBoard();

  // ── the PLAN: five charts, and ONE electrically continuous run ──────────────────────────────────
  const plan = conductorPlan(doc, doc.features.t_run as never);
  if ("kind" in plan) {
    console.error(`  FAIL the conformal run was refused: ${JSON.stringify(plan)}`);
    return { ok: false, summary: "conformal conductor FAILED (refused at the plan)" };
  }
  const { total, spans } = expectedVolume();
  say(
    `--- a ${WIDTH_MM} x ${THICKNESS_MM} mm run, x ${RUN_FROM}..${RUN_TO} across the bevel rail ---`,
  );
  say(`  chart spans ${JSON.stringify(spans)}`);
  check(
    "it lies on all FIVE charts — two planes, two fillets and the web",
    plan.patches.length === 5,
    `${plan.patches.map((p) => p.chart).join(",")}`,
  );
  check(
    "the fillet patches are built on CYLINDERS, not on planes near them",
    plan.patches.filter((p) => p.surface.kind === "cylinder").length === 2,
    plan.patches.map((p) => `${p.chart}:${p.surface.kind}`).join(","),
  );
  if (plan.mount.kind === "unwrap") {
    const net = liftedNet(plan.mount.lift);
    check("ONE net: the lift did not come apart at a chart boundary", net.conductors === 1, `${net.conductors}`);
    check("…and no terminal faces another at the same point of the part", net.phantomOpens.length === 0);
    // The bend allowance: the flat ruler and the part agree, because a cylinder is developable.
    check(
      "the run measures 20 mm ON THE PART, the flat length (the rail is developable)",
      Math.abs(plan.lengthMm - (RUN_TO - RUN_FROM)) < 2e-5,
      `${plan.lengthMm}`,
    );
  } else {
    check("the run is mounted on the unwrapped atlas", false, plan.mount.kind);
  }

  // ── the BODY, through the production rebuild with the real kernel ───────────────────────────────
  const result = rebuild(doc, kernel as never);
  const errors = Object.entries(result.errors);
  check("the rebuild reports no error", errors.length === 0, JSON.stringify(result.errors));
  check("ONE body", result.bodies.length === 1, `${result.bodies.length}`);
  if (result.bodies.length !== 1) return { ok: false, summary: "conformal conductor FAILED (body count)" };

  const shape = result.bodies[0].shape;
  const volume = kernel.occ.getVolume(shape);
  const solids = kernel.occ.getSolids(shape).length;
  say(`  volume ${volume.toFixed(9)} expected ${total.toFixed(9)}`);
  check("ONE solid, not five that happen to touch", solids === 1, `${solids}`);
  check(
    "its volume is the bend allowance times width times thickness",
    near(volume, total, KERNEL_OFFSET_TOLERANCE),
    `${volume}`,
  );

  // ── the CONTROL that makes the number mean something ────────────────────────────────────────────
  //
  // A body built by lifting the flat region onto a plane — the "flat body somewhere near the part"
  // the old refusal named — would measure the FLAT area times the thickness. That is 0.58% less, so
  // the check above must reject it. Stated as a number rather than trusted.
  const flatOnly = (RUN_TO - RUN_FROM) * WIDTH_MM * THICKNESS_MM;
  check(
    "MUST-FAIL CONTROL: the flat reading is a DIFFERENT number, so the check can fail",
    !near(volume, flatOnly, KERNEL_OFFSET_TOLERANCE) && total > flatOnly,
    `flat ${flatOnly} vs part ${total} (${((total / flatOnly - 1) * 100).toFixed(3)}% more copper)`,
  );

  // ── the BOUNDING BOX: the copper is ON the rail, not inside it ──────────────────────────────────
  //
  // The rail's outward side is where the anchor chart's normal points, propagated across the
  // stitches. On the top face the chart's own normal points INTO the part (its axis is (0,0,-1)), so
  // a body thickened along each chart's own normal would sink 0.035 mm into the rail there. The top
  // face is z = 0 and the copper must sit ABOVE it.
  const bbox = kernel.occ.getBoundingBox(shape);
  say(`  bbox ${JSON.stringify(bbox)}`);
  check(
    "the copper on the top face sits ABOVE z = 0, not sunk into the rail",
    Math.abs(bbox.max[2] - THICKNESS_MM) < 1e-5,
    `${bbox.max[2]}`,
  );

  const summary = failed
    ? "conformal conductor FAILED"
    : `conformal conductor OK — 5 charts, 1 solid, ${volume.toFixed(9)} mm^3 against ${total.toFixed(9)}`;
  return { ok: !failed, summary };
}
