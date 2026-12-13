/** Imported symbol bodies are editable Draw graphs, compiled by the ordinary shared Draw renderer. */
import {
  addDrawNode,
  appendLayer,
  compositeId,
  createDrawGraph,
  evaluateDrawGraph,
} from "@commandagi/app-draw/graph";
import { compileScene, fromGeometrySubPath } from "@commandagi/app-draw/scene";
import { type OpGraph } from "@commandagi/document/graph";
import { connect } from "@commandagi/document/graph/mutate";
import { applyPoint, type Vec2 } from "@commandagi/2d-core/2d/geometry";
import { parseCssColor } from "@commandagi/2d-core/color";
import { sceneBounds, walkScene, type Paint, type Scene2D } from "@commandagi/2d-core/2d/scene";
import { layoutText, type FontMetricsProvider, type TextBlock } from "@commandagi/2d-core/text";
import type { LibSymbol } from "../../lib/model/sch-doc";
import { symbolGraphicPath } from "../../lib/render/symbol-graphics";
import { SCH_COLORS } from "../../lib/render/sch-scene";
import type { EdaSymbolArtwork } from "../circuit";

import { wiresInto, appendChannel, setVariadicBindings } from "@commandagi/document/graph";
/** Use the supported evaluator demand path: the shared compiler consumes authored vector outputs,
 * while the terminal pixel composite remains unevaluated. The saved graph is never modified. */
export function symbolArtworkScene(graph: OpGraph, metrics?: FontMetricsProvider): Scene2D {
  const id = compositeId(graph),
    terminal = graph.nodes[id];
  if (!terminal) throw new Error("Symbol artwork has no Draw artboard");
  const evaluated = evaluateDrawGraph(graph, { sceneOnly: true });
  if (Object.keys(evaluated.errors).length)
    throw new Error(
      `Symbol artwork could not be evaluated: ${Object.values(evaluated.errors).join("; ")}`,
    );
  const scene = compileScene(graph, evaluated, id, { metrics });
  scene.unit = "mm"; // one authored Draw coordinate is one millimetre in this EDA-owned body
  return scene;
}

const FILL_BACKGROUND = parseCssColor(SCH_COLORS.fillBg)!;
const FILL_OUTLINE = parseCssColor(SCH_COLORS.symbol)!;
const sameColor = (a: readonly number[], b: readonly number[]) => a.every((v, i) => v === b[i]);
const n = (v: number) => String(Math.round(v * 1e4) / 1e4);

/**
 * A drawn symbol body as KiCad's own graphics, so a body no library file holds can be written into one:
 * each straight run is a `(polyline)`, each cubic segment a `(bezier)`, and authored text keeps its
 * anchor. Coordinates go back to symbol-local y-up (the sheet is y-down) and are placed where the body
 * was drawn, so a circuit converted to code draws the same symbol when its library is read again.
 */
export function exportSymbolArtwork(artwork: EdaSymbolArtwork): string[] {
  const scene = symbolArtworkScene(artwork.graph);
  const out: string[] = [];
  const xy = (m: Parameters<typeof applyPoint>[0], p: Vec2): string => {
    const w = applyPoint(m, p);
    return `(xy ${n(w.x + artwork.origin.x)} ${n(-(w.y + artwork.origin.y))})`;
  };
  const fillType = (fill: Paint | undefined): string => {
    if (!fill || fill.kind !== "solid") return "none";
    if (sameColor(fill.color, FILL_BACKGROUND)) return "background";
    if (sameColor(fill.color, FILL_OUTLINE)) return "outline";
    return "none";
  };
  const stroke = (width: number, fill: string, kind: string, pts: string[]) =>
    `      (${kind} (pts ${pts.join(" ")}) (stroke (width ${n(width)}) (type default)) (fill (type ${fill})))`;
  for (const { node, worldTransform } of walkScene(scene.nodes)) {
    if (node.kind === "path") {
      const width = node.stroke?.paint.kind === "solid" ? node.stroke.width : 0;
      const fill = fillType(node.fill);
      for (const sub of node.path.subpaths) {
        /** The straight run open at this point; a curve ends it and starts a new one. */
        let run: string[] = [xy(worldTransform, sub.start)];
        let from = sub.start;
        const flush = () => {
          if (run.length > 1) out.push(stroke(width, fill, "polyline", [...run]));
          run = [];
        };
        for (const seg of sub.segments) {
          if (seg.c1 && seg.c2) {
            flush();
            // KiCad's bezier is one cubic: the start, its two controls and its end.
            out.push(stroke(width, fill, "bezier", [
              xy(worldTransform, from),
              xy(worldTransform, seg.c1),
              xy(worldTransform, seg.c2),
              xy(worldTransform, seg.to),
            ]));
          } else run.push(xy(worldTransform, seg.to));
          from = seg.to;
        }
        if (sub.closed) {
          const first = xy(worldTransform, sub.start);
          if (run.length && run[run.length - 1] !== first) run.push(first);
        }
        flush();
      }
    } else if (node.kind === "text") {
      const center = applyPoint(worldTransform, {
        x: node.origin.x + node.layout.width / 2,
        y: node.origin.y + node.layout.height / 2,
      });
      const size = node.layout.block.runs[0]?.style.sizePx ?? 1.27;
      // Arrange: the sheet is y-down, so the text's turn is the scene's, negated.
      const angle = (-Math.atan2(worldTransform[1], worldTransform[0]) * 180) / Math.PI;
      out.push(
        `      (text ${JSON.stringify(node.layout.plainText)} (at ${n(center.x + artwork.origin.x)} ${n(-(center.y + artwork.origin.y))} ${n(angle)}) (effects (font (size ${n(size)} ${n(size)}))))`,
      );
    }
  }
  return out;
}

export function importSymbolArtwork(lib: LibSymbol): EdaSymbolArtwork[] {
  const groups = new Map<string, typeof lib.graphics>();
  for (const graphic of lib.graphics) {
    const key = `${graphic.unit}:${graphic.style}`;
    const group = groups.get(key) ?? [];
    group.push(graphic);
    groups.set(key, group);
  }
  return [...groups.values()].map((graphics) => {
    let graph = createDrawGraph({
      id: `symbol:${lib.id}:${graphics[0]!.unit}:${graphics[0]!.style}`,
      width: 1,
      height: 1,
      background: "none",
    });
    const terminal = compositeId(graph);
    for (const graphic of graphics) {
      if (graphic.kind === "text") {
        const size = graphic.size || 1.27;
        const block: TextBlock = {
          runs: [
            {
              text: graphic.text,
              style: {
                font: { family: "monospace", weight: 400, style: "normal" },
                sizePx: size,
                lineHeight: 1.2,
              },
            },
          ],
          align: "start",
          direction: "auto",
          verticalAlign: "top",
          overflow: "visible",
        };
        const layout = layoutText(block);
        const text = addDrawNode(graph, "text", {
          text: graphic.text,
          x: -layout.width / 2,
          y: -layout.height / 2,
          w: layout.width,
          family: "monospace",
          size,
          lineHeight: 1.2,
          fill: SCH_COLORS.symbol,
        });
        const transformed = addDrawNode(text.graph, "transform", {
          x: graphic.at.x,
          y: -graphic.at.y,
          rotation: (-graphic.rot * Math.PI) / 180,
        });
        graph = connect(transformed.graph, text.id, "out", transformed.id, "in");
        graph = appendChannel(graph, transformed.id, "out", terminal, "layers");
      } else {
        const path = symbolGraphicPath(graphic, { at: { x: 0, y: 0 }, rot: 0, mirror: "" });
        const fill = "fill" in graphic ? graphic.fill : "none";
        graph = appendLayer(graph, "path", {
          subpaths: path.subpaths.map(fromGeometrySubPath),
          fill:
            fill === "background"
              ? SCH_COLORS.fillBg
              : fill === "outline"
                ? SCH_COLORS.symbol
                : "none",
          stroke: {
            paint: { kind: "solid", color: SCH_COLORS.symbol },
            width: 0.15,
            cap: "round",
            join: "round",
          },
        }).graph;
      }
    }
    const bounds = sceneBounds(symbolArtworkScene(graph)).rect ?? {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    };
    const origin = { x: bounds.x, y: bounds.y };
    // Retain an ordinary drawable artboard, not a cropped one-pixel cache. The offset is a declared
    // relation between that artboard and the electrical symbol origin.
    const layers = wiresInto(graph.nodes[terminal], "layers");
    const { pages: _pages, ...meta } = graph.meta ?? {};
    graph = {
      ...graph,
      nodes: { ...graph.nodes, [terminal]: setVariadicBindings(graph, terminal, "layers", []).nodes[terminal]! },
      meta: { ...meta, width: Math.max(1, bounds.width), height: Math.max(1, bounds.height) },
    };
    for (const layer of layers) {
      const moved = addDrawNode(graph, "transform", { x: -origin.x, y: -origin.y });
      graph = connect(moved.graph, layer.node, layer.port, moved.id, "in");
      graph = appendChannel(graph, moved.id, "out", terminal, "layers");
    }
    return { unit: graphics[0]!.unit, style: graphics[0]!.style, origin, graph };
  });
}
