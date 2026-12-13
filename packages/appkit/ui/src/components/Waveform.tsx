"use client";
import * as React from "react";
import { cn } from "../cn";

/**
 * Realtime animated audio waveform — the visual of the thread's shared "sound space" in voice
 * mode. With a live `analyser` it renders amplitude-reactive bars (emphasized at the center) and a
 * soft glow that breathes with the overall level; without one it falls back to a tasteful idle
 * shimmer. This is what the chat input bar dissolves into when voice mode turns on.
 */
export function Waveform({
  active = true,
  analyser,
  bars = 64,
  className,
  color = "var(--accent)",
}: {
  active?: boolean;
  analyser?: AnalyserNode | null;
  bars?: number;
  className?: string;
  color?: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const raf = React.useRef<number | undefined>(undefined);

  React.useEffect(() => {
    if (!analyser || !ref.current) return;
    const el = ref.current;
    const data = new Uint8Array(analyser.frequencyBinCount);
    const children = Array.from(el.children) as HTMLElement[];
    const n = children.length;

    // Frequency bins are LINEAR (~187 Hz each at fftSize 256), but voice energy is concentrated in
    // the low bins (fundamentals + harmonics under ~4 kHz). A linear bin→bar mapping dumps all of
    // that onto the leftmost bars and leaves the rest flat. Map bars across the spectrum
    // GEOMETRICALLY (log frequency) instead, so the voiceprint spreads across the full width, and
    // add a mild high-frequency tilt to counter the natural spectral rolloff toward the right.
    const minBin = 1;
    const maxBin = Math.max(minBin + 1, data.length - 1);
    // Geometric bin edges, one per bar boundary (n + 1 edges).
    const edges = Array.from(
      { length: n + 1 },
      (_, i) => minBin * Math.pow(maxBin / minBin, i / n),
    );

    const tick = () => {
      analyser.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < n; i++) {
        // Average every bin that falls in this bar's geometric slice (≥1 bin once edges spread out).
        const lo = Math.floor(edges[i] ?? minBin);
        const hi = Math.max(lo + 1, Math.floor(edges[i + 1] ?? maxBin));
        let acc = 0;
        let count = 0;
        for (let b = lo; b < hi && b < data.length; b++) {
          acc += data[b] ?? 0;
          count++;
        }
        const f = n > 1 ? i / (n - 1) : 0;
        // High-frequency tilt: lift the right bars to offset voice's downward spectral slope.
        const tilt = 1 + 1.1 * f;
        const v = Math.min(1, (acc / Math.max(1, count) / 255) * tilt);
        sum += v;
        // Gentle center emphasis keeps it reading as a focused, symmetric voiceprint.
        const center = 1 - Math.abs(i - (n - 1) / 2) / (n / 2);
        const h = Math.max(0.08, v * (0.65 + 0.35 * center));
        const bar = children[i];
        if (bar) bar.style.transform = `scaleY(${h.toFixed(3)})`;
      }
      const avg = sum / n;
      el.style.setProperty("--wave-glow", `${Math.min(1, avg * 1.6).toFixed(3)}`);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [analyser]);

  return (
    <div
      ref={ref}
      aria-hidden
      className={cn("flex h-12 items-center justify-center gap-[2px]", className)}
      style={{
        filter:
          "drop-shadow(0 0 calc(var(--wave-glow, 0.2) * 14px) color-mix(in oklab, var(--accent) 70%, transparent))",
        ["--wave-glow" as keyof React.CSSProperties as string]: "0.2",
      }}
    >
      {Array.from({ length: bars }).map((_, i) => (
        <span
          key={i}
          className="rounded-pill w-[3px] origin-center"
          style={{
            height: "100%",
            background: `linear-gradient(to bottom, color-mix(in oklab, ${color} 55%, transparent), ${color}, color-mix(in oklab, ${color} 55%, transparent))`,
            opacity: active ? 0.95 : 0.3,
            // Rest flat-and-low; the live analyser drives the bars. No scripted idle pattern.
            transform: "scaleY(0.12)",
            transition: analyser ? "transform 70ms ease-out" : undefined,
          }}
        />
      ))}
    </div>
  );
}
