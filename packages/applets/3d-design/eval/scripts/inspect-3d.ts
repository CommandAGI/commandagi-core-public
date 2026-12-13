// REBUILD a 3D document in code (`.3d.tsx`) on the real kernel and say what came out.
//
//     npx tsx scripts/inspect-3d.ts <file.3d.tsx> [...]   human-readable
//     npx tsx scripts/inspect-3d.ts --json <file> [...]   one JSON object per file, for a checker
//
// This exists because an authoring script cannot check its own output. `scripts/drive/accounts/mock/*.ts`
// write 3D documents with cuts, shells, fillets and patterns in them, and until OCCT was shown to
// boot headless in Node the only way to know whether a cut removed material was to open the file in a
// browser — so `mountingBracket.ts` left two holes out rather than emit geometry it could not verify.
// A document that opens, renders, and is silently wrong is the exact failure the fixture population
// exists to disprove, so the kernel is pointed at what the committed code declares.
//
// It knows nothing about any particular fixture, and deliberately: paths come in on argv, expectations
// live with whatever authored the file. A checker that also knew the right answers would be a second
// copy of them.
import { basename } from "node:path";
import { readThreeD } from "./read-code.js";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { evaluationOrder } from "@commandagi/3d-core/feature-graph";
import { getKernel } from "../src/kernel.js";

export interface BodyReport {
  faces: number;
  edges: number;
  vertices: number;
  volume: number;
  area: number;
  boundingBox: { min: number[]; max: number[]; size: number[] };
}

export interface DocReport {
  path: string;
  name: string;
  /** Feature `type` → count, in the graph's evaluation order. The coverage claim is read off this. */
  features: Record<string, number>;
  /** Sketch segment `type` → count, across every sketch in the document. */
  sketchEntities: Record<string, number>;
  /** Curve type → count over every edge of every body — what the b-rep actually CARRIES. */
  edgeTypes: Record<string, number>;
  /** Surface type → count over every face of every body. */
  faceTypes: Record<string, number>;
  bodies: BodyReport[];
  /** Total volume over all bodies, mm^3. */
  volume: number;
  /** Feature id → rebuild error. A fixture with any entry here is broken. */
  errors: Record<string, string>;
}

const tally = (xs: string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const x of xs) out[x] = (out[x] ?? 0) + 1;
  return out;
};

export async function inspect3d(path: string): Promise<DocReport> {
  const kernel = await getKernel();
  const occ = kernel.occ;
  const doc = await readThreeD(path);
  const result = rebuild(doc, kernel as never);

  // THE ORDER THE REBUILD ACTUALLY USED. It used to read `doc.order`, which no longer exists — and
  // the failure mode was the one this whole script exists to prevent: the tally came back EMPTY, so
  // every coverage claim ("this document declares a loft") failed while the geometry underneath was
  // fine. A checker that reads a field the model dropped reports the document as broken, which is a
  // more expensive lie than reporting nothing.
  const order: string[] = evaluationOrder(doc);
  const features = (doc as never as { features: Record<string, { type: string }> }).features ?? {};
  const sketchTypes: string[] = [];
  for (const id of order) {
    const f = features[id];
    if (f?.type !== "sketch") continue;
    const sketch = (f as never as { sketch?: { segments?: Record<string, { type: string }> } })
      .sketch;
    for (const seg of Object.values(sketch?.segments ?? {})) sketchTypes.push(seg.type);
  }

  const bodies: BodyReport[] = [];
  const edgeTypes: string[] = [];
  const faceTypes: string[] = [];
  let volume = 0;
  for (const body of result.bodies) {
    const shape = body.shape;
    const faces = occ.getFaces(shape);
    const edges = occ.getEdges(shape);
    for (const e of edges) edgeTypes.push(occ.getEdgeType(e));
    for (const f of faces) faceTypes.push(occ.getFaceType(f));
    const bb = occ.getBoundingBox(shape);
    const v = occ.getVolume(shape);
    volume += v;
    bodies.push({
      faces: faces.length,
      edges: edges.length,
      vertices: occ.getVertices(shape).length,
      volume: v,
      area: occ.getSurfaceArea(shape),
      boundingBox: {
        min: bb.min,
        max: bb.max,
        size: [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]],
      },
    });
  }

  return {
    path,
    name: (doc as never as { name?: string }).name ?? basename(path),
    features: tally(order.map((id) => features[id]?.type ?? "missing")),
    sketchEntities: tally(sketchTypes),
    edgeTypes: tally(edgeTypes),
    faceTypes: tally(faceTypes),
    bodies,
    volume,
    errors: result.errors ?? {},
  };
}

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const paths = args.filter((a) => !a.startsWith("--"));
if (paths.length) {
  let failed = false;
  for (const p of paths) {
    let report: DocReport;
    try {
      report = await inspect3d(p);
    } catch (e) {
      failed = true;
      if (asJson) console.log(JSON.stringify({ path: p, fatal: String(e) }));
      else console.error(`✗ ${p}\n  FATAL ${e}`);
      continue;
    }
    if (Object.keys(report.errors).length) failed = true;
    if (asJson) {
      console.log(JSON.stringify(report));
      continue;
    }
    const f = (n: number) => Number(n.toFixed(4));
    console.log(`\n── ${report.name}  (${p})`);
    console.log(`   features      ${JSON.stringify(report.features)}`);
    if (Object.keys(report.sketchEntities).length)
      console.log(`   sketch        ${JSON.stringify(report.sketchEntities)}`);
    console.log(`   bodies        ${report.bodies.length}, volume ${f(report.volume)} mm³`);
    for (const [i, b] of report.bodies.entries()) {
      console.log(
        `     [${i}] faces=${b.faces} edges=${b.edges} verts=${b.vertices} ` +
          `vol=${f(b.volume)} area=${f(b.area)} size=[${b.boundingBox.size.map(f).join(", ")}]`,
      );
    }
    console.log(`   edge types    ${JSON.stringify(report.edgeTypes)}`);
    console.log(`   face types    ${JSON.stringify(report.faceTypes)}`);
    if (Object.keys(report.errors).length)
      console.error(`   ERRORS        ${JSON.stringify(report.errors, null, 2)}`);
  }
  if (failed) process.exit(1);
}
