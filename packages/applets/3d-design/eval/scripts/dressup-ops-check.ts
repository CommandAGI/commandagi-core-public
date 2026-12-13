// THE DRESS-UP OPERATIONS, against closed forms.
//
// `shell`, `draft`, `split`, `offsetShape` and `thicken` are the half of the modeller that turns a
// block into a part. A failure in one is invisible in a document: `rebuild` records a per-feature error and
// carries on, so a part with a broken shell comes out solid, with a line in the timeline, and renders fine.
//
// Every assertion below is a CLOSED FORM. "IsDone() was true" passes for a shell that grows the part by 26%
// (an inverted offset sign did exactly that once).
import { getKernel } from "../src/kernel.js";

const BOX: [number, number, number] = [40, 40, 20];
const BOX_VOLUME = BOX[0] * BOX[1] * BOX[2];

export async function runDressupOps(verbose = true): Promise<{ ok: boolean; summary: string }> {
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
    Math.abs(a - b) <= rel * Math.max(1, Math.abs(a), Math.abs(b));

  const { occ } = await getKernel();
  const o = occ as never as Record<string, (...args: never[]) => never>;
  const api = occ as never as {
    makeBox(c: [number, number, number], s: [number, number, number]): number;
    getFaces(s: number): number[];
    faceCenter(f: number): [number, number, number];
    faceNormal(f: number): [number, number, number];
    faceArea(f: number): number;
    getVolume(s: number): number;
    getBoundingBox(s: number): { min: number[]; max: number[] };
    shell(s: number, faces: number[], t: number): number;
    draft(s: number, faces: number[], nN: number[], nO: number[], a: number, p: number[]): number;
    split(s: number, tool: number): number;
    getSolids(s: number): number[];
    offsetShape(s: number, d: number): number;
    thicken(s: number, t1: number, t2: number): number;
    makeFace(w: number): number;
    makePolygon(pts: [number, number, number][]): number;
    makeHelixWire(
      origin: [number, number, number],
      axis: [number, number, number],
      ref: [number, number, number],
      radius: number,
      pitch: number,
      height: number,
      rightHanded: boolean,
      taper: number,
    ): number;
    makeSurfacePatch(
      surface: Record<string, unknown>,
      outer: Array<[number, number]>,
      holes: Array<Array<[number, number]>>,
      side: 1 | -1,
    ): number;
    offsetFaces(s: number, faces: number[], distance: number): number;
    getEdges(s: number): number[];
    edgeLength(e: number): number;
    getVertices(s: number): number[];
    vertexPosition(v: number): [number, number, number];
  };
  void o;

  const box = () => api.makeBox([0, 0, 0], BOX);
  const faceWithNormal = (shape: number, n: [number, number, number]) => {
    for (const f of api.getFaces(shape)) {
      const fn = api.faceNormal(f);
      if (fn[0] * n[0] + fn[1] * n[1] + fn[2] * n[2] > 0.999) return f;
    }
    throw new Error(`no face with normal ${n}`);
  };

  // ── shell ────────────────────────────────────────────────────────────────────────────────────────
  {
    const t = 2;
    const s = box();
    const top = faceWithNormal(s, [0, 0, 1]);
    const shelled = api.shell(s, [top], t);
    const v = api.getVolume(shelled);
    // An open-topped box: the block, less the cavity it now contains.
    const cavity = (BOX[0] - 2 * t) * (BOX[1] - 2 * t) * (BOX[2] - t);
    say(`--- shell ${t} mm, top removed ---`);
    say(`  volume ${v.toFixed(6)} expected ${(BOX_VOLUME - cavity).toFixed(6)}`);
    check("a shelled box is the block less its cavity", near(v, BOX_VOLUME - cavity, 1e-9), `${v}`);
    // The control for the sign inversion: hollowing must not make the part bigger.
    const bb = api.getBoundingBox(shelled);
    check(
      "hollowing does not grow the part",
      near(bb.max[0]! - bb.min[0]!, BOX[0]) && near(bb.max[2]! - bb.min[2]!, BOX[2]),
      JSON.stringify(bb),
    );
  }

  // ── draft ────────────────────────────────────────────────────────────────────────────────────────
  {
    const angle = (5 * Math.PI) / 180;
    const s = box();
    const side = faceWithNormal(s, [1, 0, 0]);
    // The neutral plane is the body's mid-height (what `rebuild` passes: the bounding-box centre), so
    // the face pivots about z = BOX[2]/2 and the top half leans out by (h/2)·tan(angle).
    // `makeBox` CENTRES the box on the point it is given, so this one spans x,y ∈ [−20, 20] and
    // z ∈ [−10, 10]. The neutral plane is the body's bounding-box centre — what `rebuild` passes — so
    // the +X face pivots about z = 0 and its top edge leans out by (h/2)·tan(angle).
    const drafted = api.draft(s, [side], [0, 0, 1], [0, 0, 0], angle, [0, 0, 1]);
    const bb = api.getBoundingBox(drafted);
    const grew = bb.max[0]! - BOX[0] / 2;
    const expected = (BOX[2] / 2) * Math.tan(angle);
    say(`--- draft 5° on the +X face ---`);
    say(`  +X face moved out ${grew.toFixed(6)} at the top, expected ${expected.toFixed(6)}`);
    check("the drafted face leans by (h/2)·tan(angle)", near(grew, expected, 1e-6), `${grew}`);
  }

  // ── split ────────────────────────────────────────────────────────────────────────────────────────
  {
    const s = box();
    // A thin slab through the middle, wider than the box in x and y: splits it into two.
    const tool = api.makeBox([0, 0, 0], [BOX[0] * 2, BOX[1] * 2, 0.0001]);
    const out = api.split(s, tool);
    const solids = api.getSolids(out);
    const total = solids.reduce((sum, x) => sum + api.getVolume(x), 0);
    say(`--- split by a plane through the middle ---`);
    say(`  ${solids.length} solid(s), total ${total.toFixed(4)} of ${BOX_VOLUME}`);
    check("splitting yields more than one solid", solids.length >= 2, `${solids.length}`);
    check("and conserves volume", near(total, BOX_VOLUME, 1e-4), `${total}`);
  }

  // ── offsetShape ─────────────────────────────────────────────────────────────────────────────────
  {
    const d = 1;
    const s = box();
    const grown = api.offsetShape(s, d);
    const v = api.getVolume(grown);
    // Steiner: a convex body offset outward by d gains its surface × d, its edges as quarter
    // cylinders, and its corners as one whole sphere.
    const [l, w, h] = BOX;
    const expected =
      BOX_VOLUME +
      2 * d * (l * w + l * h + w * h) +
      Math.PI * d * d * (l + w + h) +
      (4 / 3) * Math.PI * d ** 3;
    say(`--- offsetShape +${d} mm ---`);
    say(`  volume ${v.toFixed(4)} expected (Steiner) ${expected.toFixed(4)}`);
    check("an offset box matches the Steiner formula", near(v, expected, 1e-6), `${v}`);
  }

  // ── thicken ─────────────────────────────────────────────────────────────────────────────────────
  {
    const t = 2.5;
    const face = api.makeFace(
      api.makePolygon([
        [0, 0, 0],
        [30, 0, 0],
        [30, 20, 0],
        [0, 20, 0],
      ]),
    );
    const solid = api.thicken(face, t, 0);
    const v = api.getVolume(solid);
    say(`--- thicken a 30 × 20 face by ${t} ---`);
    say(`  volume ${v.toFixed(6)} expected ${(30 * 20 * t).toFixed(6)}`);
    check("a thickened plate is area × thickness", near(v, 30 * 20 * t, 1e-9), `${v}`);
  }

  // ── the true helix ──────────────────────────────────────────────────────────────────────────────
  //
  // `makeHelixWire` documented itself as "Geom_CylindricalSurface + 2D line" and was a POLYLINE, with
  // zero callers, while `thread` and `coil` each carried their own inline copy. A polyline spine is
  // not a cosmetic approximation: MakePipe mitres the section at every vertex, and for a profile the
  // spine passes through — a thread's V-groove — those mitres self-intersect into a solid of volume
  // −3.5e-12 that removes nothing when you cut with it.
  //
  // One edge, and its length is the closed form, which a polyline of any resolution undershoots.
  {
    const r = 10;
    const pitch = 4;
    const turns = 6;
    const wire = api.makeHelixWire([0, 0, 0], [0, 0, 1], [1, 0, 0], r, pitch, turns * pitch, true, 0);
    const edges = api.getEdges(wire);
    const length = edges.reduce((s: number, e: number) => s + api.edgeLength(e), 0);
    const exact = turns * Math.hypot(2 * Math.PI * r, pitch);
    say(`--- a ${turns}-turn helix, r = ${r}, pitch ${pitch} ---`);
    say(`  edges ${edges.length} length ${length.toFixed(6)} expected ${exact.toFixed(6)}`);
    check("a helix is ONE analytic edge", edges.length === 1, `${edges.length}`);
    check("its length is turns·hypot(2πr, pitch)", near(length, exact, 1e-6), `${length}`);
    // And the ends land where the law says, which is what a caller placing a swept profile depends on.
    const ends = api
      .getVertices(wire)
      .map((v: number) => api.vertexPosition(v))
      .sort((a: number[], b: number[]) => a[2] - b[2]);
    check("it starts on the reference direction", near(ends[0][0], r, 1e-9), `${ends[0]}`);
    check("it ends `turns·pitch` up the axis", near(ends[1][2], turns * pitch, 1e-9), `${ends[1]}`);
  }

  // ── a cylindrical patch, and the radial prism it thickens into ──────────────────────────────────
  //
  // `wrapText` lofted its region's boundary between two radii, and `pathPolyline` gives a straight
  // sketch line its two endpoints and nothing between — so a mark spanning a radian was CHORDS across
  // the barrel. A patch on the surface's own (angle, v) parameters has exact arcs for boundary, and
  // thickening it is the exact radial prism.
  {
    const R = 20;
    const depth = 1;
    const theta = 1; // one radian, where a chord is 16% short
    const height = 10;
    const cyl = {
      kind: "cylinder",
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      axis: [0, 0, 1],
      radius: R,
    };
    const loop: Array<[number, number]> = [
      [-theta / 2, -height / 2],
      [theta / 2, -height / 2],
      [theta / 2, height / 2],
      [-theta / 2, height / 2],
    ];
    const patch = api.makeSurfacePatch(cyl, loop, [], 1);
    const area = api.faceArea(api.getFaces(patch)[0]);
    say(`--- a ${theta} rad × ${height} patch on r = ${R}, thickened ${depth} outward ---`);
    say(`  area ${area.toFixed(6)} expected ${(theta * R * height).toFixed(6)}`);
    check("the patch's area is θ·R·h", near(area, theta * R * height, 1e-9), `${area}`);
    const prism = api.thicken(patch, depth, 0);
    const v = api.getVolume(prism);
    // `side: 1` is OUTWARD on a cylinder (the normal is +radial), so the prism spans R .. R + depth.
    const exact = (theta / 2) * ((R + depth) ** 2 - R * R) * height;
    say(`  volume ${v.toFixed(6)} expected ${exact.toFixed(6)}`);
    check("thickened, it is the exact radial prism", near(v, exact, 1e-6), `${v}`);
    // ...and the OTHER side is the mirror of it, which is what an engraved mark uses.
    const inward = api.thicken(api.makeSurfacePatch(cyl, loop, [], -1), depth, 0);
    const vin = api.getVolume(inward);
    const exactIn = (theta / 2) * (R * R - (R - depth) ** 2) * height;
    check("side -1 thickens INWARD by the same rule", near(vin, exactIn, 1e-6), `${vin}`);
    // A PLANE is the same call. The patch is a rectangle; thickened it is exactly a slab, and its
    // bbox says which side of z = 0 it landed on — the fact `buildTraceSolid` depends on.
    const plane = {
      kind: "plane",
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      axis: [0, 0, 1],
    };
    const slab = api.thicken(
      api.makeSurfacePatch(plane, [[0, 0], [10, 0], [10, 4], [0, 4]], [], 1),
      0.07,
      0,
    );
    const bbox = api.getBoundingBox(slab);
    check("a planar patch is the same call", near(api.getVolume(slab), 10 * 4 * 0.07, 1e-9), `${api.getVolume(slab)}`);
    check(
      "side +1 puts the material on the +normal side",
      near(bbox.min[2], 0, 1e-9) && near(bbox.max[2], 0.07, 1e-9),
      JSON.stringify(bbox),
    );
  }

  // ── offsetFaces ─────────────────────────────────────────────────────────────────────────────────
  //
  // Was `MakeThickSolidByJoin`, whose face list is the set of faces to REMOVE from a hollowed solid —
  // the `shell` operation. A 40×40×20 block with its top face offset +5 came out 50×50×25 with four
  // spherical corners and 28974.19 mm³, against 40000 exactly. Both are solids that render.
  {
    const d = 5;
    const s = box();
    const top = faceWithNormal(s, [0, 0, 1]);
    const pushed = api.offsetFaces(s, [top], d);
    const v = api.getVolume(pushed);
    const expected = BOX[0] * BOX[1] * (BOX[2] + d);
    const faces = api.getFaces(pushed).length;
    say(`--- offset a 40 × 40 top face by ${d} ---`);
    say(`  volume ${v.toFixed(6)} expected ${expected.toFixed(6)} faces ${faces}`);
    check("a pushed face is exactly a prism's worth", near(v, expected, 1e-9), `${v}`);
    // The prism's walls are coplanar with the block's, so without a unify pass each side face comes
    // back split in two — and every TopoRef matches on AREA, so a later "fillet that edge" would be
    // looking for a face twice the size of any that exists.
    check("and the block is still six faces", faces === 6, `${faces}`);
  }

  return {
    ok: !failed,
    summary: failed
      ? "dress-up ops FAILED"
      : "dress-up ops OK — shell, draft, split, offset, thicken, helix, patch, face offset",
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()!)) {
  const { ok, summary } = await runDressupOps(true);
  console.log(summary);
  if (!ok) process.exit(1);
}
