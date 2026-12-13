// FOCUSED RESIDENCY (docs/formats.md § the result contract, focus): an observe may ask for only the bodies an edit can
// reach. Each other body comes back as its box and mass alone, with no faces, edges or triangles, and the caller keeps
// what it holds of it: its whole observation and triangles from the last answer, which are its exact result at this
// revision too (the feature cache builds it to the byte as before). The same rule decides on the 3D service, the page's
// engine and the document session (eval/src/observe-core.ts), and in the store that puts the answer back together.
// Pure: no kernel, no DOM.
import type { BodyObservation, DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { editReach } from "./ready-groups";

/** The most documents an answer may be behind (sent and not answered) for a focus to be worth working out. */
const BEHIND = 16;

/**
 * The focus of an observe of `to` (`editReach`: the features each edit may change and what reads them), from every
 * document whose bodies the executor may hold (`from`: the last answered, then each sent since), and `also` (a selected
 * body). Undefined, every body whole, when one of them changed what every feature reads (a parameter, a fastener).
 */
export function editFocus(from: readonly ThreeDDocument[], to: ThreeDDocument, also: readonly string[] = []): Set<string> | undefined {
  if (!from.length || from.length > BEHIND) return undefined;
  const focus = new Set(also);
  for (const d of from) {
    const reach = editReach(d, to);
    if (!reach) return undefined;
    for (const f of reach) focus.add(f);
  }
  return focus;
}

/** A body as focus reads it: its id, the features that made it, and, for a fastener's piece, the bodies it bears on. */
export interface FocusBody {
  id: string;
  featureIds: readonly string[];
  bearsOn?: readonly string[];
}

/**
 * Whether `body` is observed whole under `focus`. A focus names bodies by their id, or by a feature of theirs (an edit's
 * reach is features, and a body the edit makes has no id the caller knows yet). A fastener's piece (no feature made it)
 * is whole when a body its stack bears on is (`bodyOf` finds it), since the piece is seated on it; a body no feature
 * made and that bears on nothing known is always whole: no edit's reach can say it is not reached. A change of a stack
 * itself changes what every feature reads, so it asks for no focus at all (`editReach`).
 */
export function focusedBody(focus: ReadonlySet<string>, body: FocusBody, bodyOf?: (id: string) => FocusBody | undefined): boolean {
  if (focus.has(body.id) || body.featureIds.some((f) => focus.has(f))) return true;
  if (body.featureIds.length) return false;
  if (!body.bearsOn || !bodyOf) return true;
  return body.bearsOn.some((id) => {
    const on = bodyOf(id);
    return !on || on.featureIds.length === 0 || focusedBody(focus, on);
  });
}

/** {@link focusedBody} over the bodies of one build. */
export function focusOf(focus: ReadonlySet<string>, bodies: readonly FocusBody[]): (body: FocusBody) => boolean {
  const byId = new Map(bodies.map((b) => [b.id, b]));
  return (body) => focusedBody(focus, body, (id) => byId.get(id));
}

/** A body an executor answered out of focus: its box and mass alone, no faces and no triangles. */
export const answeredAsBox = (body: { faces: readonly unknown[]; instance?: unknown }, mesh: unknown) => !mesh && !body.instance && body.faces.length === 0;

/** An answer as the store reads it: the observation and the triangles of each body. */
export interface FocusAnswer {
  observation: DocumentObservation;
  meshes: BodyMeshTransfer[];
}

/**
 * A focused answer put together with `kept` (the last whole answer): each body that came back as its box
 * ({@link answeredAsBox}) is `kept`'s body of the same id and features. The meshes follow the bodies' order, then the meshes that are
 * no body's (an instance's source), so the whole is the answer an observe without focus gives, byte for byte.
 * `missing`: bodies out of focus that `kept` does not hold whole; they stay their box until fetched (an observe focused
 * on them).
 */
export function assembleFocused(answer: FocusAnswer, kept: FocusAnswer | null): FocusAnswer & { missing: string[] } {
  const sent = new Map(answer.meshes.map((m) => [m.id, m]));
  const keptBody = new Map((kept?.observation.bodies ?? []).map((b) => [b.id, b]));
  const keptMesh = new Map((kept?.meshes ?? []).map((m) => [m.id, m]));
  const missing: string[] = [];
  const bodies: BodyObservation[] = [];
  const meshes: BodyMeshTransfer[] = [];
  for (const b of answer.observation.bodies) {
    let body = b, mesh = sent.get(b.id);
    if (answeredAsBox(b, mesh)) {
      const k = keptBody.get(b.id), km = keptMesh.get(b.id);
      if (k && km && k.faces.length && sameList(k.featureIds, b.featureIds)) (body = k), (mesh = km);
      else missing.push(b.id);
    }
    bodies.push(body);
    if (mesh) meshes.push(mesh);
  }
  const ids = new Set(bodies.map((b) => b.id));
  for (const m of answer.meshes) if (!ids.has(m.id)) meshes.push(m);
  return { observation: { ...answer.observation, bodies }, meshes, missing };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
