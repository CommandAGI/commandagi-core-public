"use client";
/**
 * The source monitor (Premiere's Source): one Project item, played on its own, with its own in and out. It shares
 * the monitor area with the program monitor: the two names over the picture switch between them, and they are there
 * only while a source is open. Insert (,) and overwrite (.) put the source's in–out into the sequence at the
 * program's in point or playhead, on the targeted tracks (the V and A cells at the left of the track headers).
 * Fit to fill shows once the program's in and out are set too: the marked source fills that range at the rate it
 * needs, as an overwrite. The source's in and out are the session's, not the document's.
 *
 * It plays the way the program monitor does, with the engine's own parts: a `ShuttleClock` runs the source playhead at
 * the J / K / L rate (1, 2, 4, 8, either way) and `driveMedia` shows it, forward at the clamped rate, backward as a run
 * of paused seeks. Sound at 1× and 2× forward, its pitch kept at 2× (`preservesPitch`), as pro editors play a shuttle;
 * reverse and 4× or more are silent, like a scrub.
 */
import React, { useEffect, useMemo, useRef } from "react";
import { cn } from "@commandagi/ui";
import { timecodeFormat } from "@commandagi/appkit-ui";
import { useEditor, useEditorStore } from "../state/store";
import { clamp } from "../../utils";
import { driveMedia, ShuttleClock } from "../engine/playbackEngine";
import { shuttleHeard } from "../state/editing";
import { IconClose, IconFitToFill, IconGoIn, IconGoOut, IconInsert, IconMarkIn, IconMarkOut, IconOverwrite, IconPause, IconPlay, IconStepB, IconStepF } from "./icons";
import { toast } from "./toast";
import { useTranslations } from "../../messages";
import type { ThreePointMode } from "../../threePoint";

/** The names over the monitor area: Source · name (×) and Program. Shown only while a source is open. */
export function MonitorTabs(): React.ReactElement | null {
  const t = useTranslations("editors.video.monitor");
  const source = useEditor((s) => s.source);
  const name = useEditor((s) => (s.source ? s.assets[s.source.assetId]?.name : undefined));
  const sequence = useEditor((s) => s.project.name);
  const monitor = useEditor((s) => s.monitor);
  const s = useEditor.getState();
  if (!source) return null;
  const tab = (id: "source" | "program", label: string) => (
    <button type="button" role="tab" aria-selected={monitor === id} data-monitor-tab={id} onClick={() => s.setMonitor(id)} className={cn("monitor-tab", monitor === id && "on")}>
      {label}
    </button>
  );
  return (
    <div className="monitor-tabs" role="tablist" aria-label={t("monitors")}>
      {tab("source", t("sourceOf", { name: name ?? "" }))}
      <button type="button" className="monitor-tab-close" aria-label={t("closeSource")} title={t("closeSource")} onClick={() => s.closeSource()}>
        <IconClose size={11} />
      </button>
      {tab("program", t("programOf", { name: sequence }))}
    </div>
  );
}

export function SourceMonitor(): React.ReactElement | null {
  const t = useTranslations("editors.video.monitor");
  const store = useEditorStore();
  const source = useEditor((s) => s.source);
  const asset = useEditor((s) => (s.source ? s.assets[s.source.assetId] : undefined));
  const playing = useEditor((s) => s.sourcePlaying);
  const rate = useEditor((s) => s.sourceRate);
  const fps = useEditor((s) => s.project.settings.fps);
  const rangeIn = useEditor((s) => s.rangeIn);
  const rangeOut = useEditor((s) => s.rangeOut);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const format = useMemo(() => timecodeFormat({ fps: asset?.fps ?? fps }), [asset?.fps, fps]);
  const duration = asset?.duration ?? 0;
  const mediaFps = asset?.fps ?? fps;
  const st = store.getState();

  // While it plays, the clock leads: the store's playhead runs at the shuttle rate (read each frame, so J and L change
  // speed in place) and the element follows it. It stops at either end.
  useEffect(() => {
    if (!playing || !duration) return;
    const el = media.current;
    const clock = new ShuttleClock();
    let raf = 0;
    // Play from the end starts again at the start, as a media element does.
    const at = store.getState();
    if (at.source && at.sourceRate > 0 && at.source.time >= duration - 1e-3) at.setSourceTime(0);
    const tick = () => {
      const s = store.getState();
      if (!s.source || !s.sourcePlaying) return;
      const r = s.sourceRate || 1;
      let time = clock.tick(s.source.time, r, performance.now()).time;
      const end = (r > 0 && time >= duration) || (r < 0 && time <= 0);
      time = clamp(time, 0, duration);
      s.setSourceTime(time);
      clock.emitted(time);
      if (el) {
        el.muted = !shuttleHeard(r);
        el.preservesPitch = true;
        driveMedia(el, time, { play: !end, rate: r, fps: mediaFps });
      }
      if (end) s.setSourcePlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      el?.pause();
    };
  }, [playing, asset?.url, duration, mediaFps, store]);
  // Still, the element shows the frame under the source playhead.
  useEffect(() => {
    const el = media.current;
    if (!el || playing || !source) return;
    driveMedia(el, source.time, { play: false, rate: 1, fps: mediaFps });
  }, [source?.time, playing, source, mediaFps]);

  if (!source || !asset) return null;
  const seek = (time: number) => {
    st.setSourcePlaying(false);
    st.setSourceTime(clamp(time, 0, duration));
  };
  const edit = (mode: ThreePointMode) => {
    if (st.editSource(mode)) return;
    toast.error(t(mode === "fit" ? "fitRefused" : "editRefused"));
  };
  // Fit to fill is a four-point edit: it shows once the program's range is marked too (its label says so).
  const canFit = asset.kind !== "image" && source.in != null && source.out != null && rangeIn != null && rangeOut != null;
  const inT = source.in ?? 0, outT = source.out ?? duration;
  const pct = (x: number) => `${(clamp(x / (duration || 1), 0, 1) * 100).toFixed(3)}%`;
  const button = (label: string, key: string, icon: React.ReactNode, run: () => void, id?: string) => (
    <button type="button" className="text-text-soft hover:text-text grid h-7 w-7 place-items-center rounded-sm" aria-label={label} title={key ? `${label} (${key})` : label} data-source-action={id} onClick={run}>
      {icon}
    </button>
  );
  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - r.left) / (r.width || 1)) * duration);
  };
  return (
    <>
      <div className="preview-wrap source-wrap" data-source-monitor="">
        {asset.kind === "image" ? (
          <img src={asset.url} alt={asset.name} className="preview-canvas source-media" />
        ) : asset.kind === "audio" ? (
          <>
            <SourceWaveform peaks={asset.waveform} played={duration ? source.time / duration : 0} />
            <audio ref={media} src={asset.url} preload="auto" />
          </>
        ) : (
          <video ref={media} src={asset.url} preload="auto" playsInline className="preview-canvas source-media" />
        )}
      </div>
      <div className="monitor-bar" data-monitor-bar="source">
        <div
          className="monitor-scrub"
          role="slider"
          aria-label={t("sourceScrub")}
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={source.time}
          tabIndex={-1}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            at(e);
          }}
          onPointerMove={(e) => e.buttons && at(e)}
        >
          {(source.in != null || source.out != null) && <span className="monitor-range" style={{ left: pct(inT), width: `calc(${pct(outT)} - ${pct(inT)})` }} />}
          <span className="monitor-head" style={{ left: pct(source.time) }} />
        </div>
        <div className="monitor-row">
          <span className="monitor-tc" aria-label={t("sourcePlayhead")} data-timecode="source">
            {format.format(source.time)}
            {playing && rate !== 1 && (
              <span className="monitor-rate" data-source-rate={rate}>
                {rate < 0 ? "◀" : "▶"} {Math.abs(rate)}×
              </span>
            )}
          </span>
          <span className="flex flex-1 items-center justify-center gap-0.5">
            {button(t("markIn"), "I", <IconMarkIn size={14} />, () => st.markSourceIn(), "in")}
            {button(t("markOut"), "O", <IconMarkOut size={14} />, () => st.markSourceOut(), "out")}
            {button(t("goIn"), "", <IconGoIn size={13} />, () => seek(inT))}
            {button(t("stepBack"), "←", <IconStepB size={13} />, () => seek(source.time - 1 / mediaFps))}
            {asset.kind !== "image" && button(playing ? t("pause") : t("play"), "Space", playing ? <IconPause size={15} /> : <IconPlay size={15} />, () => st.setSourcePlaying(!playing))}
            {button(t("stepForward"), "→", <IconStepF size={13} />, () => seek(source.time + 1 / mediaFps))}
            {button(t("goOut"), "", <IconGoOut size={13} />, () => seek(outT))}
            <span className="bg-line mx-1 h-4 w-px" aria-hidden />
            {button(t("insert"), ",", <IconInsert size={15} />, () => edit("insert"), "insert")}
            {button(t("overwrite"), ".", <IconOverwrite size={15} />, () => edit("overwrite"), "overwrite")}
            {canFit && button(t("fitToFill"), "", <IconFitToFill size={15} />, () => edit("fit"), "fit")}
          </span>
          <span className="monitor-tc monitor-duration" aria-label={t("inOutDuration")} data-source-duration="">
            {format.format(asset.kind === "image" ? 5 : Math.max(0, outT - inT))}
          </span>
        </div>
      </div>
    </>
  );
}

/** A sound's waveform, with what has played drawn in the accent. Click it to move the source playhead. */
function SourceWaveform({ peaks, played }: { peaks?: Float32Array; played: number }): React.ReactElement {
  const bars = useMemo(() => {
    if (!peaks?.length) return [] as number[];
    const n = 240, out: number[] = [];
    for (let i = 0; i < n; i++) out.push(peaks[Math.floor((i / n) * peaks.length)] ?? 0);
    return out;
  }, [peaks]);
  return (
    <svg className="source-wave" viewBox="0 0 240 100" preserveAspectRatio="none" aria-hidden>
      {bars.map((v, i) => (
        <rect key={i} x={i} y={50 - v * 48} width={0.7} height={Math.max(0.5, v * 96)} className={i / bars.length < played ? "fill-accent" : "fill-[color:var(--text-2)]"} />
      ))}
    </svg>
  );
}
