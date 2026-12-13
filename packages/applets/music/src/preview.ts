// The picture of a song in code (docs/suggestions.md § previews): its arrangement as the Arrange view draws it. One
// lane per track (`listTracks`) with its colour and name, each clip a block in the track's colour, a MIDI clip's notes
// as small bars by pitch inside it (ui/Arrange.tsx ClipNotes), across the song's bars (`masterParams`).
// @raw-canvas-ok: the ARRANGEMENT as editor chrome draws it (lanes, clip blocks, note bars), like the video editor's
// timeline (ui/Timeline.tsx). A song has no visual content of its own to compile to a Scene2D.
import { runInWorker } from "@commandagi/document/code";
import type { Palette, Picture, PreviewContext, PreviewFile } from "../../../appkit/workbench/picture.js";
import { SANS, clip as clipText, palette, surface } from "../../../appkit/workbench/picture.js";
import { beatsPerBar } from "./audio";
import { clipParams, listTracks, masterParams, sampleParams } from "./project";
import { TRACK_HUES } from "./ui/shared";
import type { MidiClipParams, SampleParams } from "./types";

/** A track's colour at `alpha`: the track's hue (ui/shared.ts TRACK_HUES) from the one table, picture.js HUES. */
const trackColor = (hues: Palette["hues"], index: number, alpha = 1) => {
  const n = TRACK_HUES.length;
  return `hsl(${hues[TRACK_HUES[((index % n) + n) % n]!]} / ${alpha})`;
};

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  const text = new TextDecoder().decode(file.bytes);
  if (!text.trim()) return null;
  const graph = (await runInWorker({ path: file.path, source: text, inputs: {} })).graph;
  const tracks = listTracks(graph);
  if (!tracks.length) return null;
  const master = masterParams(graph), bar = beatsPerBar(master.timeSig);
  type Block = { midi?: MidiClipParams | undefined; audio?: SampleParams | undefined };
  const clipsOf = (t: (typeof tracks)[number]): Block[] => [
    ...t.clipIds.map((id) => ({ midi: clipParams(graph, id) })),
    ...t.audioClipIds.map((id) => ({ audio: sampleParams(graph, id) })),
  ];
  const lastBeat = Math.max(0, ...tracks.flatMap((t) => clipsOf(t).map((c) => { const p = c.midi ?? c.audio; return p ? p.start + p.length : 0; })));
  const totalBeats = Math.max(master.bars * bar, Math.ceil(lastBeat / bar) * bar, bar);

  const c = palette(ctx.theme);
  const s = surface(ctx.width, ctx.height), g = s.g;
  g.fillStyle = c.bg;
  g.fillRect(0, 0, s.width, s.height);
  const head = Math.min(84, Math.round(s.width * 0.26)), ruler = 14, pad = 6;
  const rowH = Math.min(52, (s.height - ruler - pad) / tracks.length);
  const x = (beat: number) => head + (beat / totalBeats) * (s.width - head - pad);
  // The bar grid: a line at each bar, fainter at each beat when they are far enough apart.
  const beatPx = (s.width - head - pad) / totalBeats;
  for (let b = 0; b <= totalBeats; b++) {
    const atBar = b % bar === 0;
    if (!atBar && beatPx < 5) continue;
    g.fillStyle = atBar ? c.line : c.faint;
    g.fillRect(Math.round(x(b)), ruler, atBar ? 1 : 0.5, s.height - ruler);
  }
  g.fillStyle = c.faint;
  g.fillRect(0, ruler - 0.5, s.width, 0.5);
  tracks.forEach((t, i) => {
    const y = ruler + i * rowH, color = t.track.colorIndex ?? i;
    g.fillStyle = c.line;
    g.fillRect(0, y + rowH - 0.5, s.width, 0.5);
    g.fillStyle = trackColor(c.hues, color);
    g.fillRect(4, y + 4, 3, rowH - 8);
    g.fillStyle = c.muted;
    g.font = `${Math.min(11, Math.max(8, rowH * 0.32))}px ${SANS}`;
    g.textBaseline = "middle";
    g.fillText(clipText(g, t.track.name ?? "", head - 16), 12, y + rowH / 2);
    for (const k of clipsOf(t)) {
      const p = k.midi ?? k.audio;
      if (!p) continue;
      const x0 = x(p.start), x1 = x(p.start + p.length), top = y + 3, h = rowH - 6;
      g.beginPath();
      g.roundRect(x0 + 0.5, top, Math.max(2, x1 - x0 - 1), h, 3);
      g.fillStyle = trackColor(c.hues, color, 0.22);
      g.fill();
      g.strokeStyle = trackColor(c.hues, color, 0.55);
      g.lineWidth = 1;
      g.stroke();
      const notes = k.midi?.notes ?? [];
      if (!notes.length) continue;
      const pitches = notes.map((n) => n.pitch), lo = Math.min(...pitches), span = Math.max(1, Math.max(...pitches) - lo);
      const len = Math.max(0.25, p.length), inner = { top: top + Math.min(8, h * 0.25), bottom: top + h - 2 };
      g.fillStyle = trackColor(c.hues, color, 0.95);
      for (const n of notes) {
        const nx = x0 + (n.start / len) * (x1 - x0), nw = Math.max(1, (n.dur / len) * (x1 - x0));
        const ny = inner.bottom - ((n.pitch - lo) / span) * 0.8 * (inner.bottom - inner.top) - 2;
        g.fillRect(nx, ny, Math.min(nw, x1 - nx), 2);
      }
    }
  });
  return s.canvas;
}
