// The picture of a song: a time grid (bar lines from the time signature), one lane per pitch, notes as rects placed
// by beat (x) and pitch (y), one grey per track, a legend and a transport header (name, tempo, time signature, bars).
// The editor draws it on the browser's canvas (Export picture) and music-eval on its native canvas (`music_render_picture`):
// one drawing, so the agent sees the picture the person exports.
// @raw-canvas-ok: a diagnostic picture of a song for a person or an agent to look at. It is not an authored 2D
//   document; the same calls run on a browser canvas and on music-eval's @napi-rs/canvas.

import type { MusicModel } from "./song-model";
import type { PictureOptions } from "./project";

/** The 2D context calls the picture uses: a browser canvas and @napi-rs/canvas both have them. */
export interface PictureContext {
  fillStyle: unknown;
  strokeStyle: unknown;
  font: string;
  textBaseline: unknown;
  lineWidth: number;
  globalAlpha: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
}

/** A canvas of a size, from where the picture is drawn. */
export type PictureCanvas<C> = (width: number, height: number) => { canvas: C; context: PictureContext };

// Neutral gray track swatches (never a status color) — index by colorIndex, wrapping.
const TRACK_GRAYS = [
  "#6b7280",
  "#4b5563",
  "#9ca3af",
  "#374151",
  "#78716c",
  "#57534e",
  "#525252",
  "#71717a",
];

const HEADER_H = 44; // transport header band
const LEGEND_H = 26; // track legend band
const PAD = 16; // outer padding
const KEY_W = 40; // left gutter for pitch labels

/** Draw the picture of a song on a canvas that `create` makes. The height follows the pitch range. */
export function drawSongPicture<C>(model: MusicModel, opts: Partial<PictureOptions>, create: PictureCanvas<C>): { canvas: C; width: number; height: number } {
  const width = Math.max(320, Math.round(opts.width ?? 1024));

  // Pitch range from actual notes (padded), with a sane default when the song is empty.
  let lo = Infinity;
  let hi = -Infinity;
  for (const t of model.tracks)
    for (const n of t.notes) {
      if (n.pitch < lo) lo = n.pitch;
      if (n.pitch > hi) hi = n.pitch;
    }
  if (!Number.isFinite(lo)) {
    lo = 48;
    hi = 72;
  }
  lo = Math.max(0, lo - 2);
  hi = Math.min(127, hi + 2);
  const pitchCount = Math.max(1, hi - lo + 1);

  const beats = Math.max(
    model.beatsPerBar,
    model.contentBeats || model.songBeats || model.beatsPerBar,
  );
  const rowH = 12; // px per semitone lane
  const gridW = width - PAD * 2 - KEY_W;
  const gridH = pitchCount * rowH;
  const height = HEADER_H + LEGEND_H + gridH + PAD * 2;
  const gridX = PAD + KEY_W;
  const gridY = HEADER_H + LEGEND_H + PAD;
  const pxPerBeat = gridW / beats;

  const { canvas, context: ctx } = create(width, height);

  // Background.
  ctx.fillStyle = "#0b0d12";
  ctx.fillRect(0, 0, width, height);

  // Header: name + transport.
  ctx.fillStyle = "#e5e7eb";
  ctx.font = "600 16px sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(model.name, PAD, PAD + 8);
  ctx.fillStyle = "#9ca3af";
  ctx.font = "12px sans-serif";
  const ts = `${model.master.timeSig?.num ?? 4}/${model.master.timeSig?.den ?? 4}`;
  ctx.fillText(
    // A tempo map with changes is labelled with the tempo it starts at.
    `${Math.round(model.master.tempo[0]?.bpm ?? 120)} BPM   ${ts}   ${model.master.bars} bars   ${model.tracks.length} tracks`,
    PAD,
    PAD + 26,
  );

  // Legend: one chip per track.
  let lx = PAD;
  const ly = HEADER_H + LEGEND_H / 2;
  ctx.font = "11px sans-serif";
  ctx.textBaseline = "middle";
  for (const t of model.tracks) {
    const color = TRACK_GRAYS[t.colorIndex % TRACK_GRAYS.length]!;
    ctx.fillStyle = color;
    ctx.fillRect(lx, ly - 5, 10, 10);
    ctx.fillStyle = "#cbd5e1";
    const label = t.name || t.id;
    ctx.fillText(label, lx + 14, ly);
    lx += 14 + ctx.measureText(label).width + 18;
  }

  // Pitch lanes (alternating shade + faint C-row emphasis) and pitch labels.
  for (let i = 0; i < pitchCount; i++) {
    const pitch = hi - i; // top row = highest pitch
    const y = gridY + i * rowH;
    const isC = pitch % 12 === 0;
    const isBlack = [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);
    ctx.fillStyle = isBlack ? "#141821" : "#1b2029";
    ctx.fillRect(gridX, y, gridW, rowH);
    if (isC) {
      ctx.fillStyle = "#8b93a1";
      ctx.font = "10px sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText(`C${Math.floor(pitch / 12) - 1}`, PAD, y + rowH / 2);
    }
  }

  // Bar / beat grid lines.
  for (let b = 0; b <= beats + 0.001; b++) {
    const x = gridX + b * pxPerBeat;
    const isBar = model.beatsPerBar > 0 && b % model.beatsPerBar === 0;
    ctx.strokeStyle = isBar ? "#3b4453" : "#232a35";
    ctx.lineWidth = isBar ? 1.5 : 1;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, gridY);
    ctx.lineTo(x + 0.5, gridY + gridH);
    ctx.stroke();
    if (isBar) {
      ctx.fillStyle = "#6b7280";
      ctx.font = "9px sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText(String(b / model.beatsPerBar + 1), x + 3, gridY - 11);
    }
  }
  // Grid frame.
  ctx.strokeStyle = "#3b4453";
  ctx.lineWidth = 1;
  ctx.strokeRect(gridX + 0.5, gridY + 0.5, gridW, gridH);

  // Notes.
  for (const t of model.tracks) {
    const color = TRACK_GRAYS[t.colorIndex % TRACK_GRAYS.length]!;
    for (const n of t.notes) {
      if (n.pitch < lo || n.pitch > hi) continue;
      const x = gridX + n.at * pxPerBeat;
      const w = Math.max(2, n.dur * pxPerBeat - 1);
      const y = gridY + (hi - n.pitch) * rowH + 1;
      const h = rowH - 2;
      ctx.globalAlpha = 0.35 + 0.6 * Math.max(0, Math.min(1, n.vel));
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#0b0d12";
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    }
  }

  return { canvas, width, height };
}
