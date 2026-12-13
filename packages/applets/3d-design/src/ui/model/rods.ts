/**
 * A 3D DOCUMENT'S RODS AND PORTS, WHERE THEY ARE (docs/formats.md § a 3D document's rods): each `<port>` of the
 * document and of the files it places (moved with their placements, a row of ports one per member), each placed
 * component's pads as ports, and each `<rod>` of the document and of its placed files as its strands in the
 * document's space (mm) with its ends resolved to where they are held. The viewport draws the rods from this, the rod
 * tool offers the ports, and the simulation compiler (`sim/compile.ts`) makes the rods' scene from it.
 *
 * A rod with no points is laid between its two ends: from each end along the direction it leaves it (out of a
 * socket, along a pad's normal), a cubic curve whose length is the rod's `length` or its ends' distance × (1 + slack),
 * and, at a socket, the part of it inside the socket down its axis.
 */
import type { Port, RodEnd, RodFeature, RodHold, RodPin, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import { documentPads } from "@commandagi/3d-core/terminals";
import { resolveDatumPlanes } from "@commandagi/3d-core/datum-planes";
import { SEAT_COS, SEAT_REACH } from "@commandagi/world/sim-rod.js";

/** A placed 3D document as the rebuild placed it: its file, its placement, and the ids its bodies have here. */
export interface PlacedDocument {
  /** The placement's id here (`bb`; a placement inside a placed file: `bb/clip`). */
  id: string;
  doc: ThreeDDocument;
  placement: { position: Vec3; quaternion: [number, number, number, number]; scale: number };
  /** The id each body (or the feature that made it) of the file has in this document's rebuild. */
  bodyOf: Record<string, string>;
  /** Where its rods' ends are held here, by the rod's id in its file (`ExternalPartRef.ends`). */
  ends?: Record<string, { from?: RodEnd; to?: RodEnd }>;
}

/** A port where it is: its reference (`a12`, `bb/a12`, `U1/3`), the body it moves with, and how it holds. */
export interface PortFrame {
  ref: string;
  body?: string;
  /** @unit mm */
  at: Vec3;
  /** The direction a rod leaves it, or into a socket. */
  axis: Vec3;
  hold: RodHold;
  depth?: number;
  retention?: number;
}

/** A rod end where it is held: its hold, the body it moves with, the point and the axis (into a socket; else the way the rod leaves). */
export interface ResolvedEnd {
  hold: RodHold;
  body?: string;
  /** @unit mm */
  at: Vec3;
  axis: Vec3;
  depth?: number;
  retention?: number;
  /** The port it is held at, when it is one. */
  port?: string;
}

/** A rod where it is: its feature (`j1`, or in a placed file `r1/leg1`), its strands (mm), its material and its ends. */
export interface RodGeom {
  featureId: string;
  name: string;
  strands: Vec3[][];
  material?: string;
  section?: RodFeature["section"];
  up?: Vec3;
  segment?: number;
  from?: ResolvedEnd;
  to?: ResolvedEnd;
  /** Its strands are laid between its ends (it has no points of its own). */
  laid: boolean;
  /** Its points held still, each where it is held in the document's space (mm). */
  pins?: RodPin[];
  /** Its strands are guides (`RodFeature.guides`). */
  guides?: boolean;
}

/**
 * A rod's strands read from its `file` (an OBJ's polylines, mm); null when it is not read yet. A placed file's rods come
 * with their `file` re-pointed from the open document's folder (`./nested-parts.ts` rebasedPlacements).
 */
export type RodFileStrands = (rod: RodFeature) => Vec3[][] | { error: string } | null;
const NO_FILES: RodFileStrands = () => null;
const NOT_WAITING = (_body: string): string | undefined => undefined;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** v turned by quaternion q [x, y, z, w]. */
export function turn(q: readonly number[], v: Vec3): Vec3 {
  const [x, y, z, w] = q as [number, number, number, number];
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
}
const placePoint = (p: PlacedDocument["placement"], v: Vec3): Vec3 => add(turn(p.quaternion, mul(v, p.scale || 1)), p.position);

/** A body's move in the editor (`<body transform>`: its pivot taken to `position`, turned and scaled about it), or none. */
export type BodyMove = (bodyId: string | undefined) => { point: (v: Vec3) => Vec3; dir: (v: Vec3) => Vec3 } | null;
/** The moves of a document's bodies, from their `transform`. */
export function bodyMoves(doc: ThreeDDocument): BodyMove {
  return (id) => {
    const t = id !== undefined ? doc.bodyMeta?.[id]?.transform : undefined;
    if (!t) return null;
    return { point: (v) => add(t.position as Vec3, turn(t.quaternion, mul(sub(v, t.pivot as Vec3), t.scale || 1))), dir: (v) => turn(t.quaternion, v) };
  };
}
const NO_MOVE: BodyMove = () => null;

/** The members of a port (a row of `count`, named `<id><first>` … along `dir`, a pitch more after each `groups`). */
export function portMembers(port: Port): { ref: string; at: Vec3 }[] {
  const count = port.count ?? 1;
  if (count === 1) return [{ ref: port.id, at: port.at }];
  const dir = unit(port.dir ?? [1, 0, 0]), pitch = port.pitch ?? 2.54, first = port.first ?? 1, out: { ref: string; at: Vec3 }[] = [];
  for (let k = 0; k < count; k++) {
    const gaps = port.groups ? Math.floor(k / port.groups) : 0;
    out.push({ ref: `${port.id}${first + k}`, at: add(port.at, mul(dir, pitch * (k + gaps))) });
  }
  return out;
}

/** A document's own ports in its own frame (the placement applied by the caller). */
function ownPorts(doc: ThreeDDocument): PortFrame[] {
  const out: PortFrame[] = [];
  for (const p of doc.ports ?? [])
    for (const m of portMembers(p))
      out.push({ ref: m.ref, ...(p.body ? { body: p.body } : {}), at: m.at, axis: unit(p.axis ?? [0, 0, 1]), hold: p.hold, ...(p.depth !== undefined ? { depth: p.depth } : {}), ...(p.retention !== undefined ? { retention: p.retention } : {}) });
  return out;
}

/**
 * Every port of the document: its own, each placed file's (`<placement>/<port>`, moved with it and on the body it
 * has here), and each placed component's pads (`<placement>/<pad>`, soldered, along the board's normal).
 */
export function documentPorts(doc: ThreeDDocument, placed: readonly PlacedDocument[], moves: BodyMove = NO_MOVE): PortFrame[] {
  // A port moves with its body's move in the editor (`<body transform>`).
  const moved = (p: PortFrame): PortFrame => {
    const m = moves(p.body);
    return m ? { ...p, at: m.point(p.at), axis: unit(m.dir(p.axis)) } : p;
  };
  const out = ownPorts(doc).map(moved);
  for (const pl of placed)
    for (const p of ownPorts(pl.doc)) {
      const body = p.body !== undefined ? pl.bodyOf[p.body] ?? pl.bodyOf[pl.id] : pl.bodyOf[pl.id];
      out.push(moved({ ...p, ref: `${pl.id}/${p.ref}`, at: placePoint(pl.placement, p.at), axis: unit(turn(pl.placement.quaternion, p.axis)), ...(body ? { body } : {}) }));
    }
  // A placed component's pads: on their layer's plane, (u, v) along its x axis and normal × x, the rod leaving along
  // the plane's normal.
  if (Object.values(doc.features).some((f) => f.type === "externalPart" && f.footprint)) {
    const planes = resolveDatumPlanes(doc);
    // A pad whose layer plane is not there is the rebuild's refusal to report (per component), not this list's: a
    // document whose pads cannot be read offers no pad ports.
    let pads: ReturnType<typeof documentPads> = [];
    try {
      pads = documentPads(doc);
    } catch {
      pads = [];
    }
    for (const pad of pads) {
      const f = doc.features[pad.producer];
      if (f?.type !== "externalPart" || pad.terminal === undefined) continue;
      const pl = planes.get(pad.plane) ?? doc.planes[pad.plane];
      if (!pl) continue;
      const n = unit(pl.normal as Vec3), x = unit(pl.xAxis as Vec3), y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
      out.push({ ref: `${pad.producer}/${pad.terminal}`, at: add(add(pl.origin as Vec3, mul(x, pad.at[0])), mul(y, pad.at[1])), axis: n, hold: "solder" });
    }
  }
  return out;
}

/** The direction a rod leaves an end: out of a socket (against its axis), else along the axis. */
const leaving = (e: ResolvedEnd): Vec3 => (e.hold === "insert" ? mul(e.axis, -1) : e.axis);

/** A cubic from a to b leaving a along ta and arriving at b along tb, its control arms k long: its points. */
function cubic(a: Vec3, ta: Vec3, b: Vec3, tb: Vec3, k: number, n: number): Vec3[] {
  const c1 = add(a, mul(ta, k)), c2 = sub(b, mul(tb, k)), out: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([0, 1, 2].map((d) => u * u * u * a[d]! + 3 * u * u * t * c1[d]! + 3 * u * t * t * c2[d]! + t * t * t * b[d]!) as Vec3);
  }
  return out;
}
const polyLength = (pts: Vec3[]) => pts.slice(1).reduce((s, p, i) => s + len(sub(p, pts[i]!)), 0);

/**
 * A rod laid between two ends with its length: inside each socket down its axis to 0.8 of its depth, then from each
 * mouth along the way it leaves it, a cubic whose arms are found so its length is the rod's (bisection).
 */
export function layBetween(from: ResolvedEnd, to: ResolvedEnd, length: number | undefined, slack: number): Vec3[] {
  const a = from.at, b = to.at, d = len(sub(b, a));
  const want = length ?? d * (1 + slack);
  const ta = unit(leaving(from)), tb = mul(unit(leaving(to)), -1);
  const n = 32;
  let lo = 0, hi = Math.max(want, d) * 2;
  for (let i = 0; i < 60; i++) {
    const k = (lo + hi) / 2;
    if (polyLength(cubic(a, ta, b, tb, k, n)) < want) lo = k;
    else hi = k;
  }
  const curve = cubic(a, ta, b, tb, (lo + hi) / 2, n);
  const inside = (e: ResolvedEnd) => (e.hold === "insert" && e.depth ? [add(e.at, mul(e.axis, 0.8 * e.depth))] : []);
  return [...inside(from), ...curve, ...inside(to).reverse()];
}

/** An end as it is held: at a port (by its reference), or on a body where the strand's end is drawn. */
function resolveEnd(end: RodEnd | undefined, ports: Map<string, PortFrame>, point: Vec3 | undefined, along: Vec3 | undefined, bodyOf: (id: string) => string | undefined, waiting: (body: string) => string | undefined = NOT_WAITING): ResolvedEnd | { error: string; pending?: true } | undefined {
  if (!end) return undefined;
  if (end.port !== undefined) {
    const p = ports.get(end.port);
    if (!p) return { error: `its end is at port ${end.port}, which is no port here` };
    return { hold: p.hold, ...(p.body ? { body: p.body } : {}), at: p.at, axis: p.axis, ...(p.depth !== undefined ? { depth: p.depth } : {}), ...(p.retention !== undefined ? { retention: p.retention } : {}), port: end.port };
  }
  if (end.body !== undefined) {
    if (!point || !along) return { error: `its end is held on body ${end.body} where it is drawn, and it has no points` };
    const body = bodyOf(end.body);
    if (!body) {
      // A body of a placed file the page has not loaded yet (a mesh placement's `mesh_<id>`) is not missing: the hold
      // resolves once the file arrives, so the rod waits with it.
      const placement = waiting(end.body);
      if (placement !== undefined) return { error: `its end is held on body ${end.body}, which the placement ${placement} makes once its file is loaded`, pending: true };
      return { error: `its end is held on body ${end.body}, which is no body here` };
    }
    return { hold: end.hold ?? "solder", body, at: point, axis: along };
  }
  return { error: "an end names a port or a body" };
}

/**
 * The body an id names in a rebuild: a body's own id, else the body a feature made (through each body's lineage, as a
 * cloth's collision group is found): an end held on the feature `scalp` is held on the body `mesh_scalp` it placed.
 */
export function bodiesById(bodies: Iterable<string | { id: string; featureIds?: readonly string[] }>): (id: string) => string | undefined {
  const own = new Set<string>(), made = new Map<string, string>();
  for (const b of bodies) {
    const { id, featureIds = [] } = typeof b === "string" ? { id: b } : b;
    own.add(id);
    for (const f of featureIds) if (!made.has(f)) made.set(f, id);
  }
  return (id) => (own.has(id) ? id : made.get(id));
}

/**
 * A document's rods where they are, and the reason each rod that cannot be placed is not. `bodyOfId`: bodiesById.
 * `waiting(body)`: the placement whose file is not loaded yet that makes `body`, if any. A rod that waits for a file (its
 * strands file, or a body such a placement makes) is in `pending` too: it is not a failure, and it resolves on arrival.
 */
export function documentRods(doc: ThreeDDocument, placed: readonly PlacedDocument[], ports: readonly PortFrame[], bodyOfId: (id: string) => string | undefined, moves: BodyMove = NO_MOVE, files: RodFileStrands = NO_FILES, waiting: (body: string) => string | undefined = NOT_WAITING): { rods: RodGeom[]; errors: Record<string, string>; pending: string[] } {
  const byRef = new Map(ports.map((p) => [p.ref, p]));
  const rods: RodGeom[] = [], errors: Record<string, string> = {}, pending: string[] = [];
  const one = (f: RodFeature, id: string, place: (v: Vec3) => Vec3, ends: { from?: RodEnd; to?: RodEnd }, ownEnds: { from?: RodEnd; to?: RodEnd }, portsHere: Map<string, PortFrame>, bodyOf: (id: string) => string | undefined) => {
    if (f.suppressed) return;
    let own = f.strands ?? (f.points ? [f.points] : []);
    if (f.file !== undefined) {
      const read = files(f);
      if (!read) return void (errors[id] = `its strands are in ${f.file}, which is not read yet`, pending.push(id));
      if ("error" in read) return void (errors[id] = `its strands are in ${f.file}: ${read.error}`);
      if (!read.length) return void (errors[id] = `${f.file} has no polylines (\`l\` records)`);
      own = read;
    }
    const drawn = own.map((s) => s.map(place));
    // Each end: the placement's (resolved here), else the file's own (resolved in its own ports).
    const endOf = (which: "from" | "to") => {
      const over = ends[which], strand = drawn[0], pt = strand && (which === "from" ? strand[0] : strand[strand.length - 1]);
      const along = strand && strand.length > 1 ? unit(which === "from" ? sub(strand[1]!, strand[0]!) : sub(strand[strand.length - 2]!, strand[strand.length - 1]!)) : undefined;
      return over ? resolveEnd(over, byRef, pt, along, bodyOfId, waiting) : resolveEnd(ownEnds[which], portsHere, pt, along, bodyOf, portsHere === byRef ? waiting : NOT_WAITING);
    };
    const from = endOf("from"), to = endOf("to");
    for (const e of [from, to]) if (e && "error" in e) {
      errors[id] = e.error;
      if (e.pending) pending.push(id);
      return;
    }
    const F = from as ResolvedEnd | undefined, T = to as ResolvedEnd | undefined;
    let strands = drawn, laid = false;
    if (!strands.length) {
      if (!F || !T) return void (errors[id] = "a rod has points, strands, or both ends to be laid between");
      strands = [layBetween(F, T, f.length, f.slack ?? 0.15)];
      laid = true;
    }
    if (strands.some((s) => s.length < 2)) return void (errors[id] = "each strand has two points or more");
    const pins = (f.pins ?? []).map((p) => ({ ...p, at: place(p.at) }));
    rods.push({ featureId: id, name: f.name || id, strands, ...(f.material ? { material: f.material } : {}), ...(f.section ? { section: f.section } : {}), ...(f.up ? { up: f.up } : {}), ...(f.segment ? { segment: f.segment } : {}), ...(F ? { from: F } : {}), ...(T ? { to: T } : {}), laid, ...(pins.length ? { pins } : {}), ...(f.guides ? { guides: true } : {}) });
  };
  // A rod moves with the body its first end is held on (a lead with its part), as that body is moved in the editor.
  const withMove = (body: string | undefined, place: (v: Vec3) => Vec3) => {
    const m = moves(body);
    return m ? (v: Vec3) => m.point(place(v)) : place;
  };
  for (const f of Object.values(doc.features))
    if (f.type === "rod") one(f, f.id, withMove(f.from?.body, (v) => v), {}, { from: f.from, to: f.to }, byRef, bodyOfId);
  for (const pl of placed) {
    // The file's own ports, under its references here.
    const own = new Map<string, PortFrame>();
    for (const p of ports) if (p.ref.startsWith(`${pl.id}/`)) own.set(p.ref.slice(pl.id.length + 1), p);
    for (const f of Object.values(pl.doc.features))
      if (f.type === "rod") {
        const body = f.from?.body !== undefined ? pl.bodyOf[f.from.body] ?? pl.bodyOf[pl.id] : pl.bodyOf[pl.id];
        one(f, `${pl.id}/${f.id}`, withMove(body, (v) => placePoint(pl.placement, v)), pl.ends?.[f.id] ?? {}, { from: f.from, to: f.to }, own, (b) => pl.bodyOf[b] ?? pl.bodyOf[pl.id]);
      }
  }
  return { rods, errors, pending };
}

/**
 * How near (mm) a free lead's tip must come to a free socket's mouth to be put in it (the engine's own rule for a `seat`,
 * world/sim-rod.js SEAT_REACH and SEAT_COS), and how far it is pulled out to come out.
 */
export const SNAP_MM = SEAT_REACH * 1000;
export const UNSNAP_MM = 4;

/**
 * Where a placed part's free leads are held after it is moved (a resistor dragged into a breadboard): each rod of its
 * file whose last end its file leaves free goes into the nearest free socket whose mouth is within {@link SNAP_MM} of
 * its tip and which it points into (within 45°); a lead held in a socket here comes out when its tip is moved more than
 * {@link UNSNAP_MM} from it. Returns the placement's `ends` as they should be (undefined: none), or null when they do
 * not change.
 */
export function snapLeads(doc: ThreeDDocument, placementId: string, rods: readonly RodGeom[], ports: readonly PortFrame[], placedFile: ThreeDDocument): Record<string, { from?: RodEnd; to?: RodEnd }> | undefined | null {
  const f = doc.features[placementId];
  if (f?.type !== "externalPart") return null;
  const ends: Record<string, { from?: RodEnd; to?: RodEnd }> = { ...(f.ends ?? {}) };
  const held = new Set(rods.flatMap((r) => [r.from?.port, r.to?.port].filter((p): p is string => !!p)));
  let changed = false;
  for (const lead of Object.values(placedFile.features)) {
    if (lead.type !== "rod" || lead.to) continue;
    const r = rods.find((x) => x.featureId === `${placementId}/${lead.id}`);
    const strand = r?.strands[0];
    if (!r || !strand || strand.length < 2) continue;
    const tip = strand[strand.length - 1]!, dir = unit(sub(tip, strand[strand.length - 2]!));
    const current = ends[lead.id]?.to?.port;
    if (current) {
      const p = ports.find((x) => x.ref === current);
      if (!p || len(sub(tip, p.at)) > UNSNAP_MM) {
        delete ends[lead.id];
        changed = true;
      }
      continue;
    }
    let best: PortFrame | null = null, bestD = SNAP_MM;
    for (const p of ports) {
      if (p.hold !== "insert" || held.has(p.ref)) continue;
      const d = len(sub(tip, p.at)), aligned = dir[0] * p.axis[0] + dir[1] * p.axis[1] + dir[2] * p.axis[2];
      if (d <= bestD && aligned >= SEAT_COS) {
        best = p;
        bestD = d;
      }
    }
    if (best) {
      ends[lead.id] = { to: { port: best.ref } };
      held.add(best.ref);
      changed = true;
    }
  }
  if (!changed) return null;
  return Object.keys(ends).length ? ends : undefined;
}

/**
 * A rod's `file` as the placed-file loader reads it (`./nested-parts.ts`): a reference to the file with the importer
 * `strands`, so its cache key is not a mesh's of the same file (`<externalPart path="hair.obj">` draws its triangles).
 */
export function rodFileRef(f: RodFeature): import("@commandagi/3d-core/types").ExternalPartRef {
  return { id: f.id, type: "externalPart", name: f.name, path: f.file, importer: "strands", placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" } as unknown as import("@commandagi/3d-core/types").ExternalPartRef;
}
/** Whether a reference the loader reads is a rod's strands file. */
export const isRodFileRef = (ref: { importer?: string }): boolean => (ref.importer as string | undefined) === "strands";
