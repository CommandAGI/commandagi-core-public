// AN EDIT SEVERAL NUMBERS OF THE FILE MAKE TOGETHER, SOLVED (docs/formats.md § the file's own numbers). The trace
// (`./number-probe.ts`) gives each number's rate on each value it moves: d(value)/d(number). An edit asks some values to
// move by given amounts and every other value those numbers move to stay. That is a small linear system A·x = b: a row
// per value, a column per number, x the numbers' changes. A box made from its two ends `[a - 0.1, b + 5]` has two
// numbers and two values (its height and its centre): its height alone changes both ends, its centre moves both.
//
// Of the solutions, the one of least norm is taken (no number changes more than the edit needs). Two numbers that move
// the same values in the same proportion are one way to make the edit: only the one that moves them fastest is kept, so
// an edit is not spread over both. No solution: the values no number reaches, or those it cannot keep, are named.
//
// PURE: numbers in, numbers out.

/** A number the edit may change: its rate on each value it moves (the row's key). */
export interface SolveColumn {
  rates: Record<string, number>;
}

export type Solved =
  | { kind: "solved"; changes: number[] }
  /** A value the edit moves that no number given moves. */
  | { kind: "unreached"; rows: string[] }
  /** Values the edit keeps that every change of the numbers making the edit moves too. */
  | { kind: "unkept"; rows: string[] };

const EPS = 1e-9;

/** Each column's change (0 for a column dropped as parallel to another) that moves each row by `targets` (absent: 0). */
export function solveNumbers(columns: readonly SolveColumn[], targets: Readonly<Record<string, number>>): Solved {
  const rows = [...new Set([...Object.keys(targets), ...columns.flatMap((c) => Object.keys(c.rates))])];
  const scale = Math.max(1, ...Object.values(targets).map(Math.abs));
  const unreached = Object.entries(targets).filter(([r, t]) => Math.abs(t) > EPS * scale && !columns.some((c) => Math.abs(c.rates[r] ?? 0) > EPS)).map(([r]) => r);
  if (unreached.length) return { kind: "unreached", rows: unreached };
  const kept = keptColumns(columns, rows);
  const A = rows.map((r) => kept.map((k) => columns[k]!.rates[r] ?? 0));
  const b = rows.map((r) => targets[r] ?? 0);
  const x = leastNorm(A, b);
  const bad = x && rows.filter((_, i) => Math.abs(dot(A[i]!, x) - b[i]!) > 1e-7 * scale);
  if (x && !bad!.length) {
    const changes = columns.map(() => 0);
    kept.forEach((k, j) => (changes[k] = Math.abs(x[j]!) < EPS * scale ? 0 : x[j]!));
    return { kind: "solved", changes };
  }
  // The values the edit asks for alone, then which of the others that moves.
  const asked = rows.flatMap((r, i) => (Math.abs(b[i]!) > EPS * scale ? [i] : []));
  const y = leastNorm(asked.map((i) => A[i]!), asked.map((i) => b[i]!));
  const moved = y ? rows.filter((_, i) => !asked.includes(i) && Math.abs(dot(A[i]!, y)) > 1e-7 * scale) : [];
  return { kind: "unkept", rows: moved.length ? moved : rows.filter((_, i) => !asked.includes(i)) };
}

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);

/** The columns kept: of columns parallel over `rows`, the one of the largest rates (in the order given). */
function keptColumns(columns: readonly SolveColumn[], rows: readonly string[]): number[] {
  const vec = columns.map((c) => rows.map((r) => c.rates[r] ?? 0));
  const norm = vec.map((v) => Math.sqrt(dot(v, v)));
  const kept: number[] = [];
  for (let k = 0; k < columns.length; k++) {
    if (norm[k]! <= EPS) continue;
    const twin = kept.findIndex((j) => Math.abs(Math.abs(dot(vec[j]!, vec[k]!)) - norm[j]! * norm[k]!) <= 1e-9 * norm[j]! * norm[k]!);
    if (twin < 0) kept.push(k);
    else if (norm[k]! > norm[kept[twin]!]!) kept[twin] = k;
  }
  return kept;
}

/** The x of least norm with A·x = b, or null when there is none. */
function leastNorm(A: readonly (readonly number[])[], b: readonly number[]): number[] | null {
  const n = A[0]?.length ?? 0;
  if (!n) return b.every((v) => Math.abs(v) <= EPS) ? [] : null;
  // Row-reduce [A | b]: the rows left are independent and say the same system.
  const M = A.map((r, i) => [...r, b[i]!]);
  const tol = EPS * Math.max(1, ...A.flat().map(Math.abs));
  const R: number[][] = [];
  let row = 0;
  for (let col = 0; col < n && row < M.length; col++) {
    let p = row;
    for (let i = row + 1; i < M.length; i++) if (Math.abs(M[i]![col]!) > Math.abs(M[p]![col]!)) p = i;
    if (Math.abs(M[p]![col]!) <= tol) continue;
    [M[row], M[p]] = [M[p]!, M[row]!];
    for (let i = 0; i < M.length; i++) {
      if (i === row) continue;
      const f = M[i]![col]! / M[row]![col]!;
      if (f) for (let j = col; j <= n; j++) M[i]![j]! -= f * M[row]![j]!;
    }
    R.push(M[row]!);
    row++;
  }
  // A row reduced to zero must ask for nothing.
  const scale = Math.max(1, ...b.map(Math.abs));
  for (let i = row; i < M.length; i++) if (Math.abs(M[i]![n]!) > 1e-7 * scale) return null;
  if (!R.length) return Array(n).fill(0);
  // x = Rᵀ (R Rᵀ)⁻¹ c: the solution in the span of the rows, which has the least norm.
  const G = R.map((ri) => R.map((rj) => dot(ri.slice(0, n), rj.slice(0, n))));
  const y = gauss(G, R.map((r) => r[n]!));
  if (!y) return null;
  return Array.from({ length: n }, (_, j) => R.reduce((s, r, i) => s + r[j]! * y[i]!, 0));
}

/** Solve a square system by elimination with partial pivoting, or null when it is singular. */
function gauss(G: number[][], c: number[]): number[] | null {
  const n = c.length;
  const M = G.map((r, i) => [...r, c[i]!]);
  for (let col = 0; col < n; col++) {
    let p = col;
    for (let i = col + 1; i < n; i++) if (Math.abs(M[i]![col]!) > Math.abs(M[p]![col]!)) p = i;
    if (Math.abs(M[p]![col]!) <= 1e-12) return null;
    [M[col], M[p]] = [M[p]!, M[col]!];
    for (let i = col + 1; i < n; i++) {
      const f = M[i]![col]! / M[col]![col]!;
      for (let j = col; j <= n; j++) M[i]![j]! -= f * M[col]![j]!;
    }
  }
  const y = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) y[i] = (M[i]![n]! - M[i]!.slice(i + 1, n).reduce((s, v, k) => s + v * y[i + 1 + k], 0)) / M[i]![i]!;
  return y;
}
