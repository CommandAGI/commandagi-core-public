// TWO ARTBOARDS OF ONE VIDEO, DRAWN — the frames the program monitor and the export draw (both through `buildScene`
// over the video as the chosen artboard shows it, `applyArtboard`), placed by the compositor's own math (`clipCorners`,
// which the gizmo shares). A title reframed on a 9:16 artboard lands elsewhere there and nowhere else; an effect's
// amount and the media file follow the artboard; an edit made on an artboard leaves the video's own frame as it was.
// A keyframed override draws its own keys there; a renamed artboard draws as before; a nested composition draws the
// artboard of the other video it names.
//
// Run:  cd packages/applets/video && node --import tsx --test src/artboards.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { applyArtboard } from "./artboards";
import { evaluateVideoGraph, graphToProject, precompClipMap, resolvePrecompFrame } from "./graph";
import { buildScene, type SceneProvider } from "./ui/engine/sceneBuilder";
import { clipCorners } from "./ui/core/clipGeometry";
import { createEditorStore } from "./ui/state/store";
import { writeBackVideo } from "./code-source";
import { formFields } from "@commandagi/appkit-ui/operations";
import { renderPick, videoOperation } from "./operations";
import { followArtboardRename } from "./ui/core/instances";
import type { MediaAsset, Project } from "./types";

const CUT = `export default () => (
  <video name="Cut" width={640} height={360} fps={30}>
    <track name="V1">
      <title text="Hello" start={0} duration={2} fontSize={48}>
        <override artboard="Vertical" y={200} fontSize={64} />
      </title>
    </track>
    <track name="V2">
      <clip src="media/wide.png" start={0} duration={2}>
        <effect type="vignette" amount={0.3}>
          <override artboard="Vertical" amount={0.6} />
        </effect>
        <override artboard="Vertical" src="media/tall.png" />
      </clip>
    </track>
    <artboard name="Vertical" width={360} height={640} />
  </video>
);`;

const opened = () => {
  const graph = runCodeSource({ path: "Cut.vid.tsx", source: CUT, inputs: {} }).graph;
  const { project, assets } = graphToProject(graph);
  return { graph, project, assets: Object.fromEntries(Object.values(assets).map((a) => [a.id, { ...a, url: `blob:${a.id}`, width: 64, height: 36 } as MediaAsset])) };
};

/** Each layer of the frame at `time`: what it shows (a title's words and size, a picture's file), where its box's centre
 *  lands in the frame, and its effects' amounts. */
function frame(project: Project, assets: Record<string, MediaAsset>, time: number) {
  const { width: fw, height: fh } = project.settings;
  const provider: SceneProvider = {
    visual: (clip, asset) =>
      clip.kind === "text"
        ? { source: { shows: `${clip.text!.text}@${clip.text!.fontSize}` } as unknown as TexImageSource, width: fw, height: fh }
        : { source: { shows: asset!.path } as unknown as TexImageSource, width: asset!.width, height: asset!.height },
  };
  return {
    size: [fw, fh],
    layers: buildScene(project, assets, time, provider).map((l) => {
      const { rect } = clipCorners(l.transform, l.sourceWidth, l.sourceHeight, fw, fh, l.fit === "fill" ? "fill" : l.fit === "stretch" ? "stretch" : "fit");
      return { shows: (l.source as unknown as { shows: string }).shows, centre: [Math.round(rect.cx), Math.round(rect.cy)], amounts: (l.effects ?? []).map((e) => e.params.amount) };
    }),
  };
}

test("two artboards of one video draw two frames: the title placed and sized, the effect and the file each artboard says", () => {
  const { project, assets } = opened();
  const own = frame(applyArtboard(project, null), assets, 1);
  const vertical = frame(applyArtboard(project, "Vertical"), assets, 1);
  assert.deepEqual(own, {
    size: [640, 360],
    layers: [
      { shows: "media/wide.png", centre: [320, 180], amounts: [0.3] },
      { shows: "Hello@48", centre: [320, 180], amounts: [] },
    ],
  });
  assert.deepEqual(vertical, {
    size: [360, 640],
    layers: [
      { shows: "media/tall.png", centre: [180, 320], amounts: [0.6] },
      { shows: "Hello@64", centre: [180, 520], amounts: [] },
    ],
  });
});

test("a title dragged on an artboard moves there only; its timing moves on every artboard", () => {
  const { graph, assets } = opened();
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(graph, assets);
  const title = () => store.getState().project.tracks[0]!.clips[0]!;
  store.getState().setActiveArtboard("Vertical");
  // The monitor's drag: live steps from the artboard's place, then the clip moved along the timeline.
  store.getState().snapshotHistory();
  store.getState().liveSetTransform(title().id, { x: -40, y: 260 });
  store.getState().moveClip(title().id, title().trackId, 0.5);
  const own = graphToProject(store.getState().graph).project;
  assert.deepEqual(frame(applyArtboard(own, "Vertical"), assets, 1).layers[1], { shows: "Hello@64", centre: [140, 580], amounts: [] });
  assert.deepEqual(frame(applyArtboard(own, null), assets, 1).layers[1], { shows: "Hello@48", centre: [320, 180], amounts: [] }, "the video's own frame is as it was");
  assert.equal(own.tracks[0]!.clips[0]!.start, 0.5, "a move along the timeline is the clip's, on every artboard");
  // Back on the video's own frame, an edit changes the clip, and the artboard keeps what it overrides.
  store.getState().setActiveArtboard(null);
  store.getState().setClipTransform(title().id, { x: 100 });
  const after = graphToProject(store.getState().graph).project;
  assert.deepEqual(frame(applyArtboard(after, null), assets, 1).layers[1]!.centre, [420, 180]);
  assert.deepEqual(frame(applyArtboard(after, "Vertical"), assets, 1).layers[1]!.centre, [140, 580]);
});

const KEYED = `export default () => (
  <video name="Keyed" width={640} height={360} fps={30}>
    <track name="V1">
      <title text="Hello" start={0} duration={2} fontSize={48}>
        <keyframe property="transform.y" time={0} value={0} />
        <keyframe property="transform.y" time={2} value={100} />
        <override artboard="Vertical">
          <keyframe property="transform.y" time={0} value={0} />
          <keyframe property="transform.y" time={2} value={400} />
        </override>
      </title>
    </track>
    <artboard name="Vertical" width={360} height={640} />
  </video>
);`;

test("a keyframed override draws its own keys on its artboard; the video's own frame draws the clip's", () => {
  const graph = runCodeSource({ path: "Keyed.vid.tsx", source: KEYED, inputs: {} }).graph;
  const { project } = graphToProject(graph);
  assert.deepEqual(frame(applyArtboard(project, null), {}, 1).layers, [{ shows: "Hello@48", centre: [320, 230], amounts: [] }], "halfway to 100 px down");
  assert.deepEqual(frame(applyArtboard(project, "Vertical"), {}, 1).layers, [{ shows: "Hello@48", centre: [180, 520], amounts: [] }], "halfway to 400 px down");
  // A key made on the artboard is the artboard's: its frame changes, the video's own does not.
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(graph, {});
  store.getState().setActiveArtboard("Vertical");
  const title = store.getState().project.tracks[0]!.clips[0]!;
  store.getState().addKeyframeAt(title.id, "transform.y", 2, 600);
  const own = graphToProject(store.getState().graph).project;
  assert.deepEqual(frame(applyArtboard(own, "Vertical"), {}, 1).layers[0]!.centre, [180, 620]);
  assert.deepEqual(frame(applyArtboard(own, null), {}, 1).layers[0]!.centre, [320, 230]);
});

test("a renamed artboard draws as it did under its old name", () => {
  const { graph, project, assets } = opened();
  const was = frame(applyArtboard(project, "Vertical"), assets, 1);
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(graph, assets);
  assert.equal(store.getState().renameArtboard("Vertical", "Story"), true);
  const renamed = graphToProject(store.getState().graph).project;
  assert.deepEqual(renamed.artboards, [{ name: "Story", width: 360, height: 640 }]);
  assert.deepEqual(frame(applyArtboard(renamed, "Story"), assets, 1), was);
  assert.equal(applyArtboard(renamed, "Vertical"), renamed, "the old name names nothing");
});

test("a nested composition draws the artboard of the other video it names, in the editor and in the graph's plan", () => {
  const inner = runCodeSource({ path: "Cut.vid.tsx", source: CUT, inputs: {} }).graph;
  const outer = runCodeSource({
    path: "Reel.vid.tsx",
    source: `export default () => (<video name="Reel" width={640} height={360}><track name="V1"><composition src="Cut.vid.tsx" start={0} out={2} artboard="Vertical" /></track></video>);`,
    inputs: {},
  }).graph;
  const resolver = { get: () => ({ graph: inner }) };
  const { project } = graphToProject(outer);
  const clip = project.tracks[0]!.clips[0]!;
  const precomp = precompClipMap(outer)[clip.id]!;
  const shown = resolvePrecompFrame(resolver, precomp, clip, 1)!;
  const { assets } = opened();
  assert.deepEqual(frame(shown.project, assets, 1), frame(applyArtboard(opened().project, "Vertical"), assets, 1), "the editor's nested frame is the artboard's");
  const plan = evaluateVideoGraph(outer, { resolver });
  const sub = plan.segments.find((s) => s.kind === "precomp")!.precomp!;
  assert.deepEqual([sub.width, sub.height], [360, 640]);
  assert.equal(sub.segments.find((s) => s.kind !== "gap")?.assetId, "media_tall.png", "the artboard's file");
  const ownFrame = evaluateVideoGraph(runCodeSource({ path: "Reel.vid.tsx", source: `export default () => (<video name="Reel" width={640} height={360}><track name="V1"><composition src="Cut.vid.tsx" start={0} out={2} /></track></video>);`, inputs: {} }).graph, { resolver });
  assert.deepEqual([ownFrame.segments[0]!.precomp!.width, ownFrame.segments[0]!.precomp!.height], [640, 360], "no artboard named: the other video's own frame");
});

// ── An effect's param keys on an artboard, "no keys here", a rename that follows, a composition's artboard ──

const OWN_KEYS = `export default () => (
  <video name="Cut" width={640} height={360} fps={30}>
    <track name="V1">
      <title text="Hello" start={0} duration={2}>
        <effect type="vignette" amount={0.3}>
          <keyframe param="amount" time={0} value={0.1} />
          <keyframe param="amount" time={1} value={0.2} />
        </effect>
        <keyframe property="opacity" time={0} value={0} />
        <keyframe property="opacity" time={1} value={1} />
      </title>
    </track>
    <artboard name="Vertical" width={360} height={640} />
  </video>
);
`;
const declared = (text: string, path = "Cut.vid.tsx") => runCodeSource({ path, source: text, inputs: {} }).graph;
/** `text` after `edit` on it, and the clip (its own values) the edit left. */
function edited(text: string, edit: (s: ReturnType<typeof createEditorStore>, id: string) => void): string {
  const before = declared(text);
  const s = createEditorStore();
  s.getState().adoptGraph(before, { clear: true });
  edit(s, s.getState().project.tracks[0]!.clips[0]!.id);
  const r = writeBackVideo(text, before, s.getState().graph, "Cut");
  if (r.kind !== "ok") throw new Error(JSON.stringify(r));
  return r.text;
}
const shown = (text: string, artboard: string | null) => {
  const c = applyArtboard(graphToProject(declared(text)).project, artboard).tracks[0]!.clips[0]!;
  return Object.fromEntries((c.keyframes ?? []).map((t) => [t.property.replace(/^effect\.[^.]+\./, "effect."), t.keys.map((k) => k.value)]));
};

test("an effect's param keys differ by artboard: a key made on one is its own, the code holds it in the effect's <override>, and the video's own frame keeps its keys", () => {
  const out = edited(OWN_KEYS, (s, id) => {
    s.getState().setActiveArtboard("Vertical");
    const fx = s.getState().project.tracks[0]!.clips[0]!.effects[0]!;
    s.getState().addKeyframeAt(id, `effect.${fx.id}.amount`, 0.5, 0.9);
  });
  assert.match(out, /<override artboard="Vertical">\s*<keyframe param="amount" time=\{0\} value=\{0\.1\} \/>\s*<keyframe param="amount" time=\{0\.5\} value=\{0\.9\}[^>]*\/>\s*<keyframe param="amount" time=\{1\} value=\{0\.2\} \/>\s*<\/override>/);
  assert.deepEqual(shown(out, "Vertical")["effect.amount"], [0.1, 0.9, 0.2], "keys on an artboard start from the clip's keys, and it follows its own");
  assert.deepEqual(shown(out, null)["effect.amount"], [0.1, 0.2], "the video's own frame keeps the clip's keys");
  // The reset of Effect controls takes them off, and the file says what it said.
  const back = edited(out, (s, id) => {
    s.getState().setActiveArtboard("Vertical");
    const fx = s.getState().project.tracks[0]!.clips[0]!.effects[0]!;
    s.getState().resetClipOverride(id, [`keyframes.effect.${fx.id}.amount`]);
  });
  assert.equal(back, OWN_KEYS);
});

test("all keys of a property cleared on an artboard say 'no keys here': the clip's keys do not show there, and a reset gives them back", () => {
  const out = edited(OWN_KEYS, (s, id) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().clearKeyframes(id, "opacity");
    const fx = s.getState().project.tracks[0]!.clips[0]!.effects[0]!;
    s.getState().clearKeyframes(id, `effect.${fx.id}.amount`);
  });
  assert.match(out, /<override artboard="Vertical" noKeys=\{\["opacity"\]\} \/>/);
  assert.match(out, /<override artboard="Vertical" noKeys=\{\["amount"\]\} \/>/);
  assert.deepEqual(shown(out, "Vertical"), {}, "no keys of either on the artboard");
  assert.deepEqual(shown(out, null), { "effect.amount": [0.1, 0.2], opacity: [0, 1] }, "the video's own frame keeps them");
  // A key made there starts from nothing; moving the clip keeps the "no keys here" of the other property.
  const again = edited(out, (s, id) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().addKeyframeAt(id, "opacity", 0.5, 0.4);
  });
  assert.deepEqual(shown(again, "Vertical").opacity, [0.4]);
  assert.ok(!/noKeys=\{\["opacity"\]\}/.test(again));
  const moved = edited(out, (s, id) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().moveClip(id, s.getState().project.tracks[0]!.id, 1);
  });
  assert.match(moved, /noKeys=\{\["opacity"\]\}/);
  const back = edited(out, (s, id) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().resetClipOverride(id);
  });
  assert.equal(back, OWN_KEYS);
});

test("a key removed on a clip's own frame leaves no 'no keys here' that says nothing", () => {
  const out = edited(`export default () => (
  <video name="Cut">
    <track name="V1">
      <title text="Hello" start={0} duration={2}>
        <keyframe property="opacity" time={0} value={0} />
        <override artboard="Vertical" noKeys={["opacity"]} />
      </title>
    </track>
    <artboard name="Vertical" width={360} height={640} />
  </video>
);
`, (s, id) => s.getState().clearKeyframes(id, "opacity"));
  assert.ok(!out.includes("noKeys"), out);
});

test("a rename follows into every other video that shows the artboard, and leaves what shows another video's artboard of that name", async () => {
  const other = (src: string, artboard: string) => `export default () => (
  <video name="Reel">
    <track name="V1">
      <composition src="${src}" start={0} out={2} artboard="${artboard}" />
    </track>
  </video>
);
`;
  const files = new Map([
    ["a/Reel.vid.tsx", other("../Cut.vid.tsx", "Vertical")],
    ["Same.vid.tsx", other("Cut.vid.tsx", "Vertical")],
    ["Square.vid.tsx", other("Cut.vid.tsx", "Square")],
    ["Else.vid.tsx", other("Else2.vid.tsx", "Vertical")],
    ["Broken.vid.tsx", "export default () => <video><track><composition src=\"Cut.vid.tsx\" start={0} out={2} artboard=\"Vertical\" />"],
  ]);
  const wrote: string[] = [];
  const out = await followArtboardRename({
    self: "Cut.vid.tsx",
    from: "Vertical",
    to: "Story",
    files: [...files.keys(), "Cut.vid.tsx", "poster.png"].map((path) => ({ path, name: path.split("/").pop()! })),
    read: async (p) => new TextEncoder().encode(files.get(p)!).buffer as ArrayBuffer,
    write: async (p, text) => void (wrote.push(p), files.set(p, text)),
    run: async (path, source) => ({ graph: declared(source, path) }),
  });
  assert.deepEqual(wrote.sort(), ["Same.vid.tsx", "a/Reel.vid.tsx"]);
  assert.deepEqual(out.written.sort(), ["Same.vid.tsx", "a/Reel.vid.tsx"]);
  assert.deepEqual(out.refused, ["Broken.vid.tsx"], "a video that does not run is named, not skipped in silence");
  assert.equal(files.get("a/Reel.vid.tsx"), other("../Cut.vid.tsx", "Story"));
  assert.equal(files.get("Square.vid.tsx"), other("Cut.vid.tsx", "Square"));
  assert.equal(files.get("Else.vid.tsx"), other("Else2.vid.tsx", "Vertical"));
});

test("a composition's artboard is chosen on the clip: the code says it, and choosing the video's own frame takes it out", () => {
  const text = `export default () => (
  <video name="Reel">
    <track name="V1">
      <composition src="Cut.vid.tsx" start={0} out={2} />
    </track>
  </video>
);
`;
  const chosen = edited(text, (s, id) => s.getState().setCompositionArtboard(id, "Vertical"));
  assert.match(chosen, /<composition src="Cut.vid.tsx" start=\{0\} out=\{2\} artboard="Vertical" \/>/);
  assert.equal(edited(chosen, (s, id) => s.getState().setCompositionArtboard(id, null)), text);
});

test("Export's artboard field is a menu of the video's artboards, not a typed text", () => {
  const artboard = (artboards: { name: string; width: number; height: number }[]) =>
    formFields(videoOperation("render")!.params, {}, { pick: renderPick(() => artboards, (a) => `${a.name} ${a.width}`, "shown") }).find((f) => f.field === "artboard")!;
  const f = artboard([{ name: "Vertical", width: 360, height: 640 }]);
  assert.equal(f.typed, false);
  assert.deepEqual(f.options, [{ value: "Vertical", label: "Vertical 360" }]);
  assert.equal(f.source?.none, "shown");
  assert.deepEqual(artboard([]).options, [], "a video with none offers none, and says the frame the monitor shows");
});
