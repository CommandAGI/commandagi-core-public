// CAPTIONS FROM A TRANSCRIPT, WRITTEN AS TITLES (docs/media.md § captions). A take's transcript
// (`analysis/<take>.transcript.json`: each word with its start and end in the take's seconds) becomes short lines a
// viewer reads at a glance, placed on the timeline where the video's clips of that take play those words, kept inside
// each artboard's safe area, and added to the video as titles on a track of their own. The titles are ordinary
// `<title>` elements in the video's code (`writeBackVideo`), so the editor shows them and a person edits any of them.
//
// A line is grouped by time and length only: it ends at a pause, at its word or character limit, or at its time limit.
// Nothing reads what the words say.
//
// PURE: no DOM, no I/O.
import { addClipNode, editComposite, graphToProject, insertTrackNode } from "./graph";
import { createTextClip, createTrack } from "./project";
import type { OpGraph } from "@commandagi/document/graph/types";
import type { Clip, ClipOverride, Project, VideoArtboard } from "./types";

/** One word of a transcript, its times in seconds of the take (`w`, `start`, `end`, as faster-whisper writes them). */
export interface TimedWord {
  w: string;
  start: number;
  end: number;
}

/** A take's transcript: the take's path from the project folder, and its words. */
export interface Transcript {
  take: string;
  words: TimedWord[];
}

/** One caption: its words joined, and its times. */
export interface CaptionLine {
  text: string;
  start: number;
  end: number;
}

/** When a line ends. Rules of thumb for captions read on a phone: a few words, under two seconds, cut at a pause. */
export interface LineRules {
  /** Words in a line, at most. */
  maxWords: number;
  /** Characters in a line, spaces included, at most (a single longer word stands alone). */
  maxChars: number;
  /** A line's span from its first word's start to its last word's end, at most. */
  maxSeconds: number;
  /** A silence this long between two words ends the line. */
  pause: number;
  /** A line stays this long at least, when the next one leaves room. */
  minSeconds: number;
  /** A line stays this long after its last word, when the next one leaves room. */
  hold: number;
}

export const LINE_RULES: LineRules = { maxWords: 4, maxChars: 20, maxSeconds: 2, pause: 0.35, minSeconds: 0.7, hold: 0.2 };

/** Group timed words into lines, in order (each word is in one line). */
export function captionLines(words: readonly TimedWord[], rules: LineRules = LINE_RULES): CaptionLine[] {
  const groups: TimedWord[][] = [];
  let line: TimedWord[] = [];
  const chars = (ws: readonly TimedWord[]) => ws.reduce((n, w, i) => n + w.w.length + (i ? 1 : 0), 0);
  for (const word of words) {
    const w = { ...word, w: word.w.trim() };
    if (!w.w) continue;
    const last = line[line.length - 1];
    const ends =
      last &&
      (w.start - last.end >= rules.pause ||
        line.length >= rules.maxWords ||
        chars(line) + 1 + w.w.length > rules.maxChars ||
        w.end - line[0]!.start > rules.maxSeconds);
    if (ends) {
      groups.push(line);
      line = [];
    }
    line.push(w);
  }
  if (line.length) groups.push(line);
  return groups.map((g, i) => {
    const start = g[0]!.start, said = g[g.length - 1]!.end;
    const next = groups[i + 1]?.[0]?.start ?? Infinity;
    const end = Math.min(next, Math.max(said + rules.hold, start + rules.minSeconds));
    return { text: g.map((w) => w.w).join(" "), start, end: Math.max(end, said) };
  });
}

/** A clip of a take on the timeline: where it starts, and the take's seconds it plays. */
export interface TakeClip {
  start: number;
  in: number;
  out: number;
}

/**
 * The words the clips play, in timeline seconds: each word in the clip that plays its start, moved by that clip's
 * place; a word no clip plays is left out, and a word is cut at its clip's end.
 */
export function wordsOnTimeline(words: readonly TimedWord[], clips: readonly TakeClip[]): TimedWord[] {
  const out: TimedWord[] = [];
  for (const w of words) {
    const c = clips.find((c) => w.start >= c.in && w.start < c.out);
    if (!c) continue;
    const shift = c.start - c.in;
    out.push({ w: w.w, start: w.start + shift, end: Math.min(w.end, c.out) + shift });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The edges of a frame that a platform's buttons and labels cover, as fractions of its width and height. */
export interface SafeArea {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The part of a frame a caption may use. A landscape frame keeps EBU R 95's graphics-safe area (5 % in from each
 * edge). A tall frame (Shorts, Reels, TikTok) keeps clear of the platforms' overlays: the channel name, the
 * description and the buttons along the bottom and the right edge, the search bar at the top; these fractions are set
 * by eye from the apps' screens, not measured. A square or 4:5 frame (a feed) keeps a margin all round, more at the
 * bottom for the player's bar.
 */
export function safeAreaOf(width: number, height: number): SafeArea {
  const tall = height / width;
  if (tall >= 1.6) return { top: 0.12, right: 0.14, bottom: 0.22, left: 0.06 };
  if (tall >= 0.9) return { top: 0.06, right: 0.06, bottom: 0.1, left: 0.06 };
  return { top: 0.05, right: 0.05, bottom: 0.05, left: 0.05 };
}

/** The safe area in pixels: the rectangle `[x0, x1) × [y0, y1)` of a `width` × `height` frame. */
export function safeRect(width: number, height: number): { x0: number; y0: number; x1: number; y1: number } {
  const s = safeAreaOf(width, height);
  return { x0: width * s.left, y0: height * s.top, x1: width * (1 - s.right), y1: height * (1 - s.bottom) };
}

/** A title's line height in ems (app-video overlay.ts TEXT_LINE_HEIGHT), and a bold sans glyph's mean width, high. */
const LINE_HEIGHT = 1.2;
const GLYPH_WIDTH = 0.6;

/**
 * The captions' face: a bold sans every renderer has. The title's own default ends in the generic `sans-serif`, which
 * the headless renderer's Skia resolved to a serif face on Linux (2026-11-08); Liberation Sans is in its image.
 */
export const CAPTION_FONT = "Inter, Arial, Liberation Sans, DejaVu Sans, sans-serif";

/** How a caption sits on one frame: its font size, its outline, and its centre's offset from the frame's centre. */
export interface CaptionPlace {
  fontSize: number;
  strokeWidth: number;
  y: number;
}

/**
 * Where captions go on a `width` × `height` frame: centred across, low in the safe area, at a size whose longest line
 * (`maxChars`) fits the safe width centred, with room for that line to wrap once and stay inside.
 */
export function captionPlace(width: number, height: number, maxChars = LINE_RULES.maxChars): CaptionPlace {
  const r = safeRect(width, height);
  const across = width - 2 * Math.max(r.x0, width - r.x1);
  const preferred = Math.min(width, height) * 0.06;
  const fontSize = Math.round(Math.max(12, Math.min(preferred, across / (maxChars * GLYPH_WIDTH))));
  const centre = r.y1 - LINE_HEIGHT * fontSize;
  return { fontSize, strokeWidth: Math.max(2, Math.round(fontSize * 0.12)), y: Math.round(centre - height / 2) };
}

/** The platforms' frames (docs/media.md § output formats): what `addArtboards` adds by name. */
export const PLATFORM_ARTBOARDS: Record<string, VideoArtboard> = {
  shorts: { name: "shorts", width: 1080, height: 1920 },
  square: { name: "square", width: 1080, height: 1080 },
  x: { name: "x", width: 1080, height: 1350 },
};

/** The video with each of `artboards` it does not declare yet (by name), after its own. */
export function addArtboards(graph: OpGraph, artboards: readonly VideoArtboard[]): OpGraph {
  return editComposite(graph, (meta) => {
    const have = new Set((meta.artboards ?? []).map((a) => a.name));
    meta.artboards = [...(meta.artboards ?? []), ...artboards.filter((a) => !have.has(a.name)).map((a) => ({ ...a }))];
  });
}

/** The video's clips of `take` (a `<clip src>` path) on its video tracks. */
function clipsOfTake(project: Project, assets: Record<string, { path?: string; name?: string }>, take: string): TakeClip[] {
  const out: TakeClip[] = [];
  for (const t of project.tracks) {
    if (t.kind !== "video") continue;
    for (const c of t.clips) {
      const a = c.assetId ? assets[c.assetId] : undefined;
      if (!a || (a.path ?? a.name) !== take) continue;
      out.push({ start: c.start, in: c.inPoint || 0, out: (c.inPoint || 0) + c.duration * (c.speed || 1) });
    }
  }
  return out;
}

/**
 * The video with the transcript's captions on a video track in front of the others: one title a line, placed for the
 * video's own frame and, by an `<override artboard>`, for each artboard where it sits elsewhere. `track` names the
 * track: an empty track of that name is filled; a track of that name with titles in it is refused (a person may have
 * edited them), as is a transcript none of whose words the video plays.
 */
export function addCaptions(graph: OpGraph, transcript: Transcript, opts: { track?: string; rules?: LineRules } = {}): OpGraph {
  const name = opts.track ?? "Captions";
  const rules = opts.rules ?? LINE_RULES;
  const { project, assets } = graphToProject(graph);
  const clips = clipsOfTake(project, assets as Record<string, { path?: string; name?: string }>, transcript.take);
  if (!clips.length) throw new Error(`the video plays no clip of ${transcript.take}`);
  const lines = captionLines(wordsOnTimeline(transcript.words, clips), rules);
  if (!lines.length) throw new Error(`the video plays none of the words of ${transcript.take}`);
  let g = graph;
  let track = project.tracks.find((t) => t.name === name);
  if (track && track.clips.length) throw new Error(`the track "${name}" has ${track.clips.length} titles already: remove them, or name another track`);
  if (!track) {
    track = createTrack("video", name);
    g = insertTrackNode(g, track, 0);
  }
  // Times on a grid of whole frames that is also of whole milliseconds (3 frames at 30 fps, 0.1 s), so the code says
  // `start={2.3}`; one frame when the rate has none in six frames (29.97).
  const fps = project.settings.fps;
  const step = ([1, 2, 3, 4, 5, 6].map((k) => k / fps).find((s) => Math.abs(s * 1000 - Math.round(s * 1000)) < 1e-6) ?? 1 / fps);
  const ticks = (s: number) => Math.round(s / step);
  const own = captionPlace(project.settings.width, project.settings.height, rules.maxChars);
  const boards = (project.artboards ?? []).map((a) => ({ name: a.name, at: captionPlace(a.width, a.height, rules.maxChars) }));
  for (const line of lines) {
    // Seconds as `k / 10` reads them, not `k * 0.1`: the decimal the code shows.
    const from = ticks(line.start), to = Math.max(from + 1, ticks(line.end));
    const decimals = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
    const sec = (k: number) => Number((k * step).toFixed(decimals + 3));
    const clip: Clip = createTextClip(track.id, sec(from), Number((sec(to) - sec(from)).toFixed(decimals + 3)));
    clip.name = "Caption";
    clip.text = { ...clip.text!, text: line.text, fontFamily: CAPTION_FONT, fontSize: own.fontSize, strokeWidth: own.strokeWidth, strokeColor: "#000000", color: "#ffffff", bold: true, align: "center" };
    clip.transform = { ...clip.transform, y: own.y };
    const overrides: Record<string, ClipOverride> = {};
    for (const b of boards) {
      const o: ClipOverride = {};
      if (b.at.y !== own.y) o.transform = { y: b.at.y };
      const text: ClipOverride["text"] = {};
      if (b.at.fontSize !== own.fontSize) text.fontSize = b.at.fontSize;
      if (b.at.strokeWidth !== own.strokeWidth) text.strokeWidth = b.at.strokeWidth;
      if (Object.keys(text).length) o.text = text;
      if (Object.keys(o).length) overrides[b.name] = o;
    }
    if (Object.keys(overrides).length) clip.overrides = overrides;
    g = addClipNode(g, clip);
  }
  return g;
}
