/**
 * A SONG WHOSE SOURCE OF TRUTH IS CODE — the edits the music studio makes, written back into the `.mus.tsx` that
 * declares it (docs/formats.md § code as the source of truth).
 *
 * The file runs in the sandbox and declares the studio's own graph (the SDK's `media.ts`: `<song>`, `<track>`,
 * `<instrument>`, the effects, `<clip>`, `<note>`). Each node carries `meta.source`, and a midi clip carries its notes'
 * elements in `meta.sources`. The studio edits that graph with its usual gestures (draw a note in the piano roll,
 * drag a clip, turn the tempo). `writeBackSong` compares the graph as the file declared it with the edited one, node
 * by node and note by note, and turns each difference into the smallest text edit: a changed value rewrites its
 * literal, a new note, clip, effect or track is a new element beside its kind, a removed one loses its lines.
 *
 * A moved clip, track or effect is cut from where it was written and written where it goes, comments and all.
 *
 * A song's structure (its players, motifs, sections, voices, phrases, the room, the buses, the master: the
 * `score.<tag>` nodes) is written back attribute by attribute: a changed field of an element rewrites that attribute.
 *
 * Refused, by name, where the edit is made — the code computes what it computes on purpose:
 *   - an attribute that is an expression (a note's pitch from a scale), or that may come from a spread;
 *   - an element that runs more than once (notes made by `.map`): an edit to one note would change all of them;
 *   - a note, a clip or a track that the song's structure computes (`expandSong`): the voice is edited in the code;
 *   - an element of the structure added, removed or moved (a new section, a voice's item): written in the code;
 *   - what the vocabulary has no words for yet: a nested song, a generated file that has no path beside the song,
 *     a track that changes from an instrument to audio clips, or back.
 *
 * PURE: text and graphs in, text or a refusal out.
 */
import { canonical, literals, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { codeSource, refuse } from "@commandagi/document/code/source";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import { CodeRefusal, SourceEdits, writeBack, type CodeFile, type NewElement, type SourceOptions, type Written, type WriteBack } from "@commandagi/document/code/write-back";
import type { SourceElement } from "@commandagi/document/code/source";
import { createMusicRegistry } from "./registry";
import { listTracks, masterNode, masterParams, type TrackView } from "./project";
import { computedBy, withoutExpansion } from "./song-expansion";
import { isScoreNode, structureMeaning } from "./song-score";
import { MUSIC_NODE, NOTE_EXPRESSION, effectKindOf, type EffectParams, type InstrumentParams, type MasterParams, type MidiClipParams, type Note, type SampleParams, type TrackParams } from "./types";

export type { WriteBack } from "@commandagi/document/code/write-back";

const registry = createMusicRegistry();
const defaults = <T>(type: string): T => (registry.get(type)?.defaultInputs?.() ?? {}) as T;
const TRACK = defaults<TrackParams>(MUSIC_NODE.track);
const MASTER = defaults<MasterParams>(MUSIC_NODE.master);
const TRACK_FIELDS = ["name", "volumeDb", "pan", "mute", "solo", "colorIndex"] as const;
/** A track's place in the room and the bus it feeds: written when given. */
const TRACK_MIX = ["place", "out"] as const;
/** What a song says of its score on the `<song>` itself. */
const SCORE_FIELDS = ["key", "style", "seed", "form", "rules", "tuningHz"] as const;
/** An effect node's tag in a song (its kind: `fx.reverb` → `<reverb>`). */
const effectTag = effectKindOf;
const EPS = 1e-6;
const round = (v: number) => Math.round(v * 1e6) / 1e6;
const same = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < EPS : canonical(a ?? null) === canonical(b ?? null);
/** Numbers rounded to a millionth, so a value written as a literal and read again compares equal. */
function rounded(v: unknown): unknown {
  if (typeof v === "number") return round(v);
  if (Array.isArray(v)) return v.map(rounded);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rounded(x)]));
  return v;
}

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
/** A MIDI pitch's name: 60 is "C4". */
export const noteName = (p: number) => `${NAMES[((p % 12) + 12) % 12]}${Math.floor(p / 12) - 1}`;

// ── What a song means ────────────────────────────────────────────────────────────────────────────────────────────

const node = (g: OpGraph, id: string | null) => (id ? g.nodes[id] : undefined);
const clipOf = (g: OpGraph, id: string) => literals(g.nodes[id]) as unknown as MidiClipParams;
const sampleOf = (g: OpGraph, id: string) => literals(g.nodes[id]) as unknown as SampleParams;
const notesOf = (g: OpGraph, id: string): Note[] => (Array.isArray(clipOf(g, id).notes) ? clipOf(g, id).notes : []);
/** An audio clip as the code says it (what a run declares from `<clip src>`). */
const audioClipMeaning = (c: SampleParams) => ({ name: c.name, src: c.src ?? null, url: c.url ?? null, start: c.start, length: c.length, in: c.offsetSeconds ?? 0, volume: c.gain ?? 1, loop: !!c.loop });
/** Whether a track holds audio clips: a player with something on it (a `<track>` with nothing in it has no player). */
const audioTrack = (t: TrackView) => !!t.playerId && (t.audioClipIds.length > 0 || t.effectIds.length > 0);

/** What a song means, as one comparable value (the round trip's invariant: a written file declares the edited song). */
export function songMeaning(graph: OpGraph): string {
  // What the structure computes is no part of what the code says.
  const g = withoutExpansion(graph);
  const m = masterParams(g) as MasterParams & Record<string, unknown>;
  return canonical(
    rounded({
      master: { volumeDb: m.volumeDb, tempo: m.tempo, timeSig: m.timeSig, bars: m.bars, cycle: m.cycle ?? null },
      score: Object.fromEntries(SCORE_FIELDS.map((k) => [k, m[k] ?? null])),
      structure: structureMeaning(g),
      tracks: listTracks(g).map((t) => ({
        track: Object.fromEntries([...TRACK_FIELDS, ...TRACK_MIX, "sends" as const].map((k) => [k, (t.track as unknown as Record<string, unknown>)[k] ?? null])),
        instrument: t.instrument ? { name: t.instrument.name, spec: t.instrument.spec } : null,
        audio: audioTrack(t),
        effects: t.effectIds.map((id) => ({ type: g.nodes[id]!.type, ...(literals(g.nodes[id]) as object) })),
        clips: t.clipIds.map((id) => {
          const c = clipOf(g, id);
          return { name: c.name, start: c.start, length: c.length, loop: !!c.loop, notes: notesOf(g, id).map((n) => [n.pitch, n.start, n.dur, n.vel, ...expressionOf(n)]) };
        }),
        audioClips: t.audioClipIds.map((id) => audioClipMeaning(sampleOf(g, id))),
      })),
    }),
  );
}

/** The song an empty file declares: a master bus and nothing on it (its first edit writes the file's song). */
export function emptySong(name: string): OpGraph {
  return {
    id: `music_${name.replace(/[^A-Za-z0-9_.-]+/g, "_")}`,
    nodes: { master: { id: "master", type: MUSIC_NODE.master, inputs: { ...MASTER, name: "Master" } } },
    outputs: ["master"],
    meta: { domain: "music", name },
  };
}

/**
 * The evaluated graph with the ids of the edited one where both are the same thing (the same track, its chain, the
 * same clip and note by position), so the studio keeps its selection when the file's run replaces the edit.
 */
export function adoptSongIds(evaluated: OpGraph, edited: OpGraph): OpGraph {
  const rename = new Map<string, string>();
  const notes = new Map<string, string>();
  const pair = (from: string | null | undefined, to: string | null | undefined) => {
    if (from && to && from !== to && evaluated.nodes[from]?.type === edited.nodes[to]?.type) rename.set(from, to);
  };
  pair(masterNode(evaluated)?.id, masterNode(edited)?.id);
  const D = listTracks(edited);
  listTracks(evaluated).forEach((e, i) => {
    const d = D[i];
    if (!d) return;
    pair(e.trackId, d.trackId);
    pair(e.instrumentId, d.instrumentId);
    pair(e.playerId, d.playerId);
    e.effectIds.forEach((x, j) => pair(x, d.effectIds[j]));
    e.audioClipIds.forEach((x, j) => pair(x, d.audioClipIds[j]));
    e.clipIds.forEach((c, j) => {
      const dc = d.clipIds[j];
      if (!dc) return;
      pair(c, dc);
      const dn = notesOf(edited, dc);
      notesOf(evaluated, c).forEach((n, k) => {
        if (dn[k] && dn[k]!.id !== n.id) notes.set(n.id, dn[k]!.id);
      });
    });
  });
  if (!rename.size && !notes.size) return evaluated;
  const taken = new Set(Object.keys(evaluated.nodes).filter((id) => !rename.has(id)));
  for (const [from, to] of [...rename]) if (taken.has(to)) rename.delete(from);
  const id = (x: string) => rename.get(x) ?? x;
  const nodes: OpGraph["nodes"] = {};
  for (const n of Object.values(evaluated.nodes)) {
    const inputs: Record<string, unknown> = {};
    for (const [port, v] of Object.entries(n.inputs)) {
      const w = v as { wire?: { node: string; port: string } };
      if (w && typeof w === "object" && w.wire && typeof w.wire.node === "string") inputs[port] = { ...w, wire: { ...w.wire, node: id(w.wire.node) } };
      else if (port === "notes" && Array.isArray(v)) inputs[port] = (v as Note[]).map((x) => ({ ...x, id: notes.get(x.id) ?? x.id }));
      else inputs[port] = v;
    }
    let meta = n.meta;
    const held = meta?.sources as Record<string, unknown> | undefined;
    if (held) meta = { ...meta, sources: Object.fromEntries(Object.entries(held).map(([k, s]) => [k.startsWith("note:") ? `note:${notes.get(k.slice(5)) ?? k.slice(5)}` : k, s])) };
    nodes[id(n.id)] = { ...n, id: id(n.id), inputs, ...(meta ? { meta } : {}) };
  }
  return { ...evaluated, nodes, ...(evaluated.outputs ? { outputs: evaluated.outputs.map(id) } : {}) };
}

// ── Writing the difference back ────────────────────────────────────────────────────────────────────────────────

/** A tempo as written: a number when it is one tempo from the start, else its map. */
const tempoValue = (tempo: MasterParams["tempo"]) => (tempo.length === 1 && tempo[0]!.atBeat === 0 ? tempo[0]!.bpm : tempo.map((c) => ({ atBeat: c.atBeat, bpm: c.bpm })));

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the graph the
 * text declared (each node's `meta.source` names its element); `after` is the song after the edit, with the same ids
 * for what it kept. `name` titles a file that was empty.
 */
export function writeBackSong(text: string, before: OpGraph, after: OpGraph, name = "Song", file: CodeFile = {}): WriteBack {
  const opts: SourceOptions = { language: file.language, map: file.map ?? before.meta?.sourceMap, signatures: SIGNATURES.media, module: "media" };
  return writeBack(() => write(text, before, after, name, opts));
}

interface Entry {
  view: TrackView;
  node: GraphNode;
}

/** Ids of a longest common subsequence of two lists: what stays where it is written; the rest moves. */
function lcs(a: readonly string[], b: readonly string[]): Set<string> {
  const n = a.length, m = b.length;
  const t = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out = new Set<string>();
  for (let i = 0, j = 0; i < n && j < m; )
    if (a[i] === b[j]) (out.add(a[i]!), i++, j++);
    else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  return out;
}

/** Write `item` into `parent` after `anchor`; without one, before `first` (the first child that stays), else last. */
function insertAt(w: SourceEdits, parent: SourceElement, anchor: SourceElement | null, first: SourceElement | null, item: Written): void {
  if (anchor) w.insert(parent, anchor, item);
  else if (first) w.insertBefore(first, item);
  else w.insert(parent, null, item);
}

const allClips = (t: TrackView) => [...t.clipIds, ...t.audioClipIds];
const clipName = (g: OpGraph, id: string) => (g.nodes[id]?.type === MUSIC_NODE.sample ? sampleOf(g, id).name : clipOf(g, id).name);

/** What the song's structure computes, as one comparable value by node. */
function computedNodes(g: OpGraph): Map<string, string> {
  return new Map(Object.values(g.nodes).filter((n) => computedBy(n) !== undefined).map((n) => [n.id, canonical({ type: n.type, inputs: literals(n) })]));
}

/** Refuse an edit to what the structure computes: a note of a player's clip, the clip, its track. */
function refuseComputed(before: OpGraph, after: OpGraph): void {
  const b = computedNodes(before), a = computedNodes(after);
  for (const [id, was] of b) {
    if (a.get(id) === was) continue;
    const n = before.nodes[id]!;
    const what = n.type === MUSIC_NODE.midiClip ? `the clip "${clipOf(before, id).name}"` : `the track "${String((literals(n) as { name?: string }).name)}"`;
    throw refuse("musicComputed", { what, player: computedBy(n)! }, id);
  }
  for (const id of a.keys()) if (!b.has(id)) throw refuse("musicComputed", { what: `"${id}"`, player: computedBy(after.nodes[id])! }, id);
}

/** Write a changed field of an element of the structure into its attribute; refuse an element added, removed or moved. */
function diffStructure(w: SourceEdits, before: OpGraph, after: OpGraph): void {
  const ids = (g: OpGraph) => Object.values(g.nodes).filter(isScoreNode).map((n) => n.id);
  const tag = (n: GraphNode) => `<${n.type.slice("score.".length)}>`;
  const B = ids(before), A = ids(after);
  for (const id of A) if (!before.nodes[id] || before.nodes[id]!.type !== after.nodes[id]!.type) throw refuse("musicStructure", { what: `a new ${tag(after.nodes[id]!)}` }, id);
  for (const id of B) {
    const b = before.nodes[id]!, a = after.nodes[id];
    if (!a || !isScoreNode(a)) throw refuse("musicStructure", { what: `removing the ${tag(b)} "${id}"` }, id);
    const fb = literals(b) as Record<string, unknown>, fa = literals(a) as Record<string, unknown>;
    if (!same(fb.children ?? [], fa.children ?? [])) throw refuse("musicStructure", { what: `a change to what the ${tag(b)} "${id}" holds` }, id);
    const label = fb.name ?? fb.player ?? fb.motif;
    const what = `the ${tag(b)}${typeof label === "string" ? ` "${label}"` : ""}`;
    for (const k of new Set([...Object.keys(fb), ...Object.keys(fa)])) if (k !== "children" && !same(rounded(fb[k]), rounded(fa[k]))) w.setProp(b.meta?.source, what, k, fa[k], id);
  }
  const mb = literals(masterNode(before)) as { score?: string[] }, ma = literals(masterNode(after)) as { score?: string[] };
  if (!same(mb.score ?? [], ma.score ?? [])) throw refuse("musicStructure", { what: "a change to the order of the song's elements" });
}

function write(text: string, before: OpGraph, after: OpGraph, name: string, opts: SourceOptions): string {
  refuseComputed(before, after);
  before = withoutExpansion(before);
  after = withoutExpansion(after);
  if (songMeaning(before) === songMeaning(after)) return text;
  const masterB = masterNode(before);
  const rootSrc = masterB?.meta?.source;
  if (!rootSrc) {
    if (text.trim()) {
      const empty = codeSource(opts.language ?? "tsx", "", opts);
      throw refuse("noRoot", { tag: "error" in empty ? "<song>" : empty.label("song") });
    }
    return skeleton(name, after, opts);
  }
  const w = new SourceEdits(text, opts);
  const root = w.element(rootSrc, "the song");
  const mb = masterParams(before), ma = masterParams(after);
  if (!same(ma.volumeDb, mb.volumeDb)) w.setProp(rootSrc, "the song", "volumeDb", ma.volumeDb);
  if (!same(rounded(ma.tempo), rounded(mb.tempo))) w.setProp(rootSrc, "the song", "tempo", tempoValue(ma.tempo));
  if (!same(ma.timeSig, mb.timeSig)) w.setProp(rootSrc, "the song", "meter", `${ma.timeSig.num}/${ma.timeSig.den}`);
  if (!same(ma.bars, mb.bars)) w.setProp(rootSrc, "the song", "bars", ma.bars);
  for (const k of SCORE_FIELDS) {
    const vb = (mb as unknown as Record<string, unknown>)[k], va = (ma as unknown as Record<string, unknown>)[k];
    if (!same(rounded(vb), rounded(va))) w.setProp(rootSrc, "the song", k, va);
  }
  diffStructure(w, before, after);
  if (!same(ma.cycle ?? null, mb.cycle ?? null)) {
    w.setProp(rootSrc, "the song", "cycleStart", ma.cycle ? round(ma.cycle.start) : undefined);
    w.setProp(rootSrc, "the song", "cycleEnd", ma.cycle ? round(ma.cycle.end) : undefined);
  }

  const entries = (g: OpGraph) => new Map(listTracks(g).map((view) => [view.trackId, { view, node: g.nodes[view.trackId]! } satisfies Entry]));
  const B = entries(before), A = entries(after);
  const clipTrack = (m: Map<string, Entry>) => new Map([...m.values()].flatMap((e) => allClips(e.view).map((c) => [c, e.view.trackId] as const)));
  const clipsB = clipTrack(B), clipsA = clipTrack(A);
  /** Clips that changed track: each is cut from its track's element and written into the other's. */
  const moved = [...clipsA].filter(([clip, track]) => clipsB.has(clip) && clipsB.get(clip) !== track).map(([clip, track]) => ({ clip, from: clipsB.get(clip)!, to: track }));
  const orderB = [...B.keys()].filter((id) => A.has(id)), orderA = [...A.keys()].filter((id) => B.has(id));
  const keptTracks = lcs(orderB, orderA);
  if (moved.some((m) => !keptTracks.has(m.from) || !keptTracks.has(m.to)))
    throw refuse("musicMoveAndReorder");

  for (const [id, b] of B) if (!A.has(id)) w.remove(b.node.meta?.source, `the track "${b.view.track.name}"`, id);
  let position = 0;
  for (const [id, a] of A) {
    const b = B.get(id);
    if (b) {
      diffTrack(w, before, after, b, a, new Set(moved.filter((m) => m.from === id).map((m) => m.clip)));
      // A track without colorIndex takes its position's: one that moves keeps its colour in writing.
      const src = b.node.meta?.source;
      if (same(a.view.track.colorIndex, b.view.track.colorIndex) && !w.has(src, "colorIndex") && a.view.track.colorIndex !== position)
        w.setProp(src, `the track "${a.view.track.name}"`, "colorIndex", a.view.track.colorIndex, id);
    }
    position++;
  }
  for (const m of moved) {
    const what = `the clip "${clipName(before, m.clip)}"`;
    const to = B.get(m.to)!;
    const el = w.element(before.nodes[m.clip]!.meta?.source, what, m.clip);
    const trackEl = w.element(to.node.meta?.source, `the track "${to.view.track.name}"`, m.to);
    // A clip that gained notes in the same edit is written anew (its new notes are not yet in its text).
    const grew = before.nodes[m.clip]!.type === MUSIC_NODE.midiClip && notesOf(after, m.clip).some((n) => !notesOf(before, m.clip).some((x) => x.id === n.id));
    w.insert(trackEl, null, grew ? clipElement(after, m.clip) : w.cut(el));
  }

  // Tracks: new ones and moved ones are written after the track before them that stays where it is.
  const first = orderB.find((id) => keptTracks.has(id));
  const firstEl = first ? w.element(B.get(first)!.node.meta?.source, `the track "${B.get(first)!.view.track.name}"`, first) : null;
  let anchor: SourceElement | null = null;
  position = 0;
  for (const [id, a] of A) {
    const b = B.get(id);
    if (b && keptTracks.has(id)) anchor = w.element(b.node.meta?.source, `the track "${b.view.track.name}"`, id);
    else if (b) {
      const el = w.element(b.node.meta?.source, `the track "${b.view.track.name}"`, id);
      w.removeElement(el, `the track "${b.view.track.name}"`, id);
      insertAt(w, root, anchor, firstEl, w.cut(el));
    } else insertAt(w, root, anchor, firstEl, trackElement(after, a.view, position));
    position++;
  }
  return w.text();
}

function diffTrack(w: SourceEdits, before: OpGraph, after: OpGraph, b: Entry, a: Entry, movedOut: ReadonlySet<string>): void {
  const what = `the track "${a.view.track.name}"`;
  const src = b.node.meta?.source;
  for (const k of TRACK_FIELDS) if (!same(a.view.track[k], b.view.track[k])) w.setProp(src, what, k, a.view.track[k], b.node.id);
  const mixB = b.view.track as unknown as Record<string, unknown>, mixA = a.view.track as unknown as Record<string, unknown>;
  for (const k of TRACK_MIX) if (!same(rounded(mixA[k]), rounded(mixB[k]))) w.setProp(src, what, k, mixA[k], b.node.id);
  if (!same(mixA.sends ?? [], mixB.sends ?? [])) throw refuse("musicStructure", { what: `a change to the sends of ${what}` }, b.node.id);

  // The instrument.
  const ib = node(before, b.view.instrumentId), ia = node(after, a.view.instrumentId);
  const kindOf = (t: TrackView) => (t.instrument ? "instrument" : audioTrack(t) ? "audio" : "none");
  const said = { instrument: "an instrument", audio: "audio clips", none: "nothing" } as const;
  const kindB = kindOf(b.view), kindA = kindOf(a.view);
  if (kindB !== kindA && kindB !== "none") throw refuse("musicKindChange", { what, from: said[kindB], to: said[kindA] }, a.node.id);
  if (kindB === "none" && kindA !== "none") {
    // A track that held nothing takes its first contents: written as its children.
    const trackEl = w.element(src, what, b.node.id);
    const kids = trackChildren(after, a.view);
    for (const k of kids) w.insert(trackEl, null, k);
    return;
  }
  if (ib && ia && a.view.instrument && b.view.instrument) {
    const sa = a.view.instrument.spec, sb = b.view.instrument.spec;
    const iw = `${what}'s instrument`;
    if (a.view.instrument.name !== b.view.instrument.name) w.setProp(ib.meta?.source, iw, "name", a.view.instrument.name, ib.id);
    // An instrument's fields are its attributes as written.
    for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) if (!same(rounded(sa[k]), rounded(sb[k]))) w.setProp(ib.meta?.source, iw, k, sa[k], ib.id);
  }
  diffChain(w, before, after, b, a, movedOut, ib);
}

/** A track's effects and clips. */
function diffChain(w: SourceEdits, before: OpGraph, after: OpGraph, b: Entry, a: Entry, movedOut: ReadonlySet<string>, ib: GraphNode | undefined): void {
  const what = `the track "${a.view.track.name}"`;
  const src = b.node.meta?.source;
  // The effects, in signal order: a moved one is cut and written after the effect before it that stays.
  const trackEl = w.element(src, what, b.node.id);
  const eb = b.view.effectIds, ea = a.view.effectIds;
  const keptFx = lcs(eb.filter((x) => ea.includes(x)), ea.filter((x) => eb.includes(x)));
  const fxWhat = (g: OpGraph, id: string) => `${what}'s ${effectTag(g.nodes[id]!.type)}`;
  for (const id of eb) if (!ea.includes(id)) w.remove(before.nodes[id]!.meta?.source, fxWhat(before, id), id);
  for (const id of ea) {
    if (!eb.includes(id)) continue;
    const fb = before.nodes[id]!, fa = after.nodes[id]!;
    const pa = literals(fa) as unknown as EffectParams, pb = literals(fb) as unknown as EffectParams;
    if (pa.name !== pb.name) w.setProp(fb.meta?.source, fxWhat(before, id), "name", pa.name, id);
    const sa = pa.spec as unknown as Record<string, unknown>, sb = pb.spec as unknown as Record<string, unknown>;
    for (const k of new Set([...Object.keys(sa), ...Object.keys(sb)])) if (k !== "kind" && !same(rounded(sa[k]), rounded(sb[k]))) w.setProp(fb.meta?.source, fxWhat(before, id), k, sa[k], id);
  }
  // Without an effect before it, an effect goes after the instrument (or first, on an audio track).
  const instEl = ib ? w.element(ib.meta?.source, `${what}'s instrument`, ib.id) : null;
  const firstChild = w.childrenOf(trackEl)[0] ?? null;
  let anchor: SourceElement | null = instEl;
  for (const id of ea) {
    if (keptFx.has(id)) {
      anchor = w.element(before.nodes[id]!.meta?.source, fxWhat(before, id), id);
      continue;
    }
    if (eb.includes(id)) {
      const el = w.element(before.nodes[id]!.meta?.source, fxWhat(before, id), id);
      w.removeElement(el, fxWhat(before, id), id);
      insertAt(w, trackEl, anchor, firstChild, w.cut(el));
    } else insertAt(w, trackEl, anchor, firstChild, effectElement(after.nodes[id]!.type, literals(after.nodes[id]!) as unknown as EffectParams));
  }

  // The clips and their notes.
  const cb = allClips(b.view), ca = allClips(a.view);
  for (const id of cb) {
    if (ca.includes(id)) continue;
    if (movedOut.has(id)) diffClip(w, before, after, id);
    w.remove(before.nodes[id]!.meta?.source, `the clip "${clipName(before, id)}"`, id);
  }
  const newClips: NewElement[] = [];
  for (const id of ca) {
    if (!cb.includes(id)) {
      if (!movedIn(before, id)) newClips.push(after.nodes[id]!.type === MUSIC_NODE.sample ? audioClipElement(after, id) : clipElement(after, id));
      continue;
    }
    diffClip(w, before, after, id);
  }
  for (const c of newClips) w.insert(trackEl, w.childrenOf(trackEl).at(-1) ?? null, c);
}

/** Whether a clip of the edited song was declared by the file already (on another track: it is moved, not new). */
const movedIn = (before: OpGraph, id: string) => !!before.nodes[id];

function diffClip(w: SourceEdits, before: OpGraph, after: OpGraph, id: string): void {
  const cn = before.nodes[id]!;
  if (cn.type === MUSIC_NODE.sample) {
    const ca = sampleOf(after, id), cb = sampleOf(before, id);
    const cw = `the clip "${cb.name}"`;
    if (!cb.src) throw refuse("musicNoPath", { what: cw }, id);
    if (ca.name !== cb.name) w.setProp(cn.meta?.source, cw, "name", ca.name, id);
    if (!same(ca.src, cb.src)) w.setProp(cn.meta?.source, cw, "src", ca.src, id);
    for (const [k, prop] of [["start", "start"], ["length", "length"], ["offsetSeconds", "in"], ["gain", "volume"]] as const)
      if (!same(ca[k] ?? 0, cb[k] ?? 0)) w.setProp(cn.meta?.source, cw, prop, round(ca[k] ?? 0), id);
    if (!!ca.loop !== !!cb.loop) w.setProp(cn.meta?.source, cw, "loop", !!ca.loop, id);
    return;
  }
  const ca = clipOf(after, id), cb = clipOf(before, id);
  const cw = `the clip "${cb.name}"`;
  for (const k of ["name", "start", "length"] as const) if (!same(ca[k], cb[k])) w.setProp(cn.meta?.source, cw, k, ca[k], id);
  if (!!ca.loop !== !!cb.loop) w.setProp(cn.meta?.source, cw, "loop", !!ca.loop, id);
  diffNotes(w, cn, notesOf(before, id), notesOf(after, id), cb.name);
}

function diffNotes(w: SourceEdits, clip: GraphNode, nb: Note[], na: Note[], clipName: string): void {
  const sources = (clip.meta?.sources ?? {}) as Record<string, unknown>;
  const before = new Map(nb.map((n) => [n.id, n]));
  const after = new Set(na.map((n) => n.id));
  const noteWhat = (n: Note) => `the note ${noteName(n.pitch)} at beat ${round(n.start)} of "${clipName}"`;
  for (const n of nb) if (!after.has(n.id)) w.remove(sources[`note:${n.id}`], noteWhat(n), clip.id);
  const added: NewElement[] = [];
  for (const n of na) {
    const was = before.get(n.id);
    if (!was) {
      added.push(noteElement(n));
      continue;
    }
    const src = sources[`note:${n.id}`];
    if (n.pitch !== was.pitch) w.setProp(src, noteWhat(was), "pitch", typeof w.literalOf(src, "pitch") === "string" ? pitchWritten(n.pitch) : n.pitch, clip.id);
    if (!same(n.start, was.start)) w.setProp(src, noteWhat(was), "start", round(n.start), clip.id);
    if (!same(n.dur, was.dur)) w.setProp(src, noteWhat(was), "duration", round(n.dur), clip.id);
    if (!same(n.vel, was.vel)) w.setProp(src, noteWhat(was), "velocity", round(n.vel), clip.id);
  }
  if (!added.length) return;
  const el = w.element(clip.meta?.source, `the clip "${clipName}"`, clip.id);
  w.once(clip.meta?.source, `the clip "${clipName}"`, clip.id);
  for (const t of added) w.insert(el, null, t);
}

// ── New elements ────────────────────────────────────────────────────────────────────────────────────────────────

/** A note's expression as written: its fields that are given, in order. */
const expressionOf = (n: Note): [string, unknown][] => NOTE_EXPRESSION.filter((k) => n[k] !== undefined).map((k) => [k, n[k]]);
/** A pitch as a new note writes it: a key by its name, a pitch between two keys as its number. */
const pitchWritten = (pitch: number) => (Number.isInteger(pitch) ? noteName(pitch) : pitch);
const noteElement = (n: Note): NewElement => ({ tag: "note", props: [["pitch", pitchWritten(n.pitch)], ["start", round(n.start)], ["duration", round(n.dur)], ["velocity", round(n.vel)], ...expressionOf(n)] });

function clipElement(g: OpGraph, id: string): NewElement {
  const c = clipOf(g, id);
  return { tag: "clip", props: [["name", c.name], ["start", c.start], ["length", c.length], ...(c.loop ? ([["loop", true]] as [string, unknown][]) : [])], children: notesOf(g, id).map(noteElement) };
}

/** A file's name without its folder and extension: what an audio clip is called when the code names none. */
const stemOf = (src: string) => src.replace(/^.*\//, "").replace(/\.[^.]+$/, "");

function audioClipElement(g: OpGraph, id: string): NewElement {
  const c = sampleOf(g, id);
  if (!c.src) throw refuse("musicNoPath", { what: `the clip "${c.name}"` }, id);
  const props: [string, unknown][] = [["src", c.src]];
  if (c.name !== stemOf(c.src)) props.push(["name", c.name]);
  props.push(["start", round(c.start)], ["length", round(c.length)]);
  if (!same(c.offsetSeconds ?? 0, 0)) props.push(["in", round(c.offsetSeconds ?? 0)]);
  if (!same(c.gain ?? 1, 1)) props.push(["volume", round(c.gain ?? 1)]);
  if (c.loop) props.push(["loop", true]);
  return { tag: "clip", props };
}

function instrumentElement(p: InstrumentParams, trackName: string): NewElement {
  const props: [string, unknown][] = [];
  if (p.name !== trackName) props.push(["name", p.name]);
  return { tag: "instrument", props: [...props, ...Object.entries(p.spec)] };
}

function effectElement(type: string, p: EffectParams): NewElement {
  const d = defaults<EffectParams>(type);
  const props: [string, unknown][] = [];
  if (p.name !== d.name) props.push(["name", p.name]);
  for (const [k, v] of Object.entries(p.spec)) if (k !== "kind") props.push([k, v]);
  return { tag: effectTag(type), props };
}

/** What a track holds, as written: its instrument, its effects and its clips (or its audio clips). */
function trackChildren(g: OpGraph, t: TrackView): NewElement[] {
  return [
    ...(t.instrument ? [instrumentElement(t.instrument, t.track.name)] : []),
    ...t.effectIds.map((id) => effectElement(g.nodes[id]!.type, literals(g.nodes[id]) as unknown as EffectParams)),
    ...(((t.track as unknown as { sends?: { bus: string; gainDb: number }[] }).sends ?? []).map((s) => ({ tag: "send", props: [["bus", s.bus], ["gainDb", s.gainDb]] }) as NewElement)),
    ...t.clipIds.map((id) => clipElement(g, id)),
    ...t.audioClipIds.map((id) => audioClipElement(g, id)),
  ];
}

function trackElement(g: OpGraph, t: TrackView, position: number): NewElement {
  if (!t.instrument && !t.playerId) throw refuse("musicNoInstrument", { name: t.track.name }, t.trackId);
  const props: [string, unknown][] = [["name", t.track.name]];
  for (const k of ["volumeDb", "pan", "mute", "solo"] as const) if (!same(t.track[k], TRACK[k])) props.push([k, t.track[k]]);
  for (const k of TRACK_MIX) if ((t.track as unknown as Record<string, unknown>)[k] !== undefined) props.push([k, (t.track as unknown as Record<string, unknown>)[k]]);
  if (t.track.colorIndex !== position) props.push(["colorIndex", t.track.colorIndex]);
  return { tag: "track", props, children: trackChildren(g, t) };
}

/** A file that was empty, as the song it now declares. */
function skeleton(name: string, g: OpGraph, opts: SourceOptions): string {
  const m = masterParams(g);
  const props: [string, unknown][] = [["name", name], ["tempo", tempoValue(m.tempo)], ["meter", `${m.timeSig.num}/${m.timeSig.den}`], ["bars", m.bars]];
  if (!same(m.volumeDb, MASTER.volumeDb)) props.push(["volumeDb", m.volumeDb]);
  if (m.cycle) props.push(["cycleStart", round(m.cycle.start)], ["cycleEnd", round(m.cycle.end)]);
  const file = codeSource(opts.language ?? "tsx", "", opts);
  if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
  return file.file({ tag: "song", props, children: listTracks(g).map((t, i) => trackElement(g, t, i)) }, [
    `${name}: a song in code. The music studio writes each edit to this file; edit it here as well.`,
  ]);
}
