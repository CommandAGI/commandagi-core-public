// WHAT A DEFORMATION IN THE EDITOR WRITES TO THE CODE (docs/formats.md § a 3D document's rods): a permanent change, and
// only that. A rod bent past its yield has a rest shape other than its points: its points become that rest shape (laid
// where the rod lies), one edit of the `<rod>`. A cloth or rod point pinned where a force drag let it go becomes a pin of
// its binding. A deformation that springs back changes no rest shape and writes nothing: no hidden state.
import type { DynamicsBinding, PinnedVertex } from "@commandagi/3d-core/dynamics";
import type { Feature, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import type { ParticleView } from "./engine-world";

/** How far a rest shape must move (mm, at any point) to be a permanent change: below it, the rod sprang back. */
export const PERMANENT_MM = 0.05;

/** A number as the code keeps it: to a hundredth of a millimetre. */
const mm = (x: number) => Math.round(x * 100) / 100 || 0;

/**
 * The edit a rod's permanent bend makes: its points (or strands) at its rest shape now, when that rest shape is more
 * than {@link PERMANENT_MM} from the one the world was built with; else null. A rod of a placed file is its file's and
 * is not written here.
 */
export function rodBendEdit(world: ParticleView, featureId: string, builtRest: number[][][]): Partial<Feature> | null {
  if (featureId.includes("/")) return null;
  const rest = world.rodRest(featureId);
  if (!rest) return null;
  const moved = rest.some((s, k) => s.some((p, i) => Math.hypot(p[0]! - builtRest[k]![i]![0]!, p[1]! - builtRest[k]![i]![1]!, p[2]! - builtRest[k]![i]![2]!) > PERMANENT_MM));
  if (!moved) return null;
  const pts = rest.map((s) => s.map((p) => p.map(mm) as Vec3));
  return (pts.length === 1 ? { points: pts[0] } : { strands: pts }) as Partial<Feature>;
}

/**
 * The document's dynamics with a cloth's vertex pinned at a point (mm): its binding's pins gain `{ vertex, at }` (one
 * pin a vertex; a pin of it already there is replaced).
 */
export function pinClothVertex(doc: ThreeDDocument, featureId: string, vertex: number, at: Vec3): ThreeDDocument["dynamics"] {
  const dyn = doc.dynamics ?? {};
  const bindings = [...(dyn.bindings ?? [])];
  const k = bindings.findIndex((b) => b.feature === featureId && b.solver === "cloth");
  const pin: PinnedVertex = { vertex, at: at.map(mm) as Vec3 };
  const base: DynamicsBinding = k >= 0 ? bindings[k]! : { feature: featureId, solver: "cloth" };
  const pins = (base.pins ?? []).filter((p) => (typeof p === "number" ? p : p.vertex) !== vertex);
  const next = { ...base, pins: [...pins, pin] };
  if (k >= 0) bindings[k] = next;
  else bindings.push(next);
  return { ...dyn, bindings };
}

/**
 * The edit a rod's point pinned where a force drag let it go makes (Shift): the `<rod>`'s pins gain `{ strand, along,
 * at }`, its distance along its strand's rest shape and where it is now (one pin within half a node's spacing of it is
 * replaced). `index` is its node in the rod's set. Null for a rod of a placed file, which is its file's.
 */
export function rodPinEdit(world: ParticleView, doc: ThreeDDocument, featureId: string, index: number): Partial<Feature> | null {
  const f = doc.features[featureId];
  const meta = world.compiled.rods.find((r) => r.featureId === featureId);
  const rest = world.rodRest(featureId);
  if (f?.type !== "rod" || !meta || !rest) return null;
  const strand = meta.strands.findIndex(([first, n]) => index >= first && index < first + n);
  const at = world.particleAt(meta.sceneId, index);
  if (strand < 0 || !at) return null;
  const s = rest[strand]!, node = index - meta.strands[strand]![0];
  let along = 0;
  for (let i = 1; i <= node; i++) along += Math.hypot(s[i]![0]! - s[i - 1]![0]!, s[i]![1]! - s[i - 1]![1]!, s[i]![2]! - s[i - 1]![2]!);
  const pins = (f.pins ?? []).filter((p) => (p.strand ?? 0) !== strand || Math.abs(p.along - along) > meta.segment / 2);
  return { pins: [...pins, { ...(strand ? { strand } : {}), along: mm(along), at: at.map(mm) as Vec3 }] } as Partial<Feature>;
}

/**
 * The edit a rod end's socket makes (Touch, and any principal's `seat` or pull): the end held at `port` (a reference of
 * the document's ports, `bb/e12`), or, with null, no longer held (pulled out). A rod of the document is its `<rod>`'s
 * `from` or `to`; a lead of a placed file is the placement's `ends` (the file is its own and is not written). A rod laid
 * between its ends that loses one keeps where it lies (`strand`, mm) as its points. Null when nothing changes.
 */
export function connectorEdit(doc: ThreeDDocument, featureId: string, end: "from" | "to", port: string | null, strand?: readonly (readonly number[])[]): { feature: string; patch: Partial<Feature> } | null {
  const slash = featureId.indexOf("/");
  if (slash < 0) {
    const f = doc.features[featureId];
    if (f?.type !== "rod") return null;
    if (port !== null) return f[end]?.port === port ? null : { feature: featureId, patch: { [end]: { port } } as Partial<Feature> };
    if (!f[end]?.port) return null;
    const laid = !f.points && !f.strands && !f.file;
    return { feature: featureId, patch: { [end]: undefined, ...(laid && strand ? { points: strand.map((p) => p.map(mm) as Vec3) } : {}) } as Partial<Feature> };
  }
  const placement = featureId.slice(0, slash), lead = featureId.slice(slash + 1), f = doc.features[placement];
  if (f?.type !== "externalPart") return null;
  const ends: Record<string, { from?: { port?: string }; to?: { port?: string } }> = { ...((f as { ends?: Record<string, { from?: { port?: string }; to?: { port?: string } }> }).ends ?? {}) };
  const now = ends[lead]?.[end]?.port ?? null;
  if (now === port) return null;
  const mine = { ...(ends[lead] ?? {}) };
  if (port === null) delete mine[end];
  else mine[end] = { port };
  if (Object.keys(mine).length) ends[lead] = mine;
  else delete ends[lead];
  return { feature: placement, patch: { ends: Object.keys(ends).length ? ends : undefined } as Partial<Feature> };
}
