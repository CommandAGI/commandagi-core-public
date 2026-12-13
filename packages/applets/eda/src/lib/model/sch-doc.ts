// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// SchDocument — mutable, lossless-backed model of a .kicad_sch.
import {
  SList,
  SNode,
  parse,
  serialize as serializeNode,
  child,
  childrenOf,
  lists,
  head,
  fieldArgs,
  fieldNum,
  fieldStr,
  numOf,
  strOf,
  isList,
  node,
  sym,
  str,
  atom,
  add,
  removeNode,
  setField,
  setFieldNums,
  readAt,
  uuidOf,
  clone,
} from "../core/sexpr";
import { newUuid } from "../core/uuid";
import { Pt, Box, emptyBox, extendPt } from "../core/geometry";

export interface SchPin {
  at: Pt;
  rot: number;
  length: number;
  name: string;
  number: string;
  type: string;
  hide: boolean;
  /** Which UNIT of a multi-unit symbol this pin belongs to; 0 means common to every unit. See
   *  {@link inSymbolBody}. */
  unit: number;
  /** Which BODY STYLE (KiCad's De Morgan alternate); 0 means common to both. */
  style: number;
}
/** A library graphic, tagged with the unit and body style it was drawn for. See {@link inSymbolBody}. */
export type LibGraphic = SymGraphic & { unit: number; style: number };
export interface LibSymbol {
  node: SList;
  id: string;
  graphics: LibGraphic[];
  pins: SchPin[];
  powerSymbol: boolean;
}

/**
 * KiCad splits a multi-unit symbol into SUB-SYMBOLS named `<name>_<unit>_<bodyStyle>`, and a
 * `LibSymbol` here is the FLATTENED union of all of them. Unit 0 / style 0 are the parts common to
 * every unit — the power pins of an LM358 live at unit 3 as their own unit, but a resistor's body is
 * drawn at `R_0_1`.
 *
 * Filtering on this is not cosmetic. Every unit of a symbol is drawn at the SAME local coordinates,
 * so an LM358 placed twice (unit 1 at one spot, unit 2 at another) puts pin 3 (amp A's `+`) and pin 5
 * (amp B's `+`) on the identical point at BOTH placements — and connectivity's union-find then shorts
 * the two amplifiers together, silently, in a netlist that otherwise looks ordinary.
 *
 * A sub-symbol whose name does not decode is read as unit 0 / style 0, i.e. common — which is what
 * KiCad's own reader does with the common section, and which reproduces the pre-unit behaviour
 * exactly for a library that does not use the convention.
 */
export function inSymbolBody(
  item: { unit: number; style: number },
  unit: number,
  style: number,
): boolean {
  return (item.unit === 0 || item.unit === unit) && (item.style === 0 || item.style === style);
}
export type SymGraphic =
  | { kind: "rect"; a: Pt; b: Pt; fill: string }
  | { kind: "poly"; pts: Pt[]; fill: string }
  | { kind: "circle"; center: Pt; radius: number; fill: string }
  | { kind: "arc"; start: Pt; mid: Pt; end: Pt }
  | { kind: "text"; text: string; at: Pt; rot: number; size: number };

export interface SchField {
  node: SList;
  name: string;
  value: string;
  at: Pt;
  rot: number;
  hide: boolean;
}
export interface SymbolInstance {
  node: SList;
  uuid: string;
  libId: string;
  at: Pt;
  rot: number;
  mirror: string;
  unit: number;
  /** The De Morgan body style this placement shows. KiCad writes `(convert 2)` for the alternate and
   *  omits it otherwise, so 1 is the format's own default rather than a guess. */
  style: number;
  ref: string;
  value: string;
  footprint: string;
  fields: SchField[];
  inBom: boolean;
  onBoard: boolean;
}
export interface WireView {
  node: SList;
  pts: Pt[];
  bus: boolean;
  uuid: string;
}
export interface LabelView {
  node: SList;
  text: string;
  at: Pt;
  rot: number;
  kind: "local" | "global" | "hier";
  size: number;
  uuid: string;
}
export interface JunctionView {
  node: SList;
  at: Pt;
  uuid: string;
}
export interface NoConnectView {
  node: SList;
  at: Pt;
  uuid: string;
}
export interface SchTextView {
  node: SList;
  text: string;
  at: Pt;
  rot: number;
  size: number;
}

function ptsOf(n: SNode): Pt[] {
  const c = child(n, "pts");
  if (!c) return [];
  const out: Pt[] = [];
  for (const it of c.items)
    if (isList(it) && (head(it) === "xy" || head(it) === "pt"))
      out.push({ x: numOf(it.items[1]), y: numOf(it.items[2]) });
  return out;
}
function fillType(n: SNode): string {
  const f = child(n, "fill");
  if (!f) return "none";
  return fieldStr(f, "type") || "none";
}
function effSize(n: SNode, fb = 1.27): number {
  const eff = child(n, "effects");
  if (eff) {
    const font = child(eff, "font");
    if (font) {
      const s = fieldArgs(font, "size");
      if (s) return numOf(s[1], numOf(s[0], fb));
    }
  }
  return fb;
}
function effHidden(n: SNode): boolean {
  const eff = child(n, "effects");
  if (!eff) return false;
  if (eff.items.some((x) => strOf(x) === "hide")) return true;
  const h = fieldArgs(eff, "hide");
  return !!h && strOf(h[0]) === "yes";
}
/** A pin is hidden via a bare `hide` token (KiCad 6) OR a `(hide yes)` child (KiCad 7/8). */
function pinHidden(n: SNode): boolean {
  if (n.items.some((x) => strOf(x) === "hide")) return true;
  const h = child(n, "hide");
  return !!h && (h.items.length < 2 || strOf(h.items[1]) === "yes");
}

export class SchDocument {
  root: SList;
  constructor(root: SList) {
    this.root = root;
  }
  static parse(text: string): SchDocument {
    const root = parse(text);
    if (head(root) !== "kicad_sch") throw new Error("not a kicad_sch file");
    return new SchDocument(root);
  }
  serialize(): string {
    return serializeNode(this.root);
  }

  get version(): number {
    return fieldNum(this.root, "version", 0);
  }
  get title(): string {
    const tb = child(this.root, "title_block");
    return tb ? fieldStr(tb, "title") : "";
  }

  libSymbols(): Map<string, LibSymbol> {
    const m = new Map<string, LibSymbol>();
    const ln = child(this.root, "lib_symbols");
    if (!ln) return m;
    for (const s of childrenOf(ln, "symbol")) {
      const sym = this.parseLibSymbol(s);
      m.set(sym.id, sym);
    }
    return m;
  }
  private parseLibSymbol(s: SList): LibSymbol {
    const id = strOf(s.items[1]);
    const graphics: LibGraphic[] = [];
    const pins: SchPin[] = [];
    const power = !!child(s, "power");
    // The unit / body style the sub-symbol currently being walked was drawn for. The top-level symbol
    // itself is common (0/0); a `(symbol "NAME_<unit>_<style>")` child re-reads them from its own name.
    let unit = 0;
    let style = 0;
    const pushG = (g: SymGraphic) => graphics.push({ ...g, unit, style });
    const collect = (n: SList) => {
      for (const c of lists(n)) {
        const h = head(c);
        switch (h) {
          case "rectangle":
            pushG({
              kind: "rect",
              a: { x: fieldNum(c, "start", 0), y: fieldNum(c, "start", 1) },
              b: { x: fieldNum(c, "end", 0), y: fieldNum(c, "end", 1) },
              fill: fillType(c),
            });
            break;
          case "polyline":
            pushG({ kind: "poly", pts: ptsOf(c), fill: fillType(c) });
            break;
          case "circle":
            pushG({
              kind: "circle",
              center: { x: fieldNum(c, "center", 0), y: fieldNum(c, "center", 1) },
              radius: fieldNum(c, "radius", 0, 0.5),
              fill: fillType(c),
            });
            break;
          case "arc":
            pushG({
              kind: "arc",
              start: { x: fieldNum(c, "start", 0), y: fieldNum(c, "start", 1) },
              mid: { x: fieldNum(c, "mid", 0), y: fieldNum(c, "mid", 1) },
              end: { x: fieldNum(c, "end", 0), y: fieldNum(c, "end", 1) },
            });
            break;
          case "text": {
            const at = readAt(c) || { x: 0, y: 0, rot: 0 };
            pushG({
              kind: "text",
              text: strOf(c.items[1]),
              at: { x: at.x, y: at.y },
              rot: at.rot,
              size: effSize(c),
            });
            break;
          }
          case "pin": {
            const at = readAt(c) || { x: 0, y: 0, rot: 0 };
            const nameNode = child(c, "name");
            const numNode = child(c, "number");
            const length = fieldNum(c, "length", 0, 2.54);
            const angle = (at.rot * Math.PI) / 180;
            // KiCad records the connection point and points toward the body. The renderer and
            // native sheet use the body root and outward direction; normalize at this boundary.
            pins.push({
              at: { x: at.x + Math.cos(angle) * length, y: at.y + Math.sin(angle) * length },
              rot: (at.rot + 180) % 360,
              length,
              name: nameNode ? strOf(nameNode.items[1]) : "",
              number: numNode ? strOf(numNode.items[1]) : "",
              type: strOf(c.items[1]),
              hide: pinHidden(c),
              unit,
              style,
            });
            break;
          }
          case "symbol": {
            // `<parent name>_<unit>_<body style>`. Both indices are read from the NAME because that is
            // the only place the format carries them; a name that does not decode is common (0/0).
            const sub = strOf(c.items[1]);
            const m = /_(\d+)_(\d+)$/.exec(sub);
            const outerUnit = unit;
            const outerStyle = style;
            if (m) {
              unit = Number(m[1]);
              style = Number(m[2]);
            }
            collect(c);
            unit = outerUnit;
            style = outerStyle;
            break;
          }
        }
      }
    };
    collect(s);
    return { node: s, id, graphics, pins, powerSymbol: power };
  }

  symbols(): SymbolInstance[] {
    return childrenOf(this.root, "symbol").map((s) => this.symbolView(s));
  }
  symbolView(s: SList): SymbolInstance {
    const at = readAt(s) || { x: 0, y: 0, rot: 0 };
    const fields: SchField[] = [];
    let ref = "";
    let value = "";
    let footprint = "";
    for (const p of childrenOf(s, "property")) {
      const name = strOf(p.items[1]);
      const val = strOf(p.items[2]);
      const pat = readAt(p) || { x: at.x, y: at.y, rot: 0 };
      fields.push({
        node: p,
        name,
        value: val,
        at: { x: pat.x, y: pat.y },
        rot: pat.rot,
        hide: effHidden(p),
      });
      if (name === "Reference") ref = val;
      else if (name === "Value") value = val;
      else if (name === "Footprint") footprint = val;
    }
    const inBom = fieldStr(s, "in_bom") !== "no";
    const onBoard = fieldStr(s, "on_board") !== "no";
    return {
      node: s,
      uuid: uuidOf(s) || "",
      libId: fieldStr(s, "lib_id"),
      at: { x: at.x, y: at.y },
      rot: at.rot,
      mirror: fieldStr(s, "mirror"),
      unit: fieldNum(s, "unit", 0, 1),
      style: fieldNum(s, "convert", 0, 1),
      ref,
      value,
      footprint,
      fields,
      inBom,
      onBoard,
    };
  }

  wires(): WireView[] {
    const out: WireView[] = [];
    for (const w of childrenOf(this.root, "wire"))
      out.push({ node: w, pts: ptsOf(w), bus: false, uuid: uuidOf(w) || "" });
    for (const w of childrenOf(this.root, "bus"))
      out.push({ node: w, pts: ptsOf(w), bus: true, uuid: uuidOf(w) || "" });
    return out;
  }
  junctions(): JunctionView[] {
    return childrenOf(this.root, "junction").map((j) => {
      const at = readAt(j) || { x: 0, y: 0, rot: 0 };
      return { node: j, at: { x: at.x, y: at.y }, uuid: uuidOf(j) || "" };
    });
  }
  noConnects(): NoConnectView[] {
    return childrenOf(this.root, "no_connect").map((n) => {
      const at = readAt(n) || { x: 0, y: 0, rot: 0 };
      return { node: n, at: { x: at.x, y: at.y }, uuid: uuidOf(n) || "" };
    });
  }
  labels(): LabelView[] {
    const out: LabelView[] = [];
    const read = (c: SList, kind: LabelView["kind"]) => {
      const at = readAt(c) || { x: 0, y: 0, rot: 0 };
      out.push({
        node: c,
        text: strOf(c.items[1]),
        at: { x: at.x, y: at.y },
        rot: at.rot,
        kind,
        size: effSize(c),
        uuid: uuidOf(c) || "",
      });
    };
    for (const c of childrenOf(this.root, "label")) read(c, "local");
    for (const c of childrenOf(this.root, "global_label")) read(c, "global");
    for (const c of childrenOf(this.root, "hierarchical_label")) read(c, "hier");
    return out;
  }
  texts(): SchTextView[] {
    return childrenOf(this.root, "text").map((c) => {
      const at = readAt(c) || { x: 0, y: 0, rot: 0 };
      return {
        node: c,
        text: strOf(c.items[1]),
        at: { x: at.x, y: at.y },
        rot: at.rot,
        size: effSize(c),
      };
    });
  }

  bbox(): Box {
    const b = emptyBox();
    this.wires().forEach((w) => w.pts.forEach((p) => extendPt(b, p)));
    this.symbols().forEach((s) => extendPt(b, s.at));
    this.labels().forEach((l) => extendPt(b, l.at));
    this.texts().forEach((t) => extendPt(b, t.at));
    if (!Number.isFinite(b.minX)) return { minX: 0, minY: 0, maxX: 297, maxY: 210 };
    return { minX: b.minX - 20, minY: b.minY - 20, maxX: b.maxX + 20, maxY: b.maxY + 20 };
  }

  // ================= MUTATORS =================
  removeElement(n: SList): boolean {
    return removeNode(this.root, n);
  }
  addWire(pts: Pt[], bus = false): SList {
    const w = node(
      bus ? "bus" : "wire",
      node("pts", ...pts.map((p) => node("xy", atom(p.x), atom(p.y)))),
      node("stroke", node("width", atom(0)), node("type", sym("default"))),
      node("uuid", str(newUuid())),
    );
    add(this.root, w);
    return w;
  }
  addJunction(at: Pt): SList {
    const j = node(
      "junction",
      node("at", atom(at.x), atom(at.y)),
      node("diameter", atom(0)),
      node("uuid", str(newUuid())),
    );
    add(this.root, j);
    return j;
  }
  addNoConnect(at: Pt): SList {
    const n = node("no_connect", node("at", atom(at.x), atom(at.y)), node("uuid", str(newUuid())));
    add(this.root, n);
    return n;
  }
  addLabel(text: string, at: Pt, rot = 0, kind: LabelView["kind"] = "local"): SList {
    const headName =
      kind === "local" ? "label" : kind === "global" ? "global_label" : "hierarchical_label";
    const l = node(
      headName,
      str(text),
      node("at", atom(at.x), atom(at.y), atom(rot)),
      node("effects", node("font", node("size", atom(1.27), atom(1.27)))),
      node("uuid", str(newUuid())),
    );
    add(this.root, l);
    return l;
  }
  moveNode(n: SList, dx: number, dy: number): void {
    // move via `at` if present, else translate all pts
    const at = readAt(n);
    if (at) {
      setFieldNums(n, "at", at.rot ? [at.x + dx, at.y + dy, at.rot] : [at.x + dx, at.y + dy]);
      return;
    }
    const pts = child(n, "pts");
    if (pts) {
      for (const it of pts.items) {
        if (isList(it) && (head(it) === "xy" || head(it) === "pt")) {
          it.items = [it.items[0], atom(numOf(it.items[1]) + dx), atom(numOf(it.items[2]) + dy)];
        }
      }
    }
  }
  setSymbolPos(s: SList, x: number, y: number, rot?: number): void {
    const at = readAt(s) || { x: 0, y: 0, rot: 0 };
    const r = rot === undefined ? at.rot : rot;
    setFieldNums(s, "at", [x, y, r]);
  }
  rotateSymbol(s: SList, deltaDeg: number): void {
    const at = readAt(s) || { x: 0, y: 0, rot: 0 };
    const nr = (((at.rot + deltaDeg) % 360) + 360) % 360;
    setFieldNums(s, "at", [at.x, at.y, nr]);
  }
  setProperty(s: SList, name: string, value: string): void {
    for (const p of childrenOf(s, "property")) {
      if (strOf(p.items[1]) === name) {
        p.items[2] = str(value);
        return;
      }
    }
    // create new property
    add(
      s,
      node(
        "property",
        str(name),
        str(value),
        node("at", atom(0), atom(0), atom(0)),
        node("effects", node("font", node("size", atom(1.27), atom(1.27)))),
      ),
    );
  }

  /** Append a fully-formed (symbol ...) instance node to the sheet. */
  addSymbolNode(n: SList): SList {
    add(this.root, n);
    return n;
  }

  clone(): SchDocument {
    return new SchDocument(clone(this.root));
  }
}
