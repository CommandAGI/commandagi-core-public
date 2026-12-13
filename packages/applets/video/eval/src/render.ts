import { temporaryMediaExtension } from "./transport/media.js";
// The /render core: the op graph a video's code (`X.vid.tsx`) declares → MP4, WebM or GIF for the ffmpeg-FEASIBLE
// subset: what the `render` operation declares (app-video/operation-options `RenderOptions`), as the browser's
// exporter writes it (the same formats, the same bitrate of a quality, the same part between start and end).
//
// This module is the ffmpeg ADAPTER. All the interpretation of the video model lives in the pure,
// runtime-agnostic `buildRenderPlan` (vendored @commandagi/app-video/render-plan) — the SAME
// plan a future WebCodecs client renderer will consume. Here we only translate that abstract plan into
// a concrete fluent-ffmpeg filtergraph:
//   • VIDEO: each base-layer segment is trimmed + framed (scale/pad/crop by fit mode) to WxH, then the
//     segments are chained with xfade (supported transitions) or concat (cuts) into one stream.
//   • AUDIO: each contributing clip is decoded to mono PCM (via ffmpeg), run through its clip-level
//     insert chain + gain with the SHARED dsp processors, summed into a per-track buffer, then mixed
//     down with @commandagi/document/audio/dsp `mixdown` (DRY with the client preview path) → WAV.
//   • ENCODE: the part between start and end of video.mp4 + audio.wav → out.mp4 (H.264 / AAC), out.webm
//     (VP9 / Opus) or out.gif (a palette of its own, no sound), at the bitrate the quality names.
//
// Anything the reduced plan dropped (plan.unsupported) plus anything THIS renderer can't express
// (media not supplied, an anchor off the picture's centre) is returned honestly in `unsupported[]`, with
// `supported = unsupported.length === 0`. We still render everything we can. A clip's transform and opacity, keyed or
// not, are drawn on every track: each frame's value comes from `keyedPlacement`, the function the editor's preview
// draws from, and moves ffmpeg's filters through sendcmd (placementOf below).
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpeg from "fluent-ffmpeg";
import ffmpegStatic from "ffmpeg-static";
import {
  buildRenderPlan,
  renderBitrate,
  renderSpan,
  toMixSpec,
  type RenderPlan,
  type VideoSegment,
} from "@commandagi/app-video/render-plan";
import type { Clip, TransitionKind } from "@commandagi/app-video/types";
import { keyedPlacement, PICTURE_KEYS } from "@commandagi/app-video/keyframes";
import type { RenderOptions } from "@commandagi/app-video/operation-options";
import { graphToProject, VIDEO_OP } from "@commandagi/app-video/graph";
import { applyArtboard, artboardOf } from "@commandagi/app-video/artboards";
import type { OpGraph } from "@commandagi/document/graph/types";
import { renderablePlacementAt } from "@commandagi/app-video/renderableClip";
import { mixdown, renderChain, renderChainStereo, peak, type AudioChain, type AudioNodeSpec, type StereoBuffer } from "@commandagi/document/audio/dsp";

const execFileP = promisify(execFile);
// Pick an ffmpeg that actually has the lavfi input device. The bundled ffmpeg-static arm64 binary is
// built WITHOUT it (avdevice), so `-f lavfi -i color=...` — how we synthesize solid-color slide
// backgrounds — fails with "Input format lavfi is not available" and 400s every text-slide render. The
// Docker image installs Debian's ffmpeg (lavfi included); prefer it by EXISTENCE on disk (not just the
// FFMPEG_PATH env, which we don't want to depend on propagating) and verify lavfi at startup.
function hasLavfi(bin: string): boolean {
  // Functional probe — the only reliable test: actually synthesize one lavfi frame. (`-devices`/`-formats`
  // listings vary by build; a real `-f lavfi` invocation is definitive.) exit 0 → lavfi works.
  try {
    execFileSync(
      bin,
      [
        "-hide_banner",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=16x16:d=0.04",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ],
      {
        stdio: "ignore",
      },
    );
    return true;
  } catch {
    return false;
  }
}
function pickFfmpeg(): string {
  const candidates = [
    process.env.FFMPEG_PATH,
    "/usr/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    ffmpegStatic as unknown as string,
  ].filter((p): p is string => !!p);
  for (const bin of candidates) {
    // env/static paths are trusted as-is; explicit filesystem paths must exist before we probe them.
    if (
      bin !== process.env.FFMPEG_PATH &&
      bin !== (ffmpegStatic as unknown as string) &&
      !existsSync(bin)
    )
      continue;
    if (hasLavfi(bin)) {
      // eslint-disable-next-line no-console
      console.log(`[video-eval] using ffmpeg=${bin} (lavfi ok)`);
      return bin;
    }
  }
  const fallback = (ffmpegStatic as unknown as string) || "ffmpeg";
  // eslint-disable-next-line no-console
  console.warn(
    `[video-eval] NO ffmpeg with lavfi found among ${candidates.join(", ")}; using ${fallback} (solid-color slides will fail)`,
  );
  return fallback;
}
const FFMPEG = pickFfmpeg();
ffmpeg.setFfmpegPath(FFMPEG);
// fluent-ffmpeg 2.1 reads `ffmpeg -formats` by a pattern of two flag columns; from ffmpeg 7 the list has a third
// (" D d lavfi": a device), so it reads the name as "d" and refuses `-f lavfi` as "not available". The probe above
// ran lavfi for real, so when it passed, the format list says so.
if (hasLavfi(FFMPEG)) {
  const proto = ffmpeg.prototype as unknown as { availableFormats: (cb: (err: Error | null, formats: Record<string, unknown>) => void) => void };
  const formats = proto.availableFormats;
  proto.availableFormats = function (this: unknown, cb) {
    formats.call(this, (err, list) => cb(err, err ? list : { lavfi: { description: "Libavfilter virtual input device", canDemux: true, canMux: false }, ...list }));
  };
}

export interface RenderResult {
  bytes: Buffer;
  format: RenderOptions["format"];
  supported: boolean;
  unsupported: string[];
  notes: string;
}

/** The stages before the last encode keep more than any quality of the written file needs: it encodes them again. */
const INTERMEDIATE_CRF = "14";

/** The last encode's video and audio arguments per container. A GIF is made by its own filter (a palette), with no sound. */
const ENCODE: Record<Exclude<RenderOptions["format"], "gif">, { video: (bitrate: number) => string[]; audio: string[] }> = {
  mp4: {
    video: (b) => ["-c:v", "libx264", "-preset", "veryfast", "-b:v", String(b), "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
    audio: ["-c:a", "aac", "-b:a", "192k"],
  },
  webm: {
    video: (b) => ["-c:v", "libvpx-vp9", "-b:v", String(b), "-deadline", "realtime", "-cpu-used", "6", "-row-mt", "1", "-pix_fmt", "yuv420p"],
    audio: ["-c:a", "libopus", "-b:a", "192k"],
  },
};

/** ffmpeg xfade transition name for each editor transition the reduced plan promises. */
const XFADE: Partial<Record<TransitionKind, string>> = {
  crossDissolve: "fade",
  fadeToBlack: "fadeblack",
  fadeToWhite: "fadewhite",
  dipToColor: "fade",
  wipeLeft: "wipeleft",
  wipeRight: "wiperight",
  wipeUp: "wipeup",
  wipeDown: "wipedown",
  pushLeft: "slideleft",
  pushRight: "slideright",
  slideUp: "slideup",
  slideDown: "slidedown",
  iris: "circleopen",
  pixelDissolve: "pixelize",
  zoomIn: "zoomin",
};

const ms2s = (ms: number) => ms / 1000;

/** '#rrggbb' → 'RRGGBB' hex ffmpeg understands via 0x-prefixing; falls back to 'black'. */
function ffColor(hex: string): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex || "");
  return m ? `0x${m[1]}` : "black";
}

/** Run the one ffmpeg command `build` declares. `build` ends in `.save(path)`, which starts it: fluent-ffmpeg's
 *  `save` is `output(path).run()`, so a second `run()` here would start a second ffmpeg writing the same file. */
function runFfmpeg(build: (cmd: ffmpeg.FfmpegCommand) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cmd = ffmpeg();
    // ffmpeg's last lines name the filter or input that failed; its message alone says only "Conversion failed!".
    cmd.on("end", () => resolve()).on("error", (e: Error, _out?: string, err?: string) => reject(new Error(`${e.message}\n${(err ?? "").trim().split("\n").slice(-12).join("\n")}`)));
    build(cmd);
  });
}

/** Per-segment normalization: trim/frame the input to a full WxH, fps'd, yuv420p stream `[label]`. */
function normalizeFilter(
  seg: VideoSegment,
  inputIdx: number,
  label: string,
  plan: RenderPlan,
  firstFadeInMs: number,
  look: Placement | null,
): string {
  const { width: W, height: H, background } = plan;
  const bg = ffColor(background);
  let chain: string;
  if (look && !look.still) return placedSegmentFilter(seg, inputIdx, label, plan, firstFadeInMs, look);
  switch (seg.fit) {
    case "fill":
      chain = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
      break;
    case "stretch":
      chain = `scale=${W}:${H}`;
      break;
    case "fit":
    default:
      chain = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${bg}`;
      break;
  }
  return `[${inputIdx}:v]${chain}${timing(seg, plan, firstFadeInMs)}[${label}]`;
}

/** One frame's placement of a picture, in the editor's units: pixels from the frame's centre (y down), scale factors,
 *  degrees clockwise, and opacity. */
interface Look {
  x: number;
  y: number;
  sx: number;
  sy: number;
  rot: number;
  opacity: number;
}

/**
 * How one picture is drawn as the editor's compositor draws it (ui/engine/compositor.ts modelMatrix): at its fit scale
 * times its own, turned about its centre, its centre at the frame's centre plus (x, y), at its opacity. `filters` run on
 * the picture (RGBA) after its framing, `overlay` puts it on what is under it, and `commands` (sendcmd lines) move all
 * of them frame by frame when the clip keys them. `still`: the picture at the centre, unscaled, unturned and opaque.
 */
interface Placement {
  still: boolean;
  filters: string[];
  overlay: string;
  commands: string | null;
  /** The file the commands are written to, before the ffmpeg run that reads them. */
  commandFile?: string;
}

/** A scale a key may reach that ffmpeg can still draw (a picture of no size has no pixels to scale). */
const MIN_SCALE = 0.01;
const num = (v: number) => (Math.round(v * 10000) / 10000).toString();

/**
 * The clip's look at each frame of its span, from `keyedPlacement`, the one function the editor's preview draws from
 * (app-video keyframes.ts): one look when no key moves its picture.
 */
function looksOf(clip: Clip, fps: number): Look[] {
  const at = (local: number): Look => {
    const { transform: t, opacity } = keyedPlacement(clip, local);
    return {
      x: t.x ?? 0,
      y: t.y ?? 0,
      sx: Math.max(MIN_SCALE, t.scaleX ?? 1),
      sy: Math.max(MIN_SCALE, t.scaleY ?? 1),
      rot: t.rotation ?? 0,
      opacity: Math.max(0, Math.min(1, opacity ?? 1)),
    };
  };
  const keyed = (clip.keyframes ?? []).some((k) => k.keys.length > 0 && PICTURE_KEYS.includes(k.property as never));
  if (!keyed) return [at(0)];
  const frames = Math.max(1, Math.ceil((clip.duration || 0) * fps));
  return Array.from({ length: frames + 1 }, (_, k) => at(k / fps));
}

/**
 * The placement of `clip`'s picture (none: the picture as it is, at the centre). `id` names its filters for the
 * commands; `t0` is the time its first frame has in the stream the commands read (the segment's 0, or the overlay's
 * start on the timeline).
 */
function placementOf(clip: Clip | undefined, id: string, fps: number, t0: number): Placement {
  const looks = clip ? looksOf(clip, fps) : [{ x: 0, y: 0, sx: 1, sy: 1, rot: 0, opacity: 1 }];
  const first = looks[0];
  const scaled = looks.some((l) => Math.abs(l.sx - 1) > 1e-4 || Math.abs(l.sy - 1) > 1e-4);
  const turned = looks.some((l) => Math.abs(l.rot) > 1e-3);
  const faded = looks.some((l) => l.opacity < 0.999);
  const moved = looks.some((l) => Math.abs(l.x) >= 0.05 || Math.abs(l.y) >= 0.05);
  const rad = (deg: number) => num((deg * Math.PI) / 180);
  const filters: string[] = [];
  if (scaled) filters.push(`scale@${id}=w='iw*${num(first.sx)}':h='ih*${num(first.sy)}'`);
  // rotate's canvas is set once, from the first frame's size: it is made large enough for the largest scale a key reaches.
  const grow = Math.max(1, ...looks.map((l) => Math.max(l.sx / first.sx, l.sy / first.sy)));
  if (turned) filters.push(`rotate@${id}=a=${rad(first.rot)}:ow='hypot(iw,ih)*${num(grow)}':oh=ow:c=none`);
  if (faded) filters.push(`colorchannelmixer@${id}=aa=${num(first.opacity)}`);
  const x = (l: Look) => `(main_w-overlay_w)/2+${num(l.x)}`;
  const y = (l: Look) => `(main_h-overlay_h)/2+${num(l.y)}`;
  const lines: string[] = [];
  for (let k = 1; k < looks.length; k++) {
    const a = looks[k - 1], b = looks[k], cmds: string[] = [];
    if (scaled && (a.sx !== b.sx || a.sy !== b.sy)) cmds.push(`scale@${id} w iw*${num(b.sx)}`, `scale@${id} h ih*${num(b.sy)}`);
    if (turned && a.rot !== b.rot) cmds.push(`rotate@${id} a ${rad(b.rot)}`);
    if (faded && a.opacity !== b.opacity) cmds.push(`colorchannelmixer@${id} aa ${num(b.opacity)}`);
    if (a.x !== b.x) cmds.push(`overlay@${id} x ${x(b)}`);
    if (a.y !== b.y) cmds.push(`overlay@${id} y ${y(b)}`);
    // A quarter frame early, so the command is in before the frame it is for, whatever the rounding of its time.
    if (cmds.length) lines.push(`${(t0 + (k - 0.25) / fps).toFixed(6)} ${cmds.join(", ")};`);
  }
  return {
    still: !scaled && !turned && !faded && !moved,
    filters,
    overlay: `overlay@${id}=x='${x(first)}':y='${y(first)}':eval=frame`,
    commands: lines.length ? lines.join("\n") + "\n" : null,
  };
}

/** The placement's filters on a picture, with the commands that move them first in the chain. */
const placed = (look: Placement) => [...(look.commandFile ? [`sendcmd=f='${look.commandFile}'`] : []), ...look.filters].map((f) => `,${f}`).join("");

/**
 * A base-track segment that is not drawn whole at the centre: its picture framed (fit, fill or stretch), then placed
 * on the background. The overlay clips what falls outside the frame, so a punch-in and a picture moved off an edge
 * both hold.
 */
function placedSegmentFilter(seg: VideoSegment, inputIdx: number, label: string, plan: RenderPlan, firstFadeInMs: number, look: Placement): string {
  const { width: W, height: H, fps } = plan;
  const fit = seg.fit === "stretch" ? `scale=${W}:${H}` : `scale=${W}:${H}:force_original_aspect_ratio=${seg.fit === "fill" ? "increase" : "decrease"}`;
  const picture = `p${label}`, ground = `b${label}`;
  return [
    // The picture's first frame is at 0: a seeked input keeps its own start, and the overlay draws only the
    // background until the picture's first timestamp (the first frame of a punched-in cut was black).
    `[${inputIdx}:v]setpts=PTS-STARTPTS,${fit},setsar=1,format=rgba${placed(look)}[${picture}]`,
    `color=c=${ffColor(plan.background)}:s=${W}x${H}:r=${fps}:d=${ms2s(seg.durMs)}[${ground}]`,
    `[${ground}][${picture}]${look.overlay}:shortest=1${timing(seg, plan, firstFadeInMs)}[${label}]`,
  ].join(";");
}

/** What every segment's picture gets after its framing: a constant frame rate, 4:2:0, and its fades. */
function timing(seg: VideoSegment, plan: RenderPlan, firstFadeInMs: number): string {
  // Re-time before `fps`: from ffmpeg 7, a `setpts` after `fps` leaves the stream without a frame rate
  // (1/0), and xfade refuses it ("The inputs needs to be a constant frame rate").
  let chain = `,setsar=1,setpts=PTS-STARTPTS,fps=${plan.fps},settb=1/${plan.fps},format=yuv420p`;
  // Per-segment fades (from a 'fade' animIn/animOut preset, or a leading fade-from-color on the FIRST clip).
  const fadeInMs = Math.max(seg.fadeInMs, firstFadeInMs);
  if (fadeInMs > 0)
    chain += `,fade=t=in:st=0:d=${ms2s(Math.min(fadeInMs, seg.durMs))}:color=${seg.fadeColor === "white" ? "white" : "black"}`;
  if (seg.fadeOutMs > 0)
    chain += `,fade=t=out:st=${ms2s(Math.max(0, seg.durMs - seg.fadeOutMs))}:d=${ms2s(Math.min(seg.fadeOutMs, seg.durMs))}:color=black`;
  return chain;
}

/** Decode one clip's audio to a mono Float32 buffer at `sampleRate` via ffmpeg (raw f32le). */
async function decodeMono(
  path: string,
  srcInMs: number,
  durMs: number,
  sampleRate: number,
): Promise<Float32Array> {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-ss",
    String(ms2s(srcInMs)),
    "-t",
    String(ms2s(durMs)),
    "-i",
    path,
    "-vn",
    "-ac",
    "1",
    "-ar",
    String(sampleRate),
    "-f",
    "f32le",
    "pipe:1",
  ];
  const { stdout } = await execFileP(FFMPEG, args, {
    encoding: "buffer",
    maxBuffer: 1024 * 1024 * 1024,
  });
  const buf = stdout as unknown as Buffer;
  const n = Math.floor(buf.length / 4);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

/** Raw float samples (`channels` interleaved) through one ffmpeg audio filter → its output samples and its log. */
async function ffmpegAudio(samples: Float32Array, channels: 1 | 2, sampleRate: number, filter: string, keep = true): Promise<{ samples: Float32Array; log: string }> {
  const fmt = ["-f", "f32le", "-ar", String(sampleRate), "-ac", String(channels)];
  const args = ["-hide_banner", "-nostats", ...fmt, "-i", "pipe:0", "-af", filter, ...(keep ? [...fmt, "pipe:1"] : ["-f", "null", "-"])];
  return await new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [], err: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", reject);
    child.on("close", (code) => {
      const log = Buffer.concat(err).toString("utf8");
      if (code !== 0) return reject(new Error(`ffmpeg -af ${filter}: exit ${code}: ${log.slice(-400)}`));
      const b = Buffer.concat(out);
      const n = Math.floor(b.length / 4);
      const s = new Float32Array(n);
      for (let i = 0; i < n; i++) s[i] = b.readFloatLE(i * 4);
      resolve({ samples: s, log });
    });
    child.stdin.on("error", () => {}); // a failed ffmpeg closes its input early; the exit code says why
    child.stdin.end(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  });
}

/** The integrated loudness (EBU R128, BS.1770) of interleaved samples, in LUFS; null when too short or silent to gate. */
export async function integratedLoudness(samples: Float32Array, channels: 1 | 2, sampleRate: number): Promise<number | null> {
  const { log } = await ffmpegAudio(samples, channels, sampleRate, "ebur128=framelog=quiet", false);
  const m = /Integrated loudness:\s*I:\s*(-?[\d.]+|-inf|nan)\s*LUFS/i.exec(log);
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v > -70 ? v : null;
}

/**
 * The offline ops on interleaved samples: `denoise` (afftdn) and `loudness` (one gain to the target, measured by
 * ebur128, then alimiter under the peak; the sound is left as it is when the measure finds nothing to gate).
 */
async function offlineOp(samples: Float32Array, channels: 1 | 2, sampleRate: number, node: AudioNodeSpec): Promise<Float32Array> {
  if (node.kind === "denoise") {
    const nr = Math.min(97, Math.max(0.01, node.reductionDb)), nf = Math.min(-20, Math.max(-80, node.floorDb));
    const { samples: out } = await ffmpegAudio(samples, channels, sampleRate, `afftdn=nr=${nr}:nf=${nf}:tn=1`);
    return out.length === samples.length ? out : Float32Array.from({ length: samples.length }, (_, i) => out[i] ?? 0);
  }
  if (node.kind === "loudness") {
    const measured = await integratedLoudness(samples, channels, sampleRate);
    if (measured === null) return samples;
    const g = Math.pow(10, (node.targetLufs - measured) / 20);
    const lifted = samples.map((x) => x * g);
    const limit = Math.min(1, Math.max(0.0625, Math.pow(10, node.peakDb / 20)));
    const { samples: out } = await ffmpegAudio(lifted, channels, sampleRate, `alimiter=limit=${limit.toFixed(5)}:attack=5:release=50:level=disabled`);
    return out.length === samples.length ? out : Float32Array.from({ length: samples.length }, (_, i) => out[i] ?? 0);
  }
  return samples;
}

const offline = (n: AudioNodeSpec) => n.kind === "denoise" || n.kind === "loudness";

/** A mono chain: the shared dsp for its pure nodes, ffmpeg for its offline ops, in the chain's order. */
async function applyChain(buf: Float32Array, chain: AudioChain, sampleRate: number): Promise<Float32Array> {
  let out = buf;
  for (const node of chain) out = offline(node) ? await offlineOp(out, 1, sampleRate, node) : renderChain(out, [node], sampleRate);
  return out;
}

/** The master's chain over the stereo mix, in place: an offline op measures and processes both channels together. */
async function applyChainStereo(st: StereoBuffer, chain: AudioChain, sampleRate: number): Promise<void> {
  for (const node of chain) {
    if (!offline(node)) {
      renderChainStereo(st, [node], sampleRate);
      continue;
    }
    const n = st.left.length, both = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      both[2 * i] = st.left[i];
      both[2 * i + 1] = st.right[i];
    }
    const out = await offlineOp(both, 2, sampleRate, node);
    for (let i = 0; i < n; i++) {
      st.left[i] = out[2 * i];
      st.right[i] = out[2 * i + 1];
    }
  }
}

/** Encode an interleaved stereo Float32 pair to a 16-bit PCM WAV Buffer. */
function encodeWav(left: Float32Array, right: Float32Array, sampleRate: number): Buffer {
  const frames = Math.max(left.length, right.length);
  const dataBytes = frames * 4; // 2 channels * 2 bytes
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // fmt chunk size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(2, 22); // channels
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28); // byte rate
  buf.writeUInt16LE(4, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  const clamp = (v: number) => (v > 1 ? 1 : v < -1 ? -1 : v);
  let o = 44;
  for (let i = 0; i < frames; i++) {
    buf.writeInt16LE((clamp(left[i] || 0) * 32767) | 0, o);
    buf.writeInt16LE((clamp(right[i] || 0) * 32767) | 0, o + 2);
    o += 4;
  }
  return buf;
}

/**
 * `fps` is deliberately NOT an option here.
 *
 * A document's frame rate is the unit its own numbers count in (`@commandagi/app-video/timebase`), so a
 * caller-side override compiled the same video to different frame boundaries than the document
 * describes. Resolution stays overridable — a proof render at half size is a property of THIS render.
 */
export async function renderGraph(
  graph: OpGraph,
  opts: { width?: number; height?: number; files?: Record<string, Uint8Array> } & Partial<RenderOptions> = {},
): Promise<RenderResult> {
  // The video's op graph plus the media files its code names (`opts.files`, keyed by the relative path the
  // code names them by) → Project + media metadata + raw media bytes.
  let project: import("@commandagi/app-video/types").Project;
  let assetsMeta: Record<string, import("@commandagi/app-video/types").MediaAsset>;
  const assetBytes: Record<string, { bytes: Uint8Array; mime?: string }> = {};
  const files: Record<string, Uint8Array> = opts.files ?? {};
  try {
    if (!graph || typeof graph !== "object" || !graph.nodes) throw new Error("graph is not an op graph");
    const r = graphToProject(graph);
    project = r.project;
    assetsMeta = r.assets;
    if (!project || !Array.isArray(project.tracks)) throw new Error("not a video project");
    // One of the video's own artboards: its size, and each clip with that artboard's overrides (artboards.ts).
    if (opts.artboard !== undefined) {
      if (!artboardOf(project, opts.artboard)) {
        const names = (project.artboards ?? []).map((a) => `"${a.name}"`);
        throw new Error(`the video declares no artboard "${opts.artboard}"${names.length ? ` (it declares ${names.join(", ")})` : ""}`);
      }
      project = applyArtboard(project, opts.artboard);
    }
    // Each source node names its media file beside the code (`__asset.$file`, the code's `src`).
    const lost: string[] = [];
    for (const node of Object.values(graph.nodes)) {
      if (node.type !== VIDEO_OP.source) continue;
      const p = node.inputs as { asset?: { id?: string }; __asset?: { kind?: string; $file?: string; mime?: string } };
      const id = p.asset?.id, path = p.__asset?.kind === "file" ? p.__asset.$file : undefined;
      if (!id || !path) continue;
      const bytes = files[path];
      if (bytes) assetBytes[id] = { bytes, ...(p.__asset?.mime ? { mime: p.__asset.mime } : {}) };
      else lost.push(path);
    }
    if (lost.length) throw new Error(`media files not supplied: ${lost.join(", ")}`);
  } catch (e) {
    throw new Error(`invalid video: ${(e as Error).message}`);
  }

  const plan = buildRenderPlan(project, opts);
  const format = opts.format ?? "mp4";
  // An empty timeline renders as one second of background (below), so that is its length here.
  const span = renderSpan(plan.durationMs > 0 ? ms2s(plan.durationMs) : 1, opts.start, opts.end);
  // The overlay pass below composites the features the reduced single-layer plan flags but the ffmpeg
  // adapter CAN now do — text titles (rasterized) and multi-track visual overlays. Drop those flags from
  // the plan's list; the overlay pass re-adds narrow flags only for what it genuinely can't render.
  const OVERLAY_HANDLED = new Set([
    "textClip",
    "multiLayerComposite",
    "shapeClip",
    // A clip that INSTANCES a live artboard. The plan is right that resolving a reference is not ffmpeg's
    // job; the overlay pass below draws it before ffmpeg ever sees pixels, and its report says
    // `renderable-unresolved`: a video in code holds no linked artboard, so this Lambda is given none.
    "renderableClip",
    // A clip's keys and its opacity: placementOf draws them, and the keys it does not draw are named below.
    "keyframes",
    "opacity",
  ]);
  const unsupported = plan.unsupported
    .filter((u) => !OVERLAY_HANDLED.has(u.feature))
    .map((u) => `${u.feature}: ${u.detail}`);
  const clipById = new Map<string, Clip>();
  for (const t of project.tracks) for (const c of t.clips) clipById.set(c.id, c);
  for (const t of project.tracks) {
    if (t.kind !== "video" || t.hidden) continue;
    for (const c of t.clips) {
      // An effect's keyed params go with its effect, which the gpuEffect line names.
      const undrawn = (c.keyframes ?? []).filter((k) => k.keys.length && !PICTURE_KEYS.includes(k.property as never) && !k.property.startsWith("effect."));
      for (const k of undrawn) unsupported.push(`keyframes: '${c.name}' keys ${k.property} (its own value is used)`);
      const a = c.transform;
      if (a && (Math.abs((a.anchorX ?? 0.5) - 0.5) > 1e-3 || Math.abs((a.anchorY ?? 0.5) - 0.5) > 1e-3))
        unsupported.push(`anchor: '${c.name}' is anchored at (${a.anchorX}, ${a.anchorY}) (placed and turned about its centre)`);
    }
  }

  const dir = await mkdtemp(join(tmpdir(), "video-eval-"));
  try {
    // ── Materialize only the assets the plan references (embedded blobs only; a streaming ref has no
    //    bytes here → its segment renders as background, same as a missing asset) ────────────────────
    const assetPath = new Map<string, string>();
    const referenced = new Set<string>();
    for (const s of plan.segments) if (s.assetId) referenced.add(s.assetId);
    for (const t of plan.audio.tracks) for (const src of t.sources) referenced.add(src.assetId);
    // A picture on an overlay track is composited by the overlay pass below, which reads it from here too.
    for (const t of project.tracks) if (t.kind === "video" && !t.hidden) for (const c of t.clips) if (c.assetId) referenced.add(c.assetId);
    for (const id of referenced) {
      const meta = assetsMeta[id];
      const b = assetBytes[id];
      if (!meta || !b) continue;
      // A file named in code may come with no media type: its own extension then names the decoder (a WebM's alpha
      // needs libvpx, which the overlay pass picks by the extension).
      const typed = temporaryMediaExtension(b.mime);
      const named = /\.([a-z0-9]{2,5})$/i.exec(String((meta as { name?: string }).name ?? id))?.[1]?.toLowerCase();
      const p = join(dir, `asset_${id}.${typed === "bin" && named ? named : typed}`);
      await writeFile(p, Buffer.from(b.bytes));
      assetPath.set(id, p);
    }

    // ── VIDEO: build the segment chain ───────────────────────────────────────
    // Drop segments whose asset is missing (→ background), and flag them + any transform we can't do.
    const renderSegs: {
      seg: VideoSegment;
      input: { path?: string; lavfi?: string; image: boolean };
      look: Placement | null;
    }[] = [];
    for (const seg of plan.segments) {
      const path = seg.assetId ? assetPath.get(seg.assetId) : undefined;
      if (seg.kind !== "gap" && !path) {
        unsupported.push(
          `missingAsset: clip ${seg.clipId} references asset ${seg.assetId} not embedded in the file (rendered as background)`,
        );
        renderSegs.push({
          seg,
          input: {
            lavfi: `color=c=${ffColor(plan.background)}:s=${plan.width}x${plan.height}:r=${plan.fps}:d=${ms2s(seg.durMs)}`,
            image: false,
          },
          look: null,
        });
      } else if (seg.kind === "gap") {
        renderSegs.push({
          seg,
          input: {
            lavfi: `color=c=${ffColor(plan.background)}:s=${plan.width}x${plan.height}:r=${plan.fps}:d=${ms2s(seg.durMs)}`,
            image: false,
          },
          look: null,
        });
      } else {
        // The segment's frames start at 0 (setpts), and so do its clip's own seconds.
        const look = placementOf(clipById.get(seg.clipId), `s${renderSegs.length}`, plan.fps, 0);
        if (look.commands) await writeFile((look.commandFile = join(dir, `commands_s${renderSegs.length}.txt`)), look.commands);
        renderSegs.push({ seg, input: { path, image: seg.kind === "image" }, look });
      }
    }

    let videoPath = join(dir, "video.mp4");
    if (renderSegs.length > 0) {
      const filters: string[] = [];
      await runFfmpeg((cmd) => {
        renderSegs.forEach(({ seg, input, look }, i) => {
          if (input.lavfi) {
            cmd.input(input.lavfi).inputOptions(["-f", "lavfi"]);
          } else if (input.image) {
            cmd
              .input(input.path!)
              .inputOptions(["-loop", "1", "-t", String(ms2s(seg.durMs)), "-r", String(plan.fps)]);
          } else {
            cmd
              .input(input.path!)
              .inputOptions(["-ss", String(ms2s(seg.srcInMs)), "-t", String(ms2s(seg.durMs))]);
          }
          // First segment: a leading fade-from-color transition (no previous clip) becomes a fade-in.
          const firstFadeIn =
            i === 0 &&
            seg.transition.kind !== "none" &&
            seg.transition.kind !== "cut" &&
            seg.transition.ms > 0
              ? seg.transition.ms
              : 0;
          filters.push(normalizeFilter(seg, i, `v${i}`, plan, firstFadeIn, look));
        });

        // Incrementally chain: xfade for supported transitions, concat for cuts.
        let acc = "v0";
        let accLenMs = renderSegs[0].seg.durMs;
        for (let k = 1; k < renderSegs.length; k++) {
          const { seg } = renderSegs[k];
          const out = `c${k}`;
          const xname = XFADE[seg.transition.kind];
          const canX =
            !!xname &&
            seg.transition.ms > 1 &&
            seg.transition.ms < seg.durMs - 1 &&
            seg.transition.ms < accLenMs - 1;
          if (canX) {
            const offset = ms2s(accLenMs - seg.transition.ms);
            filters.push(
              `[${acc}][v${k}]xfade=transition=${xname}:duration=${ms2s(seg.transition.ms)}:offset=${offset.toFixed(4)}[${out}]`,
            );
            accLenMs = accLenMs + seg.durMs - seg.transition.ms;
          } else {
            // concat's output is in microseconds (1/1000000); an xfade after it needs both inputs in the frame's timebase.
            filters.push(`[${acc}][v${k}]concat=n=2:v=1:a=0,settb=1/${plan.fps}[${out}]`);
            accLenMs = accLenMs + seg.durMs;
          }
          acc = out;
        }

        cmd.complexFilter(filters, acc);
        cmd
          .outputOptions([
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-r",
            String(plan.fps),
            "-preset",
            "ultrafast",
            "-crf",
            INTERMEDIATE_CRF,
            "-movflags",
            "+faststart",
          ])
          .noAudio()
          .save(videoPath);
      });
    } else {
      // Nothing at all on the timeline: a 1s black clip so we always return a valid MP4.
      await runFfmpeg((cmd) => {
        cmd
          .input(
            `color=c=${ffColor(plan.background)}:s=${plan.width}x${plan.height}:r=${plan.fps}:d=1`,
          )
          .inputOptions(["-f", "lavfi"])
          .outputOptions(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"])
          .save(videoPath);
      });
      unsupported.push(
        "empty: the project has no renderable timeline (produced a 1s black placeholder)",
      );
    }

    // ── OVERLAY COMPOSITING: text titles + multi-track visual overlays ─────────
    // Everything the single base layer can't carry: text and stickers (compiled to a Scene2D and drawn
    // 1:1 on a Skia canvas by the SAME backend the editor uses, so titles match) and every clip on an
    // overlay track. Each is composited onto
    // the base with time-gating, its placement (placementOf: position, scale, rotation and opacity, keyed or not)
    // and its fades (animIn/animOut 'fade'). Non-normal blend, GPU effects and adjustment layers stay flagged.
    const baseClipIds = new Set(plan.segments.filter((s) => s.kind !== "gap").map((s) => s.clipId));
    interface Overlay {
      z: number; // track index (0 = front); composite back-to-front
      startSec: number;
      durSec: number;
      look: Placement;
      fadeInSec: number;
      fadeOutSec: number;
      path: string; // rasterized PNG or media file
      fullFrame: boolean; // text raster is already frame-sized; media must be fit-scaled first
      isVideo: boolean;
      srcInSec: number;
    }
    const overlays: Overlay[] = [];
    // Layers one ffmpeg pass composites (each is an input); more are composited in further passes over the last.
    const OVERLAYS_A_PASS = 48;
    let rasterIdx = 0;
    // Lazy overlay rasterizer — a Skia load failure degrades to "overlay flagged unsupported", never a
    // crash. It compiles a clip to a Scene2D and draws it with the SAME backend the browser editor uses,
    // so a title's line breaks and glyph positions here are the editor's, not a second opinion.
    let overlayRaster: typeof import("./rasterize") | null | undefined;
    const getRasterizer = async () => {
      if (overlayRaster !== undefined) return overlayRaster;
      try {
        overlayRaster = await import("./rasterize");
      } catch {
        overlayRaster = null;
      }
      return overlayRaster;
    };
    /** A render's own account of what it could not do, folded into the report the caller reads. */
    const noteDegradations = (
      label: string,
      name: string,
      report: import("@commandagi/2d-core/2d/runtime").RenderReport,
    ): void => {
      for (const d of report.degradations)
        if (d.severity !== "info") unsupported.push(`${label}: '${name}' — ${d.code}: ${d.detail}`);
    };
    for (const t of project.tracks) {
      if (t.kind !== "video" || t.hidden) continue;
      const z = project.tracks.indexOf(t);
      for (const c of t.clips) {
        if (baseClipIds.has(c.id)) continue; // already in the base chain
        if (
          c.kind !== "text" &&
          c.kind !== "image" &&
          c.kind !== "video" &&
          c.kind !== "shape" &&
          c.kind !== "renderable"
        )
          continue;
        const durSec = c.duration || 0;
        if (durSec <= 0) continue;
        if (c.blendMode && c.blendMode !== "normal")
          unsupported.push(`blendMode: '${c.blendMode}' on '${c.name}' (composited normal)`);
        if (c.effects && c.effects.length)
          unsupported.push(
            `gpuEffect: ${c.effects.length} effect(s) on '${c.name}' (composited without)`,
          );
        // The overlay's frames carry the timeline's time (setpts below), so its commands start at the clip's start.
        // A renderable's scene already holds its placement (below), so it is drawn as it is.
        const id = `o${overlays.length}`;
        const look = placementOf(c.kind === "renderable" ? undefined : c, id, plan.fps, c.start || 0);
        if (look.commands) await writeFile((look.commandFile = join(dir, `commands_${id}.txt`)), look.commands);
        const base: Omit<Overlay, "path" | "fullFrame" | "isVideo" | "srcInSec"> = {
          z,
          startSec: c.start || 0,
          durSec,
          look,
          fadeInSec: c.animIn?.preset === "fade" ? c.animIn.duration || 0 : 0,
          fadeOutSec: c.animOut?.preset === "fade" ? c.animOut.duration || 0 : 0,
        };
        if (c.kind === "text" && c.text) {
          const rast = await getRasterizer();
          if (!rast) {
            unsupported.push(`textClip: '${c.name}' (headless overlay rasterizer unavailable)`);
            continue;
          }
          if (c.text.typewriter && c.text.typewriter > 0)
            unsupported.push(
              `typewriter: '${c.name}' shown in full (typewriter reveal needs the full renderer)`,
            );
          const png = join(dir, `overlay_${rasterIdx++}.png`);
          const drawn = rast.rasterizeText(c.text, plan.width, plan.height, 1);
          await writeFile(png, drawn.png);
          noteDegradations("textClip", c.name, drawn.report);
          overlays.push({ ...base, path: png, fullFrame: true, isVideo: false, srcInSec: 0 });
        } else if (c.kind === "image" || c.kind === "video") {
          const p = c.assetId ? assetPath.get(c.assetId) : undefined;
          if (!p) {
            unsupported.push(`missingAsset: overlay '${c.name}' asset not embedded (dropped)`);
            continue;
          }
          overlays.push({
            ...base,
            path: p,
            fullFrame: false,
            isVideo: c.kind === "video",
            srcInSec: c.inPoint || 0,
          });
        } else if (c.kind === "shape" && c.sticker) {
          // Stickers used to be flagged "full renderer" here because the shapes were traced straight
          // onto a browser canvas by `ui/engine/stickerRenderer.ts`, which no headless path could call.
          // They are a Scene2D of paths now, so this Lambda draws them with everything else.
          const rast = await getRasterizer();
          if (!rast) {
            unsupported.push(`shapeClip: '${c.name}' (headless overlay rasterizer unavailable)`);
            continue;
          }
          const png = join(dir, `overlay_${rasterIdx++}.png`);
          const drawn = rast.rasterizeSticker(c.sticker, plan.width, plan.height);
          await writeFile(png, drawn.png);
          noteDegradations("shapeClip", c.name, drawn.report);
          overlays.push({ ...base, path: png, fullFrame: true, isVideo: false, srcInSec: 0 });
        } else if (c.kind === "renderable" && c.renderable) {
          // A LIVE 2D document instanced on the timeline. It is never flattened into the video; this Lambda
          // has no source for it, so the report says `renderable-unresolved` rather than drawing a hole.
          // The PLACEMENT is baked into the scene rather than left to the compositor, because this
          // host has none: `renderablePlacementAt` reads it off the clip's own keyframe tracks, which
          // is also why the ffmpeg overlay below composites it full-frame at the origin.
          const rast = await getRasterizer();
          if (!rast) {
            unsupported.push(`renderableClip: '${c.name}' (headless overlay rasterizer unavailable)`);
            continue;
          }
          const placement = renderablePlacementAt(c, c.start || 0, plan.width, plan.height);
          if (c.keyframes?.some((k) => k.keys.length > 1))
            unsupported.push(
              `renderableClip: '${c.name}' keyframed placement sampled at its first frame (a moving reference needs the full renderer)`,
            );
          const png = join(dir, `overlay_${rasterIdx++}.png`);
          const drawn = rast.rasterizeRenderable(
            c.renderable,
            plan.width,
            plan.height,
            placement,
          );
          await writeFile(png, drawn.png);
          noteDegradations("renderableClip", c.name, drawn.report);
          // The scene already carries the placement, so this layer composites as it is (its look is the identity):
          // applying the clip's transform on top would spend the same numbers twice.
          overlays.push({
            ...base,
            path: png,
            fullFrame: true,
            isVideo: false,
            srcInSec: 0,
          });
        } else {
          unsupported.push(`shapeClip: '${c.name}' (a shape clip with no sticker options)`);
        }
      }
    }

    overlays.sort((a, b) => b.z - a.z); // back (high track index) → front (low index, drawn last/on top)
    for (let first = 0; first < overlays.length; first += OVERLAYS_A_PASS) {
      const batch = overlays.slice(first, first + OVERLAYS_A_PASS);
      const composited = join(dir, `composited_${first}.mp4`);
      const under = videoPath;
      await runFfmpeg((cmd) => {
        cmd.input(under); // input 0 = the base, or the last pass
        const filters: string[] = [];
        batch.forEach((ov, k) => {
          const inIdx = k + 1;
          if (ov.isVideo) {
            // ffmpeg's own VP9 decoder drops a WebM's alpha plane; libvpx keeps it (a rounded card stays rounded).
            const alpha = /\.webm$/i.test(ov.path) ? ["-c:v", "libvpx-vp9"] : [];
            cmd
              .input(ov.path)
              .inputOptions([...alpha, "-ss", ov.srcInSec.toFixed(3), "-t", ov.durSec.toFixed(3)]);
          } else {
            cmd
              .input(ov.path)
              .inputOptions([
                "-loop",
                "1",
                "-framerate",
                String(plan.fps),
                "-t",
                ov.durSec.toFixed(3),
              ]);
          }
          // On the timeline's clock first, so the placement's commands and the fades read the timeline's seconds.
          const at = ov.startSec;
          let chain = `[${inIdx}:v]setpts=PTS-STARTPTS+${at.toFixed(3)}/TB,format=rgba`;
          // Media overlays fit inside the frame first; text rasters are already frame-sized.
          if (!ov.fullFrame)
            chain += `,scale=${plan.width}:${plan.height}:force_original_aspect_ratio=decrease`;
          chain += placed(ov.look);
          const fi = Math.min(ov.fadeInSec, ov.durSec);
          const fo = Math.min(ov.fadeOutSec, ov.durSec);
          if (fi > 0) chain += `,fade=t=in:st=${at.toFixed(3)}:d=${fi.toFixed(3)}:alpha=1`;
          if (fo > 0)
            chain += `,fade=t=out:st=${(at + ov.durSec - fo).toFixed(3)}:d=${fo.toFixed(3)}:alpha=1`;
          filters.push(`${chain}[ov${k}]`);
        });
        let acc = "0:v";
        batch.forEach((ov, k) => {
          const out = k === batch.length - 1 ? "outv" : `s${k}`;
          const end = (ov.startSec + ov.durSec).toFixed(3);
          filters.push(
            `[${acc}][ov${k}]${ov.look.overlay}:enable='between(t,${ov.startSec.toFixed(3)},${end})':eof_action=pass[${out}]`,
          );
          acc = out;
        });
        cmd.complexFilter(filters, acc);
        cmd
          .outputOptions([
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-r",
            String(plan.fps),
            "-preset",
            "ultrafast",
            "-crf",
            INTERMEDIATE_CRF,
            "-movflags",
            "+faststart",
          ])
          .noAudio()
          .save(composited);
      });
      videoPath = composited;
    }

    // ── AUDIO: decode → per-clip DSP chain → per-track buffer → dsp.mixdown → WAV ──
    const sr = plan.audio.sampleRate;
    let wavPath: string | null = null;
    if (plan.audio.tracks.length > 0) {
      const totalSamples = Math.max(0, Math.ceil(ms2s(plan.durationMs) * sr));
      const trackBuffers: Record<string, Float32Array> = {};
      for (const track of plan.audio.tracks) {
        const buf = new Float32Array(totalSamples);
        for (const src of track.sources) {
          const path = assetPath.get(src.assetId);
          if (!path) continue; // already flagged in the video pass if it was a visual; skip silently for audio
          let mono: Float32Array;
          try {
            mono = await decodeMono(path, src.srcInMs, src.durMs, sr);
          } catch {
            unsupported.push(
              `audioDecode: could not decode audio for clip ${src.clipId} (skipped)`,
            );
            continue;
          }
          if (mono.length === 0) continue;
          // Clip-level insert chain (shared dsp, and ffmpeg for the offline ops) + linear per-clip gain.
          mono = await applyChain(mono, src.chain, sr);
          if (src.volume !== 1) for (let i = 0; i < mono.length; i++) mono[i] *= src.volume;
          // Place at the clip's timeline offset (sum).
          const off = Math.round(ms2s(src.outStartMs) * sr);
          const end = Math.min(buf.length, off + mono.length);
          for (let i = off, j = 0; i < end; i++, j++) buf[i] += mono[j];
        }
        // The track's chain runs here (it may hold an offline op), so the mixdown applies only the fader and pan.
        trackBuffers[track.id] = await applyChain(buf, track.chain, sr);
      }
      const spec = toMixSpec(plan.audio);
      const stereo = mixdown(trackBuffers, { ...spec, tracks: spec.tracks.map((t) => ({ ...t, chain: [] })), master: [] });
      await applyChainStereo(stereo, plan.audio.master, sr);
      if (peak(stereo.left) > 1e-5 || peak(stereo.right) > 1e-5) {
        wavPath = join(dir, "audio.wav");
        await writeFile(wavPath, encodeWav(stereo.left, stereo.right, sr));
      }
    }

    // ── ENCODE: the asked part, in the asked container, at the quality's bitrate ──
    const outPath = join(dir, `out.${format}`);
    const cut = ["-ss", span.start.toFixed(3), "-t", (span.end - span.start).toFixed(3)];
    const sound = format === "gif" ? null : wavPath;
    await runFfmpeg((cmd) => {
      cmd.input(videoPath).inputOptions(cut);
      if (sound) cmd.input(sound).inputOptions(cut);
      if (format === "gif") {
        cmd.complexFilter(["[0:v]split[frames][sample]", "[sample]palettegen[palette]", "[frames][palette]paletteuse[out]"], "out");
        cmd.outputOptions(["-loop", "0"]).noAudio();
      } else {
        const enc = ENCODE[format];
        cmd.outputOptions([...enc.video(renderBitrate(plan.width, plan.height, plan.fps, opts.quality ?? "high")), ...(sound ? enc.audio : [])]);
        if (!sound) cmd.noAudio();
      }
      cmd.save(outPath);
    });

    const bytes = await readFile(outPath);
    const supported = unsupported.length === 0;
    const notes = [
      `Rendered ${format.toUpperCase()} ${plan.width}×${plan.height} @ ${plan.fps}fps, ${span.start.toFixed(2)}s to ${span.end.toFixed(2)}s.`,
      `${plan.segments.filter((s) => s.kind !== "gap").length} visual clip(s), ${plan.audio.tracks.length} audio track(s)${sound ? "" : " (silent)"}.`,
      supported
        ? "Full fidelity for this project (nothing was dropped)."
        : `${unsupported.length} feature(s) not expressible in the ffmpeg subset — see unsupported[] (full fidelity needs the WebCodecs renderer).`,
    ].join(" ");

    return { bytes, format, supported, unsupported, notes };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
