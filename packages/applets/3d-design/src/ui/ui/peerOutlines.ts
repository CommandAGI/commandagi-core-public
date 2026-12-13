/**
 * Another person's selection in this part (docs/sync.md § multiplayer) → what the viewport outlines in their colour.
 *
 * A selection is what that person's deixis picker named (`ThreeDEditor.tsx` DeixisPicker, `Viewport.tsx` pickRegion):
 * a body (`node` = body id, kind `body`), a face of it (`path` `face/<n>`), or a feature (`node` = feature id), which
 * outlines every body the feature makes. Both people read the same file, so a body id names the same body on both
 * sides. A target that names nothing in this rebuild outlines nothing: it is not guessed.
 */
import type { PeerSelection } from "@commandagi/appkit-ui/editorPeers";

export interface PeerOutline {
  user: string;
  name: string;
  hue: number;
  bodyId: string;
  /** A face of the body, when the person selected a face. */
  faceIndex?: number;
}

/** The bodies of the current rebuild: each body's id and the features that make it. */
export interface OutlineBody {
  id: string;
  featureIds: readonly string[];
}

export function peerOutlines(
  peers: readonly PeerSelection[],
  bodies: readonly OutlineBody[],
): PeerOutline[] {
  const byId = new Map(bodies.map((b) => [b.id, b]));
  const out: PeerOutline[] = [];
  const seen = new Set<string>();
  const add = (p: PeerSelection, bodyId: string, faceIndex?: number) => {
    const key = `${p.user}\n${bodyId}\n${faceIndex ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ user: p.user, name: p.name, hue: p.hue, bodyId, ...(faceIndex !== undefined ? { faceIndex } : {}) });
  };
  for (const p of peers)
    for (const t of p.selection) {
      if (!t.node) continue;
      if (byId.has(t.node)) {
        const face = /^face\/(\d+)$/.exec(t.path ?? "");
        add(p, t.node, face ? Number(face[1]) : undefined);
        continue;
      }
      for (const b of bodies) if (b.featureIds.includes(t.node)) add(p, b.id);
    }
  return out;
}
