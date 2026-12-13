/**
 * THE SHEET'S PICTURE — and it is a PROJECTION of the bindings, not a second account of them.
 *
 * A wire is drawn between the positions of the two terminals it is BOUND to. It carries no
 * coordinates of its own, so the picture cannot show a connection the netlist does not have, and it
 * cannot fail to show one the netlist does. Move a symbol and its wires follow, with nothing to
 * re-derive: the endpoint was never a stored point.
 *
 * ── WHAT THIS DRAWS, AND WHAT DRAW DRAWS ────────────────────────────────────────────────────────
 *
 * PINS, WIRES, JUNCTIONS and LABELS — the electrical furniture, which is the half `app-eda` knows.
 * A symbol body is an authored Draw graph retained on its part, separately for each unit/style.
 * Draw compiles its paths and text to shared Scene2D; this projection supplies the electrical
 * placement transform and source identity. Forking its shape renderer would repeat the mistake `lib/render/sch-scene.ts` was written to undo — that file exists because this picture had
 * been drawn three times, in JSX, in an SVG string builder, and implicitly in the plotter, with
 * three copies of the placement transform.
 *
 * Colours come from `SCH_COLORS`, the one table, for the same reason.
 *
 * PURE: geometry and scene construction. No DOM, no IO.
 */

import {
  multiply,
  translation,
  type Mat2D,
  pathFromEllipse,
  pathFromPolygon,
} from "@commandagi/2d-core/2d/geometry";
import {
  group as sceneGroup,
  sceneBounds,
  nodeBounds,
  pathNode,
  solid,
  textNode,
  type Paint,
  type Scene2D,
  type SceneNode,
  type Stroke,
} from "@commandagi/2d-core/2d/scene";
import { layoutText, type FontMetricsProvider, type TextBlock } from "@commandagi/2d-core/text";
import { SCH_LABEL_TYPE, type SchLabelParams } from "./sheet";
import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import { type OpGraph, type PortBinding } from "@commandagi/document/graph";
import { SCH_COLORS } from "../../lib/render/sch-scene";
import { placePoint } from "../../lib/render/sch-render";
import { inSymbolBody } from "../../lib/model/sch-doc";
import { symbolArtworkScene } from "./symbol-artwork";
import type { EdaPart, EdaSymPin, Pt2 } from "../circuit";
import type { SheetBindRefusal, SheetSnap } from "./bind";
import {
  LABEL_PORT,
  SCH_JUNCTION_TYPE,
  SCH_WIRE_TYPE,
  VERTEX_PORT,
  WIRE_ENDS_PORT,
  partOfPlacement,
  pinPoint,
  placementParams,
  readJunctions,
  readPlacements,
  unitPins,
  type SchJunctionParams,
  type SchPlacementParams,
} from "./sheet";

import { wiresInto, literals } from "@commandagi/document/graph";
const rgba = (css: string): Rgba => parseCssColor(css) ?? [0, 0, 0, 1];
const paintOf = (css: string): Paint => solid(rgba(css));

const WIRE_W = 0.15;
const PIN_W = 0.15;
const JUNCTION_R = 0.45;
const SYMBOL_W = 0.15;
/** Annotation height, mm — KiCad's own default text size on a sheet. */
const TEXT_MM = 1.27;
const PIN_TEXT_MM = 0.9;
const REF_GAP = 1.27;
const LABEL_GAP = 1.27;
/** Schematic annotation is monospace — the convention `lib/render/sch-scene.ts` already fixed. */
const SCH_FONT = { family: "monospace", weight: 400, style: "normal" } as const;

/** One pin as the sheet draws it: where it attaches to the body, and where a wire meets it. */
export interface DrawnPin {
  placement: string;
  /**
   * THE SOCKET ID — which is what a binding names, and it is NOT the pin number.
   *
   * This field was missing, and its absence made the hit test unusable for the one job it exists for.
   * `TerminalRef.terminal` is a socket id (`sheetCatalog.terminalsOf` answers with
   * `unitPins(...).map(p => p.id)`), so feeding `number` to `resolveSnap` is refused with
   * `snap-terminal-unknown` the moment `id !== number` — and the divergence is GUARANTEED on this
   * package's own subject: `kicad-import.ts` mints socket ids with `uniqueSlugId(number, …)` and
   * says why (the same pin number legitimately appears twice on a multi-unit symbol, "so both need
   * distinct sockets"). A fixture whose ids happen to equal its numbers hides it completely.
   */
  terminal: string;
  /** Which unit of the part this placement shows — 0 for a pin common to every unit (the rails). */
  unit: number;
  ref: string;
  number: string;
  /** Where the pin leaves the symbol body. */
  root: Pt2;
  /** The connection point — where a wire meets it. */
  tip: Pt2;
}

/**
 * EVERY PIN THIS SHEET DRAWS.
 *
 * The census is worth having on its own, and not only for the renderer: a placement that draws MORE
 * pins than its unit has is the visible face of the flattening defect — "a quad NAND drew all four
 * gate bodies superimposed at every placement", which reads as a font or z-order glitch and is a
 * netlist bug. Counting what is drawn is how that becomes an assertion.
 */
export function drawnPins(graph: OpGraph, parts: ReadonlyMap<string, EdaPart>): DrawnPin[] {
  const out: DrawnPin[] = [];
  for (const placement of readPlacements(graph, parts)) {
    const part = placement.part;
    if (!part) continue;
    for (const pin of placement.pins) {
      if (!pin.sym || pin.sym.hide) continue;
      out.push({
        placement: placement.node.id,
        terminal: pin.id,
        unit: pin.sym.unit,
        ref: part.params.ref,
        number: pin.number,
        root: rootPoint(pin.sym, placement.params),
        tip: pinPoint(pin.sym, placement.params),
      });
    }
  }
  return out;
}

/** Where the pin meets the body: the same transform with the pin's own length taken out. */
function rootPoint(sym: EdaSymPin, params: SchPlacementParams): Pt2 {
  return pinPoint({ ...sym, length: 0 }, params);
}

/** Where a bound endpoint IS. `null` when the binding names something the sheet no longer has. */
export function endpointPoint(
  graph: OpGraph,
  parts: ReadonlyMap<string, EdaPart>,
  binding: PortBinding | undefined,
): Pt2 | null {
  if (!binding) return null;
  const node = graph.nodes[binding.node];
  if (!node) return null;
  if (node.type === SCH_JUNCTION_TYPE) {
    return binding.port === VERTEX_PORT
      ? ((literals(node) as Partial<SchJunctionParams>).at ?? { x: 0, y: 0 })
      : null;
  }
  const part = partOfPlacement(graph, node, parts);
  if (!part) return null;
  const params = placementParams(node);
  const pin = unitPins(part, params.unit, params.style).find((p) => p.id === binding.port);
  if (!pin?.sym) return null;
  return pinPoint(pin.sym, params);
}

/** The sheet, as a `Scene2D` every backend in `@commandagi/2d-core` can render. */
export function sheetScene(
  graph: OpGraph,
  parts: ReadonlyMap<string, EdaPart>,
  opts: { background?: string; metrics?: FontMetricsProvider } = {},
): Scene2D {
  const nodes: SceneNode[] = [];
  const stroke = (css: string, width: number): Stroke => ({ paint: paintOf(css), width });
  const label = (
    id: string,
    value: string,
    at: Pt2,
    size: number,
    color: string,
    source: string,
  ): SceneNode => {
    const block: TextBlock = {
      runs: [
        {
          text: value,
          style: { font: { ...SCH_FONT }, sizePx: size, lineHeight: 1.2, color: rgba(color) },
        },
      ],
      align: "start",
      direction: "auto",
      verticalAlign: "middle",
      overflow: "visible",
    };
    const laid = layoutText(block, { provider: opts.metrics });
    return textNode(
      id,
      laid,
      { x: at.x - laid.width / 2, y: at.y - laid.height / 2 },
      {
        fill: paintOf(color),
        label: value,
        source: { node: source, domain: "eda" },
      },
    );
  };

  const pins = drawnPins(graph, parts);
  if (pins.length) {
    nodes.push(
      sceneGroup(
        "pins",
        pins.map((p, i) =>
          pathNode(`pin-${i}`, pathFromPolygon([p.root, p.tip], false), {
            stroke: stroke(SCH_COLORS.pin, PIN_W),
            source: { node: p.placement, domain: "eda" },
          }),
        ),
        { label: "pins" },
      ),
    );
  }

  const wires: SceneNode[] = [];
  for (const id of Object.keys(graph.nodes).sort()) {
    const node = graph.nodes[id]!;
    if (node.type !== SCH_WIRE_TYPE) continue;
    const ends = wiresInto(node, WIRE_ENDS_PORT);
    const a = endpointPoint(graph, parts, ends[0]);
    const b = endpointPoint(graph, parts, ends[1]);
    // A DANGLING wire is DRAWN AS NOTHING, deliberately. Its binding names something that is gone,
    // so there is no honest place to put either end — and a line to a guessed coordinate is exactly
    // the "looks connected" picture this whole mode exists to make impossible. `sheetTopology`
    // reports it by name instead.
    if (!a || !b) continue;
    wires.push(
      pathNode(`wire-${id}`, pathFromPolygon([a, b], false), {
        stroke: stroke(SCH_COLORS.wire, WIRE_W),
        source: { node: id, domain: "eda" },
      }),
    );
  }
  if (wires.length) nodes.push(sceneGroup("wires", wires, { label: "wires" }));

  const junctions = readJunctions(graph);
  if (junctions.length) {
    nodes.push(
      sceneGroup(
        "junctions",
        junctions.map((j) => {
          const at = (literals(j) as Partial<SchJunctionParams>).at ?? { x: 0, y: 0 };
          return pathNode(`junction-${j.id}`, pathFromEllipse(at.x, at.y, JUNCTION_R, JUNCTION_R), {
            fill: paintOf(SCH_COLORS.junction),
            source: { node: j.id, domain: "eda" },
          });
        }),
        { label: "junctions" },
      ),
    );
  }

  // ── THE BODIES AND THE WORDS ────────────────────────────────────────────────────────────────────
  //
  // Declared library bodies compile through Draw. Only a part with no artwork declaration gets the
  // dashed pin-root box; a known library unit with no graphic body remains intentionally empty.
  const bodies: SceneNode[] = [];
  const words: SceneNode[] = [];
  for (const placement of readPlacements(graph, parts)) {
    const part = placement.part;
    if (!part) continue;
    const roots = placement.pins
      .filter((p) => p.sym)
      .map((p) => ({ pin: p, root: pinPoint({ ...p.sym!, length: 0 }, placement.params) }));
    let minX = Math.min(...roots.map((r) => r.root.x));
    let maxX = Math.max(...roots.map((r) => r.root.x));
    let minY = Math.min(...roots.map((r) => r.root.y));
    let maxY = Math.max(...roots.map((r) => r.root.y));
    const bodyStart = bodies.length;
    if (part.params.symbolArtwork !== undefined) {
      // Artwork is stored in local y-down Draw coordinates; placePoint consumes local y-up points.
      const frame = placement.params;
      const zero = placePoint({ x: 0, y: 0 }, frame);
      const x = placePoint({ x: 1, y: 0 }, frame);
      const y = placePoint({ x: 0, y: -1 }, frame);
      const matrix: Mat2D = [
        x.x - zero.x,
        x.y - zero.y,
        y.x - zero.x,
        y.y - zero.y,
        zero.x,
        zero.y,
      ];
      const source = { node: placement.node.id, domain: "eda" };
      const attributed = (node: SceneNode): SceneNode => ({
        ...node,
        source,
        ...(node.kind === "group" ? { children: node.children.map(attributed) } : {}),
      });
      for (const artwork of part.params.symbolArtwork) {
        if (!inSymbolBody(artwork, frame.unit, frame.style)) continue;
        const scene = symbolArtworkScene(artwork.graph, opts.metrics);
        bodies.push(
          sceneGroup(
            `body-${placement.node.id}-${artwork.unit}-${artwork.style}`,
            scene.nodes.map(attributed),
            {
              source,
              transform: multiply(matrix, translation(artwork.origin.x, artwork.origin.y)),
            },
          ),
        );
      }
    } else if (roots.length) {
      bodies.push(
        pathNode(
          `body-${placement.node.id}`,
          pathFromPolygon(
            [
              { x: minX, y: minY },
              { x: maxX, y: minY },
              { x: maxX, y: maxY },
              { x: minX, y: maxY },
            ],
            true,
          ),
          {
            stroke: { ...stroke(SCH_COLORS.symbol, SYMBOL_W), dash: [0.6, 0.4] },
            fill: paintOf(SCH_COLORS.fillBg),
            source: { node: placement.node.id, domain: "eda" },
          },
        ),
      );
    }
    const bodyBounds = nodeBounds(sceneGroup("body-bounds", bodies.slice(bodyStart))).rect;
    if (bodyBounds) {
      minX = Math.min(minX, bodyBounds.x);
      maxX = Math.max(maxX, bodyBounds.x + bodyBounds.width);
      minY = Math.min(minY, bodyBounds.y);
      maxY = Math.max(maxY, bodyBounds.y + bodyBounds.height);
    }
    // A body may be graphical only. With neither pins nor ink there is no honest label anchor.
    if (!Number.isFinite(minX)) continue;
    const units = part.params.units ?? 1;
    const name = `${part.params.ref}${units > 1 ? String.fromCharCode(64 + placement.params.unit) : ""}`;
    words.push(
      label(
        `ref-${placement.node.id}`,
        name,
        { x: (minX + maxX) / 2, y: minY - REF_GAP },
        TEXT_MM,
        SCH_COLORS.text,
        placement.node.id,
      ),
    );
    if (part.params.value)
      words.push(
        label(
          `val-${placement.node.id}`,
          part.params.value,
          { x: (minX + maxX) / 2, y: maxY + REF_GAP },
          TEXT_MM,
          SCH_COLORS.text,
          placement.node.id,
        ),
      );
    for (const { pin, root } of roots)
      words.push(
        label(
          `num-${placement.node.id}-${pin.id}`,
          pin.number,
          { x: root.x, y: root.y },
          PIN_TEXT_MM,
          SCH_COLORS.pin,
          placement.node.id,
        ),
      );
  }
  if (bodies.length) nodes.unshift(sceneGroup("bodies", bodies, { label: "bodies" }));

  // NET LABELS. A label is a DECLARATION — the same text twice is the author saying "one net" — so a
  // sheet that draws its wires and not its labels draws a picture whose nets a reader cannot check.
  const labels: SceneNode[] = [];
  for (const id of Object.keys(graph.nodes).sort()) {
    const node = graph.nodes[id]!;
    if (node.type !== SCH_LABEL_TYPE) continue;
    const params = literals(node) as Partial<SchLabelParams>;
    const at = endpointPoint(graph, parts, wiresInto(node, LABEL_PORT)[0]);
    if (!at) continue; // a label bound to something that is gone names nothing; `sheetTopology` says so
    labels.push(
      label(
        `label-${id}`,
        (params.text ?? "").trim(),
        { x: at.x, y: at.y - LABEL_GAP },
        TEXT_MM,
        params.global ? SCH_COLORS.globalLabel : SCH_COLORS.label,
        id,
      ),
    );
  }
  if (labels.length) nodes.push(sceneGroup("labels", labels, { label: "labels" }));
  if (words.length) nodes.push(sceneGroup("text", words, { label: "text" }));

  // Include laid-out words, not only pin geometry: long values and net names used to be clipped.
  const ink = sceneBounds({ nodes, bounds: { x: 0, y: 0, width: 0, height: 0 } }).rect;
  const pad = 5;
  const bounds = ink
    ? { x: ink.x - pad, y: ink.y - pad, width: ink.width + 2 * pad, height: ink.height + 2 * pad }
    : { x: 0, y: 0, width: 297, height: 210 };

  return {
    bounds,
    ...(opts.background ? { background: paintOf(opts.background) } : {}),
    nodes,
    unit: "mm",
  };
}

/**
 * THE VIEWPORT'S HIT TEST — and read carefully where it is allowed to be used.
 *
 * A user points at the sheet, and something has to turn that into a NAMED terminal before the
 * binding law can be asked. That is a question about the PICTURE, so it is geometry, and it lives
 * here with the picture rather than anywhere near {@link import("./sheet").sheetNets} — which cannot
 * see a coordinate at all.
 *
 * IT NEVER DECIDES A CONNECTION. It returns every terminal drawn at the point, and returning MORE
 * THAN ONE is a real answer that the caller must refuse rather than resolve: picking the first would
 * be a coincidence deciding electricity, arriving through the one door that legitimately has
 * coordinates in it.
 *
 * And more than one is exactly what a FLATTENED multi-unit symbol produces. Every unit of a symbol
 * is drawn at identical local coordinates, so a placement carrying every unit's pins draws amp A's
 * output and amp B's output on the same point — "a quad NAND drew all four gate bodies superimposed
 * at every placement", which reads as a z-order glitch and is a netlist bug. Under this function
 * that sheet is not merely wrong, it is UNCLICKABLE, and it says so.
 *
 * The tolerance is a HIT RADIUS — how close a pointer has to be to a drawn pin — and it is the only
 * distance in the schematic path. It answers "what did the user mean", never "what is connected".
 */
export function terminalsAt(
  graph: OpGraph,
  parts: ReadonlyMap<string, EdaPart>,
  at: Pt2,
  hitRadiusMm = 0.6,
): DrawnPin[] {
  return drawnPins(graph, parts).filter(
    (p) => Math.hypot(p.tip.x - at.x, p.tip.y - at.y) <= hitRadiusMm,
  );
}

/**
 * THE ONE BRIDGE FROM A POINTER TO A NAMED TERMINAL — and the caller {@link terminalsAt}'s contract
 * demands.
 *
 * `terminalsAt` returns EVERY terminal drawn at the point and says in its own header that returning
 * more than one "is a real answer that the caller must refuse rather than resolve". Until this
 * function existed there was no caller, so that sentence described a rule nothing obeyed: the
 * obvious `terminalsAt(...)[0]` — a coincidence deciding electricity — was the only thing a viewport
 * could have done, and nothing in the package objected to it.
 *
 * Here it is refused instead, naming every terminal that shares the point. That is the state a
 * FLATTENED multi-unit symbol produces and nothing else does: every unit of a symbol is drawn at
 * identical local coordinates, so a placement carrying every unit's pins draws amp A's output and
 * amp B's output on one point. A correct sheet never gets here.
 *
 * The refusal is the whole reason this returns a `SheetSnap` rather than a `DrawnPin`: a snap is
 * what the binding law takes, and the law's own vocabulary already has an arm for empty space.
 */
export function snapAt(
  graph: OpGraph,
  parts: ReadonlyMap<string, EdaPart>,
  at: Pt2,
  hitRadiusMm = 0.6,
): SheetSnap | SheetBindRefusal {
  // EVERY CANDIDATE AT THE POINT, PINS AND VERTICES TOGETHER — because the ambiguity this refuses is
  // about the POINT, not about which kind of thing happens to be standing on it.
  //
  // This used to test the pins for multiplicity and then fall through to a `for` loop over the
  // junctions that returned the FIRST one within the radius. Two states got past it, both measured:
  //
  //   • a junction drawn exactly on a pin tip. `snapAt` silently preferred the pin — and in this
  //     model a junction is a STANDALONE vertex node with no binding to the pin, so binding to the
  //     pin and binding to the vertex put the wire on two DIFFERENT nets. The pointer was the only
  //     thing that decided which, which is a coincidence deciding electricity.
  //   • two junctions at one coordinate (`addJunction` used to accept the second). One drawn dot,
  //     two vertices, and the winner was whichever node id sorted first.
  //
  // So the pin arm's rule applies to every candidate: more than one is a REAL ANSWER the caller must
  // refuse rather than resolve, and the refusal names each one and what kind it is.
  const hits = terminalsAt(graph, parts, at, hitRadiusMm);
  const vertices = readJunctions(graph).filter((junction) => {
    const p = (literals(junction) as Partial<SchJunctionParams>).at ?? { x: 0, y: 0 };
    return Math.hypot(p.x - at.x, p.y - at.y) <= hitRadiusMm;
  });
  const candidates = hits.length + vertices.length;
  if (candidates > 1) {
    const named = [
      ...hits.map((h) => `${h.ref} pin ${h.number} (unit ${h.unit}) on "${h.placement}"`),
      ...vertices.map((v) => `junction "${v.id}"`),
    ];
    return {
      kind: "refused",
      code: "snap-is-ambiguous",
      detail:
        `${candidates} terminals are drawn at (${at.x}, ${at.y}): ${named.join(", ")}. ` +
        `Picking one would be a coincidence deciding electricity, through the one door that ` +
        `legitimately has coordinates in it. Two PINS on one point means a placement is drawing ` +
        `pins of more than one unit — every unit of a symbol is drawn at identical local ` +
        `coordinates, so a flattened symbol superimposes them. A junction sharing a point with ` +
        `anything else is the same hazard with a different spelling: a vertex is a node in its own ` +
        `right, so binding to it and binding to the pin under it are two DIFFERENT nets.`,
    };
  }
  const hit = hits[0];
  if (hit) return { kind: "terminal", ref: { holder: hit.placement, terminal: hit.terminal } };
  const vertex = vertices[0];
  if (vertex) return { kind: "vertex", vertex: vertex.id };
  return { kind: "empty", at };
}
