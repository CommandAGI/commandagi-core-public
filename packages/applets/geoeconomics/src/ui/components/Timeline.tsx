"use client";
// The bottom TIMELINE — time is a first-class workspace dimension. Scrub / play / step through months;
// scenario-event markers appear on the track when a scenario is active. Timeline state persists into
// .view / .workspace. Playback advances the store's `current`, which re-evaluates every layer + chart.

import { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "../intl";
import { Icons, IconButton, cn } from "@commandagi/ui";
import { useGeo, useGeoStore } from "../lib/store";
import { geoTypeForPath, type EventData } from "@commandagi/app-geoeconomics/schemas";

function monthList(start: string, end: string): string[] {
  const s = new Date(start.length <= 7 ? start + "-01" : start);
  const e = new Date(end.length <= 7 ? end + "-01" : end);
  const out: string[] = [];
  const d = new Date(s);
  while (d <= e && out.length < 400) {
    out.push(d.toISOString().slice(0, 7));
    d.setMonth(d.getMonth() + 1);
  }
  return out.length ? out : [start.slice(0, 7)];
}

export function Timeline() {
  const t = useTranslations("app.geo.timeline");
  const range = useGeo((s) => s.timeline.range);
  const current = useGeo((s) => s.timeline.current);
  const playing = useGeo((s) => s.timeline.playing);
  const setTime = useGeo((s) => s.setTime);
  const setPlaying = useGeo((s) => s.setPlaying);
  const activeScenario = useGeo((s) => s.activeScenario);
  const cache = useGeo((s) => s.cache);
  const shockEvent = useGeo((s) => s.shockEvent);
  const armShockEvent = useGeo((s) => s.armShockEvent);
  const geoStore = useGeoStore();

  const months = useMemo(() => monthList(range.start, range.end), [range]);
  const idx = Math.max(
    0,
    months.findIndex((m) => m >= current.slice(0, 7)),
  );

  // Playback tick.
  const timer = useRef<number | null>(null);
  useEffect(() => {
    if (!playing) return;
    timer.current = window.setInterval(() => {
      const cur = geoStore.getState().timeline.current.slice(0, 7);
      const i = months.findIndex((m) => m >= cur);
      const next = i + 1;
      if (next >= months.length) {
        geoStore.getState().setPlaying(false);
      } else {
        geoStore.getState().setTime(months[next]!);
      }
    }, 600);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [playing, months, geoStore]);

  // Event markers from the active scenario.
  const markers = useMemo(() => {
    if (!activeScenario) return [] as { pos: number; label: string; path: string }[];
    const scenEntry = cache[activeScenario];
    if (!scenEntry || !("ok" in scenEntry) || !scenEntry.ok) return [];
    const out: { pos: number; label: string; path: string }[] = [];
    for (const [path, entry] of Object.entries(cache)) {
      if (geoTypeForPath(path) !== "event" || !("ok" in entry) || !entry.ok) continue;
      const ev = entry.file.data as EventData;
      const mIdx = months.findIndex((m) => m >= ev.start.slice(0, 7));
      if (mIdx >= 0) out.push({ pos: mIdx / (months.length - 1 || 1), label: ev.eventType, path });
    }
    return out;
  }, [activeScenario, cache, months]);

  return (
    // ONE row, sized to its content. The timeline docks at the foot of the grid rather than filling a
    // resizable bottom pane, so it takes the height a transport needs and gives the rest back to the maps
    // it is scrubbing — it was previously stretching a single row of controls over 240px of empty panel.
    <div className="flex flex-col justify-center px-3 py-1.5">
      <div className="flex items-center gap-2">
        <IconButton
          size="sm"
          aria-label={playing ? t("pause") : t("play")}
          onClick={() => setPlaying(!playing)}
        >
          {playing ? <Icons.Pause className="h-5 w-5" /> : <Icons.Play className="h-5 w-5" />}
        </IconButton>
        <IconButton
          size="sm"
          aria-label={t("stepBack")}
          onClick={() => setTime(months[Math.max(0, idx - 1)]!)}
        >
          <Icons.ChevronLeft className="h-5 w-5" />
        </IconButton>
        <IconButton
          size="sm"
          aria-label={t("stepForward")}
          onClick={() => setTime(months[Math.min(months.length - 1, idx + 1)]!)}
        >
          <Icons.ChevronRight className="h-5 w-5" />
        </IconButton>
        <span className="text-text-strong ml-1 min-w-[5rem] text-sm font-medium tabular-nums">
          {months[idx]}
        </span>
        <div className="relative min-w-0 flex-1">
          <input
            type="range"
            min={0}
            max={months.length - 1}
            value={idx}
            onChange={(e) => setTime(months[Number(e.target.value)]!)}
            className="w-full accent-[var(--accent,#000)]"
            aria-label={t("track")}
          />
          {/* Event markers overlaid on the track. */}
          {/* A marker is a shock. Pressing one arms it: the next places clicked on the globe become its targets. */}
          {markers.map((m, i) => {
            const armed = shockEvent === m.path;
            return (
              <button
                key={i}
                type="button"
                aria-pressed={armed}
                title={armed ? t("shockDisarm", { type: m.label }) : t("shockArm", { type: m.label })}
                onClick={() => armShockEvent(armed ? null : m.path)}
                className={cn(
                  "absolute top-1/2 h-3 -translate-y-1/2 rounded",
                  armed ? "bg-accent w-1.5" : "bg-warn w-0.5",
                )}
                style={{ left: `${m.pos * 100}%` }}
              />
            );
          })}
        </div>
        <span className="text-muted text-xs tabular-nums">
          {range.start.slice(0, 4)}–{range.end.slice(0, 4)}
        </span>
      </div>
    </div>
  );
}
