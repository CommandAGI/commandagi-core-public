/**
 * A BODY OF A PLACED FILE MOVED BY HAND (the gizmo, the placement editor): the move is the placement's `moves` entry for
 * that body, in its file's frame (docs/engineering.md § linked parts), never a transform of a body this document does
 * not make. So the move is SDK code (`<externalPart moves={[{ body: "deck", placement }]}>`), and what the file says of
 * the body (its regions, its spare holes, the stacks that hold only it) moves with it.
 */
import type { BodyTransform } from "@commandagi/3d-core/materials";
import { identityPlacement, type ExternalPartRef, type Placement, type ThreeDDocument } from "@commandagi/3d-core/types";
import { placementApply, placementInverse, placementRotate } from "@commandagi/3d-core/placement";

type Quat = [number, number, number, number];
const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const round = (v: number) => Math.round(v * 1e6) / 1e6 || 0;

/**
 * The placement and the selector a body of a placed file is moved by: `<placement>/<its id there>` (`frame/deck`,
 * `dock/base`, `dock/latch/arm`) names the top placement and the id its file gives the body. Undefined for a body this
 * document makes itself, or a placement whose frame scales (a move in it is no rigid motion).
 */
export function placedBody(doc: ThreeDDocument, bodyId: string): { placement: ExternalPartRef; body: string } | undefined {
  const cut = bodyId.indexOf("/");
  if (cut <= 0 || doc.features[bodyId] || doc.bodyMeta?.[bodyId]?.transform) return undefined;
  const placement = doc.features[bodyId.slice(0, cut)];
  if (placement?.type !== "externalPart") return undefined;
  const p = placement.placement ?? identityPlacement();
  if (Math.abs((p.scale || 1) - 1) > 1e-12 || (p.scaleXYZ ?? [1, 1, 1]).some((s) => Math.abs(s - 1) > 1e-12)) return undefined;
  return { placement, body: bodyId.slice(cut + 1) };
}

/**
 * `doc` with the body moved by `t` (a world move: the body's `pivot` goes to `position`, turned and scaled about it),
 * written as its placement's move M' = P⁻¹ · T · P · M: P the placement, M the body's move so far.
 */
export function withPlacedMove(doc: ThreeDDocument, at: { placement: ExternalPartRef; body: string }, t: BodyTransform): ThreeDDocument {
  const { placement: f, body } = at;
  const P = f.placement ?? identityPlacement();
  const old = f.moves?.find((m) => m.body === body)?.placement ?? identityPlacement();
  const s = t.scale || 1;
  const turned = placementRotate(t.quaternion, [0, 1, 2].map((k) => s * (placementApply(P, old.position)[k]! - t.pivot[k]!)) as [number, number, number]);
  const moved = placementApply(placementInverse(P), [t.position[0] + turned[0], t.position[1] + turned[1], t.position[2] + turned[2]]);
  const conj: Quat = [-P.quaternion[0], -P.quaternion[1], -P.quaternion[2], P.quaternion[3]];
  const q = mul(conj, mul(t.quaternion, mul(P.quaternion, old.quaternion)));
  const next: Placement = { position: moved.map(round) as [number, number, number], quaternion: q.map(round) as Quat, scale: round(s * (old.scale || 1)) };
  const moves = [...(f.moves ?? []).filter((m) => m.body !== body), { body, placement: next }];
  return { ...doc, features: { ...doc.features, [f.id]: { ...f, moves } } };
}

/** The body's move as its placement's `moves` states it, in its file's frame: identity when it states none. */
export function placedMoveOf(at: { placement: ExternalPartRef; body: string }): Placement {
  return at.placement.moves?.find((m) => m.body === at.body)?.placement ?? identityPlacement();
}

/**
 * `doc` with the body's move in its file's frame set to `move` as typed (the placement panel's numbers are the
 * `moves` entry's numbers); null or identity leaves the body where its file puts it (no entry).
 */
export function withPlacedMoveSet(doc: ThreeDDocument, at: { placement: ExternalPartRef; body: string }, move: Placement | null): ThreeDDocument {
  const f = doc.features[at.placement.id] as ExternalPartRef;
  const rest = (f.moves ?? []).filter((m) => m.body !== at.body);
  const still = !move || (move.position.every((v) => Math.abs(v) < 1e-9) && Math.abs(move.quaternion[3]) > 1 - 1e-12 && Math.abs((move.scale || 1) - 1) < 1e-12);
  const next: Placement | null = still ? null : { position: move.position.map(round) as [number, number, number], quaternion: move.quaternion.map(round) as Quat, scale: round(move.scale || 1) };
  const moves = next ? [...rest, { body: at.body, placement: next }] : rest;
  const { moves: _drop, ...without } = f;
  return { ...doc, features: { ...doc.features, [f.id]: moves.length ? { ...f, moves } : (without as ExternalPartRef) } };
}
