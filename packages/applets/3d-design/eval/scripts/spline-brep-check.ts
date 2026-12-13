// A SKETCH SPLINE MUST BECOME A CURVE IN THE B-REP, NOT A CHAIN OF CHORDS.
//
// Checked against the REAL kernel, because that is the only place the claim is decidable: a fake OccApi
// would happily record "makeBSplineEdge was called" while the curve failed to fit, the wire failed to
// close, or the face failed to build — and all three are real failure modes of `GeomAPI_PointsToBSpline`
// that a unit test cannot see.
//
// The bar is a TOPOLOGY count, not a tolerance. Accuracy was never the problem: the old path
// tessellated at 16 segments per span, so its volume was already within a tenth of a percent. What was
// wrong was that a closed spline profile produced a solid with 194 FACES and 1152 EDGES — the b-rep
// carried no curve at all, so a fillet on that wall followed the facets, an offset multiplied them, and
// a STEP export shipped them to whoever opened the file. The same profile is now 3 faces and 6 edges.
//
// It also fails if `makeBSplineEdge` regresses to its historical state: for its entire existence the
// only B-spline constructor in the kernel threw
// `BindingError: Expected null or instance of Handle_Geom_Curve, got an instance of
// Handle_Geom_BSplineCurve` — embind does not implicitly upcast a handle — and had no callers, so
// nothing ever observed it.
import { newDocument, addFeature, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { getKernel } from "../src/kernel.js";

/** A closed sketch spline through `n` points on a circle of radius `r`, extruded `h`. */
function splineCylinderDoc(r: number, n: number, h: number) {
  const sketch = emptySketch();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const id = `p${i}`;
    sketch.points[id] = { id, x: Math.cos(a) * r, y: Math.sin(a) * r };
    sketch.pointOrder.push(id);
    ids.push(id);
  }
  sketch.segments["s0"] = { id: "s0", type: "spline", points: ids, closed: true } as never;
  sketch.segmentOrder.push("s0");

  let doc = newDocument("SplineBrep");
  doc = addFeature(doc, {
    id: "f_sketch",
    name: "Sketch1",
    type: "sketch",
    plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
    sketch,
  } as never);
  doc = addFeature(doc, {
    id: "f_ext",
    name: "Extrude1",
    type: "extrude",
    profile: { sketch: "f_sketch" },
    distance: h,
    operation: "new",
  } as never);
  return doc;
}

export async function runSplineBrepCheck(
  verbose = true,
): Promise<{ ok: boolean; summary: string }> {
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

  const kernel = await getKernel();
  const R = 20;
  const H = 10;
  const doc = splineCylinderDoc(R, 12, H);
  const r = rebuild(doc, kernel as never);

  say("--- a closed sketch spline, extruded ---");
  check(
    "the rebuild reported no error",
    Object.keys(r.errors).length === 0,
    JSON.stringify(r.errors),
  );
  check("it produced a body", r.bodies.length === 1, `${r.bodies.length} bodies`);
  if (r.bodies.length !== 1) return { ok: false, summary: "spline profile produced no solid" };

  const shape = r.bodies[0]!.shape;
  const faces = r.occ.getFaces(shape);
  const edges = r.occ.getEdges(shape);
  const edgeTypes = edges.map((e) => r.occ.getEdgeType(e));
  say(`  faces=${faces.length} edges=${edges.length} volume=${r.occ.getVolume(shape).toFixed(4)}`);
  say(`  edge types: ${JSON.stringify(edgeTypes)}`);

  // THE CLAIM. A chord chain would be ~194 faces / 1152 edges for this exact profile (measured), so a
  // regression is three orders of magnitude away from this bound rather than a near miss.
  check(
    "the solid has a handful of faces, not one per tessellation step",
    faces.length <= 8,
    `${faces.length}`,
  );
  check("and a handful of edges", edges.length <= 24, `${edges.length}`);
  check(
    "the b-rep carries an actual spline curve",
    edgeTypes.some((t) => t === "spline"),
    JSON.stringify(edgeTypes),
  );
  // MUST-FAIL CONTROL: no chord chain hiding inside. A tessellated profile is all `line` edges; the
  // only lines here are the two cap seams a closed spline is split at.
  check(
    "and is not secretly a chord chain",
    edgeTypes.filter((t) => t === "line").length <= 4,
    `${edgeTypes.filter((t) => t === "line").length} line edges`,
  );

  // Sanity, not the point: the volume must sit between the inscribed 12-gon prism and the true
  // cylinder. Outside that bracket means the curve is not following the control points at all.
  const vol = r.occ.getVolume(shape);
  const gon = 0.5 * 12 * R * R * Math.sin((2 * Math.PI) / 12) * H;
  const cyl = Math.PI * R * R * H;
  check(
    "volume sits between the inscribed polygon and the true circle",
    vol > gon && vol < cyl * 1.01,
    `${vol.toFixed(2)} not in (${gon.toFixed(2)}, ${cyl.toFixed(2)})`,
  );

  const summary = failed
    ? "spline b-rep check FAILED"
    : `spline b-rep OK — ${faces.length} faces / ${edges.length} edges (chord path measured 194 / 1152)`;
  say(`  ${summary}`);
  return { ok: !failed, summary };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const out = await runSplineBrepCheck(true);
  console.log(out.summary);
  process.exit(out.ok ? 0 : 1);
}
