/**
 * A PART'S PIN MAP IS ITS PACKAGE'S (docs/eda-authoring.md § a pin map is its package's). One part number comes in
 * several packages, and the packages can number the same pins differently: TI's TLV333 has OUT on pin 1 in the SOT-23
 * (DBV) and on pin 4 in the SC70 (DCK) (SBOS751 § 6). A symbol that carries one package's map on the other package's
 * footprint passes every ERC and DRC (each net is whole; each pad is where its footprint puts it) and the part does
 * not work. That happened to exocortex's hub on 2026-11-04: three TLV333s with the DBV map on the DCK footprint.
 *
 * Two checks, each by name:
 *
 *   in the ERC of one circuit (`checkCircuit`), for each part whose part number is in `VENDOR_PIN_MAPS`:
 *     package_mismatch       the part number orders one package and the footprint is another
 *     pin_map_package        the symbol's pins by number disagree with the vendor's table for the footprint's package
 *                            (the message names the other package whose map they are, when they are one)
 *     package_unidentified   the footprint is none of the packages the vendor's table gives (a warning: nothing compared)
 *     pin_map_unnamed        the symbol names no pins, so there is nothing to compare (a warning)
 *   across circuits (`comparePinMaps`, `commandagi check A.pcb.tsx B.pcb.tsx`):
 *     pin_map_differs        one part number in one package with two pin maps on two boards
 *
 * The vendor tables are data read from each vendor's datasheet, cited in the grammar of a part's `Pinout Verified`
 * (`datasheet <url> p. <page>, <YYYY-MM-DD>`). A part that is not in them is checked by the cross-board check alone.
 *
 * Pure.
 */
import type { EdaPart } from "./circuit";
import { fieldsOf, NAMED_FIELDS } from "../lib/model/kicad-forms";
import { measureFootprint } from "./part-checks";
import type { RuleViolation } from "../lib/model/types";

/** One package of a part: what the vendor calls it, the footprints it is, and its pin table by pin number. */
export interface PackageVariant {
  /** The package as a person names it, with the vendor's code: `SC70-5 (DCK)`. */
  package: string;
  /** The vendor's package code, as it appears in the orderable part number (`TLV333IDCKR`). */
  code: string;
  /** The footprint names of this package (KiCad's library names among them). */
  footprint: RegExp;
  /** Its numbered pads (an exposed pad counted) and the pitch of one row, mm: how a footprint of another name is known. */
  pads: number;
  pitch: number;
  /** The vendor's pin table: pin number → the pin's name in the datasheet. */
  pins: Record<string, string>;
  /** Where the table is: `datasheet <url> p. <page>, <YYYY-MM-DD>`. */
  source: string;
}
export interface VendorPart {
  manufacturer: string;
  /** The part's base number, as the messages say it. */
  part: string;
  /** The base number in a part number or a value (`TLV333IDCKR`, `TLV3011AIDBVR (open drain)`). */
  match: RegExp;
  variants: PackageVariant[];
}

const ti = (doc: string, page: number) => `datasheet https://www.ti.com/lit/ds/symlink/${doc}.pdf p. ${page}, 2026-11-04`;
const map = (...names: string[]): Record<string, string> => Object.fromEntries(names.map((n, i) => [String(i + 1), n]));
const SOT23_5 = /SOT-?23-5(?!\d)|SOT-?753/i;
const SOT23_6 = /SOT-?23-6(?!\d)|SOT-?26(?!\d)/i;
const SC70_5 = /SC-?70-5(?!\d)|SOT-?353/i;
const SC70_6 = /SC-?70-6(?!\d)|SOT-?363/i;

/**
 * Each table was read on the cited page on that day (the PDFs read as text). A part is listed when it is on one of
 * CommandAGI's boards or is a known case; add a part with its datasheet's every package.
 */
export const VENDOR_PIN_MAPS: readonly VendorPart[] = [
  {
    manufacturer: "Texas Instruments", part: "TLV333", match: /\bTLV333(?!\d)/i,
    variants: [
      // SBOS751 § 6, Pin Functions: TLV333.
      { package: "SOT-23-5 (DBV)", code: "DBV", footprint: SOT23_5, pads: 5, pitch: 0.95, pins: map("OUT", "V-", "+IN", "-IN", "V+"), source: ti("tlv333", 3) },
      { package: "SC70-5 (DCK)", code: "DCK", footprint: SC70_5, pads: 5, pitch: 0.65, pins: map("+IN", "V-", "-IN", "OUT", "V+"), source: ti("tlv333", 3) },
      { package: "SOIC-8 (D)", code: "D", footprint: /SOIC-?8(?!\d)/i, pads: 8, pitch: 1.27, pins: map("NC", "-IN", "+IN", "V-", "NC", "OUT", "V+", "NC"), source: ti("tlv333", 3) },
    ],
  },
  {
    // SBOS300C § 5, figure 5-1 and table 5-1: one map for the DCK and the DBV.
    manufacturer: "Texas Instruments", part: "TLV3011/TLV3012", match: /\bTLV301[12]B?(?!\d)/i,
    variants: [
      { package: "SOT-23-6 (DBV)", code: "DBV", footprint: SOT23_6, pads: 6, pitch: 0.95, pins: map("OUT", "V-", "IN+", "IN-", "REF", "V+"), source: ti("tlv3011", 3) },
      { package: "SC70-6 (DCK)", code: "DCK", footprint: SC70_6, pads: 6, pitch: 0.65, pins: map("OUT", "V-", "IN+", "IN-", "REF", "V+"), source: ti("tlv3011", 3) },
    ],
  },
  {
    // SCLS378P § 4, table 4-1: one map for the DBV, the DCK and the DRL.
    manufacturer: "Texas Instruments", part: "SN74AHCT1G125", match: /\b(?:SN)?74AHCT1G125/i,
    variants: [
      { package: "SOT-23-5 (DBV)", code: "DBV", footprint: SOT23_5, pads: 5, pitch: 0.95, pins: map("OE", "A", "GND", "Y", "VCC"), source: ti("sn74ahct1g125", 3) },
      { package: "SC70-5 (DCK)", code: "DCK", footprint: SC70_5, pads: 5, pitch: 0.65, pins: map("OE", "A", "GND", "Y", "VCC"), source: ti("sn74ahct1g125", 3) },
      { package: "SOT-553 (DRL)", code: "DRL", footprint: /SOT-?553/i, pads: 5, pitch: 0.5, pins: map("OE", "A", "GND", "Y", "VCC"), source: ti("sn74ahct1g125", 3) },
    ],
  },
  {
    // SCES515N § 4, table 4-1: one map for the DBV, DCK, DRL and DPK.
    manufacturer: "Texas Instruments", part: "SN74LVC1T45", match: /\b(?:SN)?74LVC1T45/i,
    variants: [
      { package: "SOT-23-6 (DBV)", code: "DBV", footprint: SOT23_6, pads: 6, pitch: 0.95, pins: map("VCCA", "GND", "A", "B", "DIR", "VCCB"), source: ti("sn74lvc1t45", 2) },
      { package: "SC70-6 (DCK)", code: "DCK", footprint: SC70_6, pads: 6, pitch: 0.65, pins: map("VCCA", "GND", "A", "B", "DIR", "VCCB"), source: ti("sn74lvc1t45", 2) },
      { package: "SOT-563 (DRL)", code: "DRL", footprint: /SOT-?563/i, pads: 6, pitch: 0.5, pins: map("VCCA", "GND", "A", "B", "DIR", "VCCB"), source: ti("sn74lvc1t45", 2) },
      { package: "USON-6 (DPK)", code: "DPK", footprint: /USON-?6(?!\d)/i, pads: 6, pitch: 0.5, pins: map("VCCA", "GND", "A", "B", "DIR", "VCCB"), source: ti("sn74lvc1t45", 2) },
    ],
  },
  {
    // SNOSD17G § 5: two maps, the DBV's (table 5-1) and the DDF's (table 5-2).
    manufacturer: "Texas Instruments", part: "LM74700-Q1", match: /\bLM74700/i,
    variants: [
      { package: "SOT-23-6 (DBV)", code: "DBV", footprint: SOT23_6, pads: 6, pitch: 0.95, pins: map("VCAP", "GND", "EN", "CATHODE", "GATE", "ANODE"), source: ti("lm74700-q1", 3) },
      { package: "SOT-23-8 (DDF)", code: "DDF", footprint: /SOT-?23-8(?!\d)/i, pads: 8, pitch: 0.65, pins: map("EN", "GND", "NC", "VCAP", "ANODE", "GATE", "NC", "CATHODE"), source: ti("lm74700-q1", 4) },
    ],
  },
  {
    // SLVSE84D § 5, the fixed-output versions (TLV767xx but TLV76701): figures 5-2, 5-4 and 5-5. The DRV's thermal pad is 7.
    manufacturer: "Texas Instruments", part: "TLV767 (fixed)", match: /\bTLV767(?!01)\d\d/i,
    variants: [
      { package: "WSON-6 (DRV)", code: "DRV", footprint: /WSON-?6(?!\d)|SON-?6.*2x2/i, pads: 7, pitch: 0.65, pins: { ...map("OUT", "SNS", "GND", "EN", "GND", "IN"), 7: "GND" }, source: ti("tlv767", 3) },
      { package: "HVSSOP-8 (DGN)", code: "DGN", footprint: /HVSSOP-?8(?!\d)|MSOP-?8-1EP/i, pads: 9, pitch: 0.65, pins: map("OUT", "SNS", "NC", "GND", "EN", "GND", "NC", "IN"), source: ti("tlv767", 3) },
      { package: "SOT-23-5 (DBV)", code: "DBV", footprint: SOT23_5, pads: 5, pitch: 0.95, pins: map("IN", "GND", "EN", "DNC", "OUT"), source: ti("tlv767", 3) },
    ],
  },
  {
    // SLVSE22B § 6, Pin Functions: the DBV only.
    manufacturer: "Texas Instruments", part: "TPS560430", match: /\bTPS560430/i,
    variants: [{ package: "SOT-23-6 (DBV)", code: "DBV", footprint: SOT23_6, pads: 6, pitch: 0.95, pins: map("CB", "GND", "FB", "EN", "VIN", "SW"), source: ti("tps560430", 3) }],
  },
];

/** Names that say one pin function: a symbol's `VCC` is a datasheet's `V+`, its `IN-` the datasheet's `–IN`. */
const SAME: Record<string, readonly string[]> = {
  "V+": ["VCC", "VDD", "VS+", "VS"],
  "V-": ["VEE", "VSS", "VS-", "GND"],
  NC: ["N.C", "N.C.", "DNC"],
  OUT: ["VOUT", "OUTPUT"],
};
const ALIAS = new Map(Object.entries(SAME).flatMap(([name, others]) => [[name, name] as const, ...others.map((o) => [o, name] as const)]));

/** A pin name in one form: upper case, an ASCII minus, no spaces, the sign after (`+IN` → `IN+`), an alias at its name. */
export function pinName(name: string): string {
  let s = name.toUpperCase().replace(/[–−—]/g, "-").replace(/[\s_]/g, "");
  const signed = /^([+-])(.+)$/.exec(s);
  if (signed && !/^V/.test(signed[2]!)) s = `${signed[2]}${signed[1]}`;
  return ALIAS.get(s) ?? s;
}

/** The pins a symbol names, by number; a pin named only by its number names nothing. */
function namedPins(part: EdaPart): Map<string, string> {
  const out = new Map<string, string>();
  for (const pin of part.params.pins)
    if (pin.padOf === undefined && pin.number && pin.name && pin.name !== pin.number && pin.name !== "~" && !out.has(pin.number)) out.set(pin.number, pin.name);
  return out;
}

/** The text a part number is read from: its MPN, else its value. */
function partNumberOf(part: EdaPart): string {
  return fieldsOf(part.params.foreign).get(NAMED_FIELDS.mpn) ?? part.params.value ?? "";
}

/** The vendor part a part is, and the rest of its part number after the base (the grade and package letters). */
export function vendorPartOf(text: string): { vendor: VendorPart; suffix: string } | null {
  for (const vendor of VENDOR_PIN_MAPS) {
    const m = vendor.match.exec(text);
    if (m) return { vendor, suffix: /^[A-Z0-9]*/i.exec(text.slice(m.index + m[0].length))![0].toUpperCase() };
  }
  return null;
}

/** The package a part number orders: the variant whose code ends its suffix (before the reel letter and a grade). */
function ordered(vendor: VendorPart, suffix: string): PackageVariant | null {
  return [...vendor.variants].sort((a, b) => b.code.length - a.code.length).find((v) => new RegExp(`${v.code}(?:R|T)?(?:Q1|G4|E4)?$`).test(suffix)) ?? null;
}

/** The package a footprint is: by its name, else by its numbered pads and their pitch when one variant alone has them. */
function footprintVariant(vendor: VendorPart, part: EdaPart): PackageVariant | null | undefined {
  const name = part.params.footprint ?? "";
  const named = vendor.variants.filter((v) => v.footprint.test(name));
  if (named.length === 1) return named[0];
  const measured = measureFootprint(part);
  if (!measured.pads) return name ? null : undefined;
  const fits = vendor.variants.filter((v) => v.pads === measured.pads && measured.pitch !== null && Math.abs(v.pitch - measured.pitch) <= 0.01);
  return fits.length === 1 ? fits[0] : null;
}

const listed = (pins: Iterable<[string, string]>) => [...pins].map(([n, name]) => `${n} ${name}`).join(", ");

/** The pins whose names differ from a table's, by number: the symbol's name ("" when it has no such pin) and the table's. */
function differences(named: Map<string, string>, table: Record<string, string>): [string, string, string][] {
  return Object.entries(table).flatMap(([n, want]) => {
    const have = named.get(n);
    return have !== undefined && pinName(have) === pinName(want) ? [] : [[n, have ?? "", want] as [string, string, string]];
  });
}

/** The ERC's findings for a circuit's parts (see the module's comment). */
export function packagePinFindings(parts: readonly EdaPart[]): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const part of parts) {
    const number = partNumberOf(part);
    const found = vendorPartOf(number);
    if (!found) continue;
    const { vendor, suffix } = found;
    const ref = part.params.ref, fp = part.params.footprint ?? "(unnamed)";
    const variant = footprintVariant(vendor, part);
    const order = ordered(vendor, suffix);
    if (variant === undefined) continue; // no footprint yet: the schematic alone has no package to compare
    const which = (v: PackageVariant) => `the ${v.package}`;
    if (!variant) {
      out.push({ severity: "warning", rule: "package_unidentified", items: [part.node.id], pins: [{ ref, pin: "" }],
        message: `${ref} (${number}): its footprint ${fp} is none of the packages ${vendor.manufacturer} gives the ${vendor.part} (${vendor.variants.map((v) => v.package).join(", ")}), so its pin map is compared with nothing.` });
      continue;
    }
    if (order && order !== variant)
      out.push({ severity: "error", rule: "package_mismatch", items: [part.node.id], pins: [{ ref, pin: "" }],
        message: `${ref} (${number}): the part number orders ${which(order)}, and its footprint ${fp} is ${which(variant)}.` });
    const named = namedPins(part);
    if (!named.size) {
      out.push({ severity: "warning", rule: "pin_map_unnamed", items: [part.node.id], pins: [{ ref, pin: "" }],
        message: `${ref} (${number}): its pins have no names, so they are not compared with ${which(variant)}'s table (${variant.source}).` });
      continue;
    }
    const wrong = differences(named, variant.pins);
    if (!wrong.length) continue;
    // Whose map it is, when it is another package's whole.
    const other = vendor.variants.find((v) => v !== variant && Object.keys(v.pins).length === Object.keys(variant.pins).length && !differences(named, v.pins).length);
    out.push({
      severity: "error",
      rule: "pin_map_package",
      items: [part.node.id],
      pins: wrong.map(([n, have]) => ({ ref, pin: n, ...(have ? { name: have } : {}) })),
      message: `${ref} (${number}): its footprint ${fp} is ${which(variant)}, whose pins are ${listed(Object.entries(variant.pins))} (${variant.source}); the symbol has ${wrong.map(([n, have, want]) => `pin ${n} is ${have || "missing"} where the table has ${want}`).join(", ")}.${other ? ` The symbol's pins are the ${other.package} map.` : ""}`,
    });
  }
  return out;
}

/** What one part of one circuit states of its pins: what the cross-board check compares. */
export interface PinMapRecord {
  ref: string;
  /** Its part number as the circuit states it (its MPN, else its value). */
  partNumber: string;
  /** The vendor part's base number when the part is in the vendor tables, else the part number's first word with a digit. */
  part: string;
  footprint: string | null;
  /** The package, when the footprint is one the vendor tables name. */
  package: string | null;
  /** The symbol's named pins, by number. */
  pins: Record<string, string>;
  /** Where the vendor's table for that package is, when there is one. */
  source?: string;
  /** The vendor's table for the footprint's package, when there is one. */
  table?: Record<string, string>;
}

/**
 * A connector's or a test point's pins are named for the signals its board puts on them, so two boards name the pins
 * of one connector differently and both are right: the cross-board check leaves them out.
 */
const CONNECTOR = /^(?:J|P|CN|X|TP)\d/i;

/** Each part with named pins and a part number, but connectors (`sch_package_pins`). */
export function pinMapRecords(parts: readonly EdaPart[]): PinMapRecord[] {
  const out: PinMapRecord[] = [];
  for (const part of parts) {
    const named = namedPins(part);
    const partNumber = partNumberOf(part).trim();
    if (!named.size || !partNumber || part.params.powerSymbol || CONNECTOR.test(part.params.ref)) continue;
    const found = vendorPartOf(partNumber);
    const variant = found ? footprintVariant(found.vendor, part) : undefined;
    out.push({
      ref: part.params.ref,
      partNumber,
      part: found ? found.vendor.part : (partNumber.split(/[\s(,]+/).find((w) => /\d/.test(w)) ?? partNumber).toUpperCase(),
      footprint: part.params.footprint ?? null,
      package: variant ? variant.package : null,
      pins: Object.fromEntries(named),
      ...(variant ? { source: variant.source, table: variant.pins } : {}),
    });
  }
  return out;
}

export interface PinMapDifference {
  rule: "pin_map_differs";
  severity: "error";
  message: string;
  parts: { file: string; ref: string }[];
}

/**
 * THE CROSS-BOARD CHECK: one part in one package has one pin map. Two circuits whose parts of one part number on one
 * package (the vendor tables' package, else the footprint's name) name a pin differently disagree, and one of them is
 * wrong; the finding says which agrees with the vendor's table when there is one.
 */
export function comparePinMaps(boards: readonly { file: string; parts: readonly PinMapRecord[] }[]): PinMapDifference[] {
  const groups = new Map<string, { file: string; record: PinMapRecord }[]>();
  for (const { file, parts } of boards)
    for (const record of parts) {
      const key = `${record.part}\u0000${record.package ?? record.footprint?.replace(/^.*:/, "") ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), { file, record }]);
    }
  const out: PinMapDifference[] = [];
  const shape = (pins: Record<string, string>) => JSON.stringify(Object.keys(pins).sort().map((n) => [n, pinName(pins[n]!)]));
  for (const members of groups.values()) {
    if (new Set(members.map((m) => m.file)).size < 2) continue;
    // Two maps differ where a pin both name has two names.
    const maps = new Map<string, { file: string; record: PinMapRecord }[]>();
    for (const m of members) maps.set(shape(m.record.pins), [...(maps.get(shape(m.record.pins)) ?? []), m]);
    if (maps.size < 2) continue;
    const kinds = [...maps.values()];
    const conflicting = kinds.some((a, i) => kinds.slice(i + 1).some((b) => Object.entries(a[0]!.record.pins).some(([n, name]) => b[0]!.record.pins[n] !== undefined && pinName(b[0]!.record.pins[n]!) !== pinName(name))));
    if (!conflicting) continue;
    const first = members[0]!.record;
    const say = (group: { file: string; record: PinMapRecord }[]) => {
      const r = group[0]!.record;
      const agrees = r.table ? (differences(new Map(Object.entries(r.pins)), r.table).length ? ", not the vendor's table" : ", the vendor's table") : "";
      return `${group.map((g) => `${g.file} ${g.record.ref}`).join(", ")}: ${listed(Object.entries(r.pins).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })))}${agrees}`;
    };
    out.push({
      rule: "pin_map_differs",
      severity: "error",
      parts: members.map((m) => ({ file: m.file, ref: m.record.ref })),
      message: `${first.part} on ${first.package ?? first.footprint ?? "one footprint"} has ${kinds.length} pin maps: ${kinds.map(say).join("; ")}.${first.source ? ` The table is ${first.source}.` : ""}`,
    });
  }
  return out;
}
