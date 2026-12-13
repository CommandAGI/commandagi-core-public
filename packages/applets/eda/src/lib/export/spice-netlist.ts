// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// SPICE netlist exporter — the EXPORT (deck-generation) half of SPICE support, PROMOTED from
// deployments/platform/cloudflare/web-app-worker/src/editors/eda/lib/engine/spice.ts into app-eda as a PURE, isomorphic module.
//
// This module turns a SchDocument into a textual SPICE deck (an array of element cards, .model lines,
// an analysis line and a final ".end"). It maps the schematic's electrical netlist (from
// connectivity.computeNetlist) onto SPICE node names, and translates each placed symbol into a SPICE
// device card based on its reference-designator prefix (R, C, L, D, Q, V, I).
//
// It is PURE text — it never runs a simulation. The RUNNER half is the native tail: the headless
// eda-eval service (packages/applets/eda/eval) spawns real `ngspice -b` over this deck; the browser can feed
// the same deck to a wasm ngspice. Because the deck is generated identically on both, what an agent
// simulates headless matches what a user simulates in the editor.

import { SchDocument, SymbolInstance } from "../model/sch-doc";
import { computeNetlist } from "../engine/connectivity";
import { Netlist, NetlistNet } from "../model/types";
import { isGroundNet } from "../engine/ground";

export interface SpiceOptions {
  /** Analysis card, e.g. ".op" or ".tran 1u 5m". Defaults to ".op". */
  analysis?: string;
  /** Title line for the deck. Defaults to the document title or a generic. */
  title?: string;
}

export interface SpiceResult {
  /** The full SPICE deck as a single newline-joined string. */
  netlist: string;
  /** Non-fatal issues encountered while exporting (unmodeled parts, etc). */
  warnings: string[];
  /** Map of schematic net name -> SPICE node token. */
  nodeMap: Record<string, string>;
}

// ---- analysis directive builder ----------------------------------------

/** The analyses the eda-eval SPICE runner understands. */
export type SpiceAnalysis = "op" | "dc" | "tran" | "ac";

export interface SpiceAnalysisParams {
  // DC sweep: sweep `source` from `start` to `stop` in `step`.
  source?: string;
  start?: number | string;
  stop?: number | string;
  step?: number | string;
  // Transient: step through `tstop` at `tstep` (optional `tstart`, `tmax`).
  tstep?: number | string;
  tstop?: number | string;
  tstart?: number | string;
  tmax?: number | string;
  // AC sweep: `variation` points/decade over [fstart, fstop].
  variation?: "dec" | "oct" | "lin";
  points?: number;
  fstart?: number | string;
  fstop?: number | string;
}

/** Format an engineering value/number into a SPICE token (numbers pass through with metric parsing). */
function tok(v: number | string | undefined, fallback: string): string {
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : fallback;
  const parsed = parseValue(String(v));
  return parsed ?? String(v);
}

/**
 * Build the SPICE analysis dot-card for a requested analysis + params. Isomorphic and unit-tested — the
 * service and the browser build the identical directive, so a "tran" run means the same thing on both.
 */
export function buildAnalysisCard(
  analysis: SpiceAnalysis,
  params: SpiceAnalysisParams = {},
): string {
  switch (analysis) {
    case "op":
      return ".op";
    case "dc": {
      const src = (params.source || "").trim() || "V1";
      const start = tok(params.start, "0");
      const stop = tok(params.stop, "5");
      const step = tok(params.step, "0.1");
      return `.dc ${src} ${start} ${stop} ${step}`;
    }
    case "tran": {
      const tstep = tok(params.tstep, "1u");
      const tstop = tok(params.tstop, "1m");
      const rest: string[] = [];
      if (params.tstart !== undefined) rest.push(tok(params.tstart, "0"));
      if (params.tmax !== undefined) rest.push(tok(params.tmax, ""));
      return `.tran ${tstep} ${tstop}${rest.length ? " " + rest.join(" ") : ""}`.trimEnd();
    }
    case "ac": {
      const variation = (params.variation || "dec").toLowerCase();
      const points =
        params.points && Number.isFinite(params.points)
          ? Math.max(1, Math.round(params.points))
          : 10;
      const fstart = tok(params.fstart, "1");
      const fstop = tok(params.fstop, "1MEG");
      return `.ac ${variation} ${points} ${fstart} ${fstop}`;
    }
    default:
      return ".op";
  }
}

// ---- net-name -> SPICE node mapping -------------------------------------

// ONE ground table for the whole package. This file used to carry its own — which treated AGND and
// VSS as ordinary nodes while `lib/engine/netlist-circuit.ts` treated them as the reference, so the
// deck a user reads was not the circuit the MNA engine solved. See lib/engine/ground.ts.
const isGroundName = isGroundNet;

// Sanitize an arbitrary net name into a valid SPICE node token: keep
// alphanumerics and underscore, replace everything else with underscore.
// Collapse runs of underscores and trim them; guard against empty results.
function sanitizeNode(name: string): string {
  let s = name.replace(/[^A-Za-z0-9_]/g, "_").replace(/_+/g, "_");
  s = s.replace(/^_+/, "").replace(/_+$/, "");
  if (s === "") s = "N";
  // a bare leading digit (other than the ground "0") is legal in ngspice, but
  // keep node tokens readable; only "0" is reserved as the global ground.
  return s;
}

interface NodeAssignment {
  nodeMap: Record<string, string>; // net name -> spice node
  netByName: Map<string, NetlistNet>;
}

function assignNodes(netlist: Netlist): NodeAssignment {
  const nodeMap: Record<string, string> = {};
  const netByName = new Map<string, NetlistNet>();
  const used = new Set<string>();

  for (const net of netlist.nets) {
    netByName.set(net.name, net);
    let node: string;
    if (isGroundName(net.name)) {
      node = "0";
    } else {
      node = sanitizeNode(net.name);
      // avoid accidentally minting a second "0" ground from sanitization
      if (node === "0") node = "N0";
      // de-duplicate collisions produced by sanitization
      let candidate = node;
      let i = 1;
      while (used.has(candidate) && nodeMap[net.name] === undefined) {
        candidate = `${node}_${i++}`;
      }
      node = candidate;
    }
    if (node !== "0") used.add(node);
    nodeMap[net.name] = node;
  }
  return { nodeMap, netByName };
}

// Build ref -> ordered SPICE-node list from the netlist nodes. Pins are sorted
// by numeric pin number (falling back to lexical) so device terminal order is
// deterministic.
function pinNodesByRef(
  netlist: Netlist,
  nodeMap: Record<string, string>,
): Map<string, { pin: string; node: string }[]> {
  const byRef = new Map<string, { pin: string; node: string }[]>();
  for (const net of netlist.nets) {
    const node = nodeMap[net.name];
    for (const n of net.nodes) {
      let arr = byRef.get(n.ref);
      if (!arr) {
        arr = [];
        byRef.set(n.ref, arr);
      }
      arr.push({ pin: n.pin, node });
    }
  }
  for (const arr of byRef.values()) {
    arr.sort((a, b) => {
      const na = parseInt(a.pin, 10);
      const nb = parseInt(b.pin, 10);
      if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
      return a.pin.localeCompare(b.pin);
    });
  }
  return byRef;
}

// ---- value parsing ------------------------------------------------------

// Translate an engineering value string into a SPICE-acceptable value token.
// Handles:
//   - plain numbers ("100", "4.7", "1e3")
//   - metric suffixes: f p n u/µ m k meg/M g t  (NOTE: SPICE "M" == milli, so
//     a mega value must be emitted as "MEG")
//   - unit letters R/Ω (resistors), F (farad), H (henry) stripped
//   - RKM "4k7" style notation -> "4.7k"
// Returns null if no numeric content could be found.
function parseValue(raw: string): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (s === "" || s === "~") return null;

  // strip trailing unit words/symbols that carry no scale: ohm, Ω, F, H, etc.
  // (do this before suffix detection so "10kΩ" -> "10k")
  s = s.replace(/(ohms?|Ω|Ohm)/gi, "");

  // RKM / "4k7" notation: a scale letter used as the decimal point.
  // e.g. 4k7 -> 4.7k, 1R5 -> 1.5(ohm), 2M2 -> 2.2(MEG if mega-context)…
  // We only treat single-letter infix scales here.
  const rkm = s.match(/^(\d+)([RrKkMmUuµNnPpFfGgTtLl])(\d+)$/);
  if (rkm) {
    const [, a, letter, b] = rkm;
    const scale = letter;
    const num = `${a}.${b}`;
    return applyScale(num, scale);
  }

  // standard: number followed by optional scale suffix and optional unit.
  const m = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(meg|MEG|Meg|[fpnuµmkKgGtT])?/);
  if (!m) return null;
  const num = m[1];
  const suffix = m[2] || "";
  if (suffix === "") {
    // bare number — make sure it is actually numeric
    return /\d/.test(num) ? num : null;
  }
  return applyScale(num, suffix);
}

function applyScale(num: string, scale: string): string {
  switch (scale) {
    case "f":
      return `${num}f`;
    case "p":
    case "P":
      return `${num}p`;
    case "n":
    case "N":
      return `${num}n`;
    case "u":
    case "U":
    case "µ":
      return `${num}u`;
    case "m":
      return `${num}m`; // milli
    case "k":
    case "K":
      return `${num}k`;
    case "meg":
    case "MEG":
    case "Meg":
    case "M": // schematic "M" almost always means mega -> SPICE "MEG"
      return `${num}MEG`;
    case "g":
    case "G":
      return `${num}g`;
    case "t":
    case "T":
      return `${num}t`;
    case "R":
    case "r":
    case "L": // RKM "L"/"R" decimal-point markers carry no scale
    case "l":
      return num;
    default:
      return num;
  }
}

// ---- device emission ----------------------------------------------------

interface EmitState {
  cards: string[];
  models: Set<string>;
  warnings: string[];
}

function prefixOf(ref: string): string {
  const m = ref.match(/^([A-Za-z]+)/);
  return m ? m[1].toUpperCase() : "";
}

// Ensure a SPICE element name carries the right leading letter for its type.
// (KiCad refs already do for R/C/L/D/Q/V, but a generic part might not.)
function spiceName(ref: string, letter: string): string {
  return ref.toUpperCase().startsWith(letter) ? ref : letter + ref;
}

function emitComponent(
  inst: SymbolInstance,
  pins: { pin: string; node: string }[] | undefined,
  st: EmitState,
): void {
  const ref = inst.ref || "?";
  const prefix = prefixOf(ref);
  const value = inst.value || "";
  const nodes = (pins || []).map((p) => p.node);

  const need = (count: number): boolean => {
    if (nodes.length < count) {
      st.warnings.push(
        `${ref}: expected ${count} connected pin(s), found ${nodes.length} — emitting comment`,
      );
      st.cards.push(`* ${ref} ${value} (insufficient connectivity)`);
      return false;
    }
    return true;
  };

  const requireValue = (): string | null => {
    const v = parseValue(value);
    if (v === null) {
      st.warnings.push(`${ref}: missing or unparseable value "${value}"`);
    }
    return v;
  };

  switch (prefix) {
    case "R": {
      if (!need(2)) return;
      const v = requireValue() ?? "1k";
      st.cards.push(`${spiceName(ref, "R")} ${nodes[0]} ${nodes[1]} ${v}`);
      return;
    }
    case "C": {
      if (!need(2)) return;
      const v = requireValue() ?? "1u";
      st.cards.push(`${spiceName(ref, "C")} ${nodes[0]} ${nodes[1]} ${v}`);
      return;
    }
    case "L": {
      if (!need(2)) return;
      const v = requireValue() ?? "1m";
      st.cards.push(`${spiceName(ref, "L")} ${nodes[0]} ${nodes[1]} ${v}`);
      return;
    }
    case "D": {
      if (!need(2)) return;
      const model = "DMOD";
      st.models.add(`.model ${model} D`);
      st.cards.push(`${spiceName(ref, "D")} ${nodes[0]} ${nodes[1]} ${model}`);
      return;
    }
    case "Q": {
      if (!need(3)) return;
      const model = "QMOD";
      st.models.add(`.model ${model} NPN`);
      // ordered pins: KiCad BJT pins are typically 1=B,2=E,3=C but ordering is
      // by pin number above; SPICE BJT order is C B E. We pass the first three
      // sorted nodes; a precise pin-name mapping is left to the runner config.
      st.cards.push(`${spiceName(ref, "Q")} ${nodes[0]} ${nodes[1]} ${nodes[2]} ${model}`);
      return;
    }
    case "V": {
      if (!need(2)) return;
      const v = parseValue(value);
      const spec = v ?? value ?? "DC 0";
      st.cards.push(`${spiceName(ref, "V")} ${nodes[0]} ${nodes[1]} ${spec}`);
      return;
    }
    case "I": {
      if (!need(2)) return;
      const v = parseValue(value);
      const spec = v ?? value ?? "DC 0";
      st.cards.push(`${spiceName(ref, "I")} ${nodes[0]} ${nodes[1]} ${spec}`);
      return;
    }
    default: {
      // U / IC / connectors / anything we cannot model.
      st.warnings.push(`${ref}: no SPICE model for "${inst.libId}" (${value})`);
      st.cards.push(`* ${ref} ${value} (no SPICE model)`);
      return;
    }
  }
}

// ---- public entry point -------------------------------------------------


/**
 * THE ANALYSIS CARD THIS DECK WILL RUN — the ONE normalisation of `design.analysis`.
 *
 * It is exported because it was being done twice and differently. `stage-graph.ts` wrote
 * `design.analysis ?? ".op"` for both the deck it built and the protocol it authored, while this module
 * wrote `(opts?.analysis ?? ".op").trim() || ".op"`. For `analysis: ""` or `"   "` the two disagree: the
 * deck runs `.op` and `analysisOf("")` returns null, so the stage authors no protocol and the lowering
 * reports an unrecognised card for a deck that is a perfectly ordinary operating point.
 *
 * The `|| ".op"` here is exactly the silent default the stage-side ask deliberately refuses to make,
 * which is why it must not be duplicated: the plan and the netlist would describe different analyses.
 * One function, and both readers call it.
 */
export function spiceAnalysisCard(analysis: string | undefined): string {
  return (analysis ?? ".op").trim() || ".op";
}

export function exportSpice(doc: SchDocument, opts?: SpiceOptions): SpiceResult {
  const netlist = computeNetlist(doc);
  const { nodeMap } = assignNodes(netlist);
  const byRef = pinNodesByRef(netlist, nodeMap);

  const st: EmitState = { cards: [], models: new Set(), warnings: [] };

  // Iterate placed symbols (so every component is considered, including ones
  // absent from the netlist for lack of connections).
  for (const inst of doc.symbols()) {
    if (!inst.ref) continue;
    // skip power-flag / no-connect pseudo-symbols (no real device).
    const prefix = prefixOf(inst.ref);
    if (prefix === "" || prefix === "PWR" || prefix === "#") continue;
    emitComponent(inst, byRef.get(inst.ref), st);
  }

  const title = (opts?.title ?? doc.title ?? "").trim() || "KiCad SPICE export";
  const analysis = spiceAnalysisCard(opts?.analysis);

  const lines: string[] = [];
  // SPICE treats the first line as the title/comment line.
  lines.push(`* ${title}`);
  lines.push(...st.cards);
  for (const m of st.models) lines.push(m);
  lines.push(analysis);
  lines.push(".end");

  return {
    netlist: lines.join("\n") + "\n",
    warnings: st.warnings,
    nodeMap,
  };
}
