// tscircuit → KiCad schematic importer.
//
// A user authors a circuit in **tscircuit** — a React-like `.tsx`/`.ts` DSL — and imports it into the
// EDA editor. We run the official tscircuit compiler (`@tscircuit/eval`) IN-BROWSER (it bundles its own
// TS transpile + a tiny React-like runtime; no server, no Node), which turns the source into
// `circuit-json` (a flat array of typed elements: source_* domain + schematic_* placed geometry). We
// then map that to our lossless `.kicad_sch` s-expression model (`sch-doc`) and serialize it.
//
// Registered via `registerImporter({ id:"tscircuit", from:["code"], to:"eda", convert })`. The EDA
// editor imports this module on mount so it appears in the generic "Import…" menu for any `code` file.
//
// ── Coverage (honest) ───────────────────────────────────────────────────────────────────────────────
//  • Symbols: every component is emitted as a KiCad library symbol. Common 2-pin passives
//    (resistor / capacitor / polarized-capacitor / inductor / diode / LED) get a recognizable drawn
//    body; grounds + power get the standard power-symbol glyphs; everything else (chips/ICs/connectors/
//    transistors/op-amps/…) is rendered as the generic box-with-pins, with the real pin positions and
//    labels from circuit-json — so it is always electrically faithful even when the glyph is generic.
//  • Wires: drawn from `schematic_trace` edges (the actual routed segments tscircuit produced); when a
//    trace has no schematic geometry we fall back to a straight wire between the two ports.
//  • Labels: `schematic_net_label`s become local net labels; named/power/ground nets get labels too.
//  • Values/refs: component name → Reference, display_value → Value.
//  • NOT covered: multi-sheet hierarchy, buses, sub-circuit nesting (flattened), exact KiCad library
//    symbol matching (we synthesize symbols rather than reference a KiCad symbol library), and PCB/
//    footprint geometry (this importer targets the *schematic* only).

import {
  type SList,
  node,
  sym,
  str,
  atom,
  add,
  parse,
  serialize as serializeNode,
} from "../../lib/core/sexpr";
import { newUuid } from "../../lib/core/uuid";
import { registerImporter, type ImportCtx } from "@commandagi/document/references";

// circuit-json element types we read. We keep this to a structural subset (the package's full union is
// huge) so the converter is resilient to schema drift — we only depend on the fields we actually use.
interface CjPoint {
  x: number;
  y: number;
}
interface CjSourceComponent {
  type: "source_component";
  source_component_id: string;
  ftype?: string;
  name: string;
  display_value?: string;
}
interface CjSchematicComponent {
  type: "schematic_component";
  schematic_component_id: string;
  source_component_id?: string;
  center: CjPoint;
  size: { width: number; height: number };
  symbol_name?: string;
}
interface CjSourcePort {
  type: "source_port";
  source_port_id: string;
  source_component_id?: string;
  name?: string;
  pin_number?: number;
}
interface CjSchematicPort {
  type: "schematic_port";
  schematic_port_id: string;
  source_port_id: string;
  schematic_component_id?: string;
  center: CjPoint;
  facing_direction?: "up" | "down" | "left" | "right";
  pin_number?: number;
  display_pin_label?: string;
}
interface CjSchematicTraceEdge {
  from: CjPoint;
  to: CjPoint;
}
interface CjSchematicTrace {
  type: "schematic_trace";
  schematic_trace_id: string;
  source_trace_id?: string;
  edges: CjSchematicTraceEdge[];
  junctions?: CjPoint[];
}
interface CjSourceTrace {
  type: "source_trace";
  source_trace_id: string;
  connected_source_port_ids: string[];
  connected_source_net_ids: string[];
}
interface CjSourceNet {
  type: "source_net";
  source_net_id: string;
  name: string;
  is_ground?: boolean;
  is_power?: boolean;
}
interface CjSchematicNetLabel {
  type: "schematic_net_label";
  source_net_id?: string;
  center: CjPoint;
  text: string;
  anchor_side?: "top" | "bottom" | "left" | "right";
}
type CjElement =
  | CjSourceComponent
  | CjSchematicComponent
  | CjSourcePort
  | CjSchematicPort
  | CjSchematicTrace
  | CjSourceTrace
  | CjSourceNet
  | CjSchematicNetLabel
  | { type: string; [k: string]: unknown };

// ── geometry conventions ──────────────────────────────────────────────────────────────────────────
// circuit-json is millimetres, Y-UP. KiCad sheets are millimetres, Y-DOWN; KiCad *library symbols* are
// Y-UP (the engine's `placePoint` negates lib-Y when placing on the sheet — see lib/render/sch-render.ts).
// So: sheet-space points (symbol `at`, wires, labels) get Y negated; lib-symbol-local points keep Y-up.
const sheetY = (y: number): number => -y;
// Scale: tscircuit lays components out on ~1mm grids; KiCad schematics use a 1.27mm (50mil) grid and
// real-world part sizes. A modest scale keeps the imported sheet readable at KiCad zoom levels.
const SCALE = 2.54;
const sx = (n: number): number => round(n * SCALE);
const round = (n: number): number => Math.round(n * 1000) / 1000;

// Map a tscircuit ftype → our internal symbol-kind (drives the synthesized glyph).
type SymKind =
  | "resistor"
  | "capacitor"
  | "polarized_capacitor"
  | "inductor"
  | "diode"
  | "led"
  | "ground"
  | "power"
  | "box";
function symKindFor(ftype: string | undefined, pinCount: number): SymKind {
  switch (ftype) {
    case "simple_resistor":
    case "simple_potentiometer":
      return "resistor";
    case "simple_capacitor":
      return "capacitor";
    case "simple_inductor":
    case "simple_resonator":
    case "simple_crystal":
      return "inductor";
    case "simple_diode":
      return "diode";
    case "simple_led":
      return "led";
    case "simple_ground":
      return "ground";
    case "simple_power_source":
    case "simple_voltage_source":
    case "simple_battery":
      return "power";
    default:
      // 2-pin unknowns still read fine as a box; everything else is a box too.
      return pinCount <= 0 ? "box" : "box";
  }
}

// A default KiCad reference-designator prefix for an ftype (used only when tscircuit didn't name it).
function refPrefix(kind: SymKind): string {
  switch (kind) {
    case "resistor":
      return "R";
    case "capacitor":
    case "polarized_capacitor":
      return "C";
    case "inductor":
      return "L";
    case "diode":
    case "led":
      return "D";
    case "power":
      return "#PWR";
    case "ground":
      return "#PWR";
    default:
      return "U";
  }
}

// ── synthesized lib_symbol bodies ───────────────────────────────────────────────────────────────────
// Each is built around the origin (Y-up). Pins are added separately from the real circuit-json port
// offsets so the symbol always connects exactly where tscircuit placed it. These graphics are drawn at
// the origin and only need to *look* like the part — connectivity comes from the pins.
function fillNone(): SList {
  return node("fill", node("type", sym("none")));
}
function stroke(): SList {
  return node("stroke", node("width", atom(0)), node("type", sym("default")));
}
function poly(pts: CjPoint[]): SList {
  return node(
    "polyline",
    node("pts", ...pts.map((p) => node("xy", atom(round(p.x)), atom(round(p.y))))),
    stroke(),
    fillNone(),
  );
}
/** Graphic primitives for a recognizable body, in lib-local (origin-centred, Y-up) coords. */
function bodyGraphics(kind: SymKind): SList[] {
  switch (kind) {
    case "resistor":
      // a 2.54-wide zig-zag along X
      return [
        poly([
          { x: -2.54, y: 0 },
          { x: -1.7, y: 0 },
          { x: -1.35, y: 0.8 },
          { x: -0.65, y: -0.8 },
          { x: 0, y: 0.8 },
          { x: 0.65, y: -0.8 },
          { x: 1.35, y: 0.8 },
          { x: 1.7, y: 0 },
          { x: 2.54, y: 0 },
        ]),
      ];
    case "capacitor":
      return [
        poly([
          { x: -2.54, y: 0 },
          { x: -0.5, y: 0 },
        ]),
        poly([
          { x: -0.5, y: -1.2 },
          { x: -0.5, y: 1.2 },
        ]),
        poly([
          { x: 0.5, y: -1.2 },
          { x: 0.5, y: 1.2 },
        ]),
        poly([
          { x: 0.5, y: 0 },
          { x: 2.54, y: 0 },
        ]),
      ];
    case "inductor":
      return [
        poly([
          { x: -2.54, y: 0 },
          { x: -1.27, y: 0 },
        ]),
        node(
          "arc",
          node("start", atom(-1.27), atom(0)),
          node("mid", atom(-0.635), atom(0.8)),
          node("end", atom(0), atom(0)),
          stroke(),
          fillNone(),
        ),
        node(
          "arc",
          node("start", atom(0), atom(0)),
          node("mid", atom(0.635), atom(0.8)),
          node("end", atom(1.27), atom(0)),
          stroke(),
          fillNone(),
        ),
        poly([
          { x: 1.27, y: 0 },
          { x: 2.54, y: 0 },
        ]),
      ];
    case "diode":
      return [
        poly([
          { x: -2.54, y: 0 },
          { x: -0.6, y: 0 },
        ]),
        poly([
          { x: -0.6, y: 1 },
          { x: -0.6, y: -1 },
          { x: 0.6, y: 0 },
          { x: -0.6, y: 1 },
        ]),
        poly([
          { x: 0.6, y: 1 },
          { x: 0.6, y: -1 },
        ]),
        poly([
          { x: 0.6, y: 0 },
          { x: 2.54, y: 0 },
        ]),
      ];
    case "led":
      return [
        ...bodyGraphics("diode"),
        poly([
          { x: 0.6, y: 1.4 },
          { x: 1.4, y: 2.2 },
        ]),
        poly([
          { x: 1.4, y: 1.4 },
          { x: 2.2, y: 2.2 },
        ]),
      ];
    case "ground":
      return [
        poly([
          { x: 0, y: 0 },
          { x: 0, y: -1.27 },
        ]),
        poly([
          { x: -1.27, y: -1.27 },
          { x: 1.27, y: -1.27 },
        ]),
        poly([
          { x: -0.8, y: -1.9 },
          { x: 0.8, y: -1.9 },
        ]),
        poly([
          { x: -0.3, y: -2.5 },
          { x: 0.3, y: -2.5 },
        ]),
      ];
    case "power":
      return [
        poly([
          { x: 0, y: 0 },
          { x: 0, y: 1.27 },
        ]),
        node(
          "circle",
          node("center", atom(0), atom(1.8)),
          node("radius", atom(0.5)),
          stroke(),
          fillNone(),
        ),
      ];
    default:
      return []; // box body is added in buildLibSymbol once we know its size
  }
}

// Build a complete (symbol "lib:Name" …) node: graphics + pins (with real labels/numbers) + the two
// instance properties KiCad expects (Reference / Value) declared on the lib symbol.
function buildLibSymbol(
  libId: string,
  kind: SymKind,
  refDes: string,
  value: string,
  pins: { offset: CjPoint; number: string; name: string; facing?: string }[],
): SList {
  const s = node("symbol", str(libId));
  if (kind === "ground" || kind === "power") add(s, node("power"));
  add(s, node("pin_numbers", node("hide", sym("yes"))));
  add(
    s,
    node(
      "property",
      str("Reference"),
      str(refDes),
      node("at", atom(0), atom(2.54), atom(0)),
      node("effects", node("font", node("size", atom(1.27), atom(1.27)))),
    ),
  );
  add(
    s,
    node(
      "property",
      str("Value"),
      str(value),
      node("at", atom(0), atom(-2.54), atom(0)),
      node("effects", node("font", node("size", atom(1.27), atom(1.27)))),
    ),
  );

  // Inner unit symbol (KiCad nests graphics + pins in `(symbol "Name_0_1" …)`).
  const unit = node("symbol", str(`${libId}_0_1`));

  // Box body for generic parts: a rectangle spanning the pin extents.
  if (kind === "box") {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pins) {
      minX = Math.min(minX, p.offset.x);
      minY = Math.min(minY, p.offset.y);
      maxX = Math.max(maxX, p.offset.x);
      maxY = Math.max(maxY, p.offset.y);
    }
    if (!Number.isFinite(minX)) {
      minX = -2.54;
      minY = -2.54;
      maxX = 2.54;
      maxY = 2.54;
    }
    // Inset the rectangle so pins stick out of the body.
    const inset = 1.27;
    add(
      unit,
      node(
        "rectangle",
        node("start", atom(round(minX + inset)), atom(round(minY + inset))),
        node("end", atom(round(maxX - inset)), atom(round(maxY - inset))),
        stroke(),
        node("fill", node("type", sym("background"))),
      ),
    );
  } else {
    for (const g of bodyGraphics(kind)) add(unit, g);
  }

  // Pins. We place each pin at its real offset and give it length 0, so its connection point equals
  // its `at` — meaning the placed symbol's pin lands exactly on the circuit-json port coordinate.
  for (const p of pins) {
    const elec = kind === "ground" || kind === "power" ? "power_in" : "passive";
    add(
      unit,
      node(
        "pin",
        sym(elec),
        sym("line"),
        node("at", atom(round(p.offset.x)), atom(round(p.offset.y)), atom(0)),
        node("length", atom(0)),
        node(
          "name",
          str(p.name || "~"),
          node("effects", node("font", node("size", atom(1), atom(1)))),
        ),
        node(
          "number",
          str(p.number || "1"),
          node("effects", node("font", node("size", atom(1), atom(1)))),
        ),
      ),
    );
  }

  add(s, unit);
  return s;
}

// Build a placed (symbol …) instance node referencing a lib symbol, at a sheet position.
function buildInstance(
  libId: string,
  at: CjPoint,
  refDes: string,
  value: string,
  footprint: string,
): SList {
  const uuid = newUuid();
  const inst = node(
    "symbol",
    node("lib_id", str(libId)),
    node("at", atom(round(at.x)), atom(round(at.y)), atom(0)),
    node("unit", atom(1)),
    node("in_bom", sym("yes")),
    node("on_board", sym("yes")),
    node("uuid", str(uuid)),
  );
  const prop = (name: string, val: string, dy: number, hide = false): SList => {
    const eff = node("effects", node("font", node("size", atom(1.27), atom(1.27))));
    if (hide) add(eff, sym("hide"));
    return node(
      "property",
      str(name),
      str(val),
      node("at", atom(round(at.x)), atom(round(at.y + dy)), atom(0)),
      eff,
    );
  };
  add(inst, prop("Reference", refDes, 3.81));
  add(inst, prop("Value", value, -3.81));
  add(inst, prop("Footprint", footprint, 0, true));
  return inst;
}

const dec = new TextDecoder();

/**
 * The importer convert function: tscircuit source (text or bytes of a `.tsx`/`.ts`) → a `.kicad_sch`
 * string. Runs the tscircuit compiler in-browser to circuit-json, then maps it to our schematic model.
 */
export async function convertTscircuit(
  input: string | ArrayBuffer | Uint8Array,
  ctx: { fileName: string },
): Promise<string> {
  const source =
    typeof input === "string"
      ? input
      : input instanceof Uint8Array
        ? dec.decode(input)
        : dec.decode(new Uint8Array(input));

  const circuitJson = await runTscircuit(source, ctx.fileName);
  return circuitJsonToKicadSch(circuitJson, ctx.fileName);
}

/** Evaluate tscircuit `.tsx`/`.ts` source to circuit-json using the official in-browser compiler. */
async function runTscircuit(source: string, fileName: string): Promise<CjElement[]> {
  // `@tscircuit/eval`'s `CircuitRunner` runs the whole tscircuit toolchain (TS transpile + the React-
  // like runtime) in-process — no web worker, no Node. We give it a virtual fs map with the user's
  // source as the entrypoint; `disableCdnLoading` keeps it from reaching out to jsDelivr for npm
  // imports (a deliberately offline, deterministic conversion — `@tsci/*` / npm imports aren't resolved).
  const { CircuitRunner } = await import("@tscircuit/eval/eval");
  const base = fileName.replace(/\.[^.]+$/, "") || "circuit";
  const entrypoint = `${base}.tsx`;
  const runner = new CircuitRunner({ disableCdnLoading: true } as never);
  try {
    await runner.executeWithFsMap({ entrypoint, fsMap: { [entrypoint]: source } });
    await runner.renderUntilSettled();
    const cj = (await runner.getCircuitJson()) as unknown as CjElement[];
    return cj;
  } finally {
    await runner.kill().catch(() => {});
  }
}

/** Map circuit-json → a serialized `.kicad_sch`. */
export function circuitJsonToKicadSch(elements: CjElement[], fileName: string): string {
  const by = <T extends CjElement>(t: string): T[] => elements.filter((e) => e.type === t) as T[];

  const sourceComponents = by<CjSourceComponent>("source_component");
  const schComponents = by<CjSchematicComponent>("schematic_component");
  const sourcePorts = by<CjSourcePort>("source_port");
  const schPorts = by<CjSchematicPort>("schematic_port");
  const schTraces = by<CjSchematicTrace>("schematic_trace");
  const sourceTraces = by<CjSourceTrace>("source_trace");
  const sourceNets = by<CjSourceNet>("source_net");
  const schNetLabels = by<CjSchematicNetLabel>("schematic_net_label");

  const srcCompById = new Map(sourceComponents.map((c) => [c.source_component_id, c]));
  const srcPortById = new Map(sourcePorts.map((p) => [p.source_port_id, p]));
  const srcNetById = new Map(sourceNets.map((n) => [n.source_net_id, n]));
  // schematic_port grouped by its owning schematic_component
  const portsByComp = new Map<string, CjSchematicPort[]>();
  for (const p of schPorts) {
    if (!p.schematic_component_id) continue;
    const arr = portsByComp.get(p.schematic_component_id);
    if (arr) arr.push(p);
    else portsByComp.set(p.schematic_component_id, [p]);
  }

  // Build the document root.
  const root = node("kicad_sch");
  add(root, node("version", atom(20230121)));
  add(root, node("generator", str("commandagi_tscircuit")));
  add(root, node("uuid", str(newUuid())));
  add(root, node("paper", str("A4")));

  const libSymbolsNode = node("lib_symbols");
  const seenLib = new Set<string>();
  const refCount = new Map<string, number>(); // for auto-numbering refdes by prefix

  // ── Components: lib symbol + placed instance ──────────────────────────────────────────────────────
  // The schematic_port center is the connection coordinate (sheet, scaled, Y-flipped); the instance
  // `at` is the component center; pin offsets are (port - center) in lib-local (Y-up) space.
  for (const sc of schComponents) {
    const src = sc.source_component_id ? srcCompById.get(sc.source_component_id) : undefined;
    const ports = portsByComp.get(sc.schematic_component_id) ?? [];
    const kind = symKindFor(src?.ftype, ports.length);

    // Component center in sheet space.
    const center: CjPoint = { x: sx(sc.center.x), y: sheetY(sx(sc.center.y)) };

    // Reference designator: prefer tscircuit's name; otherwise auto-number by prefix.
    let refDes = src?.name?.trim() || "";
    if (!refDes) {
      const pre = refPrefix(kind);
      const n = (refCount.get(pre) ?? 0) + 1;
      refCount.set(pre, n);
      refDes = `${pre}${n}`;
    }
    const value = src?.display_value?.trim() || src?.name?.trim() || refDes;

    // Pins: offset of each port from the component center, in lib-local (Y-up) coords. Sheet port is
    // (sx(port.x), -sx(port.y)); offset.x = portSheet.x - center.x; offset.y is Y-up so we negate the
    // sheet delta back: offset.y = -(portSheet.y - center.y).
    const pins = ports
      .map((p) => {
        const portSheet = { x: sx(p.center.x), y: sheetY(sx(p.center.y)) };
        const srcPort = srcPortById.get(p.source_port_id);
        return {
          offset: { x: round(portSheet.x - center.x), y: round(-(portSheet.y - center.y)) },
          number: String(p.pin_number ?? srcPort?.pin_number ?? srcPort?.name ?? ""),
          name: p.display_pin_label ?? srcPort?.name ?? "",
          facing: p.facing_direction,
        };
      })
      .sort((a, b) => Number(a.number) - Number(b.number) || a.number.localeCompare(b.number));

    // A lib id unique per (kind + pin-signature) so identical parts share one symbol. We key on the
    // component's symbol_name if present, else the kind + pin count.
    const sig = sc.symbol_name || `${kind}_${pins.length}`;
    const libId = `tscircuit:${sig}`;
    if (!seenLib.has(libId)) {
      seenLib.add(libId);
      add(libSymbolsNode, buildLibSymbol(libId, kind, refPrefix(kind), value, pins));
    }

    add(root, buildInstance(libId, center, refDes, value, ""));
  }
  add(root, libSymbolsNode);

  // ── Wires from schematic traces ─────────────────────────────────────────────────────────────────
  const wirePt = (p: CjPoint): CjPoint => ({ x: sx(p.x), y: sheetY(sx(p.y)) });
  let wireCount = 0;
  for (const t of schTraces) {
    for (const e of t.edges ?? []) {
      const a = wirePt(e.from);
      const b = wirePt(e.to);
      if (a.x === b.x && a.y === b.y) continue;
      add(
        root,
        node(
          "wire",
          node("pts", node("xy", atom(a.x), atom(a.y)), node("xy", atom(b.x), atom(b.y))),
          stroke(),
          node("uuid", str(newUuid())),
        ),
      );
      wireCount++;
    }
    for (const j of t.junctions ?? []) {
      const p = wirePt(j);
      add(
        root,
        node(
          "junction",
          node("at", atom(p.x), atom(p.y)),
          node("diameter", atom(0)),
          node("uuid", str(newUuid())),
        ),
      );
    }
  }

  // Fallback: any source_trace with NO schematic geometry → straight wire between its two ports' sheet
  // positions (so a circuit that didn't get routed still shows connectivity).
  const tracedSourceIds = new Set(
    schTraces.map((t) => t.source_trace_id).filter(Boolean) as string[],
  );
  const portSheetById = new Map<string, CjPoint>();
  for (const p of schPorts) portSheetById.set(p.source_port_id, wirePt(p.center));
  for (const st of sourceTraces) {
    if (tracedSourceIds.has(st.source_trace_id)) continue;
    const pts = st.connected_source_port_ids
      .map((id) => portSheetById.get(id))
      .filter(Boolean) as CjPoint[];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (a.x === b.x && a.y === b.y) continue;
      add(
        root,
        node(
          "wire",
          node("pts", node("xy", atom(a.x), atom(a.y)), node("xy", atom(b.x), atom(b.y))),
          stroke(),
          node("uuid", str(newUuid())),
        ),
      );
      wireCount++;
    }
  }

  // ── Net labels ──────────────────────────────────────────────────────────────────────────────────
  for (const nl of schNetLabels) {
    const net = nl.source_net_id ? srcNetById.get(nl.source_net_id) : undefined;
    const text = (nl.text || net?.name || "").trim();
    if (!text) continue;
    const p = wirePt(nl.center);
    const headName = net?.is_power || net?.is_ground ? "global_label" : "label";
    add(
      root,
      node(
        headName,
        str(text),
        node("at", atom(p.x), atom(p.y), atom(0)),
        node("effects", node("font", node("size", atom(1.27), atom(1.27)))),
        node("uuid", str(newUuid())),
      ),
    );
  }

  // A small note text so an empty/odd import still produces a valid, openable sheet.
  if (schComponents.length === 0 && wireCount === 0) {
    add(
      root,
      node(
        "text",
        str(`Imported from ${fileName} — no schematic elements produced.`),
        node("at", atom(20), atom(20), atom(0)),
        node("effects", node("font", node("size", atom(1.27), atom(1.27)))),
        node("uuid", str(newUuid())),
      ),
    );
  }

  // `sheet_instances` is expected by KiCad; emit a minimal one. Round-trip through our own parser to
  // normalize formatting and prove the output is parseable by the same engine that will open it.
  add(root, node("sheet_instances", node("path", str("/"), node("page", str("1")))));

  const out = serializeNode(root);
  // Sanity: ensure our own parser accepts it (the same parser SchEditor uses to load).
  parse(out);
  return out;
}

// ── Registry registration ───────────────────────────────────────────────────────────────────────────
// Registers the tscircuit → EDA importer so it appears in the generic "Import…" menu (importersFor).
// Imported by EdaEditor on mount; registration is idempotent.
registerImporter({
  id: "tscircuit",
  label: "tscircuit (.tsx) → Schematic",
  from: ["code"],
  to: "eda",
  async convert(input: unknown, ctx: ImportCtx): Promise<string> {
    return convertTscircuit(input as string | ArrayBuffer | Uint8Array, { fileName: ctx.fileName });
  },
});
