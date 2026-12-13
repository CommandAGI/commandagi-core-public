// SPICE simulation RUNNER — the genuine native tail. Takes a schematic (.kicad_sch) OR a raw SPICE deck,
// generates the deck with the EXACT isomorphic app-eda generator (eda/lib/export/spice-netlist), and
// executes it with a REAL `ngspice` binary in batch mode (`-b`). ngspice is a native C simulator that
// CANNOT run in a Cloudflare Worker — this service is the only place the platform can actually solve a
// circuit — so what an agent simulates headless matches what a user simulates in the browser (which feeds
// the identical deck to a wasm ngspice).
//
// We drive ngspice via a `.control` block that forces an ASCII rawfile (`set filetype=ascii`), `run`s the
// deck's analysis, and `write`s the result; we then parse that rawfile into UI-friendly vectors (node
// voltages / branch currents / the sweep axis). Everything is wrapped so ANY failure resolves to a
// structured error rather than throwing.
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SchDocument } from "@commandagi/app-eda/lib/model/sch-doc";
import {
  exportSpice,
  buildAnalysisCard,
  type SpiceAnalysis,
  type SpiceAnalysisParams,
} from "@commandagi/app-eda/lib/export/spice-netlist";

const NGSPICE_BIN = process.env.NGSPICE_BIN || "ngspice";
const RUN_TIMEOUT_MS = Number(process.env.EDA_EVAL_SPICE_TIMEOUT_MS || 60_000);

export interface SimVector {
  name: string;
  values: number[];
  /** Imaginary parts (AC / complex analyses only). */
  imag?: number[];
}

export interface SimulateRequest {
  /** A .kicad_sch document (mutually exclusive with spiceDeck). */
  schematic?: string;
  /** A ready-made SPICE deck (skips schematic → deck generation). */
  spiceDeck?: string;
  analysis?: SpiceAnalysis;
  params?: SpiceAnalysisParams;
  /** Deck title override. */
  title?: string;
}

export interface SimulateResult {
  ok: boolean;
  analysis: SpiceAnalysis;
  /** ngspice plot name, e.g. "Operating Point" / "Transient Analysis". */
  plotname: string;
  /** True when values are complex (AC): each vector carries `imag`. */
  complex: boolean;
  /** The output signal vectors (node voltages, branch currents, …). */
  vectors: SimVector[];
  /** The sweep axis (time / frequency / dc source), when the analysis produced one. */
  sweep?: SimVector;
  /** The exact SPICE deck that was run (device deck + analysis card). */
  deck: string;
  /** schematic → deck warnings (unmodeled parts, missing values, …). */
  warnings: string[];
  /** Raw ngspice console log (info + errors). */
  log: string;
  error?: string;
}

// ---- deck assembly ------------------------------------------------------

/** Wrap a deck (whose analysis dot-card is already present) so ngspice writes an ASCII rawfile. */
function makeRunnableDeck(deck: string, rawPath: string): string {
  const control = [".control", "set filetype=ascii", "run", `write ${rawPath}`, ".endc"].join("\n");
  // Insert the control block just before the final `.end` (case-insensitive, last occurrence).
  const idx = deck.toLowerCase().lastIndexOf(".end");
  if (idx < 0) return `${deck.trimEnd()}\n${control}\n.end\n`;
  return `${deck.slice(0, idx).trimEnd()}\n${control}\n.end\n`;
}

// ---- ngspice ASCII rawfile parser --------------------------------------

interface RawParse {
  plotname: string;
  complex: boolean;
  variables: string[];
  /** points[i][v] = { re, im } for point i, variable v. */
  points: { re: number; im: number }[][];
}

function parseComplexToken(tok: string): { re: number; im: number } {
  const comma = tok.indexOf(",");
  if (comma >= 0) return { re: Number(tok.slice(0, comma)), im: Number(tok.slice(comma + 1)) };
  return { re: Number(tok), im: 0 };
}

/** Parse an ngspice ASCII rawfile (the `set filetype=ascii` + `write` output). */
export function parseRawAscii(text: string): RawParse {
  const valuesMarker = text.indexOf("Values:");
  const header = valuesMarker >= 0 ? text.slice(0, valuesMarker) : text;
  const body = valuesMarker >= 0 ? text.slice(valuesMarker + "Values:".length) : "";

  const plotname = (header.match(/Plotname:\s*(.*)/) || [])[1]?.trim() || "";
  const flags = (header.match(/Flags:\s*(.*)/) || [])[1]?.trim() || "real";
  const complex = /complex/i.test(flags);
  const nVars = Number((header.match(/No\.\s*Variables:\s*(\d+)/i) || [])[1] || "0");
  const nPoints = Number((header.match(/No\.\s*Points:\s*(\d+)/i) || [])[1] || "0");

  // Variables block: lines between "Variables:" and "Values:", each "<idx>\t<name>\t<unit>".
  const variables: string[] = [];
  const varsMarker = header.indexOf("Variables:");
  if (varsMarker >= 0) {
    const varLines = header.slice(varsMarker + "Variables:".length).split("\n");
    for (const line of varLines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 2 && /^\d+$/.test(parts[0])) variables.push(parts[1]);
      if (variables.length >= nVars) break;
    }
  }

  // Values: a flat token stream. Each point is [pointIndex, val0, val1, …, val(nVars-1)].
  const tokens = body.split(/\s+/).filter((t) => t.length > 0);
  const points: { re: number; im: number }[][] = [];
  let cursor = 0;
  const totalPoints = nPoints || (nVars > 0 ? Math.floor(tokens.length / (nVars + 1)) : 0);
  for (let p = 0; p < totalPoints && cursor < tokens.length; p++) {
    cursor++; // discard the leading integer point index
    const row: { re: number; im: number }[] = [];
    for (let v = 0; v < nVars && cursor < tokens.length; v++) {
      row.push(parseComplexToken(tokens[cursor++]));
    }
    if (row.length === nVars) points.push(row);
  }

  return { plotname, complex, variables, points };
}

// ---- public entry point -------------------------------------------------

export async function simulate(req: SimulateRequest): Promise<SimulateResult> {
  const analysis: SpiceAnalysis = req.analysis || "op";
  const params = req.params || {};

  // 1) Build the SPICE deck (from a schematic, or use the caller's deck verbatim).
  let deck: string;
  let warnings: string[] = [];
  if (typeof req.spiceDeck === "string" && req.spiceDeck.trim()) {
    deck = req.spiceDeck;
    // If the caller's deck has no analysis dot-card, append one from analysis/params.
    if (!/^\s*\.(op|dc|tran|ac)\b/im.test(deck)) {
      const card = buildAnalysisCard(analysis, params);
      const idx = deck.toLowerCase().lastIndexOf(".end");
      deck =
        idx < 0
          ? `${deck.trimEnd()}\n${card}\n.end\n`
          : `${deck.slice(0, idx).trimEnd()}\n${card}\n.end\n`;
    }
  } else if (typeof req.schematic === "string" && req.schematic.trim()) {
    let doc: SchDocument;
    try {
      doc = SchDocument.parse(req.schematic);
    } catch (e) {
      return errorResult(
        analysis,
        `failed to parse schematic: ${String((e as Error)?.message || e)}`,
      );
    }
    const card = buildAnalysisCard(analysis, params);
    const out = exportSpice(doc, { analysis: card, title: req.title });
    deck = out.netlist;
    warnings = out.warnings;
  } else {
    return errorResult(analysis, "missing schematic or spiceDeck");
  }

  // 2) Run ngspice over the deck in a scratch dir.
  const dir = await mkdtemp(join(tmpdir(), "eda-spice-"));
  const deckPath = join(dir, "deck.cir");
  const rawPath = join(dir, "out.raw");
  const runnable = makeRunnableDeck(deck, rawPath);
  let log = "";
  try {
    await writeFile(deckPath, runnable, "utf8");
    log = await runNgspice(deckPath);

    let rawText = "";
    try {
      rawText = await readFile(rawPath, "utf8");
    } catch {
      return {
        ...errorResult(
          analysis,
          "ngspice produced no rawfile — the circuit may not converge (see log)",
        ),
        deck,
        warnings,
        log,
      };
    }

    const parsed = parseRawAscii(rawText);
    if (parsed.variables.length === 0 || parsed.points.length === 0) {
      return {
        ...errorResult(analysis, "ngspice rawfile had no data (see log)"),
        deck,
        warnings,
        log,
      };
    }

    // Column-major vectors, one per variable.
    const vectors: SimVector[] = parsed.variables.map((name, v) => {
      const values = parsed.points.map((row) => row[v].re);
      const vec: SimVector = { name, values };
      if (parsed.complex) vec.imag = parsed.points.map((row) => row[v].im);
      return vec;
    });

    // The sweep axis is the first variable for a multi-point analysis (time/frequency/dc source).
    const sweep = parsed.points.length > 1 && vectors.length > 0 ? vectors[0] : undefined;

    return {
      ok: true,
      analysis,
      plotname: parsed.plotname,
      complex: parsed.complex,
      vectors,
      sweep,
      deck,
      warnings,
      log,
    };
  } catch (e) {
    return { ...errorResult(analysis, String((e as Error)?.message || e)), deck, warnings, log };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function runNgspice(deckPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      NGSPICE_BIN,
      ["-b", deckPath],
      { timeout: RUN_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const log = `${stdout || ""}${stderr || ""}`;
        // ngspice exits non-zero on some warnings but still writes the rawfile; treat a hard spawn error
        // (ENOENT / timeout) as fatal, otherwise resolve with the log and let rawfile parsing decide.
        if (err && (err as NodeJS.ErrnoException).code === "ENOENT") {
          reject(new Error(`ngspice binary not found (${NGSPICE_BIN}) — install it in the image`));
          return;
        }
        if (err && (err as any).killed) {
          reject(new Error(`ngspice timed out after ${RUN_TIMEOUT_MS}ms`));
          return;
        }
        resolve(log);
      },
    );
  });
}

function errorResult(analysis: SpiceAnalysis, error: string): SimulateResult {
  return {
    ok: false,
    analysis,
    plotname: "",
    complex: false,
    vectors: [],
    deck: "",
    warnings: [],
    log: "",
    error,
  };
}
