// @ts-nocheck — copied vid-x UI panel (canvas/geometry/keyframe math), preserved as-is; the shell/layout/styling are reworked to our design system while the internal algorithms stay intact. Our root tsconfig's noUncheckedIndexedAccess flags index-narrowing this verified code predates (the scoped editors/video/tsconfig.json restores upstream strictness).
// @raw-canvas-ok: the audio clip editor's waveform and envelope handles — an analysis surface over a
//   sample buffer, not authored 2D media.
"use client";
import React, { useEffect, useRef, useState } from "react";
import { useEditor } from "../../state/store";
import { Clip } from "../../../types";
import { formatTimecode } from "../../../utils";
import { IconPause, IconPlay } from "../icons";
import { useTranslations } from "../../../messages";

export function AudioEditor({ clip }: { clip: Clip }): React.ReactElement {
  const tm = useTranslations("editors.video.monitor");
  const asset = useEditor((s) => (clip.assetId ? s.assets[clip.assetId] : undefined));
  const fps = useEditor((s) => s.project.settings.fps);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0); // seconds within clip

  useEffect(() => {
    useEditor.getState().setPlaying(false);
  }, []);

  useEffect(() => {
    if (!asset) return;
    const a = new Audio(asset.url);
    a.preload = "auto";
    audioRef.current = a;
    const onTime = () => setPos(Math.max(0, a.currentTime - clip.inPoint));
    const onEnd = () => setPlaying(false);
    a.addEventListener("timeupdate", onTime);
    a.addEventListener("ended", onEnd);
    return () => {
      a.pause();
      a.removeEventListener("timeupdate", onTime);
      a.removeEventListener("ended", onEnd);
      audioRef.current = null;
    };
  }, [asset?.id, clip.inPoint]);

  // Draw waveform.
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !asset?.waveform) return;
    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = cv.clientWidth,
        h = cv.clientHeight;
      cv.width = w * dpr;
      cv.height = h * dpr;
      const ctx = cv.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const peaks = asset.waveform!;
      const sourceDur = asset.duration || 1;
      const fromFrac = clip.inPoint / sourceDur;
      const toFrac = Math.min(1, (clip.inPoint + clip.duration * clip.speed) / sourceDur);
      const n = peaks.length;
      const from = Math.floor(fromFrac * n);
      const span = Math.max(1, Math.floor(toFrac * n) - from);
      ctx.fillStyle = "#f59e0b";
      const mid = h / 2;
      for (let x = 0; x < w; x++) {
        let peak = 0;
        const i0 = from + Math.floor((x / w) * span);
        const i1 = from + Math.floor(((x + 1) / w) * span);
        for (let i = i0; i < Math.max(i0 + 1, i1) && i < n; i++)
          if (peaks[i] > peak) peak = peaks[i];
        const bh = Math.max(1, peak * (h - 8));
        ctx.fillRect(x, mid - bh / 2, 1, bh);
      }
      // playhead
      const px = (pos / clip.duration) * w;
      ctx.strokeStyle = "#fff";
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    };
    draw();
  }, [asset, clip.inPoint, clip.duration, clip.speed, pos]);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      if (a.currentTime < clip.inPoint || a.currentTime > clip.inPoint + clip.duration * clip.speed)
        a.currentTime = clip.inPoint;
      a.play()
        .then(() => setPlaying(true))
        .catch(() => undefined);
    }
  };

  const seek = (e: React.MouseEvent) => {
    const cv = canvasRef.current!;
    const rect = cv.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    const t = frac * clip.duration;
    setPos(t);
    if (audioRef.current) audioRef.current.currentTime = clip.inPoint + t * clip.speed;
  };

  // keep clip playback within bounds
  useEffect(() => {
    const a = audioRef.current;
    if (!a || !playing) return;
    if (a.currentTime > clip.inPoint + clip.duration * clip.speed) {
      a.pause();
      setPlaying(false);
    }
  }, [pos, playing, clip.inPoint, clip.duration, clip.speed]);

  if (!asset) return <div className="editor-empty">No audio source.</div>;

  return (
    <div className="audio-editor">
      <div className="audio-wave-wrap">
        <canvas ref={canvasRef} className="audio-wave" onClick={seek} />
      </div>
      <div className="audio-transport cagi-stage-inset">
        <button className="icon primary" aria-label={playing ? tm("pause") : tm("play")} title={playing ? tm("pause") : tm("play")} onClick={toggle}>
          {playing ? <IconPause size={16} /> : <IconPlay size={16} />}
        </button>
        <span className="tc">
          {formatTimecode(pos, fps)}{" "}
          <span className="total">/ {formatTimecode(clip.duration, fps)}</span>
        </span>
        <div className="hint" style={{ marginLeft: "auto" }}>
          Click the waveform to scrub · {asset.name}
        </div>
      </div>
    </div>
  );
}
