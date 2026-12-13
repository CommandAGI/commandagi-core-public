// Solids as trees, shared by UpperBody-001's 3D documents and its hosts' (Arm.3d.tsx, Body.3d.tsx, DeskAssistant-002's
// Base.3d.tsx). A tree is its leaves and the booleans and moves over them, in the order the part is made:
//
//   box(x, y, z)                    a box by its corner ranges
//   rod(axis, c, length, d, n)      a cylinder along x (0), y (1) or z (2), centred on the point c; n facets in a mesh
//   prism(points, [z0, z1])         a polygon in xy (counter-clockwise) between two heights
//   ball(c, r, n)                   a sphere
//   post(c, length, d, n)           a cylinder along z, centred on the point c; in a mesh the primitive is made at c, not
//                                   moved there, as a JSCAD file's `cylinder({ center })` makes it (CommandAGI-VTOL-001)
//   torus(axis, c, R, r, n, m)      a ring about an axis along x (0), y (1) or z (2) through c: R to the tube's centre,
//                                   r the tube's; n facets round the ring, m round the tube in a mesh
//   lathe(axis, c, profile, n)      [radius, distance along the axis from c] pairs revolved about an axis along x (0),
//                                   y (1) or z (2) through c; a closed end is a flat of its own radius, since a point on
//                                   the axis (a pole, as a sphere has) does not mesh closed
//   cone(axis, c, length, d0, d1, n) a truncated cone along x (0), y (1) or z (2), centred on c: Ø d0 at its low end,
//                                   Ø d1 at its high end (a countersink, a chamfer round a boss)
//   slab(o, u, v, points, [w0, w1]) a polygon in the plane through o spanned by the unit axes u and v (counter-clockwise
//                                   in u, v), between w0 and w1 along u × v: a prism in any orientation
//   teardrop(axis, c, length, d, up) a hole along x, y or z (a list of two leaves, rod and roof, to cut alike) whose top
//                                   rises at 45° to a point toward `up` (a unit axis across it, the print's +z), so
//                                   it prints with no support
//   union / subtract / intersect    booleans over the operands in order; only the first may be a boolean
//   turn(axis, angle, at, tree)     a turn about x, y or z through the point `at` (radians, right-hand rule)
//   move(by, tree)                  a translation
//
// Two readers build a tree. `features` writes it as the document's features: the 3D service builds them with the exact
// kernel (cylinders are round), and a box turns only in quarter turns. `jscadOf` builds it in @jscad/modeling for the
// module's scripts, which pose, collide and weigh thousands of poses (cylinders are n-gons). Millimetres throughout.

export const box = ([x0, x1], [y0, y1], [z0, z1]) => ({ k: "box", lo: [x0, y0, z0], hi: [x1, y1, z1] });
export const rod = (axis, c, length, d, segments = 32) => ({ k: "rod", axis, c, h: length, r: d / 2, segments });
export const prism = (points, z) => ({ k: "prism", points, z });
export const ball = (c, r, segments = 24) => ({ k: "ball", c, r, segments });
export const post = (c, length, d, segments = 32) => ({ k: "post", c, h: length, r: d / 2, segments });
export const torus = (axis, c, R, r, segments = 32, tubeSegments = 12) => ({ k: "torus", axis, c, R, r, segments, tubeSegments });
export const lathe = (axis, c, profile, segments = 32) => ({ k: "lathe", axis, c, profile, segments });
export const cone = (axis, c, length, d0, d1, segments = 32) => ({ k: "cone", axis, c, h: length, r0: d0 / 2, r1: d1 / 2, segments });
export const slab = (o, u, v, points, w) => ({ k: "slab", o, u, v, points, w });
const crossOf = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function teardrop(axis, c, length, d, up, segments = 32) {
  const e = [0, 0, 0];
  e[axis] = 1;
  const u = crossOf(up, e), r = d / 2, k = r / Math.SQRT2, o = c.map((x, i) => x - (e[i] * length) / 2);
  return [rod(axis, c, length, d, segments), slab(o, u, up, [[0, 0], [k, k], [0, 2 * k], [-k, k]], [0, length])];
}
export const union = (...of) => ({ k: "union", of });
export const subtract = (...of) => ({ k: "subtract", of });
export const intersect = (...of) => ({ k: "intersect", of });
export const turn = (axis, angle, at, of) => ({ k: "turn", axis, angle, at, of });
export const move = (by, of) => ({ k: "move", by, of });

const anticlockwise = (points) => (points.reduce((a, [x, y], i) => { const [u, v] = points[(i + 1) % points.length]; return a + x * v - u * y; }, 0) < 0 ? points.slice().reverse() : points);
/** A polygon in yz between two x: a prism turned twice, so that its own y is y and its own z is x. */
export const prismX = (points, [x0, x1]) => turn(0, Math.PI / 2, [0, 0, 0], turn(1, Math.PI / 2, [0, 0, 0], prism(anticlockwise(points), [x0, x1])));
/** A polygon in xz between two y. */
export const prismY = (points, [y0, y1]) => turn(0, Math.PI / 2, [0, 0, 0], prism(anticlockwise(points), [-y1, -y0]));

// ---- the tree in @jscad/modeling ---------------------------------------------------------------------------------
/** The solid a tree is, built with `modeling` (@jscad/modeling, which the caller loads). */
export function jscadOf(t, modeling) {
  const { primitives, booleans, transforms, extrusions } = modeling;
  const of = (x) => jscadOf(x, modeling);
  const rotation = [transforms.rotateX, transforms.rotateY, transforms.rotateZ];
  switch (t.k) {
    case "box":
      return primitives.cuboid({ size: [0, 1, 2].map((i) => t.hi[i] - t.lo[i]), center: [0, 1, 2].map((i) => (t.lo[i] + t.hi[i]) / 2) });
    case "rod": {
      let g = primitives.cylinder({ radius: t.r, height: t.h, segments: t.segments });
      if (t.axis === 0) g = transforms.rotateY(Math.PI / 2, g);
      if (t.axis === 1) g = transforms.rotateX(Math.PI / 2, g);
      return transforms.translate(t.c, g);
    }
    case "prism":
      return transforms.translate([0, 0, t.z[0]], extrusions.extrudeLinear({ height: t.z[1] - t.z[0] }, primitives.polygon({ points: t.points })));
    case "ball":
      return primitives.sphere({ radius: t.r, center: t.c, segments: t.segments });
    case "post":
      return primitives.cylinder({ radius: t.r, height: t.h, center: t.c, segments: t.segments });
    case "torus": {
      let g = primitives.torus({ innerRadius: t.r, outerRadius: t.R, innerSegments: t.tubeSegments, outerSegments: t.segments });
      if (t.axis === 0) g = transforms.rotateY(Math.PI / 2, g);
      if (t.axis === 1) g = transforms.rotateX(Math.PI / 2, g);
      return transforms.translate(t.c, g);
    }
    case "lathe": {
      let g = extrusions.extrudeRotate({ segments: t.segments }, primitives.polygon({ points: anticlockwise(t.profile) }));
      if (t.axis === 0) g = transforms.rotateY(Math.PI / 2, g);
      if (t.axis === 1) g = transforms.rotateX(-Math.PI / 2, g);
      return transforms.translate(t.c, g);
    }
    case "cone": {
      let g = primitives.cylinderElliptic({ height: t.h, startRadius: [t.r0, t.r0], endRadius: [t.r1, t.r1], segments: t.segments });
      if (t.axis === 0) g = transforms.rotateY(Math.PI / 2, g);
      if (t.axis === 1) g = transforms.rotateX(-Math.PI / 2, g);
      return transforms.translate(t.c, g);
    }
    case "slab": {
      const n = crossOf(t.u, t.v), g = extrusions.extrudeLinear({ height: t.w[1] - t.w[0] }, primitives.polygon({ points: t.points }));
      const m = [t.u[0], t.u[1], t.u[2], 0, t.v[0], t.v[1], t.v[2], 0, n[0], n[1], n[2], 0, t.o[0] + n[0] * t.w[0], t.o[1] + n[1] * t.w[0], t.o[2] + n[2] * t.w[0], 1];
      return transforms.transform(m, g);
    }
    case "union":
      return booleans.union(...t.of.map(of));
    case "subtract":
      return booleans.subtract(...t.of.map(of));
    case "intersect":
      return booleans.intersect(...t.of.map(of));
    case "turn": {
      const g = of(t.of), r = rotation[t.axis];
      if (t.at.every((v) => v === 0)) return r(t.angle, g);
      return transforms.translate(t.at, r(t.angle, transforms.translate(t.at.map((v) => -v), g)));
    }
    case "move":
      return transforms.translate(t.by, of(t.of));
  }
  throw new Error(`csg: no solid of kind ${t.k}`);
}

// ---- the tree as a document's features ----------------------------------------------------------------------------
// A placement: a rotation matrix (rows) and a shift. A leaf is placed by it before it is written.
const ID = { R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
const apply = (P, v) => P.R.map((row, i) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2] + P.t[i]);
const applyDir = (P, v) => P.R.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const mul = (A, B) => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
/** P after the turn or move of node `n` (the node acts first). */
function within(P, n) {
  if (n.k === "move") return { R: P.R, t: apply(P, n.by) };
  const c = Math.cos(n.angle), s = Math.sin(n.angle);
  const R = n.axis === 0 ? [[1, 0, 0], [0, c, -s], [0, s, c]] : n.axis === 1 ? [[c, 0, s], [0, 1, 0], [-s, 0, c]] : [[c, -s, 0], [s, c, 0], [0, 0, 1]];
  // x → at + R (x − at), then P.
  const shift = n.at.map((v, i) => v - (R[i][0] * n.at[0] + R[i][1] * n.at[1] + R[i][2] * n.at[2]));
  return { R: mul(P.R, R), t: apply(P, shift) };
}
const clean = (v) => {
  const x = Math.round(v * 1e6) / 1e6;
  return Object.is(x, -0) ? 0 : x;
};

/** One leaf, however it is turned and moved. */
const isLeaf = (t) => !t.of || ((t.k === "turn" || t.k === "move") && isLeaf(t.of));

/** The leaves of a tree in the order they are made, each with its operation: the first is new, the rest add, cut or intersect. */
function steps(t, P, op = "new") {
  if (t.k === "turn" || t.k === "move") return steps(t.of, within(P, t), op);
  if (t.k === "union" || t.k === "subtract" || t.k === "intersect") {
    const [first, ...rest] = t.of;
    const each = t.k === "union" ? "add" : t.k === "subtract" ? "cut" : "intersect";
    const out = steps(first, P, op);
    for (const r of rest) {
      const inner = steps(r, P, each);
      // An operand after the first is a leaf, or a union of leaves that each act alone (an add or a cut of each).
      if (inner.length > 1 && !(r.k === "union" && r.of.every(isLeaf) && each !== "intersect")) throw new Error(`csg: a ${t.k}'s operand after the first is a boolean of its own; draw it as its own body`);
      out.push(...inner.map((s) => ({ ...s, op: each })));
    }
    return out;
  }
  return [{ op, leaf: t, P }];
}

/**
 * The features that make the tree as one body: the first feature's id is `id` (the body's id) and its name `name`; the
 * others are `<id>-2`, `<id>-3` … and act on it. A box turns only in quarter turns.
 */
export function features(t, id, name) {
  const out = [];
  steps(t, ID).forEach(({ op, leaf, P }, i) => {
    const fid = i ? `${id}-${i + 1}` : id;
    const common = { key: fid, id: fid, name: i ? `${name}: ${op}` : name, operation: op, ...(i ? { consumes: [id] } : {}) };
    if (leaf.k === "box") {
      const corners = [];
      for (const x of [leaf.lo[0], leaf.hi[0]]) for (const y of [leaf.lo[1], leaf.hi[1]]) for (const z of [leaf.lo[2], leaf.hi[2]]) corners.push(apply(P, [x, y, z]));
      if (P.R.flat().some((v) => Math.abs(v) > 1e-9 && Math.abs(Math.abs(v) - 1) > 1e-9)) throw new Error(`csg: ${name}: a box turns only in quarter turns`);
      const lo = [0, 1, 2].map((k) => Math.min(...corners.map((c) => c[k]))), hi = [0, 1, 2].map((k) => Math.max(...corners.map((c) => c[k])));
      out.push(<box {...common} center={lo.map((v, k) => clean((v + hi[k]) / 2))} size={lo.map((v, k) => clean(hi[k] - v))} />);
    } else if (leaf.k === "rod" || leaf.k === "post") {
      const e = [0, 0, 0];
      e[leaf.k === "post" ? 2 : leaf.axis] = 1;
      const axis = applyDir(P, e).map(clean), c = apply(P, leaf.c);
      out.push(<cylinder {...common} center={c.map((v, k) => clean(v - (axis[k] * leaf.h) / 2))} axis={axis} radius={clean(leaf.r)} height={clean(leaf.h)} />);
    } else if (leaf.k === "cone") {
      const e = [0, 0, 0];
      e[leaf.axis] = 1;
      const axis = applyDir(P, e).map(clean), c = apply(P, leaf.c);
      out.push(<cone {...common} center={c.map((v, k) => clean(v - (axis[k] * leaf.h) / 2))} axis={axis} radius1={clean(leaf.r0)} radius2={clean(leaf.r1)} height={clean(leaf.h)} />);
    } else if (leaf.k === "ball") {
      out.push(<sphere {...common} center={apply(P, leaf.c).map(clean)} radius={clean(leaf.r)} />);
    } else if (leaf.k === "torus") {
      // A circle of radius r, R from the axis on a plane through it, revolved once about the axis.
      const e = [0, 0, 0], f = [0, 0, 0];
      e[leaf.axis] = 1;
      f[(leaf.axis + 1) % 3] = 1;
      const plane = `${fid}-plane`, sketch = `${fid}-section`, c = apply(P, leaf.c).map(clean), axis = applyDir(P, e).map(clean);
      out.push(<plane key={plane} id={plane} name={`${name}: plane`} origin={c} normal={applyDir(P, f).map(clean)} xAxis={axis} />);
      out.push(
        <sketch key={sketch} id={sketch} name={`${name}: section`} plane={{ type: "datum", plane }}>
          <point key="c" id="c" x={0} y={clean(leaf.R)} />
          <circle key="tube" id="tube" center="c" radius={clean(leaf.r)} />
        </sketch>,
      );
      out.push(<revolve {...common} profile={{ sketch }} axis={{ type: "points", a: c, b: c.map((v, k) => clean(v + axis[k])) }} angle={2 * Math.PI} />);
    } else if (leaf.k === "lathe") {
      const e = [0, 0, 0], f = [0, 0, 0];
      e[leaf.axis] = 1;
      f[(leaf.axis + 1) % 3] = 1;
      const plane = `${fid}-plane`, sketch = `${fid}-section`, c = apply(P, leaf.c).map(clean), axis = applyDir(P, e).map(clean), n = leaf.profile.length;
      out.push(<plane key={plane} id={plane} name={`${name}: plane`} origin={c} normal={applyDir(P, f).map(clean)} xAxis={axis} />);
      out.push(
        <sketch key={sketch} id={sketch} name={`${name}: section`} plane={{ type: "datum", plane }}>
          {leaf.profile.map(([r, a], k) => <point key={`p${k}`} id={`p${k}`} x={clean(a)} y={clean(r)} />)}
          {leaf.profile.map((_, k) => <line key={`l${k}`} id={`l${k}`} a={`p${k}`} b={`p${(k + 1) % n}`} />)}
        </sketch>,
      );
      out.push(<revolve {...common} profile={{ sketch }} axis={{ type: "points", a: c, b: c.map((v, k) => clean(v + axis[k])) }} angle={2 * Math.PI} />);
    } else if (leaf.k === "prism" || leaf.k === "slab") {
      const plane = `${fid}-plane`, sketch = `${fid}-outline`, n = leaf.points.length;
      const slab = leaf.k === "slab" ? leaf : { o: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], w: leaf.z };
      const normal = crossOf(slab.u, slab.v), w = slab.w;
      out.push(<plane key={plane} id={plane} name={`${name}: plane`} origin={apply(P, slab.o.map((x, k) => x + normal[k] * w[0])).map(clean)} normal={applyDir(P, normal).map(clean)} xAxis={applyDir(P, slab.u).map(clean)} />);
      out.push(
        <sketch key={sketch} id={sketch} name={`${name}: outline`} plane={{ type: "datum", plane }}>
          {leaf.points.map(([x, y], k) => <point key={`p${k}`} id={`p${k}`} x={clean(x)} y={clean(y)} />)}
          {leaf.points.map((_, k) => <line key={`l${k}`} id={`l${k}`} a={`p${k}`} b={`p${(k + 1) % n}`} />)}
        </sketch>,
      );
      out.push(<extrude {...common} profile={{ sketch }} distance={clean(w[1] - w[0])} />);
    } else throw new Error(`csg: no feature for a leaf of kind ${leaf.k}`);
  });
  return out;
}

/** A point of a tree's frame placed by the turns and moves `nodes` ([outermost … innermost]) as `features` places a leaf. */
export function placed(nodes, v) {
  return apply(nodes.reduce((P, n) => within(P, n), ID), v);
}
