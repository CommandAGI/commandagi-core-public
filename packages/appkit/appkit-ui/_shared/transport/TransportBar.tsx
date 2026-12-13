"use client";

/**
 * TransportBar — THE animation bar. One control, every editor.
 *
 * Four surfaces had independently grown a time control: the video NLE's preview transport, the 3D
 * timeline's toolbar, the DAW's transport, and the experiment studios' speed pill. They diverged in
 * look (three different button shapes), in behaviour (only one of them stepped by a frame; two had no
 * loop; one had no readout) and in keyboard handling (video bound space/arrows/Home/End, music bound
 * only space, 3D bound nothing). Moving between editors meant relearning the same control.
 *
 * ── WHAT THIS COMPONENT OWNS (and no editor may re-decide) ──────────────────────────────────────────
 *   · the transport cluster and its order — start · step back · play/pause · step forward · end · loop
 *   · playhead behaviour: seeking always pauses first, so a step never fights the playback loop
 *   · scrubbing: a pointer drag on the rail, CLAMPED at both ends (`timeAxis.pxToTime`)
 *   · the current-time readout's placement and its `position / total` shape
 *   · keyboard: space play/pause, ←/→ step, shift+←/→ coarse, Home/End, L loop, ±  zoom
 *   · the look: monochrome, `--accent` only, glass-safe, ≥44px touch targets, both themes
 *
 * ── WHAT EACH DOMAIN SUPPLIES ───────────────────────────────────────────────────────────────────────
 *   · `format` — its own {@link TimeFormat}. Seconds for 3D, timecode for video, bars·beats for the
 *     DAW, pages for a drawing played in order. This is the ONLY thing that knows what the number on
 *     the axis means, which is what stops one domain's units leaking into another's.
 *   · `range` — its own extent, or `null` for a live surface that HAS no authored end (see below).
 *   · `lane` — its own track/clip/keyframe content, drawn at the bar's own pixels-per-unit.
 *   · `leading` / `trailing` — its own domain controls (a DAW's tempo, a timeline's "add track").
 *
 * ── THE LIVE CASE (`range: null`) ───────────────────────────────────────────────────────────────────
 * An experiment studio runs a solver. There is no authored duration, no keyframe, and therefore no
 * position to scrub to — the only temporal control that means anything is "how fast is wall clock".
 * So a null range renders the transport WITHOUT a playhead, a scrubber or a readout, and pairs it with
 * the `rate` multiplier. That is a real difference in what the domain can do, stated in the props,
 * rather than a scrubber that would sit there doing nothing.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Icons, cn } from "@commandagi/ui";

import { fmtNumber, track } from "../../host";
import { useTranslations } from "../../messages";
import {
  clampTime,
  clampZoom,
  fractionToTime,
  stepTime,
  timeToFraction,
  type TimeRange,
} from "./timeAxis";
import type { TimeFormat } from "./timeFormat";
import { isSeekCommand, transportCommand, type TransportCommand } from "./transportKeys";

/** A playback rate multiplier — the experiment studios' axis, where 0 means paused. */
export interface TransportRate {
  value: number;
  /** Preset multipliers offered in the menu; a leading 0 is the pause entry. */
  presets?: readonly number[];
  onChange: (rate: number) => void;
}

export interface TransportBarProps {
  /** WHICH AXIS this bar is on. The one thing the shared bar never decides for its host. */
  format: TimeFormat;
  /**
   * The addressable extent — or `null` for a LIVE surface with no authored end (a running solver).
   * A null range hides the playhead, the scrubber and the readout rather than showing dead controls.
   */
  range: TimeRange | null;
  /** The playhead, in the format's own unit. Controlled: this bar owns no document state. */
  time: number;
  playing: boolean;
  looping?: boolean;

  onTogglePlay: () => void;
  /** Seek. Always called with a value already clamped into `range`. */
  onSeek?: (time: number) => void;
  /** Stop and rewind. Omit and the start button just seeks to the start. */
  onStop?: () => void;
  onToggleLoop?: () => void;

  /** A wall-clock rate multiplier. Studios pass this; an NLE and a DAW do not have one. */
  rate?: TransportRate;

  /** Zoom, in pixels per unit. Omit `onZoom` and the zoom controls do not render. */
  pixelsPerUnit?: number;
  onZoom?: (pixelsPerUnit: number) => void;

  /**
   * Whether to render the scrub rail. Default true. A host that already draws a full ruler directly
   * below (the shared {@link ../Timeline}) turns it off so there are not two rails saying one thing —
   * scrubbing, clamping and the keyboard are unchanged either way.
   */
  scrubber?: boolean;
  /** Domain content drawn behind the scrub rail (a waveform, a clip density strip, page thumbnails). */
  lane?: React.ReactNode;

  /** Bind the global transport keyboard while mounted. Exactly one bar per surface should. */
  shortcuts?: boolean;
  /**
   * Analytics surface name (`"video"`, `"3d"`, `"draw"`, `"music"`, `"studio:chemistry"`). Every
   * transport interaction is tracked as `transport_<command>` with this on it, so we can actually
   * answer "does anyone scrub" per editor instead of guessing.
   */
  surface: string;

  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  className?: string;
}

export const DEFAULT_RATE_PRESETS = [0, 0.5, 1, 2, 4] as const;

/**
 * The one transport button. 44px on a phone (the touch-target floor), 32px from `sm` up where a
 * pointer makes that unnecessary.
 */
function TButton({
  children,
  onClick,
  title,
  primary,
  active,
  disabled,
  className,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title: string;
  primary?: boolean;
  active?: boolean;
  disabled?: boolean;
  /** Only for the container-query hooks that shed a button on a narrow bar (see tokens.css). */
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        // `cagi-transport-button`: tokens.css takes back the shell's pressed underline and focus outline; a transport
        // key says it is on, or has the keyboard, by its colour alone (owner, 2026-11-21).
        "cagi-transport-button rounded-pill grid h-11 w-11 shrink-0 place-items-center transition sm:h-8 sm:w-8",
        "disabled:pointer-events-none disabled:opacity-35",
        primary
          ? "bg-accent text-accent-on hover:opacity-90"
          : active
            ? "text-accent"
            : "text-text-soft hover:text-text-strong focus-visible:text-text-strong",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Skip-to-start / skip-to-end: the play triangle with a bar against it, mirrored for "start". */
function SkipIcon({ back }: { back?: boolean }) {
  return <Icons.StepForward className={cn("h-4 w-4", back && "rotate-180")} />;
}

export function TransportBar({
  format,
  range,
  time,
  playing,
  looping,
  onTogglePlay,
  onSeek,
  onStop,
  onToggleLoop,
  rate,
  pixelsPerUnit,
  onZoom,
  scrubber = true,
  lane,
  shortcuts = false,
  surface,
  leading,
  trailing,
  className,
}: TransportBarProps) {
  const t = useTranslations("editors.kit.transport");
  const railRef = useRef<HTMLDivElement | null>(null);
  const scrubbing = useRef(false);

  // Handlers are read through a ref by the (once-registered) key listener, so binding the keyboard
  // never re-subscribes on every render — and never captures a stale `time`.
  const live = useRef({
    time,
    range,
    format,
    playing,
    pixelsPerUnit,
    onSeek,
    onTogglePlay,
    onToggleLoop,
    onZoom,
    onStop,
  });
  live.current = {
    time,
    range,
    format,
    playing,
    pixelsPerUnit,
    onSeek,
    onTogglePlay,
    onToggleLoop,
    onZoom,
    onStop,
  };

  const emit = useCallback(
    (command: string, props?: Record<string, unknown>) => {
      track(`transport_${command}`, { surface, unit: format.unit, ...props });
    },
    [surface, format.unit],
  );

  const seek = useCallback(
    (next: number, via: string) => {
      const l = live.current;
      if (!l.onSeek || !l.range) return;
      l.onSeek(clampTime(next, l.range));
      emit("seek", { via });
    },
    [emit],
  );

  // ── Keyboard ────────────────────────────────────────────────────────────────────────────────────
  const runCommand = useCallback(
    (command: TransportCommand, via: string) => {
      const l = live.current;
      // A seek while running would fight the playback loop for the next frame. Pause first, always.
      if (isSeekCommand(command) && l.playing) l.onTogglePlay();
      switch (command) {
        case "toggle-play":
          l.onTogglePlay();
          emit(l.playing ? "pause" : "play", { via });
          return;
        case "stop":
          l.onStop?.();
          emit("stop", { via });
          return;
        case "step-back":
          if (l.range) seek(stepTime(l.time, -l.format.step, l.range), via);
          return;
        case "step-forward":
          if (l.range) seek(stepTime(l.time, l.format.step, l.range), via);
          return;
        case "coarse-back":
          if (l.range) seek(stepTime(l.time, -l.format.coarseStep, l.range), via);
          return;
        case "coarse-forward":
          if (l.range) seek(stepTime(l.time, l.format.coarseStep, l.range), via);
          return;
        case "jump-start":
          if (l.range) seek(l.range.start, via);
          return;
        case "jump-end":
          if (l.range) seek(l.range.end, via);
          return;
        case "toggle-loop":
          l.onToggleLoop?.();
          emit("loop", { via });
          return;
        case "zoom-in":
          if (l.onZoom) l.onZoom(clampZoom((l.pixelsPerUnit ?? 60) * 1.4));
          return;
        case "zoom-out":
          if (l.onZoom) l.onZoom(clampZoom((l.pixelsPerUnit ?? 60) / 1.4));
          return;
      }
    },
    [emit, seek],
  );

  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (e: KeyboardEvent) => {
      const command = transportCommand(e);
      if (!command) return;
      e.preventDefault();
      runCommand(command, "key");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcuts, runCommand]);

  // ── Scrubbing ───────────────────────────────────────────────────────────────────────────────────
  const seekToClientX = useCallback(
    (clientX: number) => {
      const rail = railRef.current;
      const l = live.current;
      if (!rail || !l.range) return;
      const rect = rail.getBoundingClientRect();
      if (rect.width <= 0) return;
      // Fraction-of-rail, then `fractionToTime` — which clamps. Dragging off either edge parks the
      // playhead on that edge; it can never wrap round to the other one.
      seek(fractionToTime((clientX - rect.left) / rect.width, l.range), "scrub");
    },
    [seek],
  );

  const onRailPointerDown = (e: React.PointerEvent) => {
    if (!range || !onSeek) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    scrubbing.current = true;
    if (playing) onTogglePlay();
    seekToClientX(e.clientX);
  };

  const fraction = range ? timeToFraction(time, range) : 0;
  const canSeek = Boolean(range && onSeek);

  return (
    <div
      className={cn(
        // Glass-safe: a transport docked under a canvas rides the shell's stained glass, so its root
        // must not repaint an opaque `bg-panel` wall over it (docs/product/DESIGN.md).
        // `cagi-transport` makes this bar a query container: every width decision below is taken
        // against the BAR, not the window, because the bar lives in a pane (tokens.css).
        "cagi-transport border-line bg-glass-raise pb-safe text-text flex w-full shrink-0 flex-wrap items-center gap-1 border-t px-2 py-1.5",
        className,
      )}
    >
      {leading}

      {/* Transport cluster — this order, everywhere. */}
      <div className="flex shrink-0 items-center gap-0.5">
        {onStop && (
          <TButton title={t("stop")} onClick={() => runCommand("stop", "button")}>
            <Icons.Stop className="h-4 w-4" />
          </TButton>
        )}
        {canSeek && (
          <>
            <TButton
              className="cagi-transport-jump"
              title={t("jumpStart")}
              onClick={() => runCommand("jump-start", "button")}
            >
              <SkipIcon back />
            </TButton>
            <TButton title={t("stepBack")} onClick={() => runCommand("step-back", "button")}>
              <Icons.ChevronLeft className="h-4 w-4" />
            </TButton>
          </>
        )}
        <TButton
          primary
          title={playing ? t("pause") : t("play")}
          onClick={() => runCommand("toggle-play", "button")}
        >
          {playing ? <Icons.Pause className="h-4 w-4" /> : <Icons.Play className="h-4 w-4" />}
        </TButton>
        {canSeek && (
          <>
            <TButton title={t("stepForward")} onClick={() => runCommand("step-forward", "button")}>
              <Icons.ChevronRight className="h-4 w-4" />
            </TButton>
            <TButton
              className="cagi-transport-jump"
              title={t("jumpEnd")}
              onClick={() => runCommand("jump-end", "button")}
            >
              <SkipIcon />
            </TButton>
          </>
        )}
        {onToggleLoop && (
          <TButton
            title={t("loop")}
            active={looping}
            onClick={() => runCommand("toggle-loop", "button")}
          >
            <Icons.Rotate className="h-4 w-4" />
          </TButton>
        )}
      </div>

      {/* Readout — `position / total`, in the domain's own unit. */}
      {range && (
        <div className="cagi-transport-readout font-machine ml-1 flex shrink-0 items-baseline gap-1 text-xs tabular-nums">
          <span className="text-text-strong">{format.format(time)}</span>
          <span className="cagi-transport-total text-muted">/ {format.total(range.end)}</span>
        </div>
      )}

      {/* Scrub rail. A 44px-tall pointer target with a 3px visible rail centred in it, so a finger
          has something to hit without the bar growing a fat stripe across it. */}
      {range && scrubber && (
        <div
          ref={railRef}
          role="slider"
          tabIndex={canSeek ? 0 : -1}
          aria-label={t("playhead")}
          aria-valuemin={range.start}
          aria-valuemax={range.end}
          aria-valuenow={time}
          aria-valuetext={format.format(time)}
          aria-disabled={!canSeek}
          onPointerDown={onRailPointerDown}
          onPointerMove={(e) => {
            if (scrubbing.current) seekToClientX(e.clientX);
          }}
          onPointerUp={(e) => {
            scrubbing.current = false;
            (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            scrubbing.current = false;
          }}
          onKeyDown={(e) => {
            // Read the fields explicitly rather than spreading the synthetic event: `target` is the
            // rail itself, which `isTransportBlockingTarget` would (correctly, in general) refuse.
            const command = transportCommand({
              key: e.key,
              shiftKey: e.shiftKey,
              metaKey: e.metaKey,
              ctrlKey: e.ctrlKey,
              altKey: e.altKey,
            });
            if (!command) return;
            e.preventDefault();
            runCommand(command, "rail-key");
          }}
          className={cn(
            // Inline by default; the container query in tokens.css drops it to its own full-width row
            // once the BAR (not the window) is under 560px. The old `basis-full sm:basis-auto` asked
            // the viewport, so a narrow pane on a wide screen kept the rail crushed inline.
            "cagi-transport-rail relative mx-1 flex h-11 min-w-[120px] flex-1 touch-none items-center outline-none",
            canSeek ? "cursor-pointer" : "cursor-default",
          )}
        >
          {/* Domain lane content (waveform, clip density, page strip) sits under the rail. */}
          {lane && (
            <div className="rounded-pill pointer-events-none absolute inset-x-0 inset-y-1 overflow-hidden">
              {lane}
            </div>
          )}
          <div className="rounded-pill bg-line relative h-[3px] w-full">
            <div
              className="rounded-pill bg-accent absolute inset-y-0 left-0"
              style={{ width: `${fraction * 100}%` }}
            />
            <span
              aria-hidden
              className="rounded-pill bg-accent ring-bg absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 ring-2"
              style={{ left: `${fraction * 100}%` }}
            />
          </div>
        </div>
      )}

      {!range && <span className="flex-1" />}

      {rate && <RateControl rate={rate} surface={surface} />}

      {trailing}

      {onZoom && (
        <div className="flex shrink-0 items-center gap-0.5">
          <TButton title={t("zoomOut")} onClick={() => runCommand("zoom-out", "button")}>
            <Icons.Minus className="h-3.5 w-3.5" />
          </TButton>
          <TButton title={t("zoomIn")} onClick={() => runCommand("zoom-in", "button")}>
            <Icons.Plus className="h-3.5 w-3.5" />
          </TButton>
        </div>
      )}
    </div>
  );
}

/**
 * The wall-clock RATE multiplier — a live solver's only real temporal control.
 *
 * Speed scales wall clock only: it slows or freezes motion without touching any physical parameter
 * (a paused molecular simulation is not a cold one). Exported so a surface that wants the rate alone,
 * with no transport around it, can still get exactly this control rather than growing another.
 */
export function RateControl({
  rate,
  surface,
  className,
}: {
  rate: TransportRate;
  surface: string;
  className?: string;
}) {
  const t = useTranslations("editors.kit.transport");
  const presets = rate.presets ?? DEFAULT_RATE_PRESETS;
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useOpenState(rootRef);
  const [custom, setCustom] = useState("");
  // Remember the last running rate so a tap resumes at the speed you were at, not always 1×.
  const lastRunning = useRef(rate.value > 0 ? rate.value : 1);
  if (rate.value > 0) lastRunning.current = rate.value;

  const choose = (value: number) => {
    rate.onChange(value);
    track("transport_rate", { surface, rate: value });
  };

  return (
    <div ref={rootRef} className={cn("relative shrink-0", className)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("speed")}
        title={
          rate.value > 0 ? t("runningHint", { rate: fmtNumber(rate.value) }) : t("pausedHint")
        }
        onClick={() => choose(rate.value > 0 ? 0 : lastRunning.current)}
        onContextMenu={(e) => {
          e.preventDefault();
          setOpen(true);
        }}
        className="rounded-pill text-text-soft hover:text-text-strong inline-flex h-11 items-center gap-1.5 px-2.5 text-xs font-medium transition sm:h-8"
      >
        {rate.value > 0 ? (
          <Icons.Pause className="h-3.5 w-3.5" />
        ) : (
          <Icons.Play className="h-3.5 w-3.5" />
        )}
        {/* "1×" / "0,5×" / "En pausa". A bare `${rate}×` printed `0.5×` to a Spanish viewer, whose
            decimal mark is a comma — a §4 defect one layer below the `toLocale*` lint's reach. The
            digits come from `fmtNumber` rather than from ICU's own `{rate, number}`, deliberately:
            there must be ONE number path, because `fmtNumber` renders UNFORMATTED with no host (§4's
            "not any locale's rendering") while ICU would quietly pick English. So the message takes
            pre-formatted digits and decides only the wording around them.
            Inline rather than a `rateLabel(t, …)` helper, because a translator passed as a function
            parameter is a key the extractor cannot attribute to a namespace. */}
        <span className="tabular-nums">
          {rate.value > 0 ? t("rate", { rate: fmtNumber(rate.value) }) : t("paused")}
        </span>
      </button>
      <button
        type="button"
        aria-label={t("chooseSpeed")}
        title={t("chooseSpeed")}
        onClick={() => setOpen(!open)}
        className="text-muted hover:text-text-strong absolute right-0 top-0 grid h-11 w-4 place-items-center transition sm:h-8"
      >
        <Icons.ChevronDown className="h-3 w-3" />
      </button>
      {open && (
        <div
          role="menu"
          className="border-line bg-panel shadow-pop absolute bottom-full right-0 z-30 mb-1 w-36 overflow-hidden rounded-2xl border py-1"
        >
          {presets.map((preset) => (
            <button
              key={preset}
              type="button"
              role="menuitemradio"
              aria-checked={preset === rate.value}
              onClick={() => {
                choose(preset);
                setOpen(false);
              }}
              className={cn(
                "hover:bg-panel-2 flex w-full items-center justify-between px-3 py-2 text-xs transition",
                preset === rate.value ? "text-text-strong" : "text-text-soft",
              )}
            >
              <span>{preset === 0 ? t("pauseOption") : t("rate", { rate: preset })}</span>
              {preset === rate.value && <Icons.Check className="text-accent h-3.5 w-3.5" />}
            </button>
          ))}
          <div className="border-line mt-1 flex items-center gap-1 border-t px-2 pt-1.5">
            <input
              type="number"
              min={0}
              step={0.25}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                const value = Number(custom);
                if (!Number.isFinite(value) || value < 0) return;
                choose(value);
                setCustom("");
                setOpen(false);
              }}
              placeholder={t("customSpeedPlaceholder")}
              aria-label={t("customSpeed")}
              className="rounded-pill border-line bg-panel-2 focus:border-accent h-9 w-full min-w-0 border px-2 text-xs tabular-nums outline-none"
            />
            <span className="text-muted text-xs">×</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Open/closed state that closes on an outside pointer-down or Escape. */
function useOpenState(
  ref: React.RefObject<HTMLElement | null>,
): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", escape);
    };
  }, [open, ref, setOpen]);
  return [open, setOpen];
}
