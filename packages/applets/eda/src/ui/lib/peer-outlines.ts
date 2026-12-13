/**
 * Another person's selection in this circuit (docs/sync.md § multiplayer) → the boxes the sheet outlines in their
 * colour, in sheet coordinates.
 *
 * A selection is what that person's sheet picker named (`SheetView.tsx`): `node` is the id of the scene's thing under
 * their click (a placed symbol, a wire, a junction, a net label) and `label` its reference (`R1`) or the id. Both people
 * read the same file, so the id names the same thing on both sides. A part's id outlines every placement of it; a
 * reference that no id matches outlines its part's placements. Anything else outlines nothing: it is not guessed.
 */
import type { PeerSelection } from "@commandagi/appkit-ui/editorPeers";
import type { OpGraph } from "@commandagi/document/graph";
import { wireOf } from "@commandagi/document/graph";
import { transformRect, unionRects, type Rect } from "@commandagi/2d-core/2d/geometry";
import { nodeBounds, walkScene, type Scene2D } from "@commandagi/2d-core/2d/scene";
import { isPlacementType } from "../../model/schematic/sheet";
import { readParts } from "../../model/circuit";

export interface SheetPeerOutline {
  user: string;
  name: string;
  hue: number;
  /** The graph node outlined: a placement, a wire, a junction or a label. */
  node: string;
  rect: Rect;
}

/** Each graph node the scene draws, with the box of everything drawn for it (world coordinates). */
export function sheetNodeRects(scene: Scene2D): Map<string, Rect> {
  const out = new Map<string, Rect>();
  for (const { node, worldTransform } of walkScene(scene.nodes)) {
    const id = node.source?.node;
    if (!id || node.kind === "group") continue;
    const local = nodeBounds({ ...node, transform: undefined }).rect;
    if (!local) continue;
    const rect = unionRects(out.get(id) ?? null, transformRect(worldTransform, local));
    if (rect) out.set(id, rect);
  }
  return out;
}

export function sheetPeerOutlines(
  peers: readonly PeerSelection[],
  scene: Scene2D,
  graph: OpGraph,
): SheetPeerOutline[] {
  const rects = sheetNodeRects(scene);
  const placementsOf = (part: string) =>
    Object.values(graph.nodes)
      .filter((n) => isPlacementType(n.type) && wireOf(n, "part")?.node === part)
      .map((n) => n.id);
  const partByRef = new Map(readParts(graph).map((p) => [p.params.ref, p.node.id]));
  const out: SheetPeerOutline[] = [];
  const seen = new Set<string>();
  for (const p of peers)
    for (const t of p.selection) {
      const ids = t.node && rects.has(t.node)
        ? [t.node]
        : t.node && graph.nodes[t.node]
          ? placementsOf(t.node)
          : t.label && partByRef.has(t.label)
            ? placementsOf(partByRef.get(t.label)!)
            : [];
      for (const id of ids) {
        const rect = rects.get(id);
        if (!rect || seen.has(`${p.user}\n${id}`)) continue;
        seen.add(`${p.user}\n${id}`);
        out.push({ user: p.user, name: p.name, hue: p.hue, node: id, rect });
      }
    }
  return out;
}

/** The boxes of the parts named by reference (a tab's linked selection: CircuitLinked), one per placement drawn. */
export function sheetPartOutlines(refs: Iterable<string>, scene: Scene2D, graph: OpGraph): { ref: string; node: string; rect: Rect }[] {
  const wanted = new Set(refs);
  if (!wanted.size) return [];
  const rects = sheetNodeRects(scene);
  const partRef = new Map(readParts(graph).filter((p) => wanted.has(p.params.ref)).map((p) => [p.node.id, p.params.ref]));
  const out: { ref: string; node: string; rect: Rect }[] = [];
  for (const n of Object.values(graph.nodes)) {
    if (!isPlacementType(n.type)) continue;
    const ref = partRef.get(wireOf(n, "part")?.node ?? "");
    const rect = ref ? rects.get(n.id) : undefined;
    if (ref && rect) out.push({ ref, node: n.id, rect });
  }
  return out;
}
