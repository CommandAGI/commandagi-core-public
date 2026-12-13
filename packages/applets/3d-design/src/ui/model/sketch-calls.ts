/**
 * A SKETCH IN THE SDK'S CALL FORM: `sketch("XY", (s) => s.rect({ size: [10, 20] }).circle({ radius: 2 }))` draws by calling
 * its builder, so the sketch's points are no literals of the `sketch` call. They are what each builder call draws, in
 * order: `editSketchCalls` slices the points and lines by call and writes a change into that call's own numbers. A
 * rectangle stays a rectangle while it is one (a new size and centre); a corner dragged out of true replaces its call by
 * the polyline it now is (`s.polygon([…])`), unless a number of the call is computed.
 *
 * A point or a line added or removed rewrites only the calls it touches: each connected piece of the sketch that
 * changed is written again as the call that says it (`point`, an open `line`, a closed `polygon`, a `circle`), in the
 * place of the first call it holds, and a new piece goes after the last call. A piece with a side split from another
 * says, for each side, the segment it names in a region's reference (`polygon([…], { of: ["s5", "s6", "s6", …] })`):
 * the builder numbers what it draws, so without it a split renumbers the sides and the reference changes on the next
 * read. An empty sketch is `(s) => s` (Python
 * `lambda s: s`): the Sketch tool starts there, and its first point is `s.point([x, y])`. `sketchDraw` writes a new
 * sketch's calls the same way.
 *
 * What it refuses, by name and line: a slot's edit, a piece that no call says (an arc, a branch), a builder in a loop,
 * a computed number in a call it rewrites, a draw that is not the builder's chain. The SDK's sketch has no constraints:
 * a sketch whose points or lines change writes its solved points and leaves its constraints; a change of constraints
 * alone is refused.
 *
 * PURE: text and sketches in, edits out.
 */
import { scanMethods } from "@commandagi/document/code/call-source";
import { refuse, type SourceElement } from "@commandagi/document/code/source";
import type { SourceAttr } from "@commandagi/document/code/source-map";
import { sameValueNear as sameValue, type SourceEdits } from "@commandagi/document/code/write-back";
import type { Sketch } from "@commandagi/3d-core/sketch/types";

const METHODS = new Set(["point", "line", "polygon", "rect", "circle", "slot"]);
/** How a builder call's arguments are read in Python, where they may be positional. */
const POSITIONAL: Record<string, readonly string[]> = { point: ["at"], line: ["points"], polygon: ["points"], rect: ["size", "center", "corner"], circle: ["radius", "center"] };
/** How many points and segments each builder call draws, from the number of points it lists. */
const SLOT = { points: 6, segments: 4 };

type P = { x: number; y: number };
type Seg = { id?: string; type: string; a?: string; b?: string; center?: string; start?: string; end?: string; radius?: number; points?: unknown; of?: string };
const pair = (p: P): [number, number] => [p.x, p.y];
const pointsOf = (s: Sketch) => s.points as unknown as Record<string, P>;
const segmentsOf = (s: Sketch) => s.segments as unknown as Record<string, Seg>;
const ends = (s: Seg) => [s.a, s.b, s.center, s.start, s.end, ...(Array.isArray(s.points) ? s.points : [])].filter((x): x is string => typeof x === "string");

/** A value of a builder's call, however it is written: a key, or an argument by its place. */
function valueOf(el: SourceElement, name: string): SourceAttr | undefined {
  const prop = el.props.find((p) => p.name === name);
  if (prop) return prop;
  const k = POSITIONAL[el.tag]?.indexOf(name) ?? -1;
  const a = k >= 0 ? el.args[k] : undefined;
  return a && ({ ...a, name, valueStart: a.start, valueEnd: a.end, line: a.line ?? el.line } as SourceAttr);
}

/** The builder's calls in the `sketch` call `el`, read by the file's language. */
function builderCalls(edits: SourceEdits, el: SourceElement): SourceElement[] {
  if (edits.file.language !== "py") return scanMethods(edits.source, el.start, el.end, METHODS);
  return edits.elements.filter((e) => e.index !== el.index && e.start >= el.start && e.end <= el.end && METHODS.has(e.tag) && e.callee !== e.tag);
}

/** A segment as a drawing holds it, apart from a circle's radius (its own number). */
const shapeOf = (s: Seg | undefined) => {
  if (!s) return undefined;
  const { radius: _r, ...rest } = s;
  return rest;
};

/** The pieces of a sketch: its points joined by its segments, each in the order of its first point. */
function pieces(points: readonly string[], segments: readonly string[], sketch: Sketch): { points: string[]; segments: string[] }[] {
  const all = segmentsOf(sketch);
  const root = new Map(points.map((p) => [p, p]));
  const find = (p: string): string => {
    const r = root.get(p)!;
    return r === p ? p : find(r);
  };
  for (const id of segments) {
    const [first, ...rest] = ends(all[id]!).filter((p) => root.has(p));
    for (const p of rest) root.set(find(p), find(first!));
  }
  const out = new Map<string, { points: string[]; segments: string[] }>();
  for (const p of points) {
    const r = find(p);
    if (!out.has(r)) out.set(r, { points: [], segments: [] });
    out.get(r)!.points.push(p);
  }
  // A segment through no point of these is a piece of its own, which no call says.
  const loose: { points: string[]; segments: string[] }[] = [];
  for (const id of segments) {
    const p = ends(all[id]!).find((q) => root.has(q));
    if (p === undefined) loose.push({ points: [], segments: [id] });
    else out.get(find(p))!.segments.push(id);
  }
  return [...out.values(), ...loose];
}

/** The builder's call that draws one piece of a sketch, or null when no call says it. */
function pieceCall(sketch: Sketch, piece: { points: string[]; segments: string[] }, py: boolean): string | null {
  const points = pointsOf(sketch), segments = segmentsOf(sketch);
  const at = (id: string) => `[${pair(points[id]!).join(", ")}]`;
  const list = (ids: string[]) => `[${ids.map(at).join(", ")}]`;
  if (!piece.segments.length) return piece.points.length === 1 ? `point(${at(piece.points[0]!)})` : null;
  const segs = piece.segments.map((id) => segments[id]!);
  if (segs.length === 1 && segs[0]!.type === "circle" && piece.points.length === 1) {
    const c = pair(points[segs[0]!.center!]!);
    const center = c[0] || c[1] ? (py ? `, center=[${c.join(", ")}]` : `, center: [${c.join(", ")}]`) : "";
    return py ? `circle(${segs[0]!.radius}${center})` : `circle({ radius: ${segs[0]!.radius}${center} })`;
  }
  if (segs.some((s) => s.type !== "line" || s.a === s.b)) return null;
  // A chain of lines: each point on at most two, walked from an end (or, closed, from its first point).
  const near = new Map<string, string[]>(piece.points.map((p) => [p, []]));
  for (const s of segs) {
    near.get(s.a!)!.push(s.b!);
    near.get(s.b!)!.push(s.a!);
  }
  if ([...near.values()].some((n) => n.length > 2)) return null;
  const open = piece.points.filter((p) => near.get(p)!.length === 1);
  const closed = open.length === 0;
  if (closed ? segs.length !== piece.points.length || segs.length < 3 : segs.length !== piece.points.length - 1) return null;
  const first = closed ? piece.points[0]! : open[0]!;
  // The way the first line was drawn: from its `a` to its `b`.
  const walk = [first];
  let prev = first;
  let next: string | undefined = segs.find((s) => s.a === first)?.b ?? near.get(first)![0];
  while (next !== undefined && next !== first) {
    if (walk.includes(next)) return null;
    walk.push(next);
    const from: string = prev;
    prev = next;
    next = near.get(next)!.find((q) => q !== from);
  }
  if (walk.length !== piece.points.length) return null;
  // A side cut from another names it, and then every side names the id it has now: the builder numbers its segments
  // as it draws them, so the ids change when the file is read again, and a region's reference is built from these.
  const between = (p: string, q: string) => segs.find((s) => (s.a === p && s.b === q) || (s.a === q && s.b === p))!;
  const sides = walk.slice(closed ? 0 : 1).map((q, i) => (closed ? between(q, walk[(i + 1) % walk.length]!) : between(walk[i]!, q)));
  const of = sides.some((s) => s.of) ? `[${sides.map((s) => JSON.stringify(s.of ?? s.id)).join(", ")}]` : null;
  const named = of ? (py ? `, of=${of}` : `, { of: ${of} }`) : "";
  return closed ? `polygon(${list(walk)}${named})` : `line(${list(walk)}${named})`;
}

/** The calls that draw these pieces, in order, or null when one is no call's. */
function piecesCalls(sketch: Sketch, list: { points: string[]; segments: string[] }[], py: boolean): string[] | null {
  const out: string[] = [];
  for (const piece of list) {
    const call = pieceCall(sketch, piece, py);
    if (call === null) return null;
    out.push(call);
  }
  return out;
}

/** Write what changed from sketch `was` to `now` into the builder calls of the `sketch` call `el`. */
export function editSketchCalls(edits: SourceEdits, el: SourceElement, what: string, was: Sketch, now: Sketch, at?: string): void {
  const refused = () => refuse("callSketch", { what, line: el.line }, at);
  const py = edits.file.language === "py";
  const calls = builderCalls(edits, el);
  // A loop or a helper draws what the calls here do not say.
  if (/\b(for|while)\b|\.(map|forEach)\(/.test(edits.source.slice(el.start, el.end))) throw refused();
  const count = (c: SourceElement): [number, number] => {
    if (c.tag === "point") return [1, 0];
    if (c.tag === "rect") return [4, 4];
    if (c.tag === "circle") return [1, 1];
    if (c.tag === "slot") return [SLOT.points, SLOT.segments];
    const points = valueOf(c, "points");
    if (!points?.items) throw points ? refuse("computedAttribute", { what, name: "points", expr: String(points.expr), line: points.line }, at) : refused();
    const n = points.items.length;
    return [n, c.tag === "line" ? n - 1 : n];
  };
  // Each call's points and segments in the sketch the file declared, in the order the builder drew them.
  let p0 = 0, s0 = 0;
  const owned = calls.map((c) => {
    const [n, m] = count(c);
    const own = { points: was.pointOrder.slice(p0, p0 + n), segments: was.segmentOrder.slice(s0, s0 + m) };
    p0 += n;
    s0 += m;
    return own;
  });
  if (p0 !== was.pointOrder.length || s0 !== was.segmentOrder.length) throw refused();

  const wasSegs = segmentsOf(was), nowSegs = segmentsOf(now), nowPts = pointsOf(now), wasPts = pointsOf(was);
  const structural = !sameValue(was.pointOrder, now.pointOrder) || !sameValue(was.segmentOrder, now.segmentOrder) || was.segmentOrder.some((id) => !sameValue(shapeOf(wasSegs[id]), shapeOf(nowSegs[id])));
  // With the same points and lines, a constraint the builder cannot hold is no edit of the calls.
  if (!structural && !sameValue([was.constraintOrder, Object.values(was.constraints ?? {})], [now.constraintOrder, Object.values(now.constraints ?? {})])) throw refused();

  // A call stays as written when what it drew is all there, as it was, and nothing new is joined to it.
  const usedBy = new Map<string, Set<string>>();
  for (const id of now.segmentOrder) for (const p of ends(nowSegs[id]!)) (usedBy.get(p) ?? usedBy.set(p, new Set()).get(p)!).add(id);
  const kept = owned.map((own) => {
    const segs = new Set(own.segments);
    return (
      own.points.every((p) => nowPts[p] && [...(usedBy.get(p) ?? [])].every((s) => segs.has(s))) &&
      own.segments.every((id) => nowSegs[id] && sameValue(shapeOf(wasSegs[id]), shapeOf(nowSegs[id])))
    );
  });

  /** Write a value of the call, or add its key. */
  const write = (c: SourceElement, name: string, from: unknown, to: unknown) => {
    if (sameValue(from, to)) return;
    const p = valueOf(c, name);
    if (p) edits.setWritten(p, what, name, from, to, at);
    else edits.write(edits.file.setProp(c, name, to));
  };
  /** A call written again: nothing in it may be computed, since the new call replaces it. */
  const literal = (c: SourceElement) => {
    for (const p of [...c.props, ...c.args.map((a, i) => ({ ...a, name: POSITIONAL[c.tag]?.[i] ?? String(i) }))]) {
      if (!p.literal) throw refuse("computedAttribute", { what, name: p.name, expr: String(p.expr), line: p.line ?? c.line }, at);
    }
    if (c.spread) throw refuse("spreadAttribute", { what, name: c.tag, spread: c.spread.expr, line: c.spread.line }, at);
  };
  const nameAt = (c: SourceElement) => c.start + c.callee.length - c.tag.length;

  calls.forEach((c, k) => {
    if (!kept[k]) return;
    const own = owned[k]!;
    if (c.tag === "circle") {
      const [center] = own.points, [seg] = own.segments;
      write(c, "center", pair(wasPts[center!]!), pair(nowPts[center!]!));
      write(c, "radius", wasSegs[seg!]!.radius, nowSegs[seg!]!.radius);
      return;
    }
    const points = own.points.map((id) => pair(nowPts[id]!));
    const from = own.points.map((id) => pair(wasPts[id]!));
    if (sameValue(from, points)) return;
    if (c.tag === "slot") throw refused();
    if (c.tag === "point") return void edits.setWritten(valueOf(c, "at")!, what, "at", from[0], points[0], at);
    if (c.tag === "polygon" || c.tag === "line") return void edits.setWritten(valueOf(c, "points")!, what, "points", from, points, at);
    const [a, b, d, e] = points as [[number, number], [number, number], [number, number], [number, number]];
    const near = (x: number, y: number) => Math.abs(x - y) < 1e-9;
    const box = near(a[1], b[1]) && near(b[0], d[0]) && near(d[1], e[1]) && near(e[0], a[0]) && b[0] > a[0] && d[1] > b[1];
    if (box) {
      const measure = (q: [number, number][]) => ({ size: [q[1]![0] - q[0]![0], q[2]![1] - q[1]![1]], center: [(q[0]![0] + q[1]![0]) / 2, (q[1]![1] + q[2]![1]) / 2], corner: q[0]! });
      const was4 = measure(from), to = measure(points);
      write(c, "size", was4.size, to.size);
      if (valueOf(c, "corner")) write(c, "corner", was4.corner, to.corner);
      else write(c, "center", was4.center, to.center);
      return;
    }
    // No rectangle says this shape: the call becomes the polyline it draws, if nothing in it is computed.
    literal(c);
    edits.write({ start: nameAt(c), end: c.end, text: `polygon(${edits.file.valueText(points)})` });
  });
  if (!structural) return;

  // What changed is written again, piece by piece, in the place of the first call each piece holds.
  const keptPoints = new Set(owned.filter((_, k) => kept[k]).flatMap((o) => o.points));
  const keptSegs = new Set(owned.filter((_, k) => kept[k]).flatMap((o) => o.segments));
  const changed = pieces(now.pointOrder.filter((p) => !keptPoints.has(p)), now.segmentOrder.filter((s) => !keptSegs.has(s)), now);
  const ownerOf = new Map<string, number>();
  owned.forEach((o, k) => [...o.points, ...o.segments].forEach((id) => ownerOf.set(id, k)));
  const texts = new Map<number, string[]>();
  const tail: string[] = [];
  for (const piece of changed) {
    const call = pieceCall(now, piece, py);
    if (call === null) throw refuse("callSketchDraws", { what }, at);
    const owners = [...piece.points, ...piece.segments].map((id) => ownerOf.get(id)).filter((k): k is number => k !== undefined);
    if (owners.length) (texts.get(Math.min(...owners)) ?? texts.set(Math.min(...owners), []).get(Math.min(...owners))!).push(call);
    else tail.push(call);
  }
  const last = calls.length - 1;
  if (tail.length && last >= 0 && !kept[last]) (texts.get(last) ?? texts.set(last, []).get(last)!).push(...tail.splice(0));
  calls.forEach((c, k) => {
    if (kept[k]) return;
    literal(c);
    const text = texts.get(k);
    if (text?.length) return void edits.write({ start: nameAt(c), end: c.end, text: text.join(".") });
    // The call goes, with the `.` that chains it and the space before that.
    let start = nameAt(c) - 1;
    while (start > 0 && /\s/.test(edits.source[start - 1]!)) start--;
    edits.write({ start, end: c.end, text: "" });
  });
  if (!tail.length) return;
  if (last >= 0) return void edits.write({ start: calls[last]!.end, end: calls[last]!.end, text: `.${tail.join(".")}` });
  // No call yet: the draw is the builder itself, `(s) => s` or `lambda s: s`.
  const draw = el.args[1];
  const text = draw ? edits.source.slice(draw.start, draw.end) : "";
  const bare = py ? /^lambda\s+([A-Za-z_]\w*)\s*:\s*\1$/ : /^\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>\s*\1$/;
  if (!draw || !bare.test(text.trim())) throw refused();
  edits.write({ start: draw.end, end: draw.end, text: `.${tail.join(".")}` });
}

/** A sketch as its builder's calls (`(s) => s` when it draws nothing yet), or null when it holds what no call says. */
export function sketchDraw(sketch: Sketch, py: boolean): string | null {
  const calls = piecesCalls(sketch, pieces(sketch.pointOrder, sketch.segmentOrder, sketch), py);
  if (!calls) return null;
  const head = py ? "lambda s: s" : "(s) => s";
  return calls.length ? `${head}.${calls.join(".")}` : head;
}
