// KICAD → THE NATIVE CIRCUIT GRAPH. An IMPORT, not the format.
//
// ── The rule this file follows, and the one answer it refuses ────────────────────────────────────────
//
// An import may carry a form natively, or carry it verbatim, or refuse the file. What it may NEVER do is
// drop something silently. So every s-expression form in the source lands in exactly one of three places
// and each is named in the {@link EdaImportReport} that comes back with the graph:
//
//   1. MODELLED   — parts, their pads and placements, nets and the pads on them, the copper routed for
//                   each net, the layer table, the board thickness, the cross-section when the file
//                   states one. These become nodes and params: the native document.
//   2. CARRIED    — every form the native model does not describe (`setup`, `title_block`, `gr_*`
//                   unsupported graphics, `group`, `dimension`, graphic exchange extras, `property`, `model`, pad
//                   `primitives`, …). Kept as the LOSSLESS s-expression DOM (which is already plain
//                   JSON) inside the node it belongs to, and re-emitted by `./kicad-export`. The report
//                   names every tag and how many of each.
//   3. ATTACHED   — a whole foreign document with no native model at all: the SCHEMATIC'S DRAWING, the
//                   `.kicad_pro` project descriptor, and any symbol/footprint libraries. Carried as
//                   `eda.source` nodes whose bytes live in `assets/source/**`.
//
// ── The schematic, said plainly ─────────────────────────────────────────────────────────────────────
//
// A schematic stores connectivity as GEOMETRY — pin tips, wires, junctions, labels — and there is no
// inverse: "put this pin on that net" has no answer there that is not a drawing. So the import takes the
// schematic's CONNECTIVITY (via `computeNetlist`, the one connectivity engine in this package) and its
// pin NAMES, and attaches the drawing itself verbatim. After that the graph is authoritative and the
// attached drawing is an import artifact: re-importing it overwrites the graph's connectivity, which is
// exactly KiCad's own "update PCB from schematic" step, made explicit instead of implied.
//
// PURE: text in, graph + report out. No DOM, no IO.

import { normalizeBoardArtwork, isBoardArtworkTag } from "./board-graphics";
import { fieldForm, fieldsOf, OWN_FIELDS, turnFootprintTexts, withFields } from "../lib/model/kicad-forms";
import {
  child,
  childrenOf,
  fieldNum,
  fieldStr,
  head,
  isList,
  numOf,
  parse,
  serialize,
  strOf,
  atomVal,
  uuidOf,
  type SList,
  type SNode,
} from "../lib/core/sexpr";
import { computeNetlist, computeNetlistAndTolerance } from "../lib/engine/connectivity";
import type { ConnectivityToleranceReport } from "../lib/engine/connectivity-tolerance";
import { SchDocument } from "../lib/model/sch-doc";
import { FOOTPRINT_FIELDS, schematicFieldTest, type EdaSymPin, type EdaSymbolArtwork } from "./circuit";
import { importSymbolArtwork } from "./schematic/symbol-artwork";
import type { LayerDef } from "../lib/model/types";
import type { LayerStack, StackLayer, StackLayerRole } from "./layer-stack";
import {
  boardParams,
  buildCircuit,
  circuitMeta,
  conductorSpecs,
  masksOf,
  pinLabel,
  readParts,
  readSources,
  stackOf,
  uniqueSlugId,
  type EdaBoardParams,
  type EdaConductor,
  type EdaPad,
  type EdaPartParams,
  type EdaPin,
  type EdaSourceParams,
  type NetSpec,
  type PartSpec,
  type Pt2,
} from "./circuit";
import type { OpGraph } from "@commandagi/document/graph";

import { literals } from "@commandagi/document/graph";
import { FAB_ATTRIBUTES, readConstraints, setConstraint, type Fab, type Keepout, type KeepoutKind } from "../lib/layout/constraints";
import { projectFab, projectNetClasses } from "../lib/layout/project-classes";
/**
 * A drawing's part fields, by the part's reference: each symbol's properties but its reference, value and footprint
 * (`OWN_FIELDS`). They are the part's own data (its maker, its MPN, its suppliers), so they come with the drawing, and
 * a field the drawing no longer states is gone from the part.
 */
function symbolFields(doc: SchDocument | null): Map<string, { name: string; value: string }[]> {
  const out = new Map<string, { name: string; value: string }[]>();
  if (!doc) return out;
  for (const inst of doc.symbols()) {
    if (!inst.ref) continue;
    const fields = inst.fields.filter((f) => !OWN_FIELDS.has(f.name) && f.value).map((f) => ({ name: f.name, value: f.value }));
    if (fields.length) out.set(inst.ref, fields);
  }
  return out;
}

/** A ref's drawn fields as the part carries them. */
const fieldForms = (fields: readonly { name: string; value: string }[]) => fields.map((f) => fieldForm(f.name, f.value));

/**
 * Record the fields each part's footprint gave it (`FOOTPRINT_FIELDS`), so the schematic's own fields are told apart
 * from the footprint's: the code writes the schematic's fields into the `.sch.tsx` and the footprint's into the board.
 */
function withFootprintFields(graph: OpGraph, given: Map<string, Record<string, string>>): OpGraph {
  if (![...given.values()].some((fields) => Object.keys(fields).length)) return graph;
  const nodes = { ...graph.nodes };
  for (const part of readParts(graph)) {
    const fields = given.get(part.params.ref);
    if (!fields || !Object.keys(fields).length) continue;
    nodes[part.node.id] = { ...part.node, meta: { ...(part.node.meta ?? {}), [FOOTPRINT_FIELDS]: fields } };
  }
  return { ...graph, nodes };
}

/** The loose KiCad members an import can be given. Every one of them is optional. */
export interface KicadSource {
  pcbText?: string | null;
  schText?: string | null;
  proText?: string | null;
  /** Symbol/footprint library files by original filename (`foo.kicad_sym` / `bar.kicad_mod`) → text. */
  libs?: Record<string, string>;
}

/** WHAT AN IMPORT COULD NOT CARRY NATIVELY — the thing that must never be silent. */
export interface EdaImportReport {
  provider: "kicad";
  /** Forms kept VERBATIM inside the document, by tag: what it was, how many, and which node holds it. */
  carried: { tag: string; count: number; where: string }[];
  /**
   * FORMS THIS IMPORT REFUSED TO CARRY, and why — the other half of `carried`, and the one that must
   * never be silent.
   *
   * A drop that is not reported is a lossy round-trip pretending to be a lossless one. Everything
   * here is DERIVED state: a `(filled_polygon …)` is what KiCad's zone filler produced from the
   * outline, the net, the clearances and every other copper on the board, so a rename or a moved
   * track makes it wrong. KiCad discards it on edit for exactly that reason and refuses to run DRC
   * against a stale one. Storing it would put a second, opaque account of a zone's copper in the
   * document beside the four-point outline that IS the document's account — 1,398,928 bytes of it on
   * the demo board, against 4 modelled points.
   */
  dropped: { tag: string; count: number; where: string; why: string }[];
  /** Whole documents kept as attachments, because the native model describes nothing about them. */
  attached: { name: string; why: string }[];
  /** Facts the design does not state, recorded as absent rather than filled in. */
  gaps: string[];
  /** Where the connectivity was taken from, and whether the other document agreed. */
  connectivity: {
    from: "board" | "schematic" | "none";
    /** `R1.2: board says GND, schematic says OUT` — one line per pin the two documents disagree about. */
    disagreements: string[];
    /**
     * THE TOLERANCE THAT WAS APPLIED, and what the sheet it was applied to looked like — `null` when
     * no schematic was read, because then nothing was derived from geometry at all.
     *
     * This is the one place in the applet where a DRAWING becomes a BINDING, and until 2026-09-03 the
     * two numbers deciding it (`TOL = 0.01`, `QUANT = 1000`) were module-private literals that no
     * report mentioned. A board whose points land 0.011 mm apart was two nets and at 0.009 mm one
     * net, with nothing in the output that said so. Reporting `closestDistinctMm` beside the applied
     * tolerance is what lets a reader see the MARGIN rather than take the threshold on trust.
     */
    tolerance: ConnectivityToleranceReport | null;
  };
}

export interface KicadImport {
  graph: OpGraph;
  report: EdaImportReport;
}

// ── Foreign-form bookkeeping ─────────────────────────────────────────────────────────────────────────

/** Collects `(tag …)` forms kept verbatim, so the report can name every one of them. */
class Carried {
  private readonly counts = new Map<string, number>();

  take(node: SList, where: string): SList {
    const tag = head(node) ?? "(anonymous)";
    const key = `${tag}\u0000${where}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    return node;
  }

  /** Native now: a form normalization decoded is no longer carried. */
  forget(tag: string, where: string, count: number): void {
    const key = `${tag}\u0000${where}`;
    const left = (this.counts.get(key) ?? 0) - count;
    if (left > 0) this.counts.set(key, left);
    else this.counts.delete(key);
  }

  rows(): EdaImportReport["carried"] {
    return [...this.counts.entries()]
      .map(([key, count]) => {
        const [tag = "", where = ""] = key.split("\u0000");
        return { tag, count, where };
      })
      .sort((a, b) => a.where.localeCompare(b.where) || a.tag.localeCompare(b.tag));
  }
}

/**
 * WHAT A ZONE CARRIES THAT IS A FILL RUN'S OUTPUT RATHER THAN AN AUTHOR'S INPUT.
 *
 * The names are `scripts/checks/check-copper-representation.mjs`'s rule 6, and that guard fails if this
 * declaration disappears — because once these forms are neither dropped nor named, the document
 * carries them BY VALUE and mentions them nowhere, which is the one state no static check can see.
 *
 * `filled_polygon` is current KiCad; `filled_segments` and `fill_segments` are the segment-fill forms
 * older files use for the same thing. All three are the fill ENGINE's product.
 */
const DERIVED_COPPER = new Set(["filled_polygon", "filled_segments", "fill_segments"]);

const WHY_DROPPED =
  "a fill RESULT, not an authoring input: KiCad's zone filler produced it from the outline, the net " +
  "and every other copper on the board, so an edit anywhere makes it stale — KiCad itself discards it " +
  "on edit and refuses DRC against a stale one. The zone's outline, layers, net and fill SETTINGS all " +
  "survive; the export writes a zone a real KiCad opens and fills.";

/** Counts the derived-copper forms an import refused, so the report can name every one. */
class Dropped {
  private readonly counts = new Map<string, number>();

  /** True when this form is a fill RESULT — in which case it is counted and NOT carried. */
  refuse(node: SList, where: string): boolean {
    const tag = head(node);
    if (tag === null || !DERIVED_COPPER.has(tag)) return false;
    const key = `${tag}\u0000${where}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    return true;
  }

  /**
   * THE SAME REFUSAL, ANYWHERE IN THE SUBTREE — and the depth is the whole point.
   *
   * `refuse` only ever looked at the form being carried, so a fill result one level down rode into
   * the document untouched while the report said it had been dropped. That is not an adversarial
   * construction: a KiCad FOOTPRINT may legally contain `(zone …)`, `zone` is not in
   * `FOOTPRINT_MODELLED`, and `childrenOf(root, "zone")` walks direct children of the ROOT only. So
   * one `(zone (filled_polygon …))` inside the first footprint of the demo board put a fill result
   * into `EdaPartParams.foreign` BY VALUE while `report.dropped` still listed 23 — the document and
   * its own account of itself disagreeing, which is worse than either being wrong alone. Measured
   * 2026-09-03.
   *
   * The same reasoning covers the BOARD level: drop `zone` from `BOARD_MODELLED` and every zone,
   * fills and all, becomes a board-level `foreign` form. Nothing in the document would name
   * `filled_polygon`, so no static rule could see it. This is why the drop is recursive and
   * unconditional rather than passed at the one call site where derived copper was expected: an
   * OPTIONAL dropper means "absence silently carries", and absence is the default.
   *
   * Returns the form with every derived-copper descendant removed, or `null` when the form IS one.
   */
  sanitize(node: SList, where: string): SList | null {
    if (this.refuse(node, where)) return null;
    let changed = false;
    const items: SNode[] = [];
    for (const item of node.items) {
      if (!isList(item)) {
        items.push(item);
        continue;
      }
      const kept = this.sanitize(item, where);
      if (kept === null) {
        changed = true;
        continue;
      }
      if (kept !== item) changed = true;
      items.push(kept);
    }
    return changed ? { ...node, items } : node;
  }

  rows(): EdaImportReport["dropped"] {
    return [...this.counts.entries()]
      .map(([key, count]) => {
        const [tag = "", where = ""] = key.split("\u0000");
        return { tag, count, where, why: WHY_DROPPED };
      })
      .sort((a, b) => a.where.localeCompare(b.where) || a.tag.localeCompare(b.tag));
  }
}

/** Child forms of `parent` whose head is not in `modelled` — everything this file did not read. */
function foreignChildren(
  parent: SList,
  modelled: ReadonlySet<string>,
  carried: Carried,
  where: string,
  dropped: Dropped,
): SList[] {
  const out: SList[] = [];
  for (const item of parent.items) {
    if (!isList(item)) continue;
    const tag = head(item);
    if (tag !== null && modelled.has(tag)) continue;
    // A FILL RESULT IS NOT A LEFTOVER, AND `dropped` IS NOT OPTIONAL. It was, and it was passed at
    // one of the four call sites — so at the other three "no dropper" silently meant "carry it",
    // which is exactly the shape a leak takes. See `Dropped.sanitize`.
    const kept = dropped.sanitize(item, where);
    if (kept === null) continue;
    out.push(carried.take(kept, where));
  }
  return out;
}

/**
 * Routed copper's carried forms: every child list the conductor does not read, as {@link foreignChildren} gives a pad,
 * and every bare word after the head but a via's kind (KiCad 7 writes `(segment locked …)`, KiCad 9 `(locked yes)`;
 * each comes back as it was written).
 */
function copperForeign(form: SList, modelled: ReadonlySet<string>, carried: Carried, where: string, dropped: Dropped): SNode[] {
  const words = form.items.slice(1).filter((x) => !isList(x) && !x.q && !VIA_KINDS.has(x.v));
  for (const w of words) carried.take({ kind: "list", items: [w] }, where);
  return [...words, ...foreignChildren(form, modelled, carried, where, dropped)];
}
/** The words a `.kicad_pcb` via's kind is. Only `micro` is kept: through, blind and buried follow from its layers. */
const VIA_KINDS = new Set(["micro", "blind", "buried", "through"]);
const SEGMENT_MODELLED = new Set(["start", "end", "width", "layer", "net", "uuid", "tstamp"]);
const ARC_MODELLED = new Set(["start", "mid", "end", "width", "layer", "net", "uuid", "tstamp"]);
const VIA_MODELLED = new Set(["at", "size", "drill", "layers", "net", "uuid", "tstamp"]);

// ── The board ────────────────────────────────────────────────────────────────────────────────────────

/** Board-level forms this importer reads natively. Everything else is carried verbatim. */
const BOARD_MODELLED = new Set([
  "version",
  "generator",
  "generator_version",
  "general",
  "layers",
  "net",
  "footprint",
  "module",
  "segment",
  "arc",
  "via",
  "zone",
]);
/** Footprint forms read natively. `property` / `fp_text` are CARRIED so their placement survives. */
// `locked` is KiCad 7's bare word and KiCad 9's `(locked yes)`; both are read as the part's `locked`.
const FOOTPRINT_MODELLED = new Set(["at", "layer", "uuid", "tstamp", "pad", "attr", "locked"]);
/** Pad forms read natively. */
const PAD_MODELLED = new Set([
  "at",
  "size",
  "drill",
  "layers",
  "net",
  "roundrect_rratio",
  "uuid",
  "tstamp",
]);

function pt(node: SList, name: string): Pt2 {
  return { x: fieldNum(node, name, 0), y: fieldNum(node, name, 1) };
}

function layerListOf(node: SList): string[] {
  const c = child(node, "layers");
  if (!c) return [];
  return c.items.slice(1).map((x) => strOf(x));
}

function readPad(
  padNode: SList,
  carried: Carried,
  dropped: Dropped,
  where: string,
): { pad: EdaPad; number: string; net: string } {
  const size = child(padNode, "size");
  const drillNode = child(padNode, "drill");
  let drill: EdaPad["drill"];
  if (drillNode) {
    const oval = atomVal(drillNode.items[1]) === "oval";
    if (oval)
      drill = {
        w: numOf(drillNode.items[2]),
        h: numOf(drillNode.items[3], numOf(drillNode.items[2])),
        oval: true,
      };
    else {
      const d = numOf(drillNode.items[1]);
      drill = { w: d, h: d, oval: false };
    }
  }
  const rot = fieldNum(padNode, "at", 2, 0);
  const netNode = child(padNode, "net");
  const foreign = foreignChildren(padNode, PAD_MODELLED, carried, where, dropped);
  return {
    number: strOf(padNode.items[1]),
    net: netNode ? strOf(netNode.items[netNode.items.length === 2 ? 1 : 2]) : "",
    pad: {
      type: strOf(padNode.items[2]),
      shape: strOf(padNode.items[3]),
      at: { x: fieldNum(padNode, "at", 0), y: fieldNum(padNode, "at", 1), ...(rot ? { rot } : {}) },
      size: { w: numOf(size?.items[1]), h: numOf(size?.items[2]) },
      ...(drill ? { drill } : {}),
      layers: layerListOf(padNode),
      ...(child(padNode, "roundrect_rratio")
        ? { roundrectRatio: fieldNum(padNode, "roundrect_rratio", 0) }
        : {}),
      ...(foreign.length ? { foreign } : {}),
    },
  };
}

/** Zone forms this importer reads natively. Everything else in a zone rides as `foreign`. */
const ZONE_MODELLED = new Set(["net", "net_name", "layer", "layers", "polygon", "uuid", "tstamp"]);

/**
 * A ZONE'S OUTLINE — the `(polygon (pts (xy …)))` the author actually drew.
 *
 * NOT the `filled_polygon`s, which are what a fill RUN produced from it. KiCad writes both in the
 * same shape, which is exactly why a zone used to ride verbatim: the two are indistinguishable by
 * form and distinguishable only by TAG. That distinction is an exchange-format fact and this is the
 * exchange layer, so it is drawn here, once, rather than pushed into the document as an excuse for
 * not modelling zones at all.
 */
function zoneOutline(zone: SList): Pt2[] {
  const polygon = child(zone, "polygon");
  const pts = polygon ? child(polygon, "pts") : undefined;
  if (!pts) return [];
  const out: Pt2[] = [];
  for (const item of pts.items) {
    if (!isList(item) || head(item) !== "xy") continue;
    out.push({ x: numOf(item.items[1]), y: numOf(item.items[2]) });
  }
  return out;
}

/** KiCad's rule-area switches, by the `<keepout no>` kind each one is. */
const RULE_AREA_KINDS: [string, KeepoutKind][] = [["tracks", "track"], ["vias", "via"], ["copperpour", "pour"], ["footprints", "component"]];

/**
 * A KiCad rule area as the board's `<keepout>`: its outline, its copper layers (all of them for `*.Cu`, none named),
 * and what it forbids. KiCad's `pads` switch has no kind here: a pad is a part's, placed with it.
 */
function keepoutOf(zone: SList, rule: SList): Keepout {
  const name = child(zone, "name");
  const named = zoneLayers(zone);
  const layers = named.some((l) => l === "*.Cu")
    ? undefined
    : named.flatMap((l) => (l === "F&B.Cu" ? ["F.Cu", "B.Cu"] : [l])).filter((l) => l.endsWith(".Cu"));
  const no = RULE_AREA_KINDS.filter(([key]) => {
    const c = child(rule, key);
    return c !== undefined && strOf(c.items[1]) === "not_allowed";
  }).map(([, kind]) => kind);
  return {
    constraint: "keepout",
    ...(name ? { name: strOf(name.items[1]) } : {}),
    points: zoneOutline(zone).map((p) => [p.x, p.y] as [number, number]),
    ...(layers ? { layers } : {}),
    no,
  };
}

/** The layers a zone covers: `(layer "…")` on a single-layer zone, `(layers …)` on a multi-layer one. */
function zoneLayers(zone: SList): string[] {
  const one = child(zone, "layer");
  if (one) return [strOf(one.items[1])];
  return layerListOf(zone);
}

/** Read the properties a footprint states (`property` in modern files, `fp_text` in old ones). */
function footprintText(fp: SList): { ref: string; value: string } {
  let ref = "";
  let value = "";
  for (const t of [...childrenOf(fp, "fp_text"), ...childrenOf(fp, "property")]) {
    const kind = strOf(t.items[1]);
    const text = strOf(t.items[2]);
    if (kind === "reference" || kind === "Reference") ref = text;
    else if (kind === "value" || kind === "Value") value = text;
  }
  return { ref, value };
}

// ── The cross-section ────────────────────────────────────────────────────────────────────────────────

/** KiCad stackup layer types → the role vocabulary of `./layer-stack`. Names only — never values. */
function stackRole(name: string, type: string): StackLayerRole {
  const t = type.toLowerCase();
  if (t.includes("copper")) return "conductor";
  if (t.includes("solder mask") || t.includes("soldermask")) return "mask";
  if (t.includes("silk")) return "silkscreen";
  if (t.includes("paste")) return "paste";
  if (t.includes("core") || t.includes("prepreg") || t.includes("dielectric")) return "dielectric";
  if (name.endsWith(".Cu")) return "conductor";
  return "substrate";
}

/**
 * The cross-section a `.kicad_pcb` states, or null when it states none.
 *
 * A KiCad board carries a `(setup (stackup …))` block ONLY when the author filled in the Board Setup
 * dialog; most boards have none. When it is there, this reads what it SAYS — thickness, material, Dk,
 * loss tangent — and nothing it does not. A layer with no stated thickness stays thickness-less, which
 * is what makes `unextrudableReason` report the design's solid as not derivable rather than extruding an
 * invented foil. There is no default table here, deliberately (see ./layer-stack's header).
 */
export function stackFromSetup(setup: SList | undefined, id: string): LayerStack | null {
  const stackup = setup ? child(setup, "stackup") : undefined;
  if (!stackup) return null;
  const layers: StackLayer[] = [];
  for (const l of childrenOf(stackup, "layer")) {
    const name = strOf(l.items[1]);
    const type = fieldStr(l, "type");
    const thickness = child(l, "thickness") ? fieldNum(l, "thickness", 0) : undefined;
    const material = fieldStr(l, "material");
    const dk = child(l, "epsilon_r") ? fieldNum(l, "epsilon_r", 0) : undefined;
    const df = child(l, "loss_tangent") ? fieldNum(l, "loss_tangent", 0) : undefined;
    layers.push({
      name,
      role: stackRole(name, type),
      ...(thickness !== undefined ? { thickness } : {}),
      ...(material || dk !== undefined || df !== undefined
        ? {
            material: {
              name: material,
              ...(dk !== undefined ? { dk } : {}),
              ...(df !== undefined ? { df } : {}),
            },
          }
        : {}),
    });
  }
  if (!layers.length) return null;
  return { id, domain: "pcb", units: "mm", layers };
}

// ── The import ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Import a KiCad project into the native circuit graph.
 *
 * `id` namespaces the graph; `name` is the document's display name. The result is a document that is
 * complete on its own: nothing needs the source files again.
 */
export function importKicad(
  source: KicadSource,
  opts: { id: string; name?: string } = { id: "imported" },
): KicadImport {
  const carried = new Carried();
  const dropped = new Dropped();
  const gaps: string[] = [];
  const attached: EdaImportReport["attached"] = [];
  const sources: EdaSourceParams[] = [];

  // ── The schematic: connectivity + pin names now, the drawing as an attachment ─────────────────────
  const schDoc = source.schText ? SchDocument.parse(source.schText) : null;
  // The parts' own fields (a maker, an MPN, a supplier's offer) are the schematic's, as KiCad's symbol fields are.
  const drawnFields = symbolFields(schDoc);
  // ONE `build` for the whole import: the netlist that lands on the graph and the tolerance report
  // that lands in `EdaImportReport.connectivity.tolerance` describe the SAME derivation because they
  // come from the same call, not from two calls that happen to agree because `build` is pure.
  const schConnectivity = schDoc ? computeNetlistAndTolerance(schDoc) : null;
  const schNetlist = schConnectivity ? schConnectivity.netlist : null;
  const pinNames = new Map<string, string>();
  const symbolOf = new Map<string, string>();
  const valueOf = new Map<string, string>();
  const footprintOf = new Map<string, string>();
  // THE SYMBOL HALF OF EVERY PIN, and the part's placeable UNIT COUNT — read from the schematic's own
  // `lib_symbols`. See {@link symbolGeometry}.
  const symbolGeo = schDoc ? symbolGeometry(schDoc) : new Map<string, PartSymbolGeometry>();
  if (schNetlist) {
    for (const net of schNetlist.nets) {
      for (const node of net.nodes) {
        const label = pinLabel(node.pin, node.pinName);
        if (label !== node.pin)
          pinNames.set(`${node.ref}\u0000${node.pin}`, label.slice(node.pin.length + 1));
      }
    }
    for (const c of schNetlist.components) {
      if (c.libId) symbolOf.set(c.ref, c.libId);
      if (c.value) valueOf.set(c.ref, c.value);
      if (c.footprint) footprintOf.set(c.ref, c.footprint);
    }
    sources.push({
      name: "schematic.kicad_sch",
      role: "schematic",
      mime: "text/plain",
      text: source.schText!,
    });
    attached.push({
      name: "schematic.kicad_sch",
      why:
        "A schematic stores its connectivity as the drawing itself — wires, junctions, labels and symbol " +
        "placement. The connectivity was imported; the drawing has no native model, so it is carried " +
        "intact. Re-importing it overwrites the graph's connectivity.",
    });
  }
  if (source.proText) {
    sources.push({
      name: "project.kicad_pro",
      role: "project",
      mime: "application/json",
      text: source.proText,
    });
    attached.push({
      name: "project.kicad_pro",
      why: "The KiCad project descriptor (plot presets, per-project settings) is carried verbatim; its net classes are the board's <netclass> elements.",
    });
  }
  for (const [name, text] of Object.entries(source.libs ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    sources.push({ name, role: "library", mime: "text/plain", text });
    attached.push({ name, why: "A symbol/footprint library file, carried verbatim." });
  }

  // ── The board ─────────────────────────────────────────────────────────────────────────────────────
  const parts: PartSpec[] = [];
  const netsByName = new Map<string, NetSpec>();
  let board: EdaBoardParams | null = null;
  let stack: LayerStack | null = null;
  let allConductors: EdaConductor[] = [];
  const ruleAreas: Keepout[] = [];
  let connectivityFrom: EdaImportReport["connectivity"]["from"] = "none";
  const boardNets = new Map<string, string>(); // `ref\0pinNumber` → net name, for the disagreement check
  const footprintGave = new Map<string, Record<string, string>>(); // what each part's footprint stated (its fields)

  if (source.pcbText) {
    const root = parse(source.pcbText);
    if (head(root) !== "kicad_pcb") throw new Error("not a kicad_pcb file");
    connectivityFrom = "board";

    // Layer table + declared nets: both are the join keys everything else uses.
    const layers: LayerDef[] = [];
    const layersNode = child(root, "layers");
    for (const l of layersNode?.items ?? []) {
      if (!isList(l)) continue;
      layers.push({
        ordinal: numOf(l.items[0]),
        name: strOf(l.items[1]),
        type: strOf(l.items[2]),
        ...(l.items[3] !== undefined ? { userName: strOf(l.items[3]) } : {}),
      });
    }
    const netNameByCode = new Map<number, string>();
    for (const n of childrenOf(root, "net")) {
      const code = numOf(n.items[1]);
      const name = strOf(n.items[2]);
      netNameByCode.set(code, name);
      if (!name) continue; // net 0 is "no net" — it is the ABSENCE of a net, not a net.
      if (!netsByName.has(name)) netsByName.set(name, { name, code, contacts: [] });
    }
    const netFor = (name: string): NetSpec => {
      let net = netsByName.get(name);
      if (!net) netsByName.set(name, (net = { name, contacts: [] }));
      return net;
    };
    // ── COPPER BECOMES CONDUCTORS, AND THE NET BECOMES AN EDGE ──────────────────────────────────
    //
    // A conductor lands in one flat roster and the net that owns it names its INDEX. Net 0 is the
    // ABSENCE of a net, so its copper is a conductor no net names — which is the whole reason the
    // relation is an edge: `EdaBoardParams.copper` existed only because a nesting had nowhere to put
    // "belongs to nothing".
    const conductors: EdaConductor[] = [];
    // KiCad 10 names nets on each copper item; a numeric token refers to the file's net table.
    const netNameOf = (item: SList): string => {
      const field = child(item, "net")?.items[1];
      return field && !isList(field) && field.q ? strOf(field) : netNameByCode.get(numOf(field)) ?? "";
    };
    const fileOf = (conductor: EdaConductor, name: string): void => {
      const index = conductors.length;
      conductors.push(conductor);
      if (!name) return;
      const net = netFor(name);
      (net.copper ??= []).push(index);
    };

    // Footprints → parts. Their pads carry BOTH the geometry and the connectivity.
    // A part's ref is its own. KiCad lets two footprints share a reference (the `microwave` demo's four POLY): the
    // first keeps it, a later one is `<ref>_<n>` (a name no footprint of the file has) with KiCad's as its
    // `reference`, which the export writes back (docs/eda-authoring.md § a part's name and its KiCad reference).
    const footprints = [...childrenOf(root, "footprint"), ...childrenOf(root, "module")];
    const refs = new Set<string>();
    const kicadRefs = new Set(footprints.map((fp) => footprintText(fp).ref).filter(Boolean));
    for (const fp of footprints) {
      const { ref, value } = footprintText(fp);
      let partRef = ref || uniqueSlugId("part", "part", refs);
      // A footprint with no reference was named by uniqueSlugId, which already took its name.
      if (ref && refs.has(partRef)) {
        let n = 2;
        while (refs.has(`${ref}_${n}`) || kicadRefs.has(`${ref}_${n}`)) n++;
        partRef = `${ref}_${n}`;
      }
      refs.add(partRef);
      const reference = partRef !== ref && ref ? ref : undefined;
      const at = child(fp, "at");
      const layer = fieldStr(fp, "layer") || "F.Cu";
      const pins: EdaPin[] = [];
      const taken = new Set<string>();
      // A board file states a pad's and a text's angle on the board; the part holds them in the footprint (less the
      // footprint's).
      const fpRot = at ? numOf(at.items[3]) || 0 : 0;
      // The first pad of each number is its pin; a later pad of that number on the same net (SOT-223's tab, a QFN's
      // exposed pad) is a further pad of it (`EdaPin.padOf`): the board's socket, not a second symbol pin.
      const firstOf = new Map<string, { id: string; net: string }>();
      for (const padNode of childrenOf(fp, "pad")) {
        const read = readPad(padNode, carried, dropped, `part ${partRef} pad`);
        if (fpRot) {
          const rel = ((((read.pad.at.rot ?? 0) - fpRot) % 360) + 360) % 360;
          const { rot: _abs, ...xy } = read.pad.at;
          read.pad.at = rel ? { ...xy, rot: rel } : xy;
        }
        const id = uniqueSlugId(read.number, `p${pins.length + 1}`, taken);
        const name = pinNames.get(`${partRef}\u0000${read.number}`);
        // Only a schematic says a pad is no pin of its own: its symbol has the number once while the footprint repeats it.
        // A board read alone (our own routing round trip, routedBoardCode) keeps every pad its own pin, as the circuit it
        // was exported from declares them (Cam-001's J3 shield pads SH, SH_2: four contacts, not one).
        const first = read.number && schDoc && symbolGeo.get(partRef)?.pins.has(read.number) ? firstOf.get(read.number) : undefined;
        if (first && first.net === read.net) {
          // On its pin's net by KiCad's rule (`withFurtherPads`), so it is no contact of its own.
          pins.push({ id, number: read.number, ...(name ? { name } : {}), pad: read.pad, padOf: first.id });
          continue;
        }
        if (read.number && !first) firstOf.set(read.number, { id, net: read.net });
        const sym = symbolGeo.get(partRef)?.pins.get(read.number);
        pins.push({
          id,
          number: read.number,
          ...(name ? { name } : {}),
          pad: read.pad,
          ...(sym ? { sym } : {}),
        });
        if (!read.net) continue; // an unconnected pad states no net. Minting one would invent connectivity.
        netFor(read.net).contacts.push({ ref: partRef, pin: id });
        boardNets.set(`${partRef}\u0000${read.number}`, read.net);
      }
      const attrNode = child(fp, "attr");
      const lockedForm = child(fp, "locked");
      const locked = fp.items.some((x) => !isList(x) && !x.q && x.v === "locked") || (lockedForm !== undefined && strOf(lockedForm.items[1]) !== "no");
      const carriedForms = foreignChildren(fp, FOOTPRINT_MODELLED, carried, `part ${partRef}`, dropped);
      const gave = Object.fromEntries(fieldsOf(carriedForms));
      if (Object.keys(gave).length) footprintGave.set(partRef, gave);
      // The schematic's fields win over the footprint's of the same name, as KiCad's update from the schematic does.
      const foreign = withFields(fpRot ? turnFootprintTexts(carriedForms, -fpRot) : carriedForms, fieldForms(drawnFields.get(partRef) ?? []));
      const uuid = uuidOf(fp);
      const symbol = symbolOf.get(partRef);
      const units = symbolGeo.get(partRef)?.units;
      const symbolArtwork = symbolGeo.get(partRef)?.artwork;
      parts.push({
        ref: partRef,
        ...(reference ? { reference } : {}),
        ...(value ? { value } : {}),
        footprint: strOf(fp.items[1]),
        ...(symbol ? { symbol } : {}),
        ...(symbolArtwork !== undefined ? { symbolArtwork } : {}),
        ...(uuid ? { uuid } : {}),
        ...(locked ? { locked: true } : {}),
        ...(units !== undefined && units > 1 ? { units } : {}),
        pins,
        placement: {
          x: at ? numOf(at.items[1]) : 0,
          y: at ? numOf(at.items[2]) : 0,
          rot: at ? numOf(at.items[3], 0) : 0,
          side: layer === "B.Cu" ? "bottom" : "top",
        },
        ...(attrNode ? { attr: attrNode.items.slice(1).map((x) => strOf(x)) } : {}),
        ...(foreign.length ? { foreign } : {}),
      });
    }

    // Routed copper, as conductors, bound to the net each one names.
    for (const seg of childrenOf(root, "segment")) {
      const uuid = uuidOf(seg);
      const foreign = copperForeign(seg, SEGMENT_MODELLED, carried, "segment", dropped);
      // A `segment` IS a two-point run. It is not chained with its neighbours here: joining segments
      // into longer runs is a derivation from geometry, and the one thing this arc will not do is let
      // coincidence decide what is one object. A run of two points routed under `any` re-emits as
      // exactly the segment it came from, which is what makes the round trip an identity.
      fileOf(
        {
          kind: "run",
          points: [
            { ...pt(seg, "start"), id: "start" },
            { ...pt(seg, "end"), id: "end" },
          ],
          widthMm: fieldNum(seg, "width", 0, 0.15),
          layer: fieldStr(seg, "layer"),
          rule: "any",
          ...(uuid ? { uuid } : {}),
          ...(foreign.length ? { foreign } : {}),
        },
        netNameOf(seg),
      );
    }
    for (const a of childrenOf(root, "arc")) {
      const uuid = uuidOf(a);
      const foreign = copperForeign(a, ARC_MODELLED, carried, "arc", dropped);
      fileOf(
        {
          kind: "arc",
          points: [
            { ...pt(a, "start"), id: "p0" },
            { ...pt(a, "mid"), id: "p1" },
            { ...pt(a, "end"), id: "p2" },
          ],
          widthMm: fieldNum(a, "width", 0, 0.15),
          layer: fieldStr(a, "layer"),
          ...(uuid ? { uuid } : {}),
          ...(foreign.length ? { foreign } : {}),
        },
        netNameOf(a),
      );
    }
    for (const v of childrenOf(root, "via")) {
      const uuid = uuidOf(v);
      const foreign = copperForeign(v, VIA_MODELLED, carried, "via", dropped);
      // A microvia and a blind via can name the same two layers; they are different holes, made and priced apart.
      const micro = v.items.some((x) => !isList(x) && !x.q && x.v === "micro");
      fileOf(
        {
          kind: "via",
          points: [pt(v, "at")],
          drillMm: fieldNum(v, "drill", 0, 0.3),
          padDiameterMm: fieldNum(v, "size", 0, 0.6),
          layers: layerListOf(v),
          ...(micro ? { micro: true as const } : {}),
          ...(uuid ? { uuid } : {}),
          ...(foreign.length ? { foreign } : {}),
        },
        netNameOf(v),
      );
    }
    for (const z of childrenOf(root, "zone")) {
      // A rule area is no copper: it is the board's `<keepout>` (what it forbids, on its layers). Read as a pour it was
      // a netless fill, and the router never saw it (2026-11-13: exocortex's antenna and hole rings).
      const rule = child(z, "keepout");
      if (rule) {
        ruleAreas.push(keepoutOf(z, rule));
        continue;
      }
      const uuid = uuidOf(z);
      const foreign = foreignChildren(z, ZONE_MODELLED, carried, "pour", dropped);
      fileOf(
        {
          kind: "pour",
          points: zoneOutline(z),
          layers: zoneLayers(z),
          ...(uuid ? { uuid } : {}),
          ...(foreign.length ? { foreign } : {}),
        },
        netNameOf(z),
      );
    }
    allConductors = conductors;

    const setup = child(root, "setup");
    stack = stackFromSetup(setup, `${opts.id}-stack`);
    if (!stack) {
      gaps.push(
        "This board states no cross-section. A `.kicad_pcb` carries layer NAMES and an overall thickness " +
          "and nothing about what each layer is made of, so the board's solid is not derivable until a " +
          "cross-section is authored. No thicknesses were assumed.",
      );
    }

    const general = child(root, "general");
    const thickness =
      general && child(general, "thickness") ? fieldNum(general, "thickness", 0) : undefined;
    board = {
      ...(child(root, "version") ? { version: fieldNum(root, "version", 0) } : {}),
      ...(child(root, "generator") ? { generator: fieldStr(root, "generator") } : {}),
      layers,
      ...(thickness !== undefined ? { thicknessMm: thickness } : {}),
      foreign: foreignChildren(root, BOARD_MODELLED, carried, "board", dropped),
    };
  }

  // ── A project with no board: the schematic IS the circuit ─────────────────────────────────────────
  if (!source.pcbText && schNetlist) {
    connectivityFrom = "schematic";
    const pinsByRef = new Map<string, { pins: EdaPin[]; taken: Set<string> }>();
    const partFor = (ref: string): { pins: EdaPin[]; taken: Set<string> } => {
      let entry = pinsByRef.get(ref);
      if (!entry) pinsByRef.set(ref, (entry = { pins: [], taken: new Set() }));
      return entry;
    };
    for (const c of schNetlist.components) partFor(c.ref);
    for (const net of schNetlist.nets) {
      const spec: NetSpec = { name: net.name, code: net.code, contacts: [] };
      for (const node of net.nodes) {
        const entry = partFor(node.ref);
        // A pin appears once per net it sits on; the SAME pin number can also legitimately appear twice
        // on a multi-unit symbol. Both need distinct sockets, or their edges would collide into one wire.
        const id = uniqueSlugId(node.pin, `p${entry.pins.length + 1}`, entry.taken);
        const sym = symbolGeo.get(node.ref)?.pins.get(node.pin);
        entry.pins.push({
          id,
          number: node.pin,
          ...(node.pinName && node.pinName !== "~" ? { name: node.pinName } : {}),
          ...(sym ? { sym } : {}),
        });
        spec.contacts.push({ ref: node.ref, pin: id });
      }
      netsByName.set(net.name, spec);
    }
    for (const [ref, entry] of pinsByRef) {
      const units = symbolGeo.get(ref)?.units;
      const symbolArtwork = symbolGeo.get(ref)?.artwork;
      const fields = fieldForms(drawnFields.get(ref) ?? []);
      parts.push({
        ref,
        ...(valueOf.get(ref) ? { value: valueOf.get(ref)! } : {}),
        ...(footprintOf.get(ref) ? { footprint: footprintOf.get(ref)! } : {}),
        ...(symbolOf.get(ref) ? { symbol: symbolOf.get(ref)! } : {}),
        ...(symbolArtwork !== undefined ? { symbolArtwork } : {}),
        ...(units !== undefined && units > 1 ? { units } : {}),
        ...(fields.length ? { foreign: fields } : {}),
        pins: entry.pins,
      });
    }
    gaps.push(
      "There is no board, so no part has a placement, a footprint geometry or any copper. An imported " +
        "part's pins are the ones the schematic's netlist names: a symbol pin wired to nothing is not in " +
        "the netlist and is therefore not on the imported part either.",
    );
  }

  // ── Do the two documents agree? ───────────────────────────────────────────────────────────────────
  const disagreements: string[] = [];
  if (schNetlist && source.pcbText) {
    const schByPin = new Map<string, string>();
    for (const net of schNetlist.nets)
      for (const n of net.nodes) schByPin.set(`${n.ref}\u0000${n.pin}`, net.name);
    for (const [key, boardNet] of boardNets) {
      const schNet = schByPin.get(key);
      if (schNet === undefined || schNet === boardNet) continue;
      const [ref = "", pin = ""] = key.split("\u0000");
      disagreements.push(`${ref}.${pin}: the board says ${boardNet}, the schematic says ${schNet}`);
    }
    disagreements.sort();
  }

  const report: EdaImportReport = {
    provider: "kicad",
    carried: carried.rows().filter((row) => !isBoardArtworkTag(row.tag)),
    dropped: dropped.rows(),
    attached,
    gaps,
    connectivity: {
      from: connectivityFrom,
      disagreements,
      // The SAME `build` the netlist ran through — `schConnectivity` above is the one call for this
      // sheet, so the report cannot describe a different policy than the one applied. Null when there
      // is no sheet: a board's connectivity comes from `eda.net` bindings, which are declared rather
      // than derived, and a tolerance would be a fiction there.
      tolerance: schConnectivity ? schConnectivity.tolerance : null,
    },
  };

  const built = buildCircuit({
    id: opts.id,
    ...(opts.name ? { name: opts.name } : {}),
    parts,
    nets: [...netsByName.values()],
    conductors: allConductors,
    board,
    stack,
    sources,
    meta: { import: report },
  });
  const normalized = withFootprintFields(normalizeBoardArtwork(built), footprintGave);
  // Native coordinates are no longer carried forms. Unknown children still are, and the report
  // names their actual exchange-only location instead of claiming the entire graphic is foreign.
  const artwork = [
    { where: "board artwork", value: boardParams(normalized)?.boardArtwork },
    ...readParts(normalized).map((part) => ({
      where: `part ${part.params.ref} artwork`,
      value: part.params.boardArtwork,
    })),
  ];
  for (const { where, value } of artwork)
    for (const element of [
      ...(value?.graphics ?? []),
      ...(value?.texts ?? []),
      ...(value?.dimensions ?? []),
    ])
      for (const extra of element.exchangeExtras ?? [])
        if (isList(extra)) carried.take(extra, where);
  carried.forget("dimension", "board", boardParams(normalized)?.boardArtwork?.dimensions?.length ?? 0);
  report.carried = carried.rows().filter((row) => !isBoardArtworkTag(row.tag));
  // The project's net classes are the board's `<netclass>` from here on: the board's code is their one home, and the
  // carried project is not read for rules again.
  let graph = normalized;
  // A second rule area of one name stays a keep-out of its own: a constraint's name is its key, so it goes unnamed.
  const names = new Set<string>();
  if (board)
    for (const k of ruleAreas) {
      const { name, ...rest } = k;
      graph = setConstraint(graph, name && !names.has(name) ? k : rest);
      if (name) names.add(name);
    }
  if (board && source.proText) {
    const { classes, unread } = projectNetClasses(source.proText);
    for (const c of classes) graph = setConstraint(graph, c);
    for (const why of unread) gaps.push(`Net classes: ${why}.`);
    // The board setup's minima are the board's `<fab>` from here on, beside what a `<fab>` it has already says.
    const setup = projectFab(source.proText);
    if (setup) {
      const merged: Record<string, unknown> = { ...readConstraints(graph).find((c): c is Fab => c.constraint === "fab"), ...setup };
      graph = setConstraint(graph, { constraint: "fab", ...Object.fromEntries(FAB_ATTRIBUTES.filter((k) => k in merged).map((k) => [k, merged[k]])) } as Fab);
    }
  }
  graph.meta = { ...graph.meta, import: report };
  return { graph, report };
}

/**
 * A LIBRARY FOOTPRINT AS A PART: a KiCad `(footprint …)` form, read through the same door as a whole
 * board, so a footprint placed from a library and a footprint in an imported board are the same part.
 * `layers` is the board's layer table, which the footprint's layer names join against.
 */
export function footprintPart(footprint: SList, layers: readonly LayerDef[]): EdaPartParams {
  const layerTable = `(layers ${layers
    .map((l) => `(${l.ordinal} ${JSON.stringify(l.name)} ${l.type})`)
    .join(" ")})`;
  const { graph } = importKicad(
    { pcbText: `(kicad_pcb (version 20240108) ${layerTable} ${serialize(footprint)})` },
    { id: "footprint" },
  );
  const part = readParts(graph)[0];
  if (!part) throw new Error("the footprint has no part to place");
  return part.params;
}

/**
 * RE-IMPORT a schematic's connectivity into an existing document — KiCad's "update PCB from schematic".
 *
 * Deliberately a NAMED action rather than something that happens on a save: the graph is the source of
 * truth, and this overwrites the pins' nets with the drawing's account of them. What it does NOT do is
 * touch placements, pads, copper or the layer table — those are the board's, and a schematic says nothing
 * about them. Parts the schematic names and the board does not are added with no placement.
 */
export function reimportSchematic(graph: OpGraph, schText: string): OpGraph {
  const drawing = SchDocument.parse(schText);
  const netlist = computeNetlist(drawing);
  const drawn = symbolFields(drawing);
  const existing = new Map(readParts(graph).map((p) => [p.params.ref, p]));

  const parts: PartSpec[] = [];
  const pinsByRef = new Map<
    string,
    { pins: EdaPin[]; taken: Set<string>; byNumber: Map<string, string> }
  >();
  const partFor = (ref: string) => {
    let entry = pinsByRef.get(ref);
    if (!entry) pinsByRef.set(ref, (entry = { pins: [], taken: new Set(), byNumber: new Map() }));
    return entry;
  };
  for (const c of netlist.components) partFor(c.ref);

  // COPPER IS NOT THE SCHEMATIC'S TO SAY ANYTHING ABOUT. It is carried across the rebuild whole, with
  // each net keeping the conductors it owned — a re-import that dropped them would silently unroute
  // the board while reporting that it had updated the netlist.
  const { conductors, conductorIds, copperByNet } = conductorSpecs(graph);

  const nets: NetSpec[] = [];
  for (const net of netlist.nets) {
    const spec: NetSpec = {
      name: net.name,
      code: net.code,
      contacts: [],
      ...(copperByNet.has(net.name) ? { copper: copperByNet.get(net.name)! } : {}),
    };
    for (const node of net.nodes) {
      const entry = partFor(node.ref);
      const prior = existing
        .get(node.ref)
        ?.params.pins.find((p) => p.number === node.pin && !entry.taken.has(p.id));
      const id = prior
        ? (entry.taken.add(prior.id), prior.id)
        : uniqueSlugId(node.pin, `p${entry.pins.length + 1}`, entry.taken);
      entry.pins.push({
        id,
        number: node.pin,
        ...(node.pinName && node.pinName !== "~" ? { name: node.pinName } : {}),
        ...(prior?.pad ? { pad: prior.pad } : {}),
      });
      entry.byNumber.set(node.pin, id);
      spec.contacts.push({ ref: node.ref, pin: id });
    }
    nets.push(spec);
  }

  const drawnRefs = new Set(drawing.symbols().map((s) => s.ref).filter(Boolean));
  for (const [ref, entry] of pinsByRef) {
    const prior = existing.get(ref);
    // Pins the board has and the schematic did not name stay on the part — a pad is a physical fact, and
    // the schematic being silent about it is not an instruction to delete it.
    const extra = (prior?.params.pins ?? []).filter((p) => !entry.taken.has(p.id));
    // The drawing's fields are the part's fields: a field it states replaces the prior one, and a field it no longer
    // states is gone. What the footprint gave stays under it (`schematicFieldTest`).
    const forms = (prior?.params.foreign ?? []) as SList[];
    const stated = fieldForms(drawn.get(ref) ?? []);
    const foreign = drawnRefs.has(ref)
      ? [...forms.filter((f) => !prior || !schematicFieldTest(prior.node)(f)), ...stated]
      : forms;
    parts.push({ ...(prior?.params ?? {}), ref, pins: [...entry.pins, ...extra], ...(foreign.length ? { foreign } : {}) });
  }
  // A part on the board that the schematic never mentions is still on the board.
  for (const [ref, part] of existing) if (!pinsByRef.has(ref)) parts.push(part.params);

  const meta = circuitMeta(graph);
  // What each part's footprint gave stays recorded across the re-import (`FOOTPRINT_FIELDS`): the schematic's fields
  // are the drawing's, the rest are the footprint's.
  const gave = new Map<string, Record<string, string>>();
  for (const [ref, part] of existing) {
    const fields = part.node.meta?.[FOOTPRINT_FIELDS] as Record<string, string> | undefined;
    if (fields) gave.set(ref, fields);
  }
  return withFootprintFields(
    buildCircuit({
      id: graph.id.replace(/^eda:/, ""),
      ...(meta.name ? { name: meta.name } : {}),
      rung: meta.rung,
      parts,
      nets,
      conductors,
      conductorIds,
      board: boardParams(graph),
      stack: stackOf(graph),
      masks: masksOf(graph),
      sources: readSources(graph).map((s) =>
        s.params.role === "schematic" ? { ...s.params, text: schText } : s.params,
      ),
      meta: { ...(graph.meta ?? {}) },
    }),
    gave,
  );
}

/** A KiCad member's extension, or null when the name is not one. */
export type LooseKicadExtension = "kicad_sch" | "kicad_pcb" | "kicad_pro";

export function looseKicadExtension(fileName: string): LooseKicadExtension | null {
  const match = /\.((?:kicad_sch)|(?:kicad_pcb)|(?:kicad_pro))$/i.exec(fileName.trim());
  return match ? (match[1]!.toLowerCase() as LooseKicadExtension) : null;
}

/** Validate a loose KiCad file before it enters a native document. */
export function parseLooseKicadText(
  bytes: Uint8Array | ArrayBuffer,
  extension: LooseKicadExtension,
  label = `.${extension}`,
): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8 text.`);
  }
  const trimmed = text.trimStart();
  if (extension === "kicad_sch" && !trimmed.startsWith("(kicad_sch"))
    throw new Error(`${label} isn't a KiCad schematic.`);
  if (extension === "kicad_pcb" && !trimmed.startsWith("(kicad_pcb"))
    throw new Error(`${label} isn't a KiCad PCB.`);
  if (extension === "kicad_pro") {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("not an object");
    } catch {
      throw new Error(`${label} isn't a valid KiCad project JSON file.`);
    }
  }
  return text;
}

/** The role each loose member plays in a {@link KicadSource}. */
export const LOOSE_ROLE: Record<LooseKicadExtension, "schText" | "pcbText" | "proText"> = {
  kicad_sch: "schText",
  kicad_pcb: "pcbText",
  kicad_pro: "proText",
};

/**
 * THE SYMBOL HALF OF A PART, READ OFF THE SCHEMATIC'S OWN `lib_symbols`.
 *
 * ── WHY THIS HAD TO EXIST ───────────────────────────────────────────────────────────────────────
 *
 * {@link EdaSymPin} and {@link EdaPartParams.units} are the two declarations the whole multi-unit
 * schematic model rests on, and until this function nothing in the repository PRODUCED either of
 * them: the importer minted `{id, number, name, pad}` and stopped, so every part any real path could
 * make was refused by `placeSymbolUnit` with `place-unit-has-no-pins` ("declares no schematic symbol
 * for any of its N pins"). A model whose only instances are its own test fixture has no reachable
 * case behind its evidence.
 *
 * ── AND THE UNIT COUNT IS A FACT ONLY THE LIBRARY HAS ───────────────────────────────────────────
 *
 * `units` is the count of DISTINCT NON-ZERO units the library draws, not the highest one seen and
 * not a count of pins. Unit 0 means "common to every unit" (a resistor's whole body lives at `R_0_1`,
 * and an LM358's rails may too), so counting it would make a two-terminal part claim a unit it does
 * not have — and `placeSymbolUnit` would then accept a placement holding the rails and nothing else,
 * which is "a symbol nobody ever drew".
 *
 * A pin the library does not draw simply gets no `sym`, and that is a real state rather than a gap:
 * a part imported from a board has footprint pads and no symbol, and {@link unitPins} already means
 * "the pins this placement can show".
 */
interface PartSymbolGeometry {
  artwork: EdaSymbolArtwork[];
  /** Pin NUMBER → where that pin is drawn. Numbers are unique within a package. */
  pins: Map<string, EdaSymPin>;
  /** How many placeable units the symbol declares. 1 for an ordinary single-unit part. */
  units: number;
}

function symbolGeometry(doc: SchDocument): Map<string, PartSymbolGeometry> {
  const libs = doc.libSymbols();
  const out = new Map<string, PartSymbolGeometry>();
  for (const inst of doc.symbols()) {
    if (out.has(inst.ref)) continue; // a multi-unit part is placed once per unit; the LIBRARY is one.
    const lib = libs.get(inst.libId);
    if (!lib) continue;
    const pins = new Map<string, EdaSymPin>();
    const units = new Set<number>();
    for (const pin of lib.pins) {
      if (pin.unit > 0) units.add(pin.unit);
      // The FIRST body a pin number appears in wins, and there is only ever one: a pin number is
      // unique within a package, which is what makes matching by number sound here at all.
      if (pins.has(pin.number)) continue;
      pins.set(pin.number, {
        unit: pin.unit,
        style: pin.style,
        at: { x: pin.at.x, y: pin.at.y },
        rot: pin.rot,
        length: pin.length,
        ...(pin.type ? { type: pin.type } : {}),
        ...(pin.hide ? { hide: true } : {}),
      });
    }
    const artwork = importSymbolArtwork(lib);
    for (const body of artwork) if (body.unit > 0) units.add(body.unit);
    out.set(inst.ref, { pins, units: Math.max(1, units.size), artwork });
  }
  return out;
}
