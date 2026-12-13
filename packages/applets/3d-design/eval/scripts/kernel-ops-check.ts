// THE NAMED KERNEL OPERATIONS, against the real kernel.
//
// These are the calls `payloadOcc` refuses. Each refusal names one of these routes, so an untested
// route means a developer is sent somewhere that does not work — which is worse than the refusal alone.
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { exportDocument, measure, drawingView, tessellateAt } from "../src/kernel-ops.js";

export async function runKernelOps(verbose = true): Promise<{ ok: boolean; summary: string }> {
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

  let doc = newDocument("Ops");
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
  const docText = serializeDocument(doc);

  // ── /export — the one place a mesh is categorically not a substitute ─────────────────────────
  const step = (await exportDocument({ docText, format: "step" })).content;
  check("STEP is non-trivial", step.length > 500, `${step.length} chars`);
  check("STEP is really STEP", step.startsWith("ISO-10303-21"), step.slice(0, 20));
  check(
    "STEP carries analytic surfaces, not triangles",
    /CYLINDRICAL_SURFACE|B_SPLINE|PLANE/.test(step),
    "no surface entities found — this would be a tessellation wearing a STEP header",
  );
  say(`  /export step: ${step.length} chars, ISO-10303-21`);

  const iges = (await exportDocument({ docText, format: "iges" })).content;
  check("IGES is non-trivial", iges.length > 200, `${iges.length} chars`);
  say(`  /export iges: ${iges.length} chars`);

  // ── /measure — what the payload refuses rather than approximates ─────────────────────────────
  // Both on one build.
  const [dist, closest] = (
    await measure({
      docText,
      measures: [
        { quantity: "distance", a: { body: "b1", kind: "face", index: 0 }, b: { body: "b1", kind: "face", index: 1 } },
        { quantity: "closest", a: { body: "b1", kind: "vertex", index: 0 }, b: { body: "b1", kind: "vertex", index: 1 } },
      ],
    })
  ).results as [{ value?: number }, { points?: { a: number[]; b: number[] } }];
  check(
    "face-to-face distance is a number",
    typeof dist.value === "number" && dist.value >= 0,
    `${dist.value}`,
  );
  check("closest points come back as two points", !!closest.points?.a && !!closest.points?.b);
  say(
    `  /measure distance=${dist.value?.toFixed(3)} closest=${JSON.stringify(closest.points?.a?.map((n) => +n.toFixed(2)))}`,
  );

  // An out-of-range index must be a NAMED error mentioning the digest, not a silent wrong entity: it
  // means the document changed since the observation the index came from.
  let stale: unknown = null;
  try {
    await measure({ docText, measures: [{ quantity: "radius", a: { body: "b1", kind: "edge", index: 9999 } }] });
  } catch (e) {
    stale = e;
  }
  check(
    "a stale entity index is a named error",
    stale instanceof Error && /out of range/.test((stale as Error).message),
  );
  check(
    "…and it names the likely cause",
    stale instanceof Error && /digest/.test((stale as Error).message),
    String((stale as Error)?.message).slice(0, 120),
  );

  // A body that does not exist, likewise.
  let noBody: unknown = null;
  try {
    await measure({ docText, measures: [{ quantity: "radius", a: { body: "body_99", kind: "body" } }] });
  } catch (e) {
    noBody = e;
  }
  check(
    "an unknown body is a named error",
    noBody instanceof Error && /no such body/.test((noBody as Error).message),
  );

  // ── /drawing — HLR needs exact surfaces ──────────────────────────────────────────────────────
  const view = (await drawingView({ docText })) as {
    edges?: unknown[];
    visible?: unknown[];
  } | null;
  check("a drawing view came back", !!view, "null projection");
  say(`  /drawing keys: ${view ? Object.keys(view).join(",") : "none"}`);
  check("a drawing of the named bodies is the same view", JSON.stringify(await drawingView({ docText, bodies: ["b1"] })) === JSON.stringify(view));
  let noneDrawn: unknown = null;
  try {
    await drawingView({ docText, bodies: ["body_99"] });
  } catch (e) {
    noneDrawn = e;
  }
  check("a drawing of no body is a named error", noneDrawn instanceof Error && /no bodies matched/.test((noneDrawn as Error).message));

  // ── /tessellate — a DIFFERENT mesh from the one the client already holds ─────────────────────
  const coarse = await tessellateAt({ docText, deflection: 1.0 });
  const fine = await tessellateAt({ docText, deflection: 0.02 });
  check(
    "tessellation responds to deflection",
    (fine[0]?.triangles ?? 0) > (coarse[0]?.triangles ?? 0),
    `coarse=${coarse[0]?.triangles} fine=${fine[0]?.triangles}`,
  );
  say(`  /tessellate coarse=${coarse[0]?.triangles} fine=${fine[0]?.triangles} triangles`);

  return {
    ok: !failed,
    summary: `step=${step.length}B iges=${iges.length}B tess=${coarse[0]?.triangles}/${fine[0]?.triangles}`,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = await runKernelOps(true);
  console.log(
    out.ok ? "\nPASS — every route a payload refusal points at actually works." : "\nFAILED",
  );
  process.exit(out.ok ? 0 : 1);
}
