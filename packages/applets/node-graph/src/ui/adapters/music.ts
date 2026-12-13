"use client";

// Music adapter — wires the generic `makeOpGraphBinding` to the Music op-graph: the music registry + pure
// evaluation. `audio` ports summarize to a lightweight waveform (walk the render-tree for notes → a coarse
// energy envelope) and `midi` ports render as a mini piano-roll (the generic midi mapping reads the
// MidiSignal's absolute-beat notes directly). No AudioContext is touched — this is a preview, not playback.

import { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "../intl";
import { evaluateGraph } from "@commandagi/document/graph";
import type { OpGraph } from "@commandagi/document/graph/types";
import { createMusicRegistry } from "@commandagi/app-music/registry";
import type { AudioSignal, Note } from "@commandagi/app-music/types";
import type { NodeGraphBinding } from "../types";
import { makeOpGraphBinding, type OpGraphStore } from "./opgraph";

const WAVE_BUCKETS = 96;

/** Collect every note reachable through an audio render-tree (instrument/effect/track/mix), in absolute beats. */
function collectNotes(
  sig: AudioSignal | null | undefined,
  acc: (Note & { at: number })[] = [],
): (Note & { at: number })[] {
  if (!sig) return acc;
  switch (sig.kind) {
    case "instrument":
      acc.push(...sig.notes);
      break;
    case "effect":
      collectNotes(sig.input, acc);
      break;
    case "track":
      collectNotes(sig.input, acc);
      break;
    case "mix":
      for (const input of sig.inputs) collectNotes(input, acc);
      break;
  }
  return acc;
}

/** A coarse amplitude envelope over the note span — a believable, cheap "what does this bus sound like". */
function audioToWaveform(value: unknown): number[] | undefined {
  const notes = collectNotes(value as AudioSignal | null);
  if (!notes.length) return undefined;
  const end = notes.reduce((m, n) => Math.max(m, n.at + n.dur), 0) || 1;
  const buckets = new Array<number>(WAVE_BUCKETS).fill(0);
  for (const n of notes) {
    const from = Math.max(0, Math.floor((n.at / end) * WAVE_BUCKETS));
    const to = Math.min(WAVE_BUCKETS - 1, Math.floor(((n.at + n.dur) / end) * WAVE_BUCKETS));
    for (let i = from; i <= to; i++) buckets[i] = Math.min(1, buckets[i]! + (n.vel ?? 0.7));
  }
  // Mirror to a bipolar waveform so the renderer draws a real up/down trace.
  return buckets.map((v, i) => (i % 2 === 0 ? v : -v));
}

/**
 * A {@link NodeGraphBinding} over a Music document store (`{ graph, mutate }`). Same stable-identity bridge as
 * Draw: the binding is keyed to the stable `mutate` callback while a graph ref + effect feed live reads.
 */
export function useMusicBinding(store: OpGraphStore): NodeGraphBinding {
  const t = useTranslations("app.nodegraph.adapters");
  const registry = useMemo(() => createMusicRegistry(), []);
  const graphRef = useRef<OpGraph>(store.graph);
  graphRef.current = store.graph;
  const listeners = useRef(new Set<() => void>());

  useEffect(() => {
    for (const cb of listeners.current) cb();
  }, [store.graph]);

  return useMemo<NodeGraphBinding>(
    () =>
      makeOpGraphBinding({
        id: store.graph.id,
        title: (store.graph.meta?.name as string | undefined) ?? t("musicFallbackTitle"),
        getGraph: () => graphRef.current,
        registry,
        mutate: (fn) => store.mutate(fn),
        subscribe: (cb) => {
          listeners.current.add(cb);
          return () => listeners.current.delete(cb);
        },
        evaluate: (g) => evaluateGraph(g, registry, {}).outputs,
        audioToWaveform,
      }),
    // `store.mutate` is stable; graph read through `graphRef`; registry is memoized once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.mutate, registry],
  );
}
