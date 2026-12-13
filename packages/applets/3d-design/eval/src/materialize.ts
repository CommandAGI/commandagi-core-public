import { renderMeshes } from "@commandagi/app-3d-design/ui/model/render-meshes";
// THE SERVER HALF OF `materialize` — the transform that turns a routed `brep` into triangles.
//
// A `materialize` node in the stage graph attaches a `DerivedFrom` marker (`packages/domain/document/stage/graph.ts`):
// "this member should be described as a mesh, derived from that brep, via `tessellate`". The substrate
// computes nothing — it is pure by construction, no kernel and no DOM. THIS is where the marker becomes
// bytes, and it is here rather than in the browser for the reason the whole arc exists: OpenCASCADE is
// 63 MB of WASM and does not belong on a phone.
//
// The property that makes this affordable is that the same compiled plan resolves identically in either
// tier. A tier registers what it can COMPUTE; a tier that cannot tessellate says `no-transform` and says
// which member it could not do it for. The browser deliberately registers nothing here — that is not a
// gap, it is the design.
import { AsyncLocalStorage } from "node:async_hooks";
import {
  registerRepresentationTransform,
  resolvePlan,
  describeFailures,
  type ResolvedRepresentation,
} from "@commandagi/document/stage/representation-resolver";
import type { Representation } from "@commandagi/document/stage";
import { deserializeDocument } from "@commandagi/3d-core/io";
import { buildFailures, type BuildFailure } from "@commandagi/3d-core/build-status";
import { documentStagePlan } from "@commandagi/3d-core/stage-graph";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { meshesToGlb } from "./glb.js";
import { getKernel } from "./kernel.js";

/**
 * The rebuild the CURRENT request is transforming against.
 *
 * `registerRepresentationTransform` is a module-global, last-registration-wins map, which is right for
 * a tier declaring what it can do and wrong as a place to hang per-request data. Registering a fresh
 * closure per request would work only because this service happens to serve one request per container
 * today — and "happens to" is not a concurrency argument. AsyncLocalStorage makes the binding
 * request-scoped for real, so the transform can be registered ONCE, at boot, where it belongs.
 */
const currentRebuild = new AsyncLocalStorage<{
  /** featureId → the tessellated mesh that feature produced. */
  byFeature: Map<string, { positions: Float32Array; normals: Float32Array; indices: Uint32Array }>;
}>();

let registered = false;

/** Register the transforms this tier can perform. Idempotent; called once at boot. */
export function registerCadTransforms(): void {
  if (registered) return;
  registered = true;

  registerRepresentationTransform(
    "tessellate",
    async (source: Representation): Promise<ResolvedRepresentation | null> => {
      const store = currentRebuild.getStore();
      // Not a "should not happen" guard. It fires when someone resolves a plan outside `materializeDoc`,
      // and returning null there would be reported as `not-found` — i.e. as a missing body rather than
      // as a caller mistake, which is the exact confusion the resolver seam's loud-failure rule exists
      // to remove.
      if (!store) throw new Error("tessellate ran outside a rebuild context");
      if (!source.feature) {
        throw new Error(
          `tessellate needs a feature to tessellate; this representation names ${
            source.asset ? `the asset "${source.asset}"` : "nothing"
          }. A materialize node derives from what its member is CURRENTLY routed to.`,
        );
      }
      const mesh = store.byFeature.get(source.feature);
      // A feature the rebuild did not produce geometry for — a suppressed feature, or one whose own
      // build errored. Distinguished from an empty mesh below, which is a different fault.
      if (!mesh) return null;
      return {
        key: `derive:tessellate/${source.feature}`,
        representation: { ...source, kind: "mesh" },
        payload: { positions: mesh.positions, normals: mesh.normals, indices: mesh.indices },
        // Triangles, the natural unit of `mesh` — so a downstream budget compares like with like.
        bytes: mesh.positions.byteLength + mesh.normals.byteLength + mesh.indices.byteLength,
        ...(source.source ? { source: source.source } : {}),
      };
    },
  );
}

/** One member as `/materialize` reports it. */
export interface MaterializedMember {
  id: string;
  kind: string;
  level: string;
  /** The transform that produced it, when it was derived rather than reused. */
  via?: string;
  /** Triangle count of the produced mesh. */
  triangles?: number;
}

export interface MaterializeResult {
  /** What the plan asked to be materialized, and what came back. */
  members: MaterializedMember[];
  /** Everything that could NOT be materialized, each naming its member and why. Never silently empty. */
  failures: { memberId: string; reason: string; detail: string }[];
  /** A one-line summary of `failures`, for a log line or an error badge. */
  failureSummary: string;
  /** The materialized geometry, in the transport the viewer already reads without any kernel. */
  glb: Buffer;
  bodies: number;
  meshTris: number;
  /** Per-feature rebuild errors — a feature that failed to build never reaches materialization at all. */
  errors: Record<string, string>;
  /** `errors` as a list (`@commandagi/3d-core/build-status`). Not empty: the geometry is of a build that is not whole. */
  buildFailures: BuildFailure[];
}

/**
 * Rebuild a 3D document (its graph) and materialize exactly what its stage plan ROUTED to.
 *
 * Not "tessellate everything". `routedRepresentations` walks the compiled plan and asks only for what
 * something actually consumes — which is why a document whose members are already meshes (an import, a
 * splat, a scan volume) materializes nothing and costs nothing, and why a `materialize` node restricted
 * to one layer produces one layer.
 */
export async function materializeDoc(docText: string): Promise<MaterializeResult> {
  registerCadTransforms();
  const kernel = await getKernel();
  const doc = deserializeDocument(docText);
  const result = rebuild(doc, kernel as never);
  const displayMeshes = renderMeshes(result);

  // featureId → mesh. A body carries its whole feature LINEAGE, and every feature in that lineage is a
  // legitimate name for the geometry it contributed to, so each maps to this body's mesh.
  const byFeature = new Map<
    string,
    { positions: Float32Array; normals: Float32Array; indices: Uint32Array }
  >();
  for (const m of displayMeshes as {
    id: string;
    mesh: { positions: Float32Array; normals: Float32Array; indices: Uint32Array };
    featureIds: string[];
  }[]) {
    for (const fid of m.featureIds) byFeature.set(fid, m.mesh);
  }

  const plan = documentStagePlan(doc);
  const resolved = await currentRebuild.run({ byFeature }, () => resolvePlan(plan));

  const members: MaterializedMember[] = [];
  for (const tap of plan.outputs) {
    for (const m of tap.materialized ?? []) {
      const got = resolved.resolved.get(m.id);
      const payload = got?.payload as { indices?: Uint32Array } | undefined;
      members.push({
        id: m.id,
        kind: m.representation.kind,
        level: m.representation.level,
        ...(m.representation.derived ? { via: m.representation.derived.via } : {}),
        ...(payload?.indices ? { triangles: payload.indices.length / 3 } : {}),
      });
    }
  }

  const glb = meshesToGlb(displayMeshes);
  return {
    members,
    failures: resolved.failures.map((f) => ({
      memberId: f.memberId,
      reason: f.reason,
      detail: f.detail,
    })),
    failureSummary: describeFailures(resolved.failures),
    glb,
    bodies: result.bodies.length + result.meshBodies.length,
    meshTris: (displayMeshes as { mesh: { indices: Uint32Array } }[]).reduce(
      (s, m) => s + m.mesh.indices.length / 3,
      0,
    ),
    errors: result.errors as Record<string, string>,
    buildFailures: buildFailures(result.doc, result.errors as Record<string, string>),
  };
}
