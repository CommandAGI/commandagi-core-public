/**
 * THE LAYOUT'S KICAD EXCHANGE — what KiCad needs to referee a board in code (docs/eda-layout.md § KiCad as the
 * referee):
 *
 * - `netClassProject`: the constraint model's net classes as a `.kicad_pro` (`net_settings`): KiCad's DRC then holds
 *   each net to its class's clearance, width and via, as our DRC does (`modelDesignRules` reads the same object);
 * - `keepoutRuleAreas`: each `<keepout>` as a KiCad rule area (`zone` with `keepout`), so KiCad checks it too;
 * - `netLabelSchematic`: the circuit as a `.kicad_sch` KiCad can read beside the board, so its schematic-parity check
 *   compares the board with the circuit. A circuit in code holds a netlist, not a drawing, so the sheet is generated:
 *   one rectangle symbol per part with its pins, each pin a short wire to a global label of its net. It is an exchange
 *   file for the check, not a drawing anyone made (`exportKicadSch` gives a circuit's own attached drawing).
 *
 * PURE: text and objects out.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { documentNetlist, readParts, splitUnconnected } from "../../model/circuit";
import { list, node, parse, serialize, str, sym, type SList, type SNode } from "../core/sexpr";
import { fieldsOf } from "../model/kicad-forms";
import { KICAD_MIN_ANNULAR_RING } from "../model/design-rules";
import { constraintModel, DEFAULT_RULE, ruleOf, type ConstraintModel, type NetClass } from "./constraints";
import { DocumentBoard } from "../model/board-view";
import type { FootprintView } from "../model/types";
import { exportKicadPcb, exportKicadSch } from "../../model/kicad-export";

/** The model's net classes as a KiCad project's `net_settings`, every net assigned by name (no pattern). */
export function netClassProject(model: ConstraintModel, name = "board"): Record<string, unknown> {
  const d = model.defaultRule ?? DEFAULT_RULE;
  const classes: { name: string; clearance: number; track_width: number; via_diameter: number; via_drill: number }[] = [
    { name: "Default", clearance: d.clearance, track_width: d.width, via_diameter: d.viaDiameter, via_drill: d.viaDrill },
  ];
  const assignments: Record<string, string> = {};
  for (const c of model.netClasses) {
    const nets = [...model.rules.values()].filter((r) => r.classes[0] === c.name).map((r) => r.net).sort();
    // The board's Default class is KiCad's Default (above); the nets it names need no assignment.
    if (c.name === "Default") continue;
    const rule = nets.length ? ruleOf(model, nets[0]) : null;
    classes.push({
      name: c.name,
      clearance: rule?.clearance ?? c.clearance ?? d.clearance,
      track_width: rule?.width ?? c.width ?? d.width,
      via_diameter: rule?.viaDiameter ?? c.viaDiameter ?? d.viaDiameter,
      via_drill: rule?.viaDrill ?? c.viaDrill ?? d.viaDrill,
    });
    for (const n of nets) assignments[n] = c.name;
  }
  // KiCad's board setup holds its own least width and clearances (0.2 mm, 0.5 mm to the edge, 0.25 mm to a hole by
  // default); the classes are the rules, so the setup's minima are the least the classes state (their custom rules,
  // `netClassRules`, say each class's own).
  const own = (c: { name: string }) => model.netClasses.find((x) => x.name === c.name);
  const stated = (pick: (c: (typeof model.netClasses)[number]) => number | undefined) => model.netClasses.map(pick).filter((v): v is number => v !== undefined);
  const leastWidth = Math.min(...classes.map((c) => own(c)?.minWidth ?? c.track_width), ...stated((c) => c.inner?.minWidth ?? c.inner?.width));
  const leastClearance = Math.min(...classes.map((c) => c.clearance), ...stated((c) => c.inner?.clearance));
  const edge = stated((c) => c.edgeClearance), hole = stated((c) => c.holeClearance), drill = stated((c) => c.viaDrill);
  // The board's `<fab>` minima are its board setup (an imported `.kicad_pro`'s `design_settings.rules` came in as
  // them): written as they are, so KiCad holds the board to the rules our DRC and router hold it to.
  const m = model.minima;
  const least = (own: number | undefined, from: number[]) => own ?? (from.length ? Math.min(...from) : undefined);
  const setup: Record<string, number | undefined> = {
    min_track_width: m.track ?? leastWidth,
    min_clearance: m.space ?? leastClearance,
    // The ring our DRC holds a via to (`DesignRules.annularRing`), stated so that both checks read one rule.
    min_via_annular_width: model.annularRing ?? KICAD_MIN_ANNULAR_RING,
    min_via_diameter: m.viaDiameter,
    min_copper_edge_clearance: least(m.edgeClearance, edge),
    // A class that states no hole clearance keeps its copper clearance from a hole (`NetRule.holeClearance`, the
    // router and our DRC): KiCad's own 0.25 mm default would referee a rule nothing laid the board to.
    min_hole_clearance: least(m.holeClearance, [...hole, ...classes.filter((c) => own(c)?.holeClearance === undefined).map((c) => c.clearance)]),
    min_hole_to_hole: m.holeToHole,
    // A gap between silkscreen items: KiCad's default is none, so two texts that touch passed its silk_overlap. Our
    // pass keeps 0.15 mm (`silk.ts` SILK_GAP) by an estimate of the stroke font's box, which KiCad's own glyphs come
    // within 0.04 mm of (Balancer, 2026-11-08: 0.11 to 0.145 mm measured where we kept 0.15): KiCad holds 0.1 mm.
    min_silk_clearance: 0.1,
    // KiCad's least hole (0.3 mm) is its default, not a fab's: a class that states its via drill sets it.
    min_through_hole_diameter: least(m.drill, drill),
  };
  return {
    meta: { filename: `${name}.kicad_pro`, version: 3 },
    board: { design_settings: { rules: Object.fromEntries(Object.entries(setup).filter(([, v]) => v !== undefined)) } },
    net_settings: {
      classes: classes.map((c) => ({ ...c, wire_width: 6, bus_width: 12, line_style: 0, priority: c.name === "Default" ? 2147483647 : classes.indexOf(c), schematic_color: "rgba(0, 0, 0, 0.000)", pcb_color: "rgba(0, 0, 0, 0.000)" })),
      meta: { version: 4 },
      netclass_assignments: assignments,
    },
  };
}

/**
 * What a net class says that a KiCad project's class cannot (KiCad's custom rules, `<project>.kicad_dru`): its
 * narrowest track (`track_width (min …) (opt …)`), its rules on inner layers (`(layer inner)`), its gaps to the board
 * edge and to a hole, the fewest thermal spokes its pads need to a pour (`min_resolved_spokes`). Null when no class
 * says any of these.
 */
export function netClassRules(model: ConstraintModel, footprints: readonly FootprintView[] = []): string | null {
  const mm = (v: number) => `${fmt(v)}mm`;
  const rules: string[] = [];
  const fallback = model.defaultRule ?? DEFAULT_RULE;
  const classes: { name: string; width?: number; minWidth?: number; clearance?: number; inner?: NetClass["inner"]; edgeClearance?: number; holeClearance?: number; minSpokes?: number }[] = model.netClasses.some((c) => c.name === "Default") ? model.netClasses : [{ name: "Default" }, ...model.netClasses];
  for (const c of classes) {
    const name = c.name.replace(/'/g, "");
    const when = `(condition "A.NetClass == '${name}'")`;
    const width = c.width ?? fallback.width;
    const rule = (what: string, body: string[], layer?: string, condition = when) => rules.push(`(rule ${JSON.stringify(`${c.name} ${what}`)}\n${layer ? `  (layer ${layer})\n` : ""}  ${condition}\n${body.map((b) => `  ${b}`).join("\n")})`);
    // Every class states its least track: its `minWidth`, else its width. The one exception is a neck-down at a
    // fine-pitch pad (below), so a long thin run of any net fails.
    rule("width", [`(constraint track_width (min ${mm(c.minWidth ?? width)})${c.minWidth !== undefined ? ` (opt ${mm(width)})` : ""})`], c.inner ? "outer" : undefined);
    if (c.inner) {
      const w = c.inner.width ?? width, min = c.inner.minWidth ?? c.inner.width ?? c.minWidth ?? width;
      rule("inner layers", [...(c.inner.clearance !== undefined ? [`(constraint clearance (min ${mm(c.inner.clearance)}))`] : []), ...(c.inner.width !== undefined || c.inner.minWidth !== undefined ? [`(constraint track_width (min ${mm(min)}) (opt ${mm(w)}))`] : [])], "inner");
    }
    if (c.edgeClearance !== undefined) rule("edge", [`(constraint edge_clearance (min ${mm(c.edgeClearance)}))`]);
    if (c.holeClearance !== undefined) rule("hole", [`(constraint hole_clearance (min ${mm(c.holeClearance)}))`]);
    // A count, not a range: KiCad 10 refuses the whole file for `(min 1)` here.
    if (c.minSpokes !== undefined) rule("thermal spokes", [`(constraint min_resolved_spokes ${c.minSpokes})`]);
    // A NECK-DOWN: a class that states no `minWidth` may be narrower than its width only in the courtyard of a part
    // with a pad finer than that width (`isNeckDown` in our DRC; the router's stub into a fine-pitch pin), down to the
    // finest such pad. Such a piece is no longer than its reach from the pad: half the pad, half the width, the
    // clearance and 1 mm. KiCad takes the last matching rule, so these follow the class's width rule.
    if (c.minWidth === undefined) {
      const clearance = c.clearance ?? fallback.clearance;
      const fine = footprints.filter((f) => f.pads.some((p) => Math.min(p.size.w, p.size.h) < width - 1e-9));
      if (fine.length) {
        const pads = fine.flatMap((f) => f.pads).filter((p) => Math.min(p.size.w, p.size.h) < width - 1e-9);
        const floor = Math.min(...pads.map((p) => Math.min(p.size.w, p.size.h)));
        const reach = Math.max(...pads.map((p) => Math.max(p.size.w, p.size.h) / 2)) + width / 2 + clearance + 1;
        const near = fine.map((f) => `A.intersectsCourtyard('${f.ref.replace(/'/g, "")}')`).join(" || ");
        const narrow = `A.Type == 'Track' && A.NetClass == '${name}' && (${near})`;
        rule("neck-down width", [`(constraint track_width (min ${mm(floor)}))`], "outer", `(condition "${narrow}")`);
        rule("neck-down length", [`(constraint track_segment_length (max ${mm(reach)}))`], "outer", `(condition "${narrow} && A.Width < ${mm(width)}")`);
      }
    }
  }
  return rules.length ? `(version 1)\n${rules.join("\n")}\n` : null;
}

/** Each `<keepout>` as a KiCad rule area: what it forbids, on its layers. */
export function keepoutRuleAreas(model: ConstraintModel, copper: readonly string[]): SList[] {
  return model.keepouts.map((k, i) => {
    const no = new Set(k.no ?? ["track", "via", "component", "pour"]);
    const allowed = (what: string) => sym(no.has(what) ? "not_allowed" : "allowed");
    return node(
      "zone",
      node("net", sym("0")),
      node("net_name", str("")),
      node("layers", ...(k.layers ?? copper).map((l) => str(l))),
      node("uuid", str(stableUuid("keepout", String(i), k.name ?? ""))),
      ...(k.name ? [node("name", str(k.name))] : []),
      node("hatch", sym("edge"), sym("0.5")),
      node("connect_pads", node("clearance", sym("0"))),
      node("min_thickness", sym("0.25")),
      node("filled_areas_thickness", sym("no")),
      node("keepout", node("tracks", allowed("track")), node("vias", allowed("via")), node("pads", sym("allowed")), node("copperpour", allowed("pour")), node("footprints", allowed("component"))),
      node("fill", node("thermal_gap", sym("0.5")), node("thermal_bridge_width", sym("0.5"))),
      node("polygon", node("pts", ...k.points.map(([x, y]) => node("xy", sym(fmt(x)), sym(fmt(y)))))),
    );
  });
}

/** A `.kicad_pcb`'s text with the model's keep-outs added as rule areas. */
export function withKeepouts(pcbText: string, model: ConstraintModel): string {
  if (!model.keepouts.length) return pcbText;
  const tree = parse(pcbText);
  const layers = tree.items.find((x): x is SList => x.kind === "list" && x.items[0]?.kind === "atom" && x.items[0].v === "layers");
  const copper = (layers?.items.slice(1) ?? [])
    .map((l) => (l.kind === "list" && l.items[1]?.kind === "atom" ? l.items[1].v : ""))
    .filter((n) => /\.Cu$/.test(n));
  tree.items.push(...keepoutRuleAreas(model, copper.length ? copper : ["F.Cu", "B.Cu"]));
  return serialize(tree);
}

/** The electrical types a KiCad symbol's pin may have. */
const KICAD_PIN_TYPES = new Set(["input", "output", "bidirectional", "tri_state", "passive", "free", "unspecified", "power_in", "power_out", "open_collector", "open_emitter", "no_connect"]);

/** How the net-label sheet states a circuit's pins. */
export interface NetLabelOptions {
  /**
   * Which open pins get KiCad's no-connect flag: `every` (the hand-off: KiCad's parity check then names their nets as
   * the board names them) or `marked` (only the pins a part's `noConnect` names, so KiCad's ERC finds a pin left open
   * by mistake: `commandagi kicad check`).
   */
  openPins?: "every" | "marked";
  /** Each pin with the electrical type its symbol states (else passive), so KiCad's ERC checks the pin types. */
  pinTypes?: boolean;
}

/**
 * The circuit as a KiCad schematic of net labels, for KiCad's schematic-parity check and its ERC. Each part is a
 * rectangle with its pins (numbers as the footprint's pads), its value, and its footprint by library id; each pin ends
 * in a wire to a global label naming its net. A pin on no net gets no label.
 */
export function netLabelSchematic(graph: OpGraph, project: string, { openPins = "every", pinTypes = false }: NetLabelOptions = {}): string {
  const netlist = documentNetlist(graph);
  // A pin on no net, or alone in the group a tool names for it (`unconnected-(U2-Pad3)`), gets KiCad's no-connect flag,
  // not a label: KiCad then names its net as it names a pin left open on purpose.
  const { nets } = splitUnconnected(netlist.nets);
  const netOf = new Map<string, string>();
  for (const net of nets) for (const n of net.nodes) netOf.set(`${n.ref}\u0000${n.pin}`, net.name);
  const parts = readParts(graph).filter((p) => !p.params.powerSymbol);
  const sheet = stableUuid("sheet", project);
  const G = 2.54;
  const typeOf = (p: (typeof parts)[number], num: string) => {
    const t = pinTypes ? p.params.pins.find((x) => x.number === num && x.padOf === undefined)?.sym?.type : undefined;
    return t && KICAD_PIN_TYPES.has(t) ? t : "passive";
  };
  // One symbol per pin count, pin types and symbol name: pins down the left side, then down the right.
  const libs = new Map<string, { id: string; pins: string[]; types: string[]; rows: number }>();
  const libOf = (p: (typeof parts)[number]) => {
    // The symbol's pins: one per number (a footprint's further pads of a pin, and pads of no number, are the board's).
    const pins = [...new Set(p.params.pins.filter((x) => x.padOf === undefined && x.number !== "").map((x) => x.number))];
    const types = pins.map((num) => typeOf(p, num));
    const key = `${p.params.symbol ?? "Part"}|${pins.join(",")}|${types.join(",")}`;
    if (!libs.has(key)) {
      const base = `${(p.params.symbol ?? "Part").replace(/[^A-Za-z0-9_+-]/g, "_")}_${pins.length}`;
      const taken = new Set([...libs.values()].map((l) => l.id));
      let id = `${project}:${base}`;
      for (let n = 2; taken.has(id); n++) id = `${project}:${base}_${n}`;
      libs.set(key, { id, pins, types, rows: Math.ceil(pins.length / 2) });
    }
    return libs.get(key)!;
  };
  const pinAt = (lib: { pins: string[]; rows: number }, i: number) => {
    const left = i < lib.rows;
    const row = left ? i : i - lib.rows;
    return { x: left ? -3 * G : 3 * G, y: (row - (lib.rows - 1) / 2) * G * 2, left };
  };
  const font = node("effects", node("font", node("size", sym("1.27"), sym("1.27"))));
  const hidden = node("effects", node("font", node("size", sym("1.27"), sym("1.27"))), node("hide", sym("yes")));
  const property = (name: string, value: string, x: number, y: number, hide = false) => node("property", str(name), str(value), node("at", sym(fmt(x)), sym(fmt(y)), sym("0")), hide ? hidden : font);
  for (const p of parts) libOf(p);
  const libSymbols: SList[] = [];
  for (const lib of libs.values()) {
    const name = lib.id.split(":")[1]!;
    const half = ((lib.rows - 1) / 2) * G * 2 + G;
    libSymbols.push(
      node(
        "symbol",
        str(lib.id),
        node("pin_names", node("offset", sym("0.254"))),
        node("exclude_from_sim", sym("no")),
        node("in_bom", sym("yes")),
        node("on_board", sym("yes")),
        property("Reference", "U", 0, half + G),
        property("Value", name, 0, -half - G),
        property("Footprint", "", 0, 0, true),
        property("Datasheet", "", 0, 0, true),
        property("Description", "", 0, 0, true),
        node("symbol", str(`${name}_0_1`), node("rectangle", node("start", sym(fmt(-2 * G)), sym(fmt(half))), node("end", sym(fmt(2 * G)), sym(fmt(-half))), node("stroke", node("width", sym("0.254")), node("type", sym("default"))), node("fill", node("type", sym("background"))))),
        node(
          "symbol",
          str(`${name}_1_1`),
          ...lib.pins.map((num, i) => {
            const at = pinAt(lib, i);
            // A symbol's own coordinates are Y up; the sheet's are Y down.
            return node("pin", sym(lib.types[i]!), sym("line"), node("at", sym(fmt(at.x)), sym(fmt(-at.y)), sym(at.left ? "0" : "180")), node("length", sym(fmt(G))), node("name", str(num), font), node("number", str(num), font));
          }),
        ),
        node("embedded_fonts", sym("no")),
      ),
    );
  }
  const items: SNode[] = [];
  const placed: SNode[] = [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(parts.length)));
  // Every row of symbols is as tall as the tallest symbol, so no two symbols' wires or labels meet.
  const rowHeight = Math.max(6, ...[...libs.values()].map((l) => l.rows * 2 + 4)) * G;
  parts.forEach((p, k) => {
    const lib = libOf(p);
    const x0 = 30 * G + (k % cols) * 20 * G, y0 = 20 * G + Math.floor(k / cols) * rowHeight;
    const ref = p.params.ref;
    lib.pins.forEach((num, i) => {
      const at = pinAt(lib, i);
      // A pin's `at` is its connection point; its line runs from there toward the body.
      const end = { x: x0 + at.x, y: y0 + at.y };
      const far = { x: end.x + (at.left ? -2 * G : 2 * G), y: end.y };
      const net = netOf.get(`${ref}\u0000${num}`);
      if (!net) {
        if (openPins === "marked" && !(p.params.noConnect ?? []).includes(num)) return;
        items.push(node("no_connect", node("at", sym(fmt(end.x)), sym(fmt(end.y))), node("uuid", str(stableUuid("nc", project, ref, num)))));
        return;
      }
      items.push(node("wire", node("pts", node("xy", sym(fmt(end.x)), sym(fmt(end.y))), node("xy", sym(fmt(far.x)), sym(fmt(far.y)))), node("stroke", node("width", sym("0")), node("type", sym("default"))), node("uuid", str(stableUuid("wire", project, ref, num)))));
      items.push(
        node(
          "global_label",
          str(net),
          node("shape", sym("passive")),
          node("at", sym(fmt(far.x)), sym(fmt(far.y)), sym(at.left ? "180" : "0")),
          node("effects", node("font", node("size", sym("1.27"), sym("1.27"))), node("justify", sym(at.left ? "right" : "left"))),
          node("uuid", str(stableUuid("label", project, ref, num))),
          node("property", str("Intersheet References"), str("${INTERSHEET_REFS}"), node("at", sym("0"), sym("0"), sym("0")), hidden),
        ),
      );
    });
    const half = ((lib.rows - 1) / 2) * G * 2 + G;
    // The symbol says what its footprint's attributes say (KiCad's parity check compares them).
    const attr = new Set(p.params.attr ?? []);
    const fields = fieldsOf(p.params.foreign);
    const yes = (b: boolean) => sym(b ? "yes" : "no");
    placed.push(
      node(
        "symbol",
        node("lib_id", str(lib.id)),
        node("at", sym(fmt(x0)), sym(fmt(y0)), sym("0")),
        node("unit", sym("1")),
        node("exclude_from_sim", sym("no")),
        node("in_bom", yes(!attr.has("exclude_from_bom"))),
        node("on_board", yes(true)),
        node("in_pos_files", yes(!attr.has("exclude_from_pos_files"))),
        node("dnp", yes(attr.has("dnp"))),
        node("uuid", str(stableUuid("symbol", project, ref))),
        property("Reference", ref, x0, y0 - half - G),
        property("Value", p.params.value ?? "", x0, y0 + half + G),
        property("Footprint", p.params.footprint ?? "", x0, y0, true),
        // The part's own fields (Datasheet, MPN, Manufacturer …), as its footprint carries them: KiCad's parity check
        // compares each, and KiCad's BOM of this sheet is the board's.
        property("Datasheet", fields.get("Datasheet") ?? "", x0, y0, true),
        property("Description", fields.get("Description") ?? "", x0, y0, true),
        ...[...fields].filter(([name]) => !["Datasheet", "Description"].includes(name)).map(([name, value]) => property(name, value, x0, y0, true)),
        ...lib.pins.map((num) => node("pin", str(num), node("uuid", str(stableUuid("pin", project, ref, num))))),
        node("instances", node("project", str(project), node("path", str(`/${sheet}`), node("reference", str(ref)), node("unit", sym("1"))))),
      ),
    );
  });
  const rows = Math.ceil(parts.length / cols);
  const tree = list(
    sym("kicad_sch"),
    node("version", sym("20250114")),
    node("generator", str("commandagi")),
    node("generator_version", str("1")),
    node("uuid", str(sheet)),
    node("paper", str("User"), sym(fmt(cols * 20 * G + 60 * G)), sym(fmt(rows * 14 * G + 40 * G))),
    node("lib_symbols", ...libSymbols),
    ...items,
    ...placed,
    node("sheet_instances", node("path", str("/"), node("page", str("1")))),
    node("embedded_fonts", sym("no")),
  );
  return serialize(tree);
}

/**
 * The symbols of `netLabelSchematic`'s sheet as a KiCad symbol library (`<project>.kicad_sym`), the library its symbols
 * name: with it in the project's sym-lib-table, KiCad's ERC finds each symbol's library.
 */
export function netLabelSymbolLibrary(graph: OpGraph, project: string, options: NetLabelOptions = {}): string {
  const sheet = parse(netLabelSchematic(graph, project, options));
  const symbols = (sheet.items.find((x): x is SList => x.kind === "list" && x.items[0]?.kind === "atom" && x.items[0].v === "lib_symbols")?.items.slice(1) ?? []) as SList[];
  for (const s of symbols) {
    const name = s.items[1];
    if (name?.kind === "atom") s.items[1] = str(name.v.slice(name.v.indexOf(":") + 1));
  }
  return serialize(list(sym("kicad_symbol_lib"), node("version", sym("20241209")), node("generator", str("commandagi")), node("generator_version", str("1")), ...symbols));
}

/**
 * THE KICAD HAND-OFF: a board as a KiCad project an engineer opens in KiCad (`commandagi export kicad`, `pcb_export_kicad`,
 * Export KiCad in the board's Output group). `<stem>.kicad_pcb` (the exporter, the keep-outs as rule areas), the
 * schematic (the circuit's own attached `.kicad_sch` when a KiCad project was brought in, else the net-label exchange
 * sheet with its `<stem>.kicad_sym` and `sym-lib-table`), `<stem>.kicad_pro` (the net classes) and `fp-lib-table`
 * (each `.pretty` library the parts name, `libraryUri` saying where it is from the project's folder; by default
 * beside it). Null when the circuit has no board.
 */
export function kicadHandoff(
  graph: OpGraph,
  stem: string,
  libraryUri: (library: string) => string = (library) => `\${KIPRJMOD}/${library}`,
): { name: string; content: string }[] | null {
  const own = exportKicadSch(graph);
  // The net-label sheet flags every open pin; a circuit's own sheet flags the pins it marks.
  const pcb = exportKicadPcb(graph, { openPins: own === null ? "every" : "marked" });
  if (pcb === null) return null;
  const model = constraintModel(graph);
  const dru = netClassRules(model, new DocumentBoard(graph).footprints());
  const fpTable = footprintLibraryTable(graph, libraryUri);
  return [
    { name: `${stem}.kicad_pcb`, content: withKeepouts(pcb, model) },
    ...(own !== null ? [{ name: `${stem}.kicad_sch`, content: own }] : netLabelFiles(graph, stem)),
    { name: `${stem}.kicad_pro`, content: `${JSON.stringify(netClassProject(model, stem), null, 2)}\n` },
    ...(dru !== null ? [{ name: `${stem}.kicad_dru`, content: dru }] : []),
    ...(fpTable !== null ? [{ name: "fp-lib-table", content: fpTable }] : []),
  ];
}

const libTable = (kind: "sym" | "fp", rows: string[]) => `(${kind}_lib_table\n  (version 7)\n${rows.join("")})\n`;
const libRow = (name: string, uri: string) => `  (lib (name ${JSON.stringify(name)})(type "KiCad")(uri ${JSON.stringify(uri)})(options "")(descr ""))\n`;

/** The net-label sheet, its symbol library and the sym-lib-table that names it. */
export function netLabelFiles(graph: OpGraph, stem: string, options: NetLabelOptions = {}): { name: string; content: string }[] {
  return [
    { name: `${stem}.kicad_sch`, content: netLabelSchematic(graph, stem, options) },
    { name: `${stem}.kicad_sym`, content: netLabelSymbolLibrary(graph, stem, options) },
    { name: "sym-lib-table", content: libTable("sym", [libRow(stem, `\${KIPRJMOD}/${stem}.kicad_sym`)]) },
  ];
}

/**
 * The fp-lib-table of the `.pretty` libraries the parts name: a row named for each library, and a row for each other
 * nickname a part's footprint id uses in it (`Capacitor_SMD:C_0402_1005Metric` read from `Base board.pretty`), so KiCad
 * finds every footprint where the board found it. A nickname two libraries use is the first library's (KiCad's table
 * holds one row per name). Null when no part names a library.
 */
export function footprintLibraryTable(graph: OpGraph, libraryUri: (library: string) => string = (library) => `\${KIPRJMOD}/${library}`): string | null {
  const nicks = new Map<string, string>();
  // A part's `library` is its `.pretty` folder, or one `.kicad_mod` in it (a second variant of a footprint): the table
  // names the folder.
  const folder = (library: string) => library.replace(/\/[^/]*\.kicad_mod$/i, "");
  const parts = readParts(graph).filter((p) => p.params.footprintLibrary);
  const libraries = [...new Set(parts.map((p) => folder(p.params.footprintLibrary!)))].sort();
  for (const l of libraries) nicks.set(l.split("/").pop()!.replace(/\.pretty$/, ""), l);
  for (const p of parts) {
    const id = p.params.footprint ?? "";
    const nick = id.includes(":") ? id.slice(0, id.indexOf(":")) : "";
    if (nick && !nicks.has(nick)) nicks.set(nick, folder(p.params.footprintLibrary!));
  }
  if (!nicks.size) return null;
  return libTable("fp", [...nicks].sort(([a], [b]) => a.localeCompare(b)).map(([nick, l]) => libRow(nick, libraryUri(l))));
}

/** A uuid from names: the same names give the same uuid, so the files are deterministic. */
export function stableUuid(...names: string[]): string {
  const text = names.join("\u0000");
  const h = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b].map((seed) => {
    let x = seed >>> 0;
    for (let i = 0; i < text.length; i++) x = Math.imul(x ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return x.toString(16).padStart(8, "0");
  });
  const hex = h.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const fmt = (v: number) => String(Math.round(v * 1e4) / 1e4);
