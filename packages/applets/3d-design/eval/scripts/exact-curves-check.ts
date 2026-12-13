// EXACT CURVES MUST SURVIVE THE WHOLE PIPELINE — sketch → solver → b-rep.
//
// Checked against the REAL kernel, because that is the only place any of these claims is decidable. A
// fake OccApi would happily record that `makeEllipseEdge` was called while the wire failed to close,
// the face failed to build, or OCCT aborted on a malformed knot vector — and every one of those is a
// real failure mode that a unit test over the model layer cannot see.
//
// The bar is a TOPOLOGY COUNT plus a CLOSED-FORM VOLUME, never a tolerance against this code's own
// output. An extruded ellipse of semi-axes a, b and height h has volume pi*a*b*h — a number from
// outside this repository — and it comes out of the kernel as 3 faces, not as a faceted approximation
// with sixty-five. The two together are what separate "the conic reached the b-rep" from "something
// roughly that shape did".
import { newDocument, addFeature, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { circleAsNurbs } from "@commandagi/app-3d-design/ui/model/sketch/nurbs";
import { focusFor } from "@commandagi/app-3d-design/ui/model/sketch/ellipse";
import { getKernel } from "../src/kernel.js";

type Sketch = ReturnType<typeof emptySketch>;

function addPoint(s: Sketch, id: string, x: number, y: number): string {
  s.points[id] = { id, x, y };
  s.pointOrder.push(id);
  return id;
}

function extrudeDoc(sketch: Sketch, height: number) {
  let doc = newDocument("ExactCurves");
  doc = addFeature(doc, {
    id: "f_sketch",
    type: "sketch",
    name: "Sketch",
    plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
    sketch,
  } as never);
  doc = addFeature(doc, {
    id: "f_extrude",
    type: "extrude",
    name: "Extrude",
    profile: { sketch: "f_sketch" },
    distance: height,
    operation: "new",
  } as never);
  return doc;
}

export async function runExactCurves(verbose = true): Promise<{ ok: boolean; summary: string }> {
  const say = (m: string) => {
    if (verbose) console.log(m);
  };
  let failed = false;
  const check = (name: string, ok: boolean, detail = "") => {
    if (ok) say(`  ok   ${name}`);
    else {
      failed = true;
      console.error(`  FAIL ${name} ${detail}`);
    }
  };
  const near = (a: number, b: number, rel = 1e-9) =>
    Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

  const kernel = await getKernel();
  const occ = kernel.occ;

  // ── 1. An ELLIPSE sketch entity becomes an exact conic in the b-rep ─────────────────────────────
  {
    const a = 20;
    const b = 10;
    const h = 5;
    const s = emptySketch();
    addPoint(s, "c", 0, 0);
    const f = focusFor([0, 0], a, b, 0);
    addPoint(s, "f", f[0], f[1]);
    s.segments["e0"] = {
      id: "e0",
      type: "ellipse",
      center: "c",
      focus: "f",
      minorRadius: b,
    } as never;
    s.segmentOrder.push("e0");

    const res = rebuild(extrudeDoc(s, h), kernel as never);
    if (res.bodies.length !== 1) {
      check("the ellipse profile produced a solid", false, JSON.stringify(res.errors));
      return { ok: false, summary: "ellipse profile produced no solid" };
    }
    const body = res.bodies[0]!.shape;
    const faces = occ.getFaces(body).length;
    const edges = occ.getEdges(body).length;
    const volume = occ.getVolume(body);
    say(`--- ellipse a=${a} b=${b} extruded ${h} ---`);
    say(`  faces=${faces} edges=${edges} volume=${volume.toFixed(6)}`);
    // 3 faces = one conic wall + two caps. A tessellated ellipse gives one face PER CHORD.
    check("ellipse extrudes to 3 faces", faces === 3, `got ${faces}`);
    check(
      "ellipse volume is pi*a*b*h",
      near(volume, Math.PI * a * b * h, 1e-9),
      `${volume} vs ${Math.PI * a * b * h}`,
    );
    const types = occ.getEdges(body).map((e) => occ.getEdgeType(e));
    check(
      "the wall edges are ellipses, not lines",
      types.filter((t) => t === "ellipse").length >= 2,
      JSON.stringify(types),
    );
  }

  // ── 1b. The SOLVER drives the conic ─────────────────────────────────────────────────────────────
  //
  // The case above proves the ellipse reaches the kernel; it does not prove PlaneGCS is holding it,
  // because an unconstrained solve leaves every point where it was found. So here the focus is placed
  // WRONG and a distance constraint is asked to move it. If `addEllipse2d` were a no-op — which is how
  // this layer fails, silently, having reported a constraint it did not push — the focus would stay
  // where it was put and the volume would come out at the seeded shape, not the constrained one.
  {
    const b = 10;
    const c = 15; // the constrained centre-to-focus distance
    const a = Math.sqrt(c * c + b * b);
    const h = 2;
    const sk = emptySketch();
    addPoint(sk, "c", 0, 0);
    addPoint(sk, "f", 3, 0); // deliberately not at distance c
    sk.segments["e0"] = {
      id: "e0",
      type: "ellipse",
      center: "c",
      focus: "f",
      minorRadius: b,
    } as never;
    sk.segmentOrder.push("e0");
    sk.constraints["k0"] = { id: "k0", kind: "distance", entities: ["c", "f"], value: c } as never;
    sk.constraintOrder.push("k0");

    const res = rebuild(extrudeDoc(sk, h), kernel as never);
    say(`--- a constrained ellipse (distance centre->focus = ${c}) ---`);
    if (res.bodies.length !== 1) {
      check("the constrained ellipse produced a solid", false, JSON.stringify(res.errors));
    } else {
      const volume = occ.getVolume(res.bodies[0]!.shape);
      const seeded = Math.PI * Math.sqrt(9 + b * b) * b * h;
      say(
        `  volume=${volume.toFixed(6)} constrained=${(Math.PI * a * b * h).toFixed(6)} seeded=${seeded.toFixed(6)}`,
      );
      check(
        "the solver moved the focus to satisfy the constraint",
        near(volume, Math.PI * a * b * h, 1e-6),
        `${volume} vs ${Math.PI * a * b * h}`,
      );
      check(
        "and it is NOT still the seeded shape",
        Math.abs(volume - seeded) > 1,
        `${volume} vs seeded ${seeded}`,
      );
    }
  }

  // ── 2. An ELLIPTICAL ARC closes a profile with a line, and stays a conic ────────────────────────
  {
    const a = 20;
    const b = 10;
    const s = emptySketch();
    addPoint(s, "c", 0, 0);
    const f = focusFor([0, 0], a, b, 0);
    addPoint(s, "f", f[0], f[1]);
    addPoint(s, "s0", a, 0);
    addPoint(s, "e0", -a, 0);
    s.segments["arc"] = {
      id: "arc",
      type: "ellipseArc",
      center: "c",
      focus: "f",
      minorRadius: b,
      start: "s0",
      end: "e0",
    } as never;
    s.segmentOrder.push("arc");
    s.segments["ln"] = { id: "ln", type: "line", a: "e0", b: "s0" } as never;
    s.segmentOrder.push("ln");

    const res = rebuild(extrudeDoc(s, 4), kernel as never);
    if (res.bodies.length !== 1) {
      check("the half-ellipse profile produced a solid", false, JSON.stringify(res.errors));
      return { ok: false, summary: "half-ellipse profile produced no solid" };
    }
    const body = res.bodies[0]!.shape;
    const faces = occ.getFaces(body).length;
    const volume = occ.getVolume(body);
    const half = (Math.PI * a * b) / 2;
    say(`--- half-ellipse (conic arc + line) extruded 4 ---`);
    say(`  faces=${faces} volume=${volume.toFixed(6)} expected=${(half * 4).toFixed(6)}`);
    // A mixed loop is the case that breaks first: a wire that fails to close makes the face, and then
    // the extrude, fail outright rather than come out subtly wrong.
    check("half-ellipse profile closes and extrudes", faces === 4, `got ${faces} faces`);
    check("half-ellipse volume is pi*a*b/2*h", near(volume, half * 4, 1e-9), `${volume}`);
  }

  // ── 3. An authored NURBS reaches the kernel AS ITSELF ───────────────────────────────────────────
  //
  // The proof is a rational quadratic circle: its exact circumference is 2*pi*r, and NO non-rational
  // fit through its own samples reproduces that. If `buildWire` re-fitted the curve (which is what it
  // does for a Catmull-Rom sketch spline, correctly), the number would drift in the sixth decimal.
  {
    const r = 20;
    const h = 3;
    const { poles, nurbs } = circleAsNurbs([0, 0], r);
    const s = emptySketch();
    const ids = poles.map((p, i) => addPoint(s, `n${i}`, p[0], p[1]));
    s.segments["nb"] = { id: "nb", type: "spline", points: ids, nurbs } as never;
    s.segmentOrder.push("nb");

    const res = rebuild(extrudeDoc(s, h), kernel as never);
    if (res.bodies.length !== 1) {
      check("the NURBS profile produced a solid", false, JSON.stringify(res.errors));
      return { ok: false, summary: "NURBS profile produced no solid" };
    }
    const body = res.bodies[0]!.shape;
    const faces = occ.getFaces(body).length;
    const volume = occ.getVolume(body);
    say(`--- exact rational-quadratic circle r=${r} as a sketch NURBS, extruded ${h} ---`);
    say(
      `  faces=${faces} volume=${volume.toFixed(9)} expected=${(Math.PI * r * r * h).toFixed(9)}`,
    );
    check(
      "a rational NURBS circle has the exact circle's volume",
      near(volume, Math.PI * r * r * h, 1e-9),
      `${volume} vs ${Math.PI * r * r * h}`,
    );
    const edges = occ.getEdges(body);
    const splines = edges.filter((e) => occ.getEdgeType(e) === "spline").length;
    // The single strongest assertion in this file. A rational quadratic through these poles with
    // these weights IS a circle, so its arc length is 2*pi*r exactly — and a non-rational fit through
    // the same points is not, by parts in a million. Nothing in this repository produces the
    // right-hand side.
    const wall = edges.find((e) => occ.getEdgeType(e) === "spline")!;
    say(
      `  wall edge length ${occ.edgeLength(wall).toFixed(9)} vs 2*pi*r ${(2 * Math.PI * r).toFixed(9)}`,
    );
    check(
      "the wall edge length is exactly 2*pi*r",
      near(occ.edgeLength(wall), 2 * Math.PI * r, 1e-12),
      `${occ.edgeLength(wall)}`,
    );
    check(
      "the wall edge is a spline, not a chain of chords",
      splines >= 2,
      `${edges.length} edges`,
    );

    // And the full definition comes BACK out — the round trip the query API could not do before.
    const spline = edges.find((e) => occ.getEdgeType(e) === "spline")!;
    const g = occ.getEdgeGeometryData(spline) as never as {
      type: string;
      degree: number;
      rational: boolean;
      weights?: number[];
      knots: number[];
      multiplicities: number[];
    };
    check("query reports the degree", g.degree === 2, `${g.degree}`);
    check("query reports rationality", g.rational === true, `${g.rational}`);
    check(
      "query reports the weights",
      !!g.weights && g.weights.length > 0,
      JSON.stringify(g.weights),
    );
    check(
      "query reports knots with multiplicities",
      g.knots.length === g.multiplicities.length && g.knots.length >= 2,
      JSON.stringify({ knots: g.knots, mults: g.multiplicities }),
    );
    const rebuilt = occ.makeNurbsEdge({
      poles: (g as never as { poles: [number, number, number][] }).poles,
      weights: g.weights,
      knots: g.knots,
      multiplicities: g.multiplicities,
      degree: g.degree,
    });
    check(
      "the reported definition rebuilds the SAME curve",
      near(occ.edgeLength(rebuilt), occ.edgeLength(spline), 1e-12),
      `${occ.edgeLength(rebuilt)} vs ${occ.edgeLength(spline)}`,
    );
  }

  // ── 4. A freeform FACE reports its control net ──────────────────────────────────────────────────
  {
    const s1 = occ.makeBSplineEdge([
      [0, 0, 0],
      [10, 5, 0],
      [20, 0, 0],
    ]);
    const s2 = occ.makeBSplineEdge([
      [0, 0, 10],
      [10, -5, 10],
      [20, 0, 10],
    ]);
    const lofted = occ.loft([occ.makeWire([s1]), occ.makeWire([s2])]);
    const face = occ.getFaces(lofted).find((f) => occ.getFaceType(f) === "spline");
    say("--- lofted freeform face ---");
    if (!face) {
      check("the loft produced a B-spline face", false);
    } else {
      const d = occ.getFaceGeometryData(face) as never as {
        polesU: number;
        polesV: number;
        poles: [number, number, number][][];
        uKnots: number[];
        vKnots: number[];
        uMultiplicities: number[];
      };
      say(`  ${d.polesU}x${d.polesV} net, uKnots=${JSON.stringify(d.uKnots)}`);
      check(
        "the control net is reported, not just its size",
        Array.isArray(d.poles) &&
          d.poles.length === d.polesU &&
          d.poles[0]!.length === d.polesV &&
          d.poles[0]![0]!.length === 3,
        JSON.stringify(d.poles?.[0]?.[0]),
      );
      check(
        "the surface knot vectors are reported",
        d.uKnots.length >= 2 && d.uKnots.length === d.uMultiplicities.length,
        JSON.stringify(d.uKnots),
      );
    }
  }

  // ── 5. A malformed NURBS is REFUSED, not silently repaired ──────────────────────────────────────
  {
    let threw = false;
    try {
      occ.makeNurbsEdge({
        poles: [
          [0, 0, 0],
          [1, 1, 0],
          [2, 0, 0],
        ],
        knots: [0, 1],
        multiplicities: [3, 3], // sums to 6; a degree-2 curve with 3 poles needs 6 — but degree 3 needs 7
        degree: 3,
      });
    } catch {
      threw = true;
    }
    check("a knot vector that does not match the pole count throws", threw);
  }

  const summary = failed
    ? "exact-curves FAILED"
    : "exact curves OK — conics and NURBS reach the b-rep";
  return { ok: !failed, summary };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const { ok, summary } = await runExactCurves(true);
  console.log(summary);
  if (!ok) process.exit(1);
}
