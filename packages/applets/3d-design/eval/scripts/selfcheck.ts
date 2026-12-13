// Local verification: build a couple of 3D documents with the real engine, run them through evalThreeD, and
// assert we get valid GLBs + measures back. Run: npm run selfcheck (after `npm run prepare-engine`).
import { writeFileSync } from "node:fs";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { evalThreeD } from "../src/eval.js";
import { simSpecFromDoc, runSimHeadless } from "../src/sim.js";
import { materializeDoc } from "../src/materialize.js";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { deserializeDocument } from "@commandagi/3d-core/io";
import { observeRebuild } from "@commandagi/app-3d-design/ui/model/observe";
import { runPayloadParity } from "./payload-parity.js";
import { runThinRoundtrip } from "./thin-roundtrip.js";
import { runKernelOps } from "./kernel-ops-check.js";
import { runSplineBrepCheck } from "./spline-brep-check.js";
import { runExactCurves } from "./exact-curves-check.js";
import { runDressupOps } from "./dressup-ops-check.js";
import { runConformalConductor } from "./conformal-conductor-check.js";
import { getKernel } from "../src/kernel.js";
import { clearRepresentationResolvers } from "@commandagi/document/stage/representation-resolver";

function boxThreeD(): string {
  let doc = newDocument("SelfcheckBox");
  doc = addFeature(doc, {
    id: "b1",
    name: "Box",
    type: "box",
    center: [0, 0, 0],
    size: [20, 30, 12],
    operation: "new",
  } as any);
  return serializeDocument(doc);
}

function twoBoxesThreeD(): string {
  let doc = newDocument("SelfcheckTwo");
  doc = addFeature(doc, {
    id: "b1",
    name: "Base",
    type: "box",
    center: [0, 0, 0],
    size: [40, 40, 6],
    operation: "new",
  } as any);
  doc = addFeature(doc, {
    id: "b2",
    name: "Boss",
    type: "cylinder",
    center: [0, 0, 6],
    axis: [0, 0, 1],
    radius: 8,
    height: 14,
    operation: "add",
  } as any);
  return serializeDocument(doc);
}

const cases: [string, string][] = [
  ["box", boxThreeD()],
  ["box+cylinder", twoBoxesThreeD()],
];

let failed = false;
for (const [name, dx] of cases) {
  try {
    const out = await evalThreeD(dx);
    const okMagic = out.glb.readUInt32LE(0) === 0x46546c67;
    const ok = okMagic && out.bodies > 0 && out.meshTris > 0;
    console.log(
      `[${ok ? "PASS" : "FAIL"}] ${name}: bodies=${out.bodies} tris=${out.meshTris} glb=${out.glb.length}B ` +
        `bbox=${JSON.stringify(out.measure.boundingBox?.size)} vol=${out.measure.volume?.toFixed(1)} errors=${JSON.stringify(out.errors)}`,
    );
    writeFileSync(`/tmp/3d-design-eval-${name.replace(/\W+/g, "_")}.glb`, out.glb);
    if (!ok) failed = true;
  } catch (e) {
    console.error(`[FAIL] ${name}:`, e);
    failed = true;
  }
}

// ── Headless SIM compilation ───────────────────────────────────────────────────────────────────────
// The claim under test is the one that matters: a design and a simulation are the SAME document with a
// different set of solver families live. So compile one doc at two phases and assert the difference is
// exactly that — Assembly (constraint) live while editing, Collision (rigid) additionally live at
// simulation — and that real tessellated geometry reached the spec both times.
const simCases: [string, string][] = [
  ["sim:box", boxThreeD()],
  ["sim:box+cylinder", twoBoxesThreeD()],
];
for (const [name, dx] of simCases) {
  try {
    const sim = await simSpecFromDoc(dx, "simulation");
    const edit = await simSpecFromDoc(dx, "edit");
    const simEnabled = sim.enabled as string[];
    const editEnabled = edit.enabled as string[];
    // The first design body (the floor is the scene's first body): its hull points, or a concave body's convex pieces'
    // points, are the tessellated geometry.
    const body0 = (sim.spec.bodies as { id: string; shape: { points?: number[][]; pieces?: number[][][] } }[]).find((b) => b.id !== "ground");
    const verts = body0?.shape.points?.length ?? body0?.shape.pieces?.reduce((n, p) => n + p.length, 0) ?? 0;

    const hasGeometry = verts > 0;
    const simRuns = simEnabled.includes("rigid") && simEnabled.includes("constraint");
    // Edit-time must NOT run Collision — if it did, "design" and "simulation" would be the same phase
    // and the whole activation ladder would be decorative.
    const editIsDesignTime = editEnabled.includes("constraint") && !editEnabled.includes("rigid");
    const ok = sim.bodies > 0 && hasGeometry && simRuns && editIsDesignTime;

    console.log(
      `[${ok ? "PASS" : "FAIL"}] ${name}: bodies=${sim.bodies} verts=${verts} ` +
        `sim=[${simEnabled.join(",")}] edit=[${editEnabled.join(",")}]`,
    );
    if (!ok) failed = true;
  } catch (e) {
    console.error(`[FAIL] ${name}:`, e);
    failed = true;
  }
}

// ── Headless BATCH simulation: assert physics actually ran, AND that the phase gates it ───────────
//
// The earlier sim case compares the COMPILER's `enabled` lists, which differ by phase. That passed while
// the property it stood for was false: SimWorld stepped Rapier regardless, so a body fell identically at
// `edit` and `simulation` and the activation ladder was decorative at runtime. Assert the real thing —
// the world's OUTPUT — with a control that must not move.
function fallingBoxThreeD(): string {
  let doc = newDocument("SelfcheckFall");
  doc = addFeature(doc, {
    id: "b1",
    name: "Box",
    type: "box",
    center: [0, 0, 500],
    size: [20, 30, 12],
    operation: "new",
  } as any);
  (doc as any).dynamics = { gravity: [0, 0, -9.81], ground: { enabled: true, z: 0 } };
  return serializeDocument(doc);
}
try {
  const dx = fallingBoxThreeD();
  const sim = await runSimHeadless(dx, "simulation", 0.4);
  const edit = await runSimHeadless(dx, "edit", 0.4);
  const dz = (r: typeof sim.rigid) => Object.values(r).reduce((m, b) => Math.min(m, b.dp[2]), 0);

  // ~0.4s of free fall is ~780mm; require a decisive drop rather than a threshold that noise could clear.
  const fell = dz(sim.rigid) < -100;
  // CONTROL — must fail if the gate regresses: at `edit` the ladder leaves Collision off, so the body
  // must NOT integrate. This is the assertion that caught the runtime gap in the first place.
  const heldAtEdit = Math.abs(dz(edit.rigid)) < 1;
  const ok = sim.steps > 0 && fell && heldAtEdit;

  console.log(
    `[${ok ? "PASS" : "FAIL"}] sim:run steps=${sim.steps} dz(simulation)=${dz(sim.rigid).toFixed(1)}mm ` +
      `dz(edit)=${dz(edit.rigid).toFixed(1)}mm (control: must be ~0)`,
  );
  if (!ok) failed = true;
} catch (e) {
  console.error("[FAIL] sim:run:", e);
  failed = true;
}

// ── materialize: the stage plan decides what becomes bytes, and this tier is the one that can ──────
//
// Guarded here rather than in a unit test because the thing being checked is that the REAL OCCT kernel
// answers a `tessellate` marker inside a real image. A mocked transform would prove the plumbing and
// nothing about whether this container can do the work it exists to do.
try {
  const out = await materializeDoc(boxThreeD());
  const m = out.members[0];
  const ok =
    out.failures.length === 0 &&
    out.members.length === 1 &&
    m?.kind === "mesh" &&
    m?.via === "tessellate" &&
    (m?.triangles ?? 0) >= 12 &&
    out.glb.length > 100;
  console.log(
    `[${ok ? "PASS" : "FAIL"}] materialize:brep→mesh members=${out.members.length} ` +
      `via=${m?.via} tris=${m?.triangles} failures=${out.failures.length}`,
  );
  if (!ok) failed = true;
} catch (e) {
  console.error("[FAIL] materialize:", e);
  failed = true;
}

// CONTROL 1 — a document that is ALREADY meshes must derive nothing. This is what makes "a mesh-only
// document costs no tessellation" a measured claim rather than a comment, and it is the same set the
// browser fast-paths past the kernel for.
try {
  let meshDoc = newDocument("SelfcheckMeshOnly");
  meshDoc = addFeature(meshDoc, {
    id: "m1",
    name: "Imported",
    type: "meshBody",
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
  } as any);
  const out = await materializeDoc(serializeDocument(meshDoc));
  const derived = out.members.filter((x) => x.via);
  const ok = derived.length === 0 && out.failures.length === 0;
  console.log(
    `[${ok ? "PASS" : "FAIL"}] materialize:reuse derived=${derived.length} (must be 0) ` +
      `failures=${out.failures.length}`,
  );
  if (!ok) failed = true;
} catch (e) {
  console.error("[FAIL] materialize:reuse:", e);
  failed = true;
}

// CONTROL 2 — MUST FAIL IF THE GATE REGRESSES. With no transform registered (the browser's state), a
// routed derivation must be a NAMED failure rather than a silently missing body. A body that renders as
// absent is indistinguishable from one that was never there, which is the confusion the whole
// loud-failure rule exists to remove. Runs LAST: it clears the module-global registry.
try {
  clearRepresentationResolvers();
  const out = await materializeDoc(boxThreeD());
  const f = out.failures[0];
  const ok =
    out.failures.length === 1 &&
    f?.reason === "no-transform" &&
    f?.memberId === "b1" &&
    /brep → mesh/.test(f?.detail ?? "");
  console.log(
    `[${ok ? "PASS" : "FAIL"}] materialize:no-transform (control) reason=${f?.reason} member=${f?.memberId}`,
  );
  if (!ok) failed = true;
} catch (e) {
  console.error("[FAIL] materialize:no-transform:", e);
  failed = true;
}

// ── observe: can a client answer the editor's questions with NO kernel? ─────────────────────────────
//
// The whole thin-client argument rests on this being true, so it is checked against the real kernel
// rather than argued. Every assertion names the editor call site that would break: `topology.ts`
// resolving a face, the viewport building its wireframe, `measure.ts` reporting an exact volume.
try {
  const kernel = await getKernel();
  const result = rebuild(deserializeDocument(twoBoxesThreeD()), kernel as never);
  const obs = observeRebuild(result, "selfcheck", "sha-selfcheck");
  const b = obs.bodies[0];
  const bytes = JSON.stringify(obs).length;
  const circles = (b?.edges ?? []).filter((e) => e.type === "circle" || e.type === "arc");
  const ok =
    obs.bodies.length === 1 &&
    (b?.faces.length ?? 0) > 0 &&
    (b?.edges.length ?? 0) > 0 &&
    (b?.vertices.length ?? 0) > 0 &&
    (b?.mass.volume ?? 0) > 0 &&
    (b?.mass.surfaceArea ?? 0) > 0 &&
    // Every face usable for a gizmo / an assembly mate.
    (b?.faces ?? []).every((f) => f.center && f.normal && typeof f.area === "number") &&
    // The hottest kernel query in the editor: the viewport samples every edge on EVERY rebuild.
    (b?.edges ?? []).every((e) => e.polyline.length >= 6) &&
    // Picking a face without the kernel needs the triangle span.
    (b?.faces ?? []).some((f) => f.triCount != null) &&
    // A circular edge must carry centre/radius — re-deriving them from a polyline is lossy.
    circles.length > 0 &&
    circles.every((e) => typeof e.radius === "number");
  console.log(
    `[${ok ? "PASS" : "FAIL"}] observe: faces=${b?.faces.length} edges=${b?.edges.length} ` +
      `verts=${b?.vertices.length} vol=${b?.mass.volume.toFixed(1)} payload=${bytes}B`,
  );
  if (!ok) failed = true;
} catch (e) {
  console.error("[FAIL] observe:", e);
  failed = true;
}

// ── parity: does a payload-backed OccApi answer the SAME as the kernel it replaces? ────────────────
//
// THE claim the whole thin client rests on, gated on the image rather than argued in a comment. Every
// face centre and normal, every edge midpoint/length/polyline, every vertex, and the exact volume are
// compared VALUE BY VALUE against the real kernel in the same process — a check that only asserted
// "returns a number" would pass while returning the wrong number.
try {
  const parity = await runPayloadParity(false);
  console.log(`[${parity.ok ? "PASS" : "FAIL"}] payload-parity ${parity.summary}`);
  if (!parity.ok) failed = true;
} catch (e) {
  console.error("[FAIL] payload-parity:", e);
  failed = true;
}

// ── the round trip: server observes → a client with NO kernel rebuilds the same document ──────────
//
// The end-to-end form of the claim. `payload-parity` proves the API answers alike; this proves the
// DOCUMENT comes out the same: same bodies, byte-identical triangles, `faceGroups` intact (a GLB would
// have lost them, and face picking with them), and the kernel-free features still built locally.
try {
  const trip = await runThinRoundtrip(false);
  console.log(`[${trip.ok ? "PASS" : "FAIL"}] thin-roundtrip ${trip.summary}`);
  if (!trip.ok) failed = true;
} catch (e) {
  console.error("[FAIL] thin-roundtrip:", e);
  failed = true;
}

// ── the named kernel operations ────────────────────────────────────────────────────────────────────
//
// Every refusal `payloadOcc` throws NAMES one of these routes. An untested route means a developer who
// hits a refusal is sent somewhere that does not work, which is worse than the refusal on its own — so
// they are gated together with the thing that points at them.
try {
  const ops = await runKernelOps(false);
  console.log(`[${ops.ok ? "PASS" : "FAIL"}] kernel-ops ${ops.summary}`);
  if (!ops.ok) failed = true;
} catch (e) {
  console.error("[FAIL] kernel-ops:", e);
  failed = true;
}

// ── a sketch spline must be a CURVE in the b-rep ───────────────────────────────────────────────────
//
// Gated here rather than unit-tested because a fake kernel cannot decide it: it would record that
// `makeBSplineEdge` was called while the fit failed, the wire failed to close, or the face failed to
// build — all three real failure modes of GeomAPI_PointsToBSpline. The bound is a topology count
// (3 faces vs the chord path's measured 194), so a regression is orders of magnitude from passing.
try {
  const spline = await runSplineBrepCheck(false);
  console.log(`[${spline.ok ? "PASS" : "FAIL"}] spline-brep ${spline.summary}`);
  if (!spline.ok) failed = true;
} catch (e) {
  console.error("[FAIL] spline-brep:", e);
  failed = true;
}

// ── conics and NURBS must reach the b-rep EXACTLY ──────────────────────────────────────────────────
//
// Same reason as above, one level up: an ellipse and a rational NURBS are the two things a sketch can
// hold that a polyline cannot express, and whether they survived is decidable only against a real
// kernel. The bounds are closed-form — pi*a*b*h for an extruded ellipse, 2*pi*r for the arc length of
// a rational-quadratic circle — so nothing here is measured against this code's own output.
try {
  const curves = await runExactCurves(false);
  console.log(`[${curves.ok ? "PASS" : "FAIL"}] exact-curves ${curves.summary}`);
  if (!curves.ok) failed = true;
} catch (e) {
  console.error("[FAIL] exact-curves:", e);
  failed = true;
}

// ── the dress-up operations must actually run ──────────────────────────────────────────────────────
//
// shell, draft, split, offsetShape and thicken were ALL dead — wrong constructor variant, a class that
// is not bound in this OCCT build, and in thicken's case a construction that could not produce a
// solid at all. None of it was visible because `rebuild` records a per-feature error and carries on,
// and no shipped 3D document used any of them. Every assertion is a closed form: "IsDone() was true" would
// have passed for a shell that GREW the part by 26%, which is what its inverted sign did.
try {
  const dress = await runDressupOps(false);
  console.log(`[${dress.ok ? "PASS" : "FAIL"}] dressup-ops ${dress.summary}`);
  if (!dress.ok) failed = true;
} catch (e) {
  console.error("[FAIL] dressup-ops:", e);
  failed = true;
}

// W6 — A CONDUCTOR CROSSING PLANE → BEVEL → PLANE IS ONE BODY. The clause W5 deferred, against a
// closed form: the bend allowance times width times thickness, with the fillets' copper carrying the
// annular-sector correction a flat body would miss. A fake kernel can prove the CALLS; only this can
// prove the SOLID.
try {
  const conformal = await runConformalConductor(false);
  console.log(`[${conformal.ok ? "PASS" : "FAIL"}] conformal-conductor ${conformal.summary}`);
  if (!conformal.ok) failed = true;
} catch (e) {
  console.error("[FAIL] conformal-conductor:", e);
  failed = true;
}

process.exit(failed ? 1 : 0);
