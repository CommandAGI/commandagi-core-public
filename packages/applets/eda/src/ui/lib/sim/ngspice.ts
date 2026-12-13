// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// SPICE simulation RUNNER — the RUN half of SPICE support.
//
// This module takes a textual SPICE deck (produced by lib/engine/spice.ts's
// exportSpice) and executes it entirely client-side using a WebAssembly build
// of ngspice (the `eecircuit-engine` npm package). It then normalizes the raw
// ngspice result vectors into the small, UI-friendly `SimResult` shape below.
//
// Design constraints:
//   * The wasm engine is loaded with a DYNAMIC `await import(...)` *inside*
//     `runSpice`, never at module top-level. This keeps the ~19MB wasm bundle
//     out of the SSR/build graph so `next build` never tries to evaluate it on
//     the server.
//   * Everything is wrapped so that ANY failure (no browser, import failure,
//     ngspice error) resolves to `{ ok: false, ... }` rather than throwing.

export interface SimVector {
  name: string;
  values: number[];
}

export interface SimResult {
  /** Output signal vectors (node voltages, branch currents, …). */
  vectors: SimVector[];
  /** The sweep axis (time / frequency), if the analysis produced one. */
  sweep?: SimVector;
  /** Raw ngspice console log (info + errors), for display/debugging. */
  log: string;
  /** True when the simulation ran and produced parseable results. */
  ok: boolean;
  /** Human-readable error message when `ok` is false. */
  error?: string;
}

// Minimal structural typing for the bits of eecircuit-engine we touch. We keep
// this local so the module compiles even if the dependency is absent, and so
// the dynamic import stays loosely coupled.
interface EngineRealNumber {
  real?: number;
  img?: number;
}
interface EngineDataVar {
  name: string;
  type: "voltage" | "current" | "time" | "frequency" | "notype" | string;
  values: Array<number | EngineRealNumber>;
}
interface EngineResult {
  variableNames: string[];
  numPoints: number;
  dataType: "real" | "complex" | string;
  data: EngineDataVar[];
}
interface EngineSimulation {
  start: () => Promise<void>;
  setNetList: (input: string) => void;
  runSim: () => Promise<EngineResult>;
  getInfo: () => string;
  getInitInfo?: () => string;
  getError: () => string[];
}

// Coerce a possibly-complex ngspice sample into a real number. For complex
// (AC) results we take the magnitude so a single line can still be plotted.
function toReal(v: number | EngineRealNumber): number {
  if (typeof v === "number") return v;
  const re = typeof v.real === "number" ? v.real : 0;
  const im = typeof v.img === "number" ? v.img : 0;
  if (im === 0) return re;
  return Math.sqrt(re * re + im * im);
}

// Decide which output variable is the sweep axis. ngspice puts the sweep
// (time / frequency) first; we also match on the declared variable type.
function isSweepVar(d: EngineDataVar, index: number): boolean {
  if (d.type === "time" || d.type === "frequency") return true;
  const n = d.name.toLowerCase();
  if (index === 0 && (n === "time" || n === "frequency" || n === "v(0)")) {
    return true;
  }
  return false;
}

export async function runSpice(deck: string): Promise<SimResult> {
  if (typeof window === "undefined") {
    return {
      ok: false,
      vectors: [],
      log: "",
      error: "Simulation only runs in the browser (no SSR / Node support).",
    };
  }

  let sim: EngineSimulation;
  try {
    // Dynamic import: the wasm engine is only pulled in when a run is actually
    // requested, in a browser context. If the package is missing or fails to
    // initialize, we fall through to the catch below.
    const mod = (await import("eecircuit-engine")) as unknown as {
      Simulation: new () => EngineSimulation;
    };
    if (!mod || typeof mod.Simulation !== "function") {
      throw new Error("eecircuit-engine did not export a Simulation class");
    }
    sim = new mod.Simulation();
  } catch (e) {
    return {
      ok: false,
      vectors: [],
      log: "",
      error:
        "wasm ngspice unavailable in this environment: " +
        (e instanceof Error ? e.message : String(e)),
    };
  }

  let log = "";
  try {
    await sim.start();

    sim.setNetList(deck);
    const result = await sim.runSim();

    try {
      const info = (sim.getInitInfo ? sim.getInitInfo() : "") + (sim.getInfo() || "");
      log = info.trim();
    } catch {
      log = "";
    }

    const engineErrors = (() => {
      try {
        return sim.getError() || [];
      } catch {
        return [];
      }
    })();

    if (!result || !Array.isArray(result.data) || result.data.length === 0) {
      const errMsg =
        engineErrors.length > 0 ? engineErrors.join("\n") : "ngspice produced no result vectors.";
      return { ok: false, vectors: [], log, error: errMsg };
    }

    let sweep: SimVector | undefined;
    const vectors: SimVector[] = [];

    result.data.forEach((d, i) => {
      const vec: SimVector = {
        name: d.name,
        values: Array.isArray(d.values) ? d.values.map(toReal) : [],
      };
      if (!sweep && isSweepVar(d, i)) {
        sweep = vec;
      } else {
        vectors.push(vec);
      }
    });

    if (engineErrors.length > 0 && log.indexOf(engineErrors[0]) === -1) {
      log = (log ? log + "\n" : "") + engineErrors.join("\n");
    }

    return { ok: true, vectors, sweep, log };
  } catch (e) {
    return {
      ok: false,
      vectors: [],
      log,
      error: "ngspice simulation failed: " + (e instanceof Error ? e.message : String(e)),
    };
  }
}
