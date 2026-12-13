/**
 * READING GEOMETRY OUT OF KiCad FORMS — the exchange reader.
 *
 * Supported board/footprint graphic geometry is promoted into native records at the import and
 * package-decode boundaries (`model/board-graphics.ts`). Unknown children stay lossless exchange
 * extras; native board readers never recover authoritative coordinates from them.
 *
 * PURE: forms in, records out. No mutation, no IO.
 */

import {
  atom,
  child,
  node,
  fieldArgs,
  fieldNum,
  fieldStr,
  head,
  isList,
  numOf,
  readAt,
  str,
  strOf,
  sym,
  uuidOf,
  type SList,
  type SNode,
} from "../core/sexpr";
import { rotate, type Pt } from "../core/geometry";
import type { GraphicView, TextView } from "./types";

type WithoutNode<T> = T extends unknown ? Omit<T, "node"> : never;
/** A graphic read from a form, carrying the form it was read from. */
export type FormGraphic = WithoutNode<GraphicView> & { form: SList; arcStarts?: number[] };
/** A text read from a form, carrying the form it was read from. */
export type FormText = Omit<TextView, "node"> & { form: SList };

/**
 * A ZONE'S OWN SETTINGS, as KiCad's zone form says them. A pour carries those forms as they are
 * (`EdaConductor.foreign`); these two functions are the one reader and the one writer of the settings the board editor
 * sets and the zone filler reads. A setting the zone does not say is the filler's default (`zone-fill.ts` DEFAULTS),
 * and the KiCad export writes that default into the zone (`zoneFillForms`), so KiCad's fill and ours read one set.
 */
export interface ZoneSettings {
  /** The gap the fill keeps from copper of other nets: `(connect_pads (clearance …))`. Absent: the fill's own. */
  clearance?: number;
  /** Where two zones of different nets overlap, the one of the higher priority is filled: `(priority …)`. Absent: 0. */
  priority?: number;
  /**
   * How the zone joins pads of its net: `(connect_pads yes|no|thru_hole_only …)`, KiCad's full, none and reliefs on
   * through-hole pads only (every other pad solid); no word is a thermal relief. A pad's own `zone_connect` overrides it (`padZoneOf`).
   */
  connect?: ZoneConnect;
  /** Copper narrower than this is removed from the fill: `(min_thickness …)`. */
  minThickness?: number;
  /** A thermal relief's gap and spoke width: `(fill … (thermal_gap …) (thermal_bridge_width …))`. */
  thermalGap?: number;
  thermalBridge?: number;
}

/** How a fill joins a pad of its net: a thermal relief, solid copper, not at all, or a relief on through-hole pads only. */
export type ZoneConnect = "thermal" | "solid" | "none" | "thru_hole_only";
const CONNECT_WORDS: Record<string, ZoneConnect> = { yes: "solid", no: "none", thru_hole_only: "thru_hole_only" };
const CONNECT_FORM: Record<ZoneConnect, string | null> = { thermal: null, solid: "yes", none: "no", thru_hole_only: "thru_hole_only" };

export function zoneSettingsOf(forms: readonly SNode[] | undefined): ZoneSettings {
  const out: ZoneSettings = {};
  for (const form of forms ?? []) {
    if (!isList(form)) continue;
    if (head(form) === "priority") out.priority = numOf(form.items[1]);
    if (head(form) === "min_thickness") out.minThickness = numOf(form.items[1]);
    if (head(form) === "connect_pads") {
      const clearance = child(form, "clearance");
      if (clearance) out.clearance = numOf(clearance.items[1]);
      const word = form.items[1] && !isList(form.items[1]) ? strOf(form.items[1]) : "";
      out.connect = CONNECT_WORDS[word] ?? "thermal";
    }
    if (head(form) === "fill") {
      const gap = child(form, "thermal_gap"), bridge = child(form, "thermal_bridge_width");
      if (gap) out.thermalGap = numOf(gap.items[1]);
      if (bridge) out.thermalBridge = numOf(bridge.items[1]);
    }
  }
  return out;
}

/** The forms that say `settings`: KiCad writes no priority for 0. */
export function zoneSettingForms(settings: ZoneSettings): SList[] {
  const connect = settings.connect ? CONNECT_FORM[settings.connect] : null;
  const thermal = [
    ...(settings.thermalGap !== undefined ? [node("thermal_gap", atom(settings.thermalGap))] : []),
    ...(settings.thermalBridge !== undefined ? [node("thermal_bridge_width", atom(settings.thermalBridge))] : []),
  ];
  return [
    ...(settings.priority ? [node("priority", atom(settings.priority))] : []),
    ...(settings.clearance !== undefined || connect
      ? [node("connect_pads", ...(connect ? [sym(connect)] : []), ...(settings.clearance !== undefined ? [node("clearance", atom(settings.clearance))] : []))]
      : []),
    ...(settings.minThickness !== undefined ? [node("min_thickness", atom(settings.minThickness))] : []),
    ...(thermal.length ? [node("fill", ...thermal)] : []),
  ];
}

/** The fill's own settings, for a zone that does not say them (`zone-fill.ts`; the KiCad export writes them, `zoneFillForms`). */
export const ZONE_FILL_DEFAULTS = { clearance: 0.25, minThickness: 0.15, thermalGap: 0.3, thermalBridge: 0.3 } as const;

/**
 * The forms a zone needs for KiCad to fill it as the filler here does: its own forms, and each setting they leave out
 * at `defaults` (KiCad's own defaults differ: with no forms, KiCad's fill left 19 more ground pieces apart on the
 * microfab axis node than ours; EDA-27).
 */
export function zoneFillForms(forms: readonly SNode[] | undefined, defaults: Required<Pick<ZoneSettings, "clearance" | "minThickness" | "thermalGap" | "thermalBridge">>): SList[] {
  const own = (forms ?? []).filter(isList) as SList[];
  const said = zoneSettingsOf(own);
  const fill = own.find((f) => head(f) === "fill");
  const out = own.map((f) => {
    if (head(f) === "connect_pads" && said.clearance === undefined) return node("connect_pads", ...f.items.slice(1), node("clearance", atom(defaults.clearance)));
    if (f !== fill) return f;
    const add = [
      ...(said.thermalGap === undefined ? [node("thermal_gap", atom(defaults.thermalGap))] : []),
      ...(said.thermalBridge === undefined ? [node("thermal_bridge_width", atom(defaults.thermalBridge))] : []),
    ];
    return add.length ? node("fill", ...f.items.slice(1), ...add) : f;
  });
  if (!own.some((f) => head(f) === "connect_pads")) out.push(node("connect_pads", node("clearance", atom(defaults.clearance))));
  if (said.minThickness === undefined) out.push(node("min_thickness", atom(defaults.minThickness)));
  if (!fill) out.push(node("fill", node("thermal_gap", atom(defaults.thermalGap)), node("thermal_bridge_width", atom(defaults.thermalBridge))));
  return out;
}

/**
 * How a zone joins this pad, when the pad (or its footprint) says it: KiCad's `(zone_connect n)`, 0 none, 1 thermal,
 * 2 solid, 3 a relief on through-hole pads only; and the pad's own relief, `(thermal_gap …)`, `(thermal_bridge_width …)`.
 */
export interface PadZone {
  connect?: ZoneConnect;
  thermalGap?: number;
  thermalBridge?: number;
  /** The angle of its relief's spokes, `(thermal_bridge_angle …)` in degrees; KiCad's default is 45 for a round pad, 90 for any other. */
  thermalAngle?: number;
}
export function padZoneOf(forms: readonly SNode[] | undefined): PadZone {
  const out: PadZone = {};
  for (const form of forms ?? []) {
    if (!isList(form)) continue;
    if (head(form) === "zone_connect") {
      const connect = (["none", "thermal", "solid", "thru_hole_only"] as const)[numOf(form.items[1], NaN)];
      if (connect) out.connect = connect;
    }
    if (head(form) === "thermal_gap") out.thermalGap = numOf(form.items[1]);
    if (head(form) === "thermal_bridge_width" || head(form) === "thermal_width") out.thermalBridge = numOf(form.items[1]);
    if (head(form) === "thermal_bridge_angle") out.thermalAngle = numOf(form.items[1]);
  }
  return out;
}

/** Every `(xy …)` / `(pt …)` inside a form's `(pts …)`. */
export function ptsOf(n: SNode): Pt[] {
  const c = child(n, "pts");
  if (!c) return [];
  const out: Pt[] = [];
  for (const it of c.items) {
    if (isList(it) && (head(it) === "xy" || head(it) === "pt")) {
      out.push({ x: numOf(it.items[1]), y: numOf(it.items[2]) });
    }
  }
  return out;
}

/**
 * A polygon's `(pts …)`: KiCad 8 and later write `(xy x y)` corners and `(arc (start …) (mid …) (end …))`
 * segments in one list. The points keep their order, an arc contributing its start, mid and end; `arcStarts` says
 * where each arc's three points begin. A segment of another kind is refused by name.
 */
export function polyPathOf(n: SNode): { points: Pt[]; arcStarts: number[] } {
  const points: Pt[] = [];
  const arcStarts: number[] = [];
  for (const it of child(n, "pts")?.items ?? []) {
    if (!isList(it)) continue;
    const tag = head(it);
    if (tag === "xy" || tag === "pt") points.push({ x: numOf(it.items[1]), y: numOf(it.items[2]) });
    else if (tag === "arc") {
      const at = (name: string): Pt => {
        const f = child(it, name);
        if (!f) throw new Error(`a polygon's (arc …) has no (${name} …)`);
        return { x: numOf(f.items[1]), y: numOf(f.items[2]) };
      };
      arcStarts.push(points.length);
      points.push(at("start"), at("mid"), at("end"));
    } else throw new Error(`a polygon's (pts …) holds (${tag ?? "?"} …), which is not read: only xy, pt and arc are`);
  }
  return { points, arcStarts };
}

export function layerStr(n: SNode): string {
  return fieldStr(n, "layer");
}


/** How a footprint's local geometry reaches board coordinates. */
export interface FormPlacement {
  x: number;
  y: number;
  rot: number;
}

const GRAPHIC_BASES = ["line", "arc", "circle", "rect", "poly"];

function widthOf(c: SList): number {
  const st = child(c, "stroke");
  if (st) return fieldNum(st, "width", 0, 0.12);
  return fieldNum(c, "width", 0, 0.12);
}

function filledOf(c: SList): boolean {
  const f = fieldArgs(c, "fill");
  return !!f && (strOf(f[0]) === "solid" || strOf(f[0]) === "yes");
}

function identity(form: SList, prefix: string, index: number): { id: string; form: SList } {
  return { id: uuidOf(form) || `${prefix}${index}`, form };
}

/**
 * The graphic views carried by a list of forms.
 *
 * `prefix` selects which tags count — `gr_` for board-level graphics, `fp_` for a footprint's own —
 * and `place`, when given, maps footprint-local coordinates into board ones. A form that is not a
 * graphic is skipped silently BY TAG, which is the same rule the exporter writes them back under.
 */
export function graphicsFromForms(
  forms: readonly SList[],
  options: { prefix: "gr_" | "fp_"; place?: FormPlacement; idPrefix?: string },
): FormGraphic[] {
  const { prefix, place } = options;
  const idPrefix = options.idPrefix ?? prefix;
  const tx = (p: Pt): Pt => p;
  const out: FormGraphic[] = [];
  let index = 0;
  for (const form of forms) {
    const h = head(form);
    if (!h || !h.startsWith(prefix)) continue;
    const base = h.slice(prefix.length);
    if (!GRAPHIC_BASES.includes(base)) continue;
    const who = identity(form, idPrefix, index++);
    const layer = layerStr(form);
    const width = widthOf(form);
    const at = (name: string): Pt => tx({ x: fieldNum(form, name, 0), y: fieldNum(form, name, 1) });
    switch (base) {
      case "line":
        out.push({
          ...who,
          kind: "line",
          points: [at("start"), at("end")],
          widthMm: width,
          layer,
        });
        break;
      case "arc":
        out.push({
          ...who,
          kind: "arc",
          points: [at("start"), at("mid"), at("end")],
          widthMm: width,
          layer,
        });
        break;
      case "circle":
        out.push({
          ...who,
          kind: "circle",
          points: [at("center"), at("end")],
          widthMm: width,
          layer,
          filled: filledOf(form),
        });
        break;
      case "rect":
        out.push({
          ...who,
          kind: "rect",
          points: [at("start"), at("end")],
          widthMm: width,
          layer,
          filled: filledOf(form),
        });
        break;
      case "poly": {
        const { points, arcStarts } = polyPathOf(form);
        out.push({
          ...who,
          kind: "poly",
          points: points.map(tx),
          ...(arcStarts.length ? { arcStarts } : {}),
          widthMm: width,
          layer,
          filled: filledOf(form),
        });
        break;
      }
    }
  }
  return out.map((graphic) => placeBoardGraphic(graphic, place));
}

/** Both native records and exchange readers use the same footprint-local transform. */
export function placeBoardGraphic<G extends { kind: GraphicView["kind"]; points: readonly Pt[] }>(
  graphic: G,
  place?: FormPlacement,
): G {
  if (!place) return graphic;
  const tx = (p: Pt): Pt => {
    const r = rotate(p, place.rot);
    return { x: place.x + r.x, y: place.y + r.y };
  };
  if (graphic.kind === "rect" && place.rot) {
    const [a, b] = graphic.points;
    return {
      ...graphic,
      kind: "poly",
      points: [a!, { x: b!.x, y: a!.y }, b!, { x: a!.x, y: b!.y }].map(tx),
    } as G;
  }
  return { ...graphic, points: graphic.points.map(tx) } as G;
}

/**
 * The text views carried by a list of forms.
 *
 * A board-level `gr_text` names its string at item 1 and has no placement to compose; a footprint's
 * `fp_text` names its KIND at item 1 and its string at item 2, and is drawn relative to the part.
 */
export function textsFromForms(
  forms: readonly SList[],
  options: { tag: "gr_text" | "fp_text"; place?: FormPlacement; idPrefix?: string },
): FormText[] {
  const { tag, place } = options;
  const idPrefix = options.idPrefix ?? tag;
  const out: FormText[] = [];
  let index = 0;
  for (const form of forms) {
    if (head(form) !== tag) continue;
    const who = identity(form, idPrefix, index++);
    const a = readAtOf(form);
    let pos = { x: a.x, y: a.y };
    let rot = a.rot;
    if (place) {
      const r = rotate(pos, place.rot);
      pos = { x: place.x + r.x, y: place.y + r.y };
      rot = rot + place.rot;
    }
    let size = 1;
    let thickness = 0.15;
    const eff = child(form, "effects");
    if (eff) {
      const font = child(eff, "font");
      if (font) {
        const s = fieldArgs(font, "size");
        if (s) size = numOf(s[1], numOf(s[0], 1));
        thickness = fieldNum(font, "thickness", 0, 0.15);
      }
    }
    out.push({
      ...who,
      text: strOf(form.items[tag === "gr_text" ? 1 : 2]),
      at: pos,
      rot,
      layer: layerStr(form),
      size,
      thickness,
      kind: tag === "gr_text" ? "user" : strOf(form.items[1]),
    });
  }
  return out;
}

function readAtOf(form: SList): { x: number; y: number; rot: number } {
  return readAt(form) ?? { x: 0, y: 0, rot: 0 };
}

/** Every `(model …)` form carried by a footprint, in file order. */
export function modelForms(forms: readonly SList[]): SList[] {
  return forms.filter((f) => head(f) === "model");
}

/** The footprint properties carried in `property` / `fp_text` forms, and the reference/value pair. */
export function propertiesFromForms(forms: readonly SList[]): {
  properties: Record<string, string>;
  ref: string;
  value: string;
} {
  const properties: Record<string, string> = {};
  let ref = "";
  let value = "";
  for (const form of forms) {
    const tag = head(form);
    if (tag !== "property" && tag !== "fp_text") continue;
    const kind = strOf(form.items[1]);
    const propertyValue = strOf(form.items[2]);
    if (tag === "property") properties[kind] = propertyValue;
    if (kind === "reference" || kind === "Reference") ref = propertyValue;
    else if (kind === "value" || kind === "Value") value = propertyValue;
  }
  return { properties, ref, value };
}

// ── a part's fields ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The fields the SDKs name by an argument, by the KiCad property each is; any other field is said in `attrs` by its
 * own name. `CommandAGI IPN` is the part's number in its owner's numbering. `Pinout Verified`, `Footprint Verified`
 * and `Package Dimensions` are what the pinout and footprint checks read (`model/part-checks.ts`).
 */
export const NAMED_FIELDS: Readonly<Record<"partNumber" | "manufacturer" | "mpn" | "rating" | "draw" | "pinoutVerified" | "footprintVerified" | "packageDimensions", string>> = {
  partNumber: "CommandAGI IPN",
  manufacturer: "Manufacturer",
  mpn: "MPN",
  rating: "Rating",
  draw: "Draw",
  pinoutVerified: "Pinout Verified",
  footprintVerified: "Footprint Verified",
  packageDimensions: "Package Dimensions",
};

/** The properties a part holds as its own fields (`ref`, `value`, `footprint`), never as a field form. */
export const OWN_FIELDS: ReadonlySet<string> = new Set(["Reference", "Value", "Footprint"]);

/**
 * A PART'S FIELDS: its KiCad `property` forms other than its reference, value and footprint, by name — the
 * engineering data a schematic part states (part number, maker, MPN, rating, free fields; docs/eda-authoring.md § a
 * part's engineering data), which its footprint carries too. The one reader; {@link withField} is the one writer.
 */
export function fieldsOf(forms: readonly SNode[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const form of forms ?? []) {
    if (head(form) !== "property" || !isList(form)) continue;
    const name = strOf(form.items[1]);
    if (name && !OWN_FIELDS.has(name)) out.set(name, strOf(form.items[2]));
  }
  return out;
}

const isField = (form: SNode, name: string) => head(form) === "property" && isList(form) && strOf(form.items[1]) === name;

/** One field as a part carries it: hidden, at the part's origin. The SDKs write this same form. */
export function fieldForm(name: string, value: string): SList {
  return node("property", str(name), str(value), node("at", atom(0), atom(0), atom(0)), node("effects", node("font", node("size", atom(1.27), atom(1.27))), node("hide", sym("yes"))));
}

/** `forms` with field `name` set to `value`: its form's value changed, else a new form; an empty value removes it. */
export function withField(forms: readonly SList[] | undefined, name: string, value: string): SList[] {
  const out = (forms ?? []).map((form) => structuredClone(form));
  const at = out.findIndex((f) => isField(f, name));
  if (at >= 0) {
    if (value) out[at]!.items[2] = str(value);
    else out.splice(at, 1);
  } else if (value) out.push(fieldForm(name, value));
  return out;
}

/**
 * A footprint's forms under its part's fields: each form of a field the part states is the part's (KiCad's update of
 * the board from the schematic), and the part's other fields follow.
 */
export function withFields(footprint: readonly SList[] | undefined, fields: readonly SList[]): SList[] {
  const named = new Set(fieldsOf(fields).keys());
  return [...(footprint ?? []).filter((f) => !(head(f) === "property" && named.has(strOf(f.items[1])))), ...fields.map((f) => structuredClone(f))];
}

/**
 * How a text form is drawn, from its carried children: `(effects … (justify left|right|top|bottom mirror) (hide yes))`,
 * a bare `hide` (KiCad 7's `fp_text … hide`) or `(hide yes)` (KiCad 8's).
 */
export function textStyleOf(items: readonly SNode[]): Pick<TextView, "justify" | "mirror" | "hidden"> {
  const out: Pick<TextView, "justify" | "mirror" | "hidden"> = {};
  const hide = (n: SNode) => (isList(n) ? head(n) === "hide" && strOf(n.items[1]) !== "no" : strOf(n) === "hide");
  for (const item of items) {
    if (hide(item)) out.hidden = true;
    if (!isList(item) || head(item) !== "effects") continue;
    for (const e of item.items) {
      if (hide(e)) out.hidden = true;
      if (!isList(e) || head(e) !== "justify") continue;
      const words = e.items.slice(1).map((w) => strOf(w));
      const h = words.find((w) => w === "left" || w === "right") as "left" | "right" | undefined;
      const v = words.find((w) => w === "top" || w === "bottom") as "top" | "bottom" | undefined;
      if (h || v) out.justify = { ...(h ? { h } : {}), ...(v ? { v } : {}) };
      if (words.includes("mirror")) out.mirror = true;
    }
  }
  return out;
}

/** A footprint text KiCad does not keep upright: `(unlocked yes)` (KiCad 8 and later). */
export function isUnlocked(items: readonly SNode[]): boolean {
  return items.some((item) => isList(item) && head(item) === "unlocked" && strOf(item.items[1]) !== "no");
}

/**
 * A footprint's texts (`fp_text`, `property`) turned by `delta` degrees. Since KiCad 6 a board file states a footprint
 * text's angle on the board, the footprint's angle included (as it does a pad's); a part holds the angle in its
 * footprint. The import turns the texts by minus the footprint's angle, the export by plus, so each place that draws
 * a text adds the footprint's angle once. KiCad 7's `unlocked` word in `(at …)` becomes KiCad 8's `(unlocked yes)`.
 * The other forms are returned as they are.
 */
export function turnFootprintTexts<F extends SNode>(forms: readonly F[], delta: number): F[] {
  return forms.map((form) => {
    const tag = head(form);
    if ((tag !== "fp_text" && tag !== "property") || !isList(form)) return form;
    const at = child(form, "at");
    if (!at) return form;
    const items = at.items.filter((item) => !(!isList(item) && !item.q && item.v === "unlocked"));
    const unlocked = items.length !== at.items.length;
    const angle = Math.round(((((numOf(items[3]) + delta) % 360) + 360) % 360) * 1e6) / 1e6;
    const turned = node("at", ...items.slice(1, 3), atom(angle === 360 ? 0 : angle), ...items.slice(isAtomNumber(items[3]) ? 4 : 3));
    const rest = form.items.map((item) => (item === at ? turned : item));
    if (unlocked && !child(form, "unlocked")) rest.splice(rest.indexOf(turned) + 1, 0, node("unlocked", sym("yes")));
    return { ...form, items: rest } as F;
  });
}
const isAtomNumber = (n: SNode | undefined): boolean => !!n && !isList(n) && n.v !== "" && !Number.isNaN(Number(n.v));

/**
 * A footprint's text forms (`fp_text`, `property`) on the other side, in the footprint's frame: the layer `F.` ↔ `B.`,
 * the place mirrored about the footprint's X axis and the angle 180° minus itself, as a KiCad board file holds a
 * flipped footprint's text. The other forms are returned as they are.
 */
/** A footprint's field text: `(property "Reference" …)`, or KiCad 6's `(fp_text reference …)`. */
export type FootprintField = "Reference" | "Value";

/** Whether a form is the footprint's `field` text. */
export const isFieldForm = (form: SNode, field: FootprintField): form is SList =>
  isList(form) && ((head(form) === "property" && strOf(form.items[1]) === field) || (head(form) === "fp_text" && strOf(form.items[1]) === field.toLowerCase()));

/** Where a footprint's `field` text sits, in the footprint's frame; none when its forms have no such text. */
export function fieldAt(forms: readonly SNode[], field: FootprintField): Pt | undefined {
  const form = forms.find((f) => isFieldForm(f, field));
  const at = form && readAt(form);
  return at ? { x: at.x, y: at.y } : undefined;
}

/** The forms with the footprint's `field` text moved to `at` (its frame); its angle and the rest stay. */
export function withFieldAt<F extends SNode>(forms: readonly F[], field: FootprintField, at: Pt): F[] {
  return forms.map((form) => {
    if (!isFieldForm(form, field)) return form;
    const items = form.items.map((item) => {
      if (!isList(item) || head(item) !== "at") return item;
      return node("at", atom(at.x), atom(at.y), ...item.items.slice(3));
    });
    return { ...form, items } as F;
  });
}

/** A footprint's `field` text turned to `rot` degrees (its frame); a form with no angle gains one. */
export function withFieldRot<F extends SNode>(forms: readonly F[], field: FootprintField, rot: number): F[] {
  return forms.map((form) => {
    if (!isFieldForm(form, field)) return form;
    const items = form.items.map((item) => {
      if (!isList(item) || head(item) !== "at") return item;
      const [, x, y, angle, ...rest] = item.items;
      const words = (isAtomNumber(angle) ? rest : [angle, ...rest]).filter((n): n is SNode => !!n);
      return node("at", x ?? atom(0), y ?? atom(0), atom(rot), ...words);
    });
    return { ...form, items } as F;
  });
}

/** Where a footprint's `field` text is turned, in its frame (degrees); none when its forms have no such text. */
export function fieldRot(forms: readonly SNode[], field: FootprintField): number | undefined {
  const form = forms.find((f) => isFieldForm(f, field));
  return form ? readAtOf(form as SList).rot : undefined;
}

export function flipFootprintTexts<F extends SNode>(forms: readonly F[]): F[] {
  return forms.map((form) => {
    const tag = head(form);
    if ((tag !== "fp_text" && tag !== "property") || !isList(form)) return form;
    const items = form.items.map((item) => {
      if (!isList(item)) return item;
      if (head(item) === "layer") {
        const layer = strOf(item.items[1]);
        const other = layer.startsWith("F.") ? `B.${layer.slice(2)}` : layer.startsWith("B.") ? `F.${layer.slice(2)}` : layer;
        return node("layer", str(other), ...item.items.slice(2));
      }
      if (head(item) === "at") {
        const [, x, y, rot, ...rest] = item.items;
        const angle = isAtomNumber(rot) ? (((180 - numOf(rot)) % 360) + 360) % 360 : 180;
        const words = (isAtomNumber(rot) ? rest : [rot, ...rest]).filter((n): n is SNode => !!n);
        return node("at", x ?? atom(0), atom(-numOf(y) || 0), atom(angle), ...words);
      }
      return item;
    });
    return { ...form, items } as F;
  });
}

/**
 * KiCad's rule for text on a back layer: it is drawn mirrored (`(justify … mirror)`), so it reads from the back. A text
 * form (`gr_text`, `fp_text`, `property`) on a `B.` layer gets `mirror` in its justify; any other form is returned as
 * it is. KiCad's DRC reports back-layer text that is not mirrored (`nonmirrored_text_on_back_layer`).
 */
export function mirroredOnBack<F extends SNode>(form: F): F {
  const tag = head(form);
  if ((tag !== "gr_text" && tag !== "fp_text" && tag !== "property") || !isList(form)) return form;
  if (!(fieldStr(form, "layer") ?? "").startsWith("B.")) return form;
  const effects = child(form, "effects");
  if (!effects) return form;
  const justify = child(effects, "justify");
  if (justify?.items.some((w) => strOf(w) === "mirror")) return form;
  const mirrored = justify ? node("justify", ...justify.items.slice(1), sym("mirror")) : node("justify", sym("mirror"));
  const items = justify ? effects.items.map((e) => (e === justify ? mirrored : e)) : [...effects.items, mirrored];
  return { ...form, items: form.items.map((f) => (f === effects ? { ...effects, items } : f)) } as F;
}

/**
 * The texts a footprint's KiCad 8 `(property …)` forms draw: each property on a layer that is not hidden (the
 * reference on F.SilkS above all). `fields` gives the reference and value the part has now.
 */
export function propertyTexts(forms: readonly SList[], fields: { reference?: string; value?: string }): Omit<TextView, "node" | "id">[] {
  const out: Omit<TextView, "node" | "id">[] = [];
  for (const form of forms) {
    if (head(form) !== "property") continue;
    const layer = fieldStr(form, "layer");
    const style = textStyleOf(form.items.slice(3));
    if (!layer || style.hidden) continue;
    const name = strOf(form.items[1]);
    const text = name === "Reference" ? (fields.reference ?? strOf(form.items[2])) : name === "Value" ? (fields.value ?? strOf(form.items[2])) : strOf(form.items[2]);
    if (!text.trim()) continue;
    const at = readAt(form) ?? { x: 0, y: 0, rot: 0 };
    const font = child(child(form, "effects") ?? form, "font");
    const s = font ? fieldArgs(font, "size") : undefined;
    out.push({
      text,
      at: { x: at.x, y: at.y },
      rot: at.rot,
      layer,
      size: s ? numOf(s[0], 1) : 1,
      ...(s && s[1] !== undefined && numOf(s[1], 1) !== numOf(s[0], 1) ? { sizeX: numOf(s[1], 1) } : {}),
      thickness: font ? fieldNum(font, "thickness", 0, 0.15) : 0.15,
      kind: name.toLowerCase(),
      ...style,
      ...(layer.startsWith("B.") ? { mirror: true } : {}),
      keepUpright: !isUnlocked(form.items),
    });
  }
  return out;
}

/**
 * How far a pad's solder mask opening and paste stencil reach past its copper, mm (KiCad's rules and names). A value
 * is set only where a form states it: a pad's own `solder_mask_margin` overrides its footprint's, which overrides the
 * board's `(setup (pad_to_mask_clearance …))`. Where none states it, KiCad's default is 0.
 */
export interface FabMargins {
  mask?: number;
  paste?: number;
  /** A share of the pad's size on each axis, added to `paste` (KiCad: -0.05 shrinks the stencil by 5%). */
  pasteRatio?: number;
}

/** The margins a pad's or a footprint's carried forms state. */
export function marginsOf(forms: readonly SNode[] | undefined): FabMargins {
  return readMargins(forms, ["solder_mask_margin", "solder_paste_margin", "solder_paste_margin_ratio"]);
}

/** The margins a board's carried `(setup …)` states. */
export function boardMarginsOf(forms: readonly SNode[] | undefined): FabMargins {
  const setup = (forms ?? []).find((f) => head(f) === "setup");
  return readMargins(setup && isList(setup) ? setup.items : [], ["pad_to_mask_clearance", "pad_to_paste_clearance", "pad_to_paste_clearance_ratio"]);
}

function readMargins(forms: readonly SNode[] | undefined, [mask, paste, ratio]: readonly [string, string, string]): FabMargins {
  const out: FabMargins = {};
  for (const form of forms ?? []) {
    if (!isList(form)) continue;
    const value = numOf(form.items[1], NaN);
    if (!Number.isFinite(value)) continue;
    if (head(form) === mask) out.mask = value;
    else if (head(form) === paste) out.paste = value;
    else if (head(form) === ratio) out.pasteRatio = value;
  }
  return out;
}
