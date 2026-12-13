// THE PARITY PROOF. Does an OccApi backed by an observation payload answer the SAME as the real OCCT
// kernel it replaces?
//
// This is the only evidence that matters for taking OpenCASCADE out of the browser. Everything else —
// the payload size, the route, the pool — is plumbing around this claim. So it is checked against the
// real kernel, on a real fused solid, method by method, comparing values rather than shapes of values.
//
// A test that asserted the payload API "returns a number" would pass while returning the wrong number.
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { serializeDocument, deserializeDocument } from "@commandagi/3d-core/io";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { observeRebuild } from "@commandagi/app-3d-design/ui/model/observe";
import {
  payloadKernel,
  KernelOnlyOperationError,
  PAYLOAD_ANSWERED_OPS,
} from "@commandagi/app-3d-design/ui/kernel/occ/payload";
import { getKernel } from "../src/kernel.js";

const EPS = 1e-6;

/**
 * Run the parity proof. Exported so `selfcheck` gates the IMAGE on it — this claim is the whole
 * argument for the thin client, so it must fail a release, not merely fail on a developer's machine.
 */
export async function runPayloadParity(verbose = true): Promise<{ ok: boolean; summary: string }> {
  let failed = false;
  const say = (m: string) => {
    if (verbose) console.log(m);
  };
  const check = (name: string, ok: boolean, detail = "") => {
    if (!ok) {
      failed = true;
      console.error(`  [FAIL] ${name} ${detail}`);
    }
  };
  const near = (a: number, b: number, eps = EPS) =>
    Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
  const nearV = (a: number[], b: number[], eps = EPS) =>
    a.length === b.length && a.every((x, i) => near(x, b[i]!, eps));

  let doc = newDocument("Parity");
  doc = addFeature(doc, {
    id: "b1",
    name: "Base",
    type: "box",
    center: [0, 0, 0],
    size: [40, 40, 6],
    operation: "new",
  } as any);
  doc = addFeature(doc, {
    id: "c1",
    name: "Boss",
    type: "cylinder",
    center: [0, 0, 6],
    axis: [0, 0, 1],
    radius: 8,
    height: 14,
    operation: "add",
  } as any);

  const kernel = await getKernel();
  const result = rebuild(deserializeDocument(serializeDocument(doc)), kernel as any);
  const obs = observeRebuild(result, "d1", "sha");
  const real = result.occ;
  const { occ: fake, bodyHandles } = payloadKernel(obs);

  const realShape = result.meshes[0]!.shape;
  const fakeShape = bodyHandles[0]!;

  say("--- topology counts ---");
  const rf = real.getFaces(realShape),
    ff = fake.getFaces(fakeShape);
  const re = real.getEdges(realShape),
    fe = fake.getEdges(fakeShape);
  const rv = real.getVertices(realShape),
    fv = fake.getVertices(fakeShape);
  say(
    `faces ${rf.length}/${ff.length}  edges ${re.length}/${fe.length}  verts ${rv.length}/${fv.length}`,
  );
  check("face count", rf.length === ff.length, `${rf.length} vs ${ff.length}`);
  check("edge count", re.length === fe.length, `${re.length} vs ${fe.length}`);
  check("vertex count", rv.length === fv.length, `${rv.length} vs ${fv.length}`);

  say("--- per-face parity (center / normal / area / type) ---");
  for (let i = 0; i < rf.length; i++) {
    check(`face[${i}].center`, nearV(real.faceCenter(rf[i]!), fake.faceCenter(ff[i]!)));
    check(`face[${i}].normal`, nearV(real.faceNormal(rf[i]!), fake.faceNormal(ff[i]!)));
    check(`face[${i}].area`, near(real.faceArea(rf[i]!), fake.faceArea(ff[i]!)));
    check(`face[${i}].type`, String(real.getFaceType(rf[i]!)) === String(fake.getFaceType(ff[i]!)));
  }
  say("--- per-edge parity (midpoint / length / type) ---");
  for (let i = 0; i < re.length; i++) {
    check(`edge[${i}].midpoint`, nearV(real.edgeMidpoint(re[i]!), fake.edgeMidpoint(fe[i]!)));
    check(`edge[${i}].length`, near(real.edgeLength(re[i]!), fake.edgeLength(fe[i]!)));
    check(`edge[${i}].type`, String(real.getEdgeType(re[i]!)) === String(fake.getEdgeType(fe[i]!)));
  }
  say("--- per-vertex parity (position) ---");
  for (let i = 0; i < rv.length; i++) {
    check(`vertex[${i}]`, nearV(real.vertexPosition(rv[i]!), fake.vertexPosition(fv[i]!)));
  }
  say("--- integral properties ---");
  check("volume", near(real.getVolume(realShape), fake.getVolume(fakeShape)));
  check("surfaceArea", near(real.getSurfaceArea(realShape), fake.getSurfaceArea(fakeShape)));
  check("centerOfMass", nearV(real.getCenterOfMass(realShape), fake.getCenterOfMass(fakeShape)));
  const rb = real.getBoundingBox(realShape),
    fb = fake.getBoundingBox(fakeShape);
  check("bbox.min", nearV(rb.min, fb.min));
  check("bbox.max", nearV(rb.max, fb.max));
  say(`vol ${real.getVolume(realShape).toFixed(4)} / ${fake.getVolume(fakeShape).toFixed(4)}`);

  // ── ABSOLUTE correctness, not agreement ────────────────────────────────────────────────────────
  // Everything above compares the payload to the kernel. That is exactly the check that CANNOT catch a
  // kernel bug: both sides read the same number, so a wrong one passes parity unchanged. These assert
  // the CLOSED FORM for this specific part — a 40x40x6 box plus a coaxial r8 x h14 boss, disjoint (the
  // box top is z=3, the boss base is z=6) — which is not derived from this code.
  //
  // This block exists because `getCenterOfMass` dispatched on `ShapeType()` and sent every COMPOUND
  // (which is what a fuse of two disjoint solids IS) to LinearProperties — the centroid of the EDGES.
  // Parity passed the whole time.
  say("--- mass properties vs CLOSED FORM (not vs ourselves) ---");
  const vBox = 40 * 40 * 6;
  const vCyl = Math.PI * 8 * 8 * 14;
  const expVolume = vBox + vCyl;
  const expCentroidZ = (vBox * 0 + vCyl * 13) / expVolume;
  const com = real.getCenterOfMass(realShape);
  check(
    "volume == closed form",
    near(real.getVolume(realShape), expVolume, 1e-9),
    `${real.getVolume(realShape)} vs ${expVolume}`,
  );
  // The part is symmetric about the Z axis, so the centroid must lie ON it. An edge-derived centroid
  // cannot: a cylinder's SEAM edge has no mirror, so it drags x off-axis. This is the loud assertion.
  check("centroid lies on the axis of symmetry (x)", Math.abs(com[0]!) < 1e-9, `x=${com[0]}`);
  check("centroid lies on the axis of symmetry (y)", Math.abs(com[1]!) < 1e-9, `y=${com[1]}`);
  check("centroid z == closed form", near(com[2]!, expCentroidZ, 1e-9), `${com[2]} vs ${expCentroidZ}`);
  check(
    "surfaceArea == closed form",
    near(
      real.getSurfaceArea(realShape),
      2 * (40 * 40) + 4 * (40 * 6) + 2 * Math.PI * 8 * 14 + 2 * Math.PI * 8 * 8,
      1e-9,
    ),
  );
  say(
    `  vol ${real.getVolume(realShape).toFixed(6)} (exp ${expVolume.toFixed(6)})  ` +
      `com [${com.map((n) => n.toFixed(6)).join(", ")}] (exp [0, 0, ${expCentroidZ.toFixed(6)}])`,
  );

  say("--- discretizeEdge: the viewport's hottest query ---");
  // The sampled polyline must MATCH, not merely exist: it is what the wireframe is drawn from.
  for (let i = 0; i < re.length; i++) {
    const a = real.discretizeEdge(re[i]!, 48),
      b = fake.discretizeEdge(fe[i]!, 48);
    check(
      `edge[${i}] polyline endpoints`,
      nearV(a[0]!, b[0]!, 1e-5) && nearV(a[a.length - 1]!, b[b.length - 1]!, 1e-5),
      `${JSON.stringify(a[0])} vs ${JSON.stringify(b[0])}`,
    );
  }
  // A requested segment count must be HONOURED, not silently upgraded — a toolpath planned for 8 moves
  // that gets 48 is six times the moves it budgeted.
  const eight = fake.discretizeEdge(
    fe.find((h) => String(fake.getEdgeType(h)) !== "line") ?? fe[0]!,
    8,
  );
  check(
    "discretizeEdge honours `segments`",
    eight.length === 9,
    `got ${eight.length} points for 8 segments`,
  );

  // SUB-SHAPE QUERIES. The real kernel's explorer walks whatever shape it is handed, so
  // `getEdges(faceHandle)` is that FACE'S boundary, not the body's. Answering the body's would produce
  // plausible-looking g-code for the wrong outline — `cutFaceGcode` builds a toolpath from exactly this
  // call. The first version of `payloadOcc` did answer the body's, and this block is why that is known.
  say("--- sub-shape queries: getEdges(face) is the FACE'S edges ---");
  for (let i = 0; i < rf.length; i++) {
    const realFaceEdges = real.getEdges(rf[i]!);
    const fakeFaceEdges = fake.getEdges(ff[i]!);
    check(
      `face[${i}] edge count`,
      realFaceEdges.length === fakeFaceEdges.length,
      `${realFaceEdges.length} vs ${fakeFaceEdges.length}`,
    );
    // Compared by GEOMETRY, not by handle: handles are per-explorer and never comparable.
    const key = (o: typeof real, h: number) =>
      `${o.edgeMidpoint(h).map((n) => n.toFixed(4))}|${o.edgeLength(h).toFixed(4)}`;
    const a = realFaceEdges.map((h) => key(real, h)).sort();
    const b = fakeFaceEdges.map((h) => key(fake, h)).sort();
    check(`face[${i}] edges match by geometry`, JSON.stringify(a) === JSON.stringify(b));
    // …and it must be a strict SUBSET of the body's edges, or "the face's edges" means nothing.
    check(
      `face[${i}] is a subset of the body`,
      fakeFaceEdges.length > 0 && fakeFaceEdges.length < fe.length,
      `${fakeFaceEdges.length} of ${fe.length}`,
    );
  }
  for (let i = 0; i < rf.length; i++) {
    check(
      `face[${i}] vertex count`,
      real.getVertices(rf[i]!).length === fake.getVertices(ff[i]!).length,
    );
  }
  for (let i = 0; i < re.length; i++) {
    check(
      `edge[${i}] vertex count`,
      real.getVertices(re[i]!).length === fake.getVertices(fe[i]!).length,
    );
  }

  say("--- circular edges keep centre + radius ---");
  const circles = fe.filter((h) => ["circle", "arc"].includes(String(fake.getEdgeType(h))));
  check("has circular edges", circles.length > 0);
  for (const h of circles) {
    const g = fake.getEdgeGeometryData(h) as any;
    check("circle radius present", typeof g.radius === "number");
    check("circle radius ~8", near(g.radius, 8, 1e-3), `got ${g.radius}`);
  }

  say("--- the constructive half REFUSES, loudly and by name ---");
  const REFUSED: [string, unknown[]][] = [
    [
      "makeBox",
      [
        [0, 0, 0],
        [1, 1, 1],
      ],
    ],
    ["extrude", [1, [0, 0, 1], 1]],
    ["fuse", [1, 2]],
    ["exportSTEP", [1]],
    ["mesh", [1, 0.1]],
    ["projectTo2D", [1]],
  ];
  for (const [op, args] of REFUSED) {
    let threw: unknown = null;
    try {
      (fake as any)[op](...args);
    } catch (e) {
      threw = e;
    }
    check(`${op} throws`, threw instanceof KernelOnlyOperationError, `got ${threw}`);
    check(
      `${op} names a replacement`,
      /service|payload|rebuilt/i.test(String((threw as Error)?.message)),
    );
  }

  say("--- the interface is COMPLETE (nothing has to feature-detect) ---");
  for (const op of PAYLOAD_ANSWERED_OPS) {
    check(`${op} implemented`, typeof (fake as any)[op] === "function");
  }
  // A method that is neither answered nor refused would be `undefined` — a call site would crash with
  // "not a function" instead of a message saying what to do.
  for (const op of [
    "makeBox",
    "fuse",
    "fillet",
    "exportSTEP",
    "projectTo2D",
    "freeShape",
    "mesh",
    "getSolids",
  ]) {
    check(`${op} present as a refusal`, typeof (fake as any)[op] === "function");
  }

  return {
    ok: !failed,
    summary: `faces=${rf.length} edges=${re.length} verts=${rv.length} vol=${real.getVolume(realShape).toFixed(3)}`,
  };
}

// Direct run: `npx tsx scripts/payload-parity.ts`
if (import.meta.url === `file://${process.argv[1]}`) {
  const out = await runPayloadParity(true);
  console.log(
    out.ok
      ? "\nPASS — a payload-backed OccApi answers identically to the kernel, and refuses the rest by name."
      : "\nFAILED",
  );
  process.exit(out.ok ? 0 : 1);
}
