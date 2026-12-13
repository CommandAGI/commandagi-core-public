import type { OpGraph } from "@commandagi/document/graph";
import { documentNetlist, readParts } from "../circuit";
import { checkCircuit } from "./erc";
import { circuitFromNetlist, refPrefix } from "../../lib/engine/netlist-circuit";
import { operatingPoint, transient } from "../../lib/engine/analysis";
import {
  CurrentSource,
  VoltageSource,
  waveformValue,
  type SourceWaveform,
} from "../../lib/engine/devices";
import { acNetworkFromNetlist } from "../../lib/engine/netlist-ac";
import { acSweep, entry, complexAbs, phaseDegrees } from "../../lib/engine/ac";

/** Excitation belongs to the electrical component, so saving only the schematic retains it. */
export interface SourceExcitation {
  acMagnitude: number;
  acPhase: number;
  waveform?: Extract<SourceWaveform, { kind: "sin" | "pulse" }>;
}
/** What a run of the sheet's circuit takes (its op panel, its agent tool: app-eda operations.ts). */
export interface SheetAnalysis {
  /** The analysis: the DC operating point, an AC sweep of the small-signal circuit, or a transient run. @default "dc" */
  kind: "dc" | "ac" | "transient";
  /** The first frequency of the sweep. @unit Hz @exclusiveMinimum 0 @default 10 @showIf {"kind": "ac"} @widget scientific */
  start?: number;
  /** The last frequency of the sweep. @unit Hz @exclusiveMinimum 0 @default 100000 @showIf {"kind": "ac"} @widget scientific */
  stop?: number;
  /** How many frequencies, spaced logarithmically. @integer @minimum 2 @maximum 2000 @default 101 @showIf {"kind": "ac"} */
  points?: number;
  /** How long the transient run lasts. @unit s @exclusiveMinimum 0 @default 0.01 @showIf {"kind": "transient"} @widget scientific */
  duration?: number;
  /** The longest time step of the transient run. @unit s @exclusiveMinimum 0 @default 0.00001 @showIf {"kind": "transient"} @widget scientific */
  step?: number;
}
/**
 * What a source's excitation takes, as one flat form (its op panel, its agent tool). A level is in volts for a
 * voltage source and in amperes for a current source.
 */
export interface ExcitationOptions {
  /** The independent voltage or current source. @pick source */
  source: string;
  /** The source's small-signal magnitude in an AC sweep. @minimum 0 @default 0 @widget scientific */
  acMagnitude?: number;
  /** The source's phase in an AC sweep. @unit ° @default 0 */
  acPhase?: number;
  /** The source's waveform in a transient run; a constant source keeps its DC value. @default "constant" */
  waveform?: "constant" | "sin" | "pulse";
  /** The level the sine swings around. @default 0 @showIf {"waveform": "sin"} @widget scientific */
  offset?: number;
  /** The sine's peak, from its offset. @default 1 @showIf {"waveform": "sin"} @widget scientific */
  amplitude?: number;
  /** The sine's frequency. @unit Hz @exclusiveMinimum 0 @default 1000 @showIf {"waveform": "sin"} @widget scientific */
  frequency?: number;
  /** The sine's phase at its start. @unit ° @default 0 @showIf {"waveform": "sin"} */
  phase?: number;
  /** The pulse's level before and after it. @default 0 @showIf {"waveform": "pulse"} @widget scientific */
  low?: number;
  /** The pulse's level while it is on. @default 5 @showIf {"waveform": "pulse"} @widget scientific */
  high?: number;
  /** The time before the waveform starts. @unit s @minimum 0 @default 0 @showIf {"waveform": ["sin", "pulse"]} @widget scientific */
  delay?: number;
  /** The time the pulse takes to rise. @unit s @exclusiveMinimum 0 @default 0.00001 @showIf {"waveform": "pulse"} @widget scientific */
  rise?: number;
  /** The time the pulse takes to fall. @unit s @exclusiveMinimum 0 @default 0.00001 @showIf {"waveform": "pulse"} @widget scientific */
  fall?: number;
  /** The time the pulse stays at its high level. @unit s @exclusiveMinimum 0 @default 0.001 @showIf {"waveform": "pulse"} @widget scientific */
  width?: number;
  /** The time from one pulse to the next; 0 is a single pulse. @unit s @minimum 0 @default 0.002 @showIf {"waveform": "pulse"} @widget scientific */
  period?: number;
}
export interface AnalysisTrace {
  name: string;
  values: number[];
  phase?: number[];
}
export interface SheetAnalysisResult {
  kind: SheetAnalysis["kind"];
  axis: number[];
  traces: AnalysisTrace[];
  method: string;
}
const finite = (value: number, name: string) => {
  if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number.`);
};
const positive = (value: number, name: string) => {
  finite(value, name);
  if (!(value > 0)) throw new Error(`${name} must be greater than zero.`);
};
const nonnegative = (value: number, name: string) => {
  finite(value, name);
  if (value < 0) throw new Error(`${name} must not be negative.`);
};
export function validateExcitation(source: SourceExcitation): void {
  nonnegative(source.acMagnitude, "AC magnitude");
  finite(source.acPhase, "AC phase");
  const w = source.waveform;
  if (!w) return;
  if (w.kind === "sin") {
    finite(w.vo, "Offset");
    finite(w.va, "Amplitude");
    positive(w.freq, "Frequency");
    nonnegative(w.td ?? 0, "Delay");
    finite(w.phaseDeg ?? 0, "Phase");
    if (w.theta !== undefined) nonnegative(w.theta, "Damping");
  } else if (w.kind === "pulse") {
    finite(w.v1, "Low level");
    finite(w.v2, "High level");
    nonnegative(w.td ?? 0, "Delay");
    positive(w.tr ?? 0, "Rise time");
    positive(w.tf ?? 0, "Fall time");
    positive(w.pw, "Pulse width");
    nonnegative(w.per ?? 0, "Period");
    if (w.per && w.per < (w.tr ?? 0) + w.pw + (w.tf ?? 0))
      throw new Error("Period must include the rise, pulse width and fall.");
  } else throw new Error("Unsupported transient waveform.");
}
export function sheetSources(graph: OpGraph) {
  return readParts(graph).filter((p) => ["V", "I"].includes(refPrefix(p.params.ref)));
}
export function sourceExcitation(graph: OpGraph, id: string): SourceExcitation {
  const part = sheetSources(graph).find((p) => p.node.id === id);
  if (!part) throw new Error("Select an independent voltage or current source.");
  return part.params.excitation ?? { acMagnitude: 0, acPhase: 0 };
}
/** A source's excitation as the flat form holds it. */
export function excitationOptions(graph: OpGraph, id: string): ExcitationOptions {
  const { acMagnitude, acPhase, waveform: w } = sourceExcitation(graph, id);
  const base = { source: id, acMagnitude, acPhase };
  if (w?.kind === "sin")
    return { ...base, waveform: "sin", offset: w.vo, amplitude: w.va, frequency: w.freq, delay: w.td ?? 0, phase: w.phaseDeg ?? 0 };
  if (w?.kind === "pulse")
    return { ...base, waveform: "pulse", low: w.v1, high: w.v2, delay: w.td ?? 0, rise: w.tr ?? 0, fall: w.tf ?? 0, width: w.pw, period: w.per ?? 0 };
  return { ...base, waveform: "constant" };
}
/** The excitation a flat form says. A number the form left out is NaN, so {@link validateExcitation} names it. */
export function excitationOf(o: ExcitationOptions): SourceExcitation {
  const n = (value: number | undefined) => value ?? NaN;
  const base = { acMagnitude: o.acMagnitude ?? 0, acPhase: o.acPhase ?? 0 };
  if (o.waveform === "sin")
    return { ...base, waveform: { kind: "sin", vo: n(o.offset), va: n(o.amplitude), freq: n(o.frequency), td: o.delay ?? 0, phaseDeg: o.phase ?? 0 } };
  if (o.waveform === "pulse")
    return { ...base, waveform: { kind: "pulse", v1: n(o.low), v2: n(o.high), td: o.delay ?? 0, tr: n(o.rise), tf: n(o.fall), pw: n(o.width), per: o.period ?? 0 } };
  return base;
}
export function editSourceExcitation(
  graph: OpGraph,
  id: string,
  source: SourceExcitation,
): OpGraph {
  sourceExcitation(graph, id);
  validateExcitation(source);
  const node = graph.nodes[id]!;
  return {
    ...graph,
    nodes: { ...graph.nodes, [id]: { ...node, inputs: { ...node.inputs, excitation: source } } },
  };
}
export function analyzeSheet(graph: OpGraph, options: SheetAnalysis): SheetAnalysisResult {
  const checks = checkCircuit(graph);
  if (checks.length) throw new Error(checks.map((c) => c.message).join("\n"));
  const netlist = documentNetlist(graph);
  // Conversion can supply a provisional fallback alongside a refusal. Never solve that fallback.
  const dc = circuitFromNetlist(netlist);
  const refuse = (unsupported: readonly { ref: string; reason: string }[]) => {
    if (unsupported.length)
      throw new Error(unsupported.map((c) => `${c.ref}: ${c.reason}`).join("\n"));
  };
  refuse(dc.unsupported);
  const sources = sheetSources(graph).map((p) => ({
    ref: p.params.ref,
    excitation: sourceExcitation(graph, p.node.id),
  }));
  for (const s of sources) validateExcitation(s.excitation);
  if (options.kind === "ac") {
    const { start = NaN, stop = NaN, points = NaN } = options;
    positive(start, "Start frequency");
    positive(stop, "Stop frequency");
    if (stop < start) throw new Error("Stop frequency must not precede start frequency.");
    if (!Number.isInteger(points) || points < 2 || points > 2000)
      throw new Error("Use 2 to 2000 sweep points.");
    if (!sources.some((s) => s.excitation.acMagnitude > 0))
      throw new Error("Set a nonzero AC magnitude on at least one source.");
    const ac = acNetworkFromNetlist(netlist, {
      drive: Object.fromEntries(
        sources.map((s) => [
          s.ref,
          { magnitude: s.excitation.acMagnitude, phaseDeg: s.excitation.acPhase },
        ]),
      ),
    });
    refuse(ac.unsupported);
    // Explicit logarithmic samples keep the entered point count exact across any frequency span.
    const axis = Array.from(
      { length: points },
      (_, i) => start * (stop / start) ** (i / (points - 1)),
    );
    const values = axis.map(
      (f) =>
        acSweep(ac.devices, ac.nodeCount, { kind: "linear", start: f, stop: f, points: 1 })
          .solutions[0]!,
    );
    return {
      kind: "ac",
      axis,
      method: "small-signal",
      traces: [...ac.nodeIndex].map(([name, index]) => ({
        name,
        values: values.map((v) => complexAbs(entry(v, index))),
        phase: values.map((v) => phaseDegrees(entry(v, index))),
      })),
    };
  }
  if (options.kind === "dc") {
    const result = operatingPoint(dc);
    return {
      kind: "dc",
      axis: [0],
      method: result.method,
      traces: [...dc.nodeIndex].map(([name, index]) => ({
        name,
        values: [index < 0 ? 0 : result.x[index]!],
      })),
    };
  }
  const { duration = NaN, step = NaN } = options;
  positive(duration, "Duration");
  positive(step, "Maximum step");
  if (step > duration) throw new Error("Maximum step must not exceed the duration.");
  if (duration / step > 20000)
    throw new Error("Use at most 20000 maximum-size steps per run.");
  const excitationByRef = new Map(sources.map((s) => [s.ref, s.excitation]));
  // A fresh circuit per analysis prevents capacitor/inductor history from leaking between runs.
  const circuit = {
    ...dc,
    devices: dc.devices.map((d) => {
      if (!(d instanceof VoltageSource || d instanceof CurrentSource)) return d;
      const waveform = excitationByRef.get(d.ref)?.waveform;
      const initial = waveform ? waveformValue(waveform, 0) : d.dc;
      return d instanceof VoltageSource
        ? new VoltageSource(d.ref, d.nodes[0]!, d.nodes[1]!, initial, waveform)
        : new CurrentSource(d.ref, d.nodes[0]!, d.nodes[1]!, initial, waveform);
    }),
  };
  // Resolve the shortest declared source feature even when a memoryless circuit has no LTE
  // estimate. Otherwise a whole pulse can fall between steps and disappear from the result.
  let resolvedStep = step;
  for (const { excitation } of sources) {
    const w = excitation.waveform;
    if (w?.kind === "sin") resolvedStep = Math.min(resolvedStep, 1 / (50 * w.freq));
    if (w?.kind === "pulse") resolvedStep = Math.min(resolvedStep, w.tr! / 4, w.tf! / 4, w.pw / 4);
  }
  if (duration / resolvedStep > 100000)
    throw new Error(
      "The source waveform needs more than 100000 steps. Shorten the run or increase its rise and fall times.",
    );
  const result = transient(circuit, { stop: duration, step: resolvedStep });
  return {
    kind: "transient",
    axis: result.points.map((p) => p.time),
    method: result.method,
    traces: [...dc.nodeIndex].map(([name, index]) => ({
      name,
      values: result.points.map((p) => (index < 0 ? 0 : p.x[index]!)),
    })),
  };
}
