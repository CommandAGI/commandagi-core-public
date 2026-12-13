// A VIDEO IN PYTHON AND IN RUST, EDITED WITH THE EDITOR'S OWN GESTURES — golden rewrites of the shipped
// `Balcony.vid.py` and `Balcony.vid.rs` (working/home+user-commandagi+examples/media/code) through the one write-back the TSX uses. Each case
// runs the file as the sandbox does (Pyodide; the local host's Rust compile), makes the edit through the editor's store
// (the timeline's move and trim, the inspector, a title from the library, an intro, delete), writes the edit back in
// the file's language, and checks the new text is the old one with the smallest change and that it runs to the edited
// video (the round trip). The refusals are the named cases: a title made by a loop, a computed start.
//
// Run:  cd packages/applets/video && node --import tsx --test src/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { createEditorStore, type EditorStore } from "./ui/state/store";
import { graphToProject } from "./graph";
import { videoMeaning, writeBackVideo } from "./code-source";
import type { MediaAsset } from "./types";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Balcony.vid.py", skip: skipPython },
  { lang: "rs" as const, file: "Balcony.vid.rs", skip: skipRust },
];

/** What probing the media beside the file says (a picture has no length; the tone is 1 s). */
const probed: Record<string, Partial<MediaAsset>> = { "media/sky.png": { duration: 0, width: 64, height: 36 }, "media/tone.wav": { duration: 1 } };
function assetsOf(g: OpGraph): Record<string, MediaAsset> {
  const { assets } = graphToProject(g);
  return Object.fromEntries(Object.values(assets).map((a) => [a.id, { ...a, url: `blob:${a.id}`, ...probed[a.path ?? ""] }]));
}
const trackOf = (s: EditorStore, name: string) => s.getState().project.tracks.find((t) => t.name === name)!;
const clipNamed = (s: EditorStore, name: string) => s.getState().project.tracks.flatMap((t) => t.clips).find((c) => c.name === name)!;

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/media/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const BALCONY = skip ? "" : readFileSync(path, "utf8");
  const run = async (text: string): Promise<OpGraph> => (await runCode(file, text)).graph;
  const edited = async (text: string, edit: (s: EditorStore) => void) => {
    const before = await run(text);
    const store = createEditorStore();
    store.getState().loadGraphWithAssets(before, assetsOf(before));
    edit(store);
    return { before, after: store.getState().graph, r: writeBackVideo(text, before, store.getState().graph, "Balcony", { language: lang }) };
  };
  const written = async (text: string, edit: (s: EditorStore) => void): Promise<string> => {
    const { after: next, r } = await edited(text, edit);
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(videoMeaning(await run(r.text)), videoMeaning(next), "the written file declares the edited video");
    return r.text;
  };
  const refused = async (text: string, edit: (s: EditorStore) => void): Promise<string> => {
    const { r } = await edited(text, edit);
    assert.equal(r.kind, "refused");
    return r.kind === "refused" ? r.reason : "";
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  /** An attribute as the language writes it, and the text between two of them. */
  const at = (k: string, v: string | number) => (lang === "py" ? `${k}=${v}` : `.${k}(${v})`);
  const sep = lang === "py" ? ", " : "";
  const attrs = (...kv: [string, string | number][]) => kv.map(([k, v]) => at(k, v)).join(sep);
  /** Attributes of a call written over several lines: rustfmt puts each chained method on a line of its own. */
  const chain = (...kv: [string, string | number][]) => (lang === "py" ? attrs(...kv) : kv.map(([k, v]) => at(k, v)).join("\n            "));

  test(`${file}: a clip dragged along the timeline rewrites its start, and nothing else`, { skip }, async () => {
    const text = await written(BALCONY, (s) => s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "V1").id, 2.5));
    assert.equal(text, replaced(BALCONY, chain(["src", `"media/sky.png"`], ["start", 2]), chain(["src", `"media/sky.png"`], ["start", 2.5])));
  });

  test(`${file}: trimming the head rewrites start and in; the inspector's volume is its literal`, { skip }, async () => {
    const head = await written(BALCONY, (s) => s.getState().trimClip(clipNamed(s, "tone.wav").id, "start", 0.3));
    assert.equal(head, replaced(BALCONY, attrs(["start", 0], ["in_", 0], ["out", 1]), attrs(["start", 0.3], ["in_", 0.3], ["out", 1])));
    const quieter = await written(BALCONY, (s) => s.getState().setClipProp(clipNamed(s, "tone.wav").id, { volume: 0.3 }));
    assert.equal(quieter, replaced(BALCONY, at("volume", 0.6), at("volume", 0.3)));
  });

  test(`${file}: a title from the library is a new element on its track; an intro is a new element, its name imported`, { skip }, async () => {
    const titled = await written(BALCONY, (s) => s.getState().addTextClip(trackOf(s, "V1").id, 6));
    const title = lang === "py" ? `title(text="Title", start=6, duration=5, font_size=32)` : `title([]).text("Title").start(6).duration(5)`;
    assert.ok(titled.includes(title), titled);
    assert.ok(titled.indexOf(title) > titled.indexOf("media/sky.png") && titled.indexOf(title) < titled.indexOf("Credits"), "after the last clip of V1");
    const intro = await written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.animIn = { preset: "rise", duration: 0.34 })));
    assert.ok(intro.includes(lang === "py" ? `intro(preset="rise", duration=0.34)` : `intro().attr("preset", "rise").duration(0.34)`), intro);
    assert.match(intro, lang === "py" ? /^from commandagi\.design\.media import .*\bintro\b/m : /^use commandagi::design::media::.*\bintro\b|^use commandagi::design::media::\*/m);
  });

  test(`${file}: a clip moved to another track takes its element with it, a comment inside and all`, { skip }, async () => {
    const comment = lang === "py" ? "            # The sky is cold.\n" : "                // The sky is cold.\n";
    const source = lang === "py" ? replaced(BALCONY, "        clip(\n", `        clip(\n${comment}`) : replaced(BALCONY, "            clip([\n", `            clip([\n${comment}`);
    // The move keeps the clip's start (2 s), so the clip only moved: its element is cut and written as the file had it.
    const moved = await written(source, (s) => s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "Credits").id, 2));
    assert.ok(moved.includes("The sky is cold."), "the comment inside the clip travels with it");
    assert.equal(moved.split("media/sky.png").length, 2, "the clip is written once, in the track it went to");
    assert.ok(moved.indexOf("The sky is cold.") > moved.indexOf("Balcony, at dusk"), "it left the V1 track");
    // Moved and also changed, its new values are written into the cut text: the comment stays.
    const changed = await written(source, (s) => {
      s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "Credits").id, 2);
      s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.effects[0]!.params.amount = 0.5));
    });
    assert.ok(changed.includes("The sky is cold."), "the comment stays in a moved and changed clip's cut text");
    assert.ok(changed.includes(at("amount", 0.5)), changed);
  });

  test(`${file}: delete removes the clip's line; a track left empty with its keywords on one line closes on one line`, { skip }, async () => {
    const gone = await written(BALCONY, (s) => {
      s.getState().selectClip(clipNamed(s, "tone.wav").id);
      s.getState().deleteSelected();
    });
    assert.ok(!gone.includes("tone.wav"), gone);
    // Python: `track(⏎ clip(…),⏎ name="A1", kind="audio",⏎)` becomes `track(name="A1", kind="audio")`. Rust: the track's
    // methods are on lines of their own, so its list stays open.
    assert.equal(gone.split("\n").length, BALCONY.split("\n").length - (lang === "py" ? 3 : 1), "the clip's line goes");
    if (lang === "py") assert.ok(gone.includes(`    track(name="A1", kind="audio"),\n`), gone);
  });

  test(`${file}: crop, a LUT, transition settings, effect order, audio effects and a bezier key are written in the file's language`, { skip }, async () => {
    const cropped = await written(BALCONY, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void (c.crop = { top: 0, right: 0, bottom: 0, left: 0.1 })));
    assert.ok(cropped.includes(lang === "py" ? "crop_left=0.1" : '.attr("cropLeft", 0.1)'), cropped);
    const graded = await written(BALCONY, (s) =>
      s.getState().editClip(clipNamed(s, "sky.png").id, (c) => {
        c.effects.unshift({ id: "lut", type: "lut", enabled: true, params: { amount: 0.8 }, src: "looks/teal.cube" });
        c.transitionIn = { kind: "crossDissolve", duration: 0.5, params: { align: "center" } };
      }),
    );
    assert.ok(
      graded.includes(lang === "py" ? 'align="center"' : '.attr("align", "center")') && graded.includes(at("src", `"looks/teal.cube"`)),
      graded,
    );
    assert.ok(graded.indexOf("looks/teal.cube") < graded.indexOf("vignette"), "the LUT is first in the stack");
    const swapped = await written(graded, (s) => s.getState().editClip(clipNamed(s, "sky.png").id, (c) => void c.effects.reverse()));
    assert.ok(swapped.indexOf("vignette") < swapped.indexOf("looks/teal.cube"), swapped);
    const sound = await written(BALCONY, (s) => {
      s.getState().editClip(clipNamed(s, "tone.wav").id, (c) => void (c.audioEffects = [{ id: "e", type: "eq", enabled: true, params: { lowGain: 3, midGain: 0, highGain: -2 } }]));
      s.getState().editTrackEffects(trackOf(s, "A1").id, () => [{ id: "c", type: "compressor", enabled: true, params: { threshold: -18, ratio: 3, attack: 0.01, release: 0.2 } }]);
      s.getState().editMasterEffects(() => [{ id: "r", type: "reverb", enabled: false, params: { decay: 1.5, mix: 0.2 } }]);
    });
    assert.match(sound, lang === "py" ? /\beq\(low_gain=3/ : /\beq\(\)\.attr\("lowGain", 3/);
    assert.match(sound, /compressor\(/);
    assert.match(sound, /reverb\(/);
    const curved = await written(BALCONY, (s) => s.getState().editClip(trackOf(s, "V1").clips[0]!.id, (c) => Object.assign(c.keyframes![0]!.keys[1]!, { easing: "bezier", bezier: [0.4, 0, 0.2, 1] })));
    assert.ok(curved.includes(lang === "py" ? "bezier=[0.4, 0, 0.2, 1]" : '.attr("bezier", [0.4, 0.0, 0.2, 1.0])'), curved);
  });

  test(`${file}: a nested composition and an artboard are written in the file's language, and run back to the same video`, { skip }, async () => {
    const intro = (await runCode("Intro.vid.tsx", `export default () => (<video name="Intro"><track name="V1"><title text="Hi" start={0} duration={2} /></track></video>);`)).graph;
    const nested = await written(BALCONY, (s) => s.getState().importInstanceComposition({ path: "Intro.vid.tsx", name: "Intro.vid.tsx" }, { sub: intro, overrides: { hue: 30 } }));
    assert.ok(nested.includes(lang === "py" ? `composition(src="Intro.vid.tsx", name="Intro", start=0, in_=0, out=2, inputs={"hue": 30})` : `composition([])`), nested);
    // What the file never writes as a method (`src`, `in`, `out`, `inputs`) is set by name.
    if (lang === "rs")
      assert.match(
        nested,
        /composition\(\[\]\)\s*\.src\("Intro\.vid\.tsx"\)\s*\.name\("Intro"\)\s*\.start\(0\)\s*\.in_\(0\)\s*\.out\(2\)\s*\.attr\("inputs",/,
      );
    assert.match(nested, lang === "py" ? /^from commandagi\.design\.media import .*\bcomposition\b/m : /^use commandagi::design::media::.*\bcomposition\b|^use commandagi::design::media::\*/m);
    const moved = await written(nested, (s) => s.getState().moveClip(clipNamed(s, "Intro").id, trackOf(s, "V3").id, 1));
    assert.ok(moved.includes(at("start", 1)), moved);
    const poster = { ref: { locator: "Poster.draw.tsx", fileKind: "drawing", representation: "auto" as const }, fit: "cover" as const };
    const art = await written(BALCONY, (s) => s.getState().addArtboardClip(trackOf(s, "V1").id, 5, poster, "Poster.draw.tsx"));
    assert.ok(art.includes(lang === "py" ? `artboard(src="Poster.draw.tsx", start=5, duration=5, fit="cover")` : `artboard([])`), art);
    if (lang === "rs")
      assert.match(art, /artboard\(\[\]\)\s*\.src\("Poster\.draw\.tsx"\)\s*\.start\(5\)\s*\.duration\(5\)\s*\.attr\("fit", "cover"\)/);
  });

  test(`${file}: a video's own artboard and a title reframed on it are written in the file's language, and run back`, { skip }, async () => {
    const vertical = await written(BALCONY, (s) => assert.equal(s.getState().addArtboard({ name: "Vertical", width: 360, height: 640 }), true));
    assert.ok(vertical.includes(lang === "py" ? `artboard(name="Vertical", width=360, height=640)` : `artboard([]).name("Vertical").width(360).height(640)`), vertical);
    const reframed = await written(vertical, (s) => {
      s.getState().setActiveArtboard("Vertical");
      const title = trackOf(s, "V1").clips.find((c) => c.kind === "text")!;
      s.getState().setClipTransform(title.id, { y: 200 });
      s.getState().setClipText(title.id, { fontSize: 64 });
    });
    assert.ok(reframed.includes(lang === "py" ? `override(artboard="Vertical", y=200, font_size=64)` : `override_([])`), reframed);
    if (lang === "rs") assert.match(reframed, /override_\(\[\]\)\s*\.attr\("artboard", "Vertical"\)\s*\.attr\("y", 200\)\s*\.font_size\(64\)/);
    assert.match(reframed, lang === "py" ? /^from commandagi\.design\.media import .*\boverride\b/m : /^use commandagi::design::media::\*/m);
    const back = await written(reframed, (s) => {
      s.getState().setActiveArtboard("Vertical");
      s.getState().resetClipOverride(trackOf(s, "V1").clips.find((c) => c.kind === "text")!.id);
    });
    // The element goes with its last value; the name it imported stays imported.
    assert.equal(lang === "py" ? back.replace(" override,", "") : back, vertical, "the override's element goes with its last value");
  });

  test(`${file}: an artboard renamed and a key made on it are written in the file's language, and run back`, { skip }, async () => {
    const vertical = await written(BALCONY, (s) => assert.equal(s.getState().addArtboard({ name: "Vertical", width: 360, height: 640 }), true));
    const keyed = await written(vertical, (s) => {
      s.getState().setActiveArtboard("Vertical");
      s.getState().addKeyframeAt(trackOf(s, "V1").clips.find((c) => c.kind === "text")!.id, "opacity", 0.5, 0.4);
    });
    // The override holds its artboard's keys as children, as a clip holds its own.
    if (lang === "py") assert.match(keyed, /override\(\s*keyframe\(property="opacity", time=0, value=0\),\s*keyframe\(property="opacity", time=0\.5, value=0\.4[^)]*\),\s*artboard="Vertical",?\s*\)/);
    else assert.match(keyed, /override_\(\[\s*keyframe\(\)\.property\("opacity"\)\.time\(0\)\.value\(0\),\s*keyframe\(\)\.property\("opacity"\)\.time\(0\.5\)\.value\(0\.4\)[^\n]*\s*\]\)\s*\.attr\("artboard", "Vertical"\)/);
    const renamed = await written(keyed, (s) => assert.equal(s.getState().renameArtboard("Vertical", "Story"), true));
    const said = (n: string) => (lang === "py" ? `artboard="${n}"` : `.attr("artboard", "${n}")`);
    const named = (n: string) => (lang === "py" ? `artboard(name="${n}"` : `artboard([]).name("${n}")`);
    assert.equal(renamed, replaced(replaced(keyed, named("Vertical"), named("Story")), said("Vertical"), said("Story")));
  });

  test(`${file}: an effect's keys and "no keys here" on an artboard are written in the file's language, and run back`, { skip }, async () => {
    const vertical = await written(BALCONY, (s) => assert.equal(s.getState().addArtboard({ name: "Vertical", width: 360, height: 640 }), true));
    const keyed = await written(vertical, (s) => {
      const clip = trackOf(s, "V1").clips.find((c) => c.kind === "text")!;
      s.getState().editClip(clip.id, (c) => void c.effects.push({ id: "fx_new", type: "vignette", enabled: true, params: { amount: 0.3 } }));
      const fx = trackOf(s, "V1").clips.find((c) => c.id === clip.id)!.effects[0]!;
      s.getState().addKeyframeAt(clip.id, `effect.${fx.id}.amount`, 0, 0.2);
      s.getState().addKeyframeAt(clip.id, "opacity", 0, 0.5);
    });
    const none = await written(keyed, (s) => {
      s.getState().setActiveArtboard("Vertical");
      const clip = trackOf(s, "V1").clips.find((c) => c.kind === "text")!;
      s.getState().clearKeyframes(clip.id, "opacity");
      s.getState().addKeyframeAt(clip.id, `effect.${clip.effects[0]!.id}.amount`, 0.5, 0.9);
    });
    if (lang === "py") assert.match(none, /no_keys=\["opacity"\]/);
    else assert.match(none, /\.no_keys\(\["opacity"\]\)|\.attr\("noKeys", /);
    assert.match(none, lang === "py" ? /override\(\s*keyframe\(param="amount"/ : /override_\(\[\s*keyframe\(\)\.param\("amount"\)/);
  });

  test(`${file}: refused by name: one title of a loop, a computed start`, { skip }, async () => {
    const credits = await refused(BALCONY, (s) => s.getState().moveClip(trackOf(s, "Credits").clips[1]!.id, trackOf(s, "Credits").id, 9));
    assert.match(credits, /the clip "Title" comes from the title\(…\) in line \d+, which runs 2 times \(a loop\)/);
    const computed = replaced(BALCONY, chain(["src", `"media/sky.png"`], ["start", 2]), chain(["src", `"media/sky.png"`], ["start", "1 + 1"]));
    const reason = await refused(computed, (s) => s.getState().moveClip(clipNamed(s, "sky.png").id, trackOf(s, "V1").id, 3));
    assert.match(reason, /the clip "sky.png"'s start is computed by `1 \+ 1` in line \d+; change it in the code/);
  });
}
