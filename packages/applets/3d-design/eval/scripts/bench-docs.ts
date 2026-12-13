// The documents the edit-path measurements run on (eval/scripts/edit-spans.ts, stream-ablation.ts), small to large, each
// with the edit a person makes on it: a seed part (the change-control plate), the 40-feature bracket, a part of 8
// independent branches (not joined: 8 bodies), and two large documents read from a Drive's working copy when it is
// there: the 1970s office's 69 boxes and CommandAGI-Router-001's B-rep features. A large document's placed files are
// left out (no file is read headless), so the measurements are of what the kernel builds.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { readThreeD } from "./read-code.js";
import { bracket40, branchesSource } from "./bracket40.js";

export { branchesSource };

const repo = resolve(import.meta.dirname, "../../../../..");

/** K branches: each a plate with a hole, a slot and a fillet of its own, joined by one union when `join`. */
export function branches(k: number, options: { width0?: number; join?: boolean } = {}): ThreeDDocument {
  return documentOfGraph(runCodeSource({ path: "Branches.3d.tsx", source: branchesSource(k, options), inputs: {} }).graph);
}

const EDITABLE = ["radius", "distance", "depth", "thickness", "height", "diameter"] as const;

/** A document and the edit measured on it: the feature, and its patch at step `i` (a value never built before). */
export interface BenchDoc {
  name: string;
  size: "small" | "medium" | "large";
  doc: ThreeDDocument;
  feature: string;
  patch: (i: number) => Record<string, unknown>;
  /** What the edit is, in words. */
  edit: string;
}

/** The last feature with a number among `EDITABLE`, and that field. */
function lastEditable(doc: ThreeDDocument): { feature: string; field: string; value: number } {
  for (const id of Object.keys(doc.features).reverse()) {
    const f = doc.features[id] as unknown as Record<string, unknown>;
    const field = EDITABLE.find((k) => typeof f[k] === "number" && f[k] !== 0 && !f.suppressed);
    if (field) return { feature: id, field, value: f[field] as number };
  }
  throw new Error("no editable feature");
}

const scaled = (field: string, value: number, step: number) => (i: number) => ({ [field]: value * (1 + step * (i + 1)) });

/** A document without its placed files: only what the kernel builds from the code. */
const withoutPlaced = (doc: ThreeDDocument): ThreeDDocument => ({
  ...doc,
  features: Object.fromEntries(Object.entries(doc.features).filter(([, f]) => f.type !== "externalPart")) as ThreeDDocument["features"],
});

/** The documents, smallest first. `large`: paths to the office and the router (defaults: the Drives' working copies). */
export async function benchDocuments({ office, router }: { office?: string; router?: string } = {}): Promise<BenchDoc[]> {
  const out: BenchDoc[] = [];
  const plate = await readThreeD(resolve(repo, "working/home+user-commandagi+examples/change-control/cad/Plate.3d.tsx"));
  const p = lastEditable(plate);
  out.push({ name: "plate (seed)", size: "small", doc: plate, feature: p.feature, patch: scaled(p.field, p.value, 0.013), edit: `${p.feature}.${p.field}` });
  const bracket = documentOfGraph(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(1), inputs: {} }).graph);
  const b = lastEditable(bracket);
  out.push({ name: "bracket40", size: "medium", doc: bracket, feature: b.feature, patch: (i) => ({ [b.field]: 1 + 0.01 * (i + 1) }), edit: `${b.feature}.${b.field} (the last fillet)` });
  out.push({ name: "8 branches, not joined", size: "medium", doc: branches(8, { join: false }), feature: "h0", patch: (i) => ({ radius: 5 + 0.01 * (i + 1) }), edit: "h0.radius (branch 0's hole)" });
  const officePath = office ?? resolve(repo, "working/home+user-commandagi/simulations/offices/office-1970s/office-1970s.3d.tsx");
  if (existsSync(officePath)) {
    const doc = withoutPlaced(await readThreeD(officePath));
    const box = Object.values(doc.features).find((f) => f.type === "box" && /desk|table|cabinet/i.test(f.name ?? "")) ?? Object.values(doc.features).find((f) => f.type === "box")!;
    const c = (box as { center: number[] }).center;
    out.push({ name: "office-1970s, its 69 boxes", size: "large", doc, feature: box.id, patch: (i) => ({ center: [c[0]! + 10 * (i + 1), c[1], c[2]] }), edit: `${box.id}.center (a move)` });
  }
  const routerPath = router ?? resolve(repo, "working/home+org-commandagi+hardware/CommandAGI-Router-001/cad/Router.3d.tsx");
  if (existsSync(routerPath)) {
    const doc = withoutPlaced(await readThreeD(routerPath));
    const r = lastEditable(doc);
    out.push({ name: "Router-001, B-rep only", size: "large", doc, feature: r.feature, patch: scaled(r.field, r.value, 0.011), edit: `${r.feature}.${r.field}` });
  }
  return out;
}
