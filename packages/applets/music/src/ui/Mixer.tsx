"use client";

// The mixer, a panel of the right dock: a channel strip per track (pan, fader beside its peak meter, the level in dB,
// mute and solo) and the master strip, which also reads the song's loudness (momentary, short-term and integrated
// LUFS, EBU R 128). A fader sets the track node's `volumeDb`. Each track's inserts are in the inspector, under the
// track.

import { useEffect, useRef, useState } from "react";
import { cn } from "@commandagi/ui";
import { setMasterParams, setTrackParams, type LoudnessReading, type MasterParams, type TrackView } from "@commandagi/app-music";
import type { KernelEngine } from "./engine/KernelEngine";
import { MINI_RANGE, formatDb, trackColor, type Mutate, type Selection } from "./shared";
import { useTranslations } from "../messages";

const DB_MIN = -60;
const DB_MAX = 6;
const toFraction = (db: number) => (Math.max(DB_MIN, Math.min(DB_MAX, db)) - DB_MIN) / (DB_MAX - DB_MIN);

/** Peak levels of the strips, read from the engine each frame while it plays; they fall back slowly. */
function useLevels(engine: KernelEngine | null, playing: boolean) {
  const [levels, setLevels] = useState<{ master: number; tracks: Record<string, number> }>({ master: 0, tracks: {} });
  const held = useRef(levels);
  useEffect(() => {
    if (!engine || !playing) {
      held.current = { master: 0, tracks: {} };
      setLevels(held.current);
      return;
    }
    let raf = 0;
    const fall = (now: number, before = 0) => Math.max(now, before * 0.9);
    const frame = () => {
      const l = engine.levels();
      const tracks: Record<string, number> = {};
      for (const [id, v] of Object.entries(l.tracks)) tracks[id] = fall(v, held.current.tracks[id]);
      held.current = { master: fall(l.master, held.current.master), tracks };
      setLevels(held.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [engine, playing]);
  return levels;
}

/** The master's loudness, read from the engine five times a second while it plays (it holds when it stops). */
function useLoudness(engine: KernelEngine | null, playing: boolean): LoudnessReading | null {
  const [reading, setReading] = useState<LoudnessReading | null>(() => engine?.loudness() ?? null);
  useEffect(() => {
    if (!engine || !playing) return;
    const id = setInterval(() => setReading(engine.loudness()), 200);
    return () => clearInterval(id);
  }, [engine, playing]);
  return reading;
}

const lufsText = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : "–∞");

export function Mixer({
  tracks,
  master,
  sel,
  setSel,
  mutate,
  canEdit,
  engine,
  playing,
}: {
  tracks: TrackView[];
  master: MasterParams;
  sel: Selection;
  setSel: (s: Selection) => void;
  mutate: Mutate;
  canEdit: boolean;
  engine: KernelEngine | null;
  playing: boolean;
}) {
  const t = useTranslations("editors.music.mixer");
  const levels = useLevels(engine, playing);
  const loudness = useLoudness(engine, playing);
  const anySolo = tracks.some((tv) => tv.track.solo);
  const selectedTrack = sel?.kind === "track" ? sel.id : null;
  return (
    <div role="region" aria-label={t("title")} data-mixer="" className="flex h-full min-h-[320px] gap-px overflow-x-auto">
      {tracks.map((tv) => (
        <Strip
          key={tv.trackId}
          name={tv.track.name}
          color={trackColor(tv.track.colorIndex)}
          volumeDb={tv.track.volumeDb}
          pan={tv.track.pan}
          level={levels.tracks[tv.trackId] ?? 0}
          selected={selectedTrack === tv.trackId}
          dimmed={tv.track.mute || (anySolo && !tv.track.solo)}
          canEdit={canEdit}
          onSelect={() => setSel({ kind: "track", id: tv.trackId })}
          onVolume={(v) => mutate((g) => setTrackParams(g, tv.trackId, { volumeDb: v }))}
          onPan={(v) => mutate((g) => setTrackParams(g, tv.trackId, { pan: v }))}
          mute={tv.track.mute}
          solo={tv.track.solo}
          onMute={() => mutate((g) => setTrackParams(g, tv.trackId, { mute: !tv.track.mute }))}
          onSolo={() => mutate((g) => setTrackParams(g, tv.trackId, { solo: !tv.track.solo }))}
        />
      ))}
      <Strip
        name={t("master")}
        volumeDb={master.volumeDb}
        level={levels.master}
        selected={sel?.kind === "master"}
        canEdit={canEdit}
        onSelect={() => setSel({ kind: "master" })}
        onVolume={(v) => mutate((g) => setMasterParams(g, { volumeDb: v }))}
        master
        loudness={loudness}
      />
    </div>
  );
}

function Strip({
  name,
  color,
  volumeDb,
  pan,
  level,
  selected,
  dimmed,
  canEdit,
  onSelect,
  onVolume,
  onPan,
  mute,
  solo,
  onMute,
  onSolo,
  master,
  loudness,
}: {
  loudness?: LoudnessReading | null;
  name: string;
  color?: string;
  volumeDb: number;
  pan?: number;
  level: number;
  selected: boolean;
  dimmed?: boolean;
  canEdit: boolean;
  onSelect: () => void;
  onVolume: (db: number) => void;
  onPan?: (v: number) => void;
  mute?: boolean;
  solo?: boolean;
  onMute?: () => void;
  onSolo?: () => void;
  master?: boolean;
}) {
  const t = useTranslations("editors.music.mixer");
  return (
    <div
      data-strip={name}
      onPointerDown={onSelect}
      className={cn("flex w-[60px] shrink-0 flex-col items-stretch gap-1.5 pb-2", selected ? "bg-panel-2" : "bg-panel", master && "border-line ml-auto border-l")}
    >
      <div className="h-[3px]" style={{ background: color ?? "var(--text-soft)" }} />
      <div className={cn("truncate px-1 text-center text-[11px]", master ? "text-text-strong font-semibold" : "text-text")} title={name}>
        {name}
      </div>
      {onPan ? (
        <label className="flex flex-col items-center gap-0.5 px-1.5" onPointerDown={(e) => e.stopPropagation()}>
          <input
            type="range"
            min={-100}
            max={100}
            value={Math.round((pan ?? 0) * 100)}
            disabled={!canEdit}
            aria-label={t("pan", { name })}
            onChange={(e) => onPan(Number(e.target.value) / 100)}
            onDoubleClick={() => onPan(0)}
            className={`${MINI_RANGE} w-full`}
          />
          <span className="text-muted font-mono text-[9.5px] tabular-nums">{panLabel(pan ?? 0)}</span>
        </label>
      ) : (
        <div className="h-[22px]" />
      )}
      <div className={cn("flex min-h-[140px] flex-1 justify-center gap-1.5", dimmed && "opacity-40")}>
        <Fader value={volumeDb} disabled={!canEdit} label={t("volume", { name })} onChange={onVolume} />
        <Meter level={level} />
      </div>
      <div className="text-text-soft text-center font-mono text-[10px] tabular-nums">{formatDb(volumeDb)}</div>
      {loudness && (
        <dl data-loudness="" aria-label={t("loudness")} className="text-text-soft grid grid-cols-[auto_1fr] gap-x-1 px-1.5 font-mono text-[9.5px] leading-[13px] tabular-nums">
          {(["momentary", "shortTerm", "integrated"] as const).map((k) => (
            <div key={k} className="contents" title={t(`lufs.${k}`)} data-lufs={k}>
              <dt className="text-muted">{t(`lufs.${k}Short`)}</dt>
              <dd className="text-right">{lufsText(loudness[k])}</dd>
            </div>
          ))}
          <div className="text-muted col-span-2 text-center">LUFS</div>
          <div className="contents" title={t("lufs.truePeak")} data-lufs="truePeak">
            <dt className="text-muted">{t("lufs.truePeakShort")}</dt>
            <dd className="text-right">{lufsText(loudness.truePeak)}</dd>
          </div>
          <div className="text-muted col-span-2 text-center">dBTP</div>
        </dl>
      )}
      {onMute && onSolo ? (
        <div className="flex justify-center gap-1" onPointerDown={(e) => e.stopPropagation()}>
          <MS label="M" name={t("mute", { name })} on={!!mute} disabled={!canEdit} onClick={onMute} />
          <MS label="S" name={t("solo", { name })} on={!!solo} disabled={!canEdit} onClick={onSolo} />
        </div>
      ) : (
        <div className="h-[18px]" />
      )}
    </div>
  );
}

function panLabel(v: number) {
  if (Math.abs(v) < 0.005) return "C";
  return v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`;
}

/** A vertical fader: drag the cap or click the track; arrows step 0.5 dB (Shift 3 dB); double-click goes to 0 dB. */
function Fader({ value, disabled, label, onChange }: { value: number; disabled: boolean; label: string; onChange: (db: number) => void }) {
  const drag = useRef(false);
  const set = (clientY: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, 1 - (clientY - r.top) / r.height));
    onChange(Math.round((DB_MIN + f * (DB_MAX - DB_MIN)) * 2) / 2);
  };
  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={DB_MIN}
      aria-valuemax={DB_MAX}
      aria-valuenow={value}
      aria-valuetext={`${formatDb(value)} dB`}
      className={cn("relative w-4 touch-none select-none", !disabled && "cursor-ns-resize")}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (disabled) return;
        drag.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        set(e.clientY, e.currentTarget);
      }}
      onPointerMove={(e) => drag.current && set(e.clientY, e.currentTarget)}
      onPointerUp={() => (drag.current = false)}
      onDoubleClick={() => !disabled && onChange(0)}
      onKeyDown={(e) => {
        if (disabled || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        const d = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 3 : 0.5);
        onChange(Math.max(DB_MIN, Math.min(DB_MAX, value + d)));
      }}
    >
      <span className="bg-line absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 rounded-full" />
      <span className="bg-line-strong absolute left-0 h-px w-full" style={{ top: `${(1 - toFraction(0)) * 100}%` }} />
      <span
        className="border-line-strong bg-panel-2 absolute left-1/2 h-[18px] w-4 -translate-x-1/2 rounded-[2px] border"
        style={{ top: `calc(${(1 - toFraction(value)) * 100}% - 9px)` }}
      >
        <span className="bg-text-strong absolute inset-x-0.5 top-1/2 h-px" />
      </span>
    </div>
  );
}

/** A peak meter in dB, green up to -6, then warn, then bad over 0 dB. */
function Meter({ level }: { level: number }) {
  const db = level > 0 ? 20 * Math.log10(level) : DB_MIN;
  const f = toFraction(db);
  return (
    <div aria-hidden className="bg-canvas relative w-[5px] overflow-hidden rounded-[1px]" data-meter={db.toFixed(1)}>
      <span
        className="absolute inset-x-0 bottom-0"
        style={{
          height: `${f * 100}%`,
          background: `linear-gradient(to top, var(--good) 0 ${(toFraction(-6) / Math.max(f, 0.001)) * 100}%, var(--warn) 0 ${(toFraction(0) / Math.max(f, 0.001)) * 100}%, var(--bad) 0)`,
        }}
      />
    </div>
  );
}

function MS({ label, name, on, disabled, onClick }: { label: string; name: string; on: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={on}
      title={name}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "grid h-[18px] w-[18px] place-items-center rounded-sm text-[10px] font-semibold",
        on ? (label === "M" ? "bg-warn text-canvas" : "bg-accent text-accent-on") : "text-muted hover:text-text border-line border",
      )}
    >
      {label}
    </button>
  );
}
