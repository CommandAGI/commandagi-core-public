// Backend launch receives an exact authored snapshot; compilation is the server's responsibility.
// The passive world-manifest export remains independent of that launch transport.

import { documentToWorldManifest } from "@commandagi/app-3d-design/sim/manifest";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { SimBodyGeometry } from "./viewportApi";
import type { SimRecord, SimRecorder } from "./simCommands";

/** Compile a MuJoCo WorldManifest JSON string (`scene_from_manifest` shape) — an EXPORT/interop target,
 *  not a launch runtime. */
export function compileWorldManifest(doc: ThreeDDocument, geoms: SimBodyGeometry[]): string {
  const manifest = documentToWorldManifest(doc, {
    bodies: geoms.map((g) => ({
      featureId: g.featureId,
      bodyId: g.bodyId,
      vertices: g.vertices,
      indices: g.indices,
      center: g.center,
    })),
  });
  return JSON.stringify(manifest);
}

/** How much of the design's own simulation a launch steps when no `3d.simulationSeconds` setting says (simCommands.ts), in scene seconds. */
export const LAUNCH_SIM_SECONDS = 2;

/** Capture once before save/launch yields, so concurrent edits cannot change the launched source. */
export async function launchDesignSnapshot(
  doc: ThreeDDocument,
  title: string,
  host: Pick<import("./host").ThreeDHost, "canEdit" | "onSave" | "onLaunchSimulation">,
  simulate: ((recorder: SimRecorder) => Promise<SimRecord | null>) | null = null,
): Promise<{ threadId: string } | null> {
  if (!host.onLaunchSimulation) return null;
  // The document's graph as it is now (the wire form); the file itself is the code its edits were written into.
  const source = new TextEncoder().encode(serializeDocument(doc));
  if (host.canEdit) await host.onSave();
  return host.onLaunchSimulation({ source, title, ...(simulate ? { simulate } : {}) });
}
