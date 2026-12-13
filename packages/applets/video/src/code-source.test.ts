// A VIDEO IN CODE, EDITED WITH THE EDITOR'S OWN GESTURES — golden rewrites of the shipped `Balcony.vid.tsx`
// (working/home+user-commandagi+examples/media/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), loads it
// into the editor's own store, makes the edit through the store's actions (the timeline's move and trim, a title from
// the library, a clip from the media panel, the inspector, a marker, delete, undo), writes the edit back, and checks
// two things: the new text is the old text with the smallest change, and the new text runs to the edited video (the
// round trip). The refusals are the named cases: a title made by `.map`, a computed start, media that is not a file.
//
// Run:  cd packages/applets/video && node --import tsx --test src/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { createEditorStore, type EditorStore } from "./ui/state/store";
import { editClipNode, graphToProject, setTrackOrder } from "./graph";
import { updateClip } from "./clip-edit";
import { adoptVideoIds, emptyVideo, videoMeaning, writeBackVideo } from "./code-source";
import { compositionCycles, videoArtboardResolver, videoInstanceResolver } from "./ui/core/instances";
import type { RenderableRef } from "@commandagi/2d-core/2d/scene";
import { setLiterals } from "@commandagi/document/graph/mutate";
import type { AudioEffectInstance, MediaAsset, MotionTracker } from "./types";

const BALCONY = readFileSync(new URL("../../../../working/home+user-commandagi+examples/media/code/Balcony.vid.tsx", import.meta.url), "utf8");
const PATH = "Balcony.vid.tsx";
const run = (text: string): OpGraph => (text.trim() ? runCodeSource({ path: PATH, source: text, inputs: {} }).graph : emptyVideo("Balcony"));

/** The media the editor reads beside the file: what probing them says (a picture has no length; the tone is 1 s). */
const probed: Record<string, Partial<MediaAsset>> = { "media/sky.png": { duration: 0, width: 64, height: 36 }, "media/tone.wav": { duration: 1 }, "media/more.png": { duration: 0, width: 64, height: 36 } };
function assetsOf(g: OpGraph): Record<string, MediaAsset> {
  const { assets } = graphToProject(g);
  return Object.fromEntries(Object.values(assets).map((a) => [a.id, { ...a, url: `blob:${a.id}`, ...probed[a.path ?? ""] }]));
}
/** A store holding what `text` declares, as the editor opens it. */
function opened(text: string): { store: EditorStore; before: OpGraph } {
  const before = run(text);
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(before, assetsOf(before));
  return { store, before };
}
/** Make `edit` through the store; write it back; the result must run to the edited video. → the new text. */
function written(text: string, edit: (s: EditorStore) => void): string {
  const { store, before } = opened(text);
  edit(store);
  const after = store.getState().graph;
  const r = writeBackVideo(text, before, after, "Balcony");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(videoMeaning(run(r.text)), videoMeaning(after), "the written file declares the edited video");
  return r.text;
}
function refused(text: string, edit: (s: EditorStore) => void): string {
  const { store, before } = opened(text);
  edit(store);
  const r = writeBackVideo(text, before, store.getState().graph, "Balcony");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const trackOf = (s: EditorStore, name: string) => s.getState().project.tracks.find((t) => t.name === name)!;
const clipNamed = (s: EditorStore, name: string) => s.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.name === name)!;

test("the shipped cut runs to the editor's timeline: three tracks, five clips, media by path", () => {
  const { store } = opened(BALCONY);
  const p = store.getState().project;
  assert.deepEqual(p.tracks.map((t) => [t.name, t.kind, t.clips.map((c) => c.name)]), [
    ["V1", "video", ["Title", "sky.png"]],
    ["Credits", "video", ["Title", "Title"]],
    ["A1", "audio", ["tone.wav"]],
  ]);
  assert.equal(clipNamed(store, "tone.wav").duration, 1);
  assert.deepEqual(Object.values(store.getState().assets).map((a) => a.path).sort(), ["media/sky.png", "media/tone.wav"]);
  assert.deepEqual(clipNamed(store, "sky.png").transitionIn, { kind: "crossDissolve", duration: 0.5 });
});

test("a clip dragged along the timeline rewrites its start, and nothing else", () => {
  const text = written(BALCONY, (s) => s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "V1").id, 2.5));
  assert.equal(text, replaced(BALCONY, `<clip src="media/sky.png" start={2}`, `<clip src="media/sky.png" start={2.5}`));
});

test("a track's clips are written in the order they play: a split's new part after the first, a rearranged clip moved", () => {
  // The razor at 0.5 s cuts the first of two sounds: its second part is written after it, not after the other sound.
  const two = `export default () => (
  <video name="Balcony" width={640} height={360} fps={30}>
    <track name="A1" kind="audio">
      <clip src="media/tone.wav" start={0} in={0} out={1} />
      <clip src="media/tone.wav" start={2} in={0} out={1} />
    </track>
  </video>
);
`;
  const split = written(two, (s) => s.getState().splitAt(0.5));
  assert.deepEqual([...split.matchAll(/<clip src="media\/tone.wav" start=\{([\d.]+)\} in=\{([\d.]+)\}/g)].map((m) => [Number(m[1]), Number(m[2])]), [[0, 0], [0.5, 0.5], [2, 0]]);
  const v1 = (t: string) => t.slice(t.indexOf(`<track name="V1">`), t.indexOf(`<track name="Credits">`));
  // Ctrl+drag the sky to the start: its element, with what is written inside it, moves before the title; the title
  // plays after it.
  const moved = written(BALCONY, (s) => s.getState().rearrangeClip(clipNamed(s, "sky.png").id, trackOf(s, "V1").id, 0));
  assert.match(v1(moved), /^<track name="V1">\s*<clip src="media\/sky.png" start=\{0\} duration=\{3\}>\s*<transition kind="crossDissolve" duration=\{0\.5\} \/>\s*<effect type="vignette"[^>]*\/>\s*<\/clip>\s*<title text="Balcony, at dusk" start=\{3\} duration=\{2\}/);
});

test("a clip moved to another track keeps its text, comments and all", () => {
  const commented = replaced(BALCONY, `      <clip src="media/sky.png" start={2} duration={3}>\n`, `      <clip src="media/sky.png" start={2} duration={3}>\n        {/* The vignette stays light: the sky is already graded. */}\n`);
  const text = written(commented, (s) => s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "Credits").id, 2));
  // It is out of V1 and written in Credits as the file had it, the comment with it.
  assert.doesNotMatch(text.slice(text.indexOf(`<track name="V1">`), text.indexOf(`<track name="Credits">`)), /media\/sky\.png/);
  assert.match(text, /<track name="Credits">[\s\S]*The vignette stays light[\s\S]*<\/track>/);
  // Moved and also changed, it is cut and its new values are written into the cut text: the comment stays.
  const changed = written(commented, (s) => {
    s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "Credits").id, 2);
    s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.effects[0]!.params.amount = 0.5));
  });
  assert.match(changed, /<track name="Credits">[\s\S]*The vignette stays light[\s\S]*amount=\{0\.5\}/);
});

test("a clip moved to another track is cut with its comments and written there", () => {
  // A comment inside the clip's element: a move carries the element's own text, so the comment goes with it.
  const commented = replaced(
    BALCONY,
    `      <clip src="media/sky.png" start={2} duration={3}>\n`,
    `      <clip src="media/sky.png" start={2} duration={3}>\n        {/* keep the vignette soft */}\n`,
  );
  let startAfter = 0;
  const text = written(commented, (s) => {
    s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "Credits").id, 2.5);
    startAfter = clipNamed(s, "sky.png").start;
  });
  const credits = text.slice(text.indexOf(`<track name="Credits">`));
  assert.equal(text.slice(0, text.indexOf(`<track name="Credits">`)).includes("media/sky.png"), false, "the clip left V1");
  assert.ok(credits.includes(`<clip src="media/sky.png" start={${startAfter}} duration={3}>`), "it is on Credits, its start written where it now is");
  assert.match(credits, /\{\/\* keep the vignette soft \*\/\}/, "its comment travelled with it");
  assert.match(credits, /<effect type="vignette" amount=\{0\.3\} radius=\{0\.8\} \/>/, "and so did its effect");
});

test("trimming the head rewrites start and in; trimming the tail rewrites out (or duration for a picture)", () => {
  // The editor snaps times to the frame (30 fps): 0.3 s is frame 9.
  const head = written(BALCONY, (s) => s.getState().trimClip(clipNamed(s, "tone.wav").id, "start", 0.3));
  assert.equal(head, replaced(BALCONY, `start={0} in={0} out={1}`, `start={0.3} in={0.3} out={1}`));
  const tail = written(BALCONY, (s) => s.getState().trimClip(clipNamed(s, "tone.wav").id, "end", -0.5));
  assert.equal(tail, replaced(BALCONY, `in={0} out={1}`, `in={0} out={0.5}`));
  const still = written(BALCONY, (s) => s.getState().trimClip(clipNamed(s, "sky.png").id, "end", 1));
  assert.equal(still, replaced(BALCONY, `start={2} duration={3}>`, `start={2} duration={4}>`));
});

test("a title from the library and a clip from the media panel are new elements on their track; a marker on the video", () => {
  const titled = written(BALCONY, (s) => s.getState().addTextClip(trackOf(s, "V1").id, 6));
  assert.equal(titled, replaced(BALCONY, `      </clip>\n    </track>\n    <track name="Credits">`, `      </clip>\n      <title text="Title" start={6} duration={5} fontSize={32} />\n    </track>\n    <track name="Credits">`));
  const placed = written(BALCONY, (s) => {
    s.getState().addAssets([{ id: "more", kind: "image", name: "more.png", url: "blob:more", path: "media/more.png", duration: 0, width: 64, height: 36, hasAudio: false }]);
    s.getState().addClipFromAsset("more", trackOf(s, "V1").id, 5);
  });
  assert.match(placed, /<\/clip>\n      <clip src="media\/more.png" start=\{5\} duration=\{5\} \/>\n    <\/track>/);
  // Where the title would cover another, the editor puts it on a new track on top: written above the first track.
  const above = written(BALCONY, (s) => s.getState().addTextClip(trackOf(s, "V1").id, 0));
  assert.equal(above, replaced(BALCONY, `    <track name="V1">\n`, `    <track name="V3">\n      <title text="Title" start={0} duration={5} fontSize={32} />\n    </track>\n    <track name="V1">\n`));
  const marked = written(BALCONY, (s) => s.getState().addMarker(4));
  assert.match(marked, /<marker name="Sky" time=\{2\} \/>\n    <marker name="Marker 2" time=\{4\} color="#6d5efc" \/>\n  <\/video>/);
});

test("a title on the file's own track is written when another track is made by a helper of an imported file", () => {
  // The founder video's formats file: its picture track comes from cut.tsx's `picture()`, its captions track is its own.
  const helper = `export const picture = () => (\n  <track name="V1">\n    <clip src="media/sky.png" start={0} duration={4} />\n  </track>\n);\n`;
  const text = `import { picture } from "./cut.tsx";\nexport default () => (\n  <video name="Balcony" width={640} height={360} fps={30}>\n    <track name="Captions"></track>\n    {picture()}\n  </video>\n);\n`;
  const files = { "cut.tsx": helper };
  const before = runCodeSource({ path: PATH, source: text, inputs: {}, files }).graph;
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(before, assetsOf(before));
  store.getState().addTextClip(trackOf(store, "Captions").id, 1);
  const r = writeBackVideo(text, before, store.getState().graph, "Balcony");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(r.text, /<track name="Captions">\s*<title text="Title" start=\{1\} duration=\{5\} fontSize=\{32\} \/>\s*<\/track>\n    \{picture\(\)\}/);
});

test("the inspector's values, an effect's parameter and a keyframe are their literals; delete removes the element", () => {
  const quieter = written(BALCONY, (s) => s.getState().setClipProp(clipNamed(s, "tone.wav").id, { volume: 0.3 }));
  assert.equal(quieter, replaced(BALCONY, "volume={0.6}", "volume={0.3}"));
  const vignette = written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.effects[0]!.params.amount = 0.5)));
  assert.equal(vignette, replaced(BALCONY, "amount={0.3}", "amount={0.5}"));
  const faded = written(BALCONY, (s) => s.getState().editClip(s.getState().project.tracks[0]!.clips[0]!.id, (c) => void (c.keyframes![0]!.keys[1]!.time = 0.75)));
  assert.equal(faded, replaced(BALCONY, "time={0.5} value={1}", "time={0.75} value={1}"));
  const gone = written(BALCONY, (s) => {
    s.getState().selectClip(clipNamed(s, "tone.wav").id);
    s.getState().deleteSelected();
  });
  assert.equal(gone, replaced(BALCONY, `    <track name="A1" kind="audio">\n      <clip src="media/tone.wav" start={0} in={0} out={1} volume={0.6} />\n    </track>`, '    <track name="A1" kind="audio" />'));
});

test("a clip moved to another track is cut from its track and written into the other, its comments and all", () => {
  // A comment inside the clip's element travels with it: the element is the same text, written elsewhere.
  const commented = replaced(BALCONY, `        <transition kind="crossDissolve" duration={0.5} />\n`, `        {/* the sky */}\n        <transition kind="crossDissolve" duration={0.5} />\n`);
  const moved = written(commented, (s) => s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "Credits").id, 2.5));
  assert.ok(!moved.slice(0, moved.indexOf(`<track name="Credits"`)).includes("{/* the sky */}"), moved);
  assert.match(moved, /<track name="Credits">[\s\S]*<clip src="media\/sky\.png"[^>]*>\n\s+\{\/\* the sky \*\/\}/);
});

test("a clip moved to another track and given an effect in one edit takes the new effect with it", () => {
  const moved = written(BALCONY, (s) => {
    s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "Credits").id, 2.5);
    s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void c.effects.push({ id: "fx_sepia", type: "sepia", enabled: true, params: { amount: 0.5 } }));
  });
  assert.match(moved, /<track name="Credits">[\s\S]*<clip src="media\/sky\.png"[^>]*>[\s\S]*<effect type="sepia" amount=\{0\.5\} \/>[\s\S]*<\/clip>/);
  assert.ok(!moved.slice(0, moved.indexOf(`<track name="Credits"`)).includes("sepia"), moved);
});

test("a track dragged to another place is its element moved, text and comments with it", () => {
  const swapped = written(BALCONY, (s) => {
    const ids = s.getState().project.tracks.map((t) => t.id);
    s.getState().mutate((g) => setTrackOrder(g, [ids[1]!, ids[0]!, ids[2]!]));
  });
  const v1 = BALCONY.slice(BALCONY.indexOf(`    <track name="V1">`), BALCONY.indexOf(`    <track name="Credits">`));
  const credits = BALCONY.slice(BALCONY.indexOf(`    <track name="Credits">`), BALCONY.indexOf(`    <track name="A1" kind="audio">`));
  assert.equal(swapped, replaced(BALCONY, v1 + credits, credits + v1));
});

test("an effect's type changed rewrites its type, and the parameters the new type names", () => {
  const changed = written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.effects[0] = { ...c.effects[0]!, type: "sepia", params: { amount: 0.5 } })));
  assert.equal(changed, replaced(BALCONY, `<effect type="vignette" amount={0.3} radius={0.8} />`, `<effect type="sepia" amount={0.5} />`));
});

test("a keyframe moved to another property rewrites the property it animates", () => {
  const moved = written(BALCONY, (s) => s.getState().editClip(trackOf(s, "V1").clips[0]!.id, (c) => void (c.keyframes![0]!.property = "volume")));
  assert.equal(moved, replaced(replaced(BALCONY, `<keyframe property="opacity" time={0}`, `<keyframe property="volume" time={0}`), `<keyframe property="opacity" time={0.5}`, `<keyframe property="volume" time={0.5}`));
});

test("an audio effect's type changed to another tag renames its element and writes the new type's parameters", () => {
  const eqd = written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "tone.wav").id, (c) => void (c.audioEffects = [{ id: "a", type: "eq", enabled: true, params: { lowGain: 3, midGain: 0, highGain: -2 } }])));
  const squashed = written(eqd, (s) =>
    s.getState().editClip(clipNamed(s, "tone.wav").id, (c) => void (c.audioEffects![0] = { id: "a", type: "compressor", enabled: true, params: { threshold: -18, ratio: 3, attack: 0.01, release: 0.2 } })),
  );
  assert.match(squashed, /<compressor threshold=\{-18\} ratio=\{3\} attack=\{0\.01\} release=\{0\.2\} \/>/);
  assert.ok(!squashed.includes("lowGain") && !squashed.includes("<eq "), squashed);
});

test("a keyframe moved into another effect is cut from its effect and written inside the other", () => {
  const FX = `export default () => (<video name="F"><track name="V1"><title text="Hi" start={0} duration={2}><effect type="vignette" amount={0.3}><keyframe param="amount" time={0} value={0.3} easing="linear" /></effect><effect type="sepia" amount={0.5} /></title></track></video>);`;
  const moved = written(FX, (s) =>
    s.getState().editClip(trackOf(s, "V1").clips[0]!.id, (c) => {
      const vignette = c.effects!.find((e) => e.type === "vignette")!, sepia = c.effects!.find((e) => e.type === "sepia")!;
      c.keyframes = c.keyframes!.map((t) => (t.property === `effect.${vignette.id}.amount` ? { ...t, property: `effect.${sepia.id}.amount` } : t));
    }),
  );
  assert.ok(moved.indexOf("<keyframe") > moved.indexOf("sepia"), moved);
  assert.match(moved, /<effect type="sepia" amount=\{0\.5\}>\s*<keyframe param="amount" time=\{0\} value=\{0\.3\} easing="linear" \/>\s*<\/effect>/);
});

test("an effect moved and given a keyframe in one edit is written with both", () => {
  const two = replaced(BALCONY, `<effect type="vignette" amount={0.3} radius={0.8} />`, `<effect type="vignette" amount={0.3} radius={0.8} />\n        <effect type="sepia" amount={0.5} />`);
  const moved = written(two, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => {
    const [vignette] = c.effects.splice(0, 1);
    c.effects.push(vignette!);
    c.keyframes = [...(c.keyframes ?? []), { property: `effect.${vignette!.id}.amount`, keys: [{ id: "kf_new", time: 0, value: 0.1, easing: "linear" }] }];
  }));
  assert.match(moved, /<effect type="sepia" amount=\{0\.5\} \/>\n\s+<effect type="vignette" amount=\{0\.3\} radius=\{0\.8\}>[\s\S]*<keyframe param="amount"/);
});

test("an intro and an outro (the inspector's animation rows) are <intro> and <outro> in the clip; changed and removed in place", () => {
  // The inspector sets { preset, duration } and "None" removes it (RightPanel AnimRow).
  const intro = written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.animIn = { preset: "rise", duration: 0.34 })));
  const fx = `<effect type="vignette" amount={0.3} radius={0.8} />\n`;
  assert.equal(intro, replaced(BALCONY, fx, `${fx}        <intro preset="rise" duration={0.34} />\n`));
  const both = written(intro, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.animOut = { preset: "fade", duration: 0.3 })));
  assert.match(both, /<intro preset="rise" duration=\{0\.34\} \/>\n\s+<outro preset="fade" duration=\{0\.3\} \/>/);
  const changed = written(both, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.animIn = { preset: "slideL", duration: 0.5 })));
  assert.equal(changed, replaced(both, `<intro preset="rise" duration={0.34} />`, `<intro preset="slideL" duration={0.5} />`));
  const none = written(changed, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.animIn = undefined)));
  assert.equal(none, replaced(changed, `<intro preset="slideL" duration={0.5} />\n        `, ""));
  // A title with no children gets its first child element.
  const titled = written(BALCONY, (s) => s.getState().editClip(trackOf(s, "V1").clips[0]!.id, (c) => void (c.animOut = { preset: "pop", duration: 0.4 })));
  assert.match(titled, /<outro preset="pop" duration=\{0\.4\} \/>/);
});

test("refused by name: one title of a .map, a computed start, media that is not a file beside the code", () => {
  const credits = refused(BALCONY, (s) => s.getState().moveClip(trackOf(s, "Credits").clips[1]!.id, trackOf(s, "Credits").id, 9));
  assert.match(credits, /the clip "Title" comes from the <title> in line 22, which runs 2 times \(a loop\)/);
  const computed = replaced(BALCONY, `<clip src="media/sky.png" start={2}`, `<clip src="media/sky.png" start={1 + 1}`);
  assert.match(refused(computed, (s) => s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "V1").id, 3)), /the clip "sky.png"'s start is computed by `1 \+ 1` in line 14; change it in the code/);
  const dropped = refused(BALCONY, (s) => {
    s.getState().addAssets([{ id: "drop", kind: "image", name: "drop.png", url: "blob:drop", duration: 0, width: 8, height: 8, hasAudio: false }]);
    s.getState().addClipFromAsset("drop", trackOf(s, "V1").id, 6);
  });
  assert.match(dropped, /media is not a file beside the code/);
});

test("an intro and an outro: the first write of an empty file says them, and the Python SDK declares the same nodes", (t) => {
  const { store } = opened(BALCONY);
  store.getState().editClip(clipNamed(store, "sky.png").id, (c) => {
    c.animIn = { preset: "rise", duration: 0.34 };
    c.animOut = { preset: "fade", duration: 0.3 };
  });
  const after = store.getState().graph;
  const r = writeBackVideo("", emptyVideo("Balcony"), after, "Balcony");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(r.text, /<transition kind="crossDissolve" duration=\{0\.5\} \/>\n\s+<intro preset="rise" duration=\{0\.34\} \/>\n\s+<outro preset="fade" duration=\{0\.3\} \/>/);
  assert.equal(videoMeaning(run(r.text)), videoMeaning(after));
  const tsx = `export default () => (<video name="A"><track name="V1"><clip src="a.png" start={0} duration={2}><intro preset="slideL" duration={0.5} /><outro preset="spin" /></clip></track></video>);`;
  const python = `
import json
from commandagi.design.media import video, track, clip, intro, outro, declare_video
print(json.dumps(declare_video(video(track(clip(intro(preset="slideL", duration=0.5), outro(preset="spin"), src="a.png", start=0, duration=2), name="V1"), name="A"))))
`;
  const sdk = fileURLToPath(new URL("../../../../sdk/python", import.meta.url));
  const out = spawnSync("python3", ["-c", python], { env: { ...process.env, PYTHONPATH: sdk }, encoding: "utf8" });
  if (out.error) return t.skip("no python3 here");
  assert.equal(out.status, 0, out.stderr);
  const strip = (g: unknown) => JSON.parse(JSON.stringify(g, (k, v) => (k === "meta" && v && typeof v === "object" && ("source" in v || "sources" in v) ? undefined : v)));
  const ts = runCodeSource({ path: "A.vid.tsx", source: tsx, inputs: {} }).graph;
  assert.deepEqual(strip(JSON.parse(out.stdout)), strip(ts));
  assert.deepEqual((ts.nodes as Record<string, { inputs: Record<string, unknown> }>)[Object.keys(ts.nodes).find((k) => k.startsWith("clip_"))!]!.inputs.animOut, { preset: "spin", duration: 1 });
  assert.throws(() => runCodeSource({ path: "A.vid.tsx", source: tsx.replace('"spin"', '"wobble"'), inputs: {} }), /preset/);
});

// A cut in the shapes a production cut holds (converted once from a production-shaped document): shapes, an adjustment
// layer, midi tracks with notes, intros and outros, custom track heights, markers.
const LAUNCH = readFileSync(new URL("../fixtures/Launch.vid.tsx", import.meta.url), "utf8");
const LAUNCH_PATH = "Launch.vid.tsx";
const runLaunch = (text: string): OpGraph => runCodeSource({ path: LAUNCH_PATH, source: text, inputs: {} }).graph;
function launchEdit(text: string, edit: (s: EditorStore) => void): string {
  const before = runLaunch(text);
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(before, {});
  edit(store);
  const after = store.getState().graph;
  const r = writeBackVideo(text, before, after, "Launch");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(videoMeaning(runLaunch(r.text)), videoMeaning(after), "the written file declares the edited video");
  return r.text;
}

test("shapes, adjustment layers and midi clips: a whole cut written from an empty file runs back to the same video", () => {
  const cut = runLaunch(LAUNCH);
  const r = writeBackVideo("", emptyVideo("Launch"), cut, "Launch");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(r.text, LAUNCH, "the first edit of an empty file writes the cut as the shipped file holds it");
  assert.match(r.text, /<shape\n\s+kind="rect"\n\s+fill="#d8d8d2"\n\s+name="Overlay 1"\n\s+start=\{0\.9\}\n\s+duration=\{2\.2\}\n\s+opacity=\{0\.62\}\n\s+blendMode="screen"/);
  assert.match(r.text, /<adjustment name="Cold open grade" start=\{0\} duration=\{7\.5\}>\n\s+<effect type="brightnessContrast"/);
});

test("a shape's look, a midi clip's instrument and notes, an adjustment's effect: each edit is its literal or its element", () => {
  const text = LAUNCH;
  const named = (s: EditorStore, name: string) => clipNamed(s, name);
  const filled = launchEdit(text, (s) => s.getState().editClip(named(s, "Overlay 1").id, (c) => void (c.sticker = { ...c.sticker!, fill: "#ff0000", kind: "star", content: "⭐" })));
  assert.equal(filled, replaced(text, `kind="rect"\n        fill="#d8d8d2"`, `kind="star"\n        fill="#ff0000"`), "a star's own glyph is not written");
  const voiced = launchEdit(text, (s) => s.getState().editClip(named(s, "Score").id, (c) => void (c.midi = { ...c.midi!, instrument: "marimba" })));
  assert.equal(voiced, replaced(text, `<midi name="Score" start={0} duration={7.5} volume={0.7}>`, `<midi name="Score" start={0} duration={7.5} volume={0.7} instrument="marimba">`));
  const moved = launchEdit(text, (s) => s.getState().editClip(named(s, "Pulse").id, (c) => void (c.midi!.notes[1]!.pitch = 41)));
  assert.equal(moved, replaced(text, `<note pitch={39} start={0.5769} duration={0.4731} velocity={0.74} />\n        <note pitch={43} start={1.1538} duration={0.4731} velocity={0.88} />\n        <note pitch={46} start={1.7307} duration={0.4731} velocity={0.6} />\n      </midi>`, `<note pitch={41} start={0.5769} duration={0.4731} velocity={0.74} />\n        <note pitch={43} start={1.1538} duration={0.4731} velocity={0.88} />\n        <note pitch={46} start={1.7307} duration={0.4731} velocity={0.6} />\n      </midi>`));
  const added = launchEdit(text, (s) => s.getState().editClip(named(s, "Pulse").id, (c) => void c.midi!.notes.push({ id: "new", pitch: 60, start: 3, duration: 0.5, velocity: 0.9 })));
  assert.match(added, /velocity=\{0\.6\} \/>\n {8}<note pitch=\{60\} start=\{3\} duration=\{0\.5\} velocity=\{0\.9\} \/>\n {6}<\/midi>\n {4}<\/track>\n {4}<marker/);
  const removed = launchEdit(added, (s) => s.getState().editClip(named(s, "Pulse").id, (c) => void c.midi!.notes.pop()));
  assert.equal(removed, text, "removing the note gives the file back");
  const graded = launchEdit(text, (s) => s.getState().editClip(named(s, "Cold open grade").id, (c) => void (c.effects[1]!.params.amount = 0.5)));
  assert.equal(graded, replaced(text, `<effect type="vignette" amount={0.2} radius={0.8} />`, `<effect type="vignette" amount={0.5} radius={0.8} />`));
  const cropped = launchEdit(text, (s) => s.getState().editClip(named(s, "Overlay 1").id, (c) => void (c.crop = { left: 0.1, right: 0, top: 0.05, bottom: 0 })));
  assert.match(cropped, /opacity=\{0\.62\}[^>]*cropTop=\{0\.05\}[^>]*cropLeft=\{0\.1\}|cropTop=\{0\.05\}\n\s+cropLeft=\{0\.1\}/);
  assert.equal(launchEdit(cropped, (s) => s.getState().editClip(named(s, "Overlay 1").id, (c) => void (c.crop = undefined))), text, "no crop removes the attributes");
});

test("the Python SDK declares the same shapes, adjustment layers and midi clips", (t) => {
  const tsx = `export default () => (<video name="B"><track name="V1"><shape kind="star" name="S" start={1} duration={2} fill="#ff0000" fitMode="stretch"><intro preset="pop" /></shape><adjustment start={0} duration={3}><effect type="glow" amount={0.2} /></adjustment></track><track name="M1" kind="midi"><midi start={0} duration={4} instrument="bass" volume={0.5}><note pitch="C4" start={0} duration={1} /><note pitch={64} start={1} duration={0.5} velocity={0.3} /></midi></track></video>);`;
  const python = `
import json
from commandagi.design.media import video, track, shape, adjustment, midi, note, intro, effect, declare_video
print(json.dumps(declare_video(video(
  track(shape(intro(preset="pop"), kind="star", name="S", start=1, duration=2, fill="#ff0000", fit_mode="stretch"),
        adjustment(effect(type="glow", amount=0.2), start=0, duration=3), name="V1"),
  track(midi(note(pitch="C4", start=0, duration=1), note(pitch=64, start=1, duration=0.5, velocity=0.3), start=0, duration=4, instrument="bass", volume=0.5), name="M1", kind="midi"),
  name="B"))))
`;
  const ts = runCodeSource({ path: "B.vid.tsx", source: tsx, inputs: {} }).graph;
  const nodes = ts.nodes as Record<string, { inputs: Record<string, unknown> }>;
  assert.deepEqual(nodes.clip_S!.inputs.sticker, { kind: "star", content: "⭐", fill: "#ff0000", stroke: "#00000000", strokeWidth: 0 });
  assert.deepEqual((nodes.clip_MIDI!.inputs.midi as { notes: { pitch: number }[] }).notes.map((n) => n.pitch), [60, 64]);
  assert.throws(() => runCodeSource({ path: "B.vid.tsx", source: tsx.replace('<track name="M1" kind="midi">', '<track name="M1">'), inputs: {} }), /a <midi> clip goes on a midi track/);
  const sdk = fileURLToPath(new URL("../../../../sdk/python", import.meta.url));
  const out = spawnSync("python3", ["-c", python], { env: { ...process.env, PYTHONPATH: sdk }, encoding: "utf8" });
  if (out.error) return t.skip("no python3 here");
  assert.equal(out.status, 0, out.stderr);
  const strip = (g: unknown) => JSON.parse(JSON.stringify(g, (k, v) => (k === "meta" && v && typeof v === "object" && ("source" in v || "sources" in v) ? undefined : v)));
  assert.deepEqual(strip(JSON.parse(out.stdout)), strip(ts));
});

test("from an empty file: two clips and a title placed, trimmed and moved; ids are kept across runs; undo is the file's", () => {
  let text = "";
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(emptyVideo("Balcony"), {});
  let declared = run(text);
  const media: MediaAsset[] = [
    { id: "a1", kind: "image", name: "sky.png", url: "blob:a1", path: "media/sky.png", duration: 0, width: 64, height: 36, hasAudio: false },
    { id: "a2", kind: "audio", name: "tone.wav", url: "blob:a2", path: "media/tone.wav", duration: 1, width: 0, height: 0, hasAudio: true },
  ];
  store.getState().addAssets(media);
  const texts: string[] = [];
  const step = (edit: (s: EditorStore) => void) => {
    edit(store);
    const next = store.getState().graph;
    const r = writeBackVideo(text, declared, next, "Balcony");
    if (r.kind !== "ok") assert.fail(r.reason);
    text = r.text;
    texts.push(text);
    const evaluated = run(text);
    assert.equal(videoMeaning(evaluated), videoMeaning(next), "the file declares what the editor shows");
    declared = adoptVideoIds(evaluated, next);
    assert.deepEqual(Object.keys(declared.nodes).sort(), Object.keys(next.nodes).sort(), "the editor's ids survive the run");
  };
  const V1 = () => trackOf(store, "V1").id;
  step((s) => s.getState().addClipFromAsset("a1", V1(), 0));
  assert.match(text, /^\/\/ Balcony: a video in code\./);
  step((s) => s.getState().addClipFromAsset("a2", trackOf(s, "A1").id, 0));
  step((s) => s.getState().addTextClip(trackOf(s, "V2").id, 1));
  step((s) => s.getState().trimClip(clipNamed(s, "sky.png").id, "end", -2));
  step((s) => s.getState().moveClip(clipNamed(s, "Title").id, trackOf(s, "V2").id, 0.5));
  assert.equal(
    text,
    [
      "// Balcony: a video in code. The video editor writes each edit to this file; edit it here as well.",
      "// Media are files named by their path from this file; times are seconds.",
      "export default () => (",
      `  <video name="Balcony" width={64} height={36} fps={30}>`,
      `    <track name="V2">`,
      `      <title text="Title" start={0.5} duration={5} fontSize={8} />`,
      `    </track>`,
      `    <track name="V1">`,
      `      <clip src="media/sky.png" start={0} duration={3} />`,
      `    </track>`,
      `    <track name="A1" kind="audio">`,
      `      <clip src="media/tone.wav" start={0} in={0} out={1} />`,
      `    </track>`,
      `    <track name="A2" kind="audio" />`,
      `  </video>`,
      `);`,
      ``,
    ].join("\n"),
  );
  step((s) => s.getState().undo());
  assert.equal(text, texts.at(-3), "undoing the move writes the file as it was before it");
});

// ── What the editor's inspector, colour panel and mixer write: crop, a LUT, transition settings, effect order, audio
//    effects (clip, track, master) and a bezier keyframe. Each is a golden rewrite that runs back to the edited video.

test("a crop is four attributes of the clip, each written only when it is not 0", () => {
  const cropped = written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.crop = { top: 0, right: 0.2, bottom: 0, left: 0.1 })));
  assert.equal(cropped, replaced(BALCONY, `<clip src="media/sky.png" start={2} duration={3}>`, `<clip src="media/sky.png" start={2} duration={3} cropRight={0.2} cropLeft={0.1}>`));
  const less = written(cropped, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.crop = { top: 0, right: 0, bottom: 0, left: 0.1 })));
  assert.equal(less, replaced(BALCONY, `duration={3}>`, `duration={3} cropLeft={0.1}>`));
  assert.throws(() => run(replaced(BALCONY, `duration={3}>`, `duration={3} cropLeft={0.7}>`)), /cropLeft is at most 0\.49/);
});

test("a LUT is its .cube file by path; the table the editor read from it is not written", () => {
  const lut = { size: 2, data: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1], key: "teal.cube:2" };
  const graded = written(BALCONY, (s) =>
    s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void c.effects.push({ id: "fx_lut", type: "lut", enabled: true, params: { amount: 0.8 }, src: "looks/teal.cube", lut })),
  );
  const fx = `<effect type="vignette" amount={0.3} radius={0.8} />\n`;
  assert.equal(graded, replaced(BALCONY, fx, `${fx}        <effect type="lut" src="looks/teal.cube" amount={0.8} />\n`));
  const other = written(graded, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.effects[1]!.src = "looks/warm.cube")));
  assert.equal(other, replaced(graded, `src="looks/teal.cube"`, `src="looks/warm.cube"`));
  assert.throws(() => run(replaced(BALCONY, fx, `<effect type="lut" amount={1} />\n`)), /a LUT names its \.cube file/);
  assert.throws(() => run(replaced(BALCONY, fx, `<effect type="lut" src="/etc/x.cube" />\n`)), /src is a path relative to this file/);
  assert.throws(() => run(replaced(BALCONY, fx, `<effect type="vignette" src="a.cube" />\n`)), /src is read on a LUT/);
  assert.match(refused(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void c.effects.push({ id: "x", type: "lut", enabled: true, params: { amount: 1 } }))), /a LUT names its \.cube file/);
});

test("a transition's alignment, colour and shape are attributes; a default is not written", () => {
  const centred = written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.transitionIn = { kind: "dipToColor", duration: 0.8, params: { align: "center", color: "#ffffff" } })));
  assert.equal(centred, replaced(BALCONY, `<transition kind="crossDissolve" duration={0.5} />`, `<transition kind="dipToColor" duration={0.8} align="center" color="#ffffff" />`));
  const back = written(centred, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.transitionIn = { kind: "dipToColor", duration: 0.8, params: { align: "start", color: "#ffffff" } })));
  assert.equal(back, replaced(centred, ` align="center"`, ""));
  const fresh = written(BALCONY, (s) => s.getState().editClip(trackOf(s, "V1").clips[0]!.id, (c) => void (c.transitionIn = { kind: "iris", duration: 1, params: { align: "end" } })));
  assert.match(fresh, /<transition kind="iris" duration=\{1\} align="end" \/>/);
  assert.throws(() => run(replaced(BALCONY, `duration={0.5} />`, `duration={0.5} align="middle" />`)), /align is one of start, center, end/);
});

test("effects moved in the stack move their elements, with what is written inside them", () => {
  const two = replaced(BALCONY, `<effect type="vignette" amount={0.3} radius={0.8} />\n`, `<effect type="vignette" amount={0.3} radius={0.8} />\n        {/* warm it */}\n        <effect type="sepia" amount={0.5} />\n`);
  const swapped = written(two, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void c.effects.reverse()));
  assert.equal(swapped, replaced(two, `<effect type="vignette" amount={0.3} radius={0.8} />\n        {/* warm it */}\n        <effect type="sepia" amount={0.5} />`, `{/* warm it */}\n        <effect type="sepia" amount={0.5} />\n        <effect type="vignette" amount={0.3} radius={0.8} />`));
  const changed = written(two, (s) =>
    s.getState().editClip(clipNamed(s, "sky.png").id, (c) => {
      c.effects.reverse();
      c.effects[1]!.params.amount = 0.4;
    }),
  );
  assert.ok(changed.indexOf(`type="sepia"`) < changed.indexOf(`type="vignette" amount={0.4}`), changed);
});

test("audio effects: a clip's, a track's and the master's chains are elements in them; changed, moved and removed in place", () => {
  const eq = written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "tone.wav").id, (c) => void (c.audioEffects = [{ id: "a", type: "eq", enabled: true, params: { lowGain: 3, midGain: 0, highGain: -2 } }])));
  assert.equal(eq, replaced(BALCONY, `<clip src="media/tone.wav" start={0} in={0} out={1} volume={0.6} />`, `<clip src="media/tone.wav" start={0} in={0} out={1} volume={0.6}>\n        <eq lowGain={3} midGain={0} highGain={-2} />\n      </clip>`));
  const filtered = written(eq, (s) =>
    s.getState().editClip(clipNamed(s, "tone.wav").id, (c) => void c.audioEffects!.unshift({ id: "b", type: "highpass", enabled: false, params: { frequency: 120, q: 0.7 } })),
  );
  assert.match(filtered, /<filter mode="highpass" freq=\{120\} q=\{0\.7\} enabled=\{false\} \/>\n\s+<eq lowGain=\{3\}/);
  const swapped = written(filtered, (s) => s.getState().editClip(clipNamed(s, "tone.wav").id, (c) => void c.audioEffects!.reverse()));
  assert.match(swapped, /<eq lowGain=\{3\} midGain=\{0\} highGain=\{-2\} \/>\n\s+<filter mode="highpass"/);
  const lowered = written(swapped, (s) =>
    s.getState().editClip(clipNamed(s, "tone.wav").id, (c) => {
      c.audioEffects![1]!.type = "lowpass";
      c.audioEffects![1]!.enabled = true;
    }),
  );
  assert.equal(lowered, replaced(swapped, `mode="highpass" freq={120} q={0.7} enabled={false}`, `mode="lowpass" freq={120} q={0.7}`));
  const tracked = written(BALCONY, (s) => s.getState().editTrackEffects(trackOf(s, "A1").id, () => [{ id: "c", type: "compressor", enabled: true, params: { threshold: -18, ratio: 3, attack: 0.01, release: 0.2 } }]));
  assert.equal(tracked, replaced(BALCONY, `volume={0.6} />\n    </track>`, `volume={0.6} />\n      <compressor threshold={-18} ratio={3} attack={0.01} release={0.2} />\n    </track>`));
  const harder = written(tracked, (s) => s.getState().editTrackEffects(trackOf(s, "A1").id, (fx) => fx.map((e) => ({ ...e, params: { ...e.params, ratio: 6 } }))));
  assert.equal(harder, replaced(tracked, "ratio={3}", "ratio={6}"));
  const mastered = written(BALCONY, (s) => s.getState().editMasterEffects((): AudioEffectInstance[] => [{ id: "m", type: "gain", enabled: true, params: { gain: 0.5 } }, { id: "r", type: "reverb", enabled: true, params: { decay: 1.5, mix: 0.2 } }]));
  assert.match(mastered, /<marker name="Sky" time=\{2\} \/>\n    <gain gain=\{0\.5\} \/>\n    <reverb decay=\{1\.5\} mix=\{0\.2\} \/>\n  <\/video>/);
  const dry = written(mastered, (s) => s.getState().editMasterEffects((fx) => fx.slice(0, 1)));
  assert.ok(!dry.includes("<reverb"), dry);
  assert.match(refused(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.audioEffects = [{ id: "g", type: "gain", enabled: true, params: { gain: 2 } }]))), /has no sound to put audio effects on/);
  assert.throws(() => run(replaced(BALCONY, `<transition kind="crossDissolve" duration={0.5} />`, `<gain gain={2} />`)), /<gain> is an audio effect: <clip src="media\/sky.png"> has no sound/);
});

test("a song's effect tags read the same in a song: the video's audio effects do not change them", () => {
  const song = `export default () => (<song name="S"><track name="K"><synth /><eq lowGain={2} /><delay timeBeats={0.25} /></track></song>);`;
  const g = runCodeSource({ path: "S.mus.tsx", source: song, inputs: {} }).graph as { nodes: Record<string, { type: string; inputs: { spec?: unknown } }> };
  assert.deepEqual(Object.values(g.nodes).filter((n) => n.type.startsWith("fx.")).map((n) => n.inputs.spec), [{ type: "eq", lowGain: 2, midGain: 0, highGain: 0 }, { type: "delay", timeBeats: 0.25, feedback: 0.35, mix: 0.3 }]);
});

test("a bezier keyframe writes its curve; another easing removes it", () => {
  const titleId = (s: EditorStore) => trackOf(s, "V1").clips[0]!.id;
  const curved = written(BALCONY, (s) => s.getState().editClip(titleId(s), (c) => Object.assign(c.keyframes![0]!.keys[1]!, { easing: "bezier", bezier: [0.4, 0, 0.2, 1] })));
  assert.equal(curved, replaced(BALCONY, `time={0.5} value={1} easing="easeOut" />`, `time={0.5} value={1} easing="bezier" bezier={[0.4, 0, 0.2, 1]} />`));
  // The graph editor's easing menu sets "bezier" with no curve of its own: the default curve is written.
  const plain = written(BALCONY, (s) => s.getState().setKeyframeEasing(titleId(s), "opacity", "bezier"));
  assert.match(plain, /easing="bezier" bezier=\{\[0\.25, 0\.1, 0\.25, 1\]\}/);
  const linear = written(curved, (s) => s.getState().setKeyframeEasing(titleId(s), "opacity", "linear"));
  assert.ok(!linear.includes("bezier"), linear);
  assert.throws(() => run(replaced(BALCONY, `easing="easeOut"`, `easing="bezier"`)), /names its curve/);
  assert.throws(() => run(replaced(BALCONY, `easing="easeOut"`, `bezier={[0, 0, 1, 1]}`)), /bezier is read with easing="bezier"/);
});

test("the Python SDK declares crop, a LUT, transition settings, audio effects and a bezier key as the JSX does", (t) => {
  const tsx = `export default () => (<video name="C"><track name="V1"><clip src="a.mp4" start={0} out={2} cropLeft={0.1}><transition kind="dipToColor" duration={0.5} align="center" color="#ffffff" /><effect type="lut" src="looks/a.cube" amount={0.5} /><filter mode="bandpass" freq={900} /><gain gain={0.5} enabled={false} /><keyframe property="opacity" time={0} value={0} easing="bezier" bezier={[0.4, 0, 0.2, 1]} /></clip><eq lowGain={1} /></track><compressor ratio={2} /></video>);`;
  const python = `
import json
from commandagi.design.media import video, track, clip, transition, effect, filter, gain, keyframe, eq, compressor, declare_video
print(json.dumps(declare_video(video(
  track(clip(transition(kind="dipToColor", duration=0.5, align="center", color="#ffffff"), effect(type="lut", src="looks/a.cube", amount=0.5),
             filter(mode="bandpass", freq=900), gain(gain=0.5, enabled=False),
             keyframe(property="opacity", time=0, value=0, easing="bezier", bezier=[0.4, 0, 0.2, 1]),
             src="a.mp4", start=0, out=2, crop_left=0.1), eq(low_gain=1), name="V1"),
  compressor(ratio=2), name="C"))))
`;
  const ts = runCodeSource({ path: "C.vid.tsx", source: tsx, inputs: {} }).graph;
  const nodes = ts.nodes as Record<string, { inputs: Record<string, unknown> }>;
  const clip = nodes["clip_a.mp4"]!.inputs;
  assert.deepEqual(clip.crop, { top: 0, right: 0, bottom: 0, left: 0.1 });
  assert.deepEqual(clip.transitionIn, { kind: "dipToColor", duration: 0.5, params: { align: "center", color: "#ffffff" } });
  assert.deepEqual((clip.audioEffects as { type: string; params: unknown; enabled: boolean }[]).map((e) => [e.type, e.params, e.enabled]), [["bandpass", { frequency: 900, q: 2 }, true], ["gain", { gain: 0.5 }, false]]);
  assert.deepEqual((nodes.composite!.inputs.masterEffects as { params: unknown }[])[0]!.params, { threshold: -24, ratio: 2, attack: 0.003, release: 0.25 });
  const sdk = fileURLToPath(new URL("../../../../sdk/python", import.meta.url));
  const out = spawnSync("python3", ["-c", python], { env: { ...process.env, PYTHONPATH: sdk }, encoding: "utf8" });
  if (out.error) return t.skip("no python3 here");
  assert.equal(out.status, 0, out.stderr);
  const strip = (g: unknown) => JSON.parse(JSON.stringify(g, (k, v) => (k === "meta" && v && typeof v === "object" && ("source" in v || "sources" in v) ? undefined : v)));
  assert.deepEqual(strip(JSON.parse(out.stdout)), strip(ts));
});

test("a whole cut with every new word, written from an empty file, runs back to the same video", () => {
  const tsx = `export default () => (<video name="C"><track name="V1"><clip src="a.mp4" start={0} out={2} cropLeft={0.1}><transition kind="dipToColor" duration={0.5} align="center" color="#ffffff" /><effect type="lut" src="looks/a.cube" amount={0.5} /><filter mode="bandpass" freq={900} /><keyframe property="opacity" time={0} value={0} easing="bezier" bezier={[0.4, 0, 0.2, 1]} /></clip><eq lowGain={1} /></track><compressor ratio={2} /></video>);`;
  const cut = runCodeSource({ path: "C.vid.tsx", source: tsx, inputs: {} }).graph;
  const r = writeBackVideo("", emptyVideo("C"), cut, "C");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(videoMeaning(runCodeSource({ path: "C.vid.tsx", source: r.text, inputs: {} }).graph), videoMeaning(cut));
});

// ── Nested compositions and artboards ─────────────────────────────────────────────────────────────────────────────

const INTRO = `export default () => (<video name="Intro" width={640} height={360}><track name="V1"><title text="Hi" start={0} duration={2} /></track></video>);`;
const POSTER: { ref: { locator: string; fileKind: string; representation: "auto" }; fit: "contain" } = { ref: { locator: "Poster.draw.tsx", fileKind: "drawing", representation: "auto" }, fit: "contain" };
const instanceOf = (s: EditorStore, clipId: string) => (s.getState().graph.nodes[clipId]!.inputs.source as { wire: { node: string } }).wire.node;

test("a nested composition from the Project panel is a <composition src> on its track; moved, trimmed and given inputs in place", () => {
  const sub = runCodeSource({ path: "Intro.vid.tsx", source: INTRO, inputs: {} }).graph;
  const nested = written(BALCONY, (s) => s.getState().importInstanceComposition({ path: "Intro.vid.tsx", name: "Intro.vid.tsx" }, { sub }));
  assert.equal(nested, replaced(BALCONY, `    <track name="A1" kind="audio">`, `    <track name="V3">\n      <composition src="Intro.vid.tsx" name="Intro" start={0} in={0} out={2} />\n    </track>\n    <track name="A1" kind="audio">`));
  const moved = written(nested, (s) => s.getState().moveClip(clipNamed(s, "Intro").id, trackOf(s, "V3").id, 1));
  assert.equal(moved, replaced(nested, `name="Intro" start={0} in={0} out={2}`, `name="Intro" start={1} in={0} out={2}`));
  const trimmed = written(nested, (s) => s.getState().trimClip(clipNamed(s, "Intro").id, "start", 0.5));
  assert.equal(trimmed, replaced(nested, `start={0} in={0} out={2}`, `start={0.5} in={0.5} out={2}`));
  const given = written(nested, (s) => s.getState().mutate((g) => setLiterals(g, instanceOf(s, clipNamed(s, "Intro").id), { hue: 30 })));
  assert.equal(given, replaced(nested, `out={2} />`, `out={2} inputs={{ hue: 30 }} />`));
  const faded = written(nested, (s) => s.getState().editClip(clipNamed(s, "Intro").id, (c) => void (c.animIn = { preset: "fade", duration: 0.5 })));
  assert.match(faded, /<composition src="Intro.vid.tsx" name="Intro" start=\{0\} in=\{0\} out=\{2\}>\n\s+<intro preset="fade" duration=\{0\.5\} \/>\n\s+<\/composition>/);
  const gone = written(nested, (s) => {
    s.getState().selectClip(clipNamed(s, "Intro").id);
    s.getState().deleteSelected();
  });
  assert.ok(!gone.includes("<composition"), gone);
});

test("an artboard is an <artboard src> of a drawing; its page and fit are attributes; a default is not written", () => {
  const placed = written(BALCONY, (s) => s.getState().addArtboardClip(trackOf(s, "V1").id, 5, POSTER, "Poster.draw.tsx"));
  assert.equal(placed, replaced(BALCONY, `      </clip>\n    </track>\n    <track name="Credits">`, `      </clip>\n      <artboard src="Poster.draw.tsx" start={5} duration={5} />\n    </track>\n    <track name="Credits">`));
  const covered = written(placed, (s) => s.getState().editClip(clipNamed(s, "Poster.draw.tsx").id, (c) => void (c.renderable = { ...c.renderable!, fit: "cover", ref: { ...c.renderable!.ref, view: "page_2" } })));
  assert.equal(covered, replaced(placed, `<artboard src="Poster.draw.tsx" start={5} duration={5} />`, `<artboard src="Poster.draw.tsx" start={5} duration={5} view="page_2" fit="cover" />`));
  assert.equal(written(covered, (s) => s.getState().editClip(clipNamed(s, "Poster.draw.tsx").id, (c) => void (c.renderable = { ...POSTER }))), placed, "back to the defaults removes them");
  const halved = written(placed, (s) => s.getState().setClipProp(clipNamed(s, "Poster.draw.tsx").id, { opacity: 0.5 }));
  assert.equal(halved, replaced(placed, `duration={5} />`, `duration={5} opacity={0.5} />`));
  // The crop handle: the part of the page to show is `crop={{ x, y, width, height }}`, and the whole page removes it.
  const cropped = written(placed, (s) => s.getState().setArtboardCrop(clipNamed(s, "Poster.draw.tsx").id, { x: 10, y: 20, width: 400, height: 300 }));
  assert.equal(cropped, replaced(placed, `duration={5} />`, `duration={5} crop={{ x: 10, y: 20, width: 400, height: 300 }} />`));
  const moved = written(cropped, (s) => s.getState().setArtboardCrop(clipNamed(s, "Poster.draw.tsx").id, { x: 30, y: 20, width: 400, height: 300 }));
  assert.equal(moved, replaced(cropped, `x: 10,`, `x: 30,`));
  assert.equal(written(cropped, (s) => s.getState().setArtboardCrop(clipNamed(s, "Poster.draw.tsx").id, null)), placed, "the whole page removes the crop");
  const viaCode = opened(cropped).store.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.name === "Poster.draw.tsx")!;
  assert.deepEqual(viaCode.renderable?.crop, { x: 10, y: 20, width: 400, height: 300 }, "the code's crop runs back to the clip");
  // An artboard's inputs: the values it gives the drawing's parameters (the inspector's field for each), this artboard's only.
  const input = (name: string, v: number | string | boolean | undefined) => (s: EditorStore) => s.getState().setArtboardInput(clipNamed(s, "Poster.draw.tsx").id, name, v);
  const titled = written(placed, input("title", "Square"));
  assert.equal(titled, replaced(placed, `duration={5} />`, `duration={5} inputs={{ title: "Square" }} />`));
  const sized = written(titled, input("size", 40));
  assert.equal(sized, replaced(titled, `inputs={{ title: "Square" }}`, `inputs={{ title: "Square", size: 40 }}`));
  assert.equal(written(sized, input("size", undefined)), titled, "the drawing's own value removes the input");
  assert.equal(written(titled, input("title", undefined)), placed, "no input left removes `inputs`");
  const back = opened(sized).store.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.name === "Poster.draw.tsx")!;
  assert.deepEqual(back.renderable?.ref.overrides, { title: "Square", size: 40 }, "the code's inputs run back to the artboard's overrides");
});

test("replace media: the clip's `src` is the new file, its name follows it, and a file with no path beside the code is refused", () => {
  const drop = { id: "drop", kind: "image" as const, name: "drop.png", url: "blob:drop", path: "media/drop.png", duration: 0, width: 8, height: 8, hasAudio: false };
  const replacedMedia = written(BALCONY, (s) => {
    s.getState().addAssets([drop]);
    assert.equal(s.getState().replaceClipMedia(clipNamed(s, "sky.png").id, "drop"), true);
  });
  assert.match(replacedMedia, /<clip src="media\/drop.png"/);
  assert.doesNotMatch(replacedMedia, /sky.png/);
  // Not a file beside the code (an asset with no path): refused where it is made, so nothing is silently lost.
  const other = refused(BALCONY, (s) => {
    s.getState().addAssets([{ ...drop, id: "loose", path: undefined }]);
    s.getState().replaceClipMedia(clipNamed(s, "sky.png").id, "loose");
  });
  assert.match(other, /the clip "sky.png" now shows other media, which is not written into code yet/);
  // A picture does not become a sound.
  const kinds = opened(BALCONY).store;
  kinds.getState().addAssets([{ ...drop, id: "tune", kind: "audio", name: "tune.wav", path: "media/tune.wav", duration: 3 }]);
  assert.equal(kinds.getState().replaceClipMedia(clipNamed(kinds, "sky.png").id, "tune"), false);
});

test("motion trackers and tracker follow are refused by name: the editor has no tracker solver to make one", () => {
  // A tracker is solved motion (an anchor followed across frames by optical flow). The editor has no solver, so it
  // never makes one, and the vocabulary has no word for it: a word would be a result nothing computes. The editor's
  // model still holds both halves — a clip's `trackers`, and a sticker's `followTrackerId` — so each is refused by
  // name, which holds even if one word of the two ever lands in the SDK before the other.
  const tracker: MotionTracker = { id: "tr_sky", name: "Sky", color: "#ff0000", enabled: true, solved: true, samples: [{ at: 0, x: 0.5, y: 0.5 }, { at: 1, x: 0.6, y: 0.5 }] };
  assert.match(
    refused(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.trackers = [tracker]))),
    /the clip "sky.png"'s motion trackers is not written into code yet/,
  );
  // The store's one action that binds a clip to a tracker: an annotation sticker that follows it.
  assert.match(
    refused(BALCONY, (s) => s.getState().addAnnotationSticker(clipNamed(s, "sky.png"), { ...tracker, id: "tr_1" })),
    /the clip "→ Sky"'s tracker follow is not written into code yet/,
  );
});

test("refused by name: a composition of this very file", () => {
  const { store, before } = opened(BALCONY);
  store.getState().importInstanceComposition({ path: "Balcony.vid.tsx", name: "Balcony.vid.tsx" });
  const self = writeBackVideo(BALCONY, before, store.getState().graph, "Balcony", { self: "Balcony.vid.tsx" });
  assert.equal(self.kind, "refused");
  assert.match(self.kind === "refused" ? self.reason : "", /is this video \(Balcony.vid.tsx\): a composition that includes itself is refused/);
});

test("a cut with a composition and an artboard, written from an empty file, runs back to the same video; the Python SDK declares it alike", (t) => {
  const tsx = `export default () => (<video name="N"><track name="V1"><composition src="parts/Intro.vid.tsx" name="Open" start={0} in={0.5} out={2.5} speed={2} inputs={{ hue: 30 }} opacity={0.8}><transition kind="crossDissolve" duration={0.5} /></composition><artboard src="Poster.draw.tsx" start={2} duration={3} view="page_1" fit="fill" representation="vector" inputs={{ title: "Hi", dark: true }} x={10} /></track></video>);`;
  const cut = runCodeSource({ path: "N.vid.tsx", source: tsx, inputs: {} }).graph;
  const r = writeBackVideo("", emptyVideo("N"), cut, "N");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(r.text, /<composition\s+src="parts\/Intro.vid.tsx"\s+name="Open"\s+start=\{0\}\s+in=\{0.5\}\s+out=\{2.5\}\s+speed=\{2\}\s+inputs=\{\{ hue: 30 \}\}/);
  assert.match(r.text, /<artboard\s+src="Poster.draw.tsx"\s+start=\{2\}\s+duration=\{3\}\s+view="page_1"\s+fit="fill"\s+representation="vector"\s+inputs=\{\{ title: "Hi", dark: true \}\}/);
  assert.equal(videoMeaning(runCodeSource({ path: "N.vid.tsx", source: r.text, inputs: {} }).graph), videoMeaning(cut));
  const python = `
import json
from commandagi.design.media import video, track, composition, artboard, transition, declare_video
print(json.dumps(declare_video(video(
  track(composition(transition(kind="crossDissolve", duration=0.5), src="parts/Intro.vid.tsx", name="Open", start=0, in_=0.5, out=2.5, speed=2, inputs={"hue": 30}, opacity=0.8),
        artboard(src="Poster.draw.tsx", start=2, duration=3, view="page_1", fit="fill", representation="vector", inputs={"title": "Hi", "dark": True}, x=10), name="V1"),
  name="N"))))
`;
  const sdk = fileURLToPath(new URL("../../../../sdk/python", import.meta.url));
  const out = spawnSync("python3", ["-c", python], { env: { ...process.env, PYTHONPATH: sdk }, encoding: "utf8" });
  if (out.error) return t.skip("no python3 here");
  assert.equal(out.status, 0, out.stderr);
  const strip = (g: unknown) => JSON.parse(JSON.stringify(g, (k, v) => (k === "meta" && v && typeof v === "object" && ("source" in v || "sources" in v) ? undefined : v)));
  assert.deepEqual(strip(JSON.parse(out.stdout)), strip(cut));
});

test("the shipped trailer nests the shipped cut and draws the shipped card: the editor's resolvers load both", async () => {
  const dir = new URL("../../../../working/home+user-commandagi+examples/media/code/", import.meta.url);
  const read = async (p: string) => {
    try {
      return new Uint8Array(readFileSync(new URL(p, dir)));
    } catch {
      return null;
    }
  };
  const run = async (path: string, source: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const trailer = await run("Trailer.vid.tsx", new TextDecoder().decode((await read("Trailer.vid.tsx"))!));
  const r = await videoInstanceResolver(trailer, read, { self: "Trailer.vid.tsx", run });
  assert.deepEqual(r.refused, []);
  const cut = r.get({ path: "Balcony.vid.tsx" });
  assert.equal(cut && graphToProject(cut.graph).project.name, "Balcony");
  const clip = Object.values(trailer.nodes).find((n) => n.inputs.kind === "renderable")!;
  const draw = await videoArtboardResolver(r.graphs, read, { run });
  assert.ok(draw((clip.inputs.renderable as { ref: RenderableRef }).ref), "the card's page resolves to a scene");
  assert.equal(draw({ locator: "Missing.draw.tsx" }), null, "a drawing that is not there is a broken link, not an empty page");
  const w = writeBackVideo("", emptyVideo("Trailer"), trailer, "Trailer");
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.equal(videoMeaning(runCodeSource({ path: "Trailer.vid.tsx", source: w.text, inputs: {} }).graph), videoMeaning(trailer), "written from an empty file, it declares the same trailer");
});

test("the editor's resolver loads nested videos by their path from the file that names them, and refuses a cycle by its chain", async () => {
  const files: Record<string, string> = {
    "A.vid.tsx": `export default () => (<video name="A"><track name="V1"><composition src="parts/B.vid.tsx" start={0} out={1} /></track></video>);`,
    "parts/B.vid.tsx": `export default () => (<video name="B"><track name="V1"><composition src="C.vid.tsx" start={0} out={1} /><artboard src="../Poster.draw.tsx" start={0} duration={1} /></track></video>);`,
    "parts/C.vid.tsx": `export default () => (<video name="C"><track name="V1"><composition src="../A.vid.tsx" start={0} out={1} /></track></video>);`,
    "parts/D.vid.tsx": `export default () => (<video name="D"><track name="V1"><composition src="C.vid.tsx" start={0} out={1} /></track></video>);`,
  };
  const read = async (p: string) => (files[p] !== undefined ? new TextEncoder().encode(files[p]) : null);
  const run = async (path: string, source: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const a = await run("A.vid.tsx", files["A.vid.tsx"]!);
  const r = await videoInstanceResolver(a, read, { self: "A.vid.tsx", run });
  assert.deepEqual(r.refused, ["A.vid.tsx → parts/B.vid.tsx → parts/C.vid.tsx → A.vid.tsx"]);
  assert.ok(r.get({ path: "parts/B.vid.tsx" }), "B is loaded");
  assert.ok(r.get({ path: "parts/C.vid.tsx" }), "C is named relative to B, and loaded");
  assert.equal(r.get({ path: "A.vid.tsx" }), undefined, "the composition that leads back to A is not loaded");
  const art = Object.values(r.graphs[1]!.nodes).find((n) => n.inputs.kind === "renderable")!;
  assert.equal((art.inputs.renderable as { ref: { locator: string } }).ref.locator, "Poster.draw.tsx", "an artboard of B is named relative to A");
  const b = await run("parts/B.vid.tsx", files["parts/B.vid.tsx"]!);
  assert.deepEqual(await compositionCycles(b, "parts/B.vid.tsx", "A.vid.tsx", read, { run }), ["A.vid.tsx → parts/B.vid.tsx → parts/C.vid.tsx → A.vid.tsx"], "nesting B in A is refused before it is placed");
  assert.deepEqual(await compositionCycles(b, "parts/B.vid.tsx", "parts/C.vid.tsx", read, { run }), ["parts/C.vid.tsx → parts/B.vid.tsx → parts/C.vid.tsx"], "B nests C");
  const d = await run("parts/D.vid.tsx", files["parts/D.vid.tsx"]!);
  assert.deepEqual(await compositionCycles(d, "parts/D.vid.tsx", "Other.vid.tsx", read, { run }), [], "a cycle below the nested video that leaves the document out is that video's own");
  assert.deepEqual(await compositionCycles(await run("Intro.vid.tsx", INTRO), "Intro.vid.tsx", "A.vid.tsx", read, { run }), [], "a video that nests nothing may be nested");
});

test("fit to fill: an empty file takes a four-point edit as a clip at the rate that fills the program's range", () => {
  let text = "";
  let declared = run(text);
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(emptyVideo("Balcony"), {});
  store.getState().addAssets([
    { id: "v1", kind: "video", name: "take.mp4", url: "blob:v1", path: "media/take.mp4", duration: 8, width: 64, height: 36, hasAudio: false },
  ]);
  const step = (edit: (s: EditorStore) => void) => {
    edit(store);
    const next = store.getState().graph;
    const r = writeBackVideo(text, declared, next, "Balcony");
    if (r.kind !== "ok") assert.fail(r.reason);
    text = r.text;
    const evaluated = run(text);
    assert.equal(videoMeaning(evaluated), videoMeaning(next), "the file declares what the editor shows");
    declared = adoptVideoIds(evaluated, next);
  };
  step((s) => {
    const st = s.getState();
    st.openSource("v1");
    st.markSourceIn(1);
    st.markSourceOut(7); // 6 s of source
    st.setRangeIn(0);
    st.setRangeOut(2); // 2 s of program
    assert.equal(st.editSource("fit"), true);
  });
  // The fourth point is what it costs: the clip plays 6 s of source in 2 s of program, and the file says the rate.
  assert.match(text, /<clip src="media\/take\.mp4" start=\{0\} in=\{1\} out=\{7\} speed=\{3\} \/>/);
});

test("a video's picture and sound patched to two tracks: an empty file takes them as two clips with one link", () => {
  let text = "";
  let declared = run(text);
  const store = createEditorStore();
  store.getState().loadGraphWithAssets(emptyVideo("Balcony"), {});
  store.getState().addAssets([
    { id: "v1", kind: "video", name: "take.mp4", url: "blob:v1", path: "media/take.mp4", duration: 8, width: 64, height: 36, hasAudio: true },
  ]);
  const step = (edit: (s: EditorStore) => void) => {
    edit(store);
    const next = store.getState().graph;
    const r = writeBackVideo(text, declared, next, "Balcony");
    if (r.kind !== "ok") assert.fail(r.reason);
    text = r.text;
    const evaluated = run(text);
    assert.equal(videoMeaning(evaluated), videoMeaning(next), "the file declares what the editor shows");
    declared = adoptVideoIds(evaluated, next);
  };
  const audio = () => store.getState().project.tracks.find((t) => t.kind === "audio")!;
  step((s) => {
    const st = s.getState();
    st.openSource("v1");
    st.markSourceIn(2);
    st.markSourceOut(5);
    st.setTarget("audio", audio().id);
    assert.equal(st.editSource("overwrite"), true);
  });
  // The picture is silent (its sound is the other clip); the two name one link.
  assert.match(text, /<clip src="media\/take\.mp4" link="L1" start=\{0\} in=\{2\} out=\{5\} volume=\{0\} \/>/);
  assert.match(text, /kind="audio">\n\s+<clip src="media\/take\.mp4" link="L1" start=\{0\} in=\{2\} out=\{5\} \/>/);
  // A second pair, inserted before the first: the first moves later and keeps its link; the new one is L2.
  step((s) => {
    const st = s.getState();
    st.openSource("v1");
    st.markSourceIn(0);
    st.markSourceOut(1);
    st.setCurrentTime(0);
    assert.equal(st.editSource("insert"), true);
  });
  assert.equal((text.match(/link="L2" start=\{0\} in=\{0\} out=\{1\}/g) ?? []).length, 2);
  assert.equal((text.match(/link="L1" start=\{1\} in=\{2\} out=\{5\}/g) ?? []).length, 2);
  // The timeline's edits of a pair, each written back and read again: a move and a trim of the sound take the picture
  // with them; a razor cut names the right parts L3; unlink frees them, and link joins them again.
  const pair = (link: string) => store.getState().project.tracks.flatMap((t) => t.clips).filter((c) => c.link === link);
  step((s) => s.getState().moveClip(pair("L1").find((c) => c.kind === "audio")!.id, audio().id, 2));
  assert.equal((text.match(/link="L1" start=\{2\} in=\{2\} out=\{5\}/g) ?? []).length, 2, `the pair moved:\n${text}`);
  step((s) => s.getState().trimClip(pair("L1")[0]!.id, "end", -1));
  assert.equal((text.match(/link="L1" start=\{2\} in=\{2\} out=\{4\}/g) ?? []).length, 2, `the pair trimmed:\n${text}`);
  step((s) => {
    s.getState().selectClip(pair("L1")[0]!.id);
    s.getState().splitAt(3);
  });
  assert.equal((text.match(/link="L1" start=\{2\} in=\{2\} out=\{3\}/g) ?? []).length, 2, `the left parts keep L1:\n${text}`);
  assert.equal((text.match(/link="L3" start=\{3\} in=\{3\} out=\{4\}/g) ?? []).length, 2, `the right parts are L3:\n${text}`);
  step((s) => {
    s.getState().selectClip(pair("L3")[0]!.id);
    s.getState().unlinkSelected();
  });
  assert.equal((text.match(/link="L3"/g) ?? []).length, 0, `unlinked:\n${text}`);
  assert.equal((text.match(/<clip src="media\/take\.mp4" start=\{3\} in=\{3\} out=\{4\}/g) ?? []).length, 2);
  step((s) => {
    const right = s.getState().project.tracks.flatMap((t) => t.clips).filter((c) => c.start === 3);
    s.getState().selectClip(right[0]!.id);
    s.getState().selectClip(right[1]!.id, true);
    s.getState().linkSelected();
  });
  assert.equal((text.match(/start=\{3\} in=\{3\} out=\{4\}[^>]*link="L3"/g) ?? []).length, 2, `linked again:\n${text}`);
  step((s) => {
    s.getState().selectClip(pair("L2")[1]!.id);
    s.getState().deleteSelected();
  });
  assert.equal((text.match(/link="L2"/g) ?? []).length, 0, `the L2 pair deleted:\n${text}`);
});

// ── The video's own artboards and the overrides on them ───────────────────────────────────────────────────────────

const VERTICAL = { name: "Vertical", width: 360, height: 640 };
/** The cut with a 9:16 artboard, as the editor's Add artboard writes it. */
const withVertical = () => written(BALCONY, (s) => assert.equal(s.getState().addArtboard(VERTICAL), true));
const titleOf = (s: EditorStore) => trackOf(s, "V1").clips.find((c) => c.kind === "text")!;

test("a video's own artboard is an <artboard name width height> in the <video>; resized and removed in place", () => {
  const vertical = withVertical();
  assert.equal(vertical, replaced(BALCONY, `    <marker name="Sky" time={2} />\n`, `    <marker name="Sky" time={2} />\n    <artboard name="Vertical" width={360} height={640} />\n`));
  const { store } = opened(vertical);
  assert.deepEqual(store.getState().project.artboards, [VERTICAL]);
  store.getState().setActiveArtboard("Vertical");
  assert.deepEqual([store.getState().project.settings.width, store.getState().project.settings.height], [360, 640], "the monitor shows the artboard's frame");
  const taller = written(vertical, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().setProjectSettings({ height: 720 });
  });
  assert.equal(taller, replaced(vertical, `height={640}`, `height={720}`), "on an artboard its size is the artboard's; the video keeps its own");
  assert.equal(opened(vertical).store.getState().addArtboard({ ...VERTICAL, width: 1 }), false, "a name is taken once");
  const gone = written(vertical, (s) => s.getState().removeArtboard("Vertical"));
  assert.equal(gone, BALCONY);
});

test("an edit made on an artboard is an <override> in the clip: the title reframed there only; changed, reset and removed in place", () => {
  const vertical = withVertical();
  const reframed = written(vertical, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().setClipTransform(titleOf(s).id, { y: 200, scaleX: 0.8 });
  });
  assert.equal(
    reframed,
    replaced(vertical, `        <keyframe property="opacity" time={0.5} value={1} easing="easeOut" />\n`, `        <keyframe property="opacity" time={0.5} value={1} easing="easeOut" />\n        <override artboard="Vertical" y={200} scaleX={0.8} />\n`),
  );
  const { store } = opened(reframed);
  assert.equal(titleOf(store).transform.y, 0, "the video's own frame keeps the title where it was");
  assert.deepEqual(titleOf(store).overrides, { Vertical: { transform: { y: 200, scaleX: 0.8 } } });
  store.getState().setActiveArtboard("Vertical");
  assert.equal(titleOf(store).transform.y, 200, "the artboard shows its own place");

  // Another field on the same artboard is an attribute of the same override; one set back to the title's own leaves it.
  const bigger = written(reframed, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().setClipText(titleOf(s).id, { fontSize: 64 });
    s.getState().setClipTransform(titleOf(s).id, { scaleX: 1 });
  });
  assert.equal(bigger, replaced(reframed, `<override artboard="Vertical" y={200} scaleX={0.8} />`, `<override artboard="Vertical" y={200} fontSize={64} />`));
  const reset = written(bigger, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().resetClipOverride(titleOf(s).id, ["transform.y"]);
  });
  assert.equal(reset, replaced(bigger, `<override artboard="Vertical" y={200} fontSize={64} />`, `<override artboard="Vertical" fontSize={64} />`));
  const none = written(reset, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().resetClipOverride(titleOf(s).id);
  });
  assert.equal(none, vertical, "the last override gone, its element goes");

  // With no artboard chosen an edit changes the clip on every artboard, as before.
  const own = written(reframed, (s) => s.getState().setClipTransform(titleOf(s).id, { x: 40 }));
  assert.match(own, /<title text="Balcony, at dusk" start=\{0\} duration=\{2\} fontSize=\{48\} x=\{40\}>/);
  assert.match(own, /<override artboard="Vertical" y=\{200\} scaleX=\{0.8\} \/>/);
});

test("an effect's param and another media file on an artboard: an <override> in the effect, and src in the clip's", () => {
  const vertical = withVertical();
  const drop = { id: "drop", kind: "image" as const, name: "drop.png", url: "blob:drop", path: "media/drop.png", duration: 0, width: 8, height: 8, hasAudio: false };
  const text = written(vertical, (s) => {
    s.getState().setActiveArtboard("Vertical");
    const sky = clipNamed(s, "sky.png");
    s.getState().editClip(sky.id, (c) => void (c.effects[0]!.params.amount = 0.6));
    s.getState().addAssets([drop]);
    assert.equal(s.getState().replaceClipMedia(sky.id, "drop"), true);
  });
  assert.match(text, /<effect type="vignette" amount=\{0.3\} radius=\{0.8\}>\s*<override artboard="Vertical" amount=\{0.6\} \/>\s*<\/effect>/);
  assert.match(text, /<override artboard="Vertical" src="media\/drop.png" \/>/);
  assert.match(text, /<clip src="media\/sky.png" start=\{2\} duration=\{3\}>/, "the clip keeps its own file and length");
  const { store } = opened(text);
  const sky = clipNamed(store, "sky.png");
  assert.equal(sky.effects[0]!.params.amount, 0.3);
  store.getState().setActiveArtboard("Vertical");
  const there = clipNamed(store, "sky.png");
  assert.equal(there.effects[0]!.params.amount, 0.6);
  assert.equal(store.getState().assets[there.assetId!]?.path, "media/drop.png", "the artboard shows the other file");
  // Removing the artboard takes every override that names it.
  const gone = written(text, (s) => s.getState().removeArtboard("Vertical"));
  assert.equal(gone, BALCONY);
});

test("a cut with artboards and overrides, written from an empty file, runs back to the same video; the Python SDK declares it alike", (t) => {
  const tsx = `export default () => (<video name="N" width={1920} height={1080}><track name="V1"><clip src="media/wide.mp4" start={0} in={0} out={4}><effect type="vignette" amount={0.3}><override artboard="Vertical" amount={0.6} /></effect><override artboard="Vertical" src="media/tall.mp4" /></clip><title text="Hi" start={4} duration={2} y={300}><override artboard="Vertical" y={700} scaleX={0.8} fontSize={64} cropLeft={0.1} /><override artboard="Square" opacity={0.5} /></title></track><artboard name="Vertical" width={1080} height={1920} /><artboard name="Square" width={1080} height={1080} /></video>);`;
  const cut = runCodeSource({ path: "N.vid.tsx", source: tsx, inputs: {} }).graph;
  const r = writeBackVideo("", emptyVideo("N"), cut, "N");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(r.text, /<artboard name="Vertical" width=\{1080\} height=\{1920\} \/>/);
  assert.match(r.text, /<override artboard="Vertical" y=\{700\} scaleX=\{0.8\} cropLeft=\{0.1\} fontSize=\{64\} \/>/);
  assert.equal(videoMeaning(runCodeSource({ path: "N.vid.tsx", source: r.text, inputs: {} }).graph), videoMeaning(cut));
  const python = `
import json
from commandagi.design.media import video, track, clip, title, effect, override, artboard, declare_video
print(json.dumps(declare_video(video(
  track(clip(effect(override(artboard="Vertical", amount=0.6), type="vignette", amount=0.3), override(artboard="Vertical", src="media/tall.mp4"), src="media/wide.mp4", start=0, in_=0, out=4),
        title(override(artboard="Vertical", y=700, scale_x=0.8, font_size=64, crop_left=0.1), override(artboard="Square", opacity=0.5), text="Hi", start=4, duration=2, y=300), name="V1"),
  artboard(name="Vertical", width=1080, height=1920), artboard(name="Square", width=1080, height=1080),
  name="N", width=1920, height=1080))))
`;
  const sdk = fileURLToPath(new URL("../../../../sdk/python", import.meta.url));
  const out = spawnSync("python3", ["-c", python], { env: { ...process.env, PYTHONPATH: sdk }, encoding: "utf8" });
  if (out.error) return t.skip("no python3 here");
  assert.equal(out.status, 0, out.stderr);
  const strip = (g: unknown) => JSON.parse(JSON.stringify(g, (k, v) => (k === "meta" && v && typeof v === "object" && ("source" in v || "sources" in v) ? undefined : v)));
  assert.deepEqual(strip(JSON.parse(out.stdout)), strip(cut));
});

/** The cut with a 9:16 artboard and the title reframed on it. */
const reframedOnVertical = () =>
  written(withVertical(), (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().setClipTransform(titleOf(s).id, { y: 200, scaleX: 0.8 });
  });

test("an artboard renamed: its <artboard name> and every <override artboard> that names it, in place", () => {
  const reframed = reframedOnVertical();
  const renamed = written(reframed, (s) => {
    s.getState().setActiveArtboard("Vertical");
    assert.equal(s.getState().renameArtboard("Vertical", "Story"), true);
    assert.equal(s.getState().activeArtboard, "Story", "the chosen artboard keeps being chosen under its new name");
  });
  assert.equal(renamed, replaced(replaced(reframed, `<artboard name="Vertical"`, `<artboard name="Story"`), `<override artboard="Vertical"`, `<override artboard="Story"`));
  const { store } = opened(renamed);
  assert.deepEqual(titleOf(store).overrides, { Story: { transform: { y: 200, scaleX: 0.8 } } });
  assert.equal(store.getState().renameArtboard("Story", "Story"), false, "the same name is no rename");
  assert.equal(store.getState().renameArtboard("Square", "X"), false, "no artboard of that name");
  store.getState().addArtboard({ name: "Square", width: 360, height: 360 });
  assert.equal(store.getState().renameArtboard("Story", "Square"), false, "a name is taken once");
});

test("a keyframed property edited on an artboard: its keys go into the <override>, and on that artboard the property follows them", () => {
  const vertical = withVertical();
  const keyed = written(vertical, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().addKeyframeAt(titleOf(s).id, "opacity", 0.5, 0.4);
  });
  assert.match(
    keyed,
    /<keyframe property="opacity" time=\{0.5\} value=\{1\} easing="easeOut" \/>\n\s+<override artboard="Vertical">\n\s+<keyframe property="opacity" time=\{0\} value=\{0\} \/>\n\s+<keyframe property="opacity" time=\{0.5\} value=\{0.4\}[^/]*\/>\n\s+<\/override>/,
    keyed,
  );
  const { store } = opened(keyed);
  const ownKeys = (c: { keyframes?: { property: string; keys: { value: number }[] }[] }) => c.keyframes?.find((t) => t.property === "opacity")?.keys.map((k) => k.value);
  assert.deepEqual(ownKeys(titleOf(store)), [0, 1], "the video's own frame keeps the title's keys");
  store.getState().setActiveArtboard("Vertical");
  assert.deepEqual(ownKeys(titleOf(store)), [0, 0.4], "the artboard follows its own keys");
  // A key changed again on the artboard changes the override's keys; reset takes them off.
  const again = written(keyed, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().addKeyframeAt(titleOf(s).id, "opacity", 0.5, 0.7);
  });
  assert.equal(again, replaced(keyed, `value={0.4}`, `value={0.7}`));
  const reset = written(again, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().resetClipOverride(titleOf(s).id, ["keyframes.opacity"]);
  });
  assert.equal(reset, vertical, "the keys reset, the override goes");
  // With no artboard chosen a key is the clip's on every artboard.
  const own = written(keyed, (s) => s.getState().addKeyframeAt(titleOf(s).id, "opacity", 1, 0.9));
  assert.match(own, /<\/override>\n\s+<keyframe property="opacity" time=\{1\} value=\{0.9\}[^/]*\/>\n\s+<\/title>/, "the clip's new key, after the override");
});

test("a shape's fill and an artboard clip's drawing inputs on an artboard are attributes of its <override>", () => {
  const shaped = written(withVertical(), (s) => void s.getState().addShapeClip(trackOf(s, "V1").id, 5, { kind: "rect", fill: "#ff0000" }));
  const green = written(shaped, (s) => {
    s.getState().setActiveArtboard("Vertical");
    const shape = trackOf(s, "V1").clips.find((c) => c.kind === "shape")!;
    s.getState().editClip(shape.id, (c) => void Object.assign(c.sticker!, { fill: "#00ff00", strokeWidth: 3 }));
  });
  assert.match(green, /<shape kind="rect"[^>]*fill="#ff0000"[^>]*>\n\s+<override artboard="Vertical" fill="#00ff00" strokeWidth=\{3\} \/>\n\s+<\/shape>/, green);
  const { store } = opened(green);
  const shapeOf = (s: EditorStore) => trackOf(s, "V1").clips.find((c) => c.kind === "shape")!;
  assert.equal(shapeOf(store).sticker?.fill, "#ff0000");
  store.getState().setActiveArtboard("Vertical");
  assert.equal(shapeOf(store).sticker?.fill, "#00ff00");

  const placed = written(withVertical(), (s) => s.getState().addArtboardClip(trackOf(s, "V1").id, 5, { ...POSTER, ref: { ...POSTER.ref, overrides: { title: "Wide" } } }, "Poster.draw.tsx"));
  const tall = written(placed, (s) => {
    s.getState().setActiveArtboard("Vertical");
    s.getState().setArtboardInput(clipNamed(s, "Poster.draw.tsx").id, "title", "Tall");
  });
  assert.equal(
    tall,
    replaced(placed, `<artboard src="Poster.draw.tsx" start={5} duration={5} inputs={{ title: "Wide" }} />`, `<artboard src="Poster.draw.tsx" start={5} duration={5} inputs={{ title: "Wide" }}>\n        <override artboard="Vertical" inputs={{ title: "Tall" }} />\n      </artboard>`),
  );
  const back = opened(tall).store;
  assert.deepEqual(clipNamed(back, "Poster.draw.tsx").renderable?.ref.overrides, { title: "Wide" });
  back.getState().setActiveArtboard("Vertical");
  assert.deepEqual(clipNamed(back, "Poster.draw.tsx").renderable?.ref.overrides, { title: "Tall" });
});

test("a <composition artboard> names the other video's artboard it shows: written, changed and removed in place", () => {
  const sub = runCodeSource({ path: "Intro.vid.tsx", source: INTRO, inputs: {} }).graph;
  const nested = written(BALCONY, (s) => s.getState().importInstanceComposition({ path: "Intro.vid.tsx", name: "Intro.vid.tsx" }, { sub }));
  const refOf = (s: EditorStore) => s.getState().graph.nodes[instanceOf(s, clipNamed(s, "Intro").id)]!.inputs.__instance as Record<string, unknown>;
  const shows = (artboard: string | undefined) => (s: EditorStore) => s.getState().mutate((g) => setLiterals(g, instanceOf(s, clipNamed(s, "Intro").id), { __instance: { ...refOf(s), artboard } }));
  const vertical = written(nested, shows("Vertical"));
  assert.equal(vertical, replaced(nested, `out={2} />`, `out={2} artboard="Vertical" />`));
  assert.equal(written(vertical, shows("Square")), replaced(vertical, `artboard="Vertical"`, `artboard="Square"`));
  assert.equal(written(vertical, shows(undefined)), nested, "its own frame removes the attribute");
});

test("an agent's graph edit that sets an override's value back to the clip's own leaves no override saying it", () => {
  const reframed = reframedOnVertical();
  const { store, before } = opened(reframed);
  const id = titleOf(store).id;
  // Outside the store's update path: the graph edited as an agent's tool edits it.
  const g = editClipNode(before, id, (c) => void (c.overrides!.Vertical!.transform!.y = c.transform.y));
  assert.deepEqual((g.nodes[id]!.inputs as { overrides?: unknown }).overrides, { Vertical: { transform: { scaleX: 0.8 } } });
  const r = writeBackVideo(reframed, before, g, "Balcony");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(r.text, replaced(reframed, `<override artboard="Vertical" y={200} scaleX={0.8} />`, `<override artboard="Vertical" scaleX={0.8} />`));
  // The clip's own values set to what the override says: the override says nothing more, and goes.
  const same = updateClip(before, graphToProject(before).project, { clipId: id, patch: { transform: { y: 200, scaleX: 0.8 } } });
  assert.equal((same.nodes[id]!.inputs as { overrides?: unknown }).overrides, undefined);
});

test("a shape's look, an artboard clip's inputs, an override's keys and a composition's artboard, written from an empty file, run back; the Python SDK declares them alike", (t) => {
  const tsx = `export default () => (<video name="N" width={1920} height={1080}><track name="V1"><shape kind="ellipse" duration={2} fill="#ff0000"><override artboard="Square" fill="#00ff00" strokeWidth={4} /></shape><artboard src="Card.draw.tsx" start={2} duration={2} inputs={{ title: "Wide" }}><override artboard="Square" inputs={{ title: "Square" }} /></artboard><title text="Hi" start={4} duration={2}><keyframe property="transform.y" time={0} value={0} /><override artboard="Square" scaleX={0.5}><keyframe property="transform.y" time={0} value={100} /><keyframe property="transform.y" time={1} value={300} easing="easeOut" /></override></title><composition src="Inner.vid.tsx" start={6} out={2} artboard="Vertical" /></track><artboard name="Square" width={1080} height={1080} /></video>);`;
  const cut = runCodeSource({ path: "N.vid.tsx", source: tsx, inputs: {} }).graph;
  const r = writeBackVideo("", emptyVideo("N"), cut, "N");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.match(r.text, /<override artboard="Square" fill="#00ff00" strokeWidth=\{4\} \/>/);
  assert.match(r.text, /<override artboard="Square" inputs=\{\{ title: "Square" \}\} \/>/);
  assert.match(r.text, /<override artboard="Square" scaleX=\{0.5\}>\n\s+<keyframe property="transform.y" time=\{0\} value=\{100\} \/>/);
  assert.match(r.text, /<composition src="Inner.vid.tsx"[^>]* artboard="Vertical" \/>/);
  assert.equal(videoMeaning(runCodeSource({ path: "N.vid.tsx", source: r.text, inputs: {} }).graph), videoMeaning(cut));
  const python = `
import json
from commandagi.design.media import video, track, shape, artboard, title, keyframe, override, composition, declare_video
print(json.dumps(declare_video(video(
  track(shape(override(artboard="Square", fill="#00ff00", stroke_width=4), kind="ellipse", duration=2, fill="#ff0000"),
        artboard(override(artboard="Square", inputs={"title": "Square"}), src="Card.draw.tsx", start=2, duration=2, inputs={"title": "Wide"}),
        title(keyframe(property="transform.y", time=0, value=0),
              override(keyframe(property="transform.y", time=0, value=100), keyframe(property="transform.y", time=1, value=300, easing="easeOut"), artboard="Square", scale_x=0.5),
              text="Hi", start=4, duration=2),
        composition(src="Inner.vid.tsx", start=6, out=2, artboard="Vertical"), name="V1"),
  artboard(name="Square", width=1080, height=1080),
  name="N", width=1920, height=1080))))
`;
  const sdk = fileURLToPath(new URL("../../../../sdk/python", import.meta.url));
  const out = spawnSync("python3", ["-c", python], { env: { ...process.env, PYTHONPATH: sdk }, encoding: "utf8" });
  if (out.error) return t.skip("no python3 here");
  assert.equal(out.status, 0, out.stderr);
  const strip = (g: unknown) => JSON.parse(JSON.stringify(g, (k, v) => (k === "meta" && v && typeof v === "object" && ("source" in v || "sources" in v) ? undefined : v)));
  assert.deepEqual(strip(JSON.parse(out.stdout)), strip(cut));
});

test("a speaker track: its fader and its effects are written into the track; a turn's clip is the turns', so its edit is refused", () => {
  const pass = `{ take: "t", in: 10, out: 16, turns: [{ who: "A", from: 10, to: 11, says: "hi" }, { who: "A", from: 12, to: 13, says: "yo" }] }`;
  const text = `export default () => (
  <video name="Balcony" width={320} height={180} fps={30}>
    <track name="A1" kind="audio" speaker="A" turns={${pass}} src="media/tone.wav" volume={1.5}>
      <compressor threshold={-30} ratio={2.5} attack={0.005} release={0.2} />
    </track>
    <loudness target={-14} peak={-1} />
  </video>
);
`;
  const track = (s: EditorStore) => s.getState().project.tracks[0]!;
  assert.equal(written(text, (s) => s.getState().setTrackProp(track(s).id, { volume: 2 })), replaced(text, "volume={1.5}", "volume={2}"));
  const fx = written(text, (s) => s.getState().editTrackEffects(track(s).id, (l) => l.map((e) => ({ ...e, params: { ...e.params, threshold: -24 } }))));
  assert.equal(fx, replaced(text, "threshold={-30}", "threshold={-24}"));
  assert.match(refused(text, (s) => s.getState().editClip(track(s).clips[0]!.id, (c) => void (c.volume = 0.5))), /not written as an element/);
});
