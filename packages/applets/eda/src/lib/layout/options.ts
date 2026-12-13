/**
 * WHAT THE LAYOUT OPERATIONS TAKE, declared once (docs/operations-and-tools.md): the op panel's form, the agent tool
 * (`pcb_<id>`) and the handler's validation read the JSON Schema generated from these types
 * (`options.schemas.json`, scripts/workbench/schemas.mjs).
 */

/** What the layout score takes. */
export interface LayoutScoreOptions {
  /** Also say each check's verdict (its name, severity, pass and count). @default true */
  checks?: boolean;
}

/** What the layout checks take. */
export interface CheckLayoutOptions {
  /** Only these checks (placed, routed, drc, courtyard, keepout, region, near, width, length, vias, skew, thermal, temperature, impedance, octolinear, detour, return-path, edge, bus, silkscreen). */
  only?: string[];
  /** The findings each check lists at most. @default 20 @minimum 1 @integer */
  limit?: number;
}

/** What the layout loop takes. */
export interface LayoutOptions {
  /** Which parts the placer moves: those with no place, every part not fixed, or none. @default "unplaced" */
  place?: "unplaced" | "all" | "none";
  /** Attempts at most. @default 8 @minimum 1 @integer */
  attempts?: number;
  /** Minutes the loop may run; an attempt that starts in time finishes. @default 10 @exclusiveMinimum 0 */
  budgetMinutes?: number;
  /** The first attempt's seed; each next attempt adds one. @default 1 @integer */
  seed?: number;
  /** The routing channel kept around each courtyard on the first attempt; a later one widens it when the parts fitted and the copper did not, and narrows it when the parts did not fit. @default 0.6 @unit mm @minimum 0 @step 0.05 */
  channel?: number;
  /** The routing grid. @default 0.25 @unit mm @exclusiveMinimum 0 @step 0.05 */
  grid?: number;
  /**
   * A ground plane for the ground net (the net of a `kind: "ground"` class with the most pads) when no pour of it is
   * on the board: on the first inner copper layer of a board of four or more (then a plane, not routed on: each
   * ground pad gets a via into it), else on the back. It is written into the board as a `<pour>`. @default "ground"
   */
  pour?: "ground" | "none";
  /**
   * The nets to pour besides the ground plane (`pour`), by name: each gets a pour over the whole outline, on the first
   * inner copper layer no pour is on when the board has four or more copper layers (then a plane, not routed on: each
   * pad of the net gets a via into it), else on a copper layer no pour is on. It is written into the board as a
   * `<pour net>`. A power net whose current its tracks cannot carry is what it is for. @pick net
   */
  pourNets?: string[];
  /** Keep searching for a lower score after a clean attempt, until the attempts or the budget are spent. @default false */
  improve?: boolean;
  /**
   * The copper layers tracks may use (default: every copper layer of the board, so a four-layer board routes on its
   * inner layers too). Vias are through vias.
   * @pick layer
   */
  layers?: string[];
}

/** What placing one group takes. */
export interface PlaceGroupOptions {
  /** The group (a `<group name>` of the board) whose parts are placed. */
  group?: string;
  /** Or these parts, by reference (R1, U3). @pick footprint */
  parts?: string[];
  /** The random seed. @default 1 @integer */
  seed?: number;
  /** The routing channel kept around each courtyard. @default 0.6 @unit mm @minimum 0 @step 0.05 */
  channel?: number;
}

/** What routing some nets takes. */
export interface RouteNetsOptions {
  /** The nets to route (default: every net). Their copper stays, and what is still open is routed from it. @pick net */
  nets?: string[];
  /** Rip up the nets' copper first and route each net whole. @default false */
  ripUp?: boolean;
  /**
   * The copper layers tracks may use (default: every copper layer that holds no plane; a plane layer is crossed only
   * by vias). With more than one the router changes layer through vias of the net's rule; with one it lays none.
   * @pick layer
   */
  layers?: string[];
  /** The routing grid. @default 0.25 @unit mm @exclusiveMinimum 0 @step 0.05 */
  grid?: number;
  /** Negotiation rounds before the strict round. @default 40 @minimum 0 @integer */
  rounds?: number;
}

/** What ripping up takes. */
export interface RipUpOptions {
  /** The nets whose tracks and vias are removed. @pick net @minItems 1 */
  nets: string[];
}

/** What setting a constraint takes: one element of the board's constraint model, written into the board file. */
export interface ConstrainOptions {
  /** The constraint's element. */
  constraint: "netclass" | "diffpair" | "group" | "keepout" | "thermal" | "bus" | "objective";
  /** Its name (the objective has none; a keep-out may have none). */
  name?: string;
  /** Its attributes as the element states them ({ "nets": ["P24"], "width": 0.5 }); its whole set, replacing the one there. */
  attributes?: Record<string, unknown>;
  /** Remove the constraint of this element and name instead. @default false */
  remove?: boolean;
}
