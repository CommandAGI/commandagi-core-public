/**
 * Tests for the document's unit.
 *
 * The load-bearing one is the LAST: a NTSC timeline whose clips are adjacent in the document must be
 * adjacent in the plan. Under the old `Math.round(s * 1000)` they were not, and the failure was
 * invisible — a sub-millisecond seam that the gap-filler rendered as a real gap. The test asserts the
 * property (adjacency survives) rather than any particular millisecond value, and computes its expected
 * boundaries from SMPTE's 30000/1001 rather than from this code.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  msToTicks,
  projectAudioTimebase,
  projectTimebase,
  rationalizeFps,
  secondsToTicks,
  ticksToMs,
  ticksToSeconds,
  snapSeconds,
  snapClipTimes,
} from "./timebase";
import { editClipNode, graphTimebase, projectToGraph } from "./graph";
import { buildRenderPlan } from "./render-plan";
import { createProject, createTrack } from "./project";
import { DEFAULT_COLOR, DEFAULT_TRANSFORM, NO_TRANSITION, type Clip, type Project } from "./types";

test("an integer rate is itself over one; NTSC rates get their exact SMPTE ratio", () => {
  assert.deepEqual(rationalizeFps(30), { num: 30, den: 1 });
  assert.deepEqual(rationalizeFps(24), { num: 24, den: 1 });
  // Anchored to SMPTE, not to our output: 29.97 IS 30000/1001.
  assert.deepEqual(rationalizeFps(29.97), { num: 30_000, den: 1001 });
  assert.deepEqual(rationalizeFps(23.976), { num: 24_000, den: 1001 });
  assert.deepEqual(rationalizeFps(59.94), { num: 60_000, den: 1001 });
  // The same rate written with more digits is the same rate — a stored 29.976 must not become an error.
  assert.deepEqual(rationalizeFps(29.976), { num: 30_000, den: 1001 });
  // …and the tolerance can never swallow one standard rate into a neighbouring one.
  assert.deepEqual(rationalizeFps(24), { num: 24, den: 1 });
  assert.deepEqual(rationalizeFps(60), { num: 60, den: 1 });
});

test("a rate with no exact rational form is REFUSED, not given an invented denominator", () => {
  assert.throws(() => rationalizeFps(31.4), /no exact rational form/);
  assert.throws(() => rationalizeFps(0), /not a frame rate/);
  assert.throws(() => rationalizeFps(-30), /not a frame rate/);
  assert.throws(() => rationalizeFps(NaN), /not a frame rate/);
});

test("a tick is a frame, and a second is exactly the rate's worth of them", () => {
  const tb30 = projectTimebase({ fps: 30 });
  assert.equal(secondsToTicks(1, tb30, "exact"), 30);
  assert.equal(ticksToSeconds(30, tb30), 1);
  // NTSC: 30000 frames is exactly 1001 seconds — the closed form, from the standard.
  const ntsc = projectTimebase({ fps: 29.97 });
  assert.equal(secondsToTicks(1001, ntsc, "exact"), 30_000);
  assert.equal(ticksToMs(30_000, ntsc, "exact"), 1_001_000);
});

test("audio counts in samples, so a sample index cannot drift", () => {
  const tb = projectAudioTimebase({ sampleRate: 48_000 });
  assert.equal(ticksToMs(48, tb, "exact"), 1, "48 samples at 48 kHz is exactly one millisecond");
  assert.equal(msToTicks(1, tb, "exact"), 48);
  assert.throws(() => projectAudioTimebase({ sampleRate: 0 }), /not a sample rate/);
});

/** Build a two-clip NTSC timeline whose clips are exactly adjacent in the document. */
function ntscTimeline(): Project {
  const project = createProject("NTSC");
  project.settings.fps = 29.97;
  const v1 = project.tracks.find((t) => t.kind === "video") ?? createTrack("video", "V1");
  if (!project.tracks.includes(v1)) project.tracks.push(v1);
  const FRAME = 1001 / 30_000; // seconds per frame, from SMPTE
  const mk = (id: string, startFrames: number, lenFrames: number): Clip => ({
    id,
    trackId: v1.id,
    kind: "video",
    assetId: `asset-${id}`,
    name: id,
    start: startFrames * FRAME,
    duration: lenFrames * FRAME,
    inPoint: 0,
    speed: 1,
    opacity: 1,
    volume: 1,
    transform: { ...DEFAULT_TRANSFORM },
    color: { ...DEFAULT_COLOR },
    effects: [],
    transitionIn: { ...NO_TRANSITION },
    trackers: [],
  });
  // Clip A occupies frames [1,2); clip B begins exactly at frame 2. No gap exists in the document.
  //
  // These frames are where per-clip rounding breaks: `Math.round` on 1 frame (33.3667 ms) gives 33, so
  // A's end would land at 33 + 33 = 66 while B's start lands at round(66.733) = 67. One
  // millisecond of black between two clips the document says are touching. Frame 0 would have hidden
  // it — a clip starting at zero rounds its start and its length identically, so the seam never opens.
  v1.clips = [mk("a", 1, 1), mk("b", 2, 1)];
  return project;
}

test("ADJACENT CLIPS STAY ADJACENT AT 29.97 — no sub-millisecond seam becomes a rendered gap", () => {
  const plan = buildRenderPlan(ntscTimeline());
  const segs = plan.segments.filter((s) => s.kind !== "gap");
  assert.equal(segs.length, 2, "both clips must be present");
  const [a, b] = segs;
  // The property, not a magic number: where A ends is where B begins.
  assert.equal(
    a!.outStartMs + a!.durMs,
    b!.outStartMs,
    "the seam between two touching clips must close",
  );
  // And there must be no gap segment BETWEEN them — the failure mode the seam produced.
  const between = plan.segments.filter(
    (s) => s.kind === "gap" && s.outStartMs >= a!.outStartMs && s.outStartMs < b!.outStartMs,
  );
  assert.deepEqual(between, [], "a rounding artefact must not surface as a rendered black gap");
  // Independently derived boundary: 2 frames at 30000/1001 is 2·1001/30 = 66.733 ms, floored to 66.
  assert.equal(b!.outStartMs, Math.floor((2 * 1001) / 30));
});

test("the plan reports the DOCUMENT's frame rate, because there is no override to report instead", () => {
  const project = ntscTimeline();
  const plan = buildRenderPlan(project, { width: 640, height: 360 });
  assert.equal(plan.fps, 29.97, "resolution is a render option; the rate is the document's");
  assert.equal(plan.width, 640);
});

test("a project whose rate has no exact form fails at build, naming the rate", () => {
  const project = ntscTimeline();
  project.settings.fps = 31.4;
  assert.throws(() => buildRenderPlan(project), /no exact rational form/);
});

// ─── Snap on write: the document stays on its own grid ───────────────────────

test("snapping is IDEMPOTENT — a value already on the grid survives untouched", () => {
  const tb = projectTimebase({ fps: 29.97 });
  const onGrid = ticksToSeconds(7, tb);
  assert.equal(snapSeconds(onGrid, tb), onGrid);
  assert.equal(
    snapSeconds(snapSeconds(onGrid, tb), tb),
    onGrid,
    "and re-snapping cannot move it either",
  );
});

test("SNAP ON WRITE stops a nudged clip from drifting off the grid (MUST-FAIL CONTROL)", () => {
  // A thousand sub-frame nudges — a plausible afternoon of trimming. Snapped, the clip is exactly on a
  // frame at the end. Unsnapped, the same edits accumulate into a visible offset.
  const tb = projectTimebase({ fps: 30 });
  const NUDGE = 1 / 30 + 1e-4; // "one frame" as a UI would compute it, with float error
  let snapped = 0;
  let raw = 0;
  for (let i = 0; i < 1_000; i++) {
    snapped = snapSeconds(snapped + NUDGE, tb);
    raw += NUDGE;
  }
  // Ground truth: 1000 frames at 30 fps is exactly 1000/30 s.
  assert.equal(snapped, 1_000 / 30);
  assert.notEqual(
    raw,
    1_000 / 30,
    "the unsnapped path is supposed to drift — else this control is inert",
  );
  // The drift is a tenth of a second: three whole frames of it.
  assert.ok(
    Math.abs(raw - snapped) > 2 / 30,
    `expected >2 frames of drift, got ${Math.abs(raw - snapped) * 30} frames`,
  );
});

test("snapping a clip preserves adjacency, because it snaps ENDPOINTS", () => {
  const tb = projectTimebase({ fps: 29.97 });
  const FRAME = 1001 / 30_000;
  const a = { start: 5 * FRAME + 1e-5, duration: 3 * FRAME - 1e-5, inPoint: 0 };
  const b = { start: 8 * FRAME - 1e-5, duration: 2 * FRAME, inPoint: 0 };
  const sa = snapClipTimes(a, tb);
  const sb = snapClipTimes(b, tb);
  assert.equal(
    sa.start + sa.duration,
    sb.start,
    "two clips authored to touch must still touch after snapping",
  );
});

test("a graph write snaps the clip; a graph with no declared rate leaves it alone", () => {
  const project = ntscTimeline();
  const { graph } = { graph: projectToGraph(project) };
  assert.ok(graphTimebase(graph), "a real project declares its rate");
  const clipId = project.tracks.find((t) => t.kind === "video")!.clips[0]!.id;
  const nudged = editClipNode(graph, clipId, (c) => {
    c.start = c.start + 1e-5; // a sub-frame drag
  });
  const written = (nudged.nodes[clipId]!.inputs as { start: number }).start;
  const tb = projectTimebase(project.settings);
  assert.equal(written, snapSeconds(written, tb), "what landed in the document is on the grid");
  // A graph with no composite has no declared rate, so there is nothing to snap to and nothing is invented.
  assert.equal(graphTimebase({ id: "x", nodes: {} }), null);
});

test("THE SAVE PATH SNAPS TOO — projectToGraph is a write, and a guard with a bypass is not a guard", () => {
  // A project becomes its graph through `projectToGraph`, so a Project mutated outside the
  // graph-native edit helpers (by the store, or imported) reached disk exactly as handed over. Values
  // that took that bypass were indistinguishable from ones that did not.
  const project = ntscTimeline();
  const v1 = project.tracks.find((t) => t.kind === "video")!;
  const FRAME = 1001 / 30_000;
  v1.clips[0]!.start = 3 * FRAME + 0.004; // a fifth of a frame off, as a raw store mutation would leave it
  const graph = projectToGraph(project, {});
  const written = (graph.nodes[v1.clips[0]!.id]!.inputs as { start: number }).start;
  const tb = projectTimebase(project.settings);
  assert.equal(written, snapSeconds(written, tb), "what reaches the package is on the grid");
  assert.equal(written, ticksToSeconds(3, tb), "and it is the frame the author meant");
});
