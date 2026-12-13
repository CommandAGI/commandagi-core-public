// A document's ready groups (docs/local-platform.md § kernels, the scheduler): its features split into branches that may
// be built apart, each with the branches whose bodies it reads. The scheduler (packages/domain/world/kernel-scheduler.js)
// places them; the 3D service's split build (eval/src/split-build.ts) runs them.
//
// What a feature reads is what the feature cache says it reads (`./rebuild.ts` stepKeyer, narrowStep): the features it
// names (`featureDependencies`, `consumes` among them), and the bodies. A new body that names nothing (a primitive, a
// sketch on a base plane and what extrudes it) starts a branch. A feature that names features of one branch continues
// it; one that names two or more joins them in a group of its own. A feature that reads the bodies without naming them
// (a cut or a pick with no `consumes`), or whose reads are not stated (sheet metal, a placed document, a mesh modifier),
// reads every branch before it: the groups after it are one. Pure: no kernel.
import { consumesBodyState, evaluationOrder, featureDependencies } from "@commandagi/3d-core/feature-graph";
import type { Id } from "@commandagi/3d-core/ids";
import type { AssemblyData, Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { boundDocument } from "@commandagi/3d-core/parameters";
import { bodyName, bodyPartNumber, declaredBodyId } from "@commandagi/3d-core/body-names";
import { selects } from "@commandagi/3d-core/design-checks";

export interface ReadyGroup {
  id: string;
  /** Its features, in evaluation order. */
  features: Id[];
  /** The groups whose bodies it reads. */
  reads: string[];
}

/** The feature types whose reads the feature cache states (`./rebuild.ts` NARROW_TYPES). */
const STATED: ReadonlySet<string> = new Set([
  "sketch", "datumPlane", "datumAxis", "datumPoint",
  "box", "cylinder", "sphere", "cone", "extrude", "revolve", "sweep", "loft", "coil", "rib",
  "fillet", "chamfer", "shell", "draft", "hole", "thread", "offsetFaces", "deleteFace", "fullRound", "dome",
  "combine", "split", "mirror", "copyBody", "transform", "scale", "linearPattern", "circularPattern", "pathPattern",
  "import",
]);

/** Whether `f` reads the bodies that stand when it runs, beyond what it names. */
function readsUnnamed(f: Feature): boolean {
  if (!STATED.has(f.type)) return true;
  const named = (f as { consumes?: Id[] }).consumes;
  if (named?.length) return false;
  if (consumesBodyState(f)) return true;
  const op = (f as { operation?: unknown }).operation;
  return op !== undefined && op !== "new";
}

export function readyGroups(doc: ThreeDDocument): ReadyGroup[] {
  const groups: ReadyGroup[] = [];
  const groupOf = new Map<Id, ReadyGroup>();
  /** Groups a later group read: a feature that continues one of them starts a group of its own. */
  const closed = new Set<ReadyGroup>();
  for (const id of evaluationOrder(doc)) {
    const f = doc.features[id];
    if (!f || f.suppressed) continue;
    const named = new Set<ReadyGroup>();
    for (const dep of featureDependencies(f)) {
      const g = groupOf.get(dep);
      if (g) named.add(g);
    }
    // Reads every body so far: every group before it.
    if (readsUnnamed(f)) for (const g of groups) named.add(g);
    let into: ReadyGroup;
    if (named.size === 1 && !closed.has([...named][0]!)) into = [...named][0]!;
    else {
      into = { id: `g${groups.length}`, features: [], reads: [...named].map((g) => g.id) };
      for (const g of named) closed.add(g);
      groups.push(into);
    }
    into.features.push(id);
    groupOf.set(id, into);
  }
  return groups;
}

/**
 * The document's fields no build reads: what a check, a drawing, a bill or the view reads after the build. An edit of
 * one reaches no body (the document's own products are pending at every edit, `editResults`).
 */
const NOT_BUILT: ReadonlySet<string> = new Set([
  "presentation", "name", "description", "checks", "accepted", "permitted", "drawings", "views", "backdrop", "lighting",
  "items", "assemblySteps", "products", "annotations", "environment",
]);

/** The bodies a stack places, by id: its screw, its washer and its nut (`@commandagi/3d-core/fasteners` `fastenerSpec`). */
const piecesOf = (stack: { id: string }) => [stack.id, `${stack.id}.washer`, `${stack.id}.nut`];

/**
 * The bodies or features a stack's `clamped` and `receiver` name, as the fasteners check selects them (`selects`: an id,
 * a name, a part number or a glob of one): each feature and each body row (`bodyMeta`) of the document, by its id, its
 * name and its part number as the bill reads them. A selector no body of this document matches may name a body of a
 * placed file (its name or part number is that file's): every placement (`externalPart`) is reached then. One that
 * matches nothing and the document places nothing names nothing.
 */
function namedBodies(doc: ThreeDDocument, stack: { clamped?: readonly string[]; receiver?: string }): Id[] {
  const out: Id[] = [];
  const candidates = [
    ...Object.keys(doc.features).map((id) => ({ id, featureIds: [id] })),
    ...Object.keys(doc.bodyMeta ?? {}).map((id) => ({ id, featureIds: [id.split(":")[0]!] })),
  ];
  for (const sel of [...(stack.clamped ?? []), ...(stack.receiver ? [stack.receiver] : [])]) {
    let found = false;
    for (const c of candidates) {
      const partNumber = bodyPartNumber(doc, c);
      if (c.id === sel || selects(sel, { id: c.id, declared: declaredBodyId(doc, c), name: bodyName(doc, c), ...(partNumber ? { partNumber } : {}) })) {
        out.push(c.id as Id);
        found = true;
      }
    }
    if (!found) for (const f of Object.values(doc.features)) if (f.type === "externalPart") out.push(f.id);
  }
  return out;
}

/** The parts the mates (`assembly.mates`) hold together with `parts`, at any depth: the solve may move each of them. */
function matedWith(docs: readonly ThreeDDocument[], parts: Iterable<Id>): Set<Id> {
  const out = new Set(parts);
  for (let grew = true; grew; ) {
    grew = false;
    for (const d of docs)
      for (const m of d.assembly?.mates ?? [])
        if (out.has(m.a) !== out.has(m.b)) (out.add(m.a), out.add(m.b), (grew = true));
  }
  return out;
}

const byId = <T extends { id: string }>(list: readonly T[] | undefined) => new Map((list ?? []).map((x) => [x.id, x] as const));
/** The ids of the entries of two lists that differ (added, removed or changed). */
function changedIds<T extends { id: string }>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] {
  const ma = byId(a), mb = byId(b), out: T[] = [];
  for (const id of new Set([...ma.keys(), ...mb.keys()]))
    if (JSON.stringify(ma.get(id)) !== JSON.stringify(mb.get(id))) out.push(...[ma.get(id), mb.get(id)].filter((x): x is T => !!x));
  return out;
}

/** The features whose fields the parameters bind: the bound document's (`boundDocument`), so a parameter's change is the change of each field it drives. */
function boundFeatures(doc: ThreeDDocument): ThreeDDocument["features"] {
  return Object.values(doc.parameters ?? {}).some((p) => p.bindings?.length) || Object.values(doc.features).some((f) => f.declaredBy?.host?.bind?.length) ? boundDocument(doc).features : doc.features;
}

/**
 * The features an edit from `was` to `now` may change (the result contract's `editResults` `reached`): each feature
 * added, removed or changed, and every feature of each ready group that reads its group, at any depth, in either
 * document. A feature outside them makes its bodies to the byte as before, as the feature cache keys it.
 *
 * What the features read is compared as the build reads it:
 *  - a parameter reaches the fields it binds (the features are compared bound, `boundDocument`: an expression's change
 *    is the change of every parameter it moves), and a code part whose inputs it binds reaches every feature that part
 *    declared (its run makes them again);
 *  - a fastener stack reaches its pieces (by their body ids: `<id>`, `<id>.washer`, `<id>.nut`) and the bodies its
 *    `clamped` and `receiver` name where the document says which; a `<library>` reaches every stack's pieces (their
 *    data and mass);
 *  - a changed body row (`bodyMeta`: a body's place, material or name) reaches the feature that made the body, and a
 *    changed name or engineering row every stack's pieces too (a stack names what it bears on by name or part number);
 *  - a plane (`planes`) reaches the features that name it (a sketch on it, a datum plane from it) and the parts held on
 *    it (`assembly.planar`); a planar mate reaches its part; a part held on a datum plane the edit reaches is reached;
 *  - a mate (`assembly.mates`) reaches the two parts it holds and every part the mates hold with them (the solve may
 *    move each), and an electrical connection the two parts it joins;
 *  - the placed units (`placements`) reach no body: a unit is drawn from its definition, and no build reads it;
 *  - the fields no build reads ({@link NOT_BUILT}: the checks, the drawings, the bill's items, the views) reach nothing.
 *
 * Undefined (every body) when the edit changed anything else of the document, whose readers no build states (the scene,
 * the scene constraints, the standard parts, the skins …). A fastener's piece is reached by id; it is reached too when a body it bears on is
 * (`editResults` reads that from the answer's `bearsOn`).
 */
export function editReach(was: ThreeDDocument, now: ThreeDDocument): Set<Id> | undefined {
  if (was === now) return new Set();
  const rest = (d: ThreeDDocument) => {
    const other: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d)) if (k !== "features" && k !== "bodyMeta" && k !== "parameters" && k !== "fasteners" && k !== "library" && k !== "planes" && k !== "assembly" && k !== "placements" && !NOT_BUILT.has(k)) other[k] = v;
    const { mates: _m, planar: _p, electrical: _e, ...assembly } = (d.assembly ?? {}) as AssemblyData;
    other.assembly = assembly;
    return JSON.stringify(other);
  };
  if (rest(was) !== rest(now)) return undefined;
  const changed = new Set<Id>();
  const extra = new Set<Id>();
  const fa = was.parameters === now.parameters ? was.features : boundFeatures(was), fb = was.parameters === now.parameters ? now.features : boundFeatures(now);
  for (const id of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    const a = fa[id as Id], b = fb[id as Id];
    if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) changed.add(id as Id);
  }
  // A parameter that binds a code part's inputs: the part runs again, and what it declared is made again.
  if (was.parameters !== now.parameters && JSON.stringify(was.parameters ?? {}) !== JSON.stringify(now.parameters ?? {}))
    for (const doc of [was, now])
      for (const [name, p] of Object.entries(doc.parameters ?? {})) {
        if (JSON.stringify(was.parameters?.[name]) === JSON.stringify(now.parameters?.[name]) && !p.expression) continue;
        for (const b of p.bindings ?? [])
          if (b.field.startsWith("inputs.") && doc.features[b.target as Id]?.declaredBy?.id === b.target)
            for (const f of Object.values(doc.features)) if (f.declaredBy?.id === b.target) changed.add(f.id);
      }
  // The planes: the features that name a changed one, and the parts held on it.
  const planes = new Set<Id>();
  if (was.planes !== now.planes)
    for (const id of new Set([...Object.keys(was.planes ?? {}), ...Object.keys(now.planes ?? {})]))
      if (JSON.stringify(was.planes?.[id as Id]) !== JSON.stringify(now.planes?.[id as Id])) planes.add(id as Id);
  if (planes.size)
    for (const doc of [was, now])
      for (const f of Object.values(doc.features)) if (featureDependencies(f).some((d) => planes.has(d))) changed.add(f.id);
  for (const m of changedIds(was.assembly?.planar, now.assembly?.planar)) changed.add(m.component);
  for (const m of changedIds(was.assembly?.mates, now.assembly?.mates)) (changed.add(m.a), changed.add(m.b));
  for (const c of changedIds(
    (was.assembly?.electrical?.connections ?? []).map((c, i) => ({ id: String(i), ...c })),
    (now.assembly?.electrical?.connections ?? []).map((c, i) => ({ id: String(i), ...c })),
  )) (changed.add(c.from.component), changed.add(c.to.component));
  for (const id of matedWith([was, now], [...changed].filter((id) => was.features[id]?.type === "externalPart" || now.features[id]?.type === "externalPart"))) changed.add(id);
  const allPieces = () => {
    for (const doc of [was, now]) for (const s of doc.fasteners ?? []) for (const p of piecesOf(s)) extra.add(p as Id);
  };
  const rows = (d: ThreeDDocument) => (d.bodyMeta ?? {}) as Record<string, { name?: unknown; engineering?: unknown }>;
  if (was.bodyMeta !== now.bodyMeta)
    for (const body of new Set([...Object.keys(rows(was)), ...Object.keys(rows(now))])) {
      const a = rows(was)[body], b = rows(now)[body];
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      changed.add(body.split(":")[0] as Id);
      extra.add(body as Id);
      if (JSON.stringify(a?.name) !== JSON.stringify(b?.name) || JSON.stringify(a?.engineering) !== JSON.stringify(b?.engineering)) allPieces();
    }
  if (was.fasteners !== now.fasteners) {
    const byId = (d: ThreeDDocument) => new Map((d.fasteners ?? []).map((s) => [s.id, s] as const));
    const a = byId(was), b = byId(now);
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const sa = a.get(id), sb = b.get(id);
      if (JSON.stringify(sa) === JSON.stringify(sb)) continue;
      for (const [doc, s] of [[was, sa], [now, sb]] as const) {
        if (!s) continue;
        for (const p of piecesOf(s)) extra.add(p as Id);
        for (const body of namedBodies(doc, s)) extra.add(body);
      }
    }
  }
  if (JSON.stringify(was.library ?? null) !== JSON.stringify(now.library ?? null)) allPieces();
  const reached = new Set<Id>();
  const groupsOf = [readyGroups(was), readyGroups(now)];
  // A part held on a datum plane the edit reaches is placed again on it (the rebuild applies the planar mates first),
  // and what reads it is reached in turn.
  for (let grew = true; grew; ) {
    grew = false;
    for (const groups of groupsOf) {
      const hit = new Set(groups.filter((g) => g.features.some((f) => changed.has(f))));
      for (let more = true; more; ) {
        more = false;
        for (const g of groups) if (!hit.has(g) && g.reads.some((r) => [...hit].some((h) => h.id === r))) (hit.add(g), (more = true));
      }
      for (const g of hit) for (const f of g.features) reached.add(f);
    }
    for (const id of changed) reached.add(id);
    for (const doc of [was, now])
      for (const m of doc.assembly?.planar ?? [])
        if ((reached.has(m.plane) || planes.has(m.plane)) && !changed.has(m.component)) (changed.add(m.component), (grew = true));
    if (grew) for (const id of matedWith([was, now], [...changed].filter((id) => was.features[id]?.type === "externalPart" || now.features[id]?.type === "externalPart"))) changed.add(id);
  }
  for (const id of extra) reached.add(id);
  return reached;
}
