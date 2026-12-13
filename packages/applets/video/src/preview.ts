// The picture of a video in code (docs/suggestions.md § previews): its timeline, as the editor's timeline draws it
// (ui/ui/Timeline.tsx, with the layout rules of ui/core/timelineLayout.ts): the ruler, a header and a lane per track
// at its height, each clip a block along time in its kind's tint with its name, and what the editor draws inside a
// block: a video or image clip's frame, a shape's glyph, a MIDI clip's notes. The layout is the editor's scaled to the
// tile. A sound's waveform is not drawn: a waveform is the picture of an audio file only.
//
// Every node bound to a track is a block, whatever its type: a clip shows its own kind, a clip whose source is a
// nested composition (a `video.instance` node) shows as a composition, and a node type the vocabulary adds later shows
// as a block of its type in the neutral tint. A composition's block holds the nested video's own timeline in
// miniature (its lanes and blocks over the part the clip plays, their frames and artboards too, at any depth), read
// through `videoInstanceResolver` as the editor reads it; a composition that includes itself is refused there and
// stays a plain block. An artboard's block shows its drawing's page (`videoArtboardResolver`) where a video clip's
// block shows its frame. The media the file names are read beside it and probed lightly
// (`probeFile`); one frame of each video or image is decoded at the tile's size. The video files the editor imports
// (.mp4, .webm …) are drawn by the shell's media player, their default.
// The blocks are drawn by ui/core/timelineBlocks.ts, the editor timeline's own drawing of the blocks whose body is a
// picture.
// @raw-canvas-ok: the TIMELINE as editor chrome draws it (lanes, clip blocks, ruler ticks), like ui/ui/Timeline.tsx.
// The picture is of the editor's view of the video, not of its authored 2D content.
import { runInWorker } from "@commandagi/document/code";
import { chooseTickStep } from "@commandagi/appkit-ui/timeAxis";
import { timecodeFormat } from "@commandagi/appkit-ui/timeFormat";
import type { Context, Palette, Picture, PreviewContext, PreviewFile } from "../../../appkit/workbench/picture.js";
import { MONO, clip as clipText, palette, surface } from "../../../appkit/workbench/picture.js";
import type { InstanceLoadCache } from "@commandagi/document/graph";
import { graphToProject, type VideoEvalCtx } from "./graph";
import { hydrateMedia } from "./ui/core/hydrate";
import { videoArtboardResolver, videoInstanceResolver } from "./ui/core/instances";
import { probeFile } from "./ui/core/media";
import { CODE_VIDEO } from "./ui/core/projectFiles";
import { CLIP_INSET, HEADER_W, RULER_H } from "./ui/core/timelineLayout";
import { closePages, drawBlock, timelineOf, type Lane, type Sources } from "./ui/core/timelineBlocks";
import type { MediaAsset } from "./types";

/** The editor's layout is scaled to the tile, never up by more than this (a one-track video would have huge type). */
const MAX_SCALE = 1.25;

/** The ruler (`Ruler`): ticks at the editor's spacing for this zoom, each with its timecode. */
function drawRuler(g: Context, c: Palette, at: { x: number; w: number; h: number; pps: number; k: number; duration: number; fps: number }) {
  g.fillStyle = c.faint;
  g.fillRect(at.x, 0, at.w, at.h);
  g.fillStyle = c.line;
  g.fillRect(0, Math.round(at.h) - 1, at.x + at.w, 1);
  // The editor's spacing (64 px between ticks), and never less than a label's width: a label never covers the next.
  const format = timecodeFormat({ fps: at.fps || 30 });
  g.font = `${10 * at.k}px ${MONO}`;
  const step = chooseTickStep(at.pps, format.tickCandidates, Math.max(64 * at.k, g.measureText(format.format(at.duration)).width + 14 * at.k));
  g.textBaseline = "top";
  for (let i = 0, t = 0; t <= at.duration + 1e-9 && i < 400; i++, t = i * step) {
    const x = at.x + t * at.pps;
    g.fillStyle = c.line;
    g.fillRect(Math.round(x), at.h - 8 * at.k, 1, 8 * at.k);
    g.fillStyle = c.muted;
    if (x + 4 * at.k < at.x + at.w) g.fillText(format.format(t), x + 4 * at.k, 5 * at.k);
  }
}

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  if (!CODE_VIDEO.test(file.name)) return null;
  const text = new TextDecoder().decode(file.bytes);
  if (!text.trim()) return null;
  const declared = (await runInWorker({ path: file.path, source: text, inputs: {} })).graph;
  const { graph, assets } = await hydrateMedia(declared, {}, { read: async (p) => (await ctx.read(p))?.bytes ?? null, probe: probeFile });
  const urls = Object.values(assets).map((a: MediaAsset) => a.url).filter(Boolean);
  const cache: InstanceLoadCache<VideoEvalCtx> = new Map();
  const frames = new Map<string, ImageBitmap | null>();
  let drawn: Lane[] | null = null;
  try {
    const { project } = graphToProject(graph);
    const read = async (p: string) => (await ctx.read(p))?.bytes ?? null;
    // The videos it nests (at any depth, cycles refused) and the drawings their artboards show, as the editor reads them.
    const instances = await videoInstanceResolver(graph, read, { self: file.name, cache });
    const sources: Sources = { instances, artboards: await videoArtboardResolver(instances.graphs, read), frames, size: { width: Math.ceil(ctx.width / 2), height: Math.ceil(ctx.height / 2) } };
    const lanes = await timelineOf(graph, assets, sources, 0);
    drawn = lanes;
    const duration = Math.max(0, ...lanes.flatMap((l) => l.blocks.map((b) => b.start + b.duration)));
    if (!lanes.length || !(duration > 0)) return null;

    const c = palette(ctx.theme), s = surface(ctx.width, ctx.height), g = s.g;
    const k = Math.min(MAX_SCALE, s.height / (RULER_H + lanes.reduce((n, l) => n + l.height, 0)));
    const head = Math.min(HEADER_W * k, s.width * 0.26), ruler = RULER_H * k;
    const pps = (s.width - head) / duration;
    g.fillStyle = c.bg;
    g.fillRect(0, 0, s.width, s.height);
    // The header column (`.track-headers`, bg-2) and the ruler's corner.
    g.fillStyle = c.faint;
    g.fillRect(0, 0, head, s.height);
    drawRuler(g, c, { x: head, w: s.width - head, h: ruler, pps, k, duration, fps: project.settings.fps });

    let y = ruler;
    for (const lane of lanes) {
      const h = lane.height * k;
      // The lane (`.track-row`: video bg-1, audio and MIDI bg-2) and its header with the track's name.
      g.fillStyle = lane.kind === "video" ? c.surface : c.faint;
      g.fillRect(head, y, s.width - head, h);
      g.fillStyle = c.line;
      // Whole pixels: a lane's line stays one crisp line at the tile's size.
      g.fillRect(0, Math.round(y + h) - 1, s.width, 1);
      if (head > 20 && lane.name) {
        g.font = `${10 * k}px ${MONO}`;
        g.fillStyle = c.muted;
        g.textBaseline = "top";
        g.fillText(clipText(g, lane.name, head - 12 * k), 8 * k, y + 6 * k);
      }
      for (const b of lane.blocks) {
        const x = head + b.start * pps;
        drawBlock(g, b, { x, y: y + CLIP_INSET * k, w: Math.max(2, b.duration * pps), h: Math.max(2, h - 2 * CLIP_INSET * k - 1) }, k);
      }
      y += h;
    }
    g.fillStyle = c.line;
    g.fillRect(head, 0, 1, y);
    // The markers (`.marker-line`): a line in the marker's colour from the ruler down.
    for (const m of project.markers ?? []) {
      g.fillStyle = m.color || c.accent;
      g.fillRect(Math.round(head + m.time * pps), 0, Math.max(1, k), y);
    }
    return s.canvas;
  } finally {
    for (const f of frames.values()) f?.close();
    if (drawn) closePages(drawn.flatMap((l) => l.blocks));
    for (const url of urls) URL.revokeObjectURL(url);
    // The nested videos' media, read into object URLs by the resolver for this picture only.
    for (const hit of cache.values()) for (const a of Object.values(hit.ctx?.subAssets ?? {})) if (a.url?.startsWith("blob:")) URL.revokeObjectURL(a.url);
  }
}
