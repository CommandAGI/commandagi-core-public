// A SONG'S STRUCTURE, READ FROM ITS GRAPH. A song's code declares its structure and performance as `score.<tag>`
// nodes (the SDK's `SONG_STRUCTURE`: each node's inputs are the element's attributes as written, and `children` the
// ids of what it holds in order). This file reads them as the compose layer's `Score` (compose/score.ts), and reads
// the mix a song declares beside it (buses, the room, the master). The catalogue (compose/catalogue.ts) names every
// element and its required fields, so a missing field is refused here by the element's own name.
//
// Pure: a graph in, plain data or a refusal out.
import { effectKinds, presets, resolveInstrument, type Bus, type EffectSpec, type InstrumentSpec, type Master, type Room, type Send } from "@commandagi/audio-core";
import { literals, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { ELEMENTS, type Ending, type Groove, type Motif, type Phrase, type Player, type Score, type Section, type TempoChange, type Voice, type VoiceItem } from "./compose";
import { masterNode, masterParams } from "./project";

/** The type of a structure node: `score.section` for `<section>`. */
export const SCORE_NODE = "score.";
export const isScoreNode = (n: GraphNode | undefined): boolean => !!n && n.type.startsWith(SCORE_NODE);
const tagOf = (n: GraphNode) => n.type.slice(SCORE_NODE.length);

type Fields = Record<string, unknown>;

/** A structure node's fields (no `children`), and the nodes it holds. */
function read(g: OpGraph, id: string): { tag: string; fields: Fields; children: string[]; id: string } {
  const n = g.nodes[id];
  if (!n || !isScoreNode(n)) throw new Error(`${id} is not an element of this song's structure`);
  const { children, ...fields } = literals(n) as Fields & { children?: string[] };
  return { tag: tagOf(n), fields, children: Array.isArray(children) ? children : [], id };
}

const REQUIRED = new Map(ELEMENTS.map((e) => [e.element, e.fields.filter((f) => f.required).map((f) => f.name)]));
const named = (tag: string, f: Fields) => `<${tag}${typeof f.name === "string" ? ` name="${f.name}"` : typeof f.player === "string" ? ` player="${f.player}"` : ""}>`;

/** The element's fields, with each field the catalogue requires. */
function required(tag: string, f: Fields): Fields {
  for (const k of REQUIRED.get(tag) ?? []) if (f[k] === undefined || f[k] === "") throw new Error(`${named(tag, f)} names its ${k}`);
  return f;
}

// ── Instruments and effects ──────────────────────────────────────────────────────────────────────────────────────

/** A family's instrument when its player names none. */
const FAMILY_PRESET: Record<string, keyof typeof presets | undefined> = {
  strings: "violin",
  woodwind: "flute",
  brass: "trumpet",
  keyboard: "grandPiano",
  plucked: "nylonGuitar",
  percussion: "marimba",
  drums: "drumKit",
  synth: "synthLead",
};

/** The instrument a family plays when its player names none; a voice has no model, so it is refused by name. */
export function familyInstrument(family: string, who: string): InstrumentSpec {
  const name = FAMILY_PRESET[family];
  if (!name) throw new Error(`${who} names no instrument, and the family ${family} has none of its own (give it an <instrument kind preset>)`);
  return resolveInstrument({ preset: name }, who);
}

/** An effect as the sound kernel takes it: its kind is one of the kernel's, and its fields are as the song writes them. */
export function kernelEffect(spec: Fields, who = "an effect"): EffectSpec {
  if (typeof spec.kind !== "string" || !effectKinds().includes(spec.kind)) throw new Error(`${who}: ${JSON.stringify(spec.kind)} is not an effect kind (${effectKinds().join(", ")})`);
  return spec as EffectSpec;
}

/** What a `<player>`, a `<bus>` or the `<master>` holds: its instrument, its effects in order and its sends. */
function chain(g: OpGraph, ids: readonly string[], who: string) {
  let instrument: InstrumentSpec | undefined;
  const effects: EffectSpec[] = [];
  const sends: Send[] = [];
  for (const id of ids) {
    const c = read(g, id);
    if (c.tag === "instrument") instrument = resolveInstrument(c.fields, who);
    else if (c.tag === "send") {
      if (typeof c.fields.bus !== "string") throw new Error(`${who}: a <send> names its bus`);
      sends.push({ bus: c.fields.bus, gainDb: typeof c.fields.gainDb === "number" ? c.fields.gainDb : 0 });
    } else effects.push(kernelEffect({ kind: c.tag, ...c.fields }, `${who}'s <${c.tag}>`));
  }
  return { instrument, effects, sends };
}

// ── The mix a song declares beside its tracks ─────────────────────────────────────────────────────────────────────

export interface SongMix {
  buses: Bus[];
  room?: Room;
  master?: Master;
}

const top = (g: OpGraph): string[] => {
  const ids = (literals(masterNode(g)) as { score?: unknown }).score;
  return Array.isArray(ids) ? (ids as string[]) : [];
};

/** The buses, the room and the master chain a song declares (`<bus>`, `<room>`, `<master>`). */
export function mixOf(g: OpGraph): SongMix {
  const mix: SongMix = { buses: [] };
  for (const id of top(g)) {
    const el = read(g, id);
    if (el.tag === "bus") {
      const f = el.fields;
      if (typeof f.name !== "string" || !f.name) throw new Error(`<bus> names itself (name="hall")`);
      const { effects, sends } = chain(g, el.children, `<bus name="${f.name}">`);
      mix.buses.push({
        id: f.name,
        ...(effects.length ? { effects } : {}),
        ...(typeof f.gainDb === "number" ? { gainDb: f.gainDb } : {}),
        ...(typeof f.pan === "number" ? { pan: f.pan } : {}),
        ...(sends.length ? { sends } : {}),
        ...(typeof f.out === "string" ? { out: f.out } : {}),
      });
    } else if (el.tag === "room") {
      if (mix.room) throw new Error(`a song has one <room>`);
      mix.room = required("room", el.fields) as unknown as Room;
    } else if (el.tag === "master") {
      if (mix.master) throw new Error(`a song has one <master>`);
      const { effects } = chain(g, el.children, "<master>");
      mix.master = { ...(el.fields as Master), ...(effects.length ? { effects } : {}) };
    }
  }
  return mix;
}

// ── The score ─────────────────────────────────────────────────────────────────────────────────────────────────────

function voiceOf(g: OpGraph, id: string): Voice {
  const v = read(g, id);
  const content = v.children.map((c) => {
    const item = read(g, c);
    return { type: item.tag, ...required(item.tag, item.fields) } as unknown as VoiceItem;
  });
  return { ...(required("voice", v.fields) as unknown as Voice), ...(content.length ? { content } : {}) };
}

function sectionOf(g: OpGraph, id: string): Section {
  const s = read(g, id);
  const section = { ...required("section", s.fields) } as unknown as Section;
  for (const c of s.children) {
    const el = read(g, c);
    if (el.tag === "voice") (section.voices ??= []).push(voiceOf(g, c));
    else if (el.tag === "phrase") (section.phrases ??= []).push(required("phrase", el.fields) as unknown as Phrase);
    else if (el.tag === "tempo") (section.tempoChanges ??= []).push(required("tempo", el.fields) as unknown as TempoChange);
    else if (el.tag === "groove") section.groove = el.fields as Groove;
    else if (el.tag === "ending") {
      const voices = el.children.map((v) => voiceOf(g, v));
      (section.endings ??= []).push({ ...(required("ending", el.fields) as unknown as Ending), ...(voices.length ? { voices } : {}) });
    }
  }
  return section;
}

/** Whether the song declares structure: at least one `<section>`. A song of tracks alone has no score. */
export const hasScore = (g: OpGraph): boolean => top(g).some((id) => g.nodes[id]?.type === `${SCORE_NODE}section`);

/**
 * The song's structure as a score, or null for a song that declares none (tracks of typed notes alone). The room
 * and the master are the song's (`mixOf`): a score carries them so `perform` gives them to the performance.
 */
export function scoreOf(g: OpGraph): Score | null {
  if (!hasScore(g)) {
    const stray = top(g).map((id) => read(g, id)).find((el) => ["player", "motif", "groove"].includes(el.tag));
    if (stray) throw new Error(`${named(stray.tag, stray.fields)} is declared, and no <section> uses it: a song's players play its sections`);
    return null;
  }
  const m = masterParams(g) as ReturnType<typeof masterParams> & { key?: string; meter?: string; style?: string; seed?: number; form?: string; rules?: Score["rules"]; tuningHz?: number };
  if (typeof m.key !== "string" || !m.key) throw new Error(`<song>: a song with sections names its key (key="D minor")`);
  if (m.tempo.length !== 1) throw new Error(`<song>: a song with sections has one tempo; a section changes it (<tempo at to over shape>)`);
  const players: Player[] = [];
  const motifs: Motif[] = [];
  const sections: Section[] = [];
  let groove: Groove | undefined;
  for (const id of top(g)) {
    const el = read(g, id);
    if (el.tag === "player") {
      const f = required("player", el.fields);
      const who = `<player name="${String(f.name)}">`;
      const { instrument, effects, sends } = chain(g, el.children, who);
      players.push({
        ...(f as unknown as Player),
        instrument: instrument ?? familyInstrument(String(f.family), who),
        ...(effects.length ? { effects } : {}),
        ...(sends.length ? { sends } : {}),
      });
    } else if (el.tag === "motif") motifs.push(required("motif", el.fields) as unknown as Motif);
    else if (el.tag === "groove") groove = el.fields as Groove;
    else if (el.tag === "section") sections.push(sectionOf(g, id));
  }
  const mix = mixOf(g);
  const name = (g.meta as { name?: string } | undefined)?.name;
  return {
    ...(name ? { name } : {}),
    key: m.key,
    meter: m.meter ?? `${m.timeSig.num}/${m.timeSig.den}`,
    tempo: m.tempo[0]!.bpm,
    ...(m.style !== undefined ? { style: m.style } : {}),
    ...(m.seed !== undefined ? { seed: m.seed } : {}),
    ...(m.tuningHz !== undefined ? { tuningHz: m.tuningHz } : {}),
    ...(m.form !== undefined ? { form: m.form } : {}),
    ...(m.rules !== undefined ? { rules: m.rules } : {}),
    ...(groove ? { groove } : {}),
    players,
    ...(motifs.length ? { motifs } : {}),
    sections,
    ...(mix.room ? { room: mix.room } : {}),
    ...(mix.master ? { master: mix.master } : {}),
  };
}

/** A song's structure as one comparable value (what `songMeaning` holds of it): each element as written, in order. */
export function structureMeaning(g: OpGraph): unknown {
  const walk = (id: string): unknown => {
    // An edit may leave an id that names nothing: the meaning says so, and the write-back refuses it by name.
    if (!isScoreNode(g.nodes[id])) return { missing: id };
    const el = read(g, id);
    return { tag: el.tag, ...el.fields, ...(el.children.length ? { children: el.children.map(walk) } : {}) };
  };
  return top(g).map(walk);
}
