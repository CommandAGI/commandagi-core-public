// BODY BY BODY IN THE STORE (docs/local-platform.md § the document session, body by body): a build streamed body by
// body (the page's kernel with `onBody`, the document session's `body` entries) is drawn as its bodies arrive, before
// its whole answer lands. Each arrived body takes the place of the body of its id that the last answer drew, or is
// added; the others stay as the last answer drew them until the whole answer replaces them. The draws are coalesced:
// at most one every `ms` (a document of 255 bodies streams them over seconds, and each draw reads every body).
import type { BodyObservation, DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";

/** A body of a streamed build: its observation as the whole answer holds it, and its triangles. */
export interface StreamedBody {
  kind: "body";
  body: BodyObservation;
  mesh?: BodyMeshTransfer;
}

/** How often a streamed build is drawn again while its bodies arrive, at most (ms). */
export const STREAM_DRAW_MS = 50;

/**
 * The answer to draw now: `base` (the last answer drawn, or none) with each arrived body in its place. Its status is
 * `pending` until the whole answer says otherwise.
 */
export function withStreamed(
  base: { observation: DocumentObservation; meshes: readonly BodyMeshTransfer[] } | null,
  arrived: ReadonlyMap<string, StreamedBody>,
  documentId: string,
  digest: string,
): { observation: DocumentObservation; meshes: BodyMeshTransfer[] } {
  const bodies = (base?.observation.bodies ?? []).map((b) => arrived.get(b.id)?.body ?? b);
  const had = new Set(bodies.map((b) => b.id));
  for (const [id, c] of arrived) if (!had.has(id)) bodies.push(c.body);
  const meshes = (base?.meshes ?? []).filter((m) => !arrived.has(m.id));
  for (const c of arrived.values()) if (c.mesh) meshes.push(c.mesh);
  const observation: DocumentObservation = base
    ? { ...base.observation, digest, bodies, status: "pending" }
    : { documentId, digest, bodies, errors: {}, status: "pending", failures: [], rebuildMs: 0 };
  return { observation, meshes };
}

/** `draw` at most once every `ms` while bodies arrive (`take`), and never after `stop`. */
export function coalescedDraw(draw: () => void, ms = STREAM_DRAW_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null, last = -Infinity, stopped = false;
  const run = () => {
    timer = null;
    if (stopped) return;
    last = Date.now();
    draw();
  };
  return {
    take() {
      if (stopped || timer) return;
      timer = setTimeout(run, Math.max(0, last + ms - Date.now()));
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
