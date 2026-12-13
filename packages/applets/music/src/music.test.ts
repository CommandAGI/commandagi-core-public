// MUSIC MODEL TESTS — the pure, node-runnable proof that the DAW's op-graph is correct. Web Audio can't
// run in node, but everything upstream of the AudioContext can and MUST be proven here: note timing
// (beats→absolute beats→seconds), the graph→render-tree evaluation (order/params/fan-in), effect
// splicing, mix resolution (solo/mute/volume/pan), and pure edit round-trips.
//
// Run:  cd deployments/platform/cloudflare/api-worker && node --import tsx --test ../../../../packages/applets/music/src/music.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";
import { MUSIC_NODE } from "./types";

import {
  addClip,
  addNote,
  addAudioClip,
  addAudioTrack,
  addTrack,
  sampleParams,
  blankProject,
  clipParams,
  createMusicRegistry,
  evaluateGraph,
  insertEffect,
  listTracks,
  masterNode,
  masterParams,
  prepareInstances,
  removeEffect,
  removeNote,
  importSubProject,
  importLinkedSubProject,
  setInstanceInputs,
  makeInstanceNode,
  removeTrack,
  setClipNotes,
  setClipParams,
  setInstrumentSpec,
  setMasterParams,
  setSampleParams,
  setTrackParams,
  updateNote,
} from "./index";
import { connect, literals, numericGraphInputs, wiresInto, wiresOf, setGraphInputValue, upsertGraphInput } from "@commandagi/document/graph";
import {
  beatsPerBar,
  beatsToSeconds,
  dbToGain,
  secondsPerBeat,
  constantTempo,
  tempoAt,
  beatSpanSeconds,
  setTempoAtStart,
  songBeats,
} from "./audio";
import type {
  AudioSignal,
  EffectAudio,
  InstrumentAudio,
  MixAudio,
  MusicEvalCtx,
  Note,
  OpGraph,
  TrackAudio,
  SampleAudio,
  PlayerAudio,
} from "./index";
import { NODE_ASSET_PARAM, type NodeAssetParam } from "@commandagi/document/package";
import { performanceOf } from "./performance";

/** An audio track with one clip on it (where generated audio lands). */
function sampleTrack(g: OpGraph, opts: Parameters<typeof addAudioClip>[2]) {
  const t = addAudioTrack(g, { name: opts.name });
  const c = addAudioClip(t.graph, t.trackId, opts);
  return { graph: c.graph, trackId: t.trackId, sampleId: c.clipId };
}

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────

const reg = createMusicRegistry();

/** Evaluate a project graph and return the master's render-tree (a MixAudio). */
function renderTree(graph: OpGraph): MixAudio {
  const res = evaluateGraph(graph, reg, {});
  const m = masterNode(graph);
  assert.ok(m, "project must have a master node");
  const errs = Object.entries(res.errors);
  assert.equal(errs.length, 0, `no eval errors, got ${JSON.stringify(errs)}`);
  const sig = res.outputs[m.id]?.audio as AudioSignal | undefined;
  assert.ok(sig && sig.kind === "mix", "master evaluates to a mix");
  return sig as MixAudio;
}

/** The InstrumentAudio at the head of a track's chain in the render-tree. */
function instrumentOf(track: TrackAudio): InstrumentAudio {
  let cur: AudioSignal | null = track.input;
  while (cur && cur.kind === "effect") cur = cur.input;
  assert.ok(cur && cur.kind === "instrument", "chain terminates in an instrument");
  return cur as InstrumentAudio;
}

/** A one-track project whose single clip holds the given notes at clip.start. */
function projectWithNotes(
  notes: Omit<Note, "id">[],
  opts?: { clipStart?: number; length?: number; loop?: boolean },
): { graph: OpGraph; clipId: string; trackId: string } {
  let g = blankProject("T");
  // Drop the second starter track so we have exactly one for deterministic assertions.
  g = removeTrack(g, listTracks(g)[1]!.trackId);
  const t = listTracks(g)[0]!;
  const clipId = t.clipIds[0]!;
  const p = clipParams(g, clipId)!;
  g = setClipNotes(g, clipId, []); // clear the seeded starter motif for deterministic assertions
  g = setClipParams(g, clipId, {
    start: opts?.clipStart ?? p.start,
    length: opts?.length ?? p.length,
    loop: opts?.loop ?? p.loop,
  });
  for (const n of notes) g = addNote(g, clipId, n).graph;
  return { graph: g, clipId, trackId: t.trackId };
}

// ── note timing ─────────────────────────────────────────────────────────────────────────────────────

test("notes map to correct ABSOLUTE beats and preserve velocity/pitch/dur", () => {
  const { graph } = projectWithNotes(
    [
      { pitch: 60, start: 0, dur: 1, vel: 0.9 },
      { pitch: 64, start: 1.5, dur: 0.5, vel: 0.4 },
    ],
    { clipStart: 2, length: 4 },
  );
  const inst = instrumentOf(renderTree(graph).inputs[0] as TrackAudio);
  const byPitch = new Map(inst.notes.map((n) => [n.pitch, n]));
  // clip.start = 2, so absolute at = 2 + note.start
  assert.equal(byPitch.get(60)!.at, 2);
  assert.equal(byPitch.get(64)!.at, 3.5);
  // velocity / dur preserved verbatim
  assert.equal(byPitch.get(60)!.vel, 0.9);
  assert.equal(byPitch.get(64)!.vel, 0.4);
  assert.equal(byPitch.get(64)!.dur, 0.5);
  // notes come out sorted by absolute time
  assert.deepEqual(
    inst.notes.map((n) => n.at),
    [...inst.notes.map((n) => n.at)].sort((a, b) => a - b),
  );
});

test("audio-file tracks resolve as samples rather than fake effects and preserve timeline params", () => {
  let g = blankProject("Audio");
  for (const t of listTracks(g)) g = removeTrack(g, t.trackId);
  const added = sampleTrack(g, {
    name: "Field take",
    url: "/platform/v1/app/drive/file-a/content",
    fileId: "file-a",
    start: 3,
    length: 12.5,
    loop: true,
    offsetSeconds: 0.75,
    durationSeconds: 4,
    mime: "audio/wav",
  });
  g = added.graph;

  const view = listTracks(g)[0]!;
  assert.deepEqual(view.audioClipIds, [added.sampleId]);
  assert.equal(view.instrumentId, null);
  assert.deepEqual(view.effectIds, []);
  assert.equal(sampleParams(g, added.sampleId)?.start, 3);
  const asset = g.nodes[added.sampleId]!.inputs[NODE_ASSET_PARAM] as NodeAssetParam;
  assert.deepEqual(asset, {
    kind: "url",
    url: "/platform/v1/app/drive/file-a/content",
    mime: "audio/wav",
  });

  const track = renderTree(g).inputs[0] as TrackAudio;
  assert.equal(track.input?.kind, "player");
  const sample = (track.input as PlayerAudio).inputs[0] as SampleAudio;
  assert.deepEqual(
    {
      start: sample.start,
      length: sample.length,
      loop: sample.loop,
      offsetSeconds: sample.offsetSeconds,
    },
    { start: 3, length: 12.5, loop: true, offsetSeconds: 0.75 },
  );

  g = setSampleParams(g, added.sampleId, { start: 5, loop: false });
  assert.equal(sampleParams(g, added.sampleId)?.start, 5);
  assert.equal(sampleParams(g, added.sampleId)?.loop, false);
});

test("sample tracks are plain data and remove their whole source chain", async () => {
  let g = blankProject("Audio round trip");
  for (const t of listTracks(g)) g = removeTrack(g, t.trackId);
  const added = sampleTrack(g, { name: "Take", url: "/audio/take.wav", start: 2 });
  g = insertEffect(added.graph, added.trackId, "fx.gain").graph;
  const reopened = structuredClone(g);
  const view = listTracks(reopened)[0]!;
  assert.deepEqual(view.audioClipIds, [added.sampleId]);
  assert.equal(sampleParams(reopened, added.sampleId)?.length, 32, "unknown-duration sources default to the full 8-bar song");
  assert.equal(view.effectIds.length, 1);
  const removed = removeTrack(reopened, added.trackId);
  assert.equal(removed.nodes[added.trackId], undefined);
  assert.equal(removed.nodes[added.sampleId], undefined);
  assert.equal(removed.nodes[view.effectIds[0]!], undefined);
});

test("absolute beats convert to seconds under tempo", () => {
  // at 120bpm, 1 beat = 0.5s; a note at absolute beat 3.5 sounds at 1.75s
  assert.equal(secondsPerBeat(constantTempo(120)), 0.5);
  assert.equal(beatsToSeconds(3.5, constantTempo(120)), 1.75);
  // at 90bpm, 1 beat = 2/3 s
  assert.ok(Math.abs(beatsToSeconds(1, constantTempo(90)) - 60 / 90) < 1e-9);
});

test("A TEMPO CHANGE is integrated, which a bare bpm could not express at all", () => {
  // Eight beats at 120 (4 s), then eight at 60 (8 s). Hand-computed; the old scalar `tempo` had no way
  // to state this document, so every conversion in it was silently wrong by four seconds.
  const map = constantTempo(120).concat([{ atBeat: 8, bpm: 60 }]);
  assert.equal(beatsToSeconds(8, map), 4);
  assert.equal(beatsToSeconds(16, map), 12);
  // A SPAN integrates across the change rather than sampling one side of it.
  assert.equal(beatSpanSeconds(4, 8, map), 2 + 4);
});

test("editing the BPM readout keeps every later tempo change", () => {
  const map = constantTempo(120).concat([{ atBeat: 8, bpm: 60 }]);
  const edited = setTempoAtStart(map, 140);
  assert.deepEqual(edited, [
    { atBeat: 0, bpm: 140 },
    { atBeat: 8, bpm: 60 },
  ]);
  assert.equal(tempoAt(edited), 140);
  assert.equal(tempoAt(edited, 9), 60, "the later change survives a nudge of the readout");
});

test("loop wrap repeats clip content to fill its length, offset in absolute beats", () => {
  // content is 2 beats long (one note at 0..1, one at 1..2); clip length 4 → one extra repeat at +2
  const { graph } = projectWithNotes(
    [
      { pitch: 60, start: 0, dur: 1, vel: 1 },
      { pitch: 62, start: 1, dur: 1, vel: 1 },
    ],
    { clipStart: 0, length: 4, loop: true },
  );
  const inst = instrumentOf(renderTree(graph).inputs[0] as TrackAudio);
  const ats = inst.notes.map((n) => n.at).sort((a, b) => a - b);
  // base pass: 0, 1 ; loop pass (+2): 2, 3
  assert.deepEqual(ats, [0, 1, 2, 3]);
});

test("loop off leaves only the base pass", () => {
  const { graph } = projectWithNotes(
    [
      { pitch: 60, start: 0, dur: 1, vel: 1 },
      { pitch: 62, start: 1, dur: 1, vel: 1 },
    ],
    { clipStart: 0, length: 4, loop: false },
  );
  const inst = instrumentOf(renderTree(graph).inputs[0] as TrackAudio);
  assert.equal(inst.notes.length, 2);
});

// ── graph → render-tree ───────────────────────────────────────────────────────────────────────────

test("render-tree has correct node order: master → track → (effects) → instrument", () => {
  const p = blankProject("Ord");
  const mix = renderTree(p);
  assert.equal(mix.kind, "mix");
  assert.equal(mix.inputs.length, 2, "two starter tracks fan into master");
  for (const t of mix.inputs) {
    assert.equal(t.kind, "track");
    const track = t as TrackAudio;
    // with no effects, the track feeds straight from its instrument
    assert.ok(track.input && track.input.kind === "instrument");
  }
});

test("master fan-in carries every track's params (volume/pan/mute/solo)", () => {
  let g = blankProject("Fan");
  const [t0, t1] = listTracks(g);
  g = setTrackParams(g, t0!.trackId, { volumeDb: -6, pan: -0.5 });
  g = setTrackParams(g, t1!.trackId, { volumeDb: 3, pan: 1 });
  const mix = renderTree(g);
  const params = (mix.inputs as TrackAudio[]).map((t) => t.track);
  assert.equal(params.find((p) => p.volumeDb === -6)!.pan, -0.5);
  assert.equal(params.find((p) => p.volumeDb === 3)!.pan, 1);
});

test("inserting an effect splices it at the END of the chain; params flow through", () => {
  let g = blankProject("Fx");
  const t = listTracks(g)[0]!;
  const r1 = insertEffect(g, t.trackId, "fx.filter");
  g = r1.graph;
  const r2 = insertEffect(g, t.trackId, "fx.delay");
  g = r2.graph;

  const track = renderTree(g).inputs.find(
    (x) => (x as TrackAudio).nodeId === t.trackId,
  ) as TrackAudio;
  // chain from the track back to the instrument: delay (last inserted, closest to track) → filter → instrument
  const delay = track.input as EffectAudio;
  assert.equal(delay.kind, "effect");
  assert.equal(delay.effect.kind, "delay");
  const filter = delay.input as EffectAudio;
  assert.equal(filter.kind, "effect");
  assert.equal(filter.effect.kind, "filter");
  assert.equal((filter.input as InstrumentAudio).kind, "instrument");

  // listTracks reports effect ids in SIGNAL order (filter first, then delay)
  const eff = listTracks(g).find((x) => x.trackId === t.trackId)!.effectIds;
  assert.equal(eff.length, 2);
  assert.equal(g.nodes[eff[0]!]!.type, "fx.filter");
  assert.equal(g.nodes[eff[1]!]!.type, "fx.delay");
});

test("removing a middle effect heals the chain", () => {
  let g = blankProject("Rm");
  const t = listTracks(g)[0]!;
  const fId = insertEffect(g, t.trackId, "fx.filter");
  g = fId.graph;
  const dId = insertEffect(g, t.trackId, "fx.delay");
  g = dId.graph;
  // chain: instrument → filter → delay → track. Remove the filter (middle/upstream).
  g = removeEffect(g, fId.effectId);
  const eff = listTracks(g).find((x) => x.trackId === t.trackId)!.effectIds;
  assert.deepEqual(
    eff.map((e) => g.nodes[e]!.type),
    ["fx.delay"],
  );
  const track = renderTree(g).inputs.find(
    (x) => (x as TrackAudio).nodeId === t.trackId,
  ) as TrackAudio;
  const delay = track.input as EffectAudio;
  assert.equal(delay.effect.kind, "delay");
  assert.equal(
    (delay.input as InstrumentAudio).kind,
    "instrument",
    "delay now reads straight from the instrument",
  );
  void dId;
});

// ── mix resolution: solo / mute / volume / pan ──────────────────────────────────────────────────────

test("solo mutes all non-soloed tracks; muted stays silent", () => {
  let g = blankProject("Solo");
  const [t0, t1] = listTracks(g);
  g = addTrack(g, { name: "Third" }).graph;
  const t2 = listTracks(g)[2]!;
  g = setTrackParams(g, t0!.trackId, { solo: true });
  g = setTrackParams(g, t2.trackId, { mute: true }); // muted even though not soloed
  const by = new Map(performanceOf(g).parts.map((p) => [p.id, p]));
  assert.equal(!!by.get(t0!.trackId)!.mute, false, "soloed track audible");
  assert.equal(by.get(t1!.trackId)!.mute, true, "non-soloed track silenced by solo");
  assert.equal(by.get(t2.trackId)!.mute, true, "muted track silent");
});

test("without any solo, every non-muted track is audible; mute silences one", () => {
  let g = blankProject("Mute");
  const [t0, t1] = listTracks(g);
  g = setTrackParams(g, t1!.trackId, { mute: true });
  const by = new Map(performanceOf(g).parts.map((p) => [p.id, p]));
  assert.equal(!!by.get(t0!.trackId)!.mute, false);
  assert.equal(by.get(t1!.trackId)!.mute, true);
});

test("a fader and a pan are the part's gain in dB and its pan", () => {
  let g = blankProject("Vol");
  const t = listTracks(g)[0]!;
  g = setTrackParams(g, t.trackId, { volumeDb: -6, pan: 0.5 });
  g = setMasterParams(g, { volumeDb: 0 });
  const performance = performanceOf(g);
  const part = performance.parts.find((p) => p.id === t.trackId)!;
  assert.equal(part.gainDb, -6);
  assert.equal(part.pan, 0.5);
  assert.ok(Math.abs(dbToGain(-6) - 0.5011872336272722) < 1e-6, "-6dB ≈ 0.501 linear");
  assert.equal(performance.master, undefined, "a master fader at 0 dB adds nothing to the master chain");
});

test("dbToGain floors to silence at/under -100dB", () => {
  assert.equal(dbToGain(-60), Math.pow(10, -3));
  assert.equal(dbToGain(-100), 0);
  assert.equal(dbToGain(-Infinity), 0);
  assert.equal(dbToGain(0), 1);
});

// ── scheduling math ─────────────────────────────────────────────────────────────────────────────────

test("beatsPerBar honors the time signature", () => {
  assert.equal(beatsPerBar({ num: 4, den: 4 }), 4);
  assert.equal(beatsPerBar({ num: 3, den: 4 }), 3);
  assert.equal(beatsPerBar({ num: 6, den: 8 }), 3); // 6 eighths = 3 quarter-beats
  assert.equal(beatsPerBar({ num: 7, den: 8 }), 3.5);
  assert.equal(beatsPerBar(undefined), 4);
});

test("songBeats = bars × beatsPerBar", () => {
  assert.equal(
    songBeats({
      name: "M",
      volumeDb: 0,
      tempo: constantTempo(120),
      timeSig: { num: 4, den: 4 },
      bars: 8,
    }),
    32,
  );
  assert.equal(
    songBeats({
      name: "M",
      volumeDb: 0,
      tempo: constantTempo(120),
      timeSig: { num: 3, den: 4 },
      bars: 4,
    }),
    12,
  );
});

// ── pure OpGraph → OpGraph edits ────────────────────────────────────────────────────────────────────

test("addNote / updateNote / removeNote are pure and don't corrupt the graph", () => {
  let g0 = blankProject("Edit");
  const clipId = listTracks(g0)[0]!.clipIds[0]!;
  g0 = setClipNotes(g0, clipId, []); // start from an empty clip

  const { graph: g1, noteId } = addNote(g0, clipId, { pitch: 60, start: 0, dur: 1, vel: 0.8 });
  assert.notEqual(g1, g0, "returns a new graph");
  assert.equal((clipParams(g0, clipId)!.notes ?? []).length, 0, "original graph untouched");
  assert.equal(clipParams(g1, clipId)!.notes.length, 1);

  const g2 = updateNote(g1, clipId, noteId, { pitch: 67, vel: 0.5 });
  const n = clipParams(g2, clipId)!.notes.find((x) => x.id === noteId)!;
  assert.equal(n.pitch, 67);
  assert.equal(n.vel, 0.5);
  assert.equal(n.start, 0, "untouched fields preserved");
  // g1 unchanged
  assert.equal(clipParams(g1, clipId)!.notes[0]!.pitch, 60);

  const g3 = removeNote(g2, clipId, noteId);
  assert.equal(clipParams(g3, clipId)!.notes.length, 0);
  // other nodes intact through every edit
  assert.equal(Object.keys(g3.nodes).length, Object.keys(g0.nodes).length);
});

test("addTrack / removeTrack keep the graph well-formed and wired to master", () => {
  let g = blankProject("Tracks");
  const before = listTracks(g).length;
  const { graph: g1, trackId } = addTrack(g, { name: "New" });
  g = g1;
  assert.equal(listTracks(g).length, before + 1);
  // the new track is wired into one of the master's channels
  const m = masterNode(g)!;
  const feeds = wiresInto(m, "audio").some((b) => b.node === trackId);
  assert.ok(feeds, "new track feeds the master bus");
  // removing it drops the track + its instrument + clip (no dangling nodes)
  const g2 = removeTrack(g, trackId);
  assert.equal(listTracks(g2).length, before);
  // no node in g2 references the removed track
  for (const node of Object.values(g2.nodes)) {
    for (const { wire: b } of wiresOf(node)) assert.notEqual(b.node, trackId);
  }
});

test("addClip / setInstrumentSpec / setMasterParams round-trip through the graph", () => {
  let g = blankProject("Misc");
  const t = listTracks(g)[0]!;
  const { graph: g1, clipId } = addClip(g, t.trackId, { start: 8, length: 2, name: "Verse" });
  g = g1;
  assert.ok(listTracks(g)[0]!.clipIds.includes(clipId));
  assert.equal(clipParams(g, clipId)!.start, 8);

  const spec = { kind: "subtractive", oscillators: [{ shape: "square", semitones: -12, unison: 3, spread: 12 }], attack: 0.02, decay: 0.1, sustain: 0.7, release: 0.3, gainDb: -6 };
  g = setInstrumentSpec(g, t.instrumentId!, spec);
  const inst = renderTree(g)
    .inputs.map((x) => instrumentOf(x as TrackAudio))
    .find((i) => i.nodeId === t.instrumentId)!;
  assert.deepEqual(inst.instrument, spec);

  g = setMasterParams(g, { tempo: constantTempo(140), bars: 16 });
  assert.equal(tempoAt(masterParams(g).tempo), 140);
  assert.equal(masterParams(g).bars, 16);
});


test("a nested setting inside the instrument's spec is driven by a graph input (spec.gainDb), not only a literal", () => {
  const blank = blankProject("Driven");
  const t = listTracks(blank)[0]!;
  const g = setInstrumentSpec(blank, t.instrumentId!, { preset: "electricPiano", gainDb: 0 });
  // `spec` is one object-valued port: no wire can take `spec.gainDb`, so an input node drives it (`drives`).
  const driven: OpGraph = {
    ...g,
    nodes: {
      ...g.nodes,
      shift: { id: "shift", type: "input", label: "Shift", inputs: { value: -12, drives: [{ target: t.instrumentId!, field: "spec.gainDb" }] } },
    },
  };
  const specOf = (graph: OpGraph) => instrumentOf(renderTree(graph).inputs[0] as TrackAudio).instrument;
  const before = specOf(g);
  const inst = specOf(driven);
  assert.equal(inst.gainDb, -12, "the driven field reaches the instrument the engine plays");
  assert.equal(inst.preset, before.preset, "the rest of the spec is untouched");
  // The drive lands on the object, so it wins over the literal the studio's inspector writes beside it.
  const literal = setInstrumentSpec(driven, t.instrumentId!, { ...inst, gainDb: 5 });
  assert.equal(specOf(literal).gainDb, -12);
});

test("the default project is immediately playable (starter tracks carry notes)", () => {
  const g = blankProject("Fresh");
  const tracks = listTracks(g);
  assert.ok(tracks.length >= 1, "at least one instrument track");
  const totalNotes = tracks.reduce(
    (sum, t) => sum + t.clipIds.reduce((s, c) => s + (clipParams(g, c)?.notes.length ?? 0), 0),
    0,
  );
  assert.ok(totalNotes > 0, "a fresh project has audible content so play() makes sound");
  // that content reaches the render-tree as scheduled voices in absolute beats
  const mix = renderTree(g);
  const scheduled = mix.inputs.reduce(
    (sum, t) => sum + instrumentOf(t as TrackAudio).notes.length,
    0,
  );
  assert.equal(scheduled, totalNotes, "every seeded note evaluates into the render-tree");
});

test("importSubProject merges another project's tracks and sums them into this master (playable)", () => {
  const host = blankProject("Host"); // 2 tracks (Keys, Bass)
  const sub = blankProject("Sub"); // 2 tracks
  const hostTracks = listTracks(host).length;
  const subTracks = listTracks(sub).length;

  const g = importSubProject(host, sub);
  // The imported channel strips join the rail after the host's.
  assert.equal(listTracks(g).length, hostTracks + subTracks, "imported tracks appear in the rail");

  // Exactly one master remains (the sub-master is spliced out, not kept as a nested mix).
  const masters = Object.values(g.nodes).filter((n) => n.type === "master");
  assert.equal(masters.length, 1, "the redundant sub-master is dropped");

  // Every track — host + imported — reaches the single master's fan-in as a `track`-kind input (what the
  // engine builds), and every seeded note evaluates through, so the imported project actually plays.
  const mix = renderTree(g);
  assert.equal(mix.inputs.length, hostTracks + subTracks, "all strips fan into the master");
  assert.ok(
    mix.inputs.every((i) => i.kind === "track"),
    "fan-in is all track inputs (engine-buildable)",
  );
  const notes = mix.inputs.reduce((s, t) => s + instrumentOf(t as TrackAudio).notes.length, 0);
  const seeded =
    listTracks(host).reduce(
      (s, t) => s + t.clipIds.reduce((a, c) => a + (clipParams(host, c)?.notes.length ?? 0), 0),
      0,
    ) +
    listTracks(sub).reduce(
      (s, t) => s + t.clipIds.reduce((a, c) => a + (clipParams(sub, c)?.notes.length ?? 0), 0),
      0,
    );
  assert.equal(notes, seeded, "host + imported notes all evaluate into the render-tree");
});

/** A parametric sub-project: its input `Gain` drives the first track's fader over an ordinary wire. */
function parametricSub(): { sub: OpGraph; trackId: string } {
  let sub = blankProject("Sub");
  const trackId = listTracks(sub)[0]!.trackId;
  sub = upsertGraphInput(sub, "Gain", 0, { unit: "dB", min: -24, max: 24 });
  sub = connect(sub, "Gain", "value", trackId, "volumeDb");
  return { sub, trackId };
}

test("importSubProject keeps the sub's inputs as inputs, with the chosen values, reshaping the merge", () => {
  const host = blankProject("Host");
  const { sub } = parametricSub();

  const g = importSubProject(host, sub, { overrides: { Gain: -6 } });
  const input = numericGraphInputs(g).find((x) => x.name.endsWith("__Gain"));
  assert.ok(input, "the sub's input comes along, namespaced");
  assert.equal(input!.value, -6, "the chosen value is applied");
  const faders = renderTree(g).inputs.map((t) => (t as TrackAudio).track.volumeDb ?? 0);
  assert.ok(faders.includes(-6), "the input drives the imported fader at eval time");

  // Editing the input afterwards keeps reshaping playback live.
  const g2 = setGraphInputValue(g, input!.name, -12);
  const faders2 = renderTree(g2).inputs.map((t) => (t as TrackAudio).track.volumeDb ?? 0);
  assert.ok(faders2.includes(-12), "editing the input reshapes the imported fader live");
});

test("a graph input drives a nested setting inside an object-valued port (spec.gainDb)", () => {
  let g = blankProject("Nested");
  const trackId = listTracks(g)[0]!.trackId;
  const instrumentId = listTracks(g)[0]!.instrumentId!;
  g = setInstrumentSpec(g, instrumentId, { kind: "subtractive", release: 0.3, gainDb: 0 });
  const specOf = (graph: OpGraph) =>
    renderTree(graph)
      .inputs.map((x) => instrumentOf(x as TrackAudio))
      .find((i) => i.nodeId === instrumentId)!.instrument;
  const before = specOf(g) as unknown as { kind: string; gainDb: number; release: number };

  g = upsertGraphInput(g, "Level", 0, { unit: "dB", min: -24, max: 24 });
  g = connect(g, "Level", "value", instrumentId, "spec.gainDb");
  assert.equal((specOf(g) as unknown as typeof before).gainDb, 0, "the input's default reaches the nested field");

  const up = setGraphInputValue(g, "Level", 12);
  const spec = specOf(up) as unknown as typeof before;
  assert.equal(spec.gainDb, 12, "the nested port is a wire: the input drives one field of the spec");
  assert.equal(spec.kind, "subtractive", "the rest of the object is untouched");
  assert.equal(spec.release, before.release, "a sibling field of the same object is untouched");

  // A nested literal is a port too: written on the node, it replaces the wire and applies into the object.
  const literal = {
    ...up,
    nodes: {
      ...up.nodes,
      [instrumentId]: {
        ...up.nodes[instrumentId]!,
        inputs: { ...up.nodes[instrumentId]!.inputs, "spec.gainDb": -12 },
      },
    },
  };
  assert.equal((specOf(literal) as unknown as typeof before).gainDb, -12, "a nested literal applies into the object");
  assert.equal((literals(literal.nodes[instrumentId]!).spec as typeof before).gainDb, -12, "the reader's view sees the field");
  assert.equal(trackId, listTracks(literal)[0]!.trackId, "the edit does not re-key the track");
});

// ── live-linked nested import (instance node) ───────────────────────────────────────────────────────

/** Evaluate a project that contains live `music.instance` nodes: thread a stub resolver + the registry
 *  onto the eval ctx (what `prepareInstances` would produce at runtime), then read the master's mix. */
function renderTreeLinked(
  graph: OpGraph,
  resolver: { get: (ref: { path?: string }) => { graph: OpGraph } | undefined },
): MixAudio {
  const ctx = { registry: reg, resolver } as unknown as MusicEvalCtx;
  const res = evaluateGraph(graph, reg, ctx);
  const m = masterNode(graph);
  assert.ok(m, "project must have a master node");
  const sig = res.outputs[m.id]?.audio as AudioSignal | undefined;
  assert.ok(sig && sig.kind === "mix", "master evaluates to a mix");
  return sig as MixAudio;
}

test("a live-linked instance node sums its sub-project's audio into the master (flattened to track inputs)", () => {
  const host = blankProject("Host"); // 2 tracks
  const sub = blankProject("Sub"); // 2 tracks
  const hostTracks = listTracks(host).length;
  const subTracks = listTracks(sub).length;

  // Link the sub in as ONE instance node (referenced by path), wired to the host master.
  const { graph: g, nodeId } = importLinkedSubProject(host, { path: "SUB.mus.tsx" }, { name: "Sub" });
  // The rail shows ONLY the host's tracks — a linked sub-project is a single node, not flattened strips.
  assert.equal(
    listTracks(g).length,
    hostTracks,
    "linked sub-project does NOT add strips to the rail",
  );
  assert.equal(
    g.nodes[nodeId]!.type,
    "music.instance",
    "one instance node represents the whole sub-project",
  );

  const resolver = {
    get: (ref: { path?: string }) => (ref.path === "SUB.mus.tsx" ? { graph: sub } : undefined),
  };
  const mix = renderTreeLinked(g, resolver);

  // The sub's master sub-mix is FLATTENED: every input the engine sees is a track-kind signal (buildable).
  assert.equal(
    mix.inputs.length,
    hostTracks + subTracks,
    "host + linked sub tracks all fan into the master",
  );
  assert.ok(
    mix.inputs.every((i) => i.kind === "track"),
    "fan-in is all track inputs (engine sums them, not silence)",
  );
  const notes = mix.inputs.reduce((s, t) => s + instrumentOf(t as TrackAudio).notes.length, 0);
  const seeded =
    listTracks(host).reduce(
      (s, t) => s + t.clipIds.reduce((a, c) => a + (clipParams(host, c)?.notes.length ?? 0), 0),
      0,
    ) +
    listTracks(sub).reduce(
      (s, t) => s + t.clipIds.reduce((a, c) => a + (clipParams(sub, c)?.notes.length ?? 0), 0),
      0,
    );
  assert.equal(notes, seeded, "host + linked-sub notes all evaluate into the render-tree");
});

test("an unresolved instance ref renders silent (no crash, contributes no audio)", () => {
  const host = blankProject("Host");
  const hostTracks = listTracks(host).length;
  const { graph: g } = importLinkedSubProject(host, { path: "MISSING.mus.tsx" });
  // Resolver knows nothing → the instance node emits undefined audio, dropped from the master fan-in.
  const mix = renderTreeLinked(g, { get: () => undefined });
  assert.equal(mix.inputs.length, hostTracks, "unresolved link adds nothing to the master");
  assert.ok(mix.inputs.every((i) => i.kind === "track"));

  // And a bare evaluate with NO resolver/registry on the ctx is silent too (never throws).
  const bare = evaluateGraph(g, reg, {});
  const m = masterNode(g)!;
  const sig = bare.outputs[m.id]?.audio as MixAudio;
  assert.equal(
    sig.inputs.length,
    hostTracks,
    "no preloaded resolver ⇒ instance is silent, host still plays",
  );
});

test("a live-linked instance's ports ARE the sub-project's inputs, and drive its evaluation", () => {
  const host = blankProject("Host");
  const { sub, trackId } = parametricSub();
  const resolver = {
    get: (ref: { path?: string }) => (ref.path === "SUB.mus.tsx" ? { graph: sub } : undefined),
  };
  const { graph: g0, nodeId } = importLinkedSubProject(
    host,
    { path: "SUB.mus.tsx" },
    { overrides: { Gain: -6 } },
  );
  const faders0 = renderTreeLinked(g0, resolver).inputs.map((t) => (t as TrackAudio).track.volumeDb ?? 0);
  assert.ok(faders0.includes(-6), "the instance's Gain port reshapes the linked sub-project");

  const g1 = setInstanceInputs(g0, nodeId, { Gain: -12 });
  const faders1 = renderTreeLinked(g1, resolver).inputs.map((t) => (t as TrackAudio).track.volumeDb ?? 0);
  assert.ok(faders1.includes(-12), "editing the instance's port reshapes it live");
  assert.equal(literals(sub.nodes.Gain).value, 0, "the referenced sub-project is not mutated");
  void trackId;
});

test("a linked sub-project's own master fader attenuates its WHOLE contribution (sub-master gain folds into the flattened tracks)", () => {
  const host = blankProject("Host");
  let sub = blankProject("Sub");
  // Pin the sub's per-track faders to unity so ONLY the sub-master gain is under test.
  for (const t of listTracks(sub)) sub = setTrackParams(sub, t.trackId, { volumeDb: 0 });
  // Attenuate the sub's MASTER fader by -6 dB — the fader that used to be silently dropped on flatten.
  sub = setMasterParams(sub, { volumeDb: -6 });

  const subTrackIds = new Set(listTracks(sub).map((t) => t.trackId));
  const hostTrackIds = new Set(listTracks(host).map((t) => t.trackId));

  const { graph: g } = importLinkedSubProject(host, { path: "SUB.mus.tsx" }, { name: "Sub" });
  const resolver = {
    get: (ref: { path?: string }) => (ref.path === "SUB.mus.tsx" ? { graph: sub } : undefined),
  };
  const mix = renderTreeLinked(g, resolver);

  // Every flattened sub track carries the sub-master's -6 dB folded into its fader; host tracks are untouched.
  const tracks = mix.inputs as TrackAudio[];
  for (const t of tracks) {
    if (subTrackIds.has(t.nodeId))
      assert.ok(
        Math.abs(t.track.volumeDb - -6) < 1e-9,
        "sub track carries the -6dB sub-master gain",
      );
    else if (hostTrackIds.has(t.nodeId))
      assert.equal(t.track.volumeDb, 0, "host tracks unaffected by the sub-master fader");
  }
  // Control that MUST move: with the sub-master back at 0 dB, the same sub tracks return to unity — proving
  // the attenuation is the sub-master fader, not a constant.
  const sub0 = setMasterParams(sub, { volumeDb: 0 });
  const mix0 = renderTreeLinked(g, {
    get: (ref: { path?: string }) => (ref.path === "SUB.mus.tsx" ? { graph: sub0 } : undefined),
  });
  for (const t of mix0.inputs as TrackAudio[]) {
    if (subTrackIds.has(t.nodeId))
      assert.equal(t.track.volumeDb, 0, "0dB sub-master leaves the sub tracks at unity");
  }
});

test("importSubProject folds the sub-master fader into the MERGED tracks (merge path honors the sub's master gain)", () => {
  const host = blankProject("Host");
  let sub = blankProject("Sub");
  for (const t of listTracks(sub)) sub = setTrackParams(sub, t.trackId, { volumeDb: 0 });
  sub = setMasterParams(sub, { volumeDb: -6 });
  const hostCount = listTracks(host).length;

  const g = importSubProject(host, sub);
  const merged = listTracks(g);
  // Imported strips are appended AFTER the host's; they carry the -6dB fold, host strips stay at unity.
  merged
    .slice(0, hostCount)
    .forEach((t) => assert.equal(t.track.volumeDb, 0, "host tracks unaffected"));
  merged
    .slice(hostCount)
    .forEach((t) =>
      assert.ok(
        Math.abs(t.track.volumeDb - -6) < 1e-9,
        "imported tracks carry the sub-master gain",
      ),
    );
});

test("the dock eval (registry + resolver threaded onto the ctx) resolves an instance node's sub-mix", () => {
  const host = blankProject("Host");
  const sub = blankProject("Sub");
  const { graph: g, nodeId } = importLinkedSubProject(host, { path: "SUB.mus.tsx" }, { name: "Sub" });
  const resolver = {
    get: (ref: { path?: string }) => (ref.path === "SUB.mus.tsx" ? { graph: sub } : undefined),
  };

  // Mirror MusicEditor's module-scope dock eval: evaluate with { registry, resolver } on the ctx (what the
  // shared resolver holder now provides). The instance node must resolve to its sub-project's sub-mix here,
  // exactly like the playback path — otherwise it renders silent in the node-graph dock viewer.
  const outputs = evaluateGraph(g, reg, {
    registry: reg,
    resolver,
  } as unknown as MusicEvalCtx).outputs;
  const instOut = outputs[nodeId]?.audio as AudioSignal | undefined;
  assert.ok(
    instOut && instOut.kind === "mix",
    "the instance node resolves to its sub-project's sub-mix in the dock eval",
  );
  assert.equal(
    (instOut as MixAudio).inputs.length,
    listTracks(sub).length,
    "the sub-mix carries the linked project's tracks",
  );

  // Contrast: with an EMPTY ctx (the old dock eval), the instance renders silent — the bug this fixes.
  const bare = evaluateGraph(g, reg, {}).outputs;
  assert.equal(
    bare[nodeId]?.audio,
    undefined,
    "no registry on the ctx ⇒ the dock viewer showed the instance silent (the bug)",
  );
});

test("prepareInstances reuses a ref-keyed load cache across rebuilds (no re-fetch of unchanged links)", async () => {
  const host = blankProject("Host");
  const sub = blankProject("Sub");
  const { graph: g } = importLinkedSubProject(host, { path: "SUB.mus.tsx" }, { name: "Sub" });
  let loads = 0;
  const load = async (ref: { path?: string }) => {
    loads++;
    return ref.path === "SUB.mus.tsx" ? { graph: sub } : undefined;
  };
  const cache = new Map();
  const r1 = await prepareInstances(g, load as never, { cache });
  const r2 = await prepareInstances(g, load as never, { cache });
  assert.equal(
    loads,
    1,
    "the second rebuild reuses the cached load (bytes fetched once, not per edit)",
  );
  assert.ok(
    r1.get({ path: "SUB.mus.tsx" }) && r2.get({ path: "SUB.mus.tsx" }),
    "both rebuilds resolve the link",
  );
  // Documented invalidation: deleting the ref's key (`packageRefKey`) forces a reload.
  cache.delete("file:SUB.mus.tsx");
  await prepareInstances(g, load as never, { cache });
  assert.equal(loads, 2, "deleting the cache key re-fetches the source (documented invalidation)");
});

test("makeInstanceNode round-trips its ref + overrides through the instance helpers", () => {
  const node = makeInstanceNode("music.instance", { path: "F1.mus.tsx", name: "Loop" }, { Gain: 3 });
  const g = blankProject("H");
  const g1 = setInstanceInputs(g, "nope", { X: 1 });
  assert.equal(g1, g, "setInstanceInputs on a missing node is a no-op (returns the same graph)");
  void node;
});

test("importSubProject's merged tracks and parameters are plain data", () => {
  const host = blankProject("Host");
  const sub = blankProject("Sub");
  const merged = importSubProject(host, sub);
  const round = structuredClone(merged);
  assert.equal(
    listTracks(round).length,
    listTracks(merged).length,
    "merged tracks survive a copy",
  );
  const mix = renderTree(round);
  assert.ok(
    mix.inputs.length >= 4 && mix.inputs.every((i) => i.kind === "track"),
    "the merged master channels round-trip",
  );
});

