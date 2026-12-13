/**
 * THE 3D EDITOR'S OWN OPERATIONS ON A DOCUMENT, WITHOUT THE EDITOR (docs/operations-and-tools.md § the 3D editor): how
 * the api Worker and the local host run `threed_emboss_text`, `threed_fillet_all_edges`, `threed_sketch_offset` … on
 * the document a `.3d.tsx` declares. The declaration's `run` is the editor's; this is its context there:
 *
 *   the sketch being edited, its selection   the tool's `sketch` and `entities` arguments
 *   the font that turns text into outlines   a bundled face, or a font file read beside the document (`deps.read`)
 *   the edges of the rebuilt bodies          a headless kernel (`deps.edges`: the 3D design service's `/edges`)
 *   the camera of the viewport               the tool's `camera` argument (Save view)
 *
 * What each operation does to the document is `ui/model/editor-operations.ts`, which the editor's store calls too.
 */
import { bodyStateAt } from "@commandagi/3d-core/feature-graph";
import { addFeature } from "@commandagi/3d-core/document";
import type { ThreeDDocument, TopoRef } from "@commandagi/3d-core/types";
import type { Params } from "@commandagi/appkit-ui/operations/define";
import type { ThreeDEditorContext, ThreeDEditorOperation } from "./editor-operations";
import { chamferEdgesFeature, editSketch, embossDocument, filletEdgesFeature, saveViewDocument } from "./ui/model/editor-operations";
import { circularPatternEntities, moveEntities, offsetEntities, patternEntities, scaleEntities } from "./ui/model/sketch/ops";
import { putEquationCurve } from "./ui/model/sketch/equation";
import { insertDrawingIntoSketch } from "./ui/model/sketch/insert-file";
import { centerContours, loadFont, putText, textSketch, textToContours } from "./ui/model/sketch/text";
import { DEFAULT_SKETCH_FONT, loadSketchFont } from "./ui/model/sketch/fonts";

/** The sketch an operation edits: the editor's sketch being edited. The entities it acts on are the operation's own `entities`. */
export interface ThreeDEditorTarget {
  sketch?: string;
}

export interface ThreeDEditorDeps {
  /** A ref to every edge of every body of the rebuilt document (`ui/model/topology.ts` `allEdgeRefs`), from a kernel. */
  edges(doc: ThreeDDocument): Promise<TopoRef[]>;
  /**
   * A file by its path from the document's folder, or null when there is none: what a text's font file is read from,
   * as the editor reads it beside the document. Absent → a font file is refused by name.
   */
  read?(path: string): Promise<Uint8Array | ArrayBuffer | null>;
}

/**
 * Run one of the editor's own operations on `doc`; → the document after it and the ids of the features it added.
 * Throws with the reason when it cannot run (no such sketch, an entity the sketch does not have, a text with no
 * outlines, a part with no edges, a kernel that is not there).
 */
export async function applyThreeDEditorOperation(
  doc: ThreeDDocument,
  op: ThreeDEditorOperation,
  params: Params,
  target: ThreeDEditorTarget,
  deps: ThreeDEditorDeps,
): Promise<{ doc: ThreeDDocument; added: string[] }> {
  let next = doc;
  const read = deps.read;
  const readFile = read
    ? async (path: string) => {
        const b = await read(path);
        return b ? (b instanceof Uint8Array ? b : new Uint8Array(b)) : null;
      }
    : undefined;
  /** The target sketch's geometry changed by `change`, after checking that it has every entity named (when some are). */
  const inSketch = (change: Parameters<typeof editSketch>[2], entities?: readonly string[]) => {
    if (!target.sketch) throw new Error("name the sketch to edit (sketch)");
    if (entities?.length === 0) throw new Error(`name the points and segments of ${target.sketch} to act on (entities)`);
    next = editSketch(next, target.sketch, (s) => {
      const missing = (entities ?? []).filter((id) => !s.points[id] && !s.segments[id]);
      if (missing.length) throw new Error(`${target.sketch} has no point or segment ${missing.join(", ")}`);
      change(s);
    });
  };
  const outlines = async (text: string, size: number, what: string) => {
    const contours = textToContours(await loadFont(), text, size);
    if (contours.length === 0) throw new Error(`"${text}" has no outlines${what}`);
    return contours;
  };
  const allEdges = async () => {
    const edges = await deps.edges(next);
    if (edges.length === 0) throw new Error("the part has no edges: it has no body yet");
    return edges;
  };
  const ctx: ThreeDEditorContext = {
    addFeature: () => {
      throw new Error(`${op.id} adds no single feature`);
    },
    hasBodies: () => bodyStateAt(next).length > 0,
    sketchActive: () => next.features[target.sketch ?? ""]?.type === "sketch",
    embossText: async (p) => void (next = embossDocument(next, p, textSketch(centerContours(await outlines(p.text, p.size, ` to ${p.mode}`))))),
    filletAllEdges: async (p) => void (next = addFeature(next, filletEdgesFeature(await allEdges(), p))),
    chamferAllEdges: async (p) => void (next = addFeature(next, chamferEdgesFeature(await allEdges(), p))),
    sketchOffset: (p) => inSketch((s) => offsetEntities(s, p.entities, p.distance), p.entities),
    sketchMove: (p) => inSketch((s) => moveEntities(s, p.entities, p.across, p.up, p.copy ?? false), p.entities),
    sketchPattern: (p) => inSketch((s) => patternEntities(s, p.entities, p.across, p.up, p.columns, p.rows), p.entities),
    sketchCircularPattern: (p) => inSketch((s) => circularPatternEntities(s, p.entities, [p.centerX, p.centerY], p.count, p.sweep), p.entities),
    sketchText: async (p) => {
      const face = p.font ?? DEFAULT_SKETCH_FONT;
      // A font file is read from the document's folder, as the editor reads it.
      const contours = textToContours(await loadSketchFont(face, readFile), p.text, 1);
      if (contours.length === 0) throw new Error(`"${p.text}" has no outlines`);
      inSketch((s) => void putText(s, { text: p.text, font: face, size: p.size, at: [p.x ?? 0, p.y ?? 0], angle: p.angle ?? 0 }, contours));
    },
    sketchScale: (p) => inSketch((s) => void scaleEntities(s, p.entities, p.factor, [p.centerX, p.centerY], p.copy ?? false), p.entities),
    sketchEquation: (p) => inSketch((s) => void putEquationCurve(s, p)),
    sketchInsertDrawing: (p) => inSketch((s) => void insertDrawingIntoSketch(s, p.text, p.format, p.x !== undefined && p.y !== undefined ? [p.x, p.y] : undefined)),
    nextViewName: () => `View ${(next.views?.length ?? 0) + 1}`,
    saveView: (p) => void (next = saveViewDocument(next, p)),
  };
  if (op.when && !op.when(ctx)) {
    if (!target.sketch) throw new Error("the part has no body yet");
    throw new Error(`${target.sketch} is not a sketch of this part`);
  }
  await op.run(params, ctx);
  return { doc: next, added: Object.keys(next.features).filter((id) => !doc.features[id]) };
}
