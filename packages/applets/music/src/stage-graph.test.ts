import { constantTempo } from "./audio";
// A SONG AS A STAGE GRAPH, over a real `.mus.tsx` op-graph and the real music registry.
//
// These assert the claims the bridge makes, not that it runs: that each of the four media rungs means
// something specific for a song; that a clip is ONE thing with a placement and a sampled description of
// itself; that a SYNTHESISED buffer is a `frame`·`raster` DERIVED in the document while a decoded file is
// a `frame`·`raster` DEFERRED outside it; that time enters as EXTENT and the extent is derived in the
// document; that the two gates are two different mechanisms; that a linked sub-project is the substrate's
// container and never a fold; and — the refusals — that a strip has no samples of its own and a music
// plan has no solver stages, because nothing here is integrated at the plan's clock.
//
// Run:  cd packages/applets/music && node --import tsx --test stage-graph.test.ts

import assert from "node:assert/strict";
import { test } from "node:test";

import { EFFECT_FIELDS } from "@commandagi/audio-core";
import { evaluateGraph } from "@commandagi/document/graph";
import { addNode, createGraph, setOutput } from "@commandagi/document/graph";
import {
  STAGE_REGISTRY,
  indexOfScale,
  ladderNameOf,
  sameLadder,
  stagePlan,
  type StageSignal,
} from "@commandagi/document/stage";
import { createMusicRegistry } from "./registry";
import {
  addAudioSource,
  addClip,
  addAudioClip,
  addAudioTrack,
  addTrack,
  attachSampleMedia,
  blankProject,
  listTracks,
  setInstrumentSpec,
  masterParams,
  removeTrack,
  setClipNotes,
  setMasterParams,
} from "./project";
import { MUSIC_NODE, type MidiClipParams } from "./types";
import {
  MIXDOWN_RATE,
  MUSIC_LAYERS,
  MUSIC_MODE,
  MUSIC_NODES,
  MUSIC_SIGNALS,
  musicBundle,
  musicStage,
  type MusicComposition,
} from "./stage-graph";
import type { OpGraph } from "@commandagi/document/graph";

import { literals } from "@commandagi/document/graph";

/** An audio track with one clip on it (where generated audio lands). */
function sampleTrack(g: OpGraph, opts: Parameters<typeof addAudioClip>[2]) {
  const t = addAudioTrack(g, { name: opts.name });
  const c = addAudioClip(t.graph, t.trackId, opts);
  return { graph: c.graph, trackId: t.trackId, sampleId: c.clipId };
}
// ── The fixture ──────────────────────────────────────────────────────────────────────────────────────
//
// `blankProject` is the real starter song: a master at 120 bpm / 4-4 / 8 bars, and two strips (Keys,
// Bass) whose clips carry a real motif. Every number below is derived from it rather than chosen.

/** 8 bars × 4 beats. */
const SONG_BEATS = 32;
/** …at 120 bpm ⇒ half a second per beat. */
const SONG_SECONDS = 16;
/** Both starter clips are 4 beats long (2 s) and their instrument's release adds a quarter second of tail. */
const CLIP_SECONDS = 2.25;
const CLIP_SAMPLES = Math.round(CLIP_SECONDS * MIXDOWN_RATE);

/** The starter song, with each strip's instrument stating its release: a quarter of a second. */
function starter(name: string): OpGraph {
  let g = blankProject(name);
  for (const t of listTracks(g)) g = setInstrumentSpec(g, t.instrumentId!, { kind: "subtractive", release: 0.25 });
  return g;
}

function song(over: Partial<MusicComposition> = {}): MusicComposition {
  return { graph: starter("Starter"), ...over };
}

/** The clip node ids of a graph's strips, in strip order. */
function clipNodes(graph: OpGraph): string[] {
  return listTracks(graph).flatMap((t) => t.clipIds);
}

/** The value a graph-scope `code` node published, read straight off its `value` port. */
function signalOf(graph: OpGraph, nodeId: string): Record<string, number> {
  const out = evaluateGraph(graph, STAGE_REGISTRY, {}).outputs[nodeId]?.value as
    | StageSignal
    | undefined;
  assert.ok(out, `${nodeId} published nothing`);
  return out!.value as unknown as Record<string, number>;
}

// ── The four rungs ───────────────────────────────────────────────────────────────────────────────────

test("each of the four media rungs means ONE thing for a song, and all four are occupied", () => {
  const { bundle, report } = musicStage(song());
  const graph = bundle.members;

  // `composition` — the whole work as one object, read off the `master` node the document already keeps
  // its transport on rather than recomputed here.
  const s = graph.find((m) => m.layer === MUSIC_LAYERS.song)!;
  assert.deepEqual(
    s.representations.map((r) => `${r.level}·${r.kind}`),
    ["composition·state"],
  );
  assert.deepEqual(
    {
      tempo: (s.representations[0]!.params as Record<string, unknown>).tempo,
      tempoMap: (s.representations[0]!.params as Record<string, unknown>).tempoMap,
      bars: (s.representations[0]!.params as Record<string, unknown>).bars,
      beats: (s.representations[0]!.params as Record<string, unknown>).beats,
      seconds: (s.representations[0]!.params as Record<string, unknown>).seconds,
    },
    { tempo: 120, tempoMap: constantTempo(120), bars: 8, beats: SONG_BEATS, seconds: SONG_SECONDS },
  );

  // `sequence` — a channel strip: an arrangement that sums as one, whose fader/pan/mute/solo GOVERN what
  // sits on it. No samples of its own; see the stem refusal below.
  const strips = graph.filter((m) => m.layer === MUSIC_LAYERS.strip);
  assert.equal(strips.length, 2);
  for (const strip of strips) {
    assert.deepEqual(
      strip.representations.map((r) => `${r.level}·${r.kind}`),
      ["sequence·state"],
    );
    assert.equal((strip.representations[0]!.params as { instrument: string }).instrument, "subtractive");
  }

  // `shot` — one placed piece of content, with `frame` samples of the same thing beside it.
  const clips = graph.filter((m) => m.layer === MUSIC_LAYERS.clip);
  assert.equal(clips.length, 2);
  for (const clip of clips) {
    assert.deepEqual(
      clip.representations.map((r) => `${r.level}·${r.kind}`),
      ["frame·raster", "shot·state"],
    );
  }

  // …and the ordering the ladder asserts holds for every rung this document uses.
  assert.ok(indexOfScale("composition") < indexOfScale("sequence"));
  assert.ok(indexOfScale("sequence") < indexOfScale("shot"));
  assert.ok(indexOfScale("shot") < indexOfScale("frame"));
  assert.deepEqual(report.representations, {
    "composition·state": 1,
    "sequence·state": 2,
    "frame·raster": 2,
    "shot·state": 2,
  });
});

test("a SYNTHESISED buffer IS a frame·raster — and it is DERIVED, not deferred", () => {
  // The question this domain asks that video and draw did not. A synth's output exists NOWHERE until
  // something evaluates the instrument, so the representation names the NODE that would produce it
  // (`feature`) instead of a key that would fetch it (`asset`) — the same shape the Draw bridge uses for
  // a page's pixels. The rung and the kind are unchanged: a PCM buffer is a sampled lattice whose samples
  // ARE the artifact, at the finest rung of the media ladder.
  const g = song();
  const { bundle, report } = musicStage(g);
  const view = listTracks(g.graph)[0]!;
  const member = bundle.members.find((m) => m.id === `clip:${view.clipIds[0]}`)!;
  assert.ok(member, "the clip is not on the wire");

  const raster = member.representations[0]!;
  assert.equal(raster.level, "frame");
  assert.equal(raster.kind, "raster");
  assert.equal(
    raster.feature,
    view.instrumentId,
    "the samples name the instrument that would make them",
  );
  assert.equal(
    raster.asset,
    undefined,
    "nothing is fetched — there are no bytes anywhere to fetch",
  );
  assert.equal(raster.source, "synth");
  assert.equal(raster.cost, CLIP_SAMPLES);
  assert.deepEqual(raster.params, {
    lattice: "pcm",
    sampleRate: MIXDOWN_RATE,
    channels: 1,
    seconds: CLIP_SECONDS,
    beats: 4,
    startBeat: 0,
    notes: 4,
    instrument: "subtractive",
    releaseSeconds: 0.25,
  });

  // The provenance split is REPORTED, because "derived here" and "acquired from outside" have different
  // consequences: only the second is a fetch, and only the first re-derives when the document changes.
  assert.deepEqual(
    report.synthesized.sort(),
    bundle.members
      .filter((m) => m.layer === MUSIC_LAYERS.clip)
      .map((m) => m.id)
      .sort(),
  );
  assert.deepEqual(report.deferred, [], "a song of instruments defers nothing");

  // The RELEASE is part of the extent and not an approximation of it: a synth's tail is real audio a
  // mixdown has to write. Shorten it and the clip's samples shrink by exactly that much.
  const shorter: OpGraph = {
    ...g.graph,
    nodes: {
      ...g.graph.nodes,
      [view.instrumentId!]: {
        ...g.graph.nodes[view.instrumentId!]!,
        inputs: {
          ...g.graph.nodes[view.instrumentId!]!.inputs,
          spec: {
            ...(literals(g.graph.nodes[view.instrumentId!]) as { spec: Record<string, unknown> })
              .spec,
            release: 0,
          },
        },
      },
    },
  };
  const trimmed = musicBundle({ graph: shorter }).members.find(
    (m) => m.id === `clip:${view.clipIds[0]}`,
  )!;
  assert.equal(trimmed.representations[0]!.cost, Math.round(2 * MIXDOWN_RATE));
});

test("a DECODED file is a frame·raster too — and it IS deferred, on the clip and never on the file", () => {
  // The other provenance. Bytes that exist are declared as a ref and left unresolved: nothing decodes a
  // file because a document mentions it. And the file itself gets NO `frame` rung — the PCM a mixdown
  // produces is the PCM its CLIPS ask for, so giving the work its own would put the same samples on the
  // wire twice and let them be demoted independently of the clip that quotes them.
  let g = starter("With audio");
  const src = addAudioSource(g, {
    name: "loop.wav",
    url: "https://media.example/loop.wav",
    mime: "audio/wav",
    durationSeconds: 3,
  });
  g = src.graph;
  const added = sampleTrack(g, {
    name: "Loop",
    url: "https://media.example/loop.wav",
    length: 8,
  });
  g = added.graph;
  // The clip QUOTES the work rather than carrying a second copy of its url — the media→clip split.
  g = attachSampleMedia(g, added.sampleId, src.sourceId);

  const { bundle, report } = musicStage({ graph: g });
  const clip = bundle.members.find((m) => m.id === `clip:${added.sampleId}`)!;
  const raster = clip.representations[0]!;
  assert.equal(raster.level, "frame");
  assert.equal(raster.kind, "raster");
  assert.equal(
    raster.asset,
    "https://media.example/loop.wav",
    "a declared ref, resolved only if routed to",
  );
  assert.equal(raster.feature, undefined, "a deferred description is declared, never staged");
  assert.equal(raster.source, "media");
  // 8 beats at 120 bpm is 4 seconds — the REGION, not the file's own 3 seconds. A clip's extent is its
  // placement; the file's duration is a fact about the file.
  assert.equal(raster.cost, 4 * MIXDOWN_RATE);
  assert.equal((raster.params as { mediaNode: string }).mediaNode, src.sourceId);

  const work = bundle.members.find((m) => m.layer === MUSIC_LAYERS.source)!;
  assert.deepEqual(
    work.representations.map((r) => `${r.level}·${r.kind}`),
    ["composition·state"],
  );
  assert.equal(work.representations[0]!.asset, undefined, "the deferred ref belongs to the clip");
  assert.equal((work.representations[0]!.params as { url: string }).url, raster.asset);

  assert.ok(report.deferred.includes(`clip:${added.sampleId}`));
  assert.equal(report.synthesized.includes(`clip:${added.sampleId}`), false);

  // MUST-FAIL CONTROL: a clip naming NO file is not silently handed the same treatment.
  const noFile = sampleTrack(starter("None"), { name: "Empty", url: "" });
  const bare = musicStage({ graph: noFile.graph });
  assert.deepEqual(
    bare.bundle.members
      .find((m) => m.id === `clip:${noFile.sampleId}`)!
      .representations.map((r) => r.level),
    ["shot"],
  );
  assert.ok(bare.report.unsampled.includes(`clip:${noFile.sampleId}`));
});

test("a MIDI clip reaching no instrument has NO samples, and the absence is REPORTED", () => {
  // The control on the whole synthesis story. A clip nothing can synthesize must not be handed an
  // invented buffer, and it must not silently look like a clip that simply has no notes.
  let g = createGraph("orphan", { domain: "music", name: "Orphan" });
  const master = {
    id: "master",
    type: MUSIC_NODE.master,
    inputs: {
      name: "Master",
      volumeDb: 0,
      tempo: constantTempo(120),
      timeSig: { num: 4, den: 4 },
      bars: 8,
    },
  };
  g = setOutput(addNode(g, master), "master", true);
  g = addNode(g, {
    id: "loose",
    type: MUSIC_NODE.midiClip,
    inputs: {
      name: "Loose",
      start: 0,
      length: 4,
      notes: [{ id: "n1", pitch: 60, start: 0, dur: 1, vel: 1 }],
      loop: false,
    } satisfies MidiClipParams as unknown as Record<string, unknown>,
  });

  const { bundle, report } = musicStage({ graph: g });
  const clip = bundle.members.find((m) => m.id === "clip:loose")!;
  assert.deepEqual(
    clip.representations.map((r) => `${r.level}·${r.kind}`),
    ["shot·state"],
  );
  assert.deepEqual(report.unsampled, ["clip:loose"]);
  assert.deepEqual(report.synthesized, []);
  // …and reaching no strip is a DIFFERENT fact from having no samples, so both are said.
  assert.deepEqual(report.detached, ["loose"]);
  assert.equal((clip.representations[0]!.params as { detached: boolean }).detached, true);
  assert.equal(report.samples, 1, "one placement at cost 1 — a song with nothing to produce");

  // MUST-FAIL CONTROL: the same clip on an instrumented strip IS sampled. Without this, the check above
  // would be satisfied by a bridge that never samples a MIDI clip at all.
  const wired = musicStage(song());
  assert.equal(wired.report.unsampled.length, 0);
  assert.equal(wired.report.synthesized.length, 2);
});

test("a STRIP HAS NO SAMPLES OF ITS OWN — a stem is a product of the strip, not a rung of it", () => {
  // The refusal that separates this bridge from the Draw one, which DOES give a layer a rasterized
  // stratum. A drawing's layer is a region of one static image, so its raster describes the layer; a
  // mixer strip is a ROUTING of other things, and its stem is what its clips become once its governors
  // are applied. Declaring one would double-count the same PCM in every budget.
  const { bundle } = musicStage(song());
  for (const strip of bundle.members.filter((m) => m.layer === MUSIC_LAYERS.strip)) {
    assert.equal(
      strip.representations.some((r) => r.level === "frame"),
      false,
      `${strip.id} claimed samples`,
    );
  }
  // The consequence, checked rather than asserted in prose: the song's cost is the sum over CLIPS, and it
  // is exactly that — no strip and no file contributes a second copy of the same samples.
  const { report } = musicStage(song());
  assert.equal(report.samples, CLIP_SAMPLES * 2);
});

// ── Time as extent, and the two gates ────────────────────────────────────────────────────────────────

test("time is EXTENT, derived in the document — and the report is the same arithmetic", () => {
  // A song is not a fold: what reaches the graph is how many SAMPLE FRAMES a mixdown must produce and
  // what producing every clip costs, computed by a node a reader can open.
  const { graph, report } = musicStage(song());
  const extent = signalOf(graph, MUSIC_NODES.extent);
  assert.equal(
    extent.frames,
    SONG_SECONDS * MIXDOWN_RATE,
    "8 bars at 120 bpm, sampled at the stated rate",
  );
  assert.equal(extent.samples, CLIP_SAMPLES * 2);
  assert.equal(extent.sampled, 2);
  // Two derivations, and this is the test that makes them unable to drift apart.
  assert.equal(report.frames, extent.frames);
  assert.equal(report.samples, extent.samples);
  assert.equal(report.sampled, extent.sampled);

  // Change ONE number in the document and the derived extent follows it — that is what "in the document"
  // buys, and it is why the arithmetic is not a constant this module handed over. Halving the tempo
  // doubles the song's seconds AND lengthens every clip, and the two move for different reasons: the
  // song's length is bars × beats × seconds-per-beat, the clip's is its own beats plus a fixed release.
  const halved = musicStage({
    graph: setMasterParams(starter("Slow"), { tempo: constantTempo(60) }),
  });
  assert.equal(signalOf(halved.graph, MUSIC_NODES.extent).frames, 2 * SONG_SECONDS * MIXDOWN_RATE);
  assert.equal(halved.report.samples, 2 * Math.round((4 + 0.25) * MIXDOWN_RATE));
});

test("the SAMPLE RATE is an input to the description, not a document fact — and it is always reported", () => {
  // A `.mus.tsx` is written in BEATS and states no rate; the browser engine takes whatever its AudioContext
  // runs at. So the rate is stated by the caller, defaulted to a NAMED constant, and echoed in the report
  // rather than invented on the document's behalf and then hidden.
  assert.equal(musicStage(song()).report.sampleRate, MIXDOWN_RATE);
  const at44k = musicStage(song({ sampleRate: 44_100 }));
  assert.equal(at44k.report.sampleRate, 44_100);
  assert.equal(at44k.report.frames, SONG_SECONDS * 44_100);
  assert.equal(at44k.report.samples, 2 * Math.round(CLIP_SECONDS * 44_100));
  assert.equal(
    (at44k.graph.meta!.media as { sampleRate: number }).sampleRate,
    44_100,
    "and it rides on the graph, so a consumer never has to guess which lattice these numbers are in",
  );
});

test("GATE ONE decides what RUNS: the mode is an ASK, and the branch it passes over is switched off", () => {
  // Which description a consumer needs is not a cost question — an arrangement view wants the schedule
  // and a bouncer wants the samples. The default is the arrangement, because an open song is a schedule.
  const { graph, report } = musicStage(song());
  assert.equal(report.request, MUSIC_MODE.arrangement);
  assert.equal(report.mode, MUSIC_MODE.arrangement);
  assert.equal(report.sampleBudget, undefined, "no ceiling is stated, so none is invented");

  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  const decision = plan.routing.find((r) => r.node === MUSIC_NODES.pick);
  assert.ok(decision, "the mode decision must reach the plan, not merely be obeyed");
  assert.equal(decision!.picked, MUSIC_MODE.arrangement);
  assert.deepEqual(
    decision!.off,
    [MUSIC_NODES.mixdown],
    "the routing it did not take does not run",
  );
  assert.deepEqual(
    decision!.cases.map((c) => [c.when, c.matched]),
    [
      [MUSIC_MODE.arrangement, true],
      [MUSIC_MODE.mixdown, false],
    ],
  );
  const tap = plan.outputs.find((o) => o.id === MUSIC_NODES.transport)!;
  assert.ok(
    tap.members
      .filter((m) => m.id.startsWith("clip:"))
      .every((m) => m.representation.level === "shot"),
    "an arrangement is the schedule; nothing was routed to samples",
  );

  // Ask for the other description and the SAME graph shape takes the other branch. Nothing moved but the ask.
  const asked = musicStage(song({ request: MUSIC_MODE.mixdown }));
  const bounced = stagePlan(asked.graph, {});
  assert.equal(asked.report.mode, MUSIC_MODE.mixdown);
  assert.equal(
    bounced.routing.find((r) => r.node === MUSIC_NODES.pick)!.picked,
    MUSIC_MODE.mixdown,
  );
  assert.deepEqual(
    bounced.outputs
      .find((o) => o.id === MUSIC_NODES.transport)!
      .members.filter((m) => m.id.startsWith("clip:"))
      .map((m) => m.representation.level),
    ["frame", "frame"],
    "with no budget stated there is no ceiling, so every clip routes to its samples",
  );
});

test("a MIXDOWN of a song in which nothing can be sampled is refused, visibly", () => {
  // The one thing about the ask that the DOCUMENT rather than the caller can settle. A mixdown of nothing
  // is not a quieter mixdown, it is a mixdown of silence, and calling it one would put an export tap's
  // name on an empty claim. The refusal is visible — the chooser's decision is in the plan.
  let g = starter("Muted");
  for (const t of listTracks(g)) g = removeTrack(g, t.trackId);
  const { graph, report } = musicStage({ graph: g, request: MUSIC_MODE.mixdown });
  assert.equal(report.request, MUSIC_MODE.mixdown);
  assert.equal(report.mode, MUSIC_MODE.arrangement);
  assert.equal(report.sampled, 0);
  assert.equal(signalOf(graph, MUSIC_NODES.extent).sampled, 0);
  assert.equal(
    stagePlan(graph, {}).routing.find((r) => r.node === MUSIC_NODES.pick)!.picked,
    MUSIC_MODE.arrangement,
  );

  // MUST-FAIL CONTROL: the same ask, of a song with instruments, is honoured. If this stopped passing,
  // the check above would have quietly become "never bounce".
  const loaded = musicStage(song({ request: MUSIC_MODE.mixdown }));
  assert.equal(loaded.report.mode, MUSIC_MODE.mixdown);
  assert.equal(loaded.report.sampled, 2);
});

test("GATE TWO decides what is PRODUCED: a per-member budget is what a proxy actually is", () => {
  // A DIFFERENT question from gate one, and the two disagree here: the mixdown was asked for and granted,
  // and inside it the stated ceiling still demotes what does not fit. Room for one clip and not two — the
  // first is produced, the second falls back to its placement, per member, reported. A block drawn and
  // not played is exactly what a DAW does when it cannot render everything, which is why "bounce at
  // 24 kHz" is a budget here and not a rung of its own.
  const { graph } = musicStage(
    song({ request: MUSIC_MODE.mixdown, sampleBudget: Math.round(CLIP_SAMPLES * 1.5) }),
  );
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.equal(plan.routing.find((r) => r.node === MUSIC_NODES.pick)!.picked, MUSIC_MODE.mixdown);
  const levels = plan.outputs
    .find((o) => o.id === MUSIC_NODES.transport)!
    .members.filter((m) => m.id.startsWith("clip:"))
    .map((m) => m.representation.level);
  assert.deepEqual(levels, ["frame", "shot"]);

  // MUST-FAIL CONTROL: lift the ceiling and the same graph produces both. The demotion above was the
  // budget's doing and not a member that never had a sampled description.
  const roomy = stagePlan(musicStage(song({ request: MUSIC_MODE.mixdown })).graph, {});
  assert.deepEqual(
    roomy.outputs
      .find((o) => o.id === MUSIC_NODES.transport)!
      .members.filter((m) => m.id.startsWith("clip:"))
      .map((m) => m.representation.level),
    ["frame", "frame"],
  );
});

// ── The refusals ─────────────────────────────────────────────────────────────────────────────────────

test("a music plan has ZERO solver stages and ZERO couplings — and NOT for video's reason", () => {
  // Audio genuinely DOES carry state from sample to sample (an ADSR envelope, a delay line's feedback, a
  // reverb tail), so the video bridge's "a render is a pure function with no state between frames" is not
  // available here. The refusal rests elsewhere and holds: a `solver` stage is a family THE RUNTIME STEPS
  // at the plan's clock, exchanging state with other stages through `couple`, and a filter's state never
  // leaves the one pure evaluation that produced it. Naming a family with no registered factory would put
  // a permanently unrunnable stage in every music plan whose only effect is to mislabel synthesis as
  // integration.
  for (const request of [MUSIC_MODE.arrangement, MUSIC_MODE.mixdown]) {
    const { graph } = musicStage(song({ request }));
    const plan = stagePlan(graph, {});
    assert.deepEqual(plan.stages, [], "a song integrates nothing at the plan's clock");
    assert.deepEqual(plan.couplings, [], "there are no stages, so there is nothing to couple");
    assert.deepEqual(plan.loops, [], "and nothing folds");
    const types = new Set(Object.values(graph.nodes).map((n) => n.type));
    for (const forbidden of ["solver", "couple", "source"]) {
      assert.equal(
        types.has(forbidden),
        false,
        `a music graph must not emit a \`${forbidden}\` node`,
      );
    }
  }
  // The sidechain — the one coupling candidate anybody would name — is a field of an effect (`sidechain`), not a
  // kind and not a stage: the kernel's renderer reads the key within the same block, in its own order of parts.
  // Checked against the real registry rather than asserted in a comment.
  const effectSpecs = createMusicRegistry()
    .list()
    .filter((d) => d.category === "effect")
    .map((d) => (d.defaultInputs!() as { spec: { kind: string } }).spec.kind);
  assert.deepEqual(effectSpecs.sort(), Object.keys(EFFECT_FIELDS).sort());
  assert.equal(effectSpecs.includes("sidechain"), false);
});

test("a looping clip is DATA, not a fold — the repeats are already in the document", () => {
  // The only genuine repetition a `.mus.tsx` has, and the reason the fold refusal is structural rather than
  // arithmetic: `midiClip.evaluate` emits a loop's repeats AS NOTES, so by the time anything reaches a
  // plan the repetition is resolved. A `container` with `maxSteps` would re-run one subgraph per
  // iteration, and the clips sounding at beat 3 are different NODES from the ones at beat 7.
  let g = starter("Looped");
  const clip = clipNodes(g)[0]!;
  g = setClipNotes(g, clip, [{ id: "n", pitch: 60, start: 0, dur: 1, vel: 1 }]);
  const looped = {
    ...g,
    nodes: {
      ...g.nodes,
      [clip]: { ...g.nodes[clip]!, inputs: { ...g.nodes[clip]!.inputs, loop: true, length: 4 } },
    },
  };
  const out = evaluateGraph(looped, createMusicRegistry(), {}).outputs[clip]!.midi as {
    notes: { at: number }[];
  };
  assert.deepEqual(
    out.notes.map((n) => n.at),
    [0, 1, 2, 3],
    "four repeats, as data",
  );
  assert.deepEqual(stagePlan(musicStage({ graph: looped }).graph, {}).loops, []);
});

test("a live-linked sub-project is a CONTAINER and never a fold", () => {
  const inner = starter("Bumper");
  const host = starter("Host");
  const { graph, report } = musicStage({
    graph: host,
    nested: { some_instance: { graph: inner } },
  });
  assert.deepEqual(report.containers, [`${MUSIC_NODES.nested}_0`]);
  const container = graph.nodes[`${MUSIC_NODES.nested}_0`]!;
  assert.equal(container.type, "container");

  // A one-pass boundary. `maxSteps` is what makes a container temporal, and this one has none — so the
  // compiled plan records NO loop, which is the concrete form of "a song is not a fold".
  assert.equal((literals(container) as { maxSteps?: number }).maxSteps, undefined);
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.deepEqual(plan.loops, []);

  // The sub-project's nodes are NOT in the document's flat map — that is what makes it a boundary — and
  // its members are namespaced by the container, because two songs may hold the same node id.
  assert.equal(graph.nodes[`${MUSIC_NODES.nested}_0_outlet`], undefined);
  const ids = plan.outputs.find((o) => o.id === MUSIC_NODES.transport)!.members.map((m) => m.id);
  assert.ok(
    ids.some((i) => i.startsWith(`${MUSIC_NODES.nested}_0/clip:`)),
    "the linked clips reach the parent's tap",
  );
  assert.ok(
    ids.some((i) => i.startsWith("clip:")),
    "…and the host's own members are untouched",
  );
  // Both songs' starter clips are on the wire, and none was lost to a de-dup.
  assert.equal(ids.filter((i) => i.includes("clip:")).length, 4);
});

test("a live link nobody supplied is REPORTED, never given invented contents", () => {
  let g = starter("Linked");
  g = addNode(g, { id: "link", type: MUSIC_NODE.instance, inputs: { name: "Other" } });
  const supplied = musicStage({ graph: g, nested: { link: { graph: starter("Other") } } });
  assert.deepEqual(supplied.report.unlinked, []);
  assert.equal(supplied.report.containers.length, 1);

  const missing = musicStage({ graph: g });
  assert.deepEqual(missing.report.unlinked, ["link"]);
  assert.deepEqual(missing.report.containers, [], "no contents were invented for it");
});

test("a clip sounding past the song's stated bound is REPORTED, never silently clipped", () => {
  // `master.bars` IS the song's render bound, so it is what the extent uses. A clip placed past it is a
  // real state — the document says two different things about its own length — and the honest answer is
  // to carry both numbers and name the clips responsible.
  let g = starter("Overrun");
  const strip = listTracks(g)[0]!;
  const added = addClip(g, strip.trackId, { start: 100, length: 4, name: "late" });
  g = added.graph;
  g = setClipNotes(g, added.clipId, [{ id: "n", pitch: 60, start: 0, dur: 1, vel: 1 }]);
  const { report } = musicStage({ graph: g });
  assert.equal(masterParams(g).bars * 4, SONG_BEATS);
  assert.deepEqual(report.beyondBound, [`clip:${added.clipId}`]);
  assert.equal(
    report.beats,
    SONG_BEATS,
    "the bound is what the document states, not what its clips imply",
  );
  assert.ok(
    report.samples > CLIP_SAMPLES * 2,
    "…and the late clip still costs what producing it would cost",
  );

  // MUST-FAIL CONTROL: an ordinary song reports nothing beyond its bound.
  assert.deepEqual(musicStage(song()).report.beyondBound, []);
});

test("every rung a song uses is on the media ladder, and none of it is comparable to anything else", () => {
  const { bundle } = musicStage(song({ request: MUSIC_MODE.mixdown }));
  const levels = [
    ...new Set(bundle.members.flatMap((m) => m.representations.map((r) => r.level))),
  ].sort();
  assert.deepEqual(levels, ["composition", "frame", "sequence", "shot"]);
  for (const a of levels) {
    assert.equal(ladderNameOf(a), "media");
    for (const b of levels) assert.ok(sameLadder(a, b), `${a} and ${b} must be comparable`);
    // The refusal: a PCM buffer is not a coarse description of matter, and never becomes one.
    assert.equal(sameLadder(a, "organ"), false);
    assert.equal(sameLadder(a, "device"), false);
    assert.equal(sameLadder(a, "firm"), false);
  }
});

// ── The media→clip split, on the music side ──────────────────────────────────────────────────────────

test("a file quoted TWICE is ONE work with TWO placements — the point of the media→clip split", () => {
  let g = starter("Twice");
  const src = addAudioSource(g, {
    name: "hit.wav",
    url: "https://media.example/hit.wav",
    durationSeconds: 1,
  });
  g = src.graph;
  const a = sampleTrack(g, {
    name: "A",
    url: "https://media.example/hit.wav",
    start: 0,
    length: 4,
  });
  g = attachSampleMedia(a.graph, a.sampleId, src.sourceId);
  const b = sampleTrack(g, {
    name: "B",
    url: "https://media.example/hit.wav",
    start: 8,
    length: 4,
  });
  g = attachSampleMedia(b.graph, b.sampleId, src.sourceId);

  const { bundle } = musicStage({ graph: g });
  assert.equal(bundle.members.filter((m) => m.layer === MUSIC_LAYERS.source).length, 1, "one work");
  const placements = bundle.members.filter(
    (m) =>
      m.id.startsWith("clip:") &&
      (m.representations[1]!.params as { content: string }).content === "audio",
  );
  assert.equal(placements.length, 2, "…two placements");
  assert.deepEqual(
    placements.map((m) => (m.representations[1]!.params as { start: number }).start),
    [0, 8],
  );
  assert.deepEqual(
    new Set(placements.map((m) => m.representations[0]!.asset)),
    new Set(["https://media.example/hit.wav"]),
  );

  // Deleting ONE strip must not take the shared work with it, and deleting the last one must.
  const afterOne = removeTrack(g, a.trackId);
  assert.ok(afterOne.nodes[src.sourceId], "a work still quoted survives");
  assert.equal(
    removeTrack(afterOne, b.trackId).nodes[src.sourceId],
    undefined,
    "…and its last quote takes it",
  );
});

test("a clip that both BINDS a source and names its own url is refused, loudly", () => {
  // Two sources for one clip is a document that can disagree with itself. `attachSampleMedia` clears the
  // url in the same edit; forcing both together is an evaluation error, not a silent precedence rule.
  let g = starter("Conflict");
  const src = addAudioSource(g, { name: "a.wav", url: "https://media.example/a.wav" });
  g = src.graph;
  const clip = sampleTrack(g, { name: "Clip", url: "https://media.example/b.wav" });
  g = clip.graph;
  // Bind the media WITHOUT clearing the url — the state `attachSampleMedia` refuses to leave behind.
  const forced: OpGraph = {
    ...g,
    nodes: {
      ...g.nodes,
      [clip.sampleId]: {
        ...g.nodes[clip.sampleId]!,
        inputs: { ...g.nodes[clip.sampleId]!.inputs, media: { wire: { node: src.sourceId, port: "media" } } },
      },
    },
  };
  const errors = evaluateGraph(forced, createMusicRegistry(), {}).errors;
  assert.match(errors[clip.sampleId] ?? "", /quotes exactly one work/);

  // MUST-FAIL CONTROL: cleared through the helper, the same wiring evaluates cleanly and the clip plays
  // the bound work.
  const fixed = attachSampleMedia(g, clip.sampleId, src.sourceId);
  const out = evaluateGraph(fixed, createMusicRegistry(), {});
  assert.equal(out.errors[clip.sampleId], undefined);
  assert.equal(
    (out.outputs[clip.sampleId]!.audio as { url: string }).url,
    "https://media.example/a.wav",
  );
});
