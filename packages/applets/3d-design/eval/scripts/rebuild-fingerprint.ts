// What the feature-cache tests compare: a rebuild's fingerprint (everything a rebuild answers, timings aside, each body
// as BRep text), the seed documents, and an edit that reaches one feature. Shared by feature-cache.test.ts and
// frontier-cache.test.ts.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RebuildResult } from "@commandagi/app-3d-design/ui/model/rebuild";
import { keyText, sha256Hex } from "@commandagi/app-3d-design/ui/model/feature-cache";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { getKernel } from "../src/kernel.js";
import { observeRebuilt } from "../src/observe-core.js";

export const repo = fileURLToPath(new URL("../../../../../", import.meta.url));

export function seedDocuments(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "assets" && !name.endsWith(".assets") && name !== "node_modules") walk(path);
      } else if (name.endsWith(".3d.tsx")) out.push(path);
    }
  };
  // The shipped trees and the folders of CommandAGI's Drives this repository tracks (.gitignore).
  for (const top of ["working/home+user-commandagi+global", "working/home+user-commandagi+examples", "working/home+org-commandagi+hardware", "working/home+user-commandagi+templates", "working/home+org-commandagi+Demos"]) walk(join(repo, top));
  return out.sort();
}

export type Kernel = Awaited<ReturnType<typeof getKernel>>;

/** Everything a rebuild answers, timings aside, with each body's exact shape as BRep text (without its mesh). */
export function fingerprint(kernel: Kernel, doc: ThreeDDocument, result: RebuildResult): Record<string, string> {
  const { observation, meshes } = observeRebuilt(doc, result);
  const { rebuildMs: _r, featureMs: _f, bodyMs: _b, meshMs: _m, reused: _u, ...stated } = observation as typeof observation & Record<string, unknown>;
  const brepOf = (kernel.occ as unknown as { brepAlone(h: unknown): string }).brepAlone.bind(kernel.occ);
  const parts: Record<string, unknown> = {
    observation: stated,
    meshes,
    bodies: result.bodies.map((b) => [b.id, b.featureIds, brepOf(b.shape)]),
    errors: result.errors,
    doc: result.doc,
    datums: result.datums,
    sketches: [...result.sketches].map(([id, s]) => [id, s.regions, s.primary, s.solve ?? null, s.sketch]),
    meshBodies: result.meshBodies,
    extras: result.extras,
    threads: result.threads,
    holes: result.holes,
    unseated: result.unseated ?? {},
    results: [...result.results].map(([id, r]) => [id, r.operation, r.tool === null, r.bodiesAfter.length]),
    snapshots: [...(result.snapshots ?? new Map())].map(([id, s]) => [id, s.before.length, s.after.length]),
  };
  return Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, sha256Hex(keyText(v))]));
}

/** The document with its last step's first number among these fields changed by 5 %: an edit that reaches it alone. */
export const EDITABLE = ["radius", "distance", "depth", "thickness", "height", "angle", "diameter", "offset", "size"] as const;
export function editAt(doc: ThreeDDocument, at: (ids: string[]) => string | undefined): ThreeDDocument | null {
  const id = at(Object.keys(doc.features).filter((fid) => {
    const f = doc.features[fid] as unknown as Record<string, unknown>;
    return !f.suppressed && EDITABLE.some((k) => typeof f[k] === "number" && Number.isFinite(f[k]) && f[k] !== 0);
  }));
  if (!id) return null;
  const f = { ...doc.features[id] } as unknown as Record<string, number>;
  const field = EDITABLE.find((k) => typeof f[k] === "number" && f[k] !== 0)!;
  f[field] = f[field]! * 1.05;
  return { ...doc, features: { ...doc.features, [id]: f as never } };
}

