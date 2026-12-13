// Small helpers used across the video editor. Colour parsing is the one thing delegated out: it belongs to the
// 2D substrate, not to a per-app utils file (docs/architecture/platform/GRAPHICS_2D.md).

import { parseCssColor } from "@commandagi/2d-core/color";

let _counter = 0;
/** Monotonic, collision-resistant id. Stable within a session. */
export function uid(prefix = "id"): string {
  _counter = (_counter + 1) & 0xffffff;
  const rand = Math.floor(Math.random() * 0xffffff).toString(36);
  return `${prefix}_${Date.now().toString(36)}${_counter.toString(36)}${rand}`;
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function roundTo(v: number, step: number): number {
  return Math.round(v / step) * step;
}

/** Format seconds as HH:MM:SS:FF given an fps. */
export function formatTimecode(seconds: number, fps: number): string {
  const sign = seconds < 0 ? "-" : "";
  const s = Math.abs(seconds);
  const totalFrames = Math.round(s * fps);
  const f = totalFrames % Math.round(fps);
  const totalSeconds = Math.floor(totalFrames / Math.round(fps));
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  const pad = (n: number, w = 2) => n.toString().padStart(w, "0");
  return `${sign}${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(f)}`;
}

/** Format seconds compactly as M:SS for the media bin. */
export function formatDurationShort(seconds: number): string {
  if (!isFinite(seconds) || seconds <= 0) return "0:00";
  const s = Math.floor(seconds % 60);
  const m = Math.floor(seconds / 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * A CSS colour as a GL uniform wants it: three straight sRGB channels in 0..1, alpha dropped because
 * every caller writes a `vec3`. Parsing is `@commandagi/2d-core`'s, which is the point — this was
 * hex-only `parseInt`, so an `rgb()` or a named colour on a transition or the render background became
 * `NaN` on all three channels and the frame came out garbage with nothing logged. `null` means "I cannot
 * read this"; no caller may turn that into a colour of its own choosing.
 */
export function cssColorToRgb(css: string): [number, number, number] | null {
  const c = parseCssColor(css);
  return c ? [c[0], c[1], c[2]] : null;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Deep structural clone of plain data (project state). */
export function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      /* fall through for non-cloneable (e.g. Float32Array views in odd cases) */
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export const KIND_COLORS: Record<string, string> = {
  video: "#6d5efc",
  image: "#19a974",
  audio: "#f59e0b",
  text: "#ec4899",
  shape: "#14b8a6",
  midi: "#a855f7",
  adjustment: "#94a3b8",
};
