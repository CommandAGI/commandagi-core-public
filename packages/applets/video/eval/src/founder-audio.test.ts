// THE FOUNDER INTRO'S SOUND, MADE IN THE VIDEO EDITOR (docs/research/vse-founder-intro-audit.md). The founder videos were
// made by scripts and an agent: a stem with the room taken out, each speaker's turns on a track of their own with a
// high-pass, an EQ and a compressor, faders set by measuring each speaker (ffmpeg ebur128), and a master gain for
// YouTube's −14 LUFS (docs/media.md § the voices). Here the same chain is a `.vid.tsx` — a speaker track per founder
// from the turns, `<denoise>` and `<loudness>` as ops — run through the SDK and rendered by the headless renderer, and
// its sound is measured with ffmpeg against the same chain run by ffmpeg's own filters, as the scripts ran it.
//
// The default case is a small fixture made here: two voices at different distances in a room with hum and hiss. The
// real media are in Git LFS: `@needs-lfs-media` renders the robot-creators edit when COMMANDAGI_LFS_TESTS=1.
//
// Run: cd packages/applets/video/eval && npm install && node scripts/prepare.mjs && node --import tsx --test src/founder-audio.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegStatic from "ffmpeg-static";
import { createCanvas } from "@napi-rs/canvas";
import { graphToProject } from "@commandagi/app-video/graph";
import { buildRenderPlan } from "@commandagi/app-video/render-plan";
import { runCodeSource } from "../../../../domain/document/code/runner.js";
import { renderGraph } from "./render.js";

const FF = ffmpegStatic as unknown as string;
const SR = 48000;

/** A take: room tone (60 Hz hum, hiss) under two voices, Adrian near the phone and Jacob 10 dB further. */
function take(): { samples: Float32Array; turns: { who: string; from: number; to: number; says: string }[] } {
  const n = 8 * SR, x = new Float32Array(n);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const voice = (f0: number, from: number, to: number, amp: number) => {
    for (let i = Math.floor(from * SR); i < Math.floor(to * SR); i++) {
      const t = i / SR, syllable = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.7 * t);
      let s = 0;
      for (let h = 1; h <= 12; h++) s += Math.sin(2 * Math.PI * f0 * h * t + h) / h;
      x[i] += amp * syllable * s;
    }
  };
  for (let i = 0; i < n; i++) x[i] = 0.004 * Math.sin((2 * Math.PI * 60 * i) / SR) + 0.003 * rnd();
  voice(130, 0.5, 3.0, 0.22);
  voice(210, 3.5, 6.2, 0.07);
  return {
    samples: x,
    turns: [
      { who: "Adrian", from: 0, to: 3.25, says: "Hi, I'm Adrian." },
      { who: "Jacob", from: 3.25, to: 8, says: "I'm Jacob." },
    ],
  };
}

function wav(samples: Float32Array): Uint8Array {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2));
  return new Uint8Array(b);
}

/** ffmpeg over a file or raw mono samples → the filter's output, f32 with `channels` interleaved. */
function ff(input: string | Float32Array, filter: string, channels = 1): Float32Array {
  const raw = typeof input !== "string";
  const args = ["-hide_banner", "-nostats", ...(raw ? ["-f", "f32le", "-ar", String(SR), "-ac", "1", "-i", "pipe:0"] : ["-i", input]), "-af", filter, "-f", "f32le", "-ar", String(SR), "-ac", String(channels), "pipe:1"];
  const out = execFileSync(FF, args, { input: raw ? Buffer.from(input.buffer, input.byteOffset, input.byteLength) : undefined, maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "pipe"] });
  return new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
}

/** EBU R128 integrated loudness of samples (`channels` interleaved), by ffmpeg. */
function lufs(samples: Float32Array, channels = 1): number {
  const r = spawnSync(FF, ["-hide_banner", "-nostats", "-f", "f32le", "-ar", String(SR), "-ac", String(channels), "-i", "pipe:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-"], {
    input: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength),
    maxBuffer: 1 << 26,
  });
  const log = r.stderr.toString("utf8");
  const m = /Integrated loudness:\s*I:\s*(-?[\d.]+)\s*LUFS/.exec(log);
  assert.ok(m, `ebur128 measured: ${log.slice(-300)}`);
  return Number(m![1]);
}

const rmsDb = (x: Float32Array) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length + 1e-20);
const part = (x: Float32Array, from: number, to: number, channels = 1) => x.subarray(Math.floor(from * SR) * channels, Math.floor(to * SR) * channels);

/** The stereo sound of a rendered file, as f32 interleaved. */
function soundOf(bytes: Buffer): Float32Array {
  const dir = mkdtempSync(join(tmpdir(), "founder-audio-"));
  try {
    writeFileSync(join(dir, "out.mp4"), bytes);
    return ff(join(dir, "out.mp4"), "anull", 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** The mix back to one channel at the level of the mono sources (the mixdown pans each track at equal power, −3 dB a side). */
const mono = (st: Float32Array) => Float32Array.from({ length: st.length / 2 }, (_, i) => (st[2 * i]! + st[2 * i + 1]!) / Math.SQRT2);

function still(): Uint8Array {
  const c = createCanvas(320, 180);
  const g = c.getContext("2d");
  g.fillStyle = "#202020";
  g.fillRect(0, 0, 320, 180);
  return new Uint8Array(c.toBuffer("image/png"));
}

/** Each speaker's chain as the founder edit declares it (cut.tsx, voices.ts). */
const EQ: Record<string, [number, number, number]> = { Adrian: [-1, 0, 1], Jacob: [-2, 0, 3] };

/** The edit in code: a speaker track per founder from the turns, the room taken out, the level set by `<loudness>`. */
function code(turns: unknown, faders: Record<string, number>, denoise: boolean): string {
  const track = (who: string, i: number) => `
    <track name="A${i + 1} · ${who}" kind="audio" speaker="${who}" turns={pass} src="take.wav" volume={${faders[who]!.toFixed(3)}}>
      ${denoise ? `<denoise reduction={24} floor={-50} />` : ""}
      <filter mode="highpass" freq={80} q={0.7} />
      <eq lowGain={${EQ[who]![0]}} midGain={${EQ[who]![1]}} highGain={${EQ[who]![2]}} />
      <compressor threshold={-30} ratio={2.5} attack={0.005} release={0.2} />
    </track>`;
  return `const pass = ${JSON.stringify({ take: "take", in: 0, out: 8, by: "the fixture's own turns", turns })};
export default () => (
  <video name="Fixture" width={320} height={180} fps={24} sampleRate={48000}>
    <track name="V1"><clip src="still.png" duration={8} /></track>${Object.keys(faders).map(track).join("")}
    <loudness target={-14} peak={-1.5} />
  </video>
);`;
}

/** The same chain on one speaker's turns, run by ffmpeg's own filters (the engines the scripts call). */
function scriptChain(x: Float32Array, who: string, turns: { who: string; from: number; to: number }[], denoise: boolean): Float32Array {
  const own = new Float32Array(x.length);
  for (const t of turns) if (t.who === who) own.set(part(x, t.from, t.to), Math.floor(t.from * SR));
  const [lo, mid, hi] = EQ[who]!;
  const chain = [
    ...(denoise ? ["afftdn=nr=24:nf=-50:tn=1"] : []),
    "highpass=f=80:width_type=q:w=0.7",
    `lowshelf=f=250:g=${lo}`,
    `equalizer=f=1000:width_type=q:w=0.8:g=${mid}`,
    `highshelf=f=4000:g=${hi}`,
    "acompressor=threshold=0.0316:ratio=2.5:attack=5:release=200:detection=peak",
  ];
  return ff(own, chain.join(","));
}

test("the founder chain in code: speaker tracks from the turns, the room taken out, −14 LUFS, voices even", async () => {
  const { samples, turns } = take();
  const files = { "take.wav": wav(samples), "still.png": still() };

  // The scripts' way: measure each speaker through the chain at fader 1, then set the faders so they measure the same.
  const level = Object.fromEntries(["Adrian", "Jacob"].map((who) => [who, lufs(part(scriptChain(samples, who, turns, true), turns.find((t) => t.who === who)!.from, turns.find((t) => t.who === who)!.to))]));
  const faders = { Adrian: 1, Jacob: Math.pow(10, (level.Adrian! - level.Jacob!) / 20) };
  assert.ok(faders.Jacob > 1.2, `Jacob is further from the phone: his fader is above Adrian's (${faders.Jacob})`);

  const run = (text: string) => runCodeSource({ path: "Fixture.vid.tsx", source: text, inputs: {} }).graph;
  const graph = run(code(turns, faders, true));

  // The track is the speaker's: its clips are its turns, and the compressor's times reach the dsp in milliseconds.
  const { project } = graphToProject(graph as never);
  const jacob = project.tracks.find((t) => t.speaker === "Jacob")!;
  assert.deepEqual(jacob.clips.map((c) => [c.inPoint, c.duration, c.turn?.who]), [[3.25, 4.75, "Jacob"]]);
  assert.equal(jacob.turns?.by, "the fixture's own turns");
  const plan = buildRenderPlan(project, graphToProject(graph as never).assets);
  const comp = plan.audio.tracks.find((t) => t.name.endsWith("Jacob"))!.chain.find((n) => n.kind === "compressor");
  assert.deepEqual(comp && [comp.kind === "compressor" && comp.attackMs, comp.kind === "compressor" && comp.releaseMs], [5, 200], "attack and release are seconds in code, milliseconds in the dsp");

  const r = await renderGraph(graph as never, { files });
  assert.ok(!r.unsupported.some((u) => /audio/i.test(u)), `every audio op ran: ${r.unsupported.join("; ")}`);
  const st = soundOf(r.bytes);
  const m = mono(st);

  // The format's level: −14 LUFS integrated, the peaks held under −1.5 dBFS (AAC adds a little).
  const integrated = lufs(st, 2);
  assert.ok(Math.abs(integrated + 14) < 0.7, `the mix is −14 LUFS (got ${integrated})`);
  const peak = 20 * Math.log10(st.reduce((a, v) => Math.max(a, Math.abs(v)), 0));
  assert.ok(peak < -1, `the peak is under −1 dBFS (got ${peak.toFixed(2)})`);

  // The voices are even, as the faders the scripts' measure set them.
  const adrian = lufs(part(m, 0.5, 3.0)), jacobL = lufs(part(m, 3.5, 6.2));
  assert.ok(Math.abs(adrian - jacobL) < 1, `the two voices measure within 1 LU (Adrian ${adrian}, Jacob ${jacobL})`);

  // The room taken out: the room tone after Jacob stops is at least 10 dB under the same edit without <denoise>, and
  // within 3 dB of the scripts' afftdn at the same level.
  const dry = mono(soundOf((await renderGraph(run(code(turns, faders, false)) as never, { files })).bytes));
  const room = rmsDb(part(m, 6.8, 7.8)), roomDry = rmsDb(part(dry, 6.8, 7.8));
  assert.ok(roomDry - room > 10, `<denoise> takes the room down (${roomDry.toFixed(1)} → ${room.toFixed(1)} dBFS)`);
  const scripted = scriptChain(samples, "Jacob", turns, true), other = scriptChain(samples, "Adrian", turns, true);
  const gain = integrated - lufs(Float32Array.from(scripted, (v, i) => v * faders.Jacob + other[i]!));
  const roomScripted = rmsDb(part(scripted, 6.8, 7.8)) + 20 * Math.log10(faders.Jacob) + gain;
  assert.ok(Math.abs(room - roomScripted) < 3, `the room tone matches the scripts' chain (editor ${room.toFixed(1)}, scripts ${roomScripted.toFixed(1)} dBFS)`);
});

const LFS = process.env.COMMANDAGI_LFS_TESTS === "1";
const PROJECT = new URL("../../../../../working/home+user-commandagi/media/founder-intro-robot-creators/", import.meta.url);
const real = (rel: string) => {
  const p = new URL(rel, PROJECT);
  return existsSync(p) && readFileSync(p).length > 1024 ? new Uint8Array(readFileSync(p)) : null;
};

test("@needs-lfs-media the robot-creators edit with speaker tracks measures as the scripts' export did", { skip: !LFS && "COMMANDAGI_LFS_TESTS=1 with the LFS media pulled" }, async (t) => {
  const stem = real("stems/IMG_2781.voices.wav"), footage = real("footage/IMG_2781.mov");
  assert.ok(stem && footage, "git lfs pull the stem and the footage of founder-intro-robot-creators");
  const name = "Founder intro, speaker tracks.vid.tsx";
  const text = readFileSync(new URL(name, PROJECT), "utf8");
  const files = { "passes.json": readFileSync(new URL("passes.json", PROJECT), "utf8") };
  const graph = runCodeSource({ path: name, source: text, inputs: {}, files }).graph;
  const r = await renderGraph(graph as never, { files: { "stems/IMG_2781.voices.wav": stem!, "footage/IMG_2781.mov": footage! } });
  const st = soundOf(r.bytes), m = mono(st);
  const passes = JSON.parse(files["passes.json"]).C as { in: number; turns: { who: string; from: number; to: number }[] };
  const integrated = lufs(st, 2);
  t.diagnostic(`the mix: ${integrated} LUFS`);
  assert.ok(Math.abs(integrated + 14) < 0.5, `−14 LUFS (got ${integrated}; the scripts' export: −14.1)`);
  // exports/youtube/upload.md: over their own turns Adrian −14.2, Cici −14.0, Jacob −14.1 LUFS.
  for (const who of ["Adrian", "Cici", "Jacob"]) {
    const own = passes.turns.filter((u) => u.who === who && u.to - u.from > 1).map((u) => part(m, u.from - passes.in, u.to - passes.in));
    const joined = new Float32Array(own.reduce((a, x) => a + x.length, 0));
    own.reduce((at, x) => (joined.set(x, at), at + x.length), 0);
    const l = lufs(joined);
    t.diagnostic(`${who}: ${l} LUFS over their own turns`);
    assert.ok(Math.abs(l + 14.1) < 1, `${who} over their own turns is −14.1 ± 1 LUFS (got ${l})`);
  }
});
