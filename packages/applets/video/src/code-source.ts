/**
 * A VIDEO WHOSE SOURCE OF TRUTH IS CODE — the edits the video editor makes, written back into the `.vid.tsx` that
 * declares it (docs/formats.md § code as the source of truth).
 *
 * The file runs in the sandbox and declares the editor's own graph (the SDK's `media.ts`: `<video>`, `<track>`,
 * `<clip src>`, `<composition src>`, `<artboard src>`, `<title>`, `<transition>`, `<intro>`, `<outro>`, `<effect>`, `<keyframe>`,
 * `<marker>`). Each node carries `meta.source`;
 * a clip carries the elements of its transition, effects and keyframes in `meta.sources`, the composite those of its
 * markers. The editor edits that graph with its timeline and inspector. `writeBackVideo` compares the timeline the
 * file declared with the edited one, clip by clip, and turns each difference into the smallest text edit: a moved
 * clip rewrites `start`, a trimmed one `start` and `in` or `out` (or `duration`), a new clip or title is a new
 * element after the last one on its track, a removed one loses its lines. A clip moved to another track is cut from
 * its track and written on the other as the file had it: its text, comments and the elements inside it travel with
 * it, and one that also changed has its new values written into the cut text. Media stay files named by path
 * relative to the code; nothing is inlined. So do the other videos a
 * video nests (a `<composition src>`: the clip whose source is a `video.instance` node) and the drawings whose pages
 * it shows (an `<artboard src>`: a `renderable` clip).
 *
 * Refused, by name, where the edit is made:
 *   - an attribute that is an expression, or that may come from a spread; an element in a loop (`.map`);
 *   - a clip whose media is not a file beside the code (a file dropped in from elsewhere): put it in the folder;
 *   - a composition that names this file (it would include itself);
 *   - what the vocabulary has no words for yet: motion trackers.
 *
 * PURE: text and graphs in, text or a refusal out.
 */
import { canonical, literals, type OpGraph } from "@commandagi/document/graph";
import { codeSource, refuse, type SourceElement } from "@commandagi/document/code/source";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import { CodeRefusal, keptInOrder, SourceEdits, writeBack, type CodeFile, type NewElement, type SourceOptions, type WriteBack, type Written } from "@commandagi/document/code/write-back";
import { graphToProject, precompClipMap, projectToGraph, VIDEO_OP, type SourceParams } from "./graph";
import { createProject } from "./project";
import { DEFAULT_BEZIER } from "./keyframes";
import { OVERRIDE_LOOK } from "./artboards";
import {
  DEFAULT_COLOR,
  DEFAULT_MIDI,
  DEFAULT_STICKER,
  DEFAULT_TEXT,
  DEFAULT_TRANSFORM,
  type AudioEffectInstance,
  type Clip,
  type EffectInstance,
  type EffectOverride,
  type Keyframe,
  type KeyframeTrack,
  type Marker,
  type MidiNote,
  type Project,
  type Track,
  type VideoArtboard,
} from "./types";

export type { WriteBack } from "@commandagi/document/code/write-back";

const EPS = 1e-6;
const round = (v: number) => Math.round(v / EPS) * EPS;
const same = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < EPS : canonical(rounded(a ?? null)) === canonical(rounded(b ?? null));
function rounded(v: unknown): unknown {
  if (typeof v === "number") return round(v);
  if (Array.isArray(v)) return v.map(rounded);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, rounded(x)]));
  return v;
}

const SETTINGS = { width: 1920, height: 1080, fps: 30, sampleRate: 48000, background: "#000000" } as const;
const TRACK_HEIGHT: Record<string, number> = { video: 64, audio: 48, midi: 56 };
const TRACK_FIELDS = ["name", "muted", "hidden", "locked", "volume", "height"] as const;
const LOOK = ["opacity", "volume", "blendMode", "fitMode"] as const;
const LOOK_DEFAULT: Record<string, unknown> = { opacity: 1, volume: 1, blendMode: "normal", fitMode: undefined };
/** What a clip holds that a video in code does not say; a change to one of these is refused by its name here. */
const UNSAID: Record<string, string> = {
  trackers: "motion trackers",
  followTrackerId: "tracker follow",
};
/** A clip's crop: each edge's attribute (a fraction of the picture; 0, the default, is not written). */
const CROP_PROPS = { top: "cropTop", right: "cropRight", bottom: "cropBottom", left: "cropLeft" } as const;
const cropOf = (c: Clip) => ({ top: c.crop?.top ?? 0, right: c.crop?.right ?? 0, bottom: c.crop?.bottom ?? 0, left: c.crop?.left ?? 0 });
/** A transition's settings and their values when not written. */
const TRANSITION_PARAMS: Record<string, string | number> = { align: "start", color: "#000000", shape: 0 };
/** A transition as it means: its kind, length and settings (a written default is the same as none). Null: no transition. */
function transitionMeaning(c: Clip) {
  const t = c.transitionIn;
  if (!t?.kind || t.kind === "none") return null;
  return { kind: t.kind, duration: t.duration, ...TRANSITION_PARAMS, ...(t.params ?? {}) };
}
/** A keyframe's curve, when its easing is "bezier" (one without its own is the default curve). */
const bezierOf = (k: Keyframe) => (k.easing === "bezier" ? (k.bezier ?? DEFAULT_BEZIER) : undefined);
/** An audio effect as the code writes it: its tag and attributes (a filter's mode is its engine type). */
const FILTERS = new Set(["lowpass", "highpass", "bandpass"]);
function audioWritten(e: AudioEffectInstance): { tag: string; attrs: [string, unknown][] } {
  const attrs: [string, unknown][] = [];
  let tag: string = e.type;
  if (FILTERS.has(e.type)) {
    tag = "filter";
    attrs.push(["mode", e.type], ["freq", e.params.frequency], ["q", e.params.q]);
  } else attrs.push(...Object.entries(e.params));
  if (!e.enabled) attrs.push(["enabled", false]);
  return { tag, attrs };
}
const audioMeaning = (list: AudioEffectInstance[] | undefined) => (list ?? []).map((e) => audioWritten(e));
const KINDS = new Set(["video", "audio", "image", "text", "shape", "adjustment", "midi", "renderable"]);
/** A clip's intro and outro (`<intro>`, `<outro>`): the field each sets, and its element. A preset "none" is no animation. */
const ANIMS = [
  ["animIn", "intro"],
  ["animOut", "outro"],
] as const;
const animOf = (c: Clip, k: "animIn" | "animOut") => (c[k] && c[k]!.preset !== "none" ? c[k]! : null);

/** The clips that hold no media: their element and the name a new one has (`createShapeClip` …). */
const SYNTHETIC: Record<string, { tag: string; name: string }> = {
  shape: { tag: "shape", name: "Sticker" },
  adjustment: { tag: "adjustment", name: "Adjustment" },
  midi: { tag: "midi", name: "MIDI" },
};
/** A shape's look when not written (the SDK's SHAPE_LOOK; its content is the star's glyph, else none). */
const SHAPE_LOOK: Record<string, unknown> = { fill: DEFAULT_STICKER.fill, stroke: DEFAULT_STICKER.stroke, strokeWidth: DEFAULT_STICKER.strokeWidth };
const shapeContent = (kind: string) => (kind === "star" ? DEFAULT_STICKER.content : "");
/** A shape clip's attributes: its kind always, the rest when not the default. */
function shapePairs(c: Clip): [string, unknown][] {
  const s = c.sticker ?? DEFAULT_STICKER;
  const out: [string, unknown][] = [["kind", s.kind]];
  if (s.content !== shapeContent(s.kind)) out.push(["content", s.content]);
  for (const [k, d] of Object.entries(SHAPE_LOOK)) if (!same((s as unknown as Record<string, unknown>)[k], d)) out.push([k, (s as unknown as Record<string, unknown>)[k]]);
  return out;
}
function midiPairs(c: Clip): [string, unknown][] {
  const m = c.midi ?? DEFAULT_MIDI;
  const out: [string, unknown][] = [];
  if (m.instrument !== DEFAULT_MIDI.instrument) out.push(["instrument", m.instrument]);
  if (!same(m.gain, DEFAULT_MIDI.gain)) out.push(["gain", m.gain]);
  return out;
}
const NOTE_FIELDS = ["pitch", "start", "duration", "velocity"] as const;
const noteElement = (n: MidiNote): NewElement => ({ tag: "note", props: NOTE_FIELDS.map((k) => [k, n[k]]) });
/** A shape's look and a midi clip's notes, as they mean (a note's id is not meaning; its place is). */
const stickerMeaning = (c: Clip) => (c.kind === "shape" ? { ...DEFAULT_STICKER, ...c.sticker } : null);
const midiMeaning = (c: Clip) =>
  c.kind === "midi" ? { instrument: c.midi?.instrument ?? DEFAULT_MIDI.instrument, gain: c.midi?.gain ?? DEFAULT_MIDI.gain, notes: (c.midi?.notes ?? []).map(({ id: _id, ...n }) => n) } : null;

/** Media files by asset id: the path each source node names. */
function mediaPaths(g: OpGraph): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of Object.values(g.nodes)) {
    if (n.type !== VIDEO_OP.source) continue;
    const sp = literals(n) as unknown as SourceParams;
    const path = sp.asset?.path ?? (sp.__asset?.kind === "file" ? sp.__asset.$file : undefined);
    if (sp.asset?.id && path) out.set(sp.asset.id, path);
  }
  return out;
}

const baseName = (path: string) => path.split("/").pop() ?? path;

/** A nested composition, as the code says it: the other video's file by path, the values it gives its parameters, and
 *  which of its own artboards it shows. */
interface Nested {
  src: string | null;
  inputs: Record<string, unknown>;
  artboard?: string;
}
/** What a video's clips name besides themselves: media files by asset id, nested compositions by clip id. */
interface Refs {
  media: Map<string, string>;
  nested: Map<string, Nested>;
}
function refsOf(g: OpGraph): Refs {
  const nested = new Map<string, Nested>();
  for (const [clipId, p] of Object.entries(precompClipMap(g))) nested.set(clipId, { src: p.ref.path ?? null, inputs: p.overrides, ...(p.ref.artboard !== undefined ? { artboard: p.ref.artboard } : {}) });
  return { media: mediaPaths(g), nested };
}
/** An artboard as the code says it: the drawing by path, its page, its fit and representation, the part of the page it
 *  shows, and the values it gives the drawing's parameters (`inputs`). The digest the editor keeps is the drawing's
 *  now, not meaning. */
function artboardMeaning(c: Clip) {
  if (c.kind !== "renderable") return null;
  const r = c.renderable;
  return {
    src: r?.ref.locator ?? "",
    view: r?.ref.view ?? null,
    representation: r?.ref.representation ?? ARTBOARD.representation,
    fit: r?.fit ?? ARTBOARD.fit,
    crop: r?.crop ?? null,
    inputs: r?.ref.overrides && Object.keys(r.ref.overrides).length ? { ...r.ref.overrides } : null,
  };
}
/** An artboard's attributes when not written (the SDK's ARTBOARD). */
const ARTBOARD = { fit: "contain", representation: "auto" } as const;
/** An artboard's attributes: the drawing, then each that is not its default (`crop` is the part of the page to show). */
function artboardPairs(c: Clip): [string, unknown][] {
  const m = artboardMeaning(c)!;
  if (!m.src) throw refuse("videoArtboardNoDrawing", { name: c.name }, c.id);
  const out: [string, unknown][] = [["src", m.src]];
  if (m.view !== null) out.push(["view", m.view]);
  if (m.fit !== ARTBOARD.fit) out.push(["fit", m.fit]);
  if (m.representation !== ARTBOARD.representation) out.push(["representation", m.representation]);
  if (m.crop) out.push(["crop", { x: m.crop.x, y: m.crop.y, width: m.crop.width, height: m.crop.height }]);
  if (m.inputs) out.push(["inputs", m.inputs]);
  return out;
}
/** A composition's file, or a refusal: one that is not a file beside the code, or that is this file. */
function nestedSrc(c: Clip, n: Nested, self: string | undefined): string {
  if (!n.src) throw refuse("videoCompositionNotFile", { name: c.name }, c.id);
  if (self && n.src.replace(/^\.\//, "") === baseName(self)) throw refuse("videoCompositionItself", { name: c.name, src: n.src }, c.id);
  return n.src;
}
const inputsAttr = (n: Nested) => (Object.keys(n.inputs).length ? { ...n.inputs } : undefined);
const unsaidOf = (c: Clip) =>
  Object.fromEntries(
    Object.keys(UNSAID)
      .map((k) => [k, (c as unknown as Record<string, unknown>)[k]] as const)
      .filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length)),
  );
const keyframeList = (c: Clip) => (c.keyframes ?? []).flatMap((t) => t.keys.map((k) => ({ property: t.property, key: k })));
const effectIndex = (c: Clip) => new Map((c.effects ?? []).map((e, i) => [e.id, i]));
/** A keyframe's property with an effect's id replaced by its place in the stack (ids are not meaning). */
const propertyMeaning = (c: Clip, property: string) => property.replace(/^effect\.([^.]+)\./, (m, id: string) => `effect.#${effectIndex(c).get(id) ?? id}.`);

// ── A clip on the video's own artboards ──

/**
 * A clip's override on artboard `name` as the code writes it: its attributes after `artboard`, in the SDK's order (its
 * look, transform, colour, crop, a title's text, then another media file's path as `src`). `media` names the files.
 */
function overridePairs(c: Clip, name: string, media: Map<string, string>, strict = true): [string, unknown][] {
  const o = c.overrides?.[name];
  if (!o) return [];
  const out: [string, unknown][] = [];
  for (const k of OVERRIDE_LOOK) if (o[k] !== undefined) out.push([k, o[k]]);
  const part = (values: Record<string, unknown> | undefined, keys: string[], prop: (k: string) => string = (k) => k) => {
    for (const k of keys) if (values?.[k] !== undefined) out.push([prop(k), values[k]]);
  };
  part(o.transform as Record<string, unknown> | undefined, Object.keys(DEFAULT_TRANSFORM));
  part(o.color as Record<string, unknown> | undefined, Object.keys(DEFAULT_COLOR));
  part(o.crop as Record<string, unknown> | undefined, Object.keys(CROP_PROPS), (k) => CROP_PROPS[k as keyof typeof CROP_PROPS]);
  if (c.kind === "text") part(o.text as Record<string, unknown> | undefined, Object.keys(DEFAULT_TEXT));
  if (c.kind === "shape") part(o.sticker as Record<string, unknown> | undefined, ["fill", "stroke", "strokeWidth"]);
  if (c.kind === "renderable" && o.inputs && Object.keys(o.inputs).length) out.push(["inputs", { ...o.inputs }]);
  if (o.assetId) {
    const path = media.get(o.assetId);
    if (!path && strict) throw refuse("videoClipMedia", { name: c.name }, c.id);
    out.push(["src", path ?? `#${o.assetId}`]);
  }
  const none = noKeysOf(o.keyframes, (p) => p);
  if (none.length) out.push(["noKeys", none]);
  return out;
}
/** What an override's tracks with no keys name (`noKeys`), each as the code says it. */
const noKeysOf = (tracks: readonly KeyframeTrack[] | undefined, named: (property: string) => string) => (tracks ?? []).filter((t) => !t.keys.length).map((t) => named(t.property));
const paramOf = (property: string) => property.replace(/^effect\.[^.]+\./, "");
/** A clip's own keys on artboard `name` (`<keyframe property>` in its `<override>`), as the code writes them. */
const overrideKeys = (c: Clip, name: string): NewElement[] =>
  (c.overrides?.[name]?.keyframes ?? []).flatMap((t) => t.keys.map((k) => keyframeElement({ property: t.property }, k)));
/** A clip's overrides as they mean: each artboard's attributes (an asset is its file) and its own keys. */
const clipOverridesMeaning = (c: Clip, media: Map<string, string>) =>
  Object.fromEntries(Object.keys(c.overrides ?? {}).sort().map((n) => [n, { ...Object.fromEntries(overridePairs(c, n, media, false)), keys: overrideKeys(c, n).map((k) => k.props) }]));
/** What an element is on one artboard as the code writes it: the `<override>`'s attributes and its keys. */
interface OverrideCode {
  pairs: [string, unknown][];
  keys: NewElement[];
}
/** An effect's override as the code writes it: `enabled`, its params, `noKeys`, and its keys of its params. */
function effectOverrideCode(o: EffectOverride): OverrideCode {
  const none = noKeysOf(o.keyframes, paramOf);
  return {
    pairs: [...(o.enabled !== undefined ? ([["enabled", o.enabled]] as [string, unknown][]) : []), ...Object.entries(o.params ?? {}), ...(none.length ? ([["noKeys", none]] as [string, unknown][]) : [])],
    keys: (o.keyframes ?? []).flatMap((t) => t.keys.map((k) => keyframeElement({ param: paramOf(t.property) }, k))),
  };
}
/** An effect's overrides as they mean: an id of a key or an effect is not meaning. */
const effectOverridesMeaning = (o: EffectInstance["overrides"]) =>
  o && Object.keys(o).length ? Object.fromEntries(Object.keys(o).sort().map((n) => { const c = effectOverrideCode(o[n]!); return [n, { pairs: c.pairs, keys: c.keys.map((k) => k.props) }]; })) : null;
const overrideElement = (name: string, o: OverrideCode): NewElement => ({ tag: "override", props: [["artboard", name], ...o.pairs], ...(o.keys.length ? { children: o.keys } : {}) });
/** The `<override>` elements a node holds under `prefix` (`override:`, `effectOverride:<effect>:`), by artboard. */
const sitesOf = (sources: Record<string, unknown>, prefix: string) => Object.fromEntries(Object.entries(sources).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
const artboardElement = (a: VideoArtboard): NewElement => ({ tag: "artboard", props: [["name", a.name], ["width", a.width], ["height", a.height]] });

/**
 * The artboards the edit renamed, old name → new: the video's artboards in the same places, at the same sizes, where
 * one's name changed to a name the video did not have. Everything else is a removal and an addition.
 */
function renamedArtboards(before: Project, after: Project): Map<string, string> {
  const out = new Map<string, string>();
  const b = before.artboards ?? [], a = after.artboards ?? [];
  if (a.length !== b.length) return out;
  const was = new Set(b.map((x) => x.name)), now = new Set(a.map((x) => x.name));
  b.forEach((x, i) => {
    const y = a[i]!;
    if (x.name !== y.name && !now.has(x.name) && !was.has(y.name) && same(x.width, y.width) && same(x.height, y.height)) out.set(x.name, y.name);
  });
  return out;
}

/** Write the edit of what an element (a clip, an effect) is on each artboard: `before` → `after`, by artboard; `sites`
 *  the `<override>` elements the file has, by artboard; `renames` the artboards renamed (an override that names one
 *  is kept and names the new name). */
function overridesEdit(
  w: SourceEdits,
  parent: { src: unknown; what: string; at: string },
  sites: Record<string, unknown>,
  beforeByOld: Record<string, OverrideCode>,
  after: Record<string, OverrideCode>,
  renames: ReadonlyMap<string, string>,
): void {
  const named = (n: string) => renames.get(n) ?? n;
  const before = Object.fromEntries(Object.entries(beforeByOld).map(([n, o]) => [named(n), o]));
  const at = Object.fromEntries(Object.entries(sites).map(([n, s]) => [named(n), s]));
  const said = (n: string) => `${parent.what}'s override on the artboard "${n}"`;
  for (const n of Object.keys(before)) if (!after[n]) w.remove(at[n], said(n), parent.at);
  for (const [old, n] of renames) if (sites[old] !== undefined && after[n]) w.setProp(sites[old], said(old), "artboard", n, parent.at);
  for (const [n, o] of Object.entries(after)) {
    if (!before[n]) {
      w.once(parent.src, parent.what, parent.at);
      w.insert(w.element(parent.src, parent.what, parent.at), null, overrideElement(n, o));
      continue;
    }
    const now = new Map(o.pairs), was = new Map(before[n]!.pairs);
    const attrs = [...new Set([...now.keys(), ...was.keys()])].filter((k) => !same(now.get(k), was.get(k)));
    const keys = JSON.stringify(o.keys) !== JSON.stringify(before[n]!.keys);
    if (attrs.length && keys) {
      // Both at once (a key made on what said "no keys here"): the element's attributes and its content meet, so it is written anew.
      w.remove(at[n], said(n), parent.at);
      w.once(parent.src, parent.what, parent.at);
      w.insert(w.element(parent.src, parent.what, parent.at), null, overrideElement(n, o));
      continue;
    }
    for (const k of attrs) w.setProp(at[n], said(n), k, now.get(k), parent.at);
    if (keys) w.replaceContent(at[n], said(n), o.keys, parent.at);
  }
}

function clipMeaning(c: Clip, refs: Refs) {
  const look = Object.fromEntries(LOOK.map((k) => [k, (c as unknown as Record<string, unknown>)[k] ?? LOOK_DEFAULT[k]]));
  return {
    kind: c.kind,
    src: c.assetId ? (refs.media.get(c.assetId) ?? `#${c.assetId}`) : null,
    composition: refs.nested.get(c.id) ?? null,
    artboard: artboardMeaning(c),
    name: c.name,
    link: c.link ?? null,
    start: c.start,
    duration: c.duration,
    inPoint: c.inPoint,
    speed: c.speed,
    ...look,
    transform: { ...DEFAULT_TRANSFORM, ...c.transform },
    color: { ...DEFAULT_COLOR, ...c.color },
    text: c.kind === "text" ? { ...DEFAULT_TEXT, ...c.text } : null,
    transitionIn: transitionMeaning(c),
    crop: cropOf(c),
    animIn: animOf(c, "animIn"),
    animOut: animOf(c, "animOut"),
    sticker: stickerMeaning(c),
    midi: midiMeaning(c),
    // A LUT is its file: the table read from it is the editor's.
    effects: (c.effects ?? []).map(({ id: _id, lut: _lut, overrides, ...e }) => ({ ...e, overrides: effectOverridesMeaning(overrides) })),
    overrides: clipOverridesMeaning(c, refs.media),
    audioEffects: audioMeaning(c.audioEffects),
    keyframes: keyframeList(c)
      .map(({ property, key }) => [propertyMeaning(c, property), key.time, key.value, key.easing, bezierOf(key) ?? null])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || (a[1] as number) - (b[1] as number)),
    unsaid: unsaidOf(c),
  };
}

/** What a video means, as one comparable value (the round trip's invariant: a written file declares the edited video). */
export function videoMeaning(g: OpGraph): string {
  const { project } = graphToProject(g);
  const refs = refsOf(g);
  return canonical(
    rounded({
      name: project.name,
      settings: project.settings,
      artboards: project.artboards ?? [],
      markers: (project.markers ?? []).map(({ id: _id, ...m }) => m),
      masterEffects: audioMeaning(project.masterEffects),
      tracks: project.tracks.map((t) => ({
        kind: t.kind,
        ...Object.fromEntries(TRACK_FIELDS.map((k) => [k, t[k]])),
        audioEffects: audioMeaning(t.audioEffects),
        // A track's clips mean the same in any order: each says when it plays.
        clips: [...t.clips].sort((a, b) => a.start - b.start).map((c) => clipMeaning(c, refs)),
      })),
    }),
  );
}

/**
 * What the editor shows for an empty file: a new project's empty tracks, as for a new `.vid.tsx`. The file says
 * nothing yet; its first edit writes the whole video, those tracks included.
 */
export function emptyVideo(name: string): OpGraph {
  const p = createProject(name);
  return projectToGraph({ ...p, id: `proj_${name.replace(/[^A-Za-z0-9_.-]+/g, "_")}`, tracks: p.tracks.map((t) => ({ ...t, id: `track_${t.name}` })), createdAt: 0, updatedAt: 0 });
}

/**
 * The evaluated graph with the ids of the edited one where both are the same thing (tracks and their clips by
 * position, effects, keyframes and markers by position, media by path), so the editor keeps its selection and its
 * loaded media when the file's run replaces the edit.
 */
export function adoptVideoIds(evaluated: OpGraph, edited: OpGraph): OpGraph {
  const E = graphToProject(evaluated).project, D = graphToProject(edited).project;
  const nodes = new Map<string, string>(); // node ids (tracks, clips, sources)
  const inner = new Map<string, string>(); // ids inside nodes (effects, keyframes, markers, assets)
  const pair = (m: Map<string, string>, from: string | undefined, to: string | undefined) => {
    if (from && to && from !== to) m.set(from, to);
  };
  const ep = mediaPaths(evaluated), dp = new Map([...mediaPaths(edited)].map(([id, p]) => [p, id]));
  for (const [id, path] of ep) {
    const to = dp.get(path);
    if (to) {
      pair(inner, id, to);
      pair(nodes, `src_${id}`, `src_${to}`);
    }
  }
  // A track's clips are paired in the order they play: the file writes them so, the editor keeps them as made.
  const playing = (clips: Clip[]) => [...clips].sort((a, b) => a.start - b.start);
  E.tracks.forEach((t, i) => {
    const d = D.tracks[i];
    if (!d) return;
    pair(nodes, t.id, d.id);
    (t.audioEffects ?? []).forEach((e, k) => pair(inner, e.id, d.audioEffects?.[k]?.id));
    const dClips = playing(d.clips);
    playing(t.clips).forEach((c, j) => {
      const dc = dClips[j];
      if (!dc) return;
      pair(nodes, c.id, dc.id);
      (c.effects ?? []).forEach((e, k) => pair(inner, e.id, dc.effects?.[k]?.id));
      (c.audioEffects ?? []).forEach((e, k) => pair(inner, e.id, dc.audioEffects?.[k]?.id));
      const dk = keyframeList(dc);
      keyframeList(c).forEach((k, n) => pair(inner, k.key.id, dk[n]?.key.id));
      (c.midi?.notes ?? []).forEach((n, k) => pair(inner, n.id, dc.midi?.notes[k]?.id));
    });
  });
  (E.markers ?? []).forEach((m, i) => pair(inner, m.id, D.markers?.[i]?.id));
  (E.masterEffects ?? []).forEach((e, i) => pair(inner, e.id, D.masterEffects?.[i]?.id));
  if (!nodes.size && !inner.size) return evaluated;
  const taken = new Set(Object.keys(evaluated.nodes).filter((id) => !nodes.has(id)));
  for (const [from, to] of [...nodes]) if (taken.has(to)) nodes.delete(from);
  const id = (x: string) => nodes.get(x) ?? x;
  const val = (x: string) => inner.get(x) ?? x;
  const deep = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") {
      if (key === "id" || key === "assetId") return val(v);
      if (key === "property") return v.replace(/^effect\.([^.]+)\./, (_m, fx: string) => `effect.${val(fx)}.`);
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => deep(x));
    if (v && typeof v === "object") {
      const w = v as { wire?: { node: string; port: string } };
      if (w.wire && typeof w.wire.node === "string") return { ...w, wire: { ...w.wire, node: id(w.wire.node) } };
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, k)]));
    }
    return v;
  };
  const out: OpGraph["nodes"] = {};
  for (const n of Object.values(evaluated.nodes)) {
    // The composite's own `id` is the project's: it is not renamed.
    const inputs = Object.fromEntries(Object.entries(n.inputs).map(([k, v]) => [k, n.type === VIDEO_OP.composite && k === "id" ? v : deep(v, k)]));
    let meta = n.meta;
    const held = meta?.sources as Record<string, unknown> | undefined;
    if (held) meta = { ...meta, sources: Object.fromEntries(Object.entries(held).map(([k, s]) => [/^(override|artboard):/.test(k) ? k : k.replace(/^([^:]+):([^:]*)/, (_m, kind: string, x: string) => `${kind}:${val(x)}`), s])) };
    out[id(n.id)] = { ...n, id: id(n.id), inputs, ...(meta ? { meta } : {}) };
  }
  return { ...evaluated, nodes: out, ...(evaluated.outputs ? { outputs: evaluated.outputs.map(id) } : {}) };
}

// ── Writing the difference back ────────────────────────────────────────────────────────────────────────────────

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the graph the
 * text declared (each node's `meta.source` names its element); `after` is the video after the edit, with the same
 * ids for what it kept. `name` titles a file that was empty; `file.self` is the file's own name (a composition of it is
 * refused).
 */
export function writeBackVideo(text: string, before: OpGraph, after: OpGraph, name = "Video", file: CodeFile & { self?: string } = {}): WriteBack {
  const opts: SourceOptions = { language: file.language, map: file.map ?? before.meta?.sourceMap, signatures: SIGNATURES.media, module: "media" };
  return writeBack(() => write(text, before, after, name, opts, file.self));
}

/**
 * The whole code of `graph`, as a new file of it says it: what a new video's first save writes when nothing was
 * edited yet (an empty file declares no video of its own).
 */
export function videoText(graph: OpGraph, name = "Video", file: CodeFile & { self?: string } = {}): string {
  const p = graphToProject(graph).project;
  const opts: SourceOptions = { language: file.language, signatures: SIGNATURES.media, module: "media" };
  return skeleton(p.name || name, p, { ...refsOf(graph), self: file.self, was: refsOf(graph), renames: new Map() }, opts);
}

interface Placed {
  clip: Clip;
  track: Track;
}
/** The refs of the edited video, those of the video before, and the file's own name. */
interface WriteRefs extends Refs {
  self: string | undefined;
  was: Refs;
  /** The video's artboards the edit renamed, old name → new. */
  renames: ReadonlyMap<string, string>;
}

function write(text: string, before: OpGraph, after: OpGraph, name: string, opts: SourceOptions, self: string | undefined): string {
  if (videoMeaning(before) === videoMeaning(after)) return text;
  const pb = graphToProject(before).project, pa = graphToProject(after).project;
  const paths: WriteRefs = { ...refsOf(after), self, was: refsOf(before), renames: renamedArtboards(pb, pa) };
  const composite = before.nodes.composite ?? Object.values(before.nodes).find((n) => n.type === VIDEO_OP.composite);
  const rootSrc = composite?.meta?.source;
  if (!rootSrc) {
    if (text.trim()) {
      const empty = codeSource(opts.language ?? "tsx", "", opts);
      throw refuse("noRoot", { tag: "error" in empty ? "<video>" : empty.label("video") });
    }
    // The video's own name, not the file's: a video may be named apart from its file.
    return skeleton(pa.name || name, pa, paths, opts);
  }
  const w = new SourceEdits(text, opts);
  const root = w.element(rootSrc, "the video");
  const what = "the video";
  for (const [k, d] of Object.entries(SETTINGS)) {
    const a = (pa.settings as unknown as Record<string, unknown>)[k], b = (pb.settings as unknown as Record<string, unknown>)[k];
    if (!same(a, b)) w.setProp(rootSrc, what, k, a ?? d);
  }
  // Markers and the master's audio effects.
  const compositeSources = (composite!.meta?.sources ?? {}) as Record<string, unknown>;
  audioChain(w, { src: rootSrc, what, sources: compositeSources }, pb.masterEffects, pa.masterEffects, `the master's`);
  // The video's own artboards, by name: a new one is written after the video's other elements; a renamed one keeps its
  // element (and its overrides theirs, diffClip).
  for (const [from, to] of paths.renames) w.setProp(compositeSources[`artboard:${from}`], `the artboard "${from}"`, "name", to);
  const abWas = new Map((pb.artboards ?? []).map((a) => [paths.renames.get(a.name) ?? a.name, a]));
  const abNow = new Set((pa.artboards ?? []).map((a) => a.name));
  for (const a of pb.artboards ?? []) if (!abNow.has(paths.renames.get(a.name) ?? a.name)) w.remove(compositeSources[`artboard:${a.name}`], `the artboard "${a.name}"`);
  for (const a of pa.artboards ?? []) {
    const was = abWas.get(a.name);
    if (!was) w.insert(root, null, artboardElement(a));
    else for (const k of ["width", "height"] as const) if (!same(a[k], was[k])) w.setProp(compositeSources[`artboard:${was.name}`], `the artboard "${a.name}"`, k, a[k]);
  }
  const mb = new Map((pb.markers ?? []).map((m) => [m.id, m]));
  const ma = new Set((pa.markers ?? []).map((m) => m.id));
  for (const m of pb.markers ?? []) if (!ma.has(m.id)) w.remove(compositeSources[`marker:${m.id}`], `the marker "${m.name}"`);
  for (const m of pa.markers ?? []) {
    const was = mb.get(m.id);
    if (!was) {
      w.insert(root, null, markerElement(m));
      continue;
    }
    const src = compositeSources[`marker:${m.id}`];
    for (const k of ["name", "time", "color"] as const) if (!same(m[k], was[k])) w.setProp(src, `the marker "${was.name}"`, k, m[k]);
  }

  // Tracks.
  const tb = new Map(pb.tracks.map((t) => [t.id, t])), ta = new Map(pa.tracks.map((t) => [t.id, t]));
  // The kept tracks that keep their place; the others are their elements moved, text, comments and all.
  const stays = keptInOrder(pb.tracks.filter((t) => ta.has(t.id)).map((t) => t.id), pa.tracks.filter((t) => tb.has(t.id)).map((t) => t.id));
  const clipsB = new Map<string, Placed>(), clipsA = new Map<string, Placed>();
  for (const t of pb.tracks) for (const c of t.clips) clipsB.set(c.id, { clip: c, track: t });
  for (const t of pa.tracks) for (const c of t.clips) clipsA.set(c.id, { clip: c, track: t });
  const trackSrc = (id: string) => before.nodes[id]?.meta?.source;
  const clipSrc = (id: string) => before.nodes[id]?.meta?.source;

  // A clip that changed track is cut from where it was written and written into the other track, its text with it.
  // A clip whose old track goes is written from its values in its new track: the old track's removal takes its
  // element, and a comment inside it goes with the old track.
  const cutClips = new Map<string, Written>();
  for (const [id, now] of clipsA) {
    const was = clipsB.get(id);
    if (!was || was.track.id === now.track.id) continue;
    if (!ta.has(was.track.id)) {
      cutClips.set(id, clipElement(now.clip, paths));
      continue;
    }
    const cw = `the clip "${was.clip.name}"`;
    diffClip(w, before, was.clip, now.clip, paths); // its own values are written inside the element, before it is cut
    const el = w.element(clipSrc(id), cw, id);
    cutClips.set(id, w.cut(el));
    w.removeElement(el, cw, id);
  }

  for (const t of pb.tracks) if (!ta.has(t.id)) w.remove(trackSrc(t.id), `the track "${t.name}"`, t.id);

  // The kept tracks: their own fields, and their clips (a clip that stayed has its literals rewritten; a moved one is
  // written where it now is; a new one is a new element).
  for (const t of pa.tracks) {
    const was = tb.get(t.id);
    if (!was) continue;
    const src = trackSrc(t.id);
    // A track made in a helper of another file (cut.tsx's `picture()`) is no element of this one: when the edit left it
    // as it was, an edit of another track is still written.
    if (stays.has(t.id) && !placedHere(w, src) && JSON.stringify(was) === JSON.stringify(t)) continue;
    const tw = `the track "${was.name}"`;
    for (const k of TRACK_FIELDS) if (!same(t[k], was[k])) w.setProp(src, tw, k, t[k], t.id);
    audioChain(w, { src, what: tw, at: t.id, sources: (before.nodes[t.id]?.meta?.sources ?? {}) as Record<string, unknown> }, was.audioEffects, t.audioEffects, `${tw}'s`);
    const trackEl = w.element(src, tw, t.id);
    // A track's clips are written in the order they play: a clip that arrives (new, split off, from another track) is
    // written where its start puts it, and one whose turn changed (a rearrange) is cut and written there. A clip the
    // file makes in code (a `.map`'s) is not moved: it stays where the code makes it.
    const order = [...t.clips].sort((x, y) => x.start - y.start);
    const stayed = (c: Clip) => clipsB.get(c.id)?.track.id === t.id;
    /** The clip's own element in the file, or null when the code makes it some other way (a loop's). */
    const own = (c: Clip): SourceElement | null => {
      try {
        const el = w.element(clipSrc(c.id), `the clip "${clipsB.get(c.id)!.clip.name}"`, c.id);
        return el.placed ? el : null;
      } catch {
        return null;
      }
    };
    const keeps = keptInOrder(was.clips.filter((c) => clipsA.get(c.id)?.track.id === t.id).map((c) => c.id), order.filter(stayed).map((c) => c.id));
    const kept = (c: Clip) => stayed(c) && (keeps.has(c.id) || !own(c));
    const firstKept = order.find(kept);
    const first = firstKept ? own(firstKept) : null;
    let anchor: SourceElement | null = null;
    for (const c of order) {
      const prev = clipsB.get(c.id);
      if (!prev || prev.track.id !== t.id) {
        insertAt(w, trackEl, anchor, first, cutClips.get(c.id) ?? clipElement(c, paths));
        continue;
      }
      diffClip(w, before, prev.clip, c, paths);
      if (kept(c)) {
        anchor = own(c) ?? anchor;
        continue;
      }
      const el = own(c)!;
      const moved = w.cut(el);
      w.removeElement(el, `the clip "${prev.clip.name}"`, c.id);
      insertAt(w, trackEl, anchor, first, moved);
    }
  }

  // A clip that left its track has already gone, with the track or by its own cut: what is left is a deleted one.
  for (const [id, { clip, track }] of clipsB) if (!clipsA.has(id) && ta.has(track.id)) w.remove(clipSrc(id), `the clip "${clip.name}"`, id);

  // A new track, and one whose place changed, goes where it is in the stack: after the kept track above it that
  // stayed, or before the first one that did, or last. With none, no track's element is asked for.
  if (pa.tracks.every((t) => tb.has(t.id) && stays.has(t.id))) return w.text();
  const firstKept = pa.tracks.find((t) => tb.has(t.id) && stays.has(t.id));
  const firstEl = firstKept ? w.element(trackSrc(firstKept.id), `the track "${firstKept.name}"`, firstKept.id) : null;
  let anchor: SourceElement | null = null;
  for (const t of pa.tracks) {
    const was = tb.get(t.id);
    if (was && stays.has(t.id)) {
      anchor = w.element(trackSrc(t.id), `the track "${was.name}"`, t.id);
      continue;
    }
    if (!was) {
      insertAt(w, root, anchor, firstEl, trackElement(t, paths, t.clips.map((c) => cutClips.get(c.id) ?? clipElement(c, paths))));
      continue;
    }
    const el = w.element(trackSrc(t.id), `the track "${was.name}"`, t.id);
    const text = w.cut(el); // its text, with the edits and the clips written into it
    w.removeElement(el, `the track "${was.name}"`, t.id);
    insertAt(w, root, anchor, firstEl, text);
  }
  return w.text();
}

/** Whether `src` names an element of the file being written (not one an imported file's helper made). */
function placedHere(w: SourceEdits, src: unknown): boolean {
  try {
    w.element(src, "the track");
    return true;
  } catch {
    return false;
  }
}

function diffClip(w: SourceEdits, before: OpGraph, b: Clip, a: Clip, paths: WriteRefs): void {
  const node = before.nodes[b.id]!;
  const src = node.meta?.source;
  const sources = (node.meta?.sources ?? {}) as Record<string, unknown>;
  const cw = `the clip "${b.name}"`;
  const na = paths.nested.get(a.id), nb = paths.was.nested.get(b.id);
  if (a.kind !== b.kind || (a.assetId ?? null) !== (b.assetId ?? null) || !na !== !nb) {
    const pa = a.assetId ? paths.media.get(a.assetId) : undefined;
    if (a.kind !== b.kind || !pa || na || nb) throw refuse("videoOtherMedia", { what: cw }, b.id);
    w.setProp(src, cw, "src", pa, b.id);
  }
  if (na && nb) {
    if (na.src !== nb.src) w.setProp(src, cw, "src", nestedSrc(a, na, paths.self), b.id);
    if (!same(na.inputs, nb.inputs)) w.setProp(src, cw, "inputs", inputsAttr(na), b.id);
    if ((na.artboard ?? null) !== (nb.artboard ?? null)) w.setProp(src, cw, "artboard", na.artboard, b.id);
  }
  if (a.kind === "renderable") {
    const ma = artboardMeaning(a)!, mb = artboardMeaning(b)!;
    if (!same(ma, mb)) {
      const pairs = new Map(artboardPairs(a));
      for (const k of ["src", "view", "fit", "representation", "crop", "inputs"] as const) if (!same(ma[k], mb[k])) w.setProp(src, cw, k, pairs.get(k), b.id);
    }
  }
  const unsaid = Object.keys(UNSAID).find((k) => !same((a as unknown as Record<string, unknown>)[k] ?? null, (b as unknown as Record<string, unknown>)[k] ?? null) && !(isEmpty((a as unknown as Record<string, unknown>)[k]) && isEmpty((b as unknown as Record<string, unknown>)[k])));
  if (unsaid) throw refuse("videoUnsaid", { what: cw, field: UNSAID[unsaid]! }, b.id);
  if (a.name !== b.name) w.setProp(src, cw, "name", a.name, b.id);
  if ((a.link ?? null) !== (b.link ?? null)) w.setProp(src, cw, "link", a.link || undefined, b.id);
  if (!same(a.start, b.start)) w.setProp(src, cw, "start", a.start, b.id);
  if (!same(a.speed, b.speed)) w.setProp(src, cw, "speed", a.speed, b.id);
  if (!same(a.inPoint, b.inPoint)) w.setProp(src, cw, "in", a.inPoint, b.id);
  if (w.has(src, "out")) {
    const out = a.inPoint + a.duration * a.speed, was = b.inPoint + b.duration * b.speed;
    if (!same(out, was)) w.setProp(src, cw, "out", round(out), b.id);
  } else if (!same(a.duration, b.duration)) w.setProp(src, cw, "duration", a.duration, b.id);
  for (const k of LOOK) {
    const va = (a as unknown as Record<string, unknown>)[k] ?? LOOK_DEFAULT[k], vb = (b as unknown as Record<string, unknown>)[k] ?? LOOK_DEFAULT[k];
    if (!same(va, vb)) w.setProp(src, cw, k, va, b.id);
  }
  for (const k of Object.keys(DEFAULT_TRANSFORM) as (keyof typeof DEFAULT_TRANSFORM)[])
    if (!same(a.transform?.[k] ?? DEFAULT_TRANSFORM[k], b.transform?.[k] ?? DEFAULT_TRANSFORM[k])) w.setProp(src, cw, k, a.transform[k], b.id);
  for (const k of Object.keys(DEFAULT_COLOR) as (keyof typeof DEFAULT_COLOR)[])
    if (!same(a.color?.[k] ?? DEFAULT_COLOR[k], b.color?.[k] ?? DEFAULT_COLOR[k])) w.setProp(src, cw, k, a.color[k], b.id);
  const ca = cropOf(a), cb = cropOf(b);
  for (const [edge, prop] of Object.entries(CROP_PROPS) as [keyof typeof CROP_PROPS, string][])
    if (!same(ca[edge], cb[edge])) w.setProp(src, cw, prop, ca[edge] ? ca[edge] : undefined, b.id);
  if (a.kind === "text") {
    const ta = { ...DEFAULT_TEXT, ...a.text } as unknown as Record<string, unknown>, tb = { ...DEFAULT_TEXT, ...b.text } as unknown as Record<string, unknown>;
    for (const k of new Set([...Object.keys(ta), ...Object.keys(tb)])) if (!same(ta[k], tb[k])) w.setProp(src, cw, k, ta[k], b.id);
  }
  if (a.kind === "shape") {
    const sa = stickerMeaning(a) as unknown as Record<string, unknown>, sb = stickerMeaning(b) as unknown as Record<string, unknown>;
    // A shape's content follows its kind when not written: a new kind rewrites content only when it differs from that.
    const shown = (s: Record<string, unknown>): Record<string, unknown> => ({ ...s, content: s.content === shapeContent(String(s.kind)) ? undefined : s.content });
    const va = shown(sa), vb = shown(sb);
    for (const k of ["kind", "content", ...Object.keys(SHAPE_LOOK)]) {
      if (!same(va[k], vb[k])) w.setProp(src, cw, k, va[k], b.id);
    }
  }
  if (a.kind === "midi") {
    const ma = midiMeaning(a)!, mb = midiMeaning(b)!;
    if (ma.instrument !== mb.instrument) w.setProp(src, cw, "instrument", ma.instrument, b.id);
    if (!same(ma.gain, mb.gain)) w.setProp(src, cw, "gain", ma.gain, b.id);
    // Its notes, by id: a changed note rewrites its attributes, a new one is written after the last child, a removed one goes.
    const nb = new Map((b.midi?.notes ?? []).map((n) => [n.id, n]));
    const na = new Set((a.midi?.notes ?? []).map((n) => n.id));
    for (const n of b.midi?.notes ?? []) if (!na.has(n.id)) w.remove(sources[`note:${n.id}`], `${cw}'s note at ${round(n.start)} s`, b.id);
    for (const n of a.midi?.notes ?? []) {
      const was = nb.get(n.id);
      if (!was) {
        w.once(src, cw, b.id);
        w.insert(w.element(src, cw, b.id), null, noteElement(n));
        continue;
      }
      const at = sources[`note:${n.id}`];
      for (const k of NOTE_FIELDS) if (!same(n[k], was[k])) w.setProp(at, `${cw}'s note at ${round(was.start)} s`, k, n[k], b.id);
    }
  }

  // Its transition.
  const ti = transitionMeaning(a), tb = transitionMeaning(b);
  if (!same(ti, tb)) {
    const at = sources.transition;
    const tw = `${cw}'s transition`;
    if (ti && at) {
      if (ti.kind !== tb?.kind) w.setProp(at, tw, "kind", ti.kind, b.id);
      if (!same(ti.duration, tb?.duration)) w.setProp(at, tw, "duration", ti.duration, b.id);
      for (const k of transitionKeys(a)) {
        const va = (ti as Record<string, unknown>)[k], vb = (tb as Record<string, unknown> | null)?.[k];
        if (!same(va, vb)) w.setProp(at, tw, k, same(va, TRANSITION_PARAMS[k]) ? undefined : va, b.id);
      }
    } else if (ti) {
      w.once(src, cw, b.id);
      w.insert(w.element(src, cw, b.id), null, transitionElement(a));
    } else if (at) w.remove(at, tw, b.id);
  }

  // Its intro and outro.
  for (const [k, tag] of ANIMS) {
    const na = animOf(a, k), nb = animOf(b, k);
    if (same(na, nb)) continue;
    const at = sources[tag];
    const aw = `${cw}'s ${tag}`;
    if (na && at) {
      if (na.preset !== nb?.preset) w.setProp(at, aw, "preset", na.preset, b.id);
      if (!same(na.duration, nb?.duration)) w.setProp(at, aw, "duration", na.duration, b.id);
    } else if (na) {
      w.once(src, cw, b.id);
      w.insert(w.element(src, cw, b.id), null, animElement(tag, na));
    } else if (at) w.remove(at, aw, b.id);
  }

  // Its effects, in stack order, and its audio effects, in chain order.
  const clip: Parent = { src, what: cw, at: b.id, sources };
  const kb0 = new Set(keyframeList(b).map((k) => k.key.id));
  /** The effects whose keyframes an edit moved with them: their element is written anew, keyframes and all. */
  const movedEffects = new Set<string>();
  chain(w, clip, "effect", b.effects ?? [], a.effects ?? [], {
    name: (e) => `${cw}'s ${e.type} effect`,
    element: (e) => effectElement(e, keyframeList(a).filter((k) => k.property.startsWith(`effect.${e.id}.`))),
    change: (at, e, was, ew) => {
      // Its type is an attribute; the parameters the new type does not name go with the old one (below).
      if (e.type !== was.type) {
        w.setProp(at, ew, "type", e.type, b.id);
        if (was.type === "lut" && e.type !== "lut") w.setProp(at, ew, "src", undefined, b.id);
      }
      if (e.enabled !== was.enabled) w.setProp(at, ew, "enabled", e.enabled, b.id);
      if (e.type === "lut" && e.src !== was.src) {
        if (!e.src) throw refuse("videoLutNoFile", { what: ew }, b.id);
        w.setProp(at, ew, "src", e.src, b.id);
      }
      for (const k of new Set([...Object.keys(e.params), ...Object.keys(was.params)])) if (!same(e.params[k], was.params[k])) w.setProp(at, ew, k, e.params[k], b.id);
      if (!same(e.colors ?? null, was.colors ?? null)) w.setProp(at, ew, "colors", e.colors, b.id);
      const byArtboard = (o: EffectInstance["overrides"]) => Object.fromEntries(Object.entries(o ?? {}).map(([n, eo]) => [n, effectOverrideCode(eo)]));
      overridesEdit(w, { src: at, what: ew, at: b.id }, sitesOf(sources, `effectOverride:${was.id}:`), byArtboard(was.overrides), byArtboard(e.overrides), paths.renames);
    },
    moved: (e) => {
      const gained = keyframeList(a).some((k) => k.property.startsWith(`effect.${e.id}.`) && !kb0.has(k.key.id));
      if (!gained) return; // it is cut, with its text and its keyframes
      // Its new keyframe is written into its new element: there is no text to cut that holds it yet.
      movedEffects.add(e.id);
      return effectElement(e, keyframeList(a).filter((k) => k.property.startsWith(`effect.${e.id}.`)));
    },
  });
  if ((a.audioEffects?.length || b.audioEffects?.length) && (!(a.kind === "video" || a.kind === "audio" || a.kind === "midi") || na))
    throw refuse("videoNoSound", { what: cw }, b.id);
  audioChain(w, clip, b.audioEffects, a.audioEffects, `${cw}'s`);

  // What it is on each of the video's artboards.
  const byArtboard = (c: Clip, media: Map<string, string>) => Object.fromEntries(Object.keys(c.overrides ?? {}).map((n) => [n, { pairs: overridePairs(c, n, media), keys: overrideKeys(c, n) }]));
  const sites = sitesOf(sources, "override:");
  overridesEdit(w, { src, what: cw, at: b.id }, sites, byArtboard(b, paths.was.media), byArtboard(a, paths.media), paths.renames);

  // Its keyframes (a new effect brought its own).
  const eb = new Map((b.effects ?? []).map((e) => [e.id, e]));
  const kb = new Map(keyframeList(b).map((k) => [k.key.id, k]));
  const ka = keyframeList(a);
  const kaIds = new Set(ka.map((k) => k.key.id));
  /** A keyframe of an effect that moved: it is written inside that effect's new element. */
  const withMoved = (property: string) => {
    const m = /^effect\.([^.]+)\./.exec(property);
    return !!m && movedEffects.has(m[1]!);
  };
  for (const [id, k] of kb) if (!kaIds.has(id) && !withMoved(k.property)) w.remove(sources[`keyframe:${id}`], `${cw}'s ${k.property} keyframe at ${round(k.key.time)} s`, b.id);
  for (const { property, key } of ka) {
    const fx = /^effect\.([^.]+)\.(.+)$/.exec(property);
    if (fx && !eb.has(fx[1]!)) continue; // written with its new effect
    if (fx && movedEffects.has(fx[1]!)) continue; // written inside its effect's new element
    const was = kb.get(key.id);
    if (!was) {
      const parent = fx ? sources[`effect:${fx[1]}`] : src;
      const pw = fx ? `${cw}'s effect` : cw;
      w.once(parent, pw, b.id);
      w.insert(w.element(parent, pw, b.id), null, keyframeElement(fx ? { param: fx[2]! } : { property }, key));
      continue;
    }
    const at = sources[`keyframe:${key.id}`];
    const kw = `${cw}'s ${property} keyframe at ${round(was.key.time)} s`;
    const oldKw = `${cw}'s ${was.property} keyframe at ${round(was.key.time)} s`;
    // Its values first: an element that moves leaves this one and its later edits cannot reach it.
    if (!same(key.time, was.key.time)) w.setProp(at, oldKw, "time", key.time, b.id);
    if (!same(key.value, was.key.value)) w.setProp(at, oldKw, "value", key.value, b.id);
    if (key.easing !== was.key.easing) w.setProp(at, oldKw, "easing", key.easing, b.id);
    if (!same(bezierOf(key) ?? null, bezierOf(was.key) ?? null)) w.setProp(at, oldKw, "bezier", bezierOf(key), b.id);
    if (was.property !== property) {
      // Its property is an attribute: `property` on a clip's own keyframe, `param` inside an effect's. One that stays in
      // its element has the attribute rewritten; one that moves to another element is cut and written into the other.
      const to = /^effect\.([^.]+)\.(.+)$/.exec(property), from = /^effect\.([^.]+)\.(.+)$/.exec(was.property);
      const crosses = !!to !== !!from || (to !== null && from !== null && to[1] !== from[1]);
      if (!crosses) w.setProp(at, oldKw, to ? "param" : "property", to ? to[2]! : property, b.id);
      else {
        if (to && from) w.setProp(at, oldKw, "param", to[2]!, b.id);
        else w.replaceProp(at, oldKw, from ? "param" : "property", to ? "param" : "property", to ? to[2]! : property, b.id);
        const el = w.element(at, oldKw, b.id);
        const text = w.cut(el);
        w.removeElement(el, oldKw, b.id);
        if (to) {
          const pw = `${cw}'s effect`;
          const parent = sources[`effect:${to[1]}`];
          w.once(parent, pw, b.id);
          w.insert(w.element(parent, pw, b.id), null, text);
        } else {
          w.once(src, cw, b.id);
          w.insert(w.element(src, cw, b.id), null, text);
        }
      }
    }
  }
}

/** The transition settings either side of an edit may write. */
const transitionKeys = (c: Clip) => {
  const extra = Object.keys(c.transitionIn?.params ?? {}).find((k) => !(k in TRANSITION_PARAMS));
  if (extra) throw refuse("videoTransition", { name: c.name, transition: extra }, c.id);
  return Object.keys(TRANSITION_PARAMS);
};

/** An element that holds a chain (a clip, a track, the video): where it is, and the elements of what it holds. */
interface Parent {
  src: unknown;
  what: string;
  at?: string;
  sources: Record<string, unknown>;
}

/** Write `item` into `parent` after `anchor`; without one, before `first` (the first child that stays), else last. */
function insertAt(w: SourceEdits, parent: SourceElement, anchor: SourceElement | null, first: SourceElement | null, item: Written): void {
  if (anchor) w.insert(parent, anchor, item);
  else if (first) w.insertBefore(first, item);
  else w.insert(parent, null, item);
}

/**
 * Write the edit of a chain (a clip's effects, an audio chain): what left is removed, what changed is rewritten in
 * place, and what arrived or moved is written after the one before it that kept its place (or before the first one
 * that did, or last). A moved element takes its text, comments and edits with it.
 */
function chain<T extends { id: string }>(
  w: SourceEdits,
  parent: Parent,
  key: string,
  before: readonly T[],
  after: readonly T[],
  o: { name: (e: T) => string; element: (e: T) => NewElement; change: (at: unknown, e: T, was: T, what: string) => void; moved?: (e: T) => Written | void },
): void {
  const was = new Map(before.map((e) => [e.id, e]));
  const now = new Set(after.map((e) => e.id));
  const at = (id: string) => parent.sources[`${key}:${id}`];
  for (const e of before) if (!now.has(e.id)) w.remove(at(e.id), o.name(e), parent.at);
  const stable = keptInOrder(
    before.filter((e) => now.has(e.id)).map((e) => e.id),
    after.filter((e) => was.has(e.id)).map((e) => e.id),
  );
  for (const e of after) {
    const b = was.get(e.id);
    if (b) o.change(at(e.id), e, b, o.name(b));
  }
  const parentEl = () => {
    w.once(parent.src, parent.what, parent.at);
    return w.element(parent.src, parent.what, parent.at);
  };
  after.forEach((e, i) => {
    if (stable.has(e.id)) return;
    const b = was.get(e.id);
    let item: Written;
    if (b) {
      // The element is cut before it is removed: its text, its edits and the children written into it travel.
      const el = w.element(at(e.id), o.name(b), parent.at);
      item = o.moved?.(e) ?? w.cut(el);
      w.removeElement(el, o.name(b), parent.at);
    } else item = o.element(e);
    const prev = after.slice(0, i).reverse().find((x) => stable.has(x.id));
    const next = after.slice(i + 1).find((x) => stable.has(x.id));
    if (prev) w.insert(parentEl(), w.element(at(prev.id), o.name(was.get(prev.id)!), parent.at), item);
    else if (next) w.insertBefore(w.element(at(next.id), o.name(was.get(next.id)!), parent.at), item);
    else w.insert(parentEl(), null, item);
  });
}

/** Write the edit of an audio chain (a clip's, a track's or the master's). */
function audioChain(w: SourceEdits, parent: Parent, before: AudioEffectInstance[] | undefined, after: AudioEffectInstance[] | undefined, whose: string): void {
  chain(w, parent, "audio", before ?? [], after ?? [], {
    name: (e) => `${whose} ${audioWritten(e).tag} (audio effect)`,
    element: audioElement,
    change: (at, e, b, what) => {
      const ea = audioWritten(e), eb = audioWritten(b);
      // Every audio effect is its own tag, so a type change is the element's tag renamed and the new type's parameters
      // written; the old type's go with it (a tag reads only its own parameters).
      if (ea.tag !== eb.tag) w.renameTag(at, what, ea.tag, parent.at);
      const va = new Map(ea.attrs), vb = new Map(eb.attrs);
      for (const k of new Set([...va.keys(), ...vb.keys()])) if (!same(va.get(k), vb.get(k))) w.setProp(at, what, k, va.get(k), parent.at);
    },
  });
}

const isEmpty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && !v.length);

// ── New elements ────────────────────────────────────────────────────────────────────────────────────────────────

const markerElement = (m: Marker): NewElement => ({ tag: "marker", props: [["name", m.name], ["time", m.time], ["color", m.color]] });
/** A clip's transition: its kind and length, and each setting that is not its default. */
function transitionElement(c: Clip): NewElement {
  const t = transitionMeaning(c)!;
  const props: [string, unknown][] = [["kind", t.kind], ["duration", t.duration]];
  for (const k of transitionKeys(c)) if (!same((t as Record<string, unknown>)[k], TRANSITION_PARAMS[k])) props.push([k, (t as Record<string, unknown>)[k]]);
  return { tag: "transition", props };
}
function audioElement(e: AudioEffectInstance): NewElement {
  const { tag, attrs } = audioWritten(e);
  return { tag, props: attrs };
}
const animElement = (tag: string, a: { preset: string; duration: number }): NewElement => ({ tag, props: [["preset", a.preset], ["duration", a.duration]] });
function keyframeElement(on: { property: string } | { param: string }, k: Keyframe): NewElement {
  const head: [string, unknown] = "property" in on ? ["property", on.property] : ["param", on.param];
  const bezier = bezierOf(k);
  return {
    tag: "keyframe",
    props: [head, ["time", k.time], ["value", k.value], ...(k.easing !== "linear" ? ([["easing", k.easing]] as [string, unknown][]) : []), ...(bezier ? ([["bezier", bezier]] as [string, unknown][]) : [])],
  };
}
function effectElement(e: EffectInstance, keys: { property: string; key: Keyframe }[]): NewElement {
  if (e.type === "lut" && !e.src) throw refuse("videoLutChoice");
  const props: [string, unknown][] = [["type", e.type], ...(e.type === "lut" ? ([["src", e.src]] as [string, unknown][]) : []), ...(e.enabled ? [] : ([["enabled", false]] as [string, unknown][])), ...Object.entries(e.params)];
  if (e.colors && Object.keys(e.colors).length) props.push(["colors", e.colors]);
  const overrides = Object.entries(e.overrides ?? {}).map(([n, o]) => overrideElement(n, effectOverrideCode(o)));
  return { tag: "effect", props, children: [...keys.map((k) => keyframeElement({ param: k.property.replace(/^effect\.[^.]+\./, "") }, k.key)), ...overrides] };
}

function clipElement(c: Clip, paths: WriteRefs): NewElement {
  const nested = paths.nested.get(c.id);
  if (!KINDS.has(c.kind)) throw refuse("videoClipKind", { kind: c.kind, name: c.name }, c.id);
  const unsaid = Object.keys(unsaidOf(c))[0];
  if (unsaid) throw refuse("videoUnsaid", { what: `the clip "${c.name}"`, field: UNSAID[unsaid]! }, c.id);
  const props: [string, unknown][] = [];
  if (c.kind === "text") {
    const t = { ...DEFAULT_TEXT, ...c.text } as unknown as Record<string, unknown>;
    props.push(["text", t.text]);
    if (c.name !== "Title") props.push(["name", c.name]);
    props.push(["start", c.start], ["duration", c.duration]);
    for (const [k, d] of Object.entries(DEFAULT_TEXT)) if (k !== "text" && !same(t[k], d)) props.push([k, t[k]]);
    if (t.typewriter !== undefined) props.push(["typewriter", t.typewriter]);
  } else if (nested) {
    const src = nestedSrc(c, nested, paths.self);
    props.push(["src", src]);
    if (c.name !== baseName(src)) props.push(["name", c.name]);
    props.push(["start", c.start], ["in", c.inPoint], ["out", round(c.inPoint + c.duration * c.speed)]);
    if (c.speed !== 1) props.push(["speed", c.speed]);
    const inputs = inputsAttr(nested);
    if (inputs) props.push(["inputs", inputs]);
    if (nested.artboard !== undefined) props.push(["artboard", nested.artboard]);
  } else if (c.kind === "renderable") {
    const pairs = artboardPairs(c);
    props.push(pairs[0]!);
    if (c.name !== baseName(String(pairs[0]![1]))) props.push(["name", c.name]);
    props.push(["start", c.start], ["duration", c.duration], ...pairs.slice(1));
  } else if (SYNTHETIC[c.kind]) {
    if (c.kind === "shape") props.push(...shapePairs(c));
    if (c.name !== SYNTHETIC[c.kind]!.name) props.push(["name", c.name]);
    props.push(["start", c.start], ["duration", c.duration]);
    if (c.kind === "midi") props.push(...midiPairs(c));
  } else {
    const src = c.assetId ? paths.media.get(c.assetId) : undefined;
    if (!src)
      throw refuse("videoClipMedia", { name: c.name }, c.id);
    props.push(["src", src]);
    if (c.name !== baseName(src)) props.push(["name", c.name]);
    if (c.link) props.push(["link", c.link]);
    props.push(["start", c.start]);
    if (c.kind === "image") props.push(["duration", c.duration]);
    else props.push(["in", c.inPoint], ["out", round(c.inPoint + c.duration * c.speed)]);
    if (c.speed !== 1) props.push(["speed", c.speed]);
  }
  for (const k of LOOK) {
    if ((c.kind === "text" || c.kind === "shape" || c.kind === "adjustment" || c.kind === "renderable") && k === "volume") continue;
    const v = (c as unknown as Record<string, unknown>)[k];
    if (v !== undefined && !same(v, LOOK_DEFAULT[k])) props.push([k, v]);
  }
  for (const [k, d] of Object.entries(DEFAULT_TRANSFORM)) if (!same(c.transform?.[k as keyof typeof DEFAULT_TRANSFORM], d)) props.push([k, c.transform[k as keyof typeof DEFAULT_TRANSFORM]]);
  for (const [k, d] of Object.entries(DEFAULT_COLOR)) if (!same(c.color?.[k as keyof typeof DEFAULT_COLOR], d)) props.push([k, c.color[k as keyof typeof DEFAULT_COLOR]]);
  const crop = cropOf(c);
  for (const [edge, prop] of Object.entries(CROP_PROPS) as [keyof typeof CROP_PROPS, string][]) if (crop[edge]) props.push([prop, crop[edge]]);
  const children: NewElement[] = [];
  if (transitionMeaning(c)) children.push(transitionElement(c));
  for (const [k, tag] of ANIMS) {
    const a = animOf(c, k);
    if (a) children.push(animElement(tag, a));
  }
  const keys = keyframeList(c);
  for (const e of c.effects ?? []) children.push(effectElement(e, keys.filter((k) => k.property.startsWith(`effect.${e.id}.`))));
  if (c.audioEffects?.length && (!(c.kind === "video" || c.kind === "audio" || c.kind === "midi") || nested)) throw refuse("videoNoSound", { what: `the clip "${c.name}"` }, c.id);
  for (const e of c.audioEffects ?? []) children.push(audioElement(e));
  for (const k of keys) if (!k.property.startsWith("effect.")) children.push(keyframeElement({ property: k.property }, k.key));
  for (const n of c.midi?.notes ?? []) children.push(noteElement(n));
  for (const n of Object.keys(c.overrides ?? {})) children.push(overrideElement(n, { pairs: overridePairs(c, n, paths.media), keys: overrideKeys(c, n) }));
  return { tag: c.kind === "text" ? "title" : nested ? "composition" : c.kind === "renderable" ? "artboard" : (SYNTHETIC[c.kind]?.tag ?? "clip"), props, children };
}

function trackElement(t: Track, paths: WriteRefs, clips: Written[] = t.clips.map((c) => clipElement(c, paths))): NewElement {
  if (t.kind !== "video" && t.kind !== "audio" && t.kind !== "midi") throw refuse("videoTrackKind", { kind: t.kind }, t.id);
  const props: [string, unknown][] = [["name", t.name]];
  if (t.kind !== "video") props.push(["kind", t.kind]);
  for (const k of ["muted", "hidden", "locked"] as const) if (t[k]) props.push([k, true]);
  if (!same(t.volume, 1)) props.push(["volume", t.volume]);
  if (!same(t.height, TRACK_HEIGHT[t.kind])) props.push(["height", t.height]);
  return { tag: "track", props, children: [...(t.audioEffects ?? []).map(audioElement), ...clips] };
}

/** A file that was empty, as the video it now declares. */
function skeleton(name: string, p: Project, paths: WriteRefs, opts: SourceOptions): string {
  const props: [string, unknown][] = [["name", name]];
  for (const [k, d] of Object.entries(SETTINGS)) {
    const v = (p.settings as unknown as Record<string, unknown>)[k];
    if (k === "width" || k === "height" || k === "fps" || !same(v, d)) props.push([k, v]);
  }
  const file = codeSource(opts.language ?? "tsx", "", opts);
  if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
  return file.file({ tag: "video", props, children: [...p.tracks.map((t) => trackElement(t, paths)), ...(p.artboards ?? []).map(artboardElement), ...(p.markers ?? []).map(markerElement), ...(p.masterEffects ?? []).map(audioElement)] }, [
    `${name}: a video in code. The video editor writes each edit to this file; edit it here as well.`,
    "Media are files named by their path from this file; times are seconds.",
  ]);
}
