"use client";
/**
 * The program's audio meters (Premiere's, at the right of the timeline): left and right peak bars on a dB scale, with
 * the peak held for a moment. They read the playback engine's master output while the sequence plays and fall to the
 * floor when it stops.
 */
import React, { useEffect, useRef } from "react";
import { cn } from "@commandagi/ui";
import { useEditor, useEditorStore } from "../state/store";
import { meterLevels } from "../core/meterSource";
import { useTranslations } from "../../messages";

const FLOOR = -60;
const MARKS = [0, -6, -12, -24, -48];
const frac = (db: number) => Math.max(0, Math.min(1, (db - FLOOR) / -FLOOR));

export function Meters({ orientation = "vertical", className }: { orientation?: "vertical"; className?: string }): React.ReactElement {
  const t = useTranslations("editors.video.mixer");
  const store = useEditorStore();
  const playing = useEditor((s) => s.playing);
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  const holds = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    let raf = 0;
    const level = [FLOOR, FLOOR];
    const hold = [FLOOR, FLOOR];
    const held = [0, 0];
    const draw = (now: number) => {
      const got = playing ? meterLevels(store) : null;
      for (const ch of [0, 1]) {
        const db = got ? Math.max(FLOOR, got[ch]!) : FLOOR;
        // Fast attack, slow fall (about 20 dB a second), as a peak meter does.
        level[ch] = db > level[ch]! ? db : Math.max(db, level[ch]! - 0.35);
        if (level[ch]! >= hold[ch]! || now - held[ch]! > 1200) (hold[ch] = level[ch]!, (held[ch] = now));
        const bar = bars.current[ch], mark = holds.current[ch];
        if (bar) bar.style.height = `${(1 - frac(level[ch]!)) * 100}%`;
        if (mark) (mark.style.bottom = `${frac(hold[ch]!) * 100}%`, (mark.style.opacity = hold[ch]! > FLOOR + 1 ? "1" : "0"));
      }
      if (playing || level.some((l) => l > FLOOR + 0.5)) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [playing, store]);
  return (
    <div className={cn("flex min-h-0 items-stretch gap-1", orientation === "vertical" && "flex-row", className)} role="img" aria-label={t("meters")} data-meters="">
      {[0, 1].map((ch) => (
        <span key={ch} className="relative w-2 overflow-hidden rounded-[1px]" style={{ background: "linear-gradient(to top, var(--good) 0%, var(--good) 80%, var(--warn) 90%, var(--bad) 100%)" }}>
          {/* The unlit part of the bar covers the scale from the top down to the level. */}
          <span ref={(el) => void (bars.current[ch] = el)} className="bg-panel-3 absolute inset-x-0 top-0" style={{ height: "100%" }} />
          <span ref={(el) => void (holds.current[ch] = el)} className="bg-text absolute inset-x-0 h-px opacity-0" />
        </span>
      ))}
      <span className="text-muted relative w-5 font-mono text-[8.5px] tabular-nums" aria-hidden>
        {MARKS.map((m) => (
          <span key={m} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${frac(m) * 100}%` }}>
            {m}
          </span>
        ))}
      </span>
    </div>
  );
}
