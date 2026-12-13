// A TIMELINE AS A STAGE GRAPH, over a real `Project` and the real render engine.
//
// These assert the claims the bridge makes, not that it runs: that a clip is ONE thing with a placement
// and a sampled description of itself; that the schedule it carries is `buildRenderPlan`'s own output;
// that time enters as EXTENT and the extent is derived in the document; that the two gates are two
// different mechanisms (one decides what RUNS, one decides what is PRODUCED); that a nested composition is
// the substrate's container and never a fold; and — the refusal that matters most — that a media plan has
// no solver stages, because nothing here is integrated.

import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluateGraph } from "@commandagi/document/graph";
import {
  STAGE_REGISTRY,
  indexOfScale,
  ladderNameOf,
  sameLadder,
  stagePlan,
  type StageSignal,
} from "@commandagi/document/stage";
import { createProject, createTextClip, createTrack } from "./project";
import type { Clip, MediaAsset, Project, Track } from "./types";
import { DEFAULT_COLOR, DEFAULT_TRANSFORM, NO_TRANSITION } from "./types";
import {
  VIDEO_LAYERS,
  VIDEO_MODE,
  VIDEO_NODES,
  VIDEO_SIGNALS,
  videoBundle,
  videoStage,
  type VideoComposition,
} from "./stage-graph";

// ── The fixture: two 2-second shots on the base video track, from one 1080p master ───────────────────

function asset(id: string, over: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id,
    kind: "video",
    name: `${id}.mp4`,
    url: `https://media.example/${id}.mp4`,
    duration: 10,
    width: 1920,
    height: 1080,
    hasAudio: true,
    ...over,
  };
}

function clip(
  id: string,
  trackId: string,
  assetId: string | undefined,
  start: number,
  duration: number,
): Clip {
  return {
    id,
    trackId,
    kind: "video",
    ...(assetId ? { assetId } : {}),
    name: id,
    start,
    duration,
    inPoint: 0,
    speed: 1,
    opacity: 1,
    volume: 1,
    blendMode: "normal",
    transform: { ...DEFAULT_TRANSFORM },
    color: { ...DEFAULT_COLOR },
    effects: [],
    transitionIn: { ...NO_TRANSITION },
    trackers: [],
  };
}

/** The base video track is the BOTTOM-most one with clips — `createProject` makes V2, V1, A1, A2. */
function baseTrack(project: Project): Track {
  return project.tracks.find((t) => t.name === "V1")!;
}

function fixture(over: Partial<VideoComposition> = {}): VideoComposition {
  const project = createProject("Divider Cut");
  const v1 = baseTrack(project);
  v1.clips = [
    clip("clip_a", v1.id, "asset_master", 0, 2),
    clip("clip_b", v1.id, "asset_master", 2, 2),
  ];
  return { project, assets: { asset_master: asset("asset_master") }, ...over };
}

/** 1920×1080 × 60 frames — what one two-second shot costs a render at the composition's own rate. */
const SHOT_SAMPLES = 1920 * 1080 * 60;

// ── What the document actually carries ───────────────────────────────────────────────────────────────

test("a clip is ONE thing with TWO descriptions of itself, and the sampled one is DEFERRED", () => {
  const bundle = videoBundle(fixture());
  const a = bundle.members.find((m) => m.id === "clip:clip_a");
  assert.ok(a, "the clip is not on the wire");
  assert.equal(a!.layer, VIDEO_LAYERS.clip);
  assert.deepEqual(
    a!.representations.map((r) => `${r.level}·${r.kind}`),
    ["frame·raster", "shot·state"],
    "the sampled description is declared first so an unrouted bundle reports what producing it costs",
  );

  // The samples: a DECLARED ref, unresolved. Nothing decodes a master because a document mentioned one.
  const raster = a!.representations.find((r) => r.kind === "raster")!;
  assert.equal(raster.asset, "https://media.example/asset_master.mp4");
  assert.equal(raster.feature, undefined, "a deferred description is declared, never staged");
  assert.equal(raster.cost, SHOT_SAMPLES);
  assert.deepEqual(raster.params, {
    lattice: "pixels",
    width: 1920,
    height: 1080,
    frames: 60,
    fps: 30,
    srcInMs: 0,
    srcOutMs: 2000,
  });

  // The placement carries the RENDER ENGINE's own segment for this clip — the same one both renderers
  // agree on — rather than a schedule this module re-derived.
  const state = a!.representations.find((r) => r.kind === "state")!;
  const segment = (
    state.params as { segment: { outStartMs: number; durMs: number; srcOutMs: number } }
  ).segment;
  assert.equal(segment.outStartMs, 0);
  assert.equal(segment.durMs, 2000);
  assert.equal(segment.srcOutMs, 2000);
  const second = bundle.members.find((m) => m.id === "clip:clip_b")!;
  const seg2 = (second.representations[1]!.params as { segment: { outStartMs: number } }).segment;
  assert.equal(seg2.outStartMs, 2000, "the engine's own placement, not a recomputed one");

  // A track is a member at a COARSER rung, and it has no samples of its own — its gain and mute govern.
  const track = bundle.members.find((m) => m.layer === VIDEO_LAYERS.track && m.name === "V1")!;
  assert.deepEqual(
    track.representations.map((r) => `${r.level}·${r.kind}`),
    ["sequence·state"],
  );

  // …and neither does a SOURCE. The imported file is a work this document quotes; the pixels a render has
  // to produce are the ones its shots ask for. Giving the file its own `frame` rung would put the same
  // bytes on the wire twice and let a budget demote them independently of the clip that quotes them.
  const source = bundle.members.find((m) => m.layer === VIDEO_LAYERS.source)!;
  assert.deepEqual(
    source.representations.map((r) => `${r.level}·${r.kind}`),
    ["composition·state"],
  );
  assert.equal(source.representations[0]!.asset, undefined, "the deferred ref belongs to the shot");
  assert.equal((source.representations[0]!.params as { url: string }).url, raster.asset);
  assert.ok(indexOfScale("sequence") < indexOfScale("shot"));
  assert.ok(indexOfScale("shot") < indexOfScale("frame"));
});

test("media nobody loaded gets NO sampled description, and the absence is REPORTED", () => {
  // The control on the whole deferred story: a clip naming an asset the caller never passed must not be
  // handed an invented resolution, and it must not silently look like a clip that simply has no pixels.
  const { report, bundle } = videoStage(fixture({ assets: {} }));
  const a = bundle.members.find((m) => m.id === "clip:clip_a")!;
  assert.deepEqual(
    a.representations.map((r) => `${r.level}·${r.kind}`),
    ["shot·state"],
  );
  assert.deepEqual(report.unsampled.sort(), ["clip:clip_a", "clip:clip_b"]);
  assert.deepEqual(report.deferred, []);
  assert.equal(report.samples, 2, "two placements at cost 1 — a document with nothing to decode");

  // A text clip has no media by construction, and is unsampled for the same honest reason.
  const withText = fixture();
  const v1 = baseTrack(withText.project);
  v1.clips = [...v1.clips, createTextClip(v1.id, 4, 3)];
  const text = videoStage(withText);
  assert.ok(text.report.unsampled.some((id) => id.startsWith("clip:clip_")));
  assert.ok(
    text.report.unsupported.includes("textClip"),
    "the engine's own honest limit is carried through",
  );
});

// ── Time as extent, and the two gates ────────────────────────────────────────────────────────────────

/** The value a graph-scope `code` node published, read straight off its `value` port. */
function signalOf(graph: Parameters<typeof stagePlan>[0], nodeId: string): Record<string, number> {
  const out = evaluateGraph(graph, STAGE_REGISTRY, {}).outputs[nodeId]?.value as
    | StageSignal
    | undefined;
  assert.ok(out, `${nodeId} published nothing`);
  return out!.value as unknown as Record<string, number>;
}

test("time is EXTENT, derived in the document — and the report is the same arithmetic", () => {
  // The load-bearing claim about time here. A timeline is not a fold: what reaches the graph is how many
  // instants a render must produce and what producing them costs, computed by a node a reader can open.
  const { graph, report } = videoStage(fixture());
  const extent = signalOf(graph, VIDEO_NODES.extent);
  assert.equal(extent.frames, 120, "four seconds at 30 fps");
  assert.equal(extent.samples, SHOT_SAMPLES * 2);
  // Two derivations, and this is the test that makes them unable to drift apart.
  assert.equal(report.frames, extent.frames);
  assert.equal(report.samples, extent.samples);

  // Change ONE number in the document and the derived extent follows it — that is what "in the document"
  // buys, and it is why the arithmetic is not a constant this module handed over.
  const faster = fixture();
  faster.project.settings.fps = 60;
  const doubled = signalOf(videoStage(faster).graph, VIDEO_NODES.extent);
  assert.equal(doubled.frames, 240);
  assert.equal(doubled.samples, SHOT_SAMPLES * 4);
});

test("GATE ONE decides what RUNS: the mode is an ASK, and the branch it passes over is switched off", () => {
  // Which description a consumer needs is not a cost question — a timeline UI wants the schedule and an
  // exporter wants the samples. The default is the timeline, because an open document is a schedule.
  const { graph, report } = videoStage(fixture());
  assert.equal(report.request, VIDEO_MODE.timeline);
  assert.equal(report.mode, VIDEO_MODE.timeline);
  assert.equal(report.sampleBudget, undefined, "no ceiling is stated, so none is invented");

  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  const decision = plan.routing.find((r) => r.node === VIDEO_NODES.pick);
  assert.ok(decision, "the mode decision must reach the plan, not merely be obeyed");
  assert.equal(decision!.picked, VIDEO_MODE.timeline);
  assert.deepEqual(decision!.off, [VIDEO_NODES.render], "the routing it did not take does not run");
  assert.deepEqual(
    decision!.cases.map((c) => [c.when, c.matched]),
    [
      [VIDEO_MODE.timeline, true],
      [VIDEO_MODE.render, false],
    ],
  );
  const viewport = plan.outputs.find((o) => o.id === VIDEO_NODES.viewport)!;
  assert.ok(
    viewport.members
      .filter((m) => m.id.startsWith("clip:"))
      .every((m) => m.representation.level === "shot"),
    "a timeline is the schedule; nothing was routed to samples",
  );

  // Ask for the other description and the SAME graph shape takes the other branch. Nothing moved but the ask.
  const asked = videoStage(fixture({ request: VIDEO_MODE.render }));
  const rendered = stagePlan(asked.graph, {});
  assert.equal(asked.report.mode, VIDEO_MODE.render);
  assert.equal(
    rendered.routing.find((r) => r.node === VIDEO_NODES.pick)!.picked,
    VIDEO_MODE.render,
  );
  assert.deepEqual(
    rendered.outputs
      .find((o) => o.id === VIDEO_NODES.viewport)!
      .members.filter((m) => m.id.startsWith("clip:"))
      .map((m) => m.representation.level),
    ["frame", "frame"],
    "with no budget stated there is no ceiling, so every shot routes to its samples",
  );
});

test("a RENDER of a document in which nothing can be sampled is refused, visibly", () => {
  // The one thing about the ask that the DOCUMENT rather than the caller can settle, and the reason the
  // extent node is load-bearing rather than decorative. This is not a cost fallback dressed up: a render
  // of nothing is not a cheaper render, and calling it one would put an export tap's name on an empty
  // claim. The refusal is visible — the chooser's decision and the case that made it are in the plan.
  const { graph, report } = videoStage(fixture({ assets: {}, request: VIDEO_MODE.render }));
  assert.equal(report.request, VIDEO_MODE.render);
  assert.equal(report.mode, VIDEO_MODE.timeline);
  assert.equal(report.sampled, 0);
  const decision = stagePlan(graph, {}).routing.find((r) => r.node === VIDEO_NODES.pick)!;
  assert.equal(decision.picked, VIDEO_MODE.timeline);
  assert.equal(signalOf(graph, VIDEO_NODES.extent).sampled, 0);

  // MUST-FAIL CONTROL: the same ask, with the media loaded, is honoured. If this stopped passing, the
  // check above would have quietly become "never render".
  const loaded = videoStage(fixture({ request: VIDEO_MODE.render }));
  assert.equal(loaded.report.mode, VIDEO_MODE.render);
  assert.equal(loaded.report.sampled, 2);
});

test("GATE TWO decides what is PRODUCED: a per-member budget is what a proxy actually is", () => {
  // A DIFFERENT question from gate one, and the two disagree here: the render was asked for and granted,
  // and inside it the stated ceiling still demotes what does not fit. Room for one shot and not two — the
  // first is sampled, the second falls back to its placement, per member, reported.
  const { graph } = videoStage(
    fixture({ request: VIDEO_MODE.render, sampleBudget: SHOT_SAMPLES * 1.5 }),
  );
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.equal(plan.routing.find((r) => r.node === VIDEO_NODES.pick)!.picked, VIDEO_MODE.render);
  const shots = plan.outputs
    .find((o) => o.id === VIDEO_NODES.viewport)!
    .members.filter((m) => m.id.startsWith("clip:"));
  assert.deepEqual(
    shots.map((m) => `${m.id}·${m.representation.level}`),
    ["clip:clip_a·frame", "clip:clip_b·shot"],
  );

  // MUST-FAIL CONTROL: lift the ceiling and the same graph samples both. The demotion above was the
  // budget's doing and not a member that never had a sampled description.
  const roomy = stagePlan(videoStage(fixture({ request: VIDEO_MODE.render })).graph, {});
  assert.deepEqual(
    roomy.outputs
      .find((o) => o.id === VIDEO_NODES.viewport)!
      .members.filter((m) => m.id.startsWith("clip:"))
      .map((m) => m.representation.level),
    ["frame", "frame"],
  );
});

// ── The refusals ─────────────────────────────────────────────────────────────────────────────────────

test("a media plan has ZERO solver stages and ZERO couplings — the honest state, not a gap", () => {
  // A `solver` stage names a dynamics family the runtime STEPS, carrying state between steps. A render is
  // a pure function of the document. Declaring a `render` family would put a permanently unrunnable stage
  // in every media plan whose only effect is to mislabel evaluation as integration.
  for (const request of [VIDEO_MODE.timeline, VIDEO_MODE.render]) {
    const { graph } = videoStage(fixture({ request }));
    const plan = stagePlan(graph, {});
    assert.deepEqual(plan.stages, [], "a timeline integrates nothing");
    assert.deepEqual(plan.couplings, [], "there are no stages, so there is nothing to couple");
    assert.deepEqual(plan.loops, [], "and nothing folds");
    const types = new Set(Object.values(graph.nodes).map((n) => n.type));
    for (const forbidden of ["solver", "couple", "source"]) {
      assert.equal(
        types.has(forbidden),
        false,
        `a media graph must not emit a \`${forbidden}\` node`,
      );
    }
  }
});

test("a nested composition is a CONTAINER and never a fold", () => {
  const inner = createProject("Bumper");
  const t = createTrack("video", "V1");
  t.clips = [clip("bump_a", t.id, "asset_bump", 0, 1)];
  inner.tracks = [t];

  const host = fixture({
    nested: {
      clip_a: { project: inner, assets: { asset_bump: asset("asset_bump", { duration: 1 }) } },
    },
  });
  const { graph, report } = videoStage(host);
  assert.deepEqual(report.containers, [`${VIDEO_NODES.nested}_0`]);
  const container = graph.nodes[`${VIDEO_NODES.nested}_0`]!;
  assert.equal(container.type, "container");

  // A one-pass boundary. `maxSteps` is what makes a container temporal, and this one has none — so the
  // compiled plan records NO loop, which is the concrete form of "a timeline is not a fold".
  assert.equal((container.inputs as { maxSteps?: number }).maxSteps, undefined);
  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), []);
  assert.deepEqual(plan.loops, []);

  // The nested composition's nodes are NOT in the document's flat map — that is what makes it a boundary —
  // and its members are namespaced by the container, because two compositions may hold the same clip id.
  assert.equal(graph.nodes[`${VIDEO_NODES.nested}_0_outlet`], undefined);
  const ids = plan.outputs.find((o) => o.id === VIDEO_NODES.viewport)!.members.map((m) => m.id);
  assert.ok(
    ids.includes(`${VIDEO_NODES.nested}_0/clip:bump_a`),
    "the nested clip reaches the parent's tap",
  );
  assert.ok(ids.includes("clip:clip_a"), "…and the host's own members are untouched");
});

test("every rung a video uses is on the media ladder, and none of it is comparable to anything else", () => {
  const { bundle } = videoStage(fixture({ request: VIDEO_MODE.render }));
  const levels = [
    ...new Set(bundle.members.flatMap((m) => m.representations.map((r) => r.level))),
  ].sort();
  assert.deepEqual(levels, ["composition", "frame", "sequence", "shot"]);
  for (const a of levels) {
    assert.equal(ladderNameOf(a), "media");
    for (const b of levels) assert.ok(sameLadder(a, b), `${a} and ${b} must be comparable`);
    // The refusal: a frame is not a coarse description of matter, and never becomes one.
    assert.equal(sameLadder(a, "organ"), false);
    assert.equal(sameLadder(a, "device"), false);
    assert.equal(sameLadder(a, "firm"), false);
  }
});
