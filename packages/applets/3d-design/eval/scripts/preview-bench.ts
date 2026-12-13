// THE PREVIEWS AGAINST THE EXACT BUILD (docs/research/3d-performance.md § wider previews). For each document, each edit
// a person makes (a size, a distance, a revolve's angle, a draft, a hole's diameter, a pattern's spacing, a fillet's
// radius, a sketch's dimension): the draw each preview makes from the last build (`provisionalResult`, one gate on at a
// time), how long it took, and how far each body it drew is from the edit's exact build on the real kernel (OCCT): the
// greatest distance between their boxes (the exact box is the B-rep's), and their volumes. The exact build is timed with the feature cache warm,
// and the mesh booleans start from the build's chains as the page makes them after a build lands (`--cold`: from nothing). A row whose exact build
// failed a feature the last build made is marked (`exactFailed`) and is no tolerance evidence.
//
//   npx tsx scripts/preview-bench.ts [--corpus] [--office <office.3d.tsx>] [--router <Router.3d.tsx>] [--max-edits 8] [--only <regexp>] [--cold] [--out preview-bench.json]
//
// Without --corpus: the probe documents (each preview on a small part), bracket40, 8 branches, the office and the
// router. With --corpus: the seed documents too (`rebuild-fingerprint.ts` seedDocuments).
import { writeFileSync } from "node:fs";
import { relative } from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { rebuild, type RebuildResult, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { provisionalResult, warmChains } from "@commandagi/app-3d-design/ui/model/provisional";
import { objectKey } from "@commandagi/app-3d-design/ui/model/mesh-boolean-thread";
import { loadMeshBooleans } from "@commandagi/app-3d-design/ui/model/mesh-boolean";
import type { MeshData } from "@commandagi/app-3d-design/ui/kernel/occ/api";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { benchDocuments } from "./bench-docs.js";
import { readThreeD } from "./read-code.js";
import { repo, seedDocuments } from "./rebuild-fingerprint.js";

const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const corpus = process.argv.includes("--corpus");
const maxEdits = Number(arg("--max-edits") ?? 8);
const out = arg("--out");
/** Only the documents whose name matches (a regular expression). */
const only = arg("--only") ? new RegExp(arg("--only")!) : null;
const cold = process.argv.includes("--cold");

const doc = (name: string, body: string) => documentOfGraph(runCodeSource({ path: `${name}.3d.tsx`, source: `export default () => (\n  <part name="${name}">\n${body}\n  </part>\n);\n`, inputs: {} }).graph);
const rect = (id: string, plane: string, x0: number, y0: number, x1: number, y1: number, extra = "") => `
    <sketch id="${id}" name="${id}" plane={{ type: "datum", plane: "${plane}" }}>
      <point id="${id}a" x={${x0}} y={${y0}} /><point id="${id}b" x={${x1}} y={${y0}} /><point id="${id}c" x={${x1}} y={${y1}} /><point id="${id}d" x={${x0}} y={${y1}} />
      <line id="${id}1" a="${id}a" b="${id}b" /><line id="${id}2" a="${id}b" b="${id}c" /><line id="${id}3" a="${id}c" b="${id}d" /><line id="${id}4" a="${id}d" b="${id}a" />
      ${extra}
    </sketch>`;

/** Small parts, one for each preview. */
export function probeDocuments(): { name: string; doc: ThreeDDocument }[] {
  return [
    // A plate extruded from a sketch with a dimension, a hole drilled, a pocket extruded from a second sketch (cut).
    { name: "probe: sketch plate, hole, pocket", doc: doc("Plate", `${rect("s1", "plane_xy", 0, 0, 60, 40, `<constraint id="w" kind="distance" entities={["s1a", "s1b"]} value={60} />`)}
    <extrude id="plate" profile={{ sketch: "s1" }} distance={8} operation="new" />
    <hole id="h" face={{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }} positions={[[15, 20, 8]]} diameter={6} through={true} style="simple" />
    ${rect("s2", "plane_xy", 35, 10, 50, 30)}
    <extrude id="pocket" profile={{ sketch: "s2" }} distance={4} reverse operation="cut" consumes={["plate"]} />`) },
    // Two-sided and drafted extrudes, alone.
    { name: "probe: two-sided extrude", doc: doc("Two", `${rect("s", "plane_xy", -10, -5, 10, 5)}
    <extrude id="e" profile={{ sketch: "s" }} distance={12} distance2={4} operation="new" />`) },
    { name: "probe: drafted extrude", doc: doc("Draft", `${rect("s", "plane_xy", -10, -5, 10, 5)}
    <extrude id="e" profile={{ sketch: "s" }} distance={12} draftAngle={0.1} operation="new" />`) },
    // A revolve of a rectangle about the sketch's y axis, three quarters round.
    { name: "probe: revolve", doc: doc("Rev", `${rect("s", "plane_xz", 10, 0, 20, 15)}
    <revolve id="r" profile={{ sketch: "s" }} axis={{ type: "datumAxis", axis: "Z" }} angle={4.71238898038469} operation="new" />`) },
    // A row of slots cut by a linear pattern, and a ring of holes by a circular pattern.
    { name: "probe: patterns", doc: doc("Pat", `<box id="bar" center={[40, 0, 5]} size={[100, 30, 10]} operation="new" />
    <box id="slot" center={[0, 0, 5]} size={[4, 20, 20]} operation="cut" consumes={["bar"]} />
    <linearPattern id="row" seedFeature="slot" direction={[1, 0, 0]} spacing={12} count={5} consumes={["bar"]} />
    <cylinder id="disc" center={[0, 80, 0]} axis={[0, 0, 1]} radius={30} height={6} operation="new" />
    <cylinder id="bolt" center={[20, 80, -1]} axis={[0, 0, 1]} radius={3} height={8} operation="cut" consumes={["disc"]} />
    <circularPattern id="ring" seedFeature="bolt" axis={{ type: "points", a: [0, 80, 0], b: [0, 80, 1] }} count={6} consumes={["disc"]} />`) },
    // A box with its vertical edges rounded and its top edges chamfered, and a drafted block.
    { name: "probe: fillet", doc: doc("Fillet", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <fillet id="f" radius={3} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />`) },
    { name: "probe: chamfer", doc: doc("Chamfer", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <chamfer id="c" distance={2} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1] } } }]} />`) },
    { name: "probe: draft", doc: doc("Drafted", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <draft id="d" faces={[{ kind: "face", select: { normal: [1, 0, 0] } }, { kind: "face", select: { normal: [-1, 0, 0] } }]} angle={0.08726646259971647} pullDirection={[0, 0, 1]} />`) },
    // Rounds made again on meshes after an edit: a boss's rim chamfered and its root rounded, the plate's bottom
    // chamfered and its corners rounded; a box shelled open at the top, and one notched first (a concave edge: it waits); a slot cut through all, its ends rounded.
    { name: "probe: rounds after an edit", doc: doc("Rounds", `<box id="p" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    <fillet id="corners" radius={4} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />
    <cylinder id="boss" center={[-12, 0, 10]} axis={[0, 0, 1]} radius={6} height={8} operation="add" consumes={["p"]} />
    <cylinder id="bore" center={[15, 0, -1]} axis={[0, 0, 1]} radius={4} height={20} operation="cut" consumes={["p"]} />
    <chamfer id="rim" distance={0.8} consumes={["p"]} edges={[{ kind: "edge", select: { geometry: "circle", inBox: { min: [-30, -20, 17.9], max: [30, 20, 18.1] } } }]} />
    <chamfer id="bottom" distance={0.5} consumes={["p"]} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, -1] } } }]} />
    <fillet id="root" radius={1.5} consumes={["p"]} edges={[{ kind: "edge", select: { createdBy: "boss", inBox: { min: [-30, -20, 9.9], max: [30, 20, 10.1] } } }]} />`) },
    { name: "probe: shell", doc: doc("Shelled", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <shell id="sh" thickness={2} consumes={["b"]} faces={[{ kind: "face", select: { normal: [0, 0, 1] } }]} />`) },
    { name: "probe: notched shell", doc: doc("Notched", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <box id="notch" center={[20, 0, 10]} size={[12, 10, 30]} operation="cut" consumes={["b"]} />
    <shell id="sh" thickness={2} consumes={["b"]} faces={[{ kind: "face", select: { normal: [0, 0, 1] } }]} />`) },
    // A beam into a hub (a plane meets a cylinder along its axis), a block's foot rounded (the ball rolls round its
    // corners), a block broken on every edge (three chamfers at each corner), a cup shelled (a cylinder offset in).
    { name: "probe: beam into a hub", doc: doc("Hub", `<cylinder id="hub" center={[-20, 0, 0]} axis={[0, 0, 1]} radius={8} height={10} operation="new" />
    <box id="beam" center={[0, 0, 5]} size={[40, 8, 10]} operation="add" consumes={["hub"]} />
    <fillet id="f" radius={2} consumes={["hub", "beam"]} edges={[{ kind: "edge", select: { createdBy: "beam", parallel: [0, 0, 1] } }]} />`) },
    { name: "probe: rolled foot", doc: doc("Foot", `<box id="base" center={[0, 0, 2]} size={[60, 40, 4]} operation="new" />
    <box id="block" center={[0, 0, 7]} size={[20, 16, 6]} operation="add" consumes={["base"]} />
    <fillet id="feet" radius={1} consumes={["base", "block"]} edges={[{ kind: "edge", select: { inBox: { min: [-12, -10, 3.9], max: [12, 10, 4.1] } } }]} />`) },
    { name: "probe: box rounded on top", doc: doc("TopRound", `<box id="a" center={[0, 0, 5]} size={[30, 20, 10]} operation="new" />
    <fillet id="top" radius={1.5} consumes={["a"]} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1] } } }]} />`) },
    { name: "probe: L rounded on top", doc: doc("L", `
    <sketch id="s" name="s" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="p1" x={0} y={0} /><point id="p2" x={30} y={0} /><point id="p3" x={30} y={10} /><point id="p4" x={10} y={10} /><point id="p5" x={10} y={30} /><point id="p6" x={0} y={30} />
      <line id="l1" a="p1" b="p2" /><line id="l2" a="p2" b="p3" /><line id="l3" a="p3" b="p4" /><line id="l4" a="p4" b="p5" /><line id="l5" a="p5" b="p6" /><line id="l6" a="p6" b="p1" />
      <constraint id="w" kind="distance" entities={["p1", "p2"]} value={30} />
    </sketch>
    <extrude id="l" profile={{ sketch: "s" }} distance={10} operation="new" />
    <fillet id="top" radius={1.5} consumes={["l"]} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1] } } }]} />`) },
    { name: "probe: broken block", doc: doc("Broken", `<box id="block" center={[0, 0, 5]} size={[30, 20, 10]} operation="new" />
    <chamfer id="break" distance={1} edges={[{ kind: "edge", select: { any: [{ parallel: [1, 0, 0] }, { parallel: [0, 1, 0] }, { parallel: [0, 0, 1] }] } }]} />`) },
    { name: "probe: shelled cup", doc: doc("Cup", `<cylinder id="cup" center={[0, 0, 0]} axis={[0, 0, 1]} radius={15} height={20} operation="new" />
    <shell id="sh" thickness={1.5} consumes={["cup"]} faces={[{ kind: "face", select: { normal: [0, 0, 1] } }]} />`) },
    { name: "probe: through-all cut", doc: doc("Through", `<box id="b" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    ${rect("s", "plane_xy", -4, -12, 4, 12)}
    <extrude id="slot" profile={{ sketch: "s" }} distance={1} through operation="cut" consumes={["b"]} />
    <fillet id="f" radius={1} consumes={["b"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1], inBox: { min: [-5, -13, -1], max: [5, 13, 11] } } }]} />`) },
  ];
}

/** The edits a person makes on `f`, each a new feature (or a new sketch), and what each is. */
export function editsOf(f: Feature): { edit: string; now: Feature }[] {
  const x = f as unknown as Record<string, unknown>;
  const scaled = (k: string, by: number) => ({ edit: `${f.type}.${k}`, now: { ...f, [k]: (x[k] as number) * by } as Feature });
  const out: { edit: string; now: Feature }[] = [];
  if (f.suppressed) return out;
  switch (f.type) {
    case "box":
      out.push({ edit: "box.size", now: { ...f, size: f.size.map((s) => s * 1.05) } as Feature });
      if (f.operation !== "new") out.push({ edit: "box.center (an operand moved)", now: { ...f, center: [f.center[0] + f.size[0] * 0.1, f.center[1], f.center[2]] } as Feature });
      break;
    case "cylinder":
    case "sphere":
      out.push(scaled("radius", 1.05));
      if (f.operation !== "new") out.push({ edit: `${f.type}.center (an operand moved)`, now: { ...f, center: [f.center[0] + f.radius * 0.2, f.center[1], f.center[2]] } as Feature });
      break;
    case "cone":
      out.push(scaled("height", 1.05));
      break;
    case "extrude":
      if (!f.through && !f.upToFace) out.push(scaled("distance", 1.05));
      if (f.distance2) out.push(scaled("distance2", 1.1));
      if (f.draftAngle) out.push(scaled("draftAngle", 1.2));
      break;
    case "revolve":
      out.push({ edit: "revolve.angle", now: { ...f, angle: Math.min(2 * Math.PI, f.angle) * 0.9 } as Feature });
      break;
    case "hole":
      out.push(scaled("diameter", 1.05));
      break;
    case "fillet":
      out.push(scaled("radius", 1.05));
      break;
    case "chamfer":
      out.push(scaled("distance", 1.05));
      break;
    case "draft":
      out.push(scaled("angle", 1.2));
      break;
    case "linearPattern":
      out.push(scaled("spacing", 1.05));
      break;
    case "circularPattern":
      if (f.count > 2) out.push({ edit: "circularPattern.count", now: { ...f, count: f.count - 1 } as Feature });
      break;
    case "sketch": {
      const c = Object.values(f.sketch.constraints ?? {}).find((k) => typeof (k as { value?: unknown }).value === "number" && (k as { value: number }).value > 0) as { id: string; value: number } | undefined;
      if (c) out.push({ edit: "sketch.dimension", now: { ...f, sketch: { ...f.sketch, constraints: { ...f.sketch.constraints, [c.id]: { ...c, value: c.value * 1.03 } } } } as Feature });
      break;
    }
  }
  return out;
}

const boundsOf = (m: MeshData) => {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let c = 0; c < 3; c++) (b[c] = Math.min(b[c]!, m.positions[i + c]!)), (b[c + 3] = Math.max(b[c + 3]!, m.positions[i + c]!));
  return b;
};
/** A closed mesh's volume (divergence theorem). */
export function meshVolume(m: MeshData): number {
  let v = 0;
  const p = (i: number) => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(m.indices[t]!), p(m.indices[t + 1]!), p(m.indices[t + 2]!)];
    v += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  return Math.abs(v);
}

export interface Measured {
  doc: string;
  edit: string;
  feature: string;
  preview: "predicted" | "mesh-boolean";
  /** Drawn: the bodies drawn; else why not. */
  drawn: number;
  previewMs: number;
  exactMs: number;
  /** The greatest distance between a drawn body's box and its exact box (mm), and that over the body's diagonal. */
  boundsMm: number;
  boundsRel: number;
  /** The greatest |preview volume / exact volume − 1| of a drawn body. */
  volumeRel: number;
  /**
   * How far the drawn vertices are from the exact B-rep's surface (mm, the greatest over up to 300 of them: the ones
   * the draw moved, or every vertex of a mesh boolean's), and how far the last build's vertices are: what the screen
   * shows when nothing is drawn before the build.
   */
  surfaceMm: number;
  staleMm: number;
  /** The fastener pieces the draw seated again and moved. */
  pieces: number;
  /**
   * A drag's next frame: the same edit once more, drawn with what the booleans kept from the first (the steps before
   * the edited one are not made again). NaN for a prediction, or where it did not draw.
   */
  dragMs: number;
  /**
   * Features the exact build failed that the last build made (its own error): the draw is compared with a body the
   * kernel did not finish, so the row is no evidence of tolerance either way.
   */
  exactFailed: string[];
}

/**
 * Every edit tried, drawn or not: whether a fillet, a chamfer or a shell comes after the edited step in its body (what
 * the mesh booleans start from the last build's body for), and whether either preview drew it.
 */
export const attempts: { doc: string; edit: string; feature: string; roundsAfter: boolean; drew: boolean; why?: string }[] = [];

/** Each edit of `d` under each gate, against the exact build. */
export async function measureDocument(name: string, d: ThreeDDocument, kernel: Awaited<ReturnType<typeof getKernel>>, gcs: unknown, limit = maxEdits): Promise<Measured[]> {
  const booleans = await loadMeshBooleans();
  const cache = new FeatureCache<StepEntry>();
  const base = rebuild(d, kernel as never, undefined, { cache });
  if (Object.keys(base.errors).length && base.bodies.length === 0) return [];
  for (const m of base.meshes) void m.mesh;
  // A feature that made a body a fastener stack bears on is its own kind of edit: the stack is seated again.
  const borne = new Set(base.bodies.filter((b) => b.featureIds.length && base.bodies.some((p) => p.bearsOn?.includes(b.id))).map((b) => b.featureIds[0]!));
  const edits = Object.values(d.features).flatMap((f) => editsOf(f).map((e) => ({ ...e, edit: borne.has(f.id) ? `${e.edit} (a fastener bears on it)` : e.edit, feature: f.id })));
  // Spread over the kinds of edit: each kind once before any kind twice.
  const byKind = new Map<string, typeof edits>();
  for (const e of edits) byKind.set(e.edit, [...(byKind.get(e.edit) ?? []), e]);
  const picked: typeof edits = [];
  for (let round = 0; picked.length < limit && [...byKind.values()].some((l) => l.length > round); round++)
    for (const l of byKind.values()) if (l[round] && picked.length < limit) picked.push(l[round]!);
  const rows: Measured[] = [];
  for (const e of picked) {
    // A field a parameter binds is edited as the editor edits it: the parameter and the field together.
    const was = d.features[e.feature] as unknown as Record<string, unknown>, now = e.now as unknown as Record<string, unknown>;
    const parameters = d.parameters && Object.fromEntries(Object.entries(d.parameters).map(([k, p]) => {
      const bound = p.bindings?.find((b) => b.target === e.feature && b.field in now && !same(was[b.field], now[b.field]));
      return [k, bound ? { ...p, value: now[bound.field] as number } : p];
    }));
    // A field an expression drives is not a person's edit of that field.
    if (Object.values(d.parameters ?? {}).some((p) => p.expression && p.bindings?.some((b) => b.target === e.feature && !same(was[b.field], now[b.field])))) continue;
    const after = { ...d, ...(parameters ? { parameters } : {}), features: { ...d.features, [e.feature]: e.now } } as ThreeDDocument;
    let exact: RebuildResult | null = null, exactMs = 0;
    const lineage = base.bodies.find((b) => b.featureIds.includes(e.feature))?.featureIds ?? [];
    const roundsAfter = lineage.slice(lineage.indexOf(e.feature) + 1).some((id) => ["fillet", "chamfer", "shell"].includes(d.features[id]?.type ?? ""));
    const attempt: (typeof attempts)[number] = { doc: name, edit: e.edit, feature: e.feature, roundsAfter, drew: false };
    attempts.push(attempt);
    for (const preview of ["predicted", "mesh-boolean"] as const) {
      booleans.clear();
      // As the page does after a build lands (`../src/ui/store/document.ts` `builtOf`): the build's chains are made
      // while nothing else is asked, so the edit's first frame starts from them. `--cold` leaves them out.
      if (preview === "mesh-boolean" && !cold)
        for (const c of warmChains(d, base, { gcs: gcs as never }))
          try {
            booleans.chain(c.steps, c.body);
            if (c.outside) booleans.prepare({ outside: c.outside, outsideKey: objectKey(c.outside) }, c.body, c.rounds);
          } catch {
            // The edit's own chain says why.
          }
      const t0 = performance.now();
      const draw = provisionalResult(d, after, base, preview === "predicted" ? { predict: true } : { meshBooleans: booleans, gcs: gcs as never, why: (reason) => void (attempt.why = reason) });
      const previewMs = performance.now() - t0;
      let dragMs = NaN;
      if (draw && preview === "mesh-boolean") {
        const next = editsOf(e.now).find((x) => x.edit === e.edit.replace(/ \(a fastener bears on it\)$/, ""));
        if (next) {
          const t2 = performance.now();
          const again = provisionalResult(d, { ...after, features: { ...after.features, [e.feature]: next.now } } as ThreeDDocument, base, { meshBooleans: booleans, gcs: gcs as never });
          if (again) dragMs = performance.now() - t2;
        }
      }
      // A fastener's piece moves with its stack's seat on the bodies drawn (no feature made it): measured with the draw.
      const drawn = draw?.drawn.filter((b) => b.how === preview || (b.how === "moved" && !b.featureIds.length)) ?? [];
      const pieces = drawn.filter((b) => b.how === "moved").length;
      if (drawn.length === pieces) continue;
      if (!drawn.length) continue;
      attempt.drew = true;
      if (!exact) {
        const t1 = performance.now();
        exact = rebuild(after, kernel as never, undefined, { cache });
        for (const m of exact.meshes) void m.mesh;
        exactMs = performance.now() - t1;
      }
      let boundsMm = 0, boundsRel = 0, volumeRel = 0, surfaceMm = 0, staleMm = 0;
      for (const b of drawn) {
        const mine = draw!.result.meshes.find((m) => m.id === b.id)?.mesh;
        const theirs = exact.meshes.find((m) => m.id === b.id);
        const shape = exact.bodies.find((x) => x.id === b.id)?.shape;
        if (!mine || !theirs || shape === undefined) {
          (boundsMm = Infinity), (boundsRel = Infinity), (volumeRel = Infinity);
          continue;
        }
        // The exact box is the B-rep's: the kernel's own display triangles fall inside a curved face.
        const box = exact.occ.getBounds(shape as never);
        const pb = boundsOf(mine), eb = [...box.min, ...box.max];
        const diag = Math.hypot(eb[3]! - eb[0]!, eb[4]! - eb[1]!, eb[5]! - eb[2]!);
        const dev = Math.max(...pb.map((x, i) => Math.abs(x - eb[i]!)));
        boundsMm = Math.max(boundsMm, dev);
        boundsRel = Math.max(boundsRel, dev / diag);
        const ev = exact.occ.getVolume(shape as never);
        volumeRel = Math.max(volumeRel, Math.abs(meshVolume(mine) / ev - 1));
        const old = base.meshes.find((m) => m.id === b.id)?.mesh;
        const far = (m: MeshData, vs: number[]) =>
          Math.max(0, ...vs.map((v) => exact!.occ.distanceToBoundary(shape as never, [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!])));
        const sample = (vs: number[]) => vs.filter((_, i) => i % Math.max(1, Math.ceil(vs.length / 300)) === 0);
        if (b.how === "mesh-boolean" || b.how === "moved" || !old || old.positions.length !== mine.positions.length) {
          // The vertices the triangles use (a face drawn anew leaves its old points unused).
          surfaceMm = Math.max(surfaceMm, far(mine, sample([...new Set(mine.indices)].sort((x, y) => x - y))));
          if (old) staleMm = Math.max(staleMm, far(old, sample([...Array(old.positions.length / 3).keys()])));
        } else {
          const movedVerts = [...Array(mine.positions.length / 3).keys()].filter((v) => [0, 1, 2].some((c) => mine.positions[v * 3 + c] !== old.positions[v * 3 + c]));
          const vs = sample(movedVerts);
          surfaceMm = Math.max(surfaceMm, far(mine, vs));
          staleMm = Math.max(staleMm, far(old, vs));
        }
      }
      const exactFailed = Object.keys(exact.errors).filter((id) => !(id in base.errors));
      rows.push({ doc: name, edit: e.edit, feature: e.feature, preview, drawn: drawn.length, previewMs, exactMs, boundsMm, boundsRel, volumeRel, surfaceMm, staleMm, pieces, dragMs, exactFailed });
    }
  }
  return rows;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/**
 * Within tolerance: the box within 1e-3 of the diagonal, the volume within 1 %, and the drawn vertices on the exact
 * surface within 0.05 mm or nearer it than the last build's; never where the exact build failed.
 */
const within = (r: Measured) => !r.exactFailed.length && r.boundsRel <= 1e-3 && r.volumeRel <= 0.01 && (r.surfaceMm <= 0.05 || r.surfaceMm < r.staleMm);
const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]! : NaN);
const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

if (import.meta.url === `file://${process.argv[1]}`) {
  const kernel = await getKernel();
  const { createNodePlaneGcs } = await import("@commandagi/gcs-core/node");
  const gcs = await createNodePlaneGcs();
  const docs: { name: string; doc: ThreeDDocument }[] = [...probeDocuments()];
  for (const b of await benchDocuments({ office: arg("--office"), router: arg("--router") })) docs.push({ name: b.name, doc: b.doc });
  if (corpus)
    for (const path of seedDocuments()) {
      try {
        docs.push({ name: relative(repo, path), doc: await readThreeD(path) });
      } catch {
        // A document that does not read headless (a placed file, a data file it names) is left out.
      }
    }
  const rows: Measured[] = [];
  let failed = 0;
  for (const { name, doc: d } of docs) {
    if (only && !only.test(name)) continue;
    try {
      rows.push(...(await measureDocument(name, d, kernel, gcs)));
    } catch (err) {
      failed++;
      if (!corpus) console.error(name, err);
    }
  }
  // Per preview and kind of edit: how many drew, the preview's and the exact build's median and 95th percentile, and
  // how far the draws were: the share within tolerance (bounds within 1e-3 of the diagonal, volume within 1 %).
  const summary: Record<string, unknown> = {};
  for (const preview of ["predicted", "mesh-boolean"]) {
    const kinds = [...new Set(rows.filter((r) => r.preview === preview).map((r) => r.edit))];
    for (const kind of kinds) {
      const rs = rows.filter((r) => r.preview === preview && r.edit === kind);
      summary[`${preview} ${kind}`] = {
        drawn: rs.length,
        previewMs: { p50: r3(pct(rs.map((r) => r.previewMs), 0.5)), p95: r3(pct(rs.map((r) => r.previewMs), 0.95)) },
        exactMs: { p50: r3(pct(rs.map((r) => r.exactMs), 0.5)), p95: r3(pct(rs.map((r) => r.exactMs), 0.95)) },
        boundsRel: { p50: r3(pct(rs.map((r) => r.boundsRel), 0.5)), max: r3(Math.max(...rs.map((r) => r.boundsRel))) },
        volumeRel: { p50: r3(pct(rs.map((r) => r.volumeRel), 0.5)), max: r3(Math.max(...rs.map((r) => r.volumeRel))) },
        surfaceMm: { p50: r3(pct(rs.map((r) => r.surfaceMm), 0.5)), max: r3(Math.max(...rs.map((r) => r.surfaceMm))) },
        staleMm: { p50: r3(pct(rs.map((r) => r.staleMm), 0.5)), max: r3(Math.max(...rs.map((r) => r.staleMm))) },
        withinTolerance: rs.filter(within).length,
        exactFailed: rs.filter((r) => r.exactFailed.length).length,
        beforeBuild: rs.filter((r) => r.previewMs < r.exactMs).length,
      };
    }
  }
  // The draws that seated fastener stacks again: their pieces are among the bodies measured.
  const seats = rows.filter((r) => r.pieces > 0);
  summary["fastener seats"] = {
    draws: seats.length, pieces: seats.reduce((n, r) => n + r.pieces, 0),
    previewMs: { p50: r3(pct(seats.map((r) => r.previewMs), 0.5)), p95: r3(pct(seats.map((r) => r.previewMs), 0.95)) },
    exactMs: { p50: r3(pct(seats.map((r) => r.exactMs), 0.5)), p95: r3(pct(seats.map((r) => r.exactMs), 0.95)) },
    boundsRel: { max: r3(Math.max(0, ...seats.map((r) => r.boundsRel))) },
    withinTolerance: seats.filter(within).length,
  };
  // The edits of a solid step (not a round's own) that a later fillet, chamfer or shell follows in their body: how many
  // drew, within tolerance, how fast against the build; by group.
  const after = attempts.filter((a) => a.roundsAfter && !["fillet", "chamfer", "shell", "draft"].includes(a.edit.split(".")[0]!));
  const group = (doc: string) => (doc === "bracket40" ? "bracket40" : doc.startsWith("8 branches") ? "branches" : doc.startsWith("probe") ? "probes" : doc.startsWith("office") ? "office" : doc.startsWith("Router") ? "router" : "corpus");
  const followed: Record<string, unknown> = {};
  for (const g of ["bracket40", "branches", "probes", "office", "router", "corpus"]) {
    const tried = after.filter((a) => group(a.doc) === g);
    const drew = new Set(tried.filter((a) => a.drew).map((a) => `${a.doc}|${a.edit}|${a.feature}`));
    const rs = rows.filter((r) => r.preview === "mesh-boolean" && drew.has(`${r.doc}|${r.edit}|${r.feature}`));
    followed[g] = {
      tried: tried.length, drawn: drew.size,
      // The booleans run off the page's thread and race the build: a draw counts only where it lands first; a drag's
      // next frames start from what the booleans kept.
      beforeBuild: rs.filter((r) => r.previewMs < r.exactMs).length,
      dragBeforeBuild: rs.filter((r) => r.dragMs < r.exactMs).length,
      dragMs: { p50: r3(pct(rs.map((r) => r.dragMs).filter(Number.isFinite), 0.5)), p95: r3(pct(rs.map((r) => r.dragMs).filter(Number.isFinite), 0.95)) },
      withinTolerance: rs.filter(within).length,
      // A row whose exact build failed (the kernel's own error, new with the edit) is no tolerance evidence.
      exactFailed: rs.filter((r) => r.exactFailed.length).length,
      previewMs: { p50: r3(pct(rs.map((r) => r.previewMs), 0.5)), p95: r3(pct(rs.map((r) => r.previewMs), 0.95)) },
      exactMs: { p50: r3(pct(rs.map((r) => r.exactMs), 0.5)), p95: r3(pct(rs.map((r) => r.exactMs), 0.95)) },
      surfaceMm: { max: r3(Math.max(0, ...rs.map((r) => r.surfaceMm))) },
      // Why the others wait, by the first words of the reason (the mesh booleans' own, or "not drawn": no preview
      // takes the edit).
      waits: Object.fromEntries(
        [...tried.filter((a) => !a.drew).reduce((m, a) => {
          const why = (a.why ?? "not drawn").replace(/\s*[{(].*$/, "");
          return m.set(why, (m.get(why) ?? 0) + 1);
        }, new Map<string, number>())].sort((a, b) => b[1] - a[1]),
      ),
    };
  }
  summary["edits a later round follows"] = followed;
  const report = { documents: docs.length, failed, rows: rows.length, summary, large: rows.filter((r) => !r.doc.startsWith("probe") && !r.doc.includes("/")) };
  console.log(JSON.stringify(report, null, 1));
  if (out) writeFileSync(out, JSON.stringify({ ...report, all: rows, attempts }, null, 1));
}
