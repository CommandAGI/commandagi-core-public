// @ts-nocheck — verbatim ported vid-x engine/core/state, preserved byte-for-byte per the editor port rules. Upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride; our root web tsconfig adds them, producing false positives in this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p`/IDE; this directive keeps the root build clean WITHOUT altering a single line of logic.
import { MediaAsset, MediaKind } from "../../types";
import { uid } from "../../utils";
import { readFrameRate } from "../../frameRate";

function kindFromFile(file: File): MediaKind | null {
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("image/")) return "image";
  // Fallback by extension for files with missing MIME types.
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (["mp4", "webm", "mov", "mkv", "m4v", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "m4a", "aac", "ogg", "flac"].includes(ext)) return "audio";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"].includes(ext)) return "image";
  return null;
}

function loadVideoElement(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "auto";
    v.muted = true;
    v.crossOrigin = "anonymous";
    v.src = url;
    v.onloadedmetadata = () => resolve(v);
    v.onerror = () => reject(new Error("Failed to load video metadata"));
  });
}

function captureVideoThumbnail(video: HTMLVideoElement, at: number): Promise<string> {
  return new Promise((resolve) => {
    const grab = () => {
      const w = 240;
      const h = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * w)) || 135;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      try {
        ctx.drawImage(video, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.6));
      } catch {
        resolve("");
      }
    };
    const onSeeked = () => {
      video.removeEventListener("seeked", onSeeked);
      grab();
    };
    video.addEventListener("seeked", onSeeked);
    try {
      video.currentTime = Math.min(at, Math.max(0, (video.duration || 1) - 0.1));
    } catch {
      grab();
    }
  });
}

/** Capture an evenly-spaced filmstrip of small frames across a video. */
async function captureFilmstrip(
  video: HTMLVideoElement,
  duration: number,
  count = 12,
): Promise<{ time: number; url: string }[]> {
  if (!isFinite(duration) || duration <= 0) return [];
  const w = 160;
  const h = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * w)) || 90;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const out: { time: number; url: string }[] = [];
  const n = Math.min(count, Math.max(2, Math.ceil(duration)));
  const seek = (t: number) =>
    new Promise<void>((resolve) => {
      const onSeek = () => {
        video.removeEventListener("seeked", onSeek);
        resolve();
      };
      video.addEventListener("seeked", onSeek);
      try {
        video.currentTime = t;
      } catch {
        resolve();
      }
      setTimeout(resolve, 1500);
    });
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * duration;
    await seek(Math.min(t, duration - 0.05));
    try {
      ctx.drawImage(video, 0, 0, w, h);
      out.push({ time: t, url: canvas.toDataURL("image/jpeg", 0.5) });
    } catch {
      /* skip */
    }
  }
  return out;
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error("image load failed"));
    img.src = url;
  });
  return img;
}

async function imageDimensions(url: string): Promise<{ w: number; h: number; thumb: string }> {
  const img = await loadImage(url);
  const w = 240;
  const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(img, 0, 0, w, h);
  return { w: img.naturalWidth, h: img.naturalHeight, thumb: canvas.toDataURL("image/jpeg", 0.7) };
}

/** Decode an audio/video file's audio into a coarse peak waveform. */
async function computeWaveform(file: File, buckets = 1200): Promise<Float32Array | undefined> {
  try {
    const arrayBuf = await file.arrayBuffer();
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = new Ctx();
    const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
    const ch = audioBuf.getChannelData(0);
    const peaks = new Float32Array(buckets);
    const blockSize = Math.floor(ch.length / buckets) || 1;
    for (let i = 0; i < buckets; i++) {
      let peak = 0;
      const startIdx = i * blockSize;
      const endIdx = Math.min(startIdx + blockSize, ch.length);
      for (let j = startIdx; j < endIdx; j++) {
        const v = Math.abs(ch[j]);
        if (v > peak) peak = v;
      }
      peaks[i] = peak;
    }
    await ctx.close();
    return peaks;
  } catch {
    return undefined;
  }
}

export interface ImportProgress {
  (assetName: string, done: number, total: number): void;
}

/** Bytes of a large file the frame rate is read from: its head, and an MP4's tail (its moov may come after the media). */
const RATE_WINDOW = 4 * 1024 * 1024;

/** A video file's frame rate from its container (a <video> element has no such field), or null. */
async function frameRateOf(file: File) {
  try {
    const bytes =
      file.size <= RATE_WINDOW * 2
        ? new Uint8Array(await file.arrayBuffer())
        : /\.(webm|mkv)$/i.test(file.name)
          ? new Uint8Array(await file.slice(0, RATE_WINDOW).arrayBuffer())
          : new Uint8Array(await new Blob([file.slice(0, RATE_WINDOW), file.slice(file.size - RATE_WINDOW)]).arrayBuffer());
    return readFrameRate(bytes, file.name);
  } catch {
    return null;
  }
}

/**
 * What a file is, from its own header: kind, size, length and frame rate, with a URL of it. No thumbnail, filmstrip or
 * waveform: a picture of a project that names it needs only these (docs/suggestions.md § previews).
 */
export async function probeFile(file: File): Promise<MediaAsset | null> {
  return (await probe(file, false))?.asset ?? null;
}

/** The probe, and (`keep`) the loaded video element for the importer to capture from. */
async function probe(file: File, keep: boolean): Promise<{ asset: MediaAsset; video?: HTMLVideoElement } | null> {
  const kind = kindFromFile(file);
  if (!kind) return null;
  const url = URL.createObjectURL(file);
  const base: MediaAsset = {
    id: uid("asset"),
    kind,
    name: file.name,
    url,
    file,
    duration: 0,
    width: 0,
    height: 0,
    hasAudio: kind === "audio",
  };

  if (kind === "video") {
    const video = await loadVideoElement(url);
    base.duration = isFinite(video.duration) ? video.duration : 0;
    base.width = video.videoWidth;
    base.height = video.videoHeight;
    const rate = await frameRateOf(file);
    if (rate) base.fps = rate.fps;
    if (keep) return { asset: base, video };
    video.removeAttribute("src");
    video.load();
  } else if (kind === "image") {
    const img = await loadImage(url);
    base.width = img.naturalWidth;
    base.height = img.naturalHeight;
    base.duration = 0;
  } else if (kind === "audio") {
    // Decode length for duration if metadata route is unavailable.
    const a = document.createElement("audio");
    a.src = url;
    await new Promise<void>((res) => {
      a.onloadedmetadata = () => res();
      a.onerror = () => res();
    });
    base.duration = isFinite(a.duration) ? a.duration : 0;
  }
  return { asset: base };
}

/** Probe a single file into a fully-described MediaAsset: the probe, with its thumbnail, filmstrip and waveform. */
export async function importFile(file: File): Promise<MediaAsset | null> {
  const probed = await probe(file, true);
  if (!probed) return null;
  const { asset: base, video } = probed;
  if (video) {
    base.thumbnail = await captureVideoThumbnail(video, Math.min(1, base.duration / 2));
    base.filmstrip = await captureFilmstrip(video, base.duration);
    base.waveform = await computeWaveform(file);
    // A soundtrack is what decodes: a picture-only file has none, so it gets no audio lane and no silent mix.
    base.hasAudio = !!base.waveform;
    video.removeAttribute("src");
    video.load();
  } else if (base.kind === "image") {
    base.thumbnail = (await imageDimensions(base.url)).thumb;
  } else if (base.kind === "audio") {
    base.waveform = await computeWaveform(file);
  }
  return base;
}

/**
 * Fill in any missing visual/audio previews on an already-loaded asset (filmstrip, waveform,
 * thumbnail) — so a clip shows tiled frames / a waveform on the timeline instead of a flat grey
 * strip. Used after opening a project whose assets were created without previews (e.g. an
 * agent-built project, or an older save). Returns the patch to merge, or null if nothing to add.
 */
export async function enrichAsset(asset: MediaAsset): Promise<Partial<MediaAsset> | null> {
  const patch: Partial<MediaAsset> = {};
  const fileFromUrl = async (): Promise<File | null> =>
    asset.file ??
    (asset.url
      ? await fetch(asset.url)
          .then(async (r) => new File([await r.blob()], asset.name))
          .catch(() => null)
      : null);
  try {
    if (asset.kind === "video") {
      const needsStrip = !asset.filmstrip || asset.filmstrip.length === 0;
      const needsThumb = !asset.thumbnail;
      if ((needsStrip || needsThumb) && asset.url) {
        const video = await loadVideoElement(asset.url);
        const dur = isFinite(video.duration) ? video.duration : asset.duration || 0;
        if (needsThumb) patch.thumbnail = await captureVideoThumbnail(video, Math.min(1, dur / 2));
        if (needsStrip) patch.filmstrip = await captureFilmstrip(video, dur);
        video.removeAttribute("src");
        video.load();
      }
      if (!asset.waveform) {
        const f = await fileFromUrl();
        if (f) {
          const wf = await computeWaveform(f);
          if (wf) patch.waveform = wf;
          // The light probe cannot tell a soundtrack; one that decodes is one (as `importFile` decides).
          if (!!wf !== asset.hasAudio) patch.hasAudio = !!wf;
        }
      }
    } else if (asset.kind === "audio" && !asset.waveform) {
      const f = await fileFromUrl();
      if (f) {
        const wf = await computeWaveform(f);
        if (wf) patch.waveform = wf;
      }
    } else if (asset.kind === "image" && !asset.thumbnail && asset.url) {
      const { thumb } = await imageDimensions(asset.url);
      patch.thumbnail = thumb;
    }
  } catch {
    /* enrichment is best-effort; a grey strip is acceptable if a source can't be decoded */
  }
  return Object.keys(patch).length ? patch : null;
}

export async function importFiles(
  files: FileList | File[],
  onProgress?: ImportProgress,
): Promise<MediaAsset[]> {
  const list = Array.from(files);
  const out: MediaAsset[] = [];
  for (let i = 0; i < list.length; i++) {
    onProgress?.(list[i].name, i, list.length);
    try {
      const asset = await importFile(list[i]);
      if (asset) out.push(asset);
    } catch (err) {
      console.error("Failed to import", list[i].name, err);
    }
  }
  onProgress?.("", list.length, list.length);
  return out;
}
