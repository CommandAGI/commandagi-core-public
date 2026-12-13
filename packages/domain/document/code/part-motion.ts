// HOW A NUMBER OF THE FILE MOVES A WHOLE PART (docs/formats.md § the file's own numbers: a part's move and turn). The
// trace (`./number-probe.ts`) gives each number's rate on each value of each element it moves. A number moves a part
// rigidly when every point of the part (a centre, a plane's origin, a revolve axis's two points) moves as a rigid body
// moves it and every direction (a cylinder's axis, a plane's normal and x axis) turns with it, and nothing else of the
// part changes: per unit of the number, a point p moves by w × p + v and a direction d by w × d. A length that places
// every later part of an arm moves the forearm by v (w = 0); an angle in degrees turns it by w (|w| = π/180 per degree,
// about the line through w × v / |w|²).
//
// `motionOf` fits (w, v) to one number's rates over a part's elements by least squares and keeps it when every rate is
// explained. The editor solves a drag or a turn over the numbers that move the part so (`code-source.ts`).
//
// PURE: numbers in, numbers out.

export type Vec3 = [number, number, number];

/** A number's motion of a part, per unit of the number: its turn `w` (radians, about an axis through `at`) and its move `v`. */
export interface Motion {
  w: Vec3;
  v: Vec3;
}

/** The fields of an element that are points, and those that are directions (`axis` only when it is a vector). */
export const POINT_KEYS = ["center", "origin", "axis.a", "axis.b"] as const;
export const DIRECTION_KEYS = ["axis", "normal", "xAxis"] as const;

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number");
const at = (props: Record<string, unknown>, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), props);

export const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
export const dot3 = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
export const norm3 = (a: readonly number[]) => Math.sqrt(dot3(a, a));

/** One element of the part: its props now, and the number's rate on each of its values (`center.0`, `radius`; absent: 0). */
export interface MovedElement {
  props: Record<string, unknown>;
  rates: Record<string, number>;
}

/**
 * The rigid motion one number gives the part made of `elements`, or null when its rates are not one (a value that is
 * not a point or a direction moves, a value that is not a number moves, or the fit leaves a rate unexplained). `loose`:
 * the rates are a turn's means of two ways (`./number-probe.ts` curved), exact to the step's square only.
 */
export function motionOf(elements: readonly MovedElement[], loose = false): Motion | null {
  // Rows of A·[w, v] = r: a point's coordinate j is (w × p)_j + v_j, a direction's (w × d)_j.
  const A: number[][] = [];
  const r: number[] = [];
  let extent = 1;
  for (const { props, rates } of elements) {
    if (rates["*"]) return null;
    const used = new Set<string>();
    const rows = (key: string, p: Vec3, point: boolean) => {
      // (w × p) = [w1 p2 - w2 p1, w2 p0 - w0 p2, w0 p1 - w1 p0]
      const m = [
        [0, p[2], -p[1]],
        [-p[2], 0, p[0]],
        [p[1], -p[0], 0],
      ];
      for (let j = 0; j < 3; j++) {
        A.push([...m[j]!, ...(point ? [j === 0 ? 1 : 0, j === 1 ? 1 : 0, j === 2 ? 1 : 0] : [0, 0, 0])]);
        r.push(rates[`${key}.${j}`] ?? 0);
        used.add(`${key}.${j}`);
      }
      if (point) extent = Math.max(extent, norm3(p));
    };
    for (const key of POINT_KEYS) {
      const p = at(props, key);
      if (isVec3(p)) rows(key, p, true);
    }
    for (const key of DIRECTION_KEYS) {
      const d = at(props, key);
      if (isVec3(d)) rows(key, d, false);
    }
    // Anything else of the element (a radius, a size, a sketch point's x) stays.
    for (const [key, rate] of Object.entries(rates)) if (!used.has(key) && Math.abs(rate) > 1e-9) return null;
  }
  if (!A.length) return null;
  const scale = Math.max(1e-9, ...r.map(Math.abs));
  const tol = (loose ? 2e-3 : 1e-6) * scale + 1e-9 * extent;
  const fits = (x: readonly number[]) => A.every((row, i) => Math.abs(row.reduce((s, a, k) => s + a * x[k]!, 0) - r[i]!) <= tol);
  const clean = (v: number) => (Math.abs(v) <= 1e-9 * Math.max(1, scale) ? 0 : v);
  // A move first: every point by the same v, no direction turned. A box alone (one point) can only be moved.
  const moveRows = A.flatMap((row, i) => (row[3] || row[4] || row[5] ? [i] : []));
  if (moveRows.length) {
    const v = [3, 4, 5].map((k) => {
      const rows = moveRows.filter((i) => A[i]![k]);
      return rows.reduce((s, i) => s + r[i]!, 0) / rows.length;
    });
    const x = [0, 0, 0, ...v];
    if (fits(x)) return norm3(v) ? { w: [0, 0, 0], v: v.map(clean) as Vec3 } : null;
  }
  // A turn only where the part's points and directions fix one (rank 6).
  if (rank(A) < 6) return null;
  const x = leastSquares(A, r);
  if (!x || !fits(x)) return null;
  const w = x.slice(0, 3).map(clean) as Vec3, v = x.slice(3).map(clean) as Vec3;
  if (!norm3(w) && !norm3(v)) return null;
  return { w, v };
}

/** The rank of A by elimination, relative to its largest entry. */
function rank(A: readonly number[][]): number {
  const M = A.map((row) => [...row]);
  const n = M[0]?.length ?? 0;
  const tol = 1e-9 * Math.max(1, ...A.flat().map(Math.abs));
  let row = 0;
  for (let col = 0; col < n && row < M.length; col++) {
    let p = row;
    for (let i = row + 1; i < M.length; i++) if (Math.abs(M[i]![col]!) > Math.abs(M[p]![col]!)) p = i;
    if (Math.abs(M[p]![col]!) <= tol) continue;
    [M[row], M[p]] = [M[p]!, M[row]!];
    for (let i = row + 1; i < M.length; i++) {
      const f = M[i]![col]! / M[row]![col]!;
      for (let j = col; j < n; j++) M[i]![j]! -= f * M[row]![j]!;
    }
    row++;
  }
  return row;
}

/** The point of the turn's axis nearest the origin (w ≠ 0). */
export const turnCentre = (m: Motion): Vec3 => cross(m.w, m.v).map((c) => c / dot3(m.w, m.w)) as Vec3;

/** The rotation matrix (rows) of a unit quaternion [x, y, z, w]. */
export function quatMatrix(q: readonly number[]): number[][] {
  const [x, y, z, w] = q as [number, number, number, number];
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}
export const apply3 = (R: number[][], v: readonly number[]): Vec3 => R.map((row) => dot3(row, v)) as Vec3;

/** A unit quaternion's turn: its unit axis and its angle in radians (0 and no axis for none). */
export function quatTurn(q: readonly number[]): { axis: Vec3; angle: number } | null {
  const [x, y, z, w] = q as [number, number, number, number];
  const s = Math.hypot(x, y, z);
  if (s <= 1e-12) return null;
  return { axis: [x / s, y / s, z / s], angle: 2 * Math.atan2(s, w) };
}

/** The least-squares solution of A·x = r (normal equations, a tiny ridge so an unseen turn stays 0), or null. */
function leastSquares(A: readonly number[][], r: readonly number[]): number[] | null {
  const n = A[0]!.length;
  const M = Array.from({ length: n }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (j < n ? A.reduce((s, row) => s + row[i]! * row[j]!, 0) : A.reduce((s, row, k) => s + row[i]! * r[k]!, 0))));
  const ridge = 1e-12 * Math.max(1, ...M.map((row, i) => Math.abs(row[i]!)));
  for (let i = 0; i < n; i++) M[i]![i]! += ridge;
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let i = col + 1; i < n; i++) if (Math.abs(M[i]![col]!) > Math.abs(M[p]![col]!)) p = i;
    if (Math.abs(M[p]![col]!) <= 1e-300) return null;
    [M[col], M[p]] = [M[p]!, M[col]!];
    for (let i = 0; i < n; i++) {
      if (i === col) continue;
      const f = M[i]![col]! / M[col]![col]!;
      if (f) for (let j = col; j <= n; j++) M[i]![j]! -= f * M[col]![j]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}
