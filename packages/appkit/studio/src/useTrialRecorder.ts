"use client";

/**
 * THE TRIAL RECORDER — one mechanism for every studio: the shell samples what a trial emits whenever its clock
 * moves and appends it to that trial's own recording, from frame 0, uncapped, held in memory for the session.
 *
 * A recording is a list of instants (whole milliseconds) and, at each, the numeric readouts the trial emitted.
 * The pane reads an instant through the same call as reading now (`readouts(trial, doc, at)`), a sparkline reads
 * the tail of one channel (`series`), and the time rail reads how far it runs (`record`). A studio run is not
 * written as a file.
 */
import { useCallback, useEffect, useRef } from "react";
import type { StudioDocument, StudioReadout, StudioRecord, StudioTrial } from "@commandagi/primitives";
import type { StudioDefinition } from "@commandagi/appkit-ui/studio/types";

/** One trial's recording: instants in whole milliseconds (strictly increasing), and the values at each. */
export interface TrialRecording {
  ms: number[];
  values: Array<Record<string, number>>;
}

export interface TrialRecorder {
  /** How far a trial's recording runs, for the pane's time rail. Null until there are two frames. */
  record: (trial: StudioTrial, doc: StudioDocument) => StudioRecord | null;
  /** The trial's readouts, live or at a recorded instant. */
  readouts: (trial: StudioTrial, doc: StudioDocument, at?: number) => StudioReadout[];
  /** The last `count` recorded values of ONE channel, oldest first. An instant that did not emit it is absent. */
  series: (trial: StudioTrial, channelId: string, count: number) => number[];
}

/** The index of the recorded instant NEAREST `at` (binary search over a sorted list). */
export function nearestFrame(time: ArrayLike<number>, frames: number, at: number): number {
  let lo = 0;
  let hi = frames - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (time[mid]! < at) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(time[lo - 1]! - at) <= Math.abs(time[lo]! - at)) return lo - 1;
  return lo;
}

/** The last `count` values of one channel in a recording, oldest first. */
export function probeTail(rec: TrialRecording | null, channelId: string, count: number): number[] {
  if (!rec || count <= 0) return [];
  const out: number[] = [];
  for (let i = Math.max(0, rec.values.length - count); i < rec.values.length; i += 1) {
    const v = rec.values[i]![channelId];
    if (v !== undefined && Number.isFinite(v)) out.push(v);
  }
  return out;
}

/** One sample from a studio that only declares a clock. Only NUMERIC readouts are recordable. */
function sampleFromClock(
  definition: StudioDefinition,
  trial: StudioTrial,
  doc: StudioDocument,
): Array<{ t: number; values: Record<string, number> }> {
  const t = definition.clock?.(trial, doc);
  if (t === null || t === undefined || !Number.isFinite(t)) return [];
  const values: Record<string, number> = {};
  for (const r of definition.readouts(trial, doc)) {
    if (r.numeric !== undefined) values[r.id] = r.numeric;
  }
  return [{ t, values }];
}

export function useTrialRecorder(definition: StudioDefinition, doc: StudioDocument): TrialRecorder {
  const runs = useRef(new Map<string, TrialRecording>());

  // Recording happens in an effect, never during render.
  useEffect(() => {
    if (!definition.drainSamples && !definition.clock) return;
    for (const trial of doc.trials) {
      // A studio that records at its own rate hands over everything it produced; one that does not is sampled
      // when its clock moves. Never both: two sources would interleave two rates into one timeline.
      const samples = definition.drainSamples
        ? definition.drainSamples(trial, doc)
        : sampleFromClock(definition, trial, doc);
      for (const sample of samples) {
        if (!Number.isFinite(sample.t)) continue;
        const ms = Math.round(sample.t * 1000);
        let rec = runs.current.get(trial.id);
        if (!rec) runs.current.set(trial.id, (rec = { ms: [], values: [] }));
        const last = rec.ms.length ? rec.ms[rec.ms.length - 1]! : null;
        // An unchanged clock is not a new instant; a rewind is a reset, and a reset is a different run.
        if (last !== null && ms === last) continue;
        if (last !== null && ms < last) runs.current.set(trial.id, (rec = { ms: [], values: [] }));
        rec.ms.push(ms);
        rec.values.push({ ...sample.values });
      }
    }
    // A trial that is gone takes its recording with it; a new trial reusing the id must not inherit it.
    const live = new Set(doc.trials.map((tr) => tr.id));
    for (const id of [...runs.current.keys()]) if (!live.has(id)) runs.current.delete(id);
  }, [definition, doc]);

  const record = useCallback((trial: StudioTrial): StudioRecord | null => {
    const rec = runs.current.get(trial.id);
    if (!rec || rec.ms.length < 2) return null;
    return { t0: rec.ms[0]! / 1000, t1: rec.ms[rec.ms.length - 1]! / 1000, count: rec.ms.length };
  }, []);

  const readouts = useCallback(
    (trial: StudioTrial, d: StudioDocument, at?: number): StudioReadout[] => {
      const live = definition.readouts(trial, d);
      if (at === undefined) return live;
      const rec = runs.current.get(trial.id);
      if (!rec || rec.ms.length === 0) return live;
      const values = rec.values[nearestFrame(rec.ms, rec.ms.length, Math.round(at * 1000))]!;
      // Labels, units, groups and bands come from the live definition; only the numbers from the recording.
      return live.map((r) => {
        const recorded = values[r.id];
        if (recorded === undefined) {
          // Not a number, or not emitted then: this run does not say, and an em dash says that.
          const { numeric: _dropped, ...rest } = r;
          return { ...rest, value: "—" };
        }
        return { ...r, value: formatLike(r.value, recorded), numeric: recorded };
      });
    },
    [definition],
  );

  const series = useCallback(
    (trial: StudioTrial, channelId: string, count: number): number[] =>
      probeTail(runs.current.get(trial.id) ?? null, channelId, count),
    [],
  );

  return { record, readouts, series };
}

/** Render a recorded number the way the studio rendered the live one (taken from the live string's shape). */
function formatLike(live: string, value: number): string {
  if (/e[+-]?\d+$/i.test(live)) return value.toExponential(2);
  const dot = live.indexOf(".");
  const decimals = dot < 0 ? 0 : live.length - dot - 1;
  return value.toFixed(Math.min(6, decimals));
}
