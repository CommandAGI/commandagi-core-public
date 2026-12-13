/** The logistics of a design (docs/formats.md § logistics): types for logistics.js. */

export type LogisticsKind = "sourcing" | "process" | "assembly" | "inspection" | "compliance" | "shipping" | "lifecycle" | "chemicals" | "cost";
export const LOGISTICS_KINDS: LogisticsKind[];
export const DEVICE_PROCESS: Record<string, "print" | "mill" | "laser" | "sheet">;
export const DFM_KIND: Record<string, string>;
export const FACET_FIELDS: Record<"lifecycle" | "compliance" | "shipping", Record<string, string>>;
export const LOGISTICS_PROPERTIES: Record<"datasheet" | "alternates" | "need", string>;

export interface PriceBreakLike {
  /** Absent: a single price, read without the quantity it holds at (the offer's one break). */
  quantity?: number;
  unitPrice: number;
  /** The high end of an estimate range; `unitPrice` is then its low end. */
  unitPriceHigh?: number;
}
export interface OfferLike {
  name: string;
  sku?: string;
  url?: string;
  currency?: string;
  priceBreaks?: PriceBreakLike[];
  moq?: number;
  orderMultiple?: number;
  /** What one unit sold holds, in the part's unit (a 1 kg spool of a part in g: 1000); the quantity terms count these units. */
  pack?: number;
  leadTimeDays?: number;
  /** The high end of a lead-time range. */
  leadTimeDaysHigh?: number;
  /** Units held now: the roll-up fills at most this many from the offer. Absent: not limited. */
  stock?: number;
  /** How many can still be bought now (JLC's "can pre-order now"; may be negative): the fill takes at most this many. */
  preorder?: number;
  /** The stock it shares with the part's other offers that name it: a pool fills at most its largest stated stock. */
  pool?: string;
  /** Stock on its way to the supplier: a plan counts a lot due by the day the order is placed. */
  incoming?: { quantity: number; date: string }[];
  kind?: OfferKind;
  /** Absent: firm for stock and a quote, an indication for a listing and a broker lot. */
  confidence?: "firm" | "indication";
  samplesDays?: number;
  tooling?: number | "unknown";
  /** The `<service id>` it is bought through: of its `via` supplier's file, else of its own. */
  service?: string;
  /** The supplier file it is bought through (DigiKey's part by JLCPCB's global sourcing): it ships on that route. */
  via?: string;
  source?: string;
  date?: string;
  /** The day a term was read when it is not `date`. */
  dates?: Record<string, string>;
  /** The supplier's file, by the design's folder. */
  supplier?: string;
  /** Set by `lineOffers`: the MPN of the alternate this offer sells, and false when that alternate is not approved. */
  alternate?: string;
  approved?: false;
}
export type OfferKind = "stock" | "quote" | "listing" | "broker";
export type SourcingStrategy = "single" | "fill" | "split" | "dual";
export const OFFER_KINDS: OfferKind[];
export const SOURCING_STRATEGIES: SourcingStrategy[];
/** One offer a line is filled from, at one quantity. */
export interface SourcingUse {
  offer: string;
  sku?: string;
  supplierRef?: string;
  kind: OfferKind;
  alternate?: string;
  /** Units it fills (the part's unit), and units ordered (the offer's: its MOQ and multiple, whole packs). */
  qty: number;
  ordered: number;
  /** What one unit ordered holds, in the part's unit, when the offer states it. */
  pack?: number;
  currency: string | null;
  unitPrice: number | null;
  /** The order's cost from this offer, its tooling included; null when it states no price at what is ordered. */
  extended: number | null;
  extendedHigh: number | null;
  /** Samples, then production at the high end of a range. */
  leadTimeDays: number | null;
  tooling?: number | "unknown";
  service?: string;
  via?: string;
  pool?: string;
}
/** An offer not used that could fill some of a short line. */
export interface SourcingNext {
  offer: string;
  sku?: string;
  kind: OfferKind;
  confidence: "firm" | "indication";
  fills: number;
  currency?: string;
  unitPrice: number | null;
  unitPriceHigh?: number;
  leadTimeDays: number | null;
  alternate?: string;
  approved?: false;
  supplierRef?: string;
  via?: string;
}
export interface LineSourcing {
  need: number;
  covered: number;
  short: number;
  uses: SourcingUse[];
  next?: SourcingNext[];
}
export function confidenceOf(offer: OfferLike): "firm" | "indication";
export function offerLeadDays(offer: OfferLike): number | null;
export function lineOffers(data: Record<string, any> | undefined): OfferLike[];
/** What one order needs past qty × N: spares, then attrition, then a multiple (docs/formats.md § logistics, the need). */
export interface PartNeed {
  spares?: number;
  attrition?: number;
  attritionMin?: number;
  multiple?: number;
}
export function needAt(qty: number, rule: PartNeed | undefined | null, N: number, unit?: string | null): number;

export function sourceLine(
  offers: OfferLike[],
  need: number,
  /** `on`: the day each offer's order is placed (stock incoming by then counts); none in a design's own roll-up. */
  opts?: { strategy?: SourcingStrategy; uses?: { offer: string; mpn?: string; qty?: number; share?: number }[] | null; on?: string | null | ((offer: OfferLike) => string | null) },
): { need: number; covered: number; short: number; uses: SourcingUse[]; next: SourcingNext[]; problems: { rule: string; message: string }[] };
export function shortWords(line: { name: string; partNumber?: string }, at: LineSourcing, quantity: number): string;
export function addDays(date: string, days: number): string;
/** A date moved by business days (Monday to Friday). */
export function addBusinessDays(date: string, days: number): string;

/** How a rod's end is held (the 3D document's `RodHold`) and what holds it: a body or a port, by id. */
export interface RodHoldLine {
  kind: string;
  on: string;
}
/** A rod as the bill of materials lists it (docs/formats.md § logistics, rods): `qty` of its line counts its strands. */
export interface RodLine {
  /** The rods-table row or grade it is made of; absent when it states none. */
  material?: string;
  /** One strand's length, mm; absent where the document does not state it (a rod of a strands file). */
  length?: number;
  strands: number;
  /** An end that is held; an end that is free is absent. */
  from?: RodHoldLine;
  to?: RodHoldLine;
}

export interface LogisticsLine {
  id: string;
  name: string;
  partNumber?: string;
  qty: number;
  /** What `qty` counts: parts (`each`, the default) or a measure (g, kg, m, mm, ml). */
  unit?: QuantityUnit;
  kind: "body" | "piece" | "item" | "part" | "board" | "stock" | "rod";
  made: boolean | null;
  sub?: boolean;
  ref?: string;
  /** A rod's material, length and holds (kind `rod`). */
  rod?: RodLine;
  data: Record<string, any>;
}

export interface LogisticsFinding {
  line: string | null;
  rule: string;
  severity: "error" | "warning";
  message: string;
  data: Record<string, unknown> & { facet: LogisticsKind };
}

export interface RollUpRow {
  quantity: number;
  /** null when the row holds more than one currency: then the buckets are null and `byCurrency` gives the totals. */
  currency: string | null;
  parts: number | null;
  process: number | null;
  assembly: number | null;
  inspection: number | null;
  total: number | null;
  byCurrency?: Record<string, number>;
  /** `byCurrency` with every estimate range at its high end, when a line states a range (more than one currency). */
  byCurrencyHigh?: Record<string, number>;
  /** The total with every estimate range at its high end, when a line states a range (one currency). */
  totalHigh?: number;
  unpriced: string[];
  /** Lines its firm offers do not cover at this quantity (present when any): their `sourcing` says by how much. */
  short?: string[];
}
/** One line of a roll-up; a sub-design's line keeps that design's own lines, priced at `qty ×` this design's quantities. */
export interface RollUpLine {
  id: string;
  name: string;
  partNumber?: string;
  qty: number;
  /** What `qty` counts, when it is a measure (g, kg, m, mm, ml). */
  unit?: QuantityUnit;
  make: boolean;
  process?: string;
  ref?: string;
  mpn?: string;
  manufacturer?: string;
  /** A rod's material, length and holds. */
  rod?: RodLine;
  supplier?: string;
  sku?: string;
  /** The supplier file the chosen offer names, by the design's folder (a logistics plan routes the line by it). */
  supplierRef?: string;
  leadTimeDays: number | null;
  currency?: string;
  unitPrice?: Record<string, number>;
  /** What the line adds to one product at each quantity (its order over the quantity), unrounded by the unit price. */
  extended?: Record<string, number>;
  unitPriceHigh?: Record<string, number>;
  /** The chosen offer's `<service>`, when it names one. */
  service?: string;
  /** The supplier file the chosen offer is bought through, when it names one. */
  via?: string;
  /** The part's need rule, when it states one: the need at N is `needAt(qty, need, N)`. */
  need?: PartNeed;
  /** How the line is filled at each quantity, when it is split, short, from an alternate or with tooling. */
  sourcing?: Record<string, LineSourcing>;
  /** Its offers and its alternates' (`lineOffers`), when it has more than one or one has stock on its way: what a plan fills from. */
  offers?: OfferLike[];
  rollup?: { lines: RollUpLine[] };
}
export interface RollUp {
  lines: RollUpLine[];
  quantities: RollUpRow[];
  criticalPath: { leadTimeDays: number | null; line: string | null; unknown: string[]; path?: string[] };
  /** Lines that are another design (`<item ref>`) or that a process flow makes (`flow`), priced by `completeRollUp`. */
  pending?: { id: string; name: string; qty: number; ref?: string; flow?: boolean; leadTimeDays?: number }[];
}

export interface FabDesign {
  layers?: number;
  thickness?: number;
  widths?: { what: string; mm: number }[];
  spaces?: { what: string; mm: number }[];
  drills?: { what: string; mm: number }[];
  rings?: { what: string; mm: number }[];
}

export function logisticsArgumentOf(name: string): string | null;
export function logisticsFields(data: Record<string, any>): [string, string][];
export function logisticsOfFields(fields: Map<string, string> | Record<string, string>): { data: Record<string, any>; rest: Record<string, string> };
export { orderedQuantity, unitPriceAt, QUANTITY_UNITS, measured, amountOf, packWords, type QuantityUnit } from "./offer-quantity.js";
import type { QuantityUnit } from "./offer-quantity.js";
export function quoteOffer(offer: OfferLike, required: number): { ordered: number; unitPrice: number; extended: number; extendedHigh: number; currency: string; supplier: string } | null;
export function logisticsFindings(
  kind: string,
  ctx?: {
    options?: Record<string, any>;
    lines?: LogisticsLine[];
    steps?: { id: string; parts?: string[]; fasteners?: string[]; by?: string; minutes?: number }[];
    stacks?: { id: string; torque?: number }[];
    selects?: (selector: string, line: LogisticsLine) => boolean;
    devices?: Record<string, any>;
    dfm?: (line: LogisticsLine, process: string) => boolean;
    fab?: (Record<string, any> & { design?: FabDesign; hasParts?: boolean }) | null;
    /** The product as sold (`<product>`). */
    products?: { id: string; name: string; partNumber?: string; compliance?: Record<string, any>; shipping?: Record<string, any> }[];
    rollup?: RollUp | null;
    today?: string;
  },
): LogisticsFinding[];
export function costFindings(rollup: RollUp, options?: Record<string, any>): LogisticsFinding[];
export function completeRollUp(rollup: RollUp, subs: Record<string, RollUp>): RollUp;
/** A finding of a design's report (3d-core's `Finding`, structurally: this module has no DOM and no kernel). */
export interface DesignFinding {
  check: string;
  kind?: string;
  rule: string;
  severity: string;
  message: string;
  data?: Record<string, unknown>;
  body?: { id: string; name?: string; partNumber?: string } | null;
  suppressedBy?: string;
  permittedBy?: string;
  coveredSeverity?: string;
  local?: number[];
}
export interface DesignCheckOutcome {
  id: string;
  kind?: string;
  status: "passed" | "failed" | "warned" | "skipped";
  findings?: number;
  reason?: string;
  limits?: unknown[];
  data?: unknown;
}
/** A design's report, as the checks tell it (3d-core's `CheckReport`, structurally). */
export interface DesignReport {
  logistics?: RollUp & { cost?: { check: string; options: Record<string, unknown> } };
  findings: DesignFinding[];
  checks: DesignCheckOutcome[];
  errors: number;
  warnings: number;
  suppressed: number;
  problems: number;
  designs?: Record<string, unknown>[];
}
/**
 * A design's report with its pending lines priced: the roll-up completed, the cost check judged again, the checks'
 * statuses and counts told again. `problems` starts from the caller's; `designs` is what the caller read of them.
 */
export function withSubDesigns<T extends DesignReport>(
  report: T,
  subs: Record<string, RollUp>,
  problems?: number,
  designs?: Record<string, unknown>[] | null,
): { report: T; problems: number };
export function fabFindings(fab: Record<string, any> & { design?: FabDesign }, board: LogisticsLine): LogisticsFinding[];
export function rollUp(lines: LogisticsLine[], opts?: { quantities?: number[]; steps?: { minutes?: number; ratePerHour?: number; currency?: string }[]; fab?: Record<string, any> | null }): RollUp;
export function partNumberCollisions(lines: LogisticsLine[]): [string, LogisticsLine, LogisticsLine, string[]][];
export function mergeLines(lines: LogisticsLine[]): LogisticsLine[];
export function stockLines(lines: LogisticsLine[]): LogisticsLine[];

/** One line of a BOM table: the roll-up's line at one quantity, with its extended price and its part keys. */
export interface BomTableLine {
  id: string;
  name: string;
  partNumber?: string;
  mpn?: string;
  manufacturer?: string;
  qty: number;
  unit?: QuantityUnit;
  make: boolean;
  process?: string;
  supplier?: string;
  sku?: string;
  ref?: string;
  /** A rod's material, length and holds (the line is a rod). */
  rod?: RodLine;
  currency: string | null;
  unitPrice: number | null;
  unitPriceHigh: number | null;
  extended: number | null;
  leadTimeDays: number | null;
  /** Units for the quantity (`needAt`: qty × N, with the part's spares, attrition and multiple), what the offers cover, what is short; the offers used and what would fill the rest. */
  need: number;
  covered: number | null;
  short: number;
  /** `via`: the supplier file an offer is bought through. */
  /** `ordered` (whole packs, each `pack` of the part's unit) where what is bought is not what is used. */
  uses: { offer: string; qty: number; kind: OfferKind; alternate?: string; via?: string; ordered?: number; pack?: number }[];
  next: SourcingNext[];
  keys: string[];
}
export interface BomTable {
  quantity: number;
  quantities: number[];
  lines: BomTableLine[];
  /** The lines' extended prices summed, by currency. */
  extended: Record<string, number>;
  /** The roll-up's own row at that quantity (its total counts process, assembly and inspection too). */
  row: RollUpRow | null;
  /** The lines short at that quantity. */
  short: string[];
  pending: NonNullable<RollUp["pending"]>;
}
export function bomTable(rollup: RollUp | null | undefined, quantity?: number): BomTable;
export interface PlaceLike {
  name: string;
  lat: number;
  lon: number;
  country?: string;
  /** The postal code a carrier rates by. */
  postal?: string;
  address?: string;
}
export interface PlanPlace extends PlaceLike {
  id: string;
  roles: ("source" | "via" | "builder")[];
  routes: string[];
}
export interface PlanLeg {
  id: string;
  route: string;
  from: string;
  to: string;
  carrier: string;
  service?: string;
  transitDays?: number;
  cost?: number;
  currency?: string;
  /** "quote this": cheapest, fastest, a carrier, or a carrier and its service code; with the parcel it ships. */
  quote?: string;
  kg?: number;
  mm?: [number, number, number];
  lines: string[];
}
export interface PlanRoute {
  id: string;
  /** The supplier file's drive path. */
  supplier: string;
  name: string;
  lines: string[];
  /** What each line's offers from this supplier fill: a split line rides more than one route. */
  qty: Record<string, number>;
  keys: string[];
  places: string[];
  legs: string[];
  transitDays: number;
  leadTimeDays: number | null;
  arrivalDays?: number | null;
  cost: Record<string, number>;
}
export interface PlanProblem {
  rule: string;
  message: string;
  route?: string;
  lines?: string[];
}
export interface LogisticsPlanDoc {
  name?: string;
  quantity?: number;
  /** YYYY-MM-DD: the day every part must be at the builder. */
  build?: string;
  sources?: { part: string; strategy?: SourcingStrategy; uses: { offer: string; mpn?: string; qty?: number; share?: number }[]; ahead?: { qty: number; for: string; note?: string } }[];
  /** Stock this order holds: bought ahead by an earlier plan (`from`), or stated (`part`, `qty`); `arrives` YYYY-MM-DD. */
  stocks?: { part?: string; qty?: number; from?: string; arrives?: string; note?: string }[];
  boms: { ref: string; qty?: number }[];
  builder?: PlaceLike;
  routes: { supplier: string; legs: { carrier: string; service?: string; transitDays?: number; cost?: number; currency?: string; quote?: string; kg?: number; mm?: [number, number, number]; to?: PlaceLike }[] }[];
}
export interface SupplierDocLike {
  name: string;
  url?: string;
  leadTimeDays?: number;
  location?: PlaceLike;
  ships?: { carrier: string; service?: string; transitDays?: number }[];
  contacts?: { name?: string; role?: string; email?: string; phone?: string }[];
  services?: { id: string; name?: string; reviewDays?: number; reviewDaysHigh?: number; leadTimeDays?: number; leadTimeDaysHigh?: number; businessDays?: boolean; note?: string; fees?: { amount: number; currency: string; per: "order" | "line" | "unit"; each?: number; note?: string }[] }[];
}
/** One order of a plan: one offer of one line, with its days and the day it must be placed by. */
export interface PlanOrder {
  line: string;
  name: string;
  offer: string;
  alternate?: string;
  supplier: string;
  /** The supplier it is bought through, by name, when that is not its own. */
  via?: string;
  qty: number;
  unit?: QuantityUnit;
  /** Whole packs bought, where they are not what is used. */
  ordered?: number;
  pack?: number;
  leadTimeDays: number | null;
  /** The service's review and buying days on the calendar (business days span weekends). */
  serviceDays: number;
  transitDays: number | null;
  /** Lead, service and transit: days before the build; null when one is not known. */
  days: number | null;
  orderBy?: string | null;
  late?: boolean;
  keys: string[];
}
export interface LogisticsPlan {
  quantity: number;
  build: string | null;
  builder: PlaceLike | null;
  places: PlanPlace[];
  legs: PlanLeg[];
  routes: PlanRoute[];
  /** The order's goods, shipping and landed cost, by currency. */
  goods: Record<string, number>;
  shipping: Record<string, number>;
  /** The fees of the services the offers are bought through. */
  services: Record<string, number>;
  serviceRows: { supplier: string; name: string; service: string; title?: string; lines: string[]; units: number; fees: Record<string, number> }[];
  landed: Record<string, number>;
  perProduct: Record<string, number>;
  /** Days from order to the last route's arrival at the builder, when every lead and transit time is stated. */
  arrivalDays: number | null;
  /** Each order, the one to place first first. */
  orders: PlanOrder[];
  criticalPath: { line: string | null; offer: string | null; days: number | null; orderBy?: string | null; unknown: string[] };
  short: { line: string; name: string; need: number; covered: number; short: number; next: SourcingNext[] }[];
  /** Units bought past a line's need for a later plan (`for`, its drive path), and how many of them can be filled. */
  ahead: { line: string; name: string; part: string; qty: number; covered: number; for: string }[];
  /** Stock on hand and the line each fills (`used` of `qty`). */
  stock: { part: string; qty: number; from?: string; arrives?: string; note?: string; line: string | null; used: number }[];
  lines: {
    id: string; keys: string[]; name: string; supplier: string | null; supplierName: string | null; leadTimeDays: number | null; qty: number; unit?: QuantityUnit;
    need: number; covered: number; short: number; next: SourcingNext[];
    uses: { offer: string; sku?: string; kind: OfferKind; alternate?: string; supplier: string | null; via?: string; qty: number; ordered?: number; pack?: number; leadTimeDays: number | null; service?: string }[];
    /** Units of the need stock on hand fills. */
    /** In a plan of several designs, the designs' lines this one part's line holds (one line a part for the order). */
    of?: string[];
    onHand?: number;
    /** Units bought past the need, for a later plan. */
    ahead?: number;
  }[];
  /** Lines whose supplier no route of the plan names. */
  unrouted: string[];
  /** Bought lines whose chosen offer names no supplier file. */
  unsourced: string[];
  problems: PlanProblem[];
}
export function joinRef(dir: string, ref: string): string;
/** The files a plan reads beside itself, by drive path: supplier files (its routes' and its offers') and earlier plans. */
export function planReads(plan: LogisticsPlanDoc | null | undefined, planPath?: string, boms?: { path: string; rollup?: RollUp | null }[]): { suppliers: string[]; plans: string[] };
export function logisticsPlan(input: {
  plan: LogisticsPlanDoc | null | undefined;
  planPath?: string;
  suppliers?: Record<string, SupplierDocLike>;
  /** The earlier plans `<stock from>` names, by drive path. */
  plans?: Record<string, LogisticsPlanDoc>;
  boms?: { path: string; qty?: number; rollup?: RollUp | null; error?: string }[];
  /** YYYY-MM-DD: an order whose order-by day is before it is late. */
  today?: string;
}): LogisticsPlan;
/** The shipment a leg with `quote` asks the shipping interface to rate, or what the plan does not say for it. */
export function legShipment(plan: LogisticsPlan, legId: string): { shipment: { from: { country: string; postal: string; name: string }; to: { country: string; postal: string; name: string }; parcels: { kg: number; mm: [number, number, number] }[]; want: string } } | { refused: string };
