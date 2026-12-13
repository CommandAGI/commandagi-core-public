"use client";

// useMusicEngine: one engine for the editor's lifetime (KernelEngine.ts: the sound kernel on the audio thread), and
// its transport as React state. The editor gives it the song (`setSong`); the hook gives back where the transport is.

import { useEffect, useRef, useState } from "react";
import { browserHost } from "./browserHost";
import { KernelEngine, type TransportState } from "./KernelEngine";

export function useMusicEngine() {
  const ref = useRef<KernelEngine | null>(null);
  if (!ref.current && typeof window !== "undefined") ref.current = new KernelEngine(browserHost());
  const engine = ref.current;
  const [transport, setTransport] = useState<TransportState>({
    playing: false,
    positionBeats: 0,
    tempo: 120,
    bars: 8,
    beatsPerBar: 4,
    metronome: false,
    loop: true,
  });

  useEffect(() => {
    if (!engine) return;
    const unsub = engine.subscribe(setTransport);
    return () => {
      unsub();
    };
  }, [engine]);

  useEffect(() => {
    return () => {
      ref.current?.dispose();
      ref.current = null;
    };
  }, []);

  return { engine, transport };
}
