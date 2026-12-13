// What a timeline block shows, drawn on a canvas: the one drawing of the picture of a video in code (../../preview.ts)
// and of the editor's timeline (../ui/Timeline.tsx), for the blocks whose body is a picture. A video or image
// clip's frame, a shape's glyph, a MIDI clip's notes; a composition's block holds the nested video's own timeline in
// miniature (its lanes and blocks over the part the clip plays, their frames and artboards too, at any depth), read
// through the nested-composition resolver; an artboard's block shows its drawing's page.
// @raw-canvas-ok: the TIMELINE as editor chrome draws it (lanes, clip blocks), like ../ui/Timeline.tsx. It is the
// editor's view of the video, not its authored 2D content.
import { literals, wireOf, type GraphNode, type OpGraph } from "@commandagi/document/graph/types";
import { connectedBindings } from "@commandagi/document/graph/variadic";
import { bakeGraphInputs, type InstanceResolver } from "@commandagi/document/graph";
import type { Context } from "../../../../../appkit/workbench/picture.js";
import { DENSITY, SANS, clip as clipText, decodeImage, fit } from "../../../../../appkit/workbench/picture.js";
import { CLIPS_PORT, VIDEO_OP, graphToProject, precompClipMap, trackOrder, type PrecompClipRef, type VideoEvalCtx } from "../../graph";
import { compileRenderableClip } from "../../overlay";
import { renderOverlay } from "../../overlayRender";
import type { RenderableResolver } from "../../renderableClip";
import { CLIP_INSET, kindTint } from "./timelineLayout";
import type { Clip, MediaAsset, MidiNote, RenderableOptions, StickerOptions } from "../../types";

/** The editor's clip label (editor.css `.clip-label`): 10 px type with 2 px above and below. */
const LABEL = { font: 10, padY: 2, padX: 6 };
/** A media element that never answers gives no frame after this. */
const MEDIA_WAIT_MS = 10000;
/** A label smaller than this is not drawn (a block in a nested miniature): it could not be read. */
const MIN_LABEL_PX = 5;
/** Nested timelines deeper than this are plain blocks (the editor's resolver walks to 8). */
const MAX_NEST = 6;

export interface Block {
  kind: string;
  name: string;
  start: number;
  duration: number;
  inPoint: number;
  speed: number;
  assetId?: string;
  notes: MidiNote[];
  sticker?: StickerOptions;
  renderable?: RenderableOptions;
  precomp?: PrecompClipRef;
  /** What the block's body shows: the asset's frame, or the artboard's page. */
  frame?: ImageBitmap | null;
  /** A composition's own timeline (null: refused, unresolved or too deep: a plain block). */
  nested?: Lane[] | null;
}
export interface Lane {
  kind: string;
  name: string;
  height: number;
  blocks: Block[];
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What the blocks draw from: the resolvers of the nested videos and drawings, and the frames already decoded. */
export interface Sources {
  instances: InstanceResolver<VideoEvalCtx>;
  artboards: RenderableResolver;
  /** Each video and image asset's frame, once, by its URL. */
  frames: Map<string, ImageBitmap | null>;
  /** The largest a frame is decoded at (CSS px). */
  size: { width: number; height: number };
}

/** What a node bound to a track shows as: its clip kind, a composition when its source is one, else its node type. */
function kindOf(node: GraphNode, graph: OpGraph): string {
  if (node.type !== VIDEO_OP.clip) return node.type.replace(/^video\./, "");
  const src = wireOf(node, "source");
  if (src && graph.nodes[src.node]?.type === VIDEO_OP.instance) return "composition";
  return String((literals(node) as { kind?: unknown }).kind ?? "video");
}

/** The tracks in the editor's order (front-most first) and every node bound to each, as blocks. */
export function lanesOf(graph: OpGraph): Lane[] {
  const lanes: Lane[] = [];
  const precomps = precompClipMap(graph);
  for (const id of trackOrder(graph)) {
    const track = graph.nodes[id];
    if (!track) continue;
    const t = literals(track) as { kind?: string; name?: string; height?: number };
    const blocks: Block[] = [];
    for (const b of connectedBindings(track, CLIPS_PORT)) {
      const node = graph.nodes[b.node];
      if (!node) continue;
      const p = literals(node) as Partial<{ name: string; start: number; duration: number; inPoint: number; speed: number; assetId: string; midi: { notes?: MidiNote[] }; sticker: StickerOptions; renderable: RenderableOptions }>;
      if (!Number.isFinite(p.start) || !(Number(p.duration) > 0)) continue;
      blocks.push({ kind: kindOf(node, graph), name: p.name ?? node.label ?? "", start: p.start!, duration: p.duration!, inPoint: p.inPoint ?? 0, speed: p.speed ?? 1, assetId: p.assetId, notes: p.midi?.notes ?? [], sticker: p.sticker, renderable: p.renderable, precomp: precomps[node.id] });
    }
    lanes.push({ kind: t.kind ?? "video", name: t.name ?? "", height: Number(t.height) > 0 ? Number(t.height) : 64, blocks });
  }
  return lanes;
}

/** The editor's clip as a block (a composition when `precomp` names its nested video). */
export function blockOfClip(clip: Clip, precomp: PrecompClipRef | undefined): Block {
  return { kind: precomp ? "composition" : clip.kind, name: clip.name, start: clip.start, duration: clip.duration, inPoint: clip.inPoint, speed: clip.speed, assetId: clip.assetId, notes: clip.midi?.notes ?? [], sticker: clip.sticker, renderable: clip.renderable, precomp };
}

/** One frame of a video or image asset at `at` seconds of its source, decoded no larger than `size`, or null. */
async function frameOf(asset: MediaAsset, at: number, size: { width: number; height: number }): Promise<ImageBitmap | null> {
  if (asset.kind === "image") {
    // A nested video's media are object URLs (the resolver read them); the document's own are files.
    const blob = asset.file ?? (asset.url ? await fetch(asset.url).then((r) => r.blob()).catch(() => null) : null);
    return blob ? decodeImage(blob, blob.type, size).catch(() => null) : null;
  }
  if (asset.kind !== "video" || !asset.url) return null;
  const el = document.createElement("video");
  el.muted = true;
  el.preload = "auto";
  el.src = asset.url;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no frame")), MEDIA_WAIT_MS);
      el.addEventListener("error", () => { clearTimeout(timer); reject(new Error("no frame")); }, { once: true });
      el.addEventListener("loadedmetadata", () => {
        el.addEventListener("seeked", () => { clearTimeout(timer); resolve(); }, { once: true });
        el.currentTime = Math.min(Math.max(0, at), Math.max(0, (el.duration || 0) - 0.05));
      }, { once: true });
    });
    const r = fit(el.videoWidth || 16, el.videoHeight || 9, size.width * DENSITY, size.height * DENSITY);
    return await createImageBitmap(el, { resizeWidth: Math.max(1, Math.round(r.w)), resizeHeight: Math.max(1, Math.round(r.h)), resizeQuality: "high" });
  } catch {
    return null;
  } finally {
    el.removeAttribute("src");
    el.load();
  }
}

/** A block as the editor's `.clip` draws it: the tint's gradient, a dark edge, the name, then its body. */
export function drawBlock(g: Context, b: Block, box: Box, k: number) {
  const tint = kindTint(b.kind).fill, r = 2 * k;
  g.save();
  g.beginPath();
  g.roundRect(box.x, box.y, box.w, box.h, r);
  g.clip();
  const grad = g.createLinearGradient(0, box.y, 0, box.y + box.h);
  grad.addColorStop(0, `rgba(${tint}, 0.80)`);
  grad.addColorStop(1, `rgba(${tint}, 0.53)`);
  g.fillStyle = grad;
  g.fillRect(box.x, box.y, box.w, box.h);
  const labelled = LABEL.font * k >= MIN_LABEL_PX;
  const labelH = labelled ? (LABEL.font + 2 * LABEL.padY + 3) * k : 0;
  drawBody(g, b, { x: box.x, y: box.y + labelH, w: box.w, h: Math.max(0, box.h - labelH) }, k);
  g.restore();
  g.strokeStyle = "rgba(0, 0, 0, 0.55)";
  g.lineWidth = 1;
  g.beginPath();
  g.roundRect(box.x + 0.5, box.y + 0.5, Math.max(1, box.w - 1), Math.max(1, box.h - 1), r);
  g.stroke();
  if (labelled && box.w > 14 * k && b.name) {
    g.save();
    g.font = `600 ${LABEL.font * k}px ${SANS}`;
    g.textBaseline = "top";
    g.shadowColor = "rgba(0, 0, 0, 0.5)";
    g.shadowBlur = 2 * k;
    g.shadowOffsetY = k;
    g.fillStyle = "rgba(255, 255, 255, 0.95)";
    g.fillText(clipText(g, b.name, box.w - 2 * LABEL.padX * k), box.x + LABEL.padX * k, box.y + LABEL.padY * k + 1);
    g.restore();
  }
}

/** A block's body (under its label): a frame as the thumbstrip (`.thumbstrip`, cover at 0.55), an artboard's whole
 *  page at the block's start (a page is mostly empty: a cover crop of a strip would lose what is on it), a shape's
 *  glyph, a MIDI clip's notes, a composition's own timeline. */
export function drawBody(g: Context, b: Block, body: Box, k: number) {
  if (b.frame && body.h > 1) {
    const page = !!b.renderable, c = fit(b.frame.width, b.frame.height, body.w, body.h, { mode: page ? "contain" : "cover" });
    g.globalAlpha = 0.55;
    g.drawImage(b.frame, body.x + (page ? 0 : c.x), body.y + c.y, c.w, c.h);
    g.globalAlpha = 1;
  }
  if (b.kind === "shape" && b.sticker && body.h > 4) {
    g.globalAlpha = 0.85;
    g.fillStyle = "#ffffff";
    g.font = `${Math.min(24 * k, body.h * 0.8)}px ${SANS}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(b.sticker.kind === "emoji" ? b.sticker.content : "◆", body.x + body.w / 2, body.y + body.h / 2);
    g.textAlign = "left";
    g.globalAlpha = 1;
  }
  if (b.notes.length && body.h > 4) {
    const pitches = b.notes.map((n) => n.pitch), lo = Math.min(...pitches), span = Math.max(1, Math.max(...pitches) - lo);
    g.fillStyle = "rgba(255, 255, 255, 0.85)";
    for (const n of b.notes) {
      const x = body.x + (n.start / b.duration) * body.w, w = Math.max(1, (n.duration / b.duration) * body.w);
      g.fillRect(x, body.y + body.h - 2 * k - ((n.pitch - lo) / span) * Math.max(1, body.h - 6 * k), Math.min(w, body.x + body.w - x), Math.max(1, 2 * k));
    }
  }
  if (b.nested?.length && body.h > 4) drawNested(g, b, b.nested, body, k);
}

/**
 * A composition's body: the nested video's lanes at their heights, scaled to the body, over the part of its own
 * timeline the clip plays (in-point to in-point + duration × speed), each of its blocks drawn as a block is.
 */
function drawNested(g: Context, b: Block, lanes: Lane[], body: Box, k: number) {
  const pad = Math.max(1, k), area = { x: body.x + pad, y: body.y + pad, w: body.w - 2 * pad, h: body.h - 2 * pad };
  const span = b.duration * b.speed, total = lanes.reduce((n, l) => n + l.height, 0);
  if (!(span > 0) || !(total > 0) || area.w < 2 || area.h < 2) return;
  const nk = Math.min(k, area.h / total), pps = area.w / span;
  g.save();
  g.beginPath();
  g.rect(area.x, area.y, area.w, area.h);
  g.clip();
  g.fillStyle = "rgba(0, 0, 0, 0.35)";
  g.fillRect(area.x, area.y, area.w, area.h);
  let y = area.y;
  for (const lane of lanes) {
    const h = (lane.height / total) * area.h;
    g.fillStyle = "rgba(0, 0, 0, 0.35)";
    g.fillRect(area.x, Math.round(y + h) - 1, area.w, 1);
    for (const nb of lane.blocks) {
      const x = area.x + (nb.start - b.inPoint) * pps, w = nb.duration * pps;
      if (x + w < area.x || x > area.x + area.w) continue;
      const inset = Math.min(CLIP_INSET * nk, h / 4);
      drawBlock(g, nb, { x, y: y + inset, w: Math.max(1, w), h: Math.max(1, h - 2 * inset - 1) }, nk);
    }
    y += h;
  }
  g.restore();
}

/** An artboard's page, drawn at the frame size of the video that holds it, scaled to `s.size`; null when unresolved. */
async function pageOf(opts: RenderableOptions, frame: { width: number; height: number }, s: Sources): Promise<ImageBitmap | null> {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, frame.width);
    canvas.height = Math.max(1, frame.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const report = renderOverlay(ctx, compileRenderableClip(opts, canvas.width, canvas.height), { renderable: s.artboards });
    if (JSON.stringify(report).includes("renderable-unresolved")) return null;
    const r = fit(canvas.width, canvas.height, s.size.width * DENSITY, s.size.height * DENSITY);
    return await createImageBitmap(canvas, { resizeWidth: Math.max(1, Math.round(r.w)), resizeHeight: Math.max(1, Math.round(r.h)), resizeQuality: "high" });
  } catch {
    return null;
  }
}

/**
 * What one block's body shows: an asset's frame, an artboard's page (at `frameSize`, the frame of the video that holds
 * it), a composition's own lanes (read through the resolver, to `MAX_NEST` deep; a refused or missing one stays a
 * plain block). `depth`: how deep the video that holds the block is nested.
 */
export async function fillBlock(b: Block, assets: Record<string, MediaAsset>, frameSize: { width: number; height: number }, s: Sources, depth: number): Promise<void> {
  const asset = b.assetId ? assets[b.assetId] : undefined;
  if (asset?.url) {
    if (!s.frames.has(asset.url)) s.frames.set(asset.url, await frameOf(asset, b.inPoint + b.duration * b.speed * 0.1, s.size));
    b.frame = s.frames.get(asset.url) ?? null;
  } else if (b.renderable) b.frame = await pageOf(b.renderable, frameSize, s);
  else if (b.precomp) {
    const hit = depth < MAX_NEST ? s.instances.get(b.precomp.ref) : undefined;
    b.nested = hit ? await timelineOf(bakeGraphInputs(hit.graph, b.precomp.overrides), hit.ctx?.subAssets ?? {}, s, depth + 1) : null;
  }
}

/** The lanes of one video, each block filled with what its body shows (fillBlock). */
export async function timelineOf(graph: OpGraph, assets: Record<string, MediaAsset>, s: Sources, depth: number): Promise<Lane[]> {
  const lanes = lanesOf(graph);
  const { project } = graphToProject(graph);
  for (const b of lanes.flatMap((l) => l.blocks)) await fillBlock(b, assets, project.settings, s, depth);
  return lanes;
}

/** The artboards' pages of these blocks, at any depth (the assets' frames are closed by their map). */
export function closePages(blocks: Block[]) {
  for (const b of blocks) {
    if (b.renderable) b.frame?.close();
    if (b.nested) closePages(b.nested.flatMap((l) => l.blocks));
  }
}
