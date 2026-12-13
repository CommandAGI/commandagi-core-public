/**
 * THE PCB VISUAL PROJECTION — one compiler from a `BoardView` to a `Scene2D`.
 *
 * A PCB is NOT a drawing. Layers, nets, pads, tracks, vias, zones, clearances, drill sizes and
 * millimetres are electrical and manufacturing facts, and they stay in `BoardView`, `lib/engine`
 * and `lib/export` where the DRC, the netlist and the Gerber writer read them. Nothing here can
 * change what a board IS.
 *
 * What this file replaces is the drawing, which existed TWICE and disagreed with itself:
 *
 *   `ui/render/pcb-render.ts`  a Canvas2D walker for the editor — its own layer-colour table, its own
 *                              pad geometry, real `ctx.arc` arcs, `sans-serif` text.
 *   `lib/export/plot-pcb.ts`   a hand-rolled SVG string builder for the plot — a SECOND copy of the
 *                              same layer-colour table, a second pad geometry, arcs flattened to
 *                              polylines, `monospace` text, and a different draw order.
 *
 * So the board a user routed and the board a fab plot showed were two interpretations, and neither
 * could say which one you were looking at. Both are gone. This compiles ONE `Scene2D`; the canvas
 * backend draws it for the editor and the SVG backend writes it for the plot, each returning a
 * `RenderReport`. A layer colour, a pad outline and a text baseline are now decided once.
 */

import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import {
  pathFromEllipse,
  pathFromPolygon,
  pathFromRect,
  pathFromRoundRect,
  multiply,
  rotation,
  translation,
  type Path,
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
import { FINAL_POLICY, type Degradation, type RenderReport } from "@commandagi/2d-core/2d/runtime";
import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import { layoutText, type FontMetricsProvider, type TextBlock } from "@commandagi/2d-core/text";
import type { BoardView } from "../model/board-view";
import type { CircuitMarks } from "@commandagi/world/design-diff.js";
import type { GraphicView, PadView, TextView } from "../model/types";
import { arcToPolyline, type Pt } from "../core/geometry";
import { layerColor } from "../../model/layer-color";
import { drawnAngle } from "../export/stroke-font";

// ── layer identity — an ELECTRICAL fact, and now stated once ──────────────────────────────────────

// THE COLOUR TABLE IS NOT HERE ANY MORE. It lived here, and a SECOND answer to the same question
// lived in `model/layer-planes.ts`, so one board showed `F.Cu` as `#C83434` on this canvas and as
// `#cf3030` in the 3D tab's layer list. Both now route through `model/layer-color.ts`, which is the
// one place that answers "what colour is this layer" for the whole package.

/**
 * The 2D COMPOSITING ORDER — which artwork is painted over which in this top-down view.
 *
 * THIS IS NOT THE CROSS-SECTION, and it must never be read as one: it puts every mask above every
 * copper and `B.SilkS` above `F.Cu`, because a top-down board view wants the legends legible over the
 * copper on both sides. Where a layer physically SITS is the `LayerStack` (`model/layer-stack.ts`)
 * and nothing else; this is a painter's-algorithm key for one renderer.
 */
export function layerPaintOrder(name: string): number {
  const order = [
    "B.Cu",
    "In4.Cu",
    "In3.Cu",
    "In2.Cu",
    "In1.Cu",
    "F.Cu",
    "B.Mask",
    "F.Mask",
    "B.Paste",
    "F.Paste",
    "B.SilkS",
    "F.SilkS",
    "B.Fab",
    "F.Fab",
    "B.CrtYd",
    "F.CrtYd",
    "Edge.Cuts",
    "Margin",
  ];
  const i = order.indexOf(name);
  return i === -1 ? 50 : i;
}

const rgba = (css: string): Rgba => parseCssColor(css) ?? [0.53, 0.53, 0.53, 1];
const paintOf = (css: string): Paint => solid(rgba(css));

/** The board background — what a drill hole and a via barrel are knocked out with. */
export const DARK_BOARD = "#010409";

const SELECTED = "#ffffff";
const HIGHLIGHT = "#ffd24a";
/** The outline of a part a tab's linked selection names: apart from the board's own selection and the changes' colours. */
const LINKED = "#e879f9";
/** What changed (the Changes tab): added green, changed or renamed teal, moved blue, as the sheet and the 3D editor paint it. */
const CHANGE_COLORS: Record<string, string> = { added: "#2fa84f", changed: "#14a3a3", renamed: "#14a3a3", rewired: "#3b82f6", moved: "#3b82f6" };
const VIA_COPPER = "#c9b067";

// ── options ───────────────────────────────────────────────────────────────────────────────────────

/** The in-progress track chain a router draws while the cursor moves. Routing semantics stay in EDA;
 *  this is only how the chain LOOKS. */
export interface RoutePreview {
  /** Committed points of the chain (includes the start). */
  pts: Pt[];
  /** Live legs from the last committed point to the cursor (corner…end). */
  live: Pt[];
  width: number;
  layer: string;
  /** A magnetic snap target is under the cursor. */
  snapped?: boolean;
}

export interface PcbSceneOptions {
  visibleLayers: Set<string>;
  /** Dim everything not on this net. `null` draws every net at full strength. */
  selectedNet?: number | null;
  /** Elements drawn as selected, by their {@link ElementIdentity.id}. */
  selected?: ReadonlySet<string>;
  showFootprints?: boolean;
  showZones?: boolean;
  showText?: boolean;
  /** Board background. Absent leaves the scene transparent (a plot on white sets it explicitly). */
  background?: string;
  /** Selection outline width, in DOCUMENT units — pass `2 / zoom` to keep it 2 client px at any zoom. */
  highlightWidth?: number;
  /** Text smaller than this (document units) is not drawn. The editor's level-of-detail rule; it is
   *  reported once per scene rather than left as a silent omission. */
  cullTextBelow?: number;
  routePreview?: RoutePreview | null;
  airwires?: { a: Pt; b: Pt }[] | null;
  /** The ends of copper that name a pad or via they do not reach (`DocumentBoard.brokenEnds`): drawn broken, in red. */
  brokenEnds?: readonly { at: Pt }[] | null;
  /** Metrics provider for text layout. Omit for the deterministic built-in (AFM) provider. */
  metrics?: FontMetricsProvider;
  /** Margin around the board bounding box, in mm. */
  margin?: number;
  /** What changed since the file's last commit (`circuitMarks`): parts, pads and nets' copper outlined in their colour. */
  changes?: CircuitMarks | null;
  /**
   * The parts a tab's linked selection names, by reference (docs/regions.md § linked selection): a BOM line chosen, a
   * part picked on the sheet. Picked parts are outlined wide, pointed ones thin.
   */
  linked?: { picked: ReadonlySet<string>; pointed: ReadonlySet<string> } | null;
}

export interface CompiledPcbScene {
  scene: Scene2D;
  degradations: Degradation[];
}

/**
 * Reference-designator and value text on a board is MONOSPACE.
 *
 * The two deleted renderers disagreed — the editor asked for `sans-serif`, the plot for `monospace` —
 * so a silkscreen string measured differently depending on where you looked at it. KiCad's own stroke
 * font is a fixed-pitch engineering face, so the plot's choice is the one that survives.
 */
const PCB_FONT = { family: "monospace", weight: 400, style: "normal" } as const;

// ── the compiler ──────────────────────────────────────────────────────────────────────────────────

export function compilePcbScene(doc: BoardView, opts: PcbSceneOptions): CompiledPcbScene {
  const degradations: Degradation[] = [];
  const vis = opts.visibleLayers;
  const selectedNet = opts.selectedNet ?? null;
  const dim = selectedNet != null;
  const matches = (net: number): boolean => !dim || net === selectedNet;
  const sel = opts.selected ?? new Set<string>();
  const isSel = (id: string): boolean => sel.size > 0 && sel.has(id);
  const hl = opts.highlightWidth ?? 0.2;
  const bg = opts.background;

  const nodes: SceneNode[] = [];
  const selection: SceneNode[] = [];
  let seq = 0;
  const id = (prefix: string): string => `${prefix}-${seq++}`;

  // ── zones (filled copper pours) ────────────────────────────────────────────────────────────────
  if (opts.showZones !== false) {
    const zoneNodes: SceneNode[] = [];
    for (const z of doc.zones()) {
      for (const fp of z.filledPolygons) {
        if (!vis.has(fp.layer) || fp.pts.length < 3) continue;
        zoneNodes.push(
          pathNode(id("zone"), pathFromPolygon(fp.pts), {
            fill: paintOf(layerColor(fp.layer)),
            opacity: matches(z.net) ? 0.22 : 0.05,
            source: { domain: "eda", node: "zone" },
          }),
        );
      }
    }
    // A zone's outline, dashed as KiCad hatches a zone's edge: a zone is on the board before it is filled.
    for (const z of doc.zones()) {
      if (z.outline.length < 3 || !z.layers.some((l) => vis.has(l))) continue;
      const layer = z.layers.find((l) => vis.has(l))!;
      zoneNodes.push(
        pathNode(id("zone-outline"), pathFromPolygon(z.outline), {
          stroke: { paint: paintOf(isSel(z.id) ? SELECTED : layerColor(layer)), width: hl * 0.5, dash: [hl * 2, hl * 1.5] },
          opacity: matches(z.net) ? 0.9 : 0.12,
          source: { domain: "eda", node: "zone" },
        }),
      );
    }
    if (zoneNodes.length) nodes.push(sceneGroup("zones", zoneNodes, { label: "zones" }));
  }

  // ── tracks and arcs, back copper to front copper ───────────────────────────────────────────────
  const tracks = doc.tracks();
  const arcs = doc.arcs();
  const present = new Set<string>();
  for (const t of tracks) present.add(t.layer);
  for (const a of arcs) present.add(a.layer);
  const ordered = [...present].sort((a, b) => layerPaintOrder(a) - layerPaintOrder(b));

  const trackNodes: SceneNode[] = [];
  for (const layer of ordered) {
    if (!vis.has(layer)) continue;
    const col = paintOf(layerColor(layer));
    for (const t of tracks) {
      if (t.layer !== layer) continue;
      // The leg as the `route` op lays it under its run's rule, which is how the 3D board draws it too.
      const path = pathFromPolygon([...t.route], false);
      const stroke: Stroke = { paint: col, width: t.widthMm, cap: "round", join: "round" };
      trackNodes.push(
        pathNode(id("track"), path, {
          stroke: isSel(t.id) ? { ...stroke, paint: paintOf(SELECTED) } : stroke,
          opacity: matches(t.net) ? 1 : 0.12,
          source: { domain: "eda", node: t.uuid },
        }),
      );
      if (isSel(t.id))
        selection.push(
          pathNode(id("sel-track"), path, {
            stroke: {
              paint: paintOf(HIGHLIGHT),
              width: t.widthMm + hl * 1.5,
              cap: "round",
              join: "round",
            },
            opacity: 1,
          }),
        );
    }
    for (const a of arcs) {
      if (a.layer !== layer) continue;
      const path = pathFromPolygon(arcToPolyline(a.points[0], a.points[1], a.points[2]), false);
      trackNodes.push(
        pathNode(id("arc"), path, {
          stroke: {
            paint: isSel(a.id) ? paintOf(SELECTED) : col,
            width: a.widthMm,
            cap: "round",
            join: "round",
          },
          opacity: matches(a.net) ? 1 : 0.12,
          source: { domain: "eda", node: a.uuid },
        }),
      );
    }
  }
  if (trackNodes.length) nodes.push(sceneGroup("tracks", trackNodes, { label: "tracks" }));

  // ── pads ───────────────────────────────────────────────────────────────────────────────────────
  if (opts.showFootprints !== false) {
    const padNodes: SceneNode[] = [];
    for (const f of doc.footprints()) {
      for (const p of f.pads) {
        const drawLayer = p.layers.find((l) => vis.has(l) && l.endsWith(".Cu"));
        if (!p.layers.some((l) => vis.has(l))) continue;
        const col = layerColor(drawLayer || p.layers[0] || "F.Cu");
        const selected = isSel(p.id);
        // The pad's own frame: rotation is CLOCKWISE-negative in KiCad, as both deleted renderers had it.
        const frame = multiply(translation(p.at.x, p.at.y), rotation((-p.rot * Math.PI) / 180));
        const shape = padPath(p);
        const children: SceneNode[] = [
          pathNode(id("pad"), shape, {
            fill: paintOf(selected ? SELECTED : col),
            source: { domain: "eda", node: `${f.ref || f.libId}/${p.number}` },
            label: `${f.ref || f.libId} pad ${p.number}`,
          }),
        ];
        // A through-hole's barrel is knocked out with the board colour, exactly as before — an
        // `erase` node would be a different thing on a transparent plot.
        if (p.drill && p.padType !== "smd" && bg)
          children.push(pathNode(id("drill"), drillPath(p.drill), { fill: paintOf(bg) }));
        padNodes.push(
          sceneGroup(id("pad-g"), children, {
            transform: frame,
            opacity: p.net != null && !matches(p.net) ? 0.18 : 1,
          }),
        );
        if (selected)
          selection.push(
            sceneGroup(
              id("sel-pad"),
              [
                pathNode(
                  id("sel-pad-box"),
                  pathFromRect({
                    x: -p.size.w / 2 - 0.1,
                    y: -p.size.h / 2 - 0.1,
                    width: p.size.w + 0.2,
                    height: p.size.h + 0.2,
                  }),
                  { stroke: { paint: paintOf(HIGHLIGHT), width: hl } },
                ),
              ],
              { transform: frame },
            ),
          );
      }
      if (isSel(f.id)) selection.push(footprintOutline(id("sel-fp"), f.pads, f.at, hl));
    }
    if (padNodes.length) nodes.push(sceneGroup("pads", padNodes, { label: "pads" }));
  }

  // ── vias ───────────────────────────────────────────────────────────────────────────────────────
  const viaNodes: SceneNode[] = [];
  for (const v of doc.vias()) {
    const children: SceneNode[] = [
      pathNode(id("via"), pathFromEllipse(v.at.x, v.at.y, v.size / 2, v.size / 2), {
        fill: paintOf(isSel(v.id) ? SELECTED : VIA_COPPER),
      }),
    ];
    if (bg)
      children.push(
        pathNode(id("via-drill"), pathFromEllipse(v.at.x, v.at.y, v.drill / 2, v.drill / 2), {
          fill: paintOf(bg),
        }),
      );
    viaNodes.push(
      sceneGroup(id("via-g"), children, {
        opacity: matches(v.net) ? 1 : 0.18,
        source: { domain: "eda", node: v.uuid },
      }),
    );
    if (isSel(v.id))
      selection.push(
        pathNode(
          id("sel-via"),
          pathFromEllipse(v.at.x, v.at.y, v.size / 2 + 0.15, v.size / 2 + 0.15),
          { stroke: { paint: paintOf(HIGHLIGHT), width: hl } },
        ),
      );
  }
  if (viaNodes.length) nodes.push(sceneGroup("vias", viaNodes, { label: "vias" }));

  // ── board and footprint graphics: Edge.Cuts, silk, fab, courtyard ──────────────────────────────
  const graphicNodes: SceneNode[] = [];
  const graphics: GraphicView[] = [
    ...doc.graphics(),
    ...(opts.showFootprints !== false ? doc.footprintGraphics() : []),
  ];
  for (const g of graphics) {
    if (!vis.has(g.layer)) continue;
    const node = graphicNode(id("gfx"), g);
    if (node) graphicNodes.push(node);
  }
  if (graphicNodes.length) nodes.push(sceneGroup("graphics", graphicNodes, { label: "graphics" }));

  // ── text ───────────────────────────────────────────────────────────────────────────────────────
  if (opts.showText !== false) {
    const cull = opts.cullTextBelow ?? 0;
    const textNodes: SceneNode[] = [];
    let culled = 0;
    for (const t of doc.texts()) {
      if (!vis.has(t.layer) || !t.text || t.size <= 0) continue;
      if (t.size <= cull) {
        culled++;
        continue;
      }
      textNodes.push(pcbTextNode(id("text"), t, opts.metrics));
    }
    if (culled)
      degradations.push({
        code: "text-culled-for-zoom",
        detail: `${culled} silkscreen string(s) are smaller than ${cull}mm at this zoom and are not drawn`,
        severity: "dropped",
      });
    if (textNodes.length) nodes.push(sceneGroup("texts", textNodes, { label: "texts" }));
  }

  // ── ratsnest airwires ──────────────────────────────────────────────────────────────────────────
  if (opts.airwires?.length) {
    const wireStroke: Stroke = {
      paint: solid([0.71, 0.78, 0.86, 0.55]),
      width: hl * 0.25,
      dash: [hl * 0.6, hl * 0.6],
    };
    nodes.push(
      sceneGroup(
        "airwires",
        opts.airwires.map((aw) =>
          pathNode(id("airwire"), pathFromPolygon([aw.a, aw.b], false), { stroke: wireStroke }),
        ),
        { label: "ratsnest" },
      ),
    );
  }

  // ── copper ends that name what they do not reach ───────────────────────────────────────────────
  if (opts.brokenEnds?.length) {
    const red = paintOf("#f24040");
    nodes.push(
      sceneGroup(
        "broken-ends",
        opts.brokenEnds.flatMap((e, i) => {
          const r = 3 * hl;
          return [
            pathNode(id(`broken-ring-${i}`), pathFromEllipse(e.at.x, e.at.y, r, r), { stroke: { paint: red, width: hl * 0.6 } }),
            pathNode(id(`broken-x-${i}`), pathFromPolygon([{ x: e.at.x - r * 0.6, y: e.at.y - r * 0.6 }, { x: e.at.x + r * 0.6, y: e.at.y + r * 0.6 }], false), { stroke: { paint: red, width: hl * 0.6 } }),
            pathNode(id(`broken-y-${i}`), pathFromPolygon([{ x: e.at.x - r * 0.6, y: e.at.y + r * 0.6 }, { x: e.at.x + r * 0.6, y: e.at.y - r * 0.6 }], false), { stroke: { paint: red, width: hl * 0.6 } }),
          ];
        }),
        { label: "broken ends" },
      ),
    );
  }

  // ── the in-progress route ──────────────────────────────────────────────────────────────────────
  const rp = opts.routePreview;
  if (rp && rp.pts.length > 0) {
    const col = paintOf(layerColor(rp.layer));
    const legs: SceneNode[] = [];
    if (rp.pts.length > 1)
      legs.push(
        pathNode(id("route"), pathFromPolygon(rp.pts, false), {
          stroke: { paint: col, width: rp.width, cap: "round", join: "round" },
        }),
      );
    if (rp.live.length)
      legs.push(
        pathNode(
          id("route-live"),
          pathFromPolygon([rp.pts[rp.pts.length - 1]!, ...rp.live], false),
          {
            stroke: { paint: col, width: rp.width, cap: "round", join: "round" },
            opacity: 0.7,
          },
        ),
      );
    const end = rp.live.length ? rp.live[rp.live.length - 1]! : rp.pts[rp.pts.length - 1]!;
    const r = (rp.snapped ? 2.5 : 1.5) * hl;
    legs.push(
      pathNode(id("route-end"), pathFromEllipse(end.x, end.y, r, r), {
        stroke: { paint: rp.snapped ? paintOf(SELECTED) : col, width: hl * 0.5 },
      }),
    );
    nodes.push(sceneGroup("route-preview", legs, { label: "route preview" }));
  }

  if (selection.length) nodes.push(sceneGroup("selection", selection, { label: "selection" }));

  // ── the parts a tab's linked selection names (the BOM tab's line, the sheet's pick) ──────────────────────────────────
  const lk = opts.linked;
  if (lk && (lk.picked.size || lk.pointed.size)) {
    const marks: SceneNode[] = [];
    for (const f of doc.footprints()) {
      if (!f.ref) continue;
      if (lk.picked.has(f.ref)) marks.push(footprintOutline(id("linked-fp"), f.pads, f.at, hl * 2, LINKED));
      else if (lk.pointed.has(f.ref)) marks.push(footprintOutline(id("linked-fp"), f.pads, f.at, hl * 0.75, LINKED));
    }
    if (marks.length) nodes.push(sceneGroup("linked", marks, { label: "linked" }));
  }

  // ── what changed since the file's last commit (the Changes tab): parts outlined, nets' copper traced over ────────
  const ch = opts.changes;
  if (ch) {
    const marks: SceneNode[] = [];
    const colour = (c: string) => paintOf(CHANGE_COLORS[c] ?? CHANGE_COLORS.changed!);
    const netChange = (net: number) => ch.nets[doc.netName(net) ?? ""];
    for (const t of tracks) {
      const c = netChange(t.net);
      if (c && vis.has(t.layer))
        marks.push(pathNode(id("change-track"), pathFromPolygon([...t.route], false), { stroke: { paint: colour(c), width: t.widthMm + hl * 1.5, cap: "round", join: "round" }, opacity: 0.6 }));
    }
    for (const a of arcs) {
      const c = netChange(a.net);
      if (c && vis.has(a.layer))
        marks.push(pathNode(id("change-arc"), pathFromPolygon(arcToPolyline(a.points[0], a.points[1], a.points[2]), false), { stroke: { paint: colour(c), width: a.widthMm + hl * 1.5, cap: "round", join: "round" }, opacity: 0.6 }));
    }
    for (const f of doc.footprints()) {
      const c = f.ref ? ch.parts[f.ref] : undefined;
      if (c) marks.push(footprintOutline(id("change-fp"), f.pads, f.at, hl * 1.5, CHANGE_COLORS[c] ?? CHANGE_COLORS.changed!));
      for (const p of f.pads) {
        const pc = f.ref ? ch.pins[`${f.ref}.${p.number}`] : undefined;
        if (pc)
          marks.push(pathNode(id("change-pad"), pathFromEllipse(p.at.x, p.at.y, Math.max(p.size.w, p.size.h) / 2 + 0.3, Math.max(p.size.w, p.size.h) / 2 + 0.3), { stroke: { paint: colour(pc === "moved" ? "moved" : "added"), width: hl } }));
      }
    }
    if (marks.length) nodes.push(sceneGroup("changes", marks, { label: "changes" }));
  }

  const margin = opts.margin ?? 2;
  const b = doc.bbox();
  const bounds: Rect = {
    x: b.minX - margin,
    y: b.minY - margin,
    width: Math.max(1e-6, b.maxX - b.minX + margin * 2),
    height: Math.max(1e-6, b.maxY - b.minY + margin * 2),
  };

  return {
    scene: {
      bounds,
      background: bg ? paintOf(bg) : undefined,
      nodes,
      // A board is millimetres, and a plot that does not know that is a plot at the wrong size.
      unit: "mm-pcb",
      source: { domain: "eda" },
    },
    degradations,
  };
}

// ── geometry ──────────────────────────────────────────────────────────────────────────────────────

/** A pad outline in the pad's own frame (centred on the origin, unrotated). */
export function padPath(pad: Pick<PadView, "shape" | "size" | "roundrectRatio">): Path {
  const hw = pad.size.w / 2;
  const hh = pad.size.h / 2;
  const box: Rect = { x: -hw, y: -hh, width: pad.size.w, height: pad.size.h };
  switch (pad.shape) {
    case "circle":
      // The two deleted renderers disagreed here too: the canvas used w/2, the plot max(w,h)/2. A
      // KiCad circular pad has w === h, so they agreed in practice; w/2 is the one that stays right
      // if a malformed pad ever does not.
      return pathFromEllipse(0, 0, hw, hw);
    case "oval":
      return pathFromRoundRect(box, Math.min(hw, hh));
    case "roundrect":
      return pathFromRoundRect(
        box,
        (pad.roundrectRatio ?? 0.25) * Math.min(pad.size.w, pad.size.h),
      );
    case "rect":
    case "trapezoid":
    case "custom":
    default:
      return pathFromRect(box);
  }
}

function drillPath(drill: { w: number; h: number; oval: boolean }): Path {
  return drill.oval
    ? pathFromRoundRect(
        { x: -drill.w / 2, y: -drill.h / 2, width: drill.w, height: drill.h },
        Math.min(drill.w, drill.h) / 2,
      )
    : pathFromEllipse(0, 0, drill.w / 2, drill.w / 2);
}

function graphicNode(nodeId: string, g: GraphicView): SceneNode | null {
  const col = paintOf(layerColor(g.layer));
  const stroke: Stroke = {
    paint: col,
    width: Math.max(g.widthMm || 0.12, 0.01),
    cap: "round",
    join: "round",
  };
  switch (g.kind) {
    case "line":
      return pathNode(nodeId, pathFromPolygon([...g.points], false), { stroke });
    case "arc":
      return pathNode(
        nodeId,
        pathFromPolygon(arcToPolyline(g.points[0], g.points[1], g.points[2]), false),
        { stroke },
      );
    case "circle": {
      const [centre, rim] = g.points;
      const r = Math.hypot(rim.x - centre.x, rim.y - centre.y);
      return pathNode(nodeId, pathFromEllipse(centre.x, centre.y, r, r), {
        stroke,
        fill: g.filled ? col : undefined,
      });
    }
    case "rect": {
      const [a, b] = g.points;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      return pathNode(
        nodeId,
        pathFromRect({ x, y, width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }),
        { stroke, fill: g.filled ? col : undefined },
      );
    }
    case "poly":
      if (g.points.length < 2) return null;
      return pathNode(nodeId, pathFromPolygon(g.points), {
        stroke,
        fill: g.filled ? col : undefined,
      });
  }
}

/**
 * A silkscreen / fab string, centred on its anchor and rotated with it.
 *
 * The layout comes from `layoutText()` like every other string in the product, so the same reference
 * designator measures the same in the editor, the plot and any thumbnail. Centring is done by placing
 * the MEASURED block rather than by asking a renderer for `textAlign: center`, which is exactly the
 * decision the two deleted renderers each made for themselves.
 */
function pcbTextNode(nodeId: string, t: TextView, metrics?: FontMetricsProvider): SceneNode {
  const block: TextBlock = {
    runs: [
      {
        text: t.text,
        style: {
          font: { ...PCB_FONT },
          sizePx: t.size,
          lineHeight: 1.2,
          color: rgba(layerColor(t.layer)),
        },
      },
    ],
    align: "start",
    direction: "auto",
    verticalAlign: "middle",
    overflow: "visible",
  };
  const layout = layoutText(block, { provider: metrics });
  return sceneGroup(
    nodeId,
    [
      textNode(
        `${nodeId}-t`,
        layout,
        { x: -layout.width / 2, y: -layout.height / 2 },
        {
          fill: paintOf(layerColor(t.layer)),
          label: t.text,
        },
      ),
    ],
    {
      transform: multiply(translation(t.at.x, t.at.y), rotation((-drawnAngle(t) * Math.PI) / 180)),
      source: { domain: "eda", node: t.kind },
    },
  );
}

/** The dashed box a selected footprint gets, around its pads (or its origin when it has none). */
function footprintOutline(nodeId: string, pads: PadView[], at: Pt, hl: number, color = HIGHLIGHT): SceneNode {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pads) {
    const hw = Math.max(p.size.w, p.size.h) / 2;
    minX = Math.min(minX, p.at.x - hw);
    minY = Math.min(minY, p.at.y - hw);
    maxX = Math.max(maxX, p.at.x + hw);
    maxY = Math.max(maxY, p.at.y + hw);
  }
  if (!Number.isFinite(minX)) {
    minX = at.x - 1;
    minY = at.y - 1;
    maxX = at.x + 1;
    maxY = at.y + 1;
  }
  const pad = 0.3;
  return pathNode(
    nodeId,
    pathFromRect({
      x: minX - pad,
      y: minY - pad,
      width: maxX - minX + pad * 2,
      height: maxY - minY + pad * 2,
    }),
    { stroke: { paint: paintOf(color), width: hl } },
  );
}

// ── the vector render entry point ─────────────────────────────────────────────────────────────────

/**
 * Plot a board to SVG, in millimetre user units, through the shared vector backend.
 *
 * It lives beside the compiler rather than in `ui/` because nothing about it is a browser fact: the
 * fab plot runs in the Worker and in agent tools too. The canvas entry point (`ui/render/pcb-render`)
 * is the same three lines with a different backend.
 */
export function plotPcbScene(
  doc: BoardView,
  opts: PcbSceneOptions,
): { svg: string; report: RenderReport; compiled: CompiledPcbScene } {
  const compiled = compilePcbScene(doc, opts);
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
  return { svg: vector ?? "", report, compiled };
}
