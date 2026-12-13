// The media a video in code names, read beside it (docs/formats.md § code as the source of truth): each source node's
// file is read and probed (a few at once), and each LUT effect's `.cube` is read and parsed. The editor
// (../useVideoCode.ts) and the picture of the file (../../preview.ts) both read a declared graph through this.
import { literals, setLiterals, type OpGraph } from "@commandagi/document/graph";
import type { ReadRelative } from "@commandagi/document/package";
import { VIDEO_OP, type SourceParams } from "../../graph";
import type { EffectInstance, LutData, MediaAsset } from "../../types";
import { parseCube } from "../../cube";
import { probeFile } from "./media";
import { MEDIA_EXTENSIONS, extensionOf } from "./projectFiles";

/** How many media files are read and probed at once (a browser holds a few dozen media players in all). */
const PROBES_AT_ONCE = 4;

/** `run` over `items`, at most `n` at once; → the results in the order of `items`. */
async function pool<T, R>(items: T[], n: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
  return out;
}

export interface Hydrated {
  graph: OpGraph;
  assets: Record<string, MediaAsset>;
  /** The media files the graph names that are not there or do not decode. */
  missing: string[];
}

/** The LUTs read so far, by path, with the bytes each came from: a `.cube` that changed on disk is parsed again. */
export type LutCache = Map<string, { bytes: Uint8Array; lut: LutData | null }>;

const sameBytes = (a: Uint8Array, b: Uint8Array) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * Read each media file `graph` names that `known` does not hold, and probe it (`probe`: the light probe by default: kind,
 * length, size and frame rate; the editor makes the timeline's filmstrips and waveforms after the file shows). `luts`
 * keeps the LUTs read so far, by path and by the file's bytes (null: it did not parse); a file whose bytes changed is read and parsed again. → the graph with the probed facts on its source nodes,
 * the assets by id, and the files that are missing.
 */
export async function hydrateMedia(
  graph: OpGraph,
  known: Record<string, MediaAsset>,
  { read, probe = probeFile, luts = new Map() }: { read: ReadRelative; probe?: (file: File) => Promise<MediaAsset | null>; luts?: LutCache },
): Promise<Hydrated> {
  const assets: Record<string, MediaAsset> = {};
  const missing: string[] = [];
  let g = graph;
  const sources = Object.values(graph.nodes).flatMap((node) => {
    if (node.type !== VIDEO_OP.source) return [];
    const declared = (literals(node) as unknown as SourceParams).asset as MediaAsset | undefined;
    return declared?.path ? [{ node, declared, path: declared.path }] : [];
  });
  // The files are read and probed a few at a time, never one after another: a cut of 25 files opens in the time of a
  // few, and the editor shows nothing of the file until all are probed.
  const probed = await pool(sources, PROBES_AT_ONCE, async ({ declared, path }): Promise<MediaAsset | null> => {
    const have = known[declared.id]?.path === path ? known[declared.id] : Object.values(known).find((a) => a.path === path);
    if (have) return { ...have, id: declared.id, path };
    const bytes = await read(path).catch(() => null);
    const asset = bytes
      ? await probe(new File([bytes as BlobPart], declared.name, { type: MEDIA_EXTENSIONS[extensionOf(declared.name)] ?? "" })).catch(() => null)
      : null;
    return asset ? { ...asset, id: declared.id, name: declared.name, path } : null;
  });
  sources.forEach(({ node, declared, path }, i) => {
    const asset = probed[i] ?? { ...declared, url: "" };
    if (!probed[i]) missing.push(path);
    assets[declared.id] = asset;
    const { file: _file, thumbnail: _t, filmstrip: _f, waveform: _w, url: _u, ...facts } = asset;
    g = setLiterals(g, node.id, { asset: { ...declared, ...facts, url: "" } });
  });
  for (const node of Object.values(g.nodes)) {
    if (node.type !== VIDEO_OP.clip) continue;
    const effects = (literals(node) as { effects?: (EffectInstance & { src?: string })[] }).effects;
    if (!effects?.some((fx) => fx.type === "lut" && fx.src)) continue;
    const next: EffectInstance[] = [];
    for (const fx of effects) {
      if (fx.type !== "lut" || !fx.src) {
        next.push(fx);
        continue;
      }
      const bytes = await read(fx.src).catch(() => null);
      const data = bytes ? new Uint8Array(bytes) : null;
      const cached = data ? luts.get(fx.src) : undefined;
      let lut: LutData | null;
      if (data && cached && sameBytes(cached.bytes, data)) lut = cached.lut;
      else {
        try {
          lut = data ? parseCube(new TextDecoder().decode(data), fx.src) : null;
        } catch {
          lut = null;
        }
        if (data) luts.set(fx.src, { bytes: data, lut });
      }
      if (!lut) missing.push(fx.src);
      next.push(lut ? { ...fx, lut } : fx);
    }
    g = setLiterals(g, node.id, { effects: next });
  }
  return { graph: g, assets, missing };
}
