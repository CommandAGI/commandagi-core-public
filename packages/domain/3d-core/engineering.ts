/**
 * ENGINEERING DATA OF A PART: what it is made of, how it is made, where it is bought and what it costs.
 *
 * A body's `material` ({@link import("./materials").MaterialDef}) is how it LOOKS: a colour, a metalness and a
 * roughness. This is what it IS. The two are separate fields of {@link import("./materials").BodyMeta} because one
 * grade has many finishes and one colour fits many grades.
 *
 * The engineering material is a designation ("6061-T6"), never a number: its density, modulus and strength are a row
 * of a materials table (`materials/<name>.csv` along the document's search path, the shipped one last,
 * `cloud://home/user-commandagi/global/materials/engineering.csv`; docs/formats.md § engineering data). Each row names its source. A mass
 * is volume × that density, and the answer names the row it used. A body with no engineering material has no mass:
 * nothing here guesses a density from a colour.
 *
 * Pure: no kernel, no DOM. The volume comes from an observation ({@link import("./observation").DocumentObservation}).
 */
import { tensionCell, type FabricColumns } from "./fabric";
import type { RodColumns } from "./rod";
import type { BodyMeta } from "./materials";
import type { BodyObservation, DocumentObservation } from "./observation";
import { standardDesignation, type MechanicalStandardPartIdentity } from "./standard-parts";
import type { ExternalPartRef, ThreeDDocument, Vec3 } from "./types";
import type { EngineeringMaterial } from "./standards-data";
import { MATERIALS } from "./materials-data";
import { fastenerSpec, fastenerSpecs } from "./fasteners";
import { bodyName, namesBody, selectorPattern } from "./body-names";

export type { EngineeringMaterial } from "./standards-data";

/** How a part is made. */
export type ManufacturingProcess =
  | "cnc-milling"
  | "cnc-turning"
  | "laser-cutting"
  | "waterjet-cutting"
  | "sheet-metal-bending"
  | "extrusion"
  | "casting"
  | "injection-moulding"
  | "fdm-printing"
  | "sla-printing"
  | "sls-printing"
  /** HP Multi Jet Fusion: a powder-bed process of its own (a fusing agent and a heat pass, not a laser), in PA12 or PA11. */
  | "mjf-printing"
  | "welding"
  | "grinding"
  /** Flame-working, blowing or fusing glass and quartz. */
  | "glass-working"
  /** Cutting stock (an extrusion, a bar, a tube) to length with a saw. */
  | "saw-cutting"
  | "manual"
  | "purchased"
  /** A process no other value names: `processName` says which, in words. */
  | "other"
  /** Neither made nor bought: the body stands for parts the design states elsewhere (a fit proxy, a fixture, a context
   *  model). The bill of materials and the logistics checks leave it out, as KiCad's "exclude from BOM" does. */
  | "reference";

/** The unit price from a quantity up (`@commandagi/core` quantity-terms' PriceBreak). */
export interface PriceBreak {
  /**
   * The order quantity this price holds from. Absent: a single price, read without the quantity it holds at (the
   * offer's one break): it holds at any quantity. @integer @minimum 1
   */
  quantity?: number;
  /** The price of one unit; with `unitPriceHigh`, the low end of an estimate. @minimum 0 */
  unitPrice: number;
  /** The high end of an estimate range ("74–189 k"): the roll-up gives both ends, and a target is judged on this one. @minimum 0 */
  unitPriceHigh?: number;
}

/**
 * WHO SELLS A PART, AND ON WHAT TERMS: one supplier's offer (docs/formats.md § logistics). The quantity terms (`stock`,
 * `moq`, `orderMultiple`, `leadTimeDays`, `priceBreaks`) are the ones a component catalog's offer states. A price or a
 * stock says where and when it was read (`source`, `date`).
 */
export interface SupplierOffer {
  /** The supplier: a distributor, a shop, a fab house ("LCSC", "DigiKey", "JLCPCB"). @pattern \S */
  name: string;
  /** The supplier's own number for the part (its SKU). */
  sku?: string;
  /** The page that sells it. */
  url?: string;
  /** ISO 4217 currency code of the prices. @pattern ^[A-Z]{3}$ */
  currency?: string;
  /** The unit price from each quantity up; below the smallest there is no price. */
  priceBreaks?: PriceBreak[];
  /** The smallest order. @integer @minimum 1 */
  moq?: number;
  /** An order is a multiple of this (a reel, a tray). @integer @minimum 1 */
  orderMultiple?: number;
  /**
   * What one unit sold holds, in the part's unit: a 1 kg spool of a part stated in grams is 1000, a 2 m strip of one
   * in metres is 2, a bag of 100 screws is 100. The offer's price breaks, `moq`, `orderMultiple`, `stock`, `preorder`
   * and `incoming` count these units; the part's quantity and need count its own, and an order buys whole packs.
   * Absent: 1. @exclusiveMinimum 0
   */
  pack?: number;
  /** Days from order to shipment (a factory run: from the samples' approval). @minimum 0 */
  leadTimeDays?: number;
  /** The high end of a lead-time range ("9–20 days"): the order-by dates are reckoned on it. @minimum 0 */
  leadTimeDaysHigh?: number;
  /**
   * Units the supplier holds now. The roll-up fills at most this many from the offer, and the rest of the line from
   * the next offer (or names it short). Absent: the offer is not limited by stock. @integer @minimum 0
   */
  stock?: number;
  /**
   * How many can still be bought now, when that is not the stock: JLCPCB's "can pre-order now" (`canPresaleNumber`),
   * negative when more is promised to other buyers than is held. The roll-up fills at most this many (none at 0 or
   * less). @integer
   */
  preorder?: number;
  /**
   * The stock the offer draws on, when another offer of the part draws on the same: JLCPCB's parts library and LCSC
   * sell from one warehouse (`pool: "LCSC warehouse"` on both). The roll-up fills from a pool at most the largest stock
   * any of its offers states, never their sum.
   */
  pool?: string;
  /**
   * Stock on its way to the supplier ("3,000 due 2026-11-05"): a logistics plan counts a lot due by the day the order
   * must be placed. A design's own roll-up has no such day and counts none.
   */
  incoming?: IncomingLot[];
  /**
   * What the offer is: "stock" (a catalog's stock and price, the default), "quote" (a price a supplier gave for this
   * order: a factory run, a back-order), "listing" (a price shown on a marketplace page) or "broker" (a broker's
   * listed lot).
   */
  kind?: "stock" | "quote" | "listing" | "broker";
  /**
   * Whether a person can buy at it: "firm" (the default for stock and a quote) or "indication" (the default for a
   * listing and a broker lot). The roll-up fills and prices a line from firm offers only; an indication is named as
   * what could fill a shortage, never as a price. A broker lot its broker confirmed is "firm".
   */
  confidence?: "firm" | "indication";
  /** A factory run: days from order to approved samples, before `leadTimeDays` of production. @minimum 0 */
  samplesDays?: number;
  /** A factory run's one-time cost (tooling, NRE) in `currency`, added once to the order; "unknown": not quoted yet. */
  tooling?: number | "unknown";
  /**
   * The `<service id>` the part is bought through (JLCPCB's "pre-order", "global-sourcing", "consignment"), of the
   * `via` supplier's file when the offer names one, else of its own: a logistics plan adds its days and fees.
   */
  service?: string;
  /**
   * The supplier file the part is bought through, when that is not its own supplier: DigiKey's offer (its `supplier`,
   * price, stock and lead) bought by JLCPCB's global sourcing (`via: "suppliers/jlcpcb.supplier.tsx"`, `service:
   * "global-sourcing"`). The lead is the offer's plus the service's days, the price the offer's plus the service's
   * fees, and the part ships on the `via` supplier's route (with the boards).
   */
  via?: string;
  /** Where the terms were read: a page, a quote, or "estimate" with its basis. */
  source?: string;
  /** The day the terms were read, YYYY-MM-DD. @pattern ^\d{4}-\d{2}-\d{2}$ */
  date?: string;
  /** The day a term was read when it is not `date`: the stock on one day, the price breaks on another. */
  dates?: OfferDates;
  /**
   * The supplier's file (`suppliers/jlcpcb.supplier.tsx`), by this document's folder: where it ships from, its carriers
   * and contacts. A logistics plan (`<name>.logistics.tsx`) routes the lines whose chosen offer names it.
   */
  supplier?: string;
}

/** A lot on its way to a supplier. */
export interface IncomingLot {
  /** @integer @minimum 1 */
  quantity: number;
  /** The day the supplier expects it, YYYY-MM-DD. @pattern ^\d{4}-\d{2}-\d{2}$ */
  date: string;
}

/** The day each term of an offer was read, where it is not the offer's `date` (each YYYY-MM-DD). */
export interface OfferDates {
  /** @pattern ^\d{4}-\d{2}-\d{2}$ */
  stock?: string;
  /** @pattern ^\d{4}-\d{2}-\d{2}$ */
  preorder?: string;
  /** @pattern ^\d{4}-\d{2}-\d{2}$ */
  priceBreaks?: string;
  /** @pattern ^\d{4}-\d{2}-\d{2}$ */
  leadTimeDays?: string;
  /** @pattern ^\d{4}-\d{2}-\d{2}$ */
  incoming?: string;
}

/**
 * WHAT ONE ORDER NEEDS OF A PART BEYOND `qty × N` (docs/formats.md § logistics, the need): true of the part whatever
 * the order, so the design states it. need(N) = (qty × N + spares) plus attrition, rounded up to `multiple`. A count
 * loses whole parts (its attrition rounds up to one); a measure (a unit other than `each`, or a share) loses its share.
 */
export interface PartNeed {
  /** A fixed amount per order, in the part's unit: a second set of boards made at any quantity, a setup's first parts. @minimum 0 */
  spares?: number;
  /** A rate of what is fitted that is lost at assembly (tape-and-reel loss), on qty × N + spares. @minimum 0 @maximum 0.99 */
  attrition?: number;
  /** At least this much extra for attrition, in the part's unit. @minimum 0 */
  attritionMin?: number;
  /** The order rounds up to a multiple of this: the boards a panel holds, the parts on that many boards. @exclusiveMinimum 0 */
  multiple?: number;
}

/**
 * A SECOND SOURCE WITH ANOTHER MPN: another maker's part that may be fitted in place of this one, what differs (as a
 * person states it: nothing infers it), whether it is approved, and who sells it.
 */
export interface Alternate {
  /** @pattern \S */
  manufacturer: string;
  /** @pattern \S */
  mpn: string;
  note?: string;
  /** false: a candidate still being qualified; it is named, never filled from. Absent: approved. */
  approved?: boolean;
  /** What differs from this part, one statement each ("rated stroke 1.5 mm, not 2.0 mm"); [] states a drop-in. */
  differences?: string[];
  datasheet?: string;
  /** Who sells the alternate, on what terms: a logistics plan may fill the line from them (`<use mpn offer>`). */
  suppliers?: SupplierOffer[];
}

/** HOW AND WHERE A MADE PART IS MADE: the device or the shop, the process parameters, the time and its rate. */
export interface MakeSpec {
  /** The device definition that makes it: a path relative to the document, or an address. */
  device?: string;
  /** The shop that makes it, when it is not one of the fleet's devices. */
  shop?: string;
  /**
   * The process flow that makes it (`stage1.flow.tsx`, by its path from this document): its steps, tools and minutes
   * are the part's process and its cost, counted once, so the part states no cycle time of its own.
   */
  flow?: string;
  /** The process parameters (layer height, walls, infill, feed, stepdown …), by name. */
  parameters?: Record<string, number | string | boolean>;
  /** The time to set up one batch. @unit min @minimum 0 */
  setupMinutes?: number;
  /** The time to make one part. @unit min @exclusiveMinimum 0 */
  cycleMinutes?: number;
  /** What an hour of the device or the shop costs; with `ratePerHourHigh`, the low end of an estimate. @minimum 0 */
  ratePerHour?: number;
  /**
   * The high end of an estimate of the rate (a lump built in house, not quoted yet): the roll-up's `totalHigh` and a
   * cost budget judge it. Not under `ratePerHour`. @minimum 0
   */
  ratePerHourHigh?: number;
  /** ISO 4217 currency code of the rate. @pattern ^[A-Z]{3}$ */
  currency?: string;
  /** Days from order to a made part. @minimum 0 */
  leadTimeDays?: number;
  /**
   * A machined part's setups: the spindle axis of each, in the part's frame, in the order they are cut ([0, 0, 1] cuts
   * from above, [0, 0, -1] after a flip). The mill check judges each face from the first setup that reaches it.
   */
  setups?: [number, number, number][];
  /**
   * The stock it is made from, bought by its own offer (a filament spool, a plate of 6061): a line of the roll-up of
   * its own. Without it, the material is in the rate.
   */
  stock?: StockMaterial;
}

/** THE STOCK A MADE PART USES, AS ITS SUPPLIER SELLS IT: `make.stock`. */
export interface StockMaterial {
  /** What is bought ("PETG filament, 1 kg spool", "6061-T6 plate 300 x 300 x 10"). @pattern \S */
  name: string;
  /** Its number in the owner's numbering: parts that use one stock share its line. */
  partNumber?: string;
  /**
   * How much one part uses, in `unit` (88 g of filament), or with no unit the share of one unit as sold (0.088 of a
   * spool). The part's `need` holds for it too. An offer's `pack` says what one unit as sold holds, and an order buys
   * whole ones. @exclusiveMinimum 0
   */
  perPart: number;
  /** The unit of `perPart` and of the offers' `pack`. @default "each" */
  unit?: QuantityUnit;
  /** Who sells it, on what terms. */
  suppliers?: SupplierOffer[];
}

/** A dimension to inspect, with its tolerance. */
export interface CriticalDimension {
  /** @pattern \S */
  name: string;
  nominal: number;
  /** The upper tolerance (added to nominal). @minimum 0 */
  plus: number;
  /** The lower tolerance (taken from nominal). @minimum 0 */
  minus: number;
  /** The unit of nominal, plus and minus: a length in mm, µm (`um`) or nm (a film's thickness), or an angle. @default "mm" */
  unit?: "mm" | "um" | "nm" | "deg";
  /** How it is measured: "caliper", "CMM", "go/no-go gauge". */
  method?: string;
}

/** HOW A PART IS INSPECTED OR TESTED, AND WHEN IT IS ACCEPTED. */
export interface Inspection {
  dimensions?: CriticalDimension[];
  /** The procedure, or the path of the file that holds it. */
  procedure?: string;
  /** What passes. */
  acceptance?: string;
  /** How many are inspected: "every part", "AQL 1.0 level II". */
  sampling?: string;
  /** A board's electrical test. */
  electrical?: "flying-probe" | "fixture" | "none";
  /** The time to inspect one part. @unit min @minimum 0 */
  minutes?: number;
  /** @minimum 0 */
  ratePerHour?: number;
  /** @pattern ^[A-Z]{3}$ */
  currency?: string;
}

/** WHAT A PART COMPLIES WITH. */
export interface Compliance {
  /** "unknown": not known yet, and stated so (a warning, never a pass), rather than left out (an error) or invented. */
  rohs?: "compliant" | "exempt" | "non-compliant" | "unknown";
  /** The RoHS annex III exemption it relies on ("7(c)-I"). */
  rohsExemption?: string;
  /** "unknown" as for `rohs`. */
  reach?: "compliant" | "svhc" | "non-compliant" | "unknown";
  /** "reported": the maker's conflict minerals report names the smelters. */
  conflictMinerals?: "none" | "reported" | "unknown";
  /** The export control classification: "EAR99", "5A992.c"; "unknown" as for `rohs`. */
  eccn?: string;
  /** Certifications it holds: "FCC ID 2AJYU-8BAE003", "CE", "UL 94 V-0". */
  certifications?: string[];
}

/** WHAT CUSTOMS AND A CARRIER NEED OF A PART. */
export interface Shipping {
  /**
   * The Harmonized System code ("8517.62"). "unknown": a part not specified yet says so (a warning, never a pass),
   * rather than leaving it out (an error) or inventing one; the same for `origin` and `hazmat`.
   */
  hsCode?: string;
  /** The country of origin, ISO 3166-1 alpha-2, or "unknown". @pattern ^(?:[A-Z]{2}|unknown)$ */
  origin?: string;
  /** "none", or the UN number and class ("UN3481 class 9: lithium ion batteries packed with equipment"), or "unknown". */
  hazmat?: string;
  /** Its packed size and mass. */
  packaged?: PackagedSize;
  /** How it is packed: "tape and reel", "tray", "bag of 100". */
  packaging?: string;
}

/** A packed part's size and mass. */
export interface PackagedSize {
  /** @unit mm */
  size: [number, number, number];
  /** @unit g @exclusiveMinimum 0 */
  grams: number;
}

/** WHERE A BOUGHT PART IS IN ITS LIFE, AND HOW MANY ARE ON THE SHELF. */
export interface Lifecycle {
  status: "active" | "nrnd" | "eol" | "obsolete";
  /** The last day it can be ordered, YYYY-MM-DD. @pattern ^\d{4}-\d{2}-\d{2}$ */
  lastTimeBuy?: string;
  /** Units on hand. @integer @minimum 0 */
  onHand?: number;
  /** Order more at or below this many. @integer @minimum 0 */
  reorderPoint?: number;
  /** Where the status was read. */
  source?: string;
  /** @pattern ^\d{4}-\d{2}-\d{2}$ */
  date?: string;
}

/**
 * A PROCESS CHEMICAL a station holds (an etchant, a process gas, a solvent): what it is, its hazard, how much is on
 * hand and what contains, exhausts and guards it. The `chemicals` check reads it (docs/formats.md § logistics).
 */
export interface ProcessChemical {
  /** The substance as its safety data sheet names it ("hydrofluoric acid 49 %", "sulfur hexafluoride"). @pattern \S */
  substance: string;
  /** Its CAS number ("7664-39-3"). */
  cas?: string;
  /** "none", or its UN number and hazard class as transport names it ("UN1790 class 8 (6.1)", "UN1080 class 2.2"). */
  hazard?: string;
  /** The liquid on hand at the station. @unit L @exclusiveMinimum 0 */
  litres?: number;
  /** The mass on hand (a gas cylinder's fill, a solid). @unit kg @exclusiveMinimum 0 */
  kilograms?: number;
  /** What holds a spill: the volume of the bund or tray under the liquid. @unit L @minimum 0 */
  containmentLitres?: number;
  /** The exhaust it needs, by class: "general", "acid", "solvent", "toxic gas", "pyrophoric" … @pattern \S */
  exhaust?: string;
  /**
   * The flow that exhaust class needs at the station: the hood's face velocity times its open face, or the cabinet's
   * rated flow, as its datasheet or a cited standard states it. No class gives a flow by itself. @unit m3/h
   * @exclusiveMinimum 0
   */
  exhaustFlow?: number;
  /** The interlocks that guard it ("gas detector closes the cylinder valve", "exhaust flow switch"). */
  interlocks?: string[];
  /** Its safety data sheet: a URL or a path. */
  sds?: string;
  /**
   * What closes the cylinder when the gas leaks: the detector and the valve it closes ("SiH4 detector at the cabinet,
   * 50 % LEL, closes the pneumatic cylinder valve"). A toxic gas (class 2.3) or a pyrophoric one needs it.
   */
  shutoff?: string;
}

/** A mass that was weighed or read from a datasheet. It stands in place of volume × density. */
export interface PartMass {
  /** @unit g @exclusiveMinimum 0 */
  grams: number;
  /** Where the mass came from: a scale reading, a datasheet. */
  source: string;
}

/**
 * A part's engineering data: its material grade and finish, how it is made or who sells it, and the logistics a
 * declared check may require (docs/formats.md § logistics).
 */
export interface PartEngineering {
  /** The part's number in its owner's numbering. */
  partNumber?: string;
  /** What the part is, as a bill of materials says it. */
  description?: string;
  /** The standard designation of a bought standard part ("ISO 4762 M4×16 12.9"). */
  designation?: string;
  /** The engineering material: the id of a row of a materials table ("6061-T6", "304", "PETG"). */
  material?: string;
  /** How the part is made; "purchased" when it is bought. */
  process?: ManufacturingProcess;
  /** The process in words, when `process` is "other" ("diamond-wire cutting"). */
  processName?: string;
  /** The finish, as a drawing note says it ("anodize clear, 10 µm"). */
  finish?: string;
  /** A weighed or datasheet mass. Absent: the mass is volume × the material's density. */
  mass?: PartMass;
  /** The maker of a bought part. */
  manufacturer?: string;
  /** The maker's part number. */
  mpn?: string;
  /** The maker's datasheet: a URL or a path; "unknown" for a placeholder part number (a warning, never a pass). */
  datasheet?: string;
  /** Who sells it, on what terms. */
  suppliers?: SupplierOffer[];
  /** Approved second sources. */
  alternates?: Alternate[];
  /** What one order needs past `qty × N`: spares, attrition, a panel's multiple. Absent: `qty × N`. */
  need?: PartNeed;
  /** How and where a made part is made. */
  make?: MakeSpec;
  inspection?: Inspection;
  compliance?: Compliance;
  shipping?: Shipping;
  lifecycle?: Lifecycle;
  /** A process chemical: its hazard, quantity, containment and exhaust. */
  chemical?: ProcessChemical;
  /**
   * The body is the bought part's envelope (a box round a valve, a pump), not its shape: the fastener checks do not
   * read its material as solid. A screw that runs into it must run in one of its `mountingHoles`.
   */
  envelope?: boolean;
  /** The real part's mounting holes, in the body's own frame: read when the body is an `envelope`. */
  mountingHoles?: MountingHole[];
  /**
   * A reference body (`process: "reference"`) where the bought part's cable leaves it (a servo's lead, a battery's
   * lead, a module's plug): the board-fit gate's cables check runs the lead from its connector on the board to here.
   */
  lead?: boolean;
  /**
   * What a person must see of the part from outside (a display's active area, a lamp's lens, a light sensor's
   * window): the board-fit gate's visible check looks along it, in the body's own frame.
   */
  view?: PartView;
  /** The cells a battery or a battery holder takes: the board-fit gate's cells check holds them to the board's power record. */
  cells?: PartCells;
  /** The body passes light (a clear PMMA, PC or PETG window, a light pipe): the board-fit gate's sight lines pass through it. */
  clear?: boolean;
}

/**
 * WHAT IS SEEN OF A PART: a display's active area (`diameter`, or `size` across its frame's other two axes, for a
 * window at least that large), or a lens or a window that sees within a cone (`coneDeg`, its half angle).
 */
export interface PartView {
  /** The middle of the area or the lens, in the body's own frame. @unit mm */
  at: Vec3;
  /** The way it looks, in the body's own frame (an axis of that frame). */
  facing: Vec3;
  /** A round active area's diameter. @unit mm @exclusiveMinimum 0 */
  diameter?: number;
  /** A rectangular active area: its sizes along the frame's two axes other than `facing`'s, in their order (x, y, z). @unit mm */
  size?: [number, number];
  /** The half angle of the cone a lens or a sensor sees within. @unit deg @minimum 0 @maximum 90 */
  coneDeg?: number;
}

/** THE CELLS OF A BATTERY OR A HOLDER: how many, in series, of which chemistry and size. */
export interface PartCells {
  /** The cells in series. @integer @minimum 1 */
  count: number;
  /** Their chemistry: its nominal cell voltage (IEC 60086, IEC 61951-2, IEC 61960, IEC 62620). */
  chemistry: CellChemistry;
  /** Their size, as the standard names it ("AA", "AAA", "18650"); a pouch states none. */
  size?: string;
}

/** A cell's chemistry: alkaline 1.5 V, lithium (Li-FeS2) 1.5 V, NiMH 1.2 V, Li-ion and Li-polymer 3.7 V, LiFePO4 3.2 V nominal. */
export type CellChemistry = "alkaline" | "lithium" | "nimh" | "li-ion" | "li-polymer" | "lifepo4";

/**
 * A HOLE OF A BOUGHT PART DRAWN AS ITS ENVELOPE: where the real part (a valve's flange, a lug's ring, a pump's foot) has
 * a hole that a screw passes through or screws into. The fastener checks read it as they read a modelled round hole.
 */
export interface MountingHole {
  /** A point on the hole's axis where it opens, in the body's own frame (its part file's coordinates). @unit mm */
  at: Vec3;
  /** The way the hole runs into the part from `at`. @default [0, 0, -1] */
  axis?: Vec3;
  /** A clearance hole's diameter, or a tapped hole's thread (5 for M5) or tap drill. @unit mm @exclusiveMinimum 0 */
  diameter: number;
  /** How deep it runs from `at` along `axis`. Absent: through the whole envelope. @unit mm @exclusiveMinimum 0 */
  depth?: number;
}

/**
 * THE DATA OF LIBRARY FASTENER PIECES, GIVEN ONCE: `<library id match engineering sizes>`. Every screw, washer and nut
 * of the document's `<fastener>` stacks whose designation (with its stack's grade, when the stack states one) matches
 * `match` (`*` matches any text: "ISO 4762 M5*", "ISO 7089 *", "ISO 4017 * A2-70") takes this engineering data (a
 * supplier and its price, compliance, shipping, lifecycle). `sizes` is the table of what differs by size: each row's
 * part number, sku, price and mass. A piece's own `<body id="f1">` (or `f1.washer`, `f1.nut`) says more where it says
 * it; the first `<library>` that matches is read.
 */
export interface LibraryData {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** A piece's designation and grade, `*` matching any text ("ISO 4762 M5×*", "ISO 4032 *", "ISO 4017 * A2-70"). @pattern \S */
  match: string;
  engineering: PartEngineering;
  /** The sizes it sells, one row each. With `sizes`, the library gives its data only to a piece of a size it lists. */
  sizes?: LibrarySize[];
}

/** ONE SIZE OF A `<library>`: what differs from size to size, over the library's `engineering`. */
export interface LibrarySize {
  /** The size as the designation writes it after the standard: "M4×25" (a screw), "M4" (a washer, a nut). @pattern \S */
  size: string;
  partNumber?: string;
  /** The maker's part number of this size. */
  mpn?: string;
  /** The first supplier's sku of this size. */
  sku?: string;
  /** The first supplier's price breaks of this size. */
  priceBreaks?: PriceBreak[];
  /** A weighed or datasheet mass of one, in place of its envelope's volume × its grade's density. */
  mass?: PartMass;
}

/** What a quantity is counted in: parts (`each`), grams, kilograms, metres, millimetres or millilitres. */
export type QuantityUnit = "each" | "g" | "kg" | "m" | "mm" | "ml";

/** A PART OF THE PRODUCT WITH NO GEOMETRY HERE: `<item>` (a cable in the box, foam tape, or another design by `ref`). */
export interface ProductItem {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** @pattern \S */
  name: string;
  /**
   * How much one product holds, in `unit`: 2 (each), 530 (g), 0.64 (m). It may be a share of one unit (a third of a
   * strip: 0.3333). An offer's `pack` says what one unit sold holds; an order buys whole ones. @exclusiveMinimum 0 @default 1
   */
  qty?: number;
  /** The unit of `qty`, of the need's spares and of the offers' `pack`. @default "each" */
  unit?: QuantityUnit;
  /** Another design this item is (a board's `.pcb.tsx`, a part's `.3d.tsx`), by its path from this document. */
  ref?: string;
  engineering?: PartEngineering;
}

/**
 * THE PRODUCT AS IT IS SOLD: `<product>`. What no part of it says: the product's own certifications (FCC, CE), its
 * export class, its tariff heading, its packed size and mass and how it is packed. The compliance and shipping checks
 * read it as they read a bought part, and also require its certifications and its package.
 */
export interface ProductFacts {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** @pattern \S */
  name: string;
  /** Its number in the owner's catalog. */
  partNumber?: string;
  /** RoHS, REACH and ECCN of the product as sold; `certifications`: what it holds (an empty list: none yet). */
  compliance?: Compliance;
  /** Its HS code, origin, hazmat, its packed size and mass (`packaged`) and how it is packed (`packaging`). */
  shipping?: Shipping;
}

/** ONE ASSEMBLY STEP: `<assemble>`. */
export interface AssemblyStep {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** Its place in the order. @integer @minimum 1 */
  order?: number;
  /** The parts it puts in: bodies by id, name or part number (`*` matches any text), items by id. */
  parts?: string[];
  /** The fastener stacks it drives, by id. */
  fasteners?: string[];
  tools?: string[];
  fixture?: string;
  /** Who does it: "in-house", a contract house, or a device definition's ref. */
  by?: string;
  /** How long it takes. 0: a step that takes no time (a note on why, a context step), which needs no `by`. @unit min @minimum 0 */
  minutes?: number;
  /** @minimum 0 */
  ratePerHour?: number;
  /** @pattern ^[A-Z]{3}$ */
  currency?: string;
  instruction?: string;
}

// ── a fastener piece's data ─────────────────────────────────────────────────────────────────────────────────

const globOf = (glob: string) => new RegExp(`^${glob.trim().split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
/** A size as people type it: "M4x25" and "M4×25" are one size. */
const sizeKey = (s: string) => s.trim().toLowerCase().replace(/\s*[x×]\s*/g, "×");

/**
 * The data the first `<library>` that matches gives a piece: its `engineering`, with the row of the piece's size over
 * it when the library has `sizes` (and nothing when no row is the piece's size: a size's price is never another's).
 */
function libraryData(libraries: readonly LibraryData[], graded: string, designation: string): PartEngineering | undefined {
  const size = sizeKey(designation);
  for (const l of libraries) {
    if (!globOf(l.match).test(graded)) continue;
    if (!l.sizes) return l.engineering;
    const row = l.sizes.find((r) => size.endsWith(` ${sizeKey(r.size)}`));
    if (!row) continue;
    const [first, ...rest] = l.engineering.suppliers ?? [];
    const supplier = first && (row.sku !== undefined || row.priceBreaks) ? [{ ...first, ...(row.sku !== undefined ? { sku: row.sku } : {}), ...(row.priceBreaks ? { priceBreaks: row.priceBreaks } : {}) }, ...rest] : l.engineering.suppliers;
    return {
      ...l.engineering,
      ...(row.partNumber !== undefined ? { partNumber: row.partNumber } : {}),
      ...(row.mpn !== undefined ? { mpn: row.mpn } : {}),
      ...(row.mass ? { mass: row.mass } : {}),
      ...(supplier ? { suppliers: supplier } : {}),
    };
  }
  return undefined;
}

/** The first `<library>` line a fastener piece's designation and grade match, or undefined. */
export function libraryLine(doc: Pick<ThreeDDocument, "library">, stack: { material?: string }, piece: { designation: string }): LibraryData | undefined {
  const graded = stack.material ? `${piece.designation} ${stack.material}` : piece.designation;
  return (doc.library ?? []).find((l) => globOf(l.match).test(graded));
}

/** The `<library>` lines whose `match` fits no fastener piece of the document: a misspelled designation leaves its pieces with no supplier. */
export function unusedLibraryLines(doc: Pick<ThreeDDocument, "library" | "fasteners">): LibraryData[] {
  const pieces = fastenerSpecs(doc.fasteners).specs.flatMap((s) => s.pieces.map((p) => (s.stack.material ? `${p.designation} ${s.stack.material}` : p.designation)));
  return (doc.library ?? []).filter((l) => !pieces.some((g) => globOf(l.match).test(g)));
}

/**
 * THE PART NUMBER AND ENGINEERING DATA OF ONE FASTENER PIECE (a screw, its washer, its nut), by what says more first:
 * the piece's own `<body id="f1">` (`f1.washer`, `f1.nut`), then its stack's `partNumber` (the screw) and `material`
 * (every piece), then the first `<library match>` its designation matches (with `sizes`, the row of its size over the
 * library's data). A piece with none of these is its designation, bought. A grade is part of the part number
 * (`ISO 7380-1 M5×12 A2-70`): one standard in two grades is two parts.
 */
export function fastenerPieceData(
  doc: Pick<ThreeDDocument, "bodyMeta" | "library">,
  stack: { partNumber?: string; material?: string },
  piece: { id: string; designation: string; role: string },
): { partNumber: string; engineering: PartEngineering } {
  const own = doc.bodyMeta?.[piece.id]?.engineering;
  const graded = stack.material ? `${piece.designation} ${stack.material}` : piece.designation;
  const library = libraryData(doc.library ?? [], graded, piece.designation);
  const partNumber = own?.partNumber ?? (piece.role === "screw" ? stack.partNumber : undefined) ?? library?.partNumber ?? graded;
  // A piece known only by its designation states no part number of its own (a bill lists its designation).
  const { partNumber: _pn, ...stated } = { ...library, ...own };
  const engineering: PartEngineering = { process: "purchased", designation: piece.designation, ...(stack.material ? { material: stack.material } : {}), ...stated, ...(partNumber !== piece.designation ? { partNumber } : {}) };
  return { partNumber, engineering };
}

// ── materials ───────────────────────────────────────────────────────────────────────────────────────────────

/** The shipped materials table (`global/materials/engineering.csv`), by id. */
export const SHIPPED_MATERIALS: readonly EngineeringMaterial[] = MATERIALS;

const norm = (id: string) => id.trim().toLowerCase().replace(/[\s_]+/g, "-");

/**
 * The row an engineering material names. `tables` are the rows of the tables along the search path, nearest first;
 * the shipped table is read after them. The nearest row with that id is the answer.
 */
export function findMaterial(id: string, tables: readonly EngineeringMaterial[] = []): EngineeringMaterial | null {
  const want = norm(id);
  return [...tables, ...SHIPPED_MATERIALS].find((m) => norm(m.id) === want) ?? null;
}

const CSV_NUMBERS = ["densityGCm3", "youngsModulusGPa", "yieldStrengthMPa", "tensileStrengthMPa", "poissonsRatio", "friction", "restitution", "arealDensityGM2", "shearNM", "bendingNM", "hardening"] as const;
const CSV_COLUMNS: Record<string, keyof (EngineeringMaterial & FabricColumns & RodColumns)> = {
  id: "id",
  name: "name",
  family: "family",
  designation_en: "designationEn",
  designation_uns: "designationUns",
  density_g_cm3: "densityGCm3",
  youngs_modulus_gpa: "youngsModulusGPa",
  yield_strength_mpa: "yieldStrengthMPa",
  tensile_strength_mpa: "tensileStrengthMPa",
  poissons_ratio: "poissonsRatio",
  // What a simulation's body of the grade takes (../applets/3d-design/src/sim/compile.ts), when a source states it.
  friction: "friction",
  restitution: "restitution",
  source: "source",
  source_url: "sourceUrl",
  way: "way",
  read_by: "readBy",
  observed_at: "observedAt",
  // A fabric's (./fabric.ts): what a cloth reads.
  areal_density_g_m2: "arealDensityGM2",
  tension_u_n_m: "tensionUNm",
  tension_v_n_m: "tensionVNm",
  shear_n_m: "shearNM",
  bending_n_m: "bendingNM",
  // A rod's (./rod.ts): what a rod reads.
  layers: "layers",
  ribbon: "ribbon",
  hardening: "hardening",
};

/** One CSV line as its cells (RFC 4180 quoting). */
export function csvCells(line: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") out.push(cell), (cell = "");
    else cell += c;
  }
  out.push(cell);
  return out;
}

/**
 * The rows of a materials table (`materials/<name>.csv`). A row needs an id, a density and its source: a material
 * with no source is refused by name, because a mass computed from it could not be checked.
 */
export function parseMaterialsCsv(text: string, where = "materials.csv"): (EngineeringMaterial & FabricColumns & RodColumns)[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"));
  if (!lines.length) return [];
  const header = csvCells(lines[0]!).map((h) => h.trim());
  for (const need of ["id", "density_g_cm3", "source"]) if (!header.includes(need)) throw new Error(`${where}: no ${need} column`);
  return lines.slice(1).map((line, n) => {
    const cells = csvCells(line);
    const row: Record<string, unknown> = {};
    header.forEach((h, i) => {
      const key = CSV_COLUMNS[h];
      const v = (cells[i] ?? "").trim();
      if (!key || v === "") return;
      row[key] = (CSV_NUMBERS as readonly string[]).includes(key) ? Number(v) : v;
    });
    const at = `${where} row ${n + 2}`;
    if (typeof row.id !== "string") throw new Error(`${at}: no id`);
    if (typeof row.densityGCm3 !== "number" || !(row.densityGCm3 > 0)) throw new Error(`${at} (${row.id}): density_g_cm3 is a number greater than 0`);
    for (const k of CSV_NUMBERS) if (row[k] !== undefined && !Number.isFinite(row[k] as number)) throw new Error(`${at} (${row.id}): ${k} is a number`);
    // An isotropic solid's ν lies in [0, 0.5): 0.5 is incompressible, and a solver's stiffness is singular there.
    const nu = row.poissonsRatio as number | undefined;
    if (nu !== undefined && !(nu >= 0 && nu < 0.5)) throw new Error(`${at} (${row.id}): poissons_ratio is a number from 0 to below 0.5, not ${nu}`);
    const mu = row.friction as number | undefined, e = row.restitution as number | undefined;
    if (mu !== undefined && !(mu >= 0)) throw new Error(`${at} (${row.id}): friction is a coefficient of 0 or more, not ${mu}`);
    if (e !== undefined && !(e >= 0 && e <= 1)) throw new Error(`${at} (${row.id}): restitution is a coefficient from 0 to 1, not ${e}`);
    if (typeof row.source !== "string") throw new Error(`${at} (${row.id}): no source; a material row names where its numbers were read`);
    for (const k of ["tensionUNm", "tensionVNm"] as const) {
      const curve = row[k] === undefined ? null : tensionCell(String(row[k]));
      if (curve && typeof curve === "object" && "error" in curve) throw new Error(`${at} (${row.id}): ${k === "tensionUNm" ? "tension_u_n_m" : "tension_v_n_m"}: ${curve.error}`);
    }
    const h = row.hardening as number | undefined;
    if (h !== undefined && !(h >= 0 && h < 1)) throw new Error(`${at} (${row.id}): hardening is the slope past yield over the elastic slope, 0 to below 1`);
    return row as unknown as EngineeringMaterial & FabricColumns & RodColumns;
  });
}

// ── a body's engineering data and mass ──────────────────────────────────────────────────────────────────────

/**
 * A body's own data: `bodyMeta` under the body's id, else under a feature of its lineage (the last one first), else
 * under the code part that declared that feature (`<code id="shell">` declares `shell` and `shell/<id>`: a `<body
 * id="shell">` is the data of every body the code part makes). A `<body id>` in code names the feature that made the
 * body, and a rebuild names the body so (its first body; the next ones `<id>:2`, `<id>:3`).
 */
export function bodyMetaOf(doc: Pick<ThreeDDocument, "bodyMeta">, body: { id: string; featureIds: readonly string[] }): BodyMeta | undefined {
  const meta = doc.bodyMeta ?? {};
  if (meta[body.id]) return meta[body.id];
  for (let i = body.featureIds.length - 1; i >= 0; i--) if (meta[body.featureIds[i]!]) return meta[body.featureIds[i]!];
  for (let i = body.featureIds.length - 1; i >= 0; i--) {
    const id = body.featureIds[i]!;
    for (let cut = id.lastIndexOf("/"); cut > 0; cut = id.lastIndexOf("/", cut - 1)) if (meta[id.slice(0, cut)]) return meta[id.slice(0, cut)];
  }
  return undefined;
}

/** A body's mass, and how it was found. */
export interface BodyMass {
  /** @unit g */
  grams: number;
  /** "volume × density": from the solid's volume and the material's row. "declared": the part's own `mass`. */
  from: "volume × density" | "declared";
  /** The material's id, when the mass is volume × density. */
  material?: string;
  /** @unit g/cm³ */
  densityGCm3?: number;
  /** Where the density (or the declared mass) was read. */
  source: string;
}

/** What a body's mass and bill line read of a document: its `<body>` data and the fastener stacks and libraries. */
export type StatedData = Pick<ThreeDDocument, "bodyMeta"> & Partial<Pick<ThreeDDocument, "fasteners" | "library">>;

/** A body's engineering data: a fastener piece's from its stack and `<library>` (`fastenerPieceData`), else its `<body>`'s. */
export function engineeringOf(doc: StatedData, body: { id: string; featureIds: readonly string[] }): PartEngineering | undefined {
  for (const s of doc.fasteners ?? []) {
    if (body.id !== s.id && !body.id.startsWith(`${s.id}.`)) continue;
    try {
      const piece = fastenerSpec(s).pieces.find((p) => p.id === body.id);
      if (piece) return fastenerPieceData(doc, s, piece).engineering;
    } catch {
      // A stack the library cannot place failed the build under its id; it has no piece.
    }
  }
  return bodyMetaOf(doc, body)?.engineering;
}

/**
 * The mass of one observed body, or why it has none. Volume × density uses the exact solid's volume (mm³) and the
 * density of the body's engineering material (g/cm³ = g per 1000 mm³). A fastener piece's solid is its library
 * envelope (a shank at the nominal diameter, no thread) and its material its stack's grade.
 */
export function bodyMass(doc: StatedData, body: Pick<BodyObservation, "id" | "featureIds"> & { mass: { volume: number } }, tables: readonly EngineeringMaterial[] = []): BodyMass | { reason: string } {
  const eng = engineeringOf(doc, body);
  if (eng?.mass) return { grams: eng.mass.grams, from: "declared", source: eng.mass.source };
  const d = bodyDensity(doc, body, tables);
  if ("reason" in d) return d;
  return { grams: (body.mass.volume / 1000) * d.densityGCm3, from: "volume × density", material: d.material, densityGCm3: d.densityGCm3, source: d.source };
}

/**
 * The density of a body's engineering material (g/cm³), or why it has none: the measure panel and the viewport's
 * density shade read it. The render material (`bodyMeta.material`) is how a body looks and says no density.
 */
export function bodyDensity(
  doc: StatedData,
  body: { id: string; featureIds: readonly string[] },
  tables: readonly EngineeringMaterial[] = [],
): { densityGCm3: number; material: string; source: string } | { reason: string } {
  const eng = engineeringOf(doc, body);
  if (!eng?.material) return { reason: "no engineering material is declared on this body" };
  const row = findMaterial(eng.material, tables);
  if (!row) return { reason: `no materials table has a row "${eng.material}"` };
  return { densityGCm3: row.densityGCm3, material: row.id, source: row.source };
}

/**
 * The observation with each body's mass in grams where its engineering material says a density
 * (`mass.grams`, `mass.massFrom`), and the reason where it does not (`mass.noMass`).
 */
export function withMass(doc: StatedData, obs: DocumentObservation, tables: readonly EngineeringMaterial[] = []): DocumentObservation {
  return {
    ...obs,
    bodies: obs.bodies.map((b) => {
      const m = bodyMass(doc, b, tables);
      const { grams: _g, massFrom: _f, noMass: _n, ...geometry } = b.mass;
      return { ...b, mass: "grams" in m ? { ...geometry, grams: m.grams, massFrom: m } : { ...geometry, noMass: m.reason } };
    }),
  };
}

// ── bill of materials ───────────────────────────────────────────────────────────────────────────────────────

/** One line of a bill of materials: identical parts are one line with a quantity. */
export interface BomLine {
  item: number;
  quantity: number;
  /** The part's name. */
  part: string;
  partNumber?: string;
  designation?: string;
  description?: string;
  material?: string;
  process?: string;
  finish?: string;
  manufacturer?: string;
  mpn?: string;
  /** The first supplier: its name, its sku, its price breaks ("1: 9.4; 10: 9.15"), their currency, its minimum
   *  order, its lead time and where and when its terms were read. */
  supplier?: string;
  supplierSku?: string;
  priceBreaks?: string;
  currency?: string;
  moq?: number;
  leadTimeDays?: number;
  priceSource?: string;
  priceDate?: string;
  /** What makes a made part: its device or its shop. */
  maker?: string;
  /** Mass of one, grams. Absent when no material says a density. */
  massG?: number;
  /** The standard a standard part is made to ("ISO 4762"). */
  standard?: string;
  /** The file a linked component names, relative to the assembly. */
  source?: string;
}

/** A linked part as an assembly's bill of materials reads it: its document and, when it was built, its observation. */
export interface BomPart {
  doc: ThreeDDocument;
  observation?: DocumentObservation;
}

const standardOf = (id: MechanicalStandardPartIdentity | undefined) => (id?.standards?.[0] ? `${id.standards[0].organization} ${id.standards[0].number}` : undefined);


/** A part's maker, maker part number and first supplier, as BOM columns. */
function offerColumns(eng: PartEngineering | undefined): Partial<BomLine> {
  const s = eng?.suppliers?.[0];
  return {
    manufacturer: eng?.manufacturer,
    mpn: eng?.mpn,
    supplier: s?.name,
    supplierSku: s?.sku,
    priceBreaks: s?.priceBreaks?.length ? s.priceBreaks.map((b) => (b.quantity === undefined ? String(b.unitPrice) : `${b.quantity}: ${b.unitPrice}`)).join("; ") : undefined,
    currency: s?.currency,
    moq: s?.moq,
    leadTimeDays: s?.leadTimeDays,
    priceSource: s?.source,
    priceDate: s?.date,
    maker: eng?.make?.device ?? eng?.make?.shop,
  };
}

/** The lines one part document contributes: one per body that has data, else one for the document. */
function partLines(doc: ThreeDDocument, observation: DocumentObservation | undefined, tables: readonly EngineeringMaterial[], source?: string): Omit<BomLine, "item" | "quantity">[] {
  const identities = Object.values(doc.standardParts ?? {});
  const identity = identities.length === 1 ? identities[0] : undefined;
  const line = (name: string, eng: PartEngineering | undefined, grams: number | undefined): Omit<BomLine, "item" | "quantity"> => ({
    part: name,
    // A bought standard part that states no part number is ordered by its designation, at the document's values.
    partNumber: eng?.partNumber ?? (identity && eng?.process === "purchased" ? standardDesignation(identity, doc) : undefined),
    designation: eng?.designation ?? (identity ? standardDesignation(identity, doc) : undefined),
    description: eng?.description ?? identity?.description,
    material: eng?.material ?? identity?.material,
    process: eng?.process,
    finish: eng?.finish ?? identity?.finish,
    ...offerColumns(eng),
    massG: grams,
    standard: standardOf(identity),
    source,
  });
  // A fastener stack's pieces are bought standard parts: each is a line with its designation ("ISO 4762 M6×20"), so
  // identical screws are one line with their count, named by it (not by one screw's id). A `<body>` of the piece adds
  // to that, and says more where it does.
  const pieces = new Map<string, { designation: string; engineering: PartEngineering }>();
  for (const stack of doc.fasteners ?? []) {
    try {
      const spec = fastenerSpec(stack);
      for (const p of spec.pieces) pieces.set(p.id, { designation: p.designation, engineering: fastenerPieceData(doc, stack, p).engineering });
    } catch {
      // A stack the library cannot place failed the build under its id; it has no body to list.
    }
  }
  if (observation?.bodies.length) {
    // A reference body (a fit proxy) stands for parts stated elsewhere: it is no line.
    return observation.bodies.filter((b) => bodyMetaOf(doc, b)?.engineering?.process !== "reference").map((b) => {
      const meta = bodyMetaOf(doc, b);
      const m = bodyMass(doc, b, tables);
      const piece = pieces.get(b.id);
      // A line is named as every answer names its body (`./body-names.ts`), never by the rebuild's position.
      if (piece) {
        const eng = piece.engineering;
        return { ...line(bodyName(doc, b), eng, "grams" in m ? m.grams : eng.mass?.grams), standard: piece.designation.split(" ").slice(0, 2).join(" ") };
      }
      return line(observation.bodies.length === 1 ? doc.name : bodyName(doc, b), meta?.engineering, "grams" in m ? m.grams : undefined);
    });
  }
  const metas = Object.values(doc.bodyMeta ?? {}).filter((m) => m.engineering);
  if (metas.length > 1) return metas.map((m, i) => line(m.name ?? `${doc.name} ${i + 1}`, m.engineering, m.engineering?.mass?.grams));
  return [line(doc.name, metas[0]?.engineering, metas[0]?.engineering?.mass?.grams)];
}

/** A placed file as this placement has it: without the bodies its `omit` leaves out (`<externalPart omit>`). */
function asPlaced(f: ExternalPartRef, part: BomPart): [ThreeDDocument, DocumentObservation | undefined] {
  const omit = f.omit ?? [];
  if (!omit.length) return [part.doc, part.observation];
  const out = (ids: (string | undefined)[]) => omit.some((o) => ids.some((x) => !!x && selectorPattern(o).test(x)));
  const doc = { ...part.doc, bodyMeta: Object.fromEntries(Object.entries(part.doc.bodyMeta ?? {}).filter(([k, m]) => !out([k, m.name, m.engineering?.partNumber]))) };
  return [doc, part.observation && { ...part.observation, bodies: part.observation.bodies.filter((b) => !omit.some((o) => namesBody(o, part.doc, b))) }];
}

/**
 * The bill of materials of a document. A part gives its own lines. An assembly gives the lines of each linked
 * component (`resolve` reads the file the placement names), then its own bodies and its fastener stacks. Lines of one
 * part number are one line with their quantity (the first one's name and data: two parts under one number are the
 * sourcing check's `part-number-collision`); lines with no part number are one line when they are identical. A
 * component whose file was not read is a line with its name and no data: it is never left out.
 */
export function billOfMaterials(
  doc: ThreeDDocument,
  opts: { observation?: DocumentObservation; resolve?: (placement: ExternalPartRef) => BomPart | null; materials?: readonly EngineeringMaterial[] } = {},
): BomLine[] {
  const tables = opts.materials ?? [];
  const found: Omit<BomLine, "item" | "quantity">[] = [];
  const linked = new Set<string>();
  for (const f of Object.values(doc.features)) {
    if (f.type !== "externalPart" || f.suppressed) continue;
    linked.add(f.id);
    const path = f.path ?? f.fileName;
    const part = path ? (opts.resolve?.(f) ?? null) : null;
    if (part) found.push(...partLines(...asPlaced(f, part), tables, path));
    else found.push({ part: f.name || path || f.id, source: path });
  }
  const own = opts.observation ? { ...opts.observation, bodies: opts.observation.bodies.filter((b) => !b.featureIds.some((id) => linked.has(id))) } : undefined;
  const hasOwn = !!doc.fasteners?.length || Object.values(doc.features).some((f) => f.type !== "externalPart" && f.type !== "sketch" && f.type !== "datumPlane");
  // A placement's data is its file's line above; the document's own lines are of the rest.
  const placedHere = (id: string) => linked.has(id) || [...linked].some((l) => id.startsWith(`${l}/`));
  const ownDoc = { ...doc, bodyMeta: Object.fromEntries(Object.entries(doc.bodyMeta ?? {}).filter(([id]) => !placedHere(id))) };
  if (hasOwn && (!opts.observation || own?.bodies.length)) found.push(...partLines(ownDoc, own, tables));
  // The product's parts with no geometry here (`<item>`), each as many times as one product holds.
  const counted: [Omit<BomLine, "item" | "quantity">, number][] = found.map((l) => [l, 1]);
  for (const it of doc.items ?? [])
    counted.push([{ part: it.name, partNumber: it.engineering?.partNumber, description: it.engineering?.description, material: it.engineering?.material, process: it.engineering?.process, finish: it.engineering?.finish, ...offerColumns(it.engineering), massG: it.engineering?.mass?.grams, source: it.ref }, it.qty ?? 1]);
  const lines = new Map<string, BomLine>();
  for (const [l, n] of counted) {
    const clean = Object.fromEntries(Object.entries(l).filter(([, v]) => v !== undefined)) as Omit<BomLine, "item" | "quantity">;
    const key = clean.partNumber ? `pn:${clean.partNumber}` : JSON.stringify({ ...clean, massG: clean.massG === undefined ? undefined : Math.round(clean.massG * 1000) });
    const have = lines.get(key);
    if (have) have.quantity += n;
    else lines.set(key, { item: lines.size + 1, quantity: n, ...clean });
  }
  return [...lines.values()];
}

// ── a board's components and the 3D bodies ──────────────────────────────────────────────────────────────────

/**
 * A 3D body as the join reads it: its id, its name (a reference designator: "K1"; at depth `<placement>/K1`), its
 * part number, and for a placed part the file it places, by its path from the document's folder.
 */
export interface BodyIdentity {
  id: string;
  name: string;
  partNumber?: string;
  file?: string;
}

/** A component of a board as the join reads it: its reference designator and its part number. */
export interface ComponentIdentity {
  ref: string;
  partNumber?: string;
}

/**
 * What the 3D model says of one component. `mapped`: a body has its designator and, when the component states a part
 * number, that part number. `pn_mismatch`: bodies have its designator and none has its part number. `missing`: no
 * body has its designator.
 */
export type BodyMatch = "mapped" | "pn_mismatch" | "missing";

export interface BodyMapRow extends ComponentIdentity {
  status: BodyMatch;
  /** The bodies named by its designator. */
  bodies: BodyIdentity[];
}

export interface BodyMap {
  /** One row per component, by designator. */
  rows: BodyMapRow[];
  /** Bodies with a part number whose name is no component's designator. */
  unclaimed: BodyIdentity[];
  counts: Record<BodyMatch, number>;
}

/** Whether a body's name is a designator: the whole name, or its last part under the placements that hold it (`Base board/J3`). */
export const namesDesignator = (name: string, ref: string): boolean => name === ref || name.endsWith(`/${ref}`);

/**
 * JOIN A BOARD'S COMPONENTS AND A 3D MODEL'S BODIES by designator (a body's name, or its last part at depth: see
 * {@link namesDesignator}), then by part number. The join is a report, never a binding: a body is matched by its
 * name, so two components of one designator are one row.
 */
export function mapBodies(components: readonly ComponentIdentity[], bodies: readonly BodyIdentity[]): BodyMap {
  const counts: Record<BodyMatch, number> = { mapped: 0, pn_mismatch: 0, missing: 0 };
  const refs = new Set(components.map((c) => c.ref));
  const rows = [...components]
    .sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }))
    .map((c): BodyMapRow => {
      const named = bodies.filter((b) => namesDesignator(b.name, c.ref));
      const status: BodyMatch = !named.length ? "missing" : c.partNumber && !named.some((b) => b.partNumber === c.partNumber) ? "pn_mismatch" : "mapped";
      counts[status]++;
      return { ref: c.ref, ...(c.partNumber ? { partNumber: c.partNumber } : {}), status, bodies: named.map((b) => ({ ...b })) };
    });
  return { rows, unclaimed: bodies.filter((b) => b.partNumber && ![...refs].some((r) => namesDesignator(b.name, r))).map((b) => ({ ...b })), counts };
}

/** The columns of a bill of materials as CSV, in order. */
export const BOM_COLUMNS = [
  ["item", "item"],
  ["qty", "quantity"],
  ["part", "part"],
  ["part_number", "partNumber"],
  ["designation", "designation"],
  ["standard", "standard"],
  ["description", "description"],
  ["material", "material"],
  ["process", "process"],
  ["finish", "finish"],
  ["manufacturer", "manufacturer"],
  ["mpn", "mpn"],
  ["supplier", "supplier"],
  ["supplier_sku", "supplierSku"],
  ["price_breaks", "priceBreaks"],
  ["currency", "currency"],
  ["moq", "moq"],
  ["lead_time_days", "leadTimeDays"],
  ["price_source", "priceSource"],
  ["price_date", "priceDate"],
  ["maker", "maker"],
  ["mass_g", "massG"],
  ["source", "source"],
] as const;

const csvCell = (v: unknown) => {
  if (v === undefined || v === null) return "";
  const s = typeof v === "number" ? String(Math.round(v * 1000) / 1000) : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

/** A bill of materials as CSV text (RFC 4180), one line per part, columns {@link BOM_COLUMNS}. */
export function bomCsv(lines: readonly BomLine[]): string {
  const rows = [BOM_COLUMNS.map(([h]) => h).join(",")];
  for (const l of lines) rows.push(BOM_COLUMNS.map(([, k]) => csvCell(l[k])).join(","));
  return rows.join("\n") + "\n";
}
