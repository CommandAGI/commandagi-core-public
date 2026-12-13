// CAPTIONS IN THE SAFE AREA, AGAINST A GOLDEN FRAME (docs/media.md § captions). A take's transcript becomes titles in
// a video's code (`addCaptions`, written by the editor's own write-back), the code runs again, and the headless renderer
// draws one frame of the 9:16 `shorts` artboard. The caption is drawn inside the platform's safe area, the frame matches
// its golden image within a tolerance, and the render reports nothing it could not draw: the titles over the video and
// the take's keyed reframe on that artboard included.
//
// Run: cd packages/applets/video/eval && node scripts/prepare.mjs && node --import tsx --test src/captions.test.ts
// UPDATE_GOLDEN=1 writes the golden from this render: look at it (fixtures/captions/shorts.golden.png) before committing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegStatic from "ffmpeg-static";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { addCaptions, captionLines, captionPlace, safeRect, wordsOnTimeline } from "@commandagi/app-video/captions";
import { writeBackVideo } from "@commandagi/app-video/code-source";
import { graphToProject } from "@commandagi/app-video/graph";
import { runCodeSource } from "../../../../domain/document/code/runner.js";
import { renderGraph } from "./render.js";

const FF = ffmpegStatic as unknown as string;
const FIXTURE = new URL("../fixtures/captions/", import.meta.url);
const GOLDEN = new URL("shorts.golden.png", FIXTURE);
const W = 1080, H = 1920;
/** The golden is the frame at a tenth of its size, grey: a caption out of place shows, a font's hinting does not. */
const GW = 108, GH = 192;

/** The take: grey, with a dark figure left of the centre (where the reframe holds it until 1.5 s), 5 s at 30 fps, and
 *  silent sound (a phone's take has sound; a video clip with none is reported as sound that did not decode). */
function take(dir: string): Uint8Array {
  const canvas = createCanvas(1920, 1080), ctx = canvas.getContext("2d");
  ctx.fillStyle = "#808080"; ctx.fillRect(0, 0, 1920, 1080);
  ctx.fillStyle = "#303030"; ctx.fillRect(640, 200, 280, 880);
  const png = join(dir, "take.png"), mp4 = join(dir, "take.mp4");
  writeFileSync(png, canvas.toBuffer("image/png"));
  execFileSync(FF, ["-hide_banner", "-loglevel", "error", "-loop", "1", "-i", png, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "5", "-r", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", mp4]);
  return new Uint8Array(readFileSync(mp4));
}

/** The first frame of a rendered file, grey, at `w` × `h`. */
function grey(bytes: Buffer, dir: string, w: number, h: number): Uint8Array {
  const file = join(dir, "out.mp4");
  writeFileSync(file, bytes);
  const raw = execFileSync(FF, ["-hide_banner", "-loglevel", "error", "-i", file, "-frames:v", "1", "-vf", `scale=${w}:${h}:flags=area,format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 64 * 1024 * 1024 });
  return new Uint8Array(raw.subarray(0, w * h));
}

test("a transcript's captions are titles in the code, drawn in the shorts artboard's safe area, as the golden frame shows", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "video-eval-captions-"));
  try {
    const text = readFileSync(new URL("Talk.vid.tsx", FIXTURE), "utf8");
    const transcript = JSON.parse(readFileSync(new URL("analysis/take.transcript.json", FIXTURE), "utf8"));
    const before = runCodeSource({ path: "Talk.vid.tsx", source: text, inputs: {} }).graph;

    // The lines: the words the clip plays (take 1–4 s), on the timeline, by time and length.
    const lines = captionLines(wordsOnTimeline(transcript.words, [{ start: 0, in: 1, out: 4 }]));
    assert.deepEqual(lines.map((l) => l.text), ["Every machine came", "with its own", "protocol.", "None of them talk."]);

    // Written into the code by the editor's write-back: a title a line in the Captions track, placed for the shorts frame.
    const written = writeBackVideo(text, before, addCaptions(before, transcript), "Talk", { self: "Talk.vid.tsx" });
    assert.equal(written.kind, "ok", JSON.stringify(written));
    const code = (written as { text: string }).text;
    t.diagnostic(code);
    assert.equal((code.match(/<title\b/g) ?? []).length, lines.length);
    assert.equal((code.match(/<override artboard="shorts"/g) ?? []).length, lines.length + 1, "each title has its shorts placement, beside the take's reframe");
    const graph = runCodeSource({ path: "Talk.vid.tsx", source: code, inputs: {} }).graph;
    const captions = graphToProject(graph).project.tracks[0]!;
    assert.equal(captions.name, "Captions");
    assert.deepEqual(captions.clips.map((c) => c.text?.text), lines.map((l) => l.text));
    assert.throws(() => addCaptions(graph, transcript), /the track "Captions" has 4 titles already/);

    // One frame of the shorts artboard, in the first line's time.
    const at = 0.5;
    const r = await renderGraph(graph, { files: { "footage/take.mp4": take(dir) }, artboard: "shorts", start: at, end: at + 0.1 });
    assert.deepEqual(r.unsupported, [], "the shorts artboard renders whole");
    assert.equal(r.supported, true);

    // The caption's pixels (the white words and their black outline; the take is grey and dark grey) are in the safe area.
    const frame = grey(r.bytes, dir, W, H);
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    frame.forEach((v, i) => {
      if (v > 15 && v < 220) return;
      const x = i % W, y = Math.floor(i / W);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    });
    const safe = safeRect(W, H), place = captionPlace(W, H);
    t.diagnostic(`caption box ${x0}–${x1} × ${y0}–${y1}; safe ${safe.x0}–${safe.x1} × ${safe.y0}–${safe.y1}`);
    assert.ok(x1 > x0 && y1 > y0, "a caption is drawn");
    assert.ok(x0 >= safe.x0 && x1 < safe.x1 && y0 >= safe.y0 && y1 < safe.y1, "inside the safe area");
    assert.ok(y1 > safe.y1 - 3 * place.fontSize, "low in it, where captions are read");

    // Against the golden frame, at a tenth of the size.
    const small = grey(r.bytes, dir, GW, GH);
    if (process.env.UPDATE_GOLDEN === "1" || !existsSync(GOLDEN)) {
      assert.ok(process.env.UPDATE_GOLDEN === "1", `no golden at ${GOLDEN.pathname}: run with UPDATE_GOLDEN=1 and look at it`);
      const c = createCanvas(GW, GH), cx = c.getContext("2d"), img = cx.createImageData(GW, GH);
      small.forEach((v, i) => img.data.set([v, v, v, 255], i * 4));
      cx.putImageData(img, 0, 0);
      writeFileSync(GOLDEN, c.toBuffer("image/png"));
      return;
    }
    const golden = await loadImage(readFileSync(GOLDEN));
    const c = createCanvas(GW, GH), cx = c.getContext("2d");
    cx.drawImage(golden, 0, 0);
    const want = cx.getImageData(0, 0, GW, GH).data;
    let sum = 0, far = 0;
    small.forEach((v, i) => {
      const d = Math.abs(v - want[i * 4]!);
      sum += d;
      if (d > 40) far++;
    });
    const mean = sum / small.length;
    t.diagnostic(`golden: mean difference ${mean.toFixed(2)}, ${far} pixels differ by more than 40`);
    assert.ok(mean < 3 && far <= small.length * 0.005, `the frame is the golden one (mean difference ${mean.toFixed(2)}, ${far} pixels far off)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
