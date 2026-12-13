/**
 * A VIDEO'S OWN ARTBOARDS — other frames of one video at other sizes (`<artboard name width height>` in the `<video>`;
 * the video's own frame is the first), and what a clip, title or effect is on one of them (`<override artboard>` in
 * it; docs/formats.md § a video in code).
 *
 * `applyArtboard` is the video as one artboard shows it: its size, and each clip with that artboard's overrides laid
 * over its own values. The monitor, the export, the headless render and a nested composition all read that one
 * projection, so what is drawn is what is edited.
 *
 * `editOnArtboard` is how an edit made while an artboard is chosen lands on it: the edit runs on the clip as that
 * artboard shows it, and every value it changed that an artboard may hold (look, transform, colour, crop, a title's
 * text, the media file, a shape's fill and stroke, an artboard clip's drawing inputs, an effect's params, the keys of a
 * picture property or an effect's param) goes into that artboard's override and the clip keeps its own value. Keys on
 * an artboard start from the keys it shows, so the person edits from what they see; a property's keys all taken off
 * there leave a track with no keys, "no keys here" (`noKeys` in the code). Timing, the sound and the clip's structure
 * stay the clip's on every artboard.
 *
 * `normalizeOverrides` takes out of every override what says the clip's own value. `writeClip` (graph.ts) runs it, so
 * every write of a clip, the store's or an agent's, leaves no override that says nothing.
 *
 * PURE: graphs and projects in, graphs and projects out.
 */
import { literals, type OpGraph } from "@commandagi/document/graph";
import { editClipNode, editComposite, VIDEO_OP } from "./graph";
import type { Clip, ClipOverride, Crop, EffectInstance, EffectOverride, KeyframeTrack, Project, VideoArtboard } from "./types";

/** The clip fields an artboard holds besides its transform, colour, crop, text, shape look and media file. */
export const OVERRIDE_LOOK = ["opacity", "blendMode", "fitMode"] as const;
/** The properties an artboard keys on its own (the picture's; the sound's volume is the clip's on every artboard). */
export const OVERRIDE_ANIMATABLE = ["opacity", "transform.x", "transform.y", "transform.scaleX", "transform.scaleY", "transform.rotation"] as const;
const PARTS = ["transform", "color", "crop", "text", "sticker"] as const;
type Part = (typeof PARTS)[number];
const NO_CROP: Crop = { top: 0, right: 0, bottom: 0, left: 0 };
const EPS = 1e-9;
const same = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < EPS : a === b);
type Inputs = Record<string, number | string | boolean>;

/** The artboard of `project` named `name`, or null: the video's own frame. */
export function artboardOf(project: Pick<Project, "artboards">, name: string | null | undefined): VideoArtboard | null {
  return (name && project.artboards?.find((a) => a.name === name)) || null;
}

/** An effect as artboard `name` shows it. */
export function effectOn(e: EffectInstance, name: string): EffectInstance {
  const o = e.overrides?.[name];
  if (!o) return e;
  return { ...e, enabled: o.enabled ?? e.enabled, params: { ...e.params, ...(o.params ?? {}) } };
}

/** An artboard clip's drawing inputs: its own. */
const inputsOf = (c: Clip): Inputs => (c.renderable?.ref.overrides ?? {}) as Inputs;
/** `c` with its drawing inputs `inputs` (none: the field goes). */
function withInputs(c: Clip, inputs: Inputs): Clip["renderable"] {
  if (!c.renderable) return c.renderable;
  const { overrides: _was, ...ref } = c.renderable.ref;
  return { ...c.renderable, ref: Object.keys(inputs).length ? { ...ref, overrides: inputs } : ref };
}

/** Two keys of one property say the same when their times, values and curves do (ids are not meaning). */
function sameKeys(a: KeyframeTrack | undefined, b: KeyframeTrack | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.keys.length !== b.keys.length) return false;
  return a.keys.every((k, i) => {
    const o = b.keys[i]!;
    return same(k.time, o.time) && same(k.value, o.value) && k.easing === o.easing && JSON.stringify(k.bezier ?? null) === JSON.stringify(o.bezier ?? null);
  });
}
const trackOf = (tracks: readonly KeyframeTrack[] | undefined, property: string) => tracks?.find((t) => t.property === property && t.keys.length);
/** What artboard `name` says of its effects' keys, a clip's own tracks by the clip's property names. */
const effectKeysOf = (c: Clip, name: string) => (c.effects ?? []).flatMap((e) => e.overrides?.[name]?.keyframes ?? []);
/** Of an override's tracks, those that say something of `clip`: other keys than its own, or no keys of a property it keys. */
const keysThatSay = (clip: Clip, tracks: readonly KeyframeTrack[] | undefined) =>
  (tracks ?? []).filter((t) => (t.keys.length ? !sameKeys(t, trackOf(clip.keyframes, t.property)) : !!trackOf(clip.keyframes, t.property)));
const EFFECT_KEY = /^effect\.([^.]+)\./;

/** A clip as artboard `name` shows it: its own values with that artboard's override over them. */
export function clipOn(clip: Clip, name: string | null): Clip {
  if (!name) return clip;
  const o = clip.overrides?.[name];
  const effects = clip.effects?.some((e) => e.overrides?.[name]) ? clip.effects.map((e) => effectOn(e, name)) : clip.effects;
  if (!o && effects === clip.effects) return clip;
  const v: Clip = { ...clip, effects };
  const keys = [...(o?.keyframes ?? []), ...effectKeysOf(clip, name)];
  if (keys.length) {
    // On this artboard a property it keys follows its keys, not the clip's; one with no keys has none.
    const mine = new Set(keys.map((k) => k.property));
    v.keyframes = [...(clip.keyframes ?? []).filter((k) => !mine.has(k.property)), ...keys.filter((k) => k.keys.length)];
  }
  if (!o) return v;
  for (const k of OVERRIDE_LOOK) if (o[k] !== undefined) (v as unknown as Record<string, unknown>)[k] = o[k];
  if (o.transform) v.transform = { ...clip.transform, ...o.transform };
  if (o.color) v.color = { ...clip.color, ...o.color };
  if (o.crop) v.crop = { ...NO_CROP, ...clip.crop, ...o.crop };
  if (o.text && clip.text) v.text = { ...clip.text, ...o.text };
  if (o.sticker && clip.sticker) v.sticker = { ...clip.sticker, ...o.sticker };
  if (o.inputs && clip.renderable) v.renderable = withInputs(clip, { ...inputsOf(clip), ...o.inputs });
  if (o.assetId) v.assetId = o.assetId;
  return v;
}

/** The video as artboard `name` shows it (its size, its clips with their overrides); the video itself when none. */
export function applyArtboard(project: Project, name: string | null | undefined): Project {
  const ab = artboardOf(project, name);
  if (!ab) return project;
  return {
    ...project,
    settings: { ...project.settings, width: ab.width, height: ab.height },
    tracks: project.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => clipOn(c, ab.name)) })),
  };
}

/** The clip's own values of `part` an override is read over. */
function ownPart(clip: Clip, part: Part): Record<string, unknown> | undefined {
  if (part === "crop") return { ...NO_CROP, ...clip.crop };
  return (clip as unknown as Record<string, unknown>)[part] as Record<string, unknown> | undefined;
}

/** The override with every field that says what the clip already says taken out; null when nothing is left. */
function trimmed(clip: Clip, o: ClipOverride): ClipOverride | null {
  const out: ClipOverride = {};
  const own = clip as unknown as Record<string, unknown>;
  for (const k of OVERRIDE_LOOK) if (o[k] !== undefined && !same(o[k], own[k] ?? (k === "opacity" ? 1 : k === "blendMode" ? "normal" : undefined))) (out as Record<string, unknown>)[k] = o[k];
  for (const part of PARTS) {
    const values = o[part] as Record<string, unknown> | undefined;
    if (!values) continue;
    const base = ownPart(clip, part);
    if (!base) continue;
    const kept = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== undefined && !same(v, base[k])));
    if (Object.keys(kept).length) (out as Record<string, unknown>)[part] = kept;
  }
  if (o.inputs && clip.renderable) {
    const base = inputsOf(clip);
    const kept = Object.fromEntries(Object.entries(o.inputs).filter(([k, v]) => v !== undefined && !same(v, base[k])));
    if (Object.keys(kept).length) out.inputs = kept;
  }
  if (o.assetId && o.assetId !== clip.assetId) out.assetId = o.assetId;
  const keys = keysThatSay(clip, o.keyframes);
  if (keys.length) out.keyframes = keys;
  return Object.keys(out).length ? out : null;
}

function trimmedEffect(clip: Clip, e: EffectInstance, o: EffectOverride): EffectOverride | null {
  const out: EffectOverride = {};
  if (o.enabled !== undefined && o.enabled !== e.enabled) out.enabled = o.enabled;
  const params = Object.fromEntries(Object.entries(o.params ?? {}).filter(([k, v]) => !same(v, e.params[k])));
  if (Object.keys(params).length) out.params = params;
  const keys = keysThatSay(clip, o.keyframes);
  if (keys.length) out.keyframes = keys;
  return Object.keys(out).length ? out : null;
}

/** `overrides` with `name` set to `o` (or taken out); undefined when none is left (written so, it clears the field). */
function withOverride<T>(overrides: Record<string, T> | undefined, name: string, o: T | null): Record<string, T> | undefined {
  const next = { ...(overrides ?? {}) };
  if (o) next[name] = o;
  else delete next[name];
  return Object.keys(next).length ? next : undefined;
}

/**
 * The clip with what each of its overrides (and its effects') says the clip already says taken out, and an override
 * left empty removed. The same clip when there is nothing to take out.
 */
export function normalizeOverrides(clip: Clip): Clip {
  const names = Object.keys(clip.overrides ?? {});
  const fxNames = (clip.effects ?? []).some((e) => e.overrides && Object.keys(e.overrides).length);
  if (!names.length && !fxNames) return clip;
  let overrides = clip.overrides;
  for (const n of names) overrides = withOverride(overrides, n, trimmed(clip, clip.overrides![n]!));
  const effects = (clip.effects ?? []).map((e) => {
    if (!e.overrides) return e;
    let eo: EffectInstance["overrides"] = e.overrides;
    for (const n of Object.keys(e.overrides)) eo = withOverride(eo, n, trimmedEffect(clip, e, e.overrides[n]!));
    const next = { ...e };
    if (eo) next.overrides = eo;
    else delete next.overrides;
    return next;
  });
  const out: Clip = { ...clip, effects };
  // Written as undefined, not left out: a node's literals are set field by field, and one left out would stay.
  out.overrides = overrides;
  return JSON.stringify(out) === JSON.stringify(clip) ? clip : out;
}

/**
 * The clip after an edit made on artboard `name`: `before` is the clip's own values before the edit, `after` after it.
 * Each value an artboard holds that the edit changed goes into the override, and the clip keeps its own.
 */
export function routeClipEdit(before: Clip, after: Clip, name: string): Clip {
  const out: Clip = structuredClone(after);
  const o: ClipOverride = structuredClone(after.overrides?.[name] ?? {});
  const a = after as unknown as Record<string, unknown>, b = before as unknown as Record<string, unknown>, r = out as unknown as Record<string, unknown>;
  for (const k of OVERRIDE_LOOK)
    if (!same(a[k], b[k])) {
      (o as Record<string, unknown>)[k] = a[k];
      r[k] = b[k];
    }
  for (const part of PARTS) {
    const av = ownPart(after, part), bv = ownPart(before, part);
    if (!av || !bv) continue;
    const keys = part === "sticker" ? PART_KEYS.sticker : [...new Set([...Object.keys(av), ...Object.keys(bv)])];
    let changed = false;
    for (const k of keys) {
      if (same(av[k], bv[k])) continue;
      const into = ((o as Record<string, unknown>)[part] ??= {}) as Record<string, unknown>;
      into[k] = av[k];
      changed = true;
    }
    if (!changed) continue;
    if (part === "sticker") r.sticker = { ...(av as object), ...Object.fromEntries(PART_KEYS.sticker.map((k) => [k, bv[k]])) };
    else r[part] = structuredClone(b[part]);
  }
  if (after.renderable && before.renderable) {
    const ai = inputsOf(after), bi = inputsOf(before);
    let changed = false;
    for (const k of new Set([...Object.keys(ai), ...Object.keys(bi)]))
      if (!same(ai[k], bi[k]) && ai[k] !== undefined) {
        (o.inputs ??= {})[k] = ai[k]!;
        changed = true;
      }
    if (changed) out.renderable = withInputs(out, bi);
  }
  if (after.kind === before.kind && after.assetId !== before.assetId && before.assetId && after.assetId) {
    o.assetId = after.assetId;
    out.assetId = before.assetId;
  }
  out.overrides = withOverride(out.overrides, name, trimmed(out, o));
  const was = new Map((before.effects ?? []).map((e) => [e.id, e]));
  out.effects = (out.effects ?? []).map((e) => {
    const p = was.get(e.id);
    if (!p) return e;
    const eo: EffectOverride = structuredClone(e.overrides?.[name] ?? {});
    let changed = false;
    if (e.enabled !== p.enabled) {
      eo.enabled = e.enabled;
      changed = true;
    }
    for (const k of new Set([...Object.keys(e.params), ...Object.keys(p.params)]))
      if (!same(e.params[k], p.params[k]) && e.params[k] !== undefined) {
        (eo.params ??= {})[k] = e.params[k]!;
        changed = true;
      }
    if (!changed) return e;
    const kept: EffectInstance = { ...e, enabled: p.enabled, params: { ...p.params } };
    kept.overrides = withOverride(e.overrides, name, trimmedEffect(out, kept, eo));
    if (!kept.overrides) delete kept.overrides;
    return kept;
  });
  return out;
}

/** The keys of each part an artboard holds (a title's typewriter is the clip's on every artboard, as is a shape's kind). */
const PART_KEYS: Record<Part, readonly string[]> = {
  transform: ["x", "y", "scaleX", "scaleY", "rotation", "anchorX", "anchorY"],
  color: ["exposure", "contrast", "saturation", "temperature", "brightness", "hue"],
  crop: ["top", "right", "bottom", "left"],
  text: ["text", "fontFamily", "fontSize", "color", "bold", "italic", "align", "background", "strokeColor", "strokeWidth"],
  sticker: ["fill", "stroke", "strokeWidth"],
};

/** Whether an edit changed where the clip is in time (then its keys moved with it, the artboard's as well). */
const retimed = (a: Clip, b: Clip) => !same(a.start, b.start) || !same(a.duration, b.duration) || !same(a.inPoint, b.inPoint) || !same(a.speed, b.speed);

/**
 * An edit made on artboard `name`: `recipe` runs on the clip as that artboard shows it, and the result is the clip with
 * its own values where an artboard holds one and the edit's changes of those in the artboard's override (a value set
 * back to the clip's own leaves it). What no artboard holds (timing, the sound) the edit changes on the clip.
 *
 * Keys of a picture property or an effect's param the edit changed are the artboard's (on it the property follows
 * them), and all of them taken off leave "no keys here" when the clip keys it. An edit that moved the clip in time
 * moves keys as a whole: each property's keys stay where they were, the artboard's in its override and the clip's on
 * the clip. An effect the edit removed or added is the clip's, and so are its keys.
 */
export function editOnArtboard(own: Clip, name: string, recipe: (clip: Clip) => void): Clip {
  const before = clipOn(own, name);
  const after = structuredClone(before);
  recipe(after);
  const out: Clip = structuredClone(after);
  const o: ClipOverride = structuredClone(after.overrides?.[name] ?? {});
  const a = after as unknown as Record<string, unknown>, b = before as unknown as Record<string, unknown>;
  const ownR = own as unknown as Record<string, unknown>, r = out as unknown as Record<string, unknown>;
  for (const k of OVERRIDE_LOOK) {
    if (!same(a[k], b[k])) (o as Record<string, unknown>)[k] = a[k];
    r[k] = ownR[k];
  }
  for (const part of PARTS) {
    const av = ownPart(after, part), bv = part === "crop" || b[part] ? ownPart(before, part) : undefined;
    const ov = ownR[part] as Record<string, unknown> | undefined;
    if (!av || !a[part] && part !== "crop") continue;
    for (const k of PART_KEYS[part]) {
      if (!same(av[k], bv?.[k])) (((o as Record<string, unknown>)[part] ??= {}) as Record<string, unknown>)[k] = av[k];
    }
    if (part === "crop") r.crop = own.crop ? structuredClone(own.crop) : undefined;
    else if (ov) r[part] = { ...(av as object), ...Object.fromEntries(PART_KEYS[part].filter((k) => k in ov).map((k) => [k, ov[k]])) };
  }
  if (after.renderable && own.renderable) {
    const ai = inputsOf(after), bi = inputsOf(before);
    for (const k of new Set([...Object.keys(ai), ...Object.keys(bi)])) if (ai[k] !== undefined && !same(ai[k], bi[k])) (o.inputs ??= {})[k] = ai[k]!;
    out.renderable = withInputs(after, inputsOf(own));
  }
  if (after.kind === own.kind && after.assetId && after.assetId !== before.assetId) o.assetId = after.assetId;
  out.assetId = own.assetId;
  // Keys. A changed key of a picture property or an effect's param is the artboard's; of the sound, the clip's. An edit
  // that moved the clip in time moves both: the clip's keys as the edit moves them on the clip itself, the artboard's as
  // it moves them on what the artboard shows.
  const moved = retimed(after, before);
  let ownAfter: Clip | null = null;
  if (moved) recipe((ownAfter = structuredClone(own)));
  const clipKeys = new Map((own.keyframes ?? []).map((t) => [t.property, t]));
  // The artboard's keys as the edit left them (a reset takes them off).
  const artboardKeys = new Map([...(after.overrides?.[name]?.keyframes ?? []), ...effectKeysOf(after, name)].map((t) => [t.property, t]));
  const kept = new Set((own.effects ?? []).filter((e) => after.effects?.some((x) => x.id === e.id)).map((e) => e.id));
  const put = (m: Map<string, KeyframeTrack>, p: string, t: KeyframeTrack | undefined) => (t ? m.set(p, structuredClone(t)) : m.delete(p));
  const props = new Set([after, before, ownAfter].flatMap((c) => (c?.keyframes ?? []).map((t) => t.property)));
  for (const p of props) {
    const at = trackOf(after.keyframes, p), bt = trackOf(before.keyframes, p);
    const fx = EFFECT_KEY.exec(p);
    const held = fx ? kept.has(fx[1]!) : (OVERRIDE_ANIMATABLE as readonly string[]).includes(p);
    if (ownAfter) {
      put(clipKeys, p, trackOf(ownAfter.keyframes, p));
      if (held && artboardKeys.get(p)?.keys.length) put(artboardKeys, p, at);
    } else if (!sameKeys(at, bt)) {
      if (!held) put(clipKeys, p, at);
      else if (at || !trackOf(own.keyframes, p)) put(artboardKeys, p, at);
      else artboardKeys.set(p, { property: p, keys: [] });
    }
  }
  if (clipKeys.size || own.keyframes) out.keyframes = [...clipKeys.values()];
  else delete out.keyframes;
  const pictureKeys = [...artboardKeys.values()].filter((t) => !EFFECT_KEY.test(t.property));
  if (pictureKeys.length) o.keyframes = pictureKeys;
  else delete o.keyframes;
  const owned = new Map((own.effects ?? []).map((e) => [e.id, e]));
  const shown = new Map((before.effects ?? []).map((e) => [e.id, e]));
  out.effects = (out.effects ?? []).map((e) => {
    const m = owned.get(e.id), p = shown.get(e.id);
    if (!m || !p) return e;
    const eo: EffectOverride = structuredClone(e.overrides?.[name] ?? {});
    if (e.enabled !== p.enabled) eo.enabled = e.enabled;
    for (const k of new Set([...Object.keys(e.params), ...Object.keys(p.params)]))
      if (e.params[k] !== undefined && !same(e.params[k], p.params[k])) (eo.params ??= {})[k] = e.params[k]!;
    const keys = [...artboardKeys.values()].filter((t) => t.property.startsWith(`effect.${e.id}.`));
    if (keys.length) eo.keyframes = keys;
    else delete eo.keyframes;
    const effect: EffectInstance = { ...e, enabled: m.enabled, params: { ...e.params, ...m.params } };
    const overrides = withOverride(e.overrides, name, trimmedEffect(out, effect, eo));
    if (overrides) effect.overrides = overrides;
    else delete effect.overrides;
    return effect;
  });
  out.overrides = withOverride(out.overrides, name, trimmed(out, o));
  return out;
}

/**
 * The graph after an edit `before` → `after` made while artboard `name` is chosen: each clip the edit changed has
 * what an artboard holds moved into its override on `name` (`routeClipEdit`). No artboard of that name: `after`.
 */
export function routeToArtboard(before: OpGraph, after: OpGraph, name: string | null | undefined): OpGraph {
  if (!name || before === after) return after;
  const composite = Object.values(after.nodes).find((n) => n.type === VIDEO_OP.composite);
  const artboards = (composite ? (literals(composite).artboards as VideoArtboard[] | undefined) : undefined) ?? [];
  if (!artboards.some((a) => a.name === name)) return after;
  let g = after;
  for (const [id, node] of Object.entries(after.nodes)) {
    const was = before.nodes[id];
    if (node.type !== VIDEO_OP.clip || !was || was === node || was.inputs === node.inputs) continue;
    const b = { id, trackId: "", ...(literals(was) as unknown as Omit<Clip, "id" | "trackId">) } as Clip;
    g = editClipNode(g, id, (c) => {
      const routed = routeClipEdit(b, c, name);
      for (const k of Object.keys(c)) if (!(k in routed)) (c as unknown as Record<string, unknown>)[k] = undefined;
      Object.assign(c, routed, { overrides: routed.overrides });
    });
  }
  return g;
}

/** The fields of the clip artboard `name` overrides, as paths: `opacity`, `transform.x`, `text.fontSize`,
 *  `sticker.fill`, `inputs.<parameter>`, `keyframes.<property>` (an effect's param is `keyframes.effect.<id>.<param>`),
 *  `assetId`, `effect.<id>.<param>`, `effect.<id>.enabled`. */
export function overriddenPaths(clip: Clip, name: string | null): string[] {
  if (!name) return [];
  const o = clip.overrides?.[name];
  const out: string[] = [];
  if (o) {
    for (const k of OVERRIDE_LOOK) if (o[k] !== undefined) out.push(k);
    for (const part of PARTS) for (const k of Object.keys((o[part] as Record<string, unknown> | undefined) ?? {})) out.push(`${part}.${k}`);
    for (const k of Object.keys(o.inputs ?? {})) out.push(`inputs.${k}`);
    for (const t of o.keyframes ?? []) out.push(`keyframes.${t.property}`);
    if (o.assetId) out.push("assetId");
  }
  for (const e of clip.effects ?? []) {
    const eo = e.overrides?.[name];
    if (!eo) continue;
    if (eo.enabled !== undefined) out.push(`effect.${e.id}.enabled`);
    for (const k of Object.keys(eo.params ?? {})) out.push(`effect.${e.id}.${k}`);
    for (const t of eo.keyframes ?? []) out.push(`keyframes.${t.property}`);
  }
  return out;
}

/** The clip with the override of `paths` on artboard `name` taken out (all of it when `paths` is absent). */
export function resetOverride(clip: Clip, name: string, paths?: readonly string[]): Clip {
  const out: Clip = structuredClone(clip);
  const drop = (p: string) => !paths || paths.includes(p);
  const o = out.overrides?.[name];
  if (o) {
    for (const k of OVERRIDE_LOOK) if (drop(k)) delete o[k];
    for (const part of [...PARTS, "inputs"] as const) {
      const values = o[part] as Record<string, unknown> | undefined;
      if (!values) continue;
      for (const k of Object.keys(values)) if (drop(`${part}.${k}`)) delete values[k];
      if (!Object.keys(values).length) delete o[part];
    }
    if (o.keyframes) {
      o.keyframes = o.keyframes.filter((t) => !drop(`keyframes.${t.property}`));
      if (!o.keyframes.length) delete o.keyframes;
    }
    if (drop("assetId")) delete o.assetId;
    out.overrides = withOverride(out.overrides, name, Object.keys(o).length ? o : null);
  }
  out.effects = (out.effects ?? []).map((e) => {
    const eo = e.overrides?.[name];
    if (!eo) return e;
    if (drop(`effect.${e.id}.enabled`)) delete eo.enabled;
    for (const k of Object.keys(eo.params ?? {})) if (drop(`effect.${e.id}.${k}`)) delete eo.params![k];
    if (eo.params && !Object.keys(eo.params).length) delete eo.params;
    if (eo.keyframes) {
      eo.keyframes = eo.keyframes.filter((t) => !drop(`keyframes.${t.property}`));
      if (!eo.keyframes.length) delete eo.keyframes;
    }
    const overrides = withOverride(e.overrides, name, Object.keys(eo).length ? eo : null);
    const next = { ...e };
    if (overrides) next.overrides = overrides;
    else delete next.overrides;
    return next;
  });
  return out;
}

/** The clip with every override on artboard `name` taken out (the artboard is gone). */
export function dropArtboard(clip: Clip, name: string): Clip {
  return resetOverride(clip, name);
}

/** The clip with its overrides (and its effects') on artboard `from` named `to`. */
export function renameOnClip(clip: Clip, from: string, to: string): Clip {
  const rename = <T>(o: Record<string, T> | undefined) => (o && from in o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k === from ? to : k, v])) : o);
  const out: Clip = { ...clip, effects: (clip.effects ?? []).map((e) => (e.overrides?.[from] ? { ...e, overrides: rename(e.overrides) } : e)) };
  if (clip.overrides) out.overrides = rename(clip.overrides);
  return out;
}

/**
 * The graph with the artboard `from` named `to`: the video's artboard and every override that names it. Null when the
 * video has no artboard `from`, or already one named `to` (an override names one artboard).
 */
export function renameArtboard(graph: OpGraph, from: string, to: string): OpGraph | null {
  const composite = Object.values(graph.nodes).find((n) => n.type === VIDEO_OP.composite);
  const artboards = (composite ? (literals(composite).artboards as VideoArtboard[] | undefined) : undefined) ?? [];
  if (!to || from === to || !artboards.some((a) => a.name === from) || artboards.some((a) => a.name === to)) return null;
  let g = editComposite(graph, (m) => void (m.artboards = (m.artboards ?? []).map((a) => (a.name === from ? { ...a, name: to } : a))));
  for (const [id, node] of Object.entries(g.nodes)) {
    if (node.type !== VIDEO_OP.clip) continue;
    const c = literals(node) as unknown as Clip;
    if (!c.overrides?.[from] && !c.effects?.some((e) => e.overrides?.[from])) continue;
    g = editClipNode(g, id, (x) => {
      const next = renameOnClip(x, from, to);
      Object.assign(x, next, { overrides: next.overrides });
    });
  }
  return g;
}
