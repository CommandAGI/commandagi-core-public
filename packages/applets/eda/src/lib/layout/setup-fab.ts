/**
 * BOARD SETUP'S FABRICATION FORM AS `<fab>` — what Board Setup edits, set on the board as one constraint
 * (docs/formats.md § logistics: the house, its capabilities, the assembly, the test, the compliance and the shipping).
 * The board's own facts (its layers, thickness and copper) stay on the board, so the form never restates them.
 *
 * The house is the first supplier of the fab's `suppliers`; the form edits that offer's name, its quote and its
 * five quantity terms, and keeps whatever else the offer states. A field the form does not show (a carried
 * inspection measurement, an offer's stock) is kept as it was.
 *
 * PURE: a graph in, a new graph out (the write-back writes it as its element).
 */
import type { OpGraph } from "@commandagi/document/graph";
import { constraintOf, readConstraints, setConstraint, type Constraint, type Fab } from "./constraints";

/** One price break of the house's quote, as the table holds it while a person types. */
export interface FabPriceRow {
  quantity?: number;
  unitPrice?: number;
  unitPriceHigh?: number;
}

/** The `<fab>` as the form shows it. An empty string or an absent number is "not stated". */
export interface FabRow {
  /** The fab house: the first offer's name. */
  house?: string;
  /** The offer's quote, its source and the day it was read. */
  currency?: string;
  source?: string;
  date?: string;
  leadTimeDays?: number;
  prices: FabPriceRow[];
  finish?: string;
  mask?: string;
  silk?: string;
  minTrack?: number;
  minSpace?: number;
  minDrill?: number;
  minAnnularRing?: number;
  maxLayers?: number;
  /** The finished thicknesses the house offers (mm), as typed: "0.8, 1.0, 1.6". */
  thicknesses?: string;
  assemblyHouse?: string;
  sides: ("top" | "bottom")[];
  electrical?: string;
  procedure?: string;
  acceptance?: string;
  rohs?: string;
  reach?: string;
  eccn?: string;
  hsCode?: string;
  origin?: string;
  hazmat?: string;
}

export const EMPTY_FAB_ROW: FabRow = Object.freeze({ prices: [], sides: [] }) as FabRow;

/** The fab the board states, or null. */
export function fabOfBoard(graph: OpGraph): Fab | null {
  const fab = readConstraints(graph).find((c): c is Fab => c.constraint === "fab");
  return fab ?? null;
}

const text = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The rows of Board Setup's fabrication form: the board's `<fab>`, or an empty form. */
export function fabRowOf(graph: OpGraph): FabRow {
  const fab = fabOfBoard(graph);
  if (!fab) return { ...EMPTY_FAB_ROW, prices: [], sides: [] };
  const offers = Array.isArray(fab.suppliers) ? fab.suppliers : [];
  const house = (offers[0] ?? {}) as Record<string, unknown>;
  const prices = Array.isArray(house.priceBreaks) ? house.priceBreaks : [];
  const assembly = (fab.assembly ?? {}) as { house?: unknown; sides?: unknown };
  const inspection = (fab.inspection ?? {}) as Record<string, unknown>;
  const compliance = (fab.compliance ?? {}) as Record<string, unknown>;
  const shipping = (fab.shipping ?? {}) as Record<string, unknown>;
  return {
    house: text(house.name),
    currency: text(house.currency),
    source: text(house.source),
    date: text(house.date),
    leadTimeDays: num(house.leadTimeDays),
    prices: prices.map((p) => {
      const row = p as Record<string, unknown>;
      return { quantity: num(row.quantity), unitPrice: num(row.unitPrice), unitPriceHigh: num(row.unitPriceHigh) };
    }),
    finish: text(fab.finish),
    mask: text(fab.mask),
    silk: text(fab.silk),
    minTrack: fab.minTrack,
    minSpace: fab.minSpace,
    minDrill: fab.minDrill,
    minAnnularRing: fab.minAnnularRing,
    maxLayers: fab.maxLayers,
    thicknesses: Array.isArray(fab.thicknesses) ? fab.thicknesses.join(", ") : "",
    assemblyHouse: text(assembly.house),
    sides: Array.isArray(assembly.sides) ? (assembly.sides as ("top" | "bottom")[]) : [],
    electrical: text(inspection.electrical),
    procedure: text(inspection.procedure),
    acceptance: text(inspection.acceptance),
    rohs: text(compliance.rohs),
    reach: text(compliance.reach),
    eccn: text(compliance.eccn),
    hsCode: text(shipping.hsCode),
    origin: text(shipping.origin),
    hazmat: text(shipping.hazmat),
  };
}

/** What a field the form refuses says, in the reader's language. */
export interface FabReasons {
  number: (field: string) => string;
  thicknesses: () => string;
  price: (index: number) => string;
  house: () => string;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const trimmed = (v: string | undefined) => (v ?? "").trim();

/**
 * The board with the form's values as its `<fab>`. A board with no fab and a form with nothing stated stays as it
 * is (no empty element is written); a field the form does not show is kept.
 */
export function withFabRow(graph: OpGraph, row: FabRow, say: FabReasons): OpGraph {
  const before = fabOfBoard(graph);
  const offer = ((Array.isArray(before?.suppliers) ? before?.suppliers[0] : undefined) ?? {}) as Record<string, unknown>;
  const attrs: Record<string, unknown> = {};
  const keep = (target: Record<string, unknown>) => Object.fromEntries(Object.entries(target).filter(([, v]) => v !== undefined));

  // The house's offer: its name and quote, beside the terms the form does not edit (its stock, its URL).
  const house = trimmed(row.house);
  const prices = row.prices.filter((p) => p.quantity !== undefined || p.unitPrice !== undefined || p.unitPriceHigh !== undefined);
  for (const [i, p] of prices.entries()) if (!(finite(p.quantity) && p.quantity > 0 && finite(p.unitPrice) && p.unitPrice >= 0)) throw new Error(say.price(i + 1));
  if (prices.length && !house) throw new Error(say.house());
  const lead = row.leadTimeDays;
  if (lead !== undefined && !(finite(lead) && lead >= 0)) throw new Error(say.number("lead time"));
  const offerFields: Record<string, unknown> = { ...offer };
  if (house) offerFields.name = house;
  for (const k of ["currency", "source", "date"] as const) {
    const v = trimmed(row[k]);
    if (v) offerFields[k] = v;
    else delete offerFields[k];
  }
  if (lead !== undefined) offerFields.leadTimeDays = lead;
  else delete offerFields.leadTimeDays;
  if (prices.length) offerFields.priceBreaks = prices.map((p) => keep({ quantity: p.quantity, unitPrice: p.unitPrice, unitPriceHigh: p.unitPriceHigh }));
  else delete offerFields.priceBreaks;
  const offers = Array.isArray(before?.suppliers) ? [...(before!.suppliers as Record<string, unknown>[])] : [];
  if (house || prices.length) {
    if (offers.length) offers[0] = offerFields;
    else offers.push(offerFields);
  }
  if (offers.length) attrs.suppliers = offers;

  for (const k of ["finish", "mask", "silk"] as const) {
    const v = trimmed(row[k]);
    if (v) attrs[k] = v;
  }
  // A capability is a positive length or layer count the house states; the pricing must not invent one.
  for (const k of ["minTrack", "minSpace", "minDrill", "minAnnularRing"] as const) {
    const v = row[k];
    if (v === undefined) continue;
    if (!(finite(v) && v > 0)) throw new Error(say.number(k));
    attrs[k] = v;
  }
  if (row.maxLayers !== undefined) {
    if (!(Number.isInteger(row.maxLayers) && row.maxLayers >= 1)) throw new Error(say.number("maxLayers"));
    attrs.maxLayers = row.maxLayers;
  }
  const thicknessText = trimmed(row.thicknesses);
  if (thicknessText) {
    const values = thicknessText.split(",").map((x) => x.trim()).filter(Boolean).map(Number);
    if (!values.length || values.some((v) => !(finite(v) && v > 0))) throw new Error(say.thicknesses());
    attrs.thicknesses = values;
  }

  const merge = (field: "assembly" | "inspection" | "compliance" | "shipping"): Record<string, unknown> => {
    const held = before?.[field];
    return held && typeof held === "object" && !Array.isArray(held) ? { ...(held as Record<string, unknown>) } : {};
  };
  const assembly = merge("assembly");
  const assemblyHouse = trimmed(row.assemblyHouse);
  if (assemblyHouse) assembly.house = assemblyHouse;
  else delete assembly.house;
  if (row.sides.length) assembly.sides = ["top", "bottom"].filter((s) => row.sides.includes(s as "top" | "bottom"));
  else delete assembly.sides;
  if (Object.keys(assembly).length) attrs.assembly = assembly;

  const inspection = merge("inspection");
  for (const k of ["electrical", "procedure", "acceptance"] as const) {
    const v = trimmed(row[k]);
    if (v) inspection[k] = v;
    else delete inspection[k];
  }
  if (Object.keys(inspection).length) attrs.inspection = inspection;

  const compliance = merge("compliance");
  for (const k of ["rohs", "reach", "eccn"] as const) {
    const v = trimmed(row[k]);
    if (v) compliance[k] = v;
    else delete compliance[k];
  }
  if (Object.keys(compliance).length) attrs.compliance = compliance;

  const shipping = merge("shipping");
  for (const k of ["hsCode", "origin", "hazmat"] as const) {
    const v = trimmed(row[k]);
    if (v) shipping[k] = v;
    else delete shipping[k];
  }
  if (Object.keys(shipping).length) attrs.shipping = shipping;

  if (!before && !Object.keys(attrs).length) return graph;
  return setConstraint(graph, constraintOf("fab", undefined, attrs) as Constraint);
}
