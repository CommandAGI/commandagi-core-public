/**
 * THE SCHEMATIC VISUAL PROJECTION — one compiler from a `SchDocument` to a `Scene2D`.
 *
 * A schematic is a NETLIST with a picture, not a drawing. Symbols, pins, nets, buses, hierarchical
 * sheets, ERC and the SPICE export read `SchDocument`, `lib/engine/connectivity.ts` and `lib/engine/`,
 * and none of that moves. What moves is the picture, which existed twice:
 *
 *   `ui/components/SchEditor.tsx`  ~180 lines of JSX `<polyline>`/`<circle>`/`<text>` plus a private
 *                                  `SymbolGlyph`, with its own colour constants and stroke widths.
 *   `lib/export/plot-sch.ts`       a hand-rolled SVG string builder with its own colour constants —
 *                                  and its own THIRD copy of `placePoint` and `pinTip`, the lib-local
 *                                  to sheet transform that `sch-render.ts` also defines and
 *                                  that `lib/engine/connectivity.ts` must agree with exactly or the
 *                                  netlist connects pins the picture does not.
 *
 * Three copies of one transform is how a schematic ends up meaning two different circuits. There is
 * one now, in `lib/render/sch-render.ts`, and this file is its only renderer-side consumer.
 */

import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import {
  pathFromEllipse,
  pathFromPolygon,
  pathFromRect,
  multiply,
  rotation,
  translation,
  type Rect,
} from "@commandagi/2d-core/2d/geometry";
import {
  group as sceneGroup,
  pathNode,
  solid,
  textNode,
  type Paint,
  type Scene2D,
  type SceneNode,
  type Stroke,
} from "@commandagi/2d-core/2d/scene";
import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import { FINAL_POLICY, type Degradation, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import { layoutText, type FontMetricsProvider, type TextBlock } from "@commandagi/2d-core/text";
import type { LibSymbol, SchDocument, SymbolInstance, SymGraphic } from "../model/sch-doc";
import { inSymbolBody } from "../model/sch-doc";
import type { SheetInstance } from "../engine/hierarchy";
import { placePoint, pinTip, sheetGeom } from "./sch-render";
import type { Pt } from "../core/geometry";
import { symbolGraphicPath } from "./symbol-graphics";

/** KiCad's schematic colours. One table, where there were two that had already diverged on labels. */
export const SCH_COLORS = {
  wire: "#008484",
  bus: "#0000C8",
  symbol: "#840000",
  pin: "#840000",
  text: "#000000",
  label: "#008484",
  globalLabel: "#CE5C00",
  junction: "#008484",
  noConnect: "#0000C8",
  fillBg: "#FFFFC2",
  selected: "#1E90FF",
  sheet: "#CE5C00",
  background: "#FFFFFF",
} as const;

const rgba = (css: string): Rgba => parseCssColor(css) ?? [0, 0, 0, 1];
const paintOf = (css: string): Paint => solid(rgba(css));

/** Schematic annotation is monospace — the convention KiCad and the SVG plot already used. */
const SCH_FONT = { family: "monospace", weight: 400, style: "normal" } as const;

const WIRE_W = 0.15;
const BUS_W = 0.3;
const SYMBOL_W = 0.15;

export interface SchSceneOptions {
  /** The element currently selected, by uuid. Highlighted rather than replaced. */
  selectedUuid?: string | null;
  /** A symbol instance being dragged, drawn at `ghostAt` instead of its stored position. */
  ghost?: { inst: SymbolInstance; at: Pt } | null;
  /** Hierarchical sheets to draw. They come from `lib/engine/hierarchy`, not from `SchDocument`. */
  sheets?: SheetInstance[];
  /** The in-progress wire chain, in sheet coordinates. */
  wirePreview?: Pt[] | null;
  /** Bus entries — the short diagonal stubs off a bus. Parsed by `lib/engine/bus`. */
  busEntries?: { at: Pt; size: { x: number; y: number } }[];
  /** Page background. Absent leaves the scene transparent. */
  background?: string;
  /** Override the scene bounds. `SchDocument.bbox()` pads by 20 mm, which is right for a plot and
   *  wrong for a thumbnail that should fit what is actually DRAWN (`ui/render/sch-bbox`). */
  bounds?: Rect;
  metrics?: FontMetricsProvider;
  /**
   * User-visible fallback text, supplied by the caller because this module is PORTABLE.
   *
   * A hierarchical sheet with no name and no file still has to say something, and the string it says
   * is a translated one. This compiler has no React and therefore no `useTranslations`, so the browser
   * editor passes its translations in and a headless caller (a plot, a thumbnail, an eval) gets the
   * English defaults below.
   *
   * The alternative is what the port to this compiler actually did: hardcode `"sheet"` and
   * `"(no file)"` in the engine. `check-catalog-freshness` caught it as an orphaned key — the guard's
   * own message says it, "or the reference that was removed is the bug", and here it was.
   */
  labels?: { unnamedSheet?: string; noFile?: string };
}

export interface CompiledSchScene {
  scene: Scene2D;
  degradations: Degradation[];
}

// ── the compiler ──────────────────────────────────────────────────────────────────────────────────

export function compileSchScene(doc: SchDocument, opts: SchSceneOptions = {}): CompiledSchScene {
  const degradations: Degradation[] = [];
  const libs = doc.libSymbols();
  const sel = opts.selectedUuid ?? null;
  const nodes: SceneNode[] = [];
  let seq = 0;
  const id = (p: string): string => `${p}-${seq++}`;

  const text = (
    nodeId: string,
    value: string,
    at: Pt,
    rot: number,
    size: number,
    color: string,
    anchor: "middle" | "start",
  ): SceneNode => {
    const block: TextBlock = {
      runs: [
        {
          text: value,
          style: {
            font: { ...SCH_FONT },
            sizePx: size || 1.27,
            lineHeight: 1.2,
            color: rgba(color),
          },
        },
      ],
      align: "start",
      direction: "auto",
      verticalAlign: "middle",
      overflow: "visible",
    };
    const layout = layoutText(block, { provider: opts.metrics });
    return sceneGroup(
      nodeId,
      [
        textNode(
          `${nodeId}-t`,
          layout,
          { x: anchor === "middle" ? -layout.width / 2 : 0, y: -layout.height / 2 },
          { fill: paintOf(color), label: value },
        ),
      ],
      { transform: multiply(translation(at.x, at.y), rotation((-rot * Math.PI) / 180)) },
    );
  };

  // ── wires and buses ────────────────────────────────────────────────────────────────────────────
  const wires: SceneNode[] = [];
  for (const w of doc.wires()) {
    if (w.pts.length < 2) continue;
    const selected = sel != null && w.uuid === sel;
    wires.push(
      pathNode(id("wire"), pathFromPolygon(w.pts, false), {
        stroke: {
          paint: paintOf(selected ? SCH_COLORS.selected : w.bus ? SCH_COLORS.bus : SCH_COLORS.wire),
          width: selected ? 0.4 : w.bus ? BUS_W : WIRE_W,
          cap: "round",
          join: "round",
        },
        source: { domain: "eda", node: w.uuid },
      }),
    );
  }
  for (const be of opts.busEntries ?? [])
    wires.push(
      pathNode(
        id("bus-entry"),
        pathFromPolygon([be.at, { x: be.at.x + be.size.x, y: be.at.y + be.size.y }], false),
        { stroke: { paint: paintOf(SCH_COLORS.bus), width: BUS_W } },
      ),
    );
  if (wires.length) nodes.push(sceneGroup("wires", wires, { label: "wires" }));

  // ── hierarchical sheets ────────────────────────────────────────────────────────────────────────
  const sheetNodes: SceneNode[] = [];
  for (const s of opts.sheets ?? []) {
    const g = sheetGeom(s);
    const box: Rect = {
      x: g.box.minX,
      y: g.box.minY,
      width: g.box.maxX - g.box.minX,
      height: g.box.maxY - g.box.minY,
    };
    const children: SceneNode[] = [
      pathNode(id("sheet-box"), pathFromRect(box), {
        stroke: { paint: paintOf(SCH_COLORS.sheet), width: 0.2 },
      }),
      text(
        id("sheet-name"),
        s.name || (opts.labels?.unnamedSheet ?? "(sheet)"),
        { x: box.x + 0.5, y: box.y - 0.8 },
        0,
        1.5,
        SCH_COLORS.sheet,
        "start",
      ),
      text(
        id("sheet-file"),
        `↳ ${s.file || (opts.labels?.noFile ?? "(no file)")}`,
        { x: box.x + 0.5, y: box.y + box.height + 1.8 },
        0,
        1.2,
        SCH_COLORS.text,
        "start",
      ),
    ];
    for (const gp of g.pins) {
      children.push(
        pathNode(id("sheet-pin"), pathFromEllipse(gp.at.x, gp.at.y, 0.4, 0.4), {
          fill: paintOf(SCH_COLORS.sheet),
        }),
      );
      children.push(
        text(
          id("sheet-pin-name"),
          gp.pin.name,
          { x: gp.at.x + gp.inward.x * 1.2, y: gp.at.y + gp.inward.y * 1.2 },
          0,
          1.2,
          SCH_COLORS.label,
          gp.side === "top" || gp.side === "bottom" ? "middle" : "start",
        ),
      );
    }
    sheetNodes.push(sceneGroup(id("sheet"), children, { source: { domain: "eda", node: s.uuid } }));
  }
  if (sheetNodes.length) nodes.push(sceneGroup("sheets", sheetNodes, { label: "sheets" }));

  // ── symbols ────────────────────────────────────────────────────────────────────────────────────
  const symbols: SceneNode[] = [];
  let missingLibs = 0;
  for (const inst of doc.symbols()) {
    const lib = libs.get(inst.libId);
    if (!lib) {
      // The editor drew a 4mm placeholder box here and the plot drew nothing at all. A symbol the
      // document names and cannot resolve is a fact the engineer must see, so the box wins — and the
      // report says how many there were.
      missingLibs++;
      const at = opts.ghost && opts.ghost.inst === inst ? opts.ghost.at : inst.at;
      const color = sel != null && inst.uuid === sel ? SCH_COLORS.selected : SCH_COLORS.symbol;
      symbols.push(
        sceneGroup(
          id("symbol-missing"),
          [
            pathNode(
              id("missing-box"),
              pathFromRect({ x: at.x - 2, y: at.y - 2, width: 4, height: 4 }),
              {
                stroke: { paint: paintOf(color), width: SYMBOL_W },
              },
            ),
            text(
              id("missing-ref"),
              inst.ref || inst.libId,
              { x: at.x, y: at.y - 2.5 },
              0,
              1.2,
              color,
              "middle",
            ),
          ],
          { source: { domain: "eda", node: inst.uuid } },
        ),
      );
      continue;
    }
    const placed = opts.ghost && opts.ghost.inst === inst ? { ...inst, at: opts.ghost.at } : inst;
    symbols.push(
      symbolNode(id("symbol"), placed, lib, sel != null && inst.uuid === sel, text, id, opts),
    );
  }
  if (missingLibs)
    degradations.push({
      code: "lib-symbol-missing",
      detail: `${missingLibs} symbol instance(s) name a lib_symbol this document does not define; a placeholder box is drawn instead of the symbol`,
      severity: "substitution",
    });
  if (symbols.length) nodes.push(sceneGroup("symbols", symbols, { label: "symbols" }));

  // ── junctions ──────────────────────────────────────────────────────────────────────────────────
  const junctions: SceneNode[] = [];
  for (const j of doc.junctions()) {
    const selected = sel != null && j.uuid === sel;
    const r = selected ? 0.6 : 0.45;
    junctions.push(
      pathNode(id("junction"), pathFromEllipse(j.at.x, j.at.y, r, r), {
        fill: paintOf(selected ? SCH_COLORS.selected : SCH_COLORS.junction),
        source: { domain: "eda", node: j.uuid },
      }),
    );
  }
  if (junctions.length) nodes.push(sceneGroup("junctions", junctions, { label: "junctions" }));

  // ── no-connect crosses ─────────────────────────────────────────────────────────────────────────
  const noConnects: SceneNode[] = [];
  for (const nc of doc.noConnects()) {
    const stroke: Stroke = { paint: paintOf(SCH_COLORS.noConnect), width: WIRE_W };
    noConnects.push(
      pathNode(
        id("noconnect"),
        {
          subpaths: [
            {
              start: { x: nc.at.x - 0.6, y: nc.at.y - 0.6 },
              segments: [{ to: { x: nc.at.x + 0.6, y: nc.at.y + 0.6 } }],
            },
            {
              start: { x: nc.at.x - 0.6, y: nc.at.y + 0.6 },
              segments: [{ to: { x: nc.at.x + 0.6, y: nc.at.y - 0.6 } }],
            },
          ],
        },
        { stroke, source: { domain: "eda", node: nc.uuid } },
      ),
    );
  }
  if (noConnects.length)
    nodes.push(sceneGroup("no-connects", noConnects, { label: "no-connects" }));

  // ── labels and free text ───────────────────────────────────────────────────────────────────────
  const labels: SceneNode[] = [];
  for (const l of doc.labels()) {
    const selected = sel != null && l.uuid === sel;
    const color = selected
      ? SCH_COLORS.selected
      : l.kind === "local"
        ? SCH_COLORS.label
        : SCH_COLORS.globalLabel;
    labels.push(text(id("label"), l.text, l.at, l.rot, l.size, color, "start"));
  }
  for (const t of doc.texts())
    labels.push(text(id("text"), t.text, t.at, t.rot, t.size, SCH_COLORS.text, "start"));
  if (labels.length) nodes.push(sceneGroup("labels", labels, { label: "labels" }));

  // ── the in-progress wire ───────────────────────────────────────────────────────────────────────
  if (opts.wirePreview && opts.wirePreview.length > 1)
    nodes.push(
      pathNode(id("wire-preview"), pathFromPolygon(opts.wirePreview, false), {
        stroke: {
          paint: paintOf(SCH_COLORS.selected),
          width: WIRE_W,
          dash: [0.6, 0.4],
          cap: "round",
        },
      }),
    );

  const bb = doc.bbox(); // already padded by 20mm
  const bounds = opts.bounds ?? {
    x: bb.minX,
    y: bb.minY,
    width: Math.max(1e-6, bb.maxX - bb.minX),
    height: Math.max(1e-6, bb.maxY - bb.minY),
  };
  return {
    scene: {
      bounds,
      background: opts.background ? paintOf(opts.background) : undefined,
      nodes,
      // A sheet is millimetres, like the board it becomes.
      unit: "mm-pcb",
      source: { domain: "eda" },
    },
    degradations,
  };
}

type TextFactory = (
  nodeId: string,
  value: string,
  at: Pt,
  rot: number,
  size: number,
  color: string,
  anchor: "middle" | "start",
) => SceneNode;

function symbolNode(
  nodeId: string,
  inst: SymbolInstance,
  lib: LibSymbol,
  selected: boolean,
  text: TextFactory,
  id: (p: string) => string,
  opts: SchSceneOptions,
): SceneNode {
  void opts;
  const outline = selected ? SCH_COLORS.selected : SCH_COLORS.symbol;
  const stroke: Stroke = { paint: paintOf(outline), width: SYMBOL_W, cap: "round", join: "round" };
  const children: SceneNode[] = [];

  // ONLY THIS PLACEMENT'S UNIT AND BODY STYLE. `lib` is the flattened union of every sub-symbol, so
  // without this a quad NAND draws all four gate bodies on top of each other at every placement.
  for (const g of lib.graphics) {
    if (!inSymbolBody(g, inst.unit, inst.style)) continue;
    const node = symGraphicNode(id("sym-g"), g, inst, stroke, outline, text, id);
    if (node) children.push(node);
  }

  // Pins are the line from the body to the connection point. `pinTip` is THE transform the netlist
  // engine also uses — the reason it is imported rather than rewritten here.
  for (const pin of lib.pins) {
    if (pin.hide) continue;
    if (!inSymbolBody(pin, inst.unit, inst.style)) continue;
    children.push(
      pathNode(id("pin"), pathFromPolygon([placePoint(pin.at, inst), pinTip(pin, inst)], false), {
        stroke: {
          paint: paintOf(selected ? SCH_COLORS.selected : SCH_COLORS.pin),
          width: SYMBOL_W,
        },
      }),
    );
  }

  for (const f of inst.fields) {
    if (f.hide || !f.value) continue;
    if (f.name !== "Reference" && f.name !== "Value") continue;
    children.push(text(id("field"), f.value, f.at, f.rot, 1.27, outline, "middle"));
  }

  return sceneGroup(nodeId, children, {
    source: { domain: "eda", node: inst.uuid },
    label: `${inst.ref} ${inst.value}`.trim(),
  });
}

/** `background` and `outline` are KiCad's two symbol fill words; anything else is unfilled. */
function fillPaint(fill: string): Paint | undefined {
  if (fill === "background") return paintOf(SCH_COLORS.fillBg);
  if (fill === "outline") return paintOf(SCH_COLORS.symbol);
  return undefined;
}

function symGraphicNode(
  nodeId: string,
  g: SymGraphic,
  inst: SymbolInstance,
  stroke: Stroke,
  color: string,
  text: TextFactory,
  id: (p: string) => string,
): SceneNode | null {
  if (g.kind === "text")
    return text(id("sym-text"), g.text, placePoint(g.at, inst), g.rot, g.size, color, "middle");
  if (g.kind === "poly" && g.pts.length < 2) return null;
  return pathNode(nodeId, symbolGraphicPath(g, inst), {
    stroke,
    ...("fill" in g ? { fill: fillPaint(g.fill) } : {}),
  });
}

// ── the vector render entry point ─────────────────────────────────────────────────────────────────

/**
 * Render a schematic to SVG through the shared vector backend.
 *
 * `fragment` returns just the CONTENT of the document, without a root `<svg>` — what the editor needs
 * to place inside the `<svg>` it already owns the handlers on. The substrate has no option for that
 * yet (`SvgBackendOptions` always writes a root), so the split is done on a string this function just
 * produced and interprets nothing; it is reported upstream as a `fragment?: boolean` on the backend.
 */
export function renderSchSvg(
  doc: SchDocument,
  opts: SchSceneOptions = {},
): { svg: string; fragment: string; report: RenderReport; compiled: CompiledSchScene } {
  const compiled = compileSchScene(doc, opts);
  const b = compiled.scene.bounds;
  const { vector, report } = renderSceneToSvg(
    compiled.scene,
    {
      region: { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height },
      scale: 1,
      target: {
        sampleFormat: "rgba8",
        colorSpace: "srgb",
        alphaMode: "straight",
        storage: "cpu",
        extent: { width: 0, height: 0 },
      },
      policy: FINAL_POLICY,
    },
    { image: () => null },
    { pretty: true },
  );
  report.degradations.push(...compiled.degradations);
  const svg = vector ?? "";
  const open = svg.indexOf(">");
  const close = svg.lastIndexOf("</svg>");
  return {
    svg,
    fragment: open >= 0 && close > open ? svg.slice(open + 1, close) : "",
    report,
    compiled,
  };
}
