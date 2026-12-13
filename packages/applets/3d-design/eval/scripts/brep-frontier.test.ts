// Exact continuation across a BRep boundary (docs/research/3d-performance.md § exact continuation across a BRep
// boundary). A worker that hands a body to another worker hands it as BRep text (`OccApi.exportBREP`, what
// `placedBuildOf` keeps and `restoredPlaced` reads back). This test asks whether the far side, continuing the document
// from that text, makes what one uninterrupted rebuild makes: the same BRep text to the byte, or only the same volume.
//
// For each body (a document's first features, the "prefix") and each downstream operation:
//   clean         the whole document rebuilt in kernel A, uninterrupted;
//   continuation  the prefix rebuilt in kernel A, each body written with exportBREP, then a document of `import` (brep)
//                 features and the same downstream features rebuilt in kernel B (a second OCCT instance, as a worker
//                 loads its own), and again in kernel A itself ("same kernel").
// Compared: each body's BRep text (exact), else its volume, area and face count; the STEP export of the result; whether
// the downstream feature refuses and with what words; and the face a signature pick finds on the prefix body.
// The table of what holds is the expected data: a kernel change that alters it fails here by name. Real kernel; nothing
// mocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild, type RebuildResult, type StepState } from "@commandagi/app-3d-design/ui/model/rebuild";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { faceSignature, resolveFacesAcross, type AmbiguousRef } from "@commandagi/app-3d-design/ui/model/topology";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { settledBytes } from "@commandagi/app-3d-design/ui/model/frontier";
import type { TopoRef, Vec3 } from "@commandagi/3d-core/types";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { getKernel, type NodeKernel } from "../src/kernel.js";
import { loadOcct } from "../src/occ.js";

/** A body: its prefix features, where a face pick finds its top, and an edge point (two faces at distance 0). */
interface Body {
  prefix: string[];
  top: Vec3;
  edge: Vec3;
}

const BODIES: Record<string, Body> = {
  // Centred on the origin: every face has a twin across a plane through zero, where a reread BRep writes -0.
  symmetric: {
    prefix: [`<box id="body" center={[0, 0, 0]} size={[40, 30, 20]} operation="new" />`],
    top: [5, 0, 10],
    edge: [0, 15, 10],
  },
  // Two boxes that meet on a face at x = 0, fused: the fuse makes the faces that lay on one another one interface.
  coincident: {
    prefix: [
      `<box id="body" center={[-10, 0, 0]} size={[20, 30, 20]} operation="new" />`,
      `<box id="half" center={[10, 0, 0]} size={[20, 30, 20]} operation="add" />`,
    ],
    top: [5, 0, 10],
    edge: [5, 15, 10],
  },
  // A box and its mirror about the YZ plane: two bodies, each the other's reflection.
  mirror: {
    prefix: [
      `<box id="body" center={[12, 0, 0]} size={[16, 30, 20]} operation="new" />`,
      `<mirror id="twin" plane={{ type: "datum", plane: "plane_yz" }} keepOriginal />`,
    ],
    top: [12, 0, 10],
    edge: [12, 15, 10],
  },
  // A hub fused with an end cylinder: OCCT's fuse raises its first argument's tolerances in place (feature-cache.test.ts,
  // the paddle). Its `mutated` variant writes the prefix body after a later fuse has used it as its first argument.
  operand: {
    prefix: [
      `<box id="body" center={[7, 0, 1.5]} size={[30, 16, 3]} operation="new" />`,
      `<cylinder id="end" center={[-8, 0, 0]} axis={[0, 0, 1]} radius={8} height={3} operation="add" />`,
    ],
    top: [7, 0, 3],
    edge: [7, 8, 3],
  },
};

/** The downstream features, as the clean document and the continuation both write them after the prefix. */
const OPS: Record<string, (b: Body) => string[]> = {
  // A slot whose floor is the tool's bottom and whose top lies on the body's top face (coincident faces in the cut).
  cut: (b) => [`<box id="op" center={[0, 0, ${b.top[2] - 5}]} size={[50, 6, 10]} operation="cut" />`],
  fillet: () => [`<fillet id="op" radius={0.5} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1] } } }]} />`],
  shell: () => [`<shell id="op" thickness={1} faces={[{ kind: "face", select: { normal: [0, 0, 1] } }]} />`],
  // Select a face by a signature pick (as a click captures it), sketch on it, extrude onto it.
  "face-extrude": (b) => onFace(b.top, `normal: [0, 0, 1]`),
  // The same with a pick on an edge and no normal: two faces in two planes match it equally, and the sketch's mount is
  // refused (`ops/build.ts` resolvePlaneFrame). The row tests that the refusal is the same after a continuation.
  "ambiguous-pick": (b) => onFace(b.edge, ""),
  // Nothing downstream: the result is the prefix body itself, written again (BRep and STEP).
  export: () => [],
};

function onFace(p: Vec3, more: string): string[] {
  const sig = `{ point: [${p.join(", ")}]${more ? `, ${more}` : ""} }`;
  return [
    `<sketch id="pad" plane={{ type: "face", ref: { kind: "face", signature: ${sig} } }}>`,
    ...[[-2, -2], [2, -2], [2, 2], [-2, 2]].map(([x, y], i) => `  <point id="p${i}" x={${x}} y={${y}} />`),
    ...[0, 1, 2, 3].map((i) => `  <line id="l${i}" a="p${i}" b="p${(i + 1) % 4}" />`),
    `</sketch>`,
    `<extrude id="op" profile={{ sketch: "pad" }} distance={5} operation="add" />`,
  ];
}

const docOf = (lines: string[]) =>
  documentOfGraph(runCodeSource({ path: "Frontier.3d.tsx", inputs: {}, source: `export default () => (\n  <part name="frontier">\n${lines.map((l) => `    ${l}`).join("\n")}\n  </part>\n);\n` }).graph);

/** Kernel B: a second OCCT instance with its own memory, as a worker on the far side of the boundary loads. */
async function secondKernel(): Promise<NodeKernel> {
  const [gcs, occt] = await Promise.all([createNodePlaneGcs(), loadOcct()]);
  return { occ: new OccApiImpl(occt), gcs } as NodeKernel;
}

/** STEP text without its header's time stamp and the translator's count of the exports this session made. */
const stepOf = (k: NodeKernel, shapes: unknown[]) =>
  (k.occ.exportSTEP(shapes as never, true) ?? "").replace(/FILE_NAME\(.*?\);/s, "").replace(/(Open CASCADE STEP translator [\d.]+) [\d.]+/g, "$1");

interface Outcome {
  breps: string[];
  measures: { volume: number; area: number; faces: number }[];
  step: string;
  errors: Record<string, string>;
}

function outcome(k: NodeKernel, r: RebuildResult): Outcome {
  return {
    breps: r.bodies.map((b) => k.occ.exportBREP!(b.shape) ?? ""),
    measures: r.bodies.map((b) => ({ volume: k.occ.getVolume(b.shape), area: k.occ.getSurfaceArea(b.shape), faces: k.occ.getFaces(b.shape).length })),
    step: stepOf(k, r.bodies.map((b) => b.shape)),
    errors: r.errors,
  };
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** A BRep text read back and written again in `k`. */
const reread = (k: NodeKernel, text: string) => k.occ.exportBREP!(k.occ.importBREP(text)[0]!) ?? "";

/** The text read back and written until it no longer changes, and how many crossings that took (a mirror's: two). */
function settled(k: NodeKernel, text: string): { text: string; crossings: number } {
  let crossings = 0;
  for (let next = reread(k, text); next !== text && crossings < 8; next = reread(k, text)) {
    text = next;
    crossings++;
  }
  return { text, crossings };
}

/**
 * One row of the table: how a continuation compares to the clean rebuild. `exact`: the same BRep text; `reread-equal`:
 * the same text once both are read back and written until they settle (the difference is only how a reread writes
 * what it read: the signed zeros); `volume-equal`: the same volume, area and face count; else `differs`.
 */
function classify(k: NodeKernel, clean: Outcome, cont: Outcome): string {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((t, i) => t === y[i]);
  const brep = same(clean.breps, cont.breps)
    ? "exact"
    : same(clean.breps.map((t) => settled(k, t).text), cont.breps.map((t) => settled(k, t).text))
      ? "reread-equal"
      : clean.measures.length === cont.measures.length &&
          clean.measures.every((m, i) => close(m.volume, cont.measures[i]!.volume) && close(m.area, cont.measures[i]!.area) && m.faces === cont.measures[i]!.faces)
        ? "volume-equal"
        : "differs";
  const step = clean.step === cont.step ? "exact" : "differs";
  const refused = Object.keys(clean.errors).length || Object.keys(cont.errors).length;
  const refusal = !refused ? "none" : JSON.stringify(clean.errors) === JSON.stringify(cont.errors) ? "same" : "differs";
  return `brep=${brep} step=${step} refusal=${refusal}`;
}

/** What a signature pick finds on the bodies: the face (its place in its body and where it is), or the refusal. */
function pickOn(k: NodeKernel, shapes: unknown[], ref: TopoRef): string {
  const refused: AmbiguousRef[] = [];
  const found = resolveFacesAcross(k.occ, shapes as never, [ref], refused);
  if (refused.length) return `ambiguous ${refused[0]!.bestScore.toFixed(6)}/${refused[0]!.secondScore.toFixed(6)}`;
  const [[body, faces] = [] as never] = [...found];
  if (!faces?.length) return "none";
  const sig = faceSignature(k.occ, faces[0]!);
  const index = k.occ.getFaces(body).findIndex((f) => k.occ.isSame?.(f, faces[0]!) ?? false);
  return `body ${shapes.indexOf(body)} face ${index} at ${sig.point.map((c) => (Object.is(c, -0) ? "-0" : c.toFixed(9))).join(",")}`;
}

// The observed classification (2026-11-22, OCCT 8 occt-wasm). Per body and downstream feature: `brep` the bodies'
// BRep text after it (exact, reread-equal, volume-equal, differs: `classify`), `step` the STEP export of the result,
// `refusal` whether the feature's error is the same; `uninterrupted replay` whether the clean rebuild, run twice in
// each kernel, is one text. `picks`: a signature pick on the prefix body as held and as read back, and how many
// crossings a body's text takes to stop changing. A change of the kernel that moves any of these fails here.
const EXPECTED = {
  table: {
    "symmetric | cut | uninterrupted replay": "steady",
    "symmetric | cut | second kernel": "brep=exact step=exact refusal=none",
    "symmetric | cut | same kernel": "brep=exact step=exact refusal=none",
    "symmetric | fillet | uninterrupted replay": "steady",
    "symmetric | fillet | second kernel": "brep=exact step=exact refusal=none",
    "symmetric | fillet | same kernel": "brep=exact step=exact refusal=none",
    "symmetric | shell | uninterrupted replay": "steady",
    "symmetric | shell | second kernel": "brep=exact step=exact refusal=none",
    "symmetric | shell | same kernel": "brep=exact step=exact refusal=none",
    "symmetric | face-extrude | uninterrupted replay": "steady",
    "symmetric | face-extrude | second kernel": "brep=exact step=exact refusal=none",
    "symmetric | face-extrude | same kernel": "brep=exact step=exact refusal=none",
    "symmetric | ambiguous-pick | uninterrupted replay": "steady",
    "symmetric | ambiguous-pick | second kernel": "brep=exact step=exact refusal=same",
    "symmetric | ambiguous-pick | same kernel": "brep=exact step=exact refusal=same",
    "symmetric | export | uninterrupted replay": "steady",
    "symmetric | export | second kernel": "brep=exact step=exact refusal=none",
    "symmetric | export | same kernel": "brep=exact step=exact refusal=none",
    "coincident | cut | uninterrupted replay": "steady",
    "coincident | cut | second kernel": "brep=exact step=exact refusal=none",
    "coincident | cut | same kernel": "brep=exact step=exact refusal=none",
    "coincident | fillet | uninterrupted replay": "steady",
    "coincident | fillet | second kernel": "brep=exact step=exact refusal=none",
    "coincident | fillet | same kernel": "brep=exact step=exact refusal=none",
    "coincident | shell | uninterrupted replay": "unsteady",
    "coincident | shell | second kernel": "brep=volume-equal step=unsteady refusal=none",
    "coincident | shell | same kernel": "brep=volume-equal step=unsteady refusal=none",
    "coincident | face-extrude | uninterrupted replay": "steady",
    "coincident | face-extrude | second kernel": "brep=exact step=exact refusal=none",
    "coincident | face-extrude | same kernel": "brep=exact step=exact refusal=none",
    "coincident | ambiguous-pick | uninterrupted replay": "steady",
    "coincident | ambiguous-pick | second kernel": "brep=exact step=exact refusal=same",
    "coincident | ambiguous-pick | same kernel": "brep=exact step=exact refusal=same",
    "coincident | export | uninterrupted replay": "steady",
    "coincident | export | second kernel": "brep=exact step=exact refusal=none",
    "coincident | export | same kernel": "brep=exact step=exact refusal=none",
    "mirror | cut | uninterrupted replay": "steady",
    "mirror | cut | second kernel": "brep=reread-equal step=differs refusal=none",
    "mirror | cut | same kernel": "brep=reread-equal step=differs refusal=none",
    "mirror | fillet | uninterrupted replay": "steady",
    "mirror | fillet | second kernel": "brep=volume-equal step=differs refusal=none",
    "mirror | fillet | same kernel": "brep=volume-equal step=differs refusal=none",
    "mirror | shell | uninterrupted replay": "steady",
    "mirror | shell | second kernel": "brep=volume-equal step=differs refusal=none",
    "mirror | shell | same kernel": "brep=volume-equal step=differs refusal=none",
    "mirror | face-extrude | uninterrupted replay": "steady",
    "mirror | face-extrude | second kernel": "brep=reread-equal step=differs refusal=none",
    "mirror | face-extrude | same kernel": "brep=reread-equal step=differs refusal=none",
    "mirror | ambiguous-pick | uninterrupted replay": "steady",
    "mirror | ambiguous-pick | second kernel": "brep=reread-equal step=differs refusal=same",
    "mirror | ambiguous-pick | same kernel": "brep=reread-equal step=differs refusal=same",
    "mirror | export | uninterrupted replay": "steady",
    "mirror | export | second kernel": "brep=reread-equal step=differs refusal=none",
    "mirror | export | same kernel": "brep=reread-equal step=differs refusal=none",
    "operand | cut | uninterrupted replay": "steady",
    "operand | cut | second kernel": "brep=volume-equal step=differs refusal=none",
    "operand | cut | same kernel": "brep=volume-equal step=differs refusal=none",
    "operand | fillet | uninterrupted replay": "steady",
    "operand | fillet | second kernel": "brep=volume-equal step=differs refusal=none",
    "operand | fillet | same kernel": "brep=volume-equal step=differs refusal=none",
    "operand | shell | uninterrupted replay": "steady",
    "operand | shell | second kernel": "brep=reread-equal step=differs refusal=same",
    "operand | shell | same kernel": "brep=reread-equal step=differs refusal=same",
    "operand | face-extrude | uninterrupted replay": "steady",
    "operand | face-extrude | second kernel": "brep=volume-equal step=differs refusal=none",
    "operand | face-extrude | same kernel": "brep=volume-equal step=differs refusal=none",
    "operand | ambiguous-pick | uninterrupted replay": "steady",
    "operand | ambiguous-pick | second kernel": "brep=reread-equal step=differs refusal=same",
    "operand | ambiguous-pick | same kernel": "brep=reread-equal step=differs refusal=same",
    "operand | export | uninterrupted replay": "steady",
    "operand | export | second kernel": "brep=reread-equal step=differs refusal=none",
    "operand | export | same kernel": "brep=reread-equal step=differs refusal=none",
    "operand (written after use) | cut | uninterrupted replay": "steady",
    "operand (written after use) | cut | second kernel": "brep=volume-equal step=differs refusal=none",
    "operand (written after use) | cut | same kernel": "brep=volume-equal step=differs refusal=none",
    "operand (written after use) | fillet | uninterrupted replay": "steady",
    "operand (written after use) | fillet | second kernel": "brep=volume-equal step=differs refusal=none",
    "operand (written after use) | fillet | same kernel": "brep=volume-equal step=differs refusal=none",
    "operand (written after use) | shell | uninterrupted replay": "steady",
    "operand (written after use) | shell | second kernel": "brep=reread-equal step=differs refusal=same",
    "operand (written after use) | shell | same kernel": "brep=reread-equal step=differs refusal=same",
    "operand (written after use) | face-extrude | uninterrupted replay": "steady",
    "operand (written after use) | face-extrude | second kernel": "brep=volume-equal step=differs refusal=none",
    "operand (written after use) | face-extrude | same kernel": "brep=volume-equal step=differs refusal=none",
    "operand (written after use) | ambiguous-pick | uninterrupted replay": "steady",
    "operand (written after use) | ambiguous-pick | second kernel": "brep=reread-equal step=differs refusal=same",
    "operand (written after use) | ambiguous-pick | same kernel": "brep=reread-equal step=differs refusal=same",
    "operand (written after use) | export | uninterrupted replay": "steady",
    "operand (written after use) | export | second kernel": "brep=reread-equal step=differs refusal=none",
    "operand (written after use) | export | same kernel": "brep=reread-equal step=differs refusal=none",
  },
  picks: {
    "symmetric body 0: rereads until its BRep text settles": "0",
    "symmetric/written top pick": "same: body 0 face 5",
    "symmetric/written edge pick": "same: ambiguous 0.000000/0.000000",
    "coincident body 0: rereads until its BRep text settles": "0",
    "coincident/written top pick": "same: body 0 face 6",
    "coincident/written edge pick": "same: ambiguous 0.000000/0.000000",
    "mirror body 0: rereads until its BRep text settles": "0",
    "mirror body 1: rereads until its BRep text settles": "2",
    "mirror/written top pick": "same: body 0 face 5",
    "mirror/written edge pick": "same: ambiguous 0.000000/0.000000",
    "operand: the prefix body's BRep text after a resumed rebuild, then a fuse, used it": "unchanged, unchanged",
    "operand body 0: rereads until its BRep text settles": "1",
    "operand/written top pick": "same: body 0 face 1",
    "operand/written edge pick": "same: ambiguous 0.000000/0.000000",
    "operand/used top pick": "same: body 0 face 1",
    "operand/used edge pick": "same: ambiguous 0.000000/0.000000",
  },
};

test("a body continued from its BRep text, in a second kernel and in the same one, against the uninterrupted rebuild", { timeout: 600_000 }, async (t) => {
  const a = await getKernel();
  const b = await secondKernel();
  assert.notEqual(a.occ, b.occ);
  const table: Record<string, string> = {};
  const picks: Record<string, string> = {};
  for (const [bodyName, body] of Object.entries(BODIES)) {
    const cache = new FeatureCache<StepState>();
    const prefix = rebuild(docOf(body.prefix), a as never, undefined, { cache });
    assert.deepEqual(prefix.errors, {}, `${bodyName}: the prefix builds`);
    const written = prefix.bodies.map((x) => ({ id: x.id, brep: a.occ.exportBREP!(x.shape)! }));
    const variants: [string, { id: string; brep: string }[]][] = [["written", written]];
    if (bodyName === "operand") {
      // The prefix body after later work used it, in the kernel that holds it: a rebuild of the paddle resumed from the
      // feature cache that kept the prefix, then a fuse with it as the first argument. Then the body is written.
      const shape = prefix.bodies[0]!.shape;
      const blade = `<box id="blade" center={[26, 0, 1.5]} size={[38, 22, 3]} operation="add" />`;
      rebuild(docOf([...body.prefix, blade]), a as never, undefined, { cache });
      const resumed = a.occ.exportBREP!(shape)!;
      a.occ.fuse(shape, a.occ.makeBox([26, 0, 1.5], [38, 22, 3]));
      const fused = a.occ.exportBREP!(shape)!;
      picks["operand: the prefix body's BRep text after a resumed rebuild, then a fuse, used it"] = `${resumed === written[0]!.brep ? "unchanged" : "changed"}, ${fused === resumed ? "unchanged" : "changed"}`;
      variants.push(["used", [{ id: written[0]!.id, brep: fused }]]);
    }
    written.forEach((w, i) => (picks[`${bodyName} body ${i}: rereads until its BRep text settles`] = String(settled(b, w.brep).crossings)));
    for (const [variant, sent] of variants) {
      // The signature picks on the prefix body: as held in A, and as read back in B.
      const readB = sent.map((s) => b.occ.importBREP(s.brep)[0]!);
      const held = prefix.bodies.map((x) => x.shape);
      for (const [pick, point, normal] of [["top", body.top, [0, 0, 1]], ["edge", body.edge, undefined]] as const) {
        const ref: TopoRef = { kind: "face", signature: { point: [...point], ...(normal ? { normal: [...normal] } : {}) } };
        const there = pickOn(a, held, ref);
        const here = pickOn(b, readB, ref);
        picks[`${bodyName}/${variant} ${pick} pick`] = there === here ? `same: ${there.split(" at ")[0]}` : `differs: ${there} | ${here}`;
      }
      for (const [opName, op] of Object.entries(OPS)) {
        const full = docOf([...body.prefix, ...op(body)]);
        const imports = sent.map((s) => `<import id="${s.id}" format="brep" data={${JSON.stringify(s.brep)}} operation="new" />`);
        const contDoc = docOf([...imports, ...op(body)]);
        // Each continuation against the uninterrupted rebuild in its own kernel; that rebuild once more in the same
        // kernel, and in the other, says whether the uninterrupted rebuild is itself one result (`replay`).
        const row = `${bodyName}${variant === "used" ? " (written after use)" : ""} | ${opName}`;
        const cleans: Outcome[] = [];
        const rows: [string, string][] = [];
        for (const [where, k] of [["second kernel", b], ["same kernel", a]] as const) {
          const clean = outcome(k, rebuild(full, k as never));
          const cont = outcome(k, rebuild(contDoc, k as never));
          cleans.push(clean, outcome(k, rebuild(full, k as never)));
          rows.push([`${row} | ${where}`, classify(b, clean, cont)]);
        }
        const steady = cleans.every((c) => c.breps.length === cleans[0]!.breps.length && c.breps.every((x, i) => x === cleans[0]!.breps[i]));
        table[`${row} | uninterrupted replay`] = steady ? "steady" : "unsteady";
        // When the uninterrupted rebuild is not one text, which text a continuation matches is chance: only "at least
        // volume-equal" is a property, and the row says no more.
        for (const [key, value] of rows) table[key] = steady ? value : value.replace(/brep=(exact|reread-equal)/, "brep=volume-equal").replace(/step=\w+/, "step=unsteady");
      }
    }
  }
  for (const [k, v] of Object.entries({ ...table, ...picks })) t.diagnostic(`${k}: ${v}`);
  assert.deepEqual({ table, picks }, EXPECTED);
});

// `Geom_RectangularTrimmedSurface` adjusts its trims to the period whenever it is made, the binary reader's copy too, and
// it has no option to skip that (docs/research/3d-performance.md § a trimmed surface settles). A trimmed surface in a
// kernel has been made by that constructor already, so a reread adjusts trims that are adjusted: it must be a fixed
// point, or `settledBytes` refuses the step. Trims of one period, of one period less an ULP's worth, of less, and
// reversed, from far off the period's start, on a cylinder (U periodic) and a torus (both), in a second kernel too.
test("a rectangular trimmed surface settles: one period's trims from anywhere read back as their bytes", { timeout: 120_000 }, async () => {
  const [a, b] = [await getKernel(), await secondKernel()];
  const P = 2 * Math.PI;
  const spans: [number, number][] = [[P, P], [P - 1e-13, 2], [1, P], [-P, -1]];
  let seed = 7;
  const next = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 200;
  let settled = 0, adjusted = 0;
  const raw = await loadOcct();
  for (const [text, surface] of [[raw.toBREP(raw.makeCylinder(5, 10)), "2 "], [raw.toBREP(raw.makeTorus(10, 3)), "5 "]] as const) {
    for (let n = 0; n < 200; n++) {
      const [u1, v1] = [next(), surface === "2 " ? 0 : next()];
      const [su, sv] = spans[n % 4]!;
      const trims = `10 ${u1} ${u1 + su} ${v1} ${surface === "2 " ? 10 : v1 + sv}`;
      const trimmed = text.replace(/^(Surfaces \d+\n)(\d+ )/m, (_, head, type) => (type === surface ? `${head}${trims}\n${type}` : `${head}${type}`));
      assert.notEqual(trimmed, text);
      const [shape] = a.occ.importBREP(trimmed);
      if ((a.occ.exportBREP!(shape!) ?? "").split("\n").find((l) => l.startsWith("10 ")) !== trims) adjusted++;
      const bytes = settledBytes(a.occ, shape!);
      assert.ok(bytes, `${trims}: settledBytes refused`);
      const [far] = b.occ.importBREPBinary!(bytes);
      assert.deepEqual(b.occ.exportBREPBinary!(far!), bytes, `${trims}: the second kernel's reread`);
      settled++;
    }
  }
  assert.equal(settled, 400);
  assert.ok(adjusted > 300, `the trims were moved to the period when made (${adjusted} of 400): the reread meets adjusted trims`);
});
