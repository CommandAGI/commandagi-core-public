// The `render` operation's options (app-video/operation-options `RenderOptions`) through the real ffmpeg: every
// declared format is written, a quality is a bitrate, and start and end cut the part. Needs the service's own
// install (ffmpeg-static, @napi-rs/canvas): `npm install && npm test` in this folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegStatic from "ffmpeg-static";
import { createCanvas } from "@napi-rs/canvas";
import { clipFromAsset, createProject, createTrack } from "@commandagi/app-video/project";
import { projectToGraph, VIDEO_OP } from "@commandagi/app-video/graph";
import type { Clip, MediaAsset } from "@commandagi/app-video/types";
import { keyedPlacement } from "@commandagi/app-video/keyframes";
import { renderGraph } from "./render.js";

const MEDIA = new URL("../../../../../working/home+user-commandagi+examples/media/code/media/", import.meta.url);

/** A picture of noise: it costs bits, so a bitrate shows in the file's size (a flat picture fits under any bitrate). */
function noise(width: number, height: number): Uint8Array {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, height);
  let seed = 1;
  for (let i = 0; i < image.data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    image.data[i] = i % 4 === 3 ? 255 : seed >> 16;
  }
  ctx.putImageData(image, 0, 0);
  return new Uint8Array(canvas.toBuffer("image/png"));
}
const files = { "media/sky.png": noise(320, 180), "media/tone.wav": new Uint8Array(readFileSync(new URL("tone.wav", MEDIA))) };

/** A 4 s still with a 1 s tone under it, 320×180 at 30 fps: the media are files beside the code, as a `.vid.tsx` names them. */
function stillVideo() {
  const project = createProject("t");
  project.settings = { ...project.settings, width: 320, height: 180, fps: 30 };
  const sky: MediaAsset = { id: "sky", kind: "image", name: "sky.png", url: "", duration: 4, width: 320, height: 180, hasAudio: false };
  const tone: MediaAsset = { id: "tone", kind: "audio", name: "tone.wav", url: "", duration: 1, width: 0, height: 0, hasAudio: true };
  const v = createTrack("video", "V1");
  const a = createTrack("audio", "A1");
  v.clips.push({ ...clipFromAsset(sky, v.id, 0), duration: 4 });
  a.clips.push({ ...clipFromAsset(tone, a.id, 0), duration: 1 });
  project.tracks = [v, a];
  const graph = projectToGraph(project, { sky, tone });
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== VIDEO_OP.source) continue;
    const inputs = node.inputs as { asset?: { id?: string }; __asset?: unknown };
    inputs.__asset = inputs.asset?.id === "sky" ? { kind: "file", $file: "media/sky.png", mime: "image/png" } : { kind: "file", $file: "media/tone.wav", mime: "audio/wav" };
  }
  return graph;
}

/** What ffmpeg reads back from a file: its container, its length in seconds, and whether it has sound. */
function probe(bytes: Buffer, ext: string): { container: string; seconds: number; sound: boolean } {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-test-"));
  try {
    const file = join(dir, `out.${ext}`);
    writeFileSync(file, bytes);
    let log = "";
    try {
      execFileSync(ffmpegStatic as unknown as string, ["-hide_banner", "-i", file], { stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      log = String((e as { stderr?: Buffer }).stderr ?? "");
    }
    const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(log);
    return { container: /Input #0, ([^ ]+) from/.exec(log)?.[1] ?? "", seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : NaN, sound: /Stream #0:\d+.*Audio/.test(log) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("every declared format is written, a lower quality is a smaller file, and start and end cut the part", async () => {
  const graph = stillVideo();
  const mp4 = await renderGraph(graph, { files });
  assert.equal(mp4.format, "mp4");
  const whole = probe(mp4.bytes, "mp4");
  assert.match(whole.container, /mp4/);
  assert.ok(Math.abs(whole.seconds - 4) < 0.15, `the whole video is 4 s (got ${whole.seconds})`);
  assert.equal(whole.sound, true);

  const low = await renderGraph(graph, { files, quality: "low" });
  assert.ok(low.bytes.length < mp4.bytes.length, `low (${low.bytes.length} B) is smaller than high (${mp4.bytes.length} B)`);

  const webm = await renderGraph(graph, { files, format: "webm", start: 0.5, end: 2.5 });
  const part = probe(webm.bytes, "webm");
  assert.match(part.container, /webm/);
  assert.ok(Math.abs(part.seconds - 2) < 0.15, `0.5 s to 2.5 s is 2 s (got ${part.seconds})`);
  assert.equal(part.sound, true, "the tone's second half is in the part");

  const gif = await renderGraph(graph, { files, format: "gif", end: 1 });
  assert.equal(gif.bytes.subarray(0, 6).toString("latin1"), "GIF89a");
  const g = probe(gif.bytes, "gif");
  assert.ok(Math.abs(g.seconds - 1) < 0.15, `a 1 s GIF (got ${g.seconds})`);
  assert.equal(g.sound, false);

  await assert.rejects(renderGraph(graph, { files, start: 5 }), /nothing to render between 5 s and 4 s: the video is 4 s long/);
});

/** A 2 s video file of `png`, 320×180 at 30 fps, made with the test's ffmpeg. */
function clipFile(png: Uint8Array): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-clip-"));
  try {
    writeFileSync(join(dir, "in.png"), png);
    execFileSync(ffmpegStatic as unknown as string, ["-v", "error", "-loop", "1", "-i", join(dir, "in.png"), "-t", "2", "-r", "30", "-pix_fmt", "yuv420p", join(dir, "out.mp4")]);
    return new Uint8Array(readFileSync(join(dir, "out.mp4")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("two clips with a crossfade render once, to their length less the overlap", async () => {
  // Two regressions: a `setpts` after `fps` left xfade without a frame rate (ffmpeg 7 refuses it), and each stage
  // started ffmpeg twice (`save` runs the command, and so did the caller), two processes writing one file.
  const project = createProject("x");
  project.settings = { ...project.settings, width: 320, height: 180, fps: 30 };
  const a: MediaAsset = { id: "a", kind: "video", name: "a.mp4", url: "", duration: 2, width: 320, height: 180, hasAudio: false };
  const b: MediaAsset = { id: "b", kind: "video", name: "b.mp4", url: "", duration: 2, width: 320, height: 180, hasAudio: false };
  const v = createTrack("video", "V1");
  v.clips.push({ ...clipFromAsset(a, v.id, 0), duration: 2 });
  v.clips.push({ ...clipFromAsset(b, v.id, 2), duration: 2, transitionIn: { kind: "crossDissolve", duration: 0.5 } });
  project.tracks = [v];
  const graph = projectToGraph(project, { a, b });
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== VIDEO_OP.source) continue;
    const inputs = node.inputs as { asset?: { id?: string }; __asset?: unknown };
    inputs.__asset = { kind: "file", $file: `media/${inputs.asset?.id}.mp4`, mime: "video/mp4" };
  }
  const clips = { "media/a.mp4": clipFile(noise(320, 180)), "media/b.mp4": clipFile(noise(320, 180)) };
  const r = await renderGraph(graph, { files: clips });
  const out = probe(r.bytes, "mp4");
  assert.ok(Math.abs(out.seconds - 3.5) < 0.15, `2 s + 2 s with a 0.5 s crossfade is 3.5 s (got ${out.seconds})`);
  assert.ok(!r.unsupported.some((u) => u.startsWith("transition")), `the crossfade is rendered: ${r.unsupported.join("; ")}`);
});

/** The width × height of a file's picture, as ffmpeg reads it. */
function sizeOf(bytes: Buffer, ext: string): [number, number] {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-size-"));
  try {
    const file = join(dir, `out.${ext}`);
    writeFileSync(file, bytes);
    let log = "";
    try {
      execFileSync(ffmpegStatic as unknown as string, ["-hide_banner", "-i", file], { stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      log = String((e as { stderr?: Buffer }).stderr ?? "");
    }
    const m = /Video: .*?, (\d+)x(\d+)/.exec(log);
    return m ? [Number(m[1]), Number(m[2])] : [NaN, NaN];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a render names one of the video's own artboards: its size, and the file it shows there", async () => {
  const graph = stillVideo();
  const composite = Object.values(graph.nodes).find((n) => n.type === VIDEO_OP.composite)!;
  composite.inputs.artboards = [{ name: "Square", width: 180, height: 180 }];
  const sky = Object.values(graph.nodes).find((n) => n.type === VIDEO_OP.clip && (n.inputs as { kind?: string }).kind === "image")!;
  // On Square the clip shows another picture: a source node of its own, as the SDK reads `<override src>`.
  graph.nodes.src_tall = { id: "src_tall", type: VIDEO_OP.source, inputs: { asset: { id: "tall", kind: "image", name: "tall.png", url: "", duration: 4, width: 180, height: 320, hasAudio: false }, __asset: { kind: "file", $file: "media/tall.png", mime: "image/png" } } };
  sky.inputs.overrides = { Square: { assetId: "tall" } };
  const media = { ...files, "media/tall.png": noise(180, 320) };
  const own = await renderGraph(graph, { files: media, end: 1 });
  assert.deepEqual(sizeOf(own.bytes, "mp4"), [320, 180], "the video's own frame");
  const square = await renderGraph(graph, { files: media, end: 1, artboard: "Square" });
  assert.deepEqual(sizeOf(square.bytes, "mp4"), [180, 180], "the artboard's frame");
  assert.ok(!square.unsupported.some((u) => u.startsWith("missingAsset")), `the artboard's own file is drawn: ${square.unsupported.join("; ")}`);
  await assert.rejects(renderGraph(graph, { files: media, artboard: "Vertical" }), /the video declares no artboard "Vertical" \(it declares "Square"\)/);
});

/** One pixel of a file's first frame, as [r, g, b]. */
function pixel(bytes: Buffer, x: number, y: number): number[] {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-test-"));
  try {
    const file = join(dir, "out.mp4");
    writeFileSync(file, bytes);
    const raw = execFileSync(ffmpegStatic as unknown as string, ["-hide_banner", "-loglevel", "error", "-i", file, "-frames:v", "1", "-vf", `format=rgb24,crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    return [...raw.subarray(0, 3)];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a clip's position and scale are drawn as the editor draws them: a punch-in shows the part it names", async () => {
  // Four quadrants: red, green over blue, white. Scaled 2× and moved by half the frame right and down, the
  // frame shows the top-left quadrant (red) whole.
  const canvas = createCanvas(320, 180), ctx = canvas.getContext("2d");
  for (const [x, y, c] of [[0, 0, "#ff0000"], [160, 0, "#00ff00"], [0, 90, "#0000ff"], [160, 90, "#ffffff"]] as const) {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, 160, 90);
  }
  const quadrants = new Uint8Array(canvas.toBuffer("image/png"));
  const graph = stillVideo();
  const sky = Object.values(graph.nodes).find((n) => n.type === VIDEO_OP.clip && (n.inputs as { kind?: string }).kind === "image")!;
  const media = { ...files, "media/sky.png": quadrants };
  const plain = await renderGraph(graph, { files: media, end: 1 });
  const [r0, g0, b0] = pixel(plain.bytes, 240, 135);
  assert.ok(r0 > 200 && g0 > 200 && b0 > 200, `without a transform the bottom right is white: ${[r0, g0, b0]}`);
  (sky.inputs as { transform: Record<string, number> }).transform = { x: 160, y: 90, scaleX: 2, scaleY: 2, rotation: 0, anchorX: 0.5, anchorY: 0.5 };
  const moved = await renderGraph(graph, { files: media, end: 1 });
  assert.ok(!moved.unsupported.some((u) => u.startsWith("transform")), `a static transform is drawn: ${moved.unsupported.join("; ")}`);
  for (const [x, y] of [[20, 20], [300, 160], [160, 90]]) {
    const [r, g, b] = pixel(moved.bytes, x, y);
    assert.ok(r > 200 && g < 60 && b < 60, `(${x}, ${y}) is red: ${[r, g, b]}`);
  }
  (sky.inputs as { transform: Record<string, number> }).transform = { x: 160, y: 0, scaleX: 1, scaleY: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5 };
  const right = await renderGraph(graph, { files: media, end: 1 });
  const [r1, g1, b1] = pixel(right.bytes, 80, 45);
  assert.ok(r1 < 40 && g1 < 40 && b1 < 40, `moved right by half the frame, the left half is the background: ${[r1, g1, b1]}`);
  const [r2, g2, b2] = pixel(right.bytes, 240, 45);
  assert.ok(r2 > 200 && g2 < 60 && b2 < 60, `and the picture's left half is on the right: ${[r2, g2, b2]}`);
});

test("a moved clip of a video, seeked into, shows its picture from the first frame (a 29.97 fps source on a 1/600 s clock, as an iPhone records)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-test-"));
  try {
    const png = join(dir, "red.png"), mp4 = join(dir, "red.mp4");
    const canvas = createCanvas(320, 180), ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 320, 180);
    writeFileSync(png, canvas.toBuffer("image/png"));
    execFileSync(ffmpegStatic as unknown as string, ["-hide_banner", "-loglevel", "error", "-loop", "1", "-i", png, "-t", "3", "-r", "30000/1001", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-video_track_timescale", "600", mp4]);
    const graph = stillVideo();
    const source = Object.values(graph.nodes).find((n) => n.type === VIDEO_OP.source && (n.inputs as { asset: { id: string } }).asset.id === "sky")!;
    const inputs = source.inputs as { asset: Record<string, unknown>; __asset: Record<string, unknown> };
    inputs.asset = { ...inputs.asset, kind: "video", name: "red.mp4", duration: 3 };
    inputs.__asset = { kind: "file", $file: "media/red.mp4", mime: "video/mp4" };
    const clip = Object.values(graph.nodes).find((n) => n.type === VIDEO_OP.clip && (n.inputs as { kind?: string }).kind === "image")!;
    Object.assign(clip.inputs, { kind: "video", inPoint: 1.215, duration: 1, transform: { x: 20, y: 10, scaleX: 1.1, scaleY: 1.1, rotation: 0, anchorX: 0.5, anchorY: 0.5 } });
    const r = await renderGraph(graph, { files: { ...files, "media/red.mp4": new Uint8Array(readFileSync(mp4)) }, end: 1 });
    const [red, green, blue] = pixel(r.bytes, 160, 90);
    assert.ok(red > 200 && green < 60 && blue < 60, `the first frame is the picture, not the background: ${[red, green, blue]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The frame at `seconds` of a rendered file, as one pixel's [r, g, b]. */
function pixelAt(bytes: Buffer, seconds: number, x: number, y: number): number[] {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-test-"));
  try {
    const file = join(dir, "out.mp4");
    writeFileSync(file, bytes);
    const raw = execFileSync(ffmpegStatic as unknown as string, ["-hide_banner", "-loglevel", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-vf", `format=rgb24,crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    return [...raw.subarray(0, 3)];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a clip on an overlay track moves along its position keys, and a picture with transparency keeps it", async () => {
  // A black ground on V1; on V2 a 64×64 white square whose corners are transparent, keyed from 100 px left of the
  // centre to 100 px right of it over 2 s. Early the square is left of the centre, late it is right of it, and its
  // transparent corner shows the ground.
  const W = 320, H = 180;
  const png = (draw: (ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>) => void, w: number, h: number) => {
    const canvas = createCanvas(w, h), ctx = canvas.getContext("2d");
    draw(ctx);
    return new Uint8Array(canvas.toBuffer("image/png"));
  };
  const ground = png((c) => { c.fillStyle = "#000000"; c.fillRect(0, 0, W, H); }, W, H);
  const card = png((c) => { c.fillStyle = "#ffffff"; c.fillRect(8, 8, 48, 48); c.fillRect(24, 0, 16, 64); c.fillRect(0, 24, 64, 16); }, 64, 64);
  const project = createProject("t");
  project.settings = { ...project.settings, width: W, height: H, fps: 30 };
  const g: MediaAsset = { id: "ground", kind: "image", name: "ground.png", url: "", duration: 2, width: W, height: H, hasAudio: false };
  const c: MediaAsset = { id: "card", kind: "image", name: "card.png", url: "", duration: 2, width: 64, height: 64, hasAudio: false };
  const v1 = createTrack("video", "V1"), v2 = createTrack("video", "V2");
  v1.clips.push({ ...clipFromAsset(g, v1.id, 0), duration: 2 });
  // Fit to the frame first (as every overlay), then 0.2×: the 64 px square becomes 36 px.
  v2.clips.push({
    ...clipFromAsset(c, v2.id, 0), duration: 2,
    transform: { x: 0, y: 0, scaleX: 0.2, scaleY: 0.2, rotation: 0, anchorX: 0.5, anchorY: 0.5 },
    keyframes: [{ property: "transform.x", keys: [{ id: "k0", time: 0, value: -100, easing: "linear" }, { id: "k1", time: 2, value: 100, easing: "linear" }] }],
  });
  project.tracks = [v2, v1];
  const graph = projectToGraph(project, { ground: g, card: c });
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== VIDEO_OP.source) continue;
    const inputs = node.inputs as { asset?: { id?: string }; __asset?: unknown };
    inputs.__asset = { kind: "file", $file: `media/${inputs.asset?.id}.png`, mime: "image/png" };
  }
  const r = await renderGraph(graph, { files: { "media/ground.png": ground, "media/card.png": card }, end: 2 });
  const white = ([r0, g0, b0]: number[]) => r0 > 200 && g0 > 200 && b0 > 200;
  const early = pixelAt(r.bytes, 0.1, 160 - 90, 90), lateLeft = pixelAt(r.bytes, 1.8, 160 - 90, 90), late = pixelAt(r.bytes, 1.8, 160 + 80, 90);
  assert.ok(white(early), `near the start the square is ~90 px left of the centre: ${early}`);
  assert.ok(!white(lateLeft), `late it has left that place: ${lateLeft}`);
  assert.ok(white(late), `late it is ~80 px right of the centre: ${late}`);
  const corner = pixelAt(r.bytes, 1.0, 160 - 16, 90 - 16);
  assert.ok(corner[0] < 60, `the square's transparent corner shows the ground: ${corner}`);
});

/** The frame at `seconds` of a rendered file, grey, as one byte a pixel. */
function greyFrame(bytes: Buffer, seconds: number, width: number, height: number): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-test-"));
  try {
    const file = join(dir, "out.mp4");
    writeFileSync(file, bytes);
    const raw = execFileSync(ffmpegStatic as unknown as string, ["-hide_banner", "-loglevel", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-vf", "format=gray", "-f", "rawvideo", "-"]);
    return new Uint8Array(raw.subarray(0, width * height));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The box around a grey frame's pixels brighter than `above`, and their mean. */
function brightBox(grey: Uint8Array, width: number, above: number) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, sum = 0, n = 0;
  grey.forEach((v, i) => {
    if (v <= above) return;
    const x = i % width, y = Math.floor(i / width);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    sum += v; n++;
  });
  return { cx: (x0 + x1 + 1) / 2, cy: (y0 + y1 + 1) / 2, w: x1 - x0 + 1, h: y1 - y0 + 1, mean: n ? sum / n : 0 };
}

test("a base clip's keyed position, scale, rotation and opacity are drawn where the editor's preview puts them", async () => {
  // A white bar 120×16 on black, the frame's own size. Keys over 2 s: x 0 → 100 on a steep ease-in curve (bezier
  // 0.7, 0, 1, 0.3: at half time it has moved about a tenth of the way, where a smoothstep is half way), scale 1 →
  // 1.5, rotation 0 → 180° and opacity 1 → 0.5. At 1 s the bar stands upright; its place, size and brightness are
  // what `keyedPlacement` (the preview's function) says at that time.
  const W = 320, H = 180;
  const canvas = createCanvas(W, H), ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000000"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#ffffff"; ctx.fillRect(100, 82, 120, 16);
  const project = createProject("t");
  project.settings = { ...project.settings, width: W, height: H, fps: 30, background: "#000000" };
  const bar: MediaAsset = { id: "bar", kind: "image", name: "bar.png", url: "", duration: 2, width: W, height: H, hasAudio: false };
  const v1 = createTrack("video", "V1");
  const key = (property: string, from: number, to: number, ease: Record<string, unknown> = { easing: "linear" }) =>
    ({ property, keys: [{ id: `${property}0`, time: 0, value: from, ...ease }, { id: `${property}1`, time: 2, value: to, easing: "linear" }] });
  const clip = {
    ...clipFromAsset(bar, v1.id, 0), duration: 2,
    keyframes: [
      key("transform.x", 0, 100, { easing: "bezier", bezier: [0.7, 0, 1, 0.3] }),
      key("transform.scaleX", 1, 1.5), key("transform.scaleY", 1, 1.5),
      key("transform.rotation", 0, 180), key("opacity", 1, 0.5),
    ],
  } as Clip;
  v1.clips.push(clip);
  project.tracks = [v1];
  const graph = projectToGraph(project, { bar });
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== VIDEO_OP.source) continue;
    (node.inputs as { __asset?: unknown }).__asset = { kind: "file", $file: "media/bar.png", mime: "image/png" };
  }
  const r = await renderGraph(graph, { files: { "media/bar.png": new Uint8Array(canvas.toBuffer("image/png")) }, end: 2 });
  assert.ok(!r.unsupported.some((u) => /keyframes|opacity|rotat|transform/.test(u)), `the keys are drawn: ${r.unsupported.join("; ")}`);
  const want = keyedPlacement(clip, 1);
  const box = brightBox(greyFrame(r.bytes, 1, W, H), W, 40);
  const s = want.transform.scaleX;
  assert.ok(Math.abs(box.cx - (W / 2 + want.transform.x)) < 3, `the bar's centre is at ${W / 2 + want.transform.x} px (got ${box.cx})`);
  assert.ok(Math.abs(box.cy - H / 2) < 3, `and at the frame's middle height (got ${box.cy})`);
  assert.ok(Math.abs(box.w - 16 * s) < 4 && Math.abs(box.h - 120 * s) < 6, `upright at ${s}×: ${16 * s} × ${120 * s} px (got ${box.w} × ${box.h})`);
  assert.ok(Math.abs(box.mean - 255 * want.opacity) < 25, `at opacity ${want.opacity} (mean ${box.mean})`);
});

test("a WebM card with alpha, named in code with no media type, keeps its transparent outside on an overlay track", async () => {
  // A white square card with a transparent outside, as scripts/media/embed.mjs makes, over a black ground: outside
  // the card's square the frame stays black. ffmpeg's own VP9 decoder drops the alpha plane (the outside turns the
  // card's colour); the renderer must pick libvpx from the file's own extension when no media type came with it.
  const dir = mkdtempSync(join(tmpdir(), "video-eval-test-"));
  try {
    const W = 320, H = 180, webm = join(dir, "card.webm");
    execFileSync(ffmpegStatic as unknown as string, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=white:s=160x90:d=1,format=rgba,geq=r=255:g=255:b=255:a='255*between(X,40,119)*between(Y,20,69)'",
      "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", webm]);
    const canvas = createCanvas(W, H), ctx = canvas.getContext("2d");
    ctx.fillStyle = "#000000"; ctx.fillRect(0, 0, W, H);
    const project = createProject("t");
    project.settings = { ...project.settings, width: W, height: H, fps: 30 };
    const g: MediaAsset = { id: "ground", kind: "image", name: "ground.png", url: "", duration: 1, width: W, height: H, hasAudio: false };
    const c: MediaAsset = { id: "card", kind: "video", name: "card.webm", url: "", duration: 1, width: 160, height: 90, hasAudio: false };
    const v1 = createTrack("video", "V1"), v2 = createTrack("video", "V2");
    v1.clips.push({ ...clipFromAsset(g, v1.id, 0), duration: 1 });
    v2.clips.push({ ...clipFromAsset(c, v2.id, 0), duration: 1 });
    project.tracks = [v2, v1];
    const graph = projectToGraph(project, { ground: g, card: c });
    for (const node of Object.values(graph.nodes)) {
      if (node.type !== VIDEO_OP.source) continue;
      const inputs = node.inputs as { asset?: { id?: string }; __asset?: unknown };
      inputs.__asset = inputs.asset?.id === "card" ? { kind: "file", $file: "media/card.webm" } : { kind: "file", $file: "media/ground.png", mime: "image/png" };
    }
    const r = await renderGraph(graph, { files: { "media/ground.png": new Uint8Array(canvas.toBuffer("image/png")), "media/card.webm": new Uint8Array(readFileSync(webm)) }, end: 1 });
    // The card fits the frame (160×90 → 320×180): its white square spans x 80–240, y 40–140.
    const inside = pixelAt(r.bytes, 0.3, 160, 90), outside = pixelAt(r.bytes, 0.3, 20, 20);
    assert.ok(inside[0] > 200, `inside the card is white: ${inside}`);
    assert.ok(outside[0] < 60, `outside the card the ground shows: ${outside}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
