// Compile a ThreeDDocument + its dynamics into a WorldManifest — an EXPORT / INTEROP target, in the
// `scene_from_manifest` shape external MuJoCo tooling expects (keys `id`, `assetXml`, `worldbodyXml`,
// `robots`, `cameras`, `splatUri`, `colliderUri`, `flow`).
//
// It is not a launch path: a 3D document launches by compiling to a `SimSpec` (./compile), and this file is how a design
// is handed to MuJoCo tooling OUTSIDE the platform. A passive serializer, like STL or URDF export.
// See docs/architecture/platform/SIMULATION.md §3b.

import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { documentToMjcf, type MjcfOptions } from "./mjcf";

export interface WorldManifest {
  id: string;
  /** MJCF `<asset>` fragment (mesh/material defs). */
  assetXml: string;
  /** MJCF `<worldbody>` fragment (geoms/bodies/joints). */
  worldbodyXml: string;
  robots: unknown[];
  cameras: string[];
  flow: unknown[];
  /** Optional static collision environment (a captured mesh — real2sim). */
  colliderUri?: string;
  /** Optional gaussian-splat display overlay (non-physical). */
  splatUri?: string;
}

/**
 * Compile a document + tessellated geometry into a WorldManifest. Reuses {@link documentToMjcf} and lifts
 * out the `<asset>`/`<worldbody>` fragments the manifest wants (the manifest carries fragments, not a full
 * `<mujoco>` document — the runtime supplies the `<option>` header).
 */
export function documentToWorldManifest(
  doc: ThreeDDocument,
  opts: MjcfOptions & { colliderUri?: string; splatUri?: string },
): WorldManifest {
  const mjcf = documentToMjcf(doc, opts);
  return {
    id: doc.name || doc.id || "design",
    assetXml: innerXml(mjcf, "asset"),
    worldbodyXml: innerXml(mjcf, "worldbody"),
    robots: [],
    cameras: [],
    flow: [],
    colliderUri: opts.colliderUri,
    splatUri: opts.splatUri,
  };
}

/** Extract the inner content of the first `<tag>…</tag>` block. */
function innerXml(xml: string, tag: string): string {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const i = xml.indexOf(open);
  const j = xml.indexOf(close);
  if (i < 0 || j < 0 || j < i) return "";
  return xml.slice(i + open.length, j).trim();
}
