// The render: a performance to PCM. One path serves offline and realtime: `createRenderer` answers blocks on
// demand (an AudioWorklet pulls them), and `render` pulls blocks until the music and its tails have ended.
//
// Rule: a sample depends only on the performance and its frame. The inner block is always BLOCK frames from frame
// 0, a part sleeps and wakes by its own notes alone, and a span is the whole render with its start discarded. So a
// span equals the same span cut from the whole render, and a caller's block size never changes a sample.
//
// The path of a block: each part's instrument and clips → its effects → its fader → its place in the room (the pan
// when it has none) → its bus or the master sum; the buses in the order they feed; then the room's late field into
// the master sum. `render` then runs the master chain over the whole result, when the performance has a `master`.
// A master's loudness gain is measured on what was rendered, so the rule above holds for the mix and not for a
// mastered span. The block renderer (`createRenderer`) gives the mix before the master.
//
// An effect may listen to another part or bus (its spec's `sidechain`): that node's sound after its own effects and
// before its fader, for the same frames. So a block makes the nodes in an order where every node comes after the
// nodes that feed it and the nodes it listens to; a cycle of the two is refused by name. With no sidechain the
// order is the parts as declared, then the buses as they feed.
//
// A renderer that sounds can be changed (the music studio plays through one): `start` begins anywhere at no cost,
// `cycle` goes round a span, `update` takes an edited performance, `noteOn` and `noteOff` play a held key. None of
// them is on `render`'s path: its samples are held by render.golden.test.ts.
import type { AudioClip, Bus, EffectSpec, NoteEvent, Part, Pcm, Performance, RenderOptions, Rendered, Send } from "./performance";
import { curveAt, dbToGain, DEFAULT_SAMPLE_RATE } from "./performance";
import { makeEffect, makeInstrument, prng, seedOf, type ControlReader, type Effect, type FrameReader, type Instrument, type KernelContext, type SidechainKey } from "./registry";
import { resample } from "./dsp/resample";
import { timeStretch } from "./dsp/stretch";
import { resolveInstrument } from "./instruments/presets";
import { createMaster, createRoom, measureLoudness } from "./effects/index";

/** Frames of the inner block: the quantum of an AudioWorklet. */
export const BLOCK = 128;
/** Frames of the crossfade when a live change replaces an instrument, a chain of effects or a place. */
export const SWAP = 1024;

export interface RendererOptions extends RenderOptions {
  /** Seconds of the performance where the renderer begins, with nothing sounding: a note that began before it is
   *  not played, a clip is entered where it is. The cost is nothing (`from` renders what is before it). The inner
   *  blocks stay on the grid from frame 0. */
  start?: number;
}

/** What `update` may take beside the performance. */
export interface UpdateOptions {
  /** Recorded sound added or replaced, by key. A sampler or an effect that names a changed key is made again. */
  media?: Readonly<Record<string, Pcm>>;
  /** Seconds of the changed performance at which the next inner block starts (a tempo change moves every time).
   *  Default: where the renderer is. Voices and tails go on. */
  position?: number;
}

export interface Renderer {
  readonly sampleRate: number;
  /** The frame that the next `process` starts at, counted from the performance's start as if no cycle had turned. */
  readonly frame: number;
  /** The performance's frame that the next `process` starts at: `frame` until a cycle or an update moves it. */
  readonly position: number;
  /** Frames the output is late, when an effect in the mix has a latency. `render` removes them. */
  readonly latency: number;
  /** Writes the next `frames` frames of the mix. `stems`, when given, receives each part after its own effects. */
  process(left: Float32Array, right: Float32Array, frames: number, stems?: Record<string, [Float32Array, Float32Array]>): void;
  /** True while a note or a clip is still to come, or anything still sounds. */
  active(): boolean;
  /** True when the part's instrument or clips sounded in the last inner block made (its effects' tails apart). A
   *  recording of the part that is played where this is true wakes the part's path when the part itself would. */
  sounding(part: string): boolean;
  /** Frames the part stays awake after it last sounded: its effects' and its place's rings, and its wait for the
   *  latest path. 0 for a part the performance does not have. */
  ringing(part: string): number;
  /** Takes a changed performance while it sounds, at the next inner block. Faders, pans, sends and mutes move over
   *  one block. Notes, clips and controls are the new ones from that block on, and what sounds goes on. A changed
   *  instrument, chain of effects or place is made again and crossfaded over SWAP frames. False: the change is to
   *  the wiring (the buses, the room, the tuning, the seed, a latency, a sidechain, the beats) and nothing was
   *  changed; the caller makes a
   *  new renderer with `start` at `position`. It throws what `createRenderer` throws, and changes nothing then. */
  update(performance: Performance, options?: UpdateOptions): boolean;
  /** When the performance reaches `at` seconds it goes on at `to` (before `at`), every time: voices and tails
   *  that sound at `at` go on over the start, as the same notes written out again would. Null: no cycle. */
  cycle(span: { at: number; to: number } | null): void;
  /** A note played now on a part's instrument: it starts with the next inner block (`note.t` is not read). Give it
   *  a long `dur` and end it with `noteOff`. False: the performance has no such part with an instrument. */
  noteOn(part: string, note: NoteEvent): boolean;
  /** Lets go of a note `noteOn` took (the same object). */
  noteOff(part: string, note: NoteEvent): void;
}

interface SendTo {
  to: Node;
  gain: number;
  /** The gain a live change asked for: `gain` reaches it over one block. */
  target: number;
}

interface Node {
  id: string;
  isPart: boolean;
  /** The ids the node's effects listen to (their `sidechain`s), fixed for the node's life. */
  listens: string[];
  /** The node's sound after its effects and before its fader, kept for the effects that listen to it. */
  key: [Float32Array, Float32Array] | null;
  left: Float32Array;
  right: Float32Array;
  effects: Effect[];
  tailFrames: number;
  latency: number;
  gainLeft: number;
  gainRight: number;
  /** The gains a live change asked for: the fader reaches them over one block. */
  targetLeft: number;
  targetRight: number;
  out: Node | null;
  sends: SendTo[];
  /** Frames this node still sounds after its last input. */
  ring: number;
  fed: boolean;
  /** What `update` compares: the effects' specs, and the wiring. */
  effectsKey: string;
  wiring: string;
  /** The chain a live change replaced, while it fades out, and the frames of the fade made. */
  oldEffects: Effect[] | null;
  effectsFade: number;
}

interface ClipPlay {
  start: number;
  end: number;
  channels: Float32Array[];
  from: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
}

type Timed = { note: NoteEvent; frame: number };

interface PartNode extends Node {
  instrument: Instrument | null;
  notes: Timed[];
  next: number;
  clips: ClipPlay[];
  lastClipEnd: number;
  control: ControlReader;
  /** The part's place in the room, or its pan when it has no place or the performance has no room. */
  place: Effect;
  /** True when the part feeds the room's late field. */
  inRoom: boolean;
  /** Delays the part so that every path to the master is as late as the latest. */
  wait: { left: Float32Array; right: Float32Array; at: number } | null;
  instrumentKey: string;
  placeKey: string;
  placeTail: number;
  /** The source a live change replaced (the instrument and the clips, and the chain when that changed with it),
   *  while it crosses to the new one. `effects` null: the two sources cross before the one chain they share. */
  old: { instrument: Instrument | null; notes: Timed[]; next: number; clips: ClipPlay[]; effects: Effect[] | null; fade: number } | null;
  oldPlace: Effect | null;
  placeFade: number;
  /** Live notes to start and to let go at the next block. */
  liveOn: NoteEvent[];
  liveOff: NoteEvent[];
  /** The performance no longer has the part: it leaves when its fader has reached zero. */
  gone: boolean;
  sounded: boolean;
}

/** The id each effect that listens was made to listen to. */
const listening = new WeakMap<Effect, string>();

function chain(specs: readonly EffectSpec[] | undefined, ctx: KernelContext, seed: number, owner: string): Effect[] {
  const made: Effect[] = [];
  (specs ?? []).forEach((spec, i) => {
    if (spec.bypass) return;
    const effect = makeEffect(spec, { ...ctx, random: prng(seedOf(seed, `${owner}/effect/${i}`)) });
    if (typeof spec.sidechain === "string") listening.set(effect, spec.sidechain);
    made.push(effect);
  });
  return made;
}

/** The ids a chain's effects listen to, in order, without repeats. A bypassed effect counts, so that turning it on
 *  or off changes no order. */
const listensOf = (specs: readonly EffectSpec[] | undefined) => [...new Set((specs ?? []).filter((spec) => typeof spec.sidechain === "string").map((spec) => spec.sidechain as string))];

/** A stereo balance by the equal-power law, scaled so the centre passes both channels unchanged. */
function balance(pan: number | undefined, gainDb: number | undefined): [number, number] {
  const angle = ((Math.min(1, Math.max(-1, pan ?? 0)) + 1) * Math.PI) / 4;
  const gain = dbToGain(gainDb ?? 0) * Math.SQRT2;
  return [Math.cos(angle) * gain, Math.sin(angle) * gain];
}

/** The buses in an order where each comes after every bus that feeds it. A cycle is refused by name. */
function orderBuses(buses: readonly Bus[]): Bus[] {
  const byId = new Map<string, Bus>();
  for (const bus of buses) {
    if (byId.has(bus.id)) throw new Error(`bus "${bus.id}" is declared twice`);
    byId.set(bus.id, bus);
  }
  const state = new Map<string, "open" | "done">();
  const reversed: Bus[] = [];
  const visit = (bus: Bus, path: string[]) => {
    if (state.get(bus.id) === "done") return;
    if (state.get(bus.id) === "open") throw new Error(`buses feed each other in a cycle: ${[...path.slice(path.indexOf(bus.id)), bus.id].join(" → ")}`);
    state.set(bus.id, "open");
    for (const target of [bus.out, ...(bus.sends ?? []).map((s) => s.bus)]) {
      if (target === undefined) continue;
      const next = byId.get(target);
      if (!next) throw new Error(`bus "${bus.id}" feeds the bus "${target}", which the performance does not have`);
      visit(next, [...path, bus.id]);
    }
    state.set(bus.id, "done");
    reversed.push(bus);
  };
  for (const bus of buses) visit(bus, []);
  return reversed.reverse();
}

const tailOf = (effects: readonly Effect[], sampleRate: number) => Math.ceil(effects.reduce((sum, e) => sum + (e.tail ?? 0), 0) * sampleRate) + effects.reduce((sum, e) => sum + (e.latency ?? 0), 0);
const latencyOf = (effects: readonly Effect[]) => effects.reduce((sum, e) => sum + (e.latency ?? 0), 0);
const wiringOf = (out: string | undefined, sends: readonly Send[] | undefined) => JSON.stringify([out ?? null, (sends ?? []).map((send) => send.bus)]);

/** A part's instrument. A spec may name a preset (`{ kind: "measured", preset: "violin" }`): it is that preset's fields
 *  with the spec's own in place of them (`resolveInstrument`, the one place a preset's name is read). */
function instrumentOf(part: Part, ctx: KernelContext): Instrument {
  return makeInstrument(resolveInstrument(part.instrument!, `the part "${part.id}"'s instrument`), ctx);
}

export function createRenderer(performance: Performance, options: RendererOptions = {}): Renderer {
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const seed = performance.seed ?? 0;
  let media: Readonly<Record<string, Pcm>> = options.media ?? {};
  const tuningHz = performance.tuningHz ?? 440;
  const startFrame = Math.max(0, Math.round((options.start ?? 0) * sampleRate));
  const beats = performance.beats;
  const separator = options.separator;
  const context = (name: string): KernelContext => ({ sampleRate, tuningHz, media, random: prng(seedOf(seed, name)), ...(beats ? { beats } : {}), ...(separator ? { separator } : {}) });

  // A spec's key says when a live change must make its instrument or effects again: the spec, and which recording
  // each key of the media it names is.
  const mediaIds = new WeakMap<Pcm, number>();
  let mediaCount = 0;
  const keyOf = (spec: unknown): string => {
    const text = JSON.stringify(spec ?? null);
    let key = text;
    for (const name in media) {
      if (!text.includes(JSON.stringify(name))) continue;
      const pcm = media[name]!;
      if (!mediaIds.has(pcm)) mediaIds.set(pcm, ++mediaCount);
      key += `|${name}#${mediaIds.get(pcm)}`;
    }
    return key;
  };

  const node = (id: string, isPart: boolean, specs: readonly EffectSpec[] | undefined, effects: Effect[], pan: number | undefined, gainDb: number | undefined): Node => {
    const [gainLeft, gainRight] = balance(pan, gainDb);
    return {
      id,
      isPart,
      listens: listensOf(specs),
      key: null,
      left: new Float32Array(BLOCK),
      right: new Float32Array(BLOCK),
      effects,
      tailFrames: tailOf(effects, sampleRate),
      latency: latencyOf(effects),
      gainLeft,
      gainRight,
      targetLeft: gainLeft,
      targetRight: gainRight,
      out: null,
      sends: [],
      ring: 0,
      fed: false,
      effectsKey: "",
      wiring: "",
      oldEffects: null,
      effectsFade: 0,
    };
  };

  const buses: Node[] = [];
  const busById = new Map<string, Node>();
  const ordered = orderBuses(performance.buses ?? []);
  for (const bus of ordered) {
    const made = node(bus.id, false, bus.effects, chain(bus.effects, context(`bus/${bus.id}`), seed, `bus/${bus.id}`), bus.pan, bus.gainDb);
    made.effectsKey = keyOf(bus.effects);
    made.wiring = wiringOf(bus.out, bus.sends);
    buses.push(made);
    busById.set(bus.id, made);
  }
  const wire = (made: Node, owner: string, out: string | undefined, sends: readonly Send[] | undefined) => {
    const find = (id: string) => {
      const target = busById.get(id);
      if (!target) throw new Error(`${owner} feeds the bus "${id}", which the performance does not have`);
      return target;
    };
    made.out = out === undefined ? null : find(out);
    made.sends = (sends ?? []).map((send) => ({ to: find(send.bus), gain: dbToGain(send.gainDb), target: dbToGain(send.gainDb) }));
  };
  for (const bus of ordered) wire(busById.get(bus.id)!, `bus "${bus.id}"`, bus.out, bus.sends);
  /** The buses as declared: their order and names are wiring. */
  const busesKey = JSON.stringify((performance.buses ?? []).map((bus) => bus.id));

  const resampled = new WeakMap<Pcm, Float32Array[]>();
  /** A source's stretched or reversed spans, by what was asked. */
  const edited = new WeakMap<Pcm, Map<string, Float32Array[]>>();
  const clipOf = (part: Part, clip: AudioClip): ClipPlay => {
    const source = media[clip.src];
    if (!source) throw new Error(`part "${part.id}" plays the clip "${clip.src}", which the render's media does not have`);
    let channels = resampled.get(source);
    if (!channels) {
      channels = source.channels.map((channel) => resample(channel, source.sampleRate, sampleRate));
      resampled.set(source, channels);
    }
    let from = Math.max(0, Math.round((clip.offset ?? 0) * sampleRate));
    const stretch = Math.min(4, Math.max(0.25, clip.stretch ?? 1));
    if (stretch !== 1 || clip.reverse) {
      // The span is made once, offline: cut from the source, stretched, turned round; then played from its start.
      const span = Math.max(0, Math.min((channels[0]?.length ?? 0) - from, clip.dur === undefined ? Infinity : Math.ceil((clip.dur * sampleRate) / stretch)));
      const key = JSON.stringify([from, span, stretch, clip.stretchMode ?? "vocoder", !!clip.reverse]);
      let made = edited.get(source)?.get(key);
      if (!made) {
        made = channels.map((channel) => {
          const cut = channel.slice(from, from + span);
          const long = stretch === 1 ? cut : timeStretch(cut, stretch, sampleRate, clip.stretchMode === "wsola" ? "wsola" : "vocoder");
          return clip.reverse ? long.reverse() : long;
        });
        if (!edited.has(source)) edited.set(source, new Map());
        edited.get(source)!.set(key, made);
      }
      channels = made;
      from = 0;
    }
    const length = Math.max(0, Math.min((channels[0]?.length ?? 0) - from, clip.dur === undefined ? Infinity : Math.round(clip.dur * sampleRate)));
    const start = Math.round(clip.t * sampleRate);
    return {
      start,
      end: start + length,
      channels,
      from,
      gain: dbToGain(clip.gainDb ?? 0),
      fadeIn: Math.round((clip.fadeIn ?? 0) * sampleRate),
      fadeOut: Math.round((clip.fadeOut ?? 0) * sampleRate),
    };
  };

  const roomKey = JSON.stringify(performance.room ?? null);
  const hasRoom = performance.room !== undefined;
  const room = createRoom(performance.room, context("room"));
  const roomTail = Math.ceil(room.tail * sampleRate);
  /** Frames the room's late field still sounds after its last source. */
  let roomRing = 0;

  // The time map. `frame` counts what was rendered, on the grid from 0; the performance's frame is `frame - shift`.
  // A cycle or a moved position changes `shift` and nothing else, so what sounds goes on over it.
  let frame = startFrame - (startFrame % BLOCK);
  /** Frames of the first block that are before `start`: they are made and not given. */
  let skip = startFrame - frame;
  let ready = BLOCK;
  let shift = 0;
  /** The shift before the last change, for the frames of the block before `shiftedAt`. */
  let shiftBefore = 0;
  let shiftedAt = -Infinity;
  let cycle: { at: number; to: number } | null = null;
  const shiftAt = (rendered: number) => (rendered >= shiftedAt ? shift : shiftBefore);
  /** The performance's frame of each sample of the block that is made: what an effect reads its curves at. An effect
   *  cannot count it: a part that sleeps gives its effects no frames, and a cycle or a moved position jumps. */
  let blockAt = frame;
  const clock: FrameReader = (i) => blockAt + i - shiftAt(blockAt + i);

  const timed = (notes: Part["notes"]): Timed[] =>
    (notes ?? [])
      .map((note, index) => ({ note, frame: Math.max(0, Math.round(note.t * sampleRate)), index }))
      .sort((a, b) => a.frame - b.frame || a.index - b.index);
  const firstAt = (notes: Timed[], at: number) => {
    let lo = 0, hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid]!.frame < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const reader = (controls: Part["controls"]): ControlReader =>
    controls ? (name, at, fallback) => curveAt(controls[name], (at - shiftAt(at)) / sampleRate, fallback) : (_name, _frame, fallback) => fallback;
  const placeKeyOf = (part: Part) => JSON.stringify([part.place ?? null, part.pan ?? 0]);

  const makePart = (part: Part): PartNode => {
    // A part's fader is its level alone: its side is the room's work (`place`), which is the pan with no room.
    const made = node(part.id, true, part.effects, chain(part.effects, context(part.id), seed, part.id), undefined, part.gainDb) as PartNode;
    made.effectsKey = keyOf(part.effects);
    made.wiring = wiringOf(part.out, part.sends);
    made.place = room.source(part.place, part.pan ?? 0);
    made.placeKey = placeKeyOf(part);
    made.inRoom = hasRoom && part.place !== undefined;
    made.placeTail = Math.ceil((made.place.tail ?? 0) * sampleRate);
    made.tailFrames += made.placeTail;
    wire(made, `part "${part.id}"`, part.out, part.sends);
    made.instrument = part.instrument ? instrumentOf(part, context(part.id)) : null;
    made.instrumentKey = keyOf(part.instrument);
    made.notes = timed(part.notes);
    made.next = 0;
    made.clips = (part.clips ?? []).map((clip) => clipOf(part, clip));
    made.lastClipEnd = made.clips.reduce((end, clip) => Math.max(end, clip.end), 0);
    made.control = reader(part.controls);
    made.wait = null;
    made.old = null;
    made.oldPlace = null;
    made.placeFade = 0;
    made.liveOn = [];
    made.liveOff = [];
    made.gone = false;
    made.sounded = false;
    return made;
  };

  const parts: PartNode[] = [];
  const seen = new Set<string>();
  for (const part of performance.parts) {
    if (seen.has(part.id)) throw new Error(`part "${part.id}" is declared twice`);
    seen.add(part.id);
    if (part.mute) continue;
    const made = makePart(part);
    made.next = firstAt(made.notes, startFrame);
    parts.push(made);
  }

  const pathLatency = (n: Node): number => n.latency + (n.out ? pathLatency(n.out) : 0);
  const latency = parts.reduce((most, part) => Math.max(most, pathLatency(part)), 0);
  for (const part of parts) {
    const wait = latency - pathLatency(part);
    if (wait > 0) part.wait = { left: new Float32Array(wait), right: new Float32Array(wait), at: 0 };
  }

  // The sidechains. A name is a part (a muted one too: its key is silence) or a bus of the performance.
  const partIds = new Set(performance.parts.map((part) => part.id));
  for (const n of [...parts, ...buses]) {
    for (const id of n.listens) {
      const owner = `the ${n.isPart ? "part" : "bus"} "${n.id}"`;
      if (partIds.has(id) && busById.has(id)) throw new Error(`${owner} listens to "${id}", which is the name of a part and of a bus`);
      if (!partIds.has(id) && !busById.has(id)) throw new Error(`${owner} listens to "${id}", which the performance does not have (parts: ${[...partIds].join(", ")}; buses: ${[...busById.keys()].join(", ") || "none"})`);
    }
  }
  /** What a sidechain hears from a part that is not played (muted, or gone in a live change). */
  const silentKey: SidechainKey = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
  const listensKey = (p: Performance) => JSON.stringify([...p.parts.map((part) => [part.id, listensOf(part.effects)]), ...(p.buses ?? []).map((bus) => [`bus/${bus.id}`, listensOf(bus.effects)])].filter(([, ids]) => ids!.length > 0));
  const listened = listensKey(performance);
  let keyNodes = new Map<string, Node>();
  /** The nodes of a block in the order they are made. */
  let order: Node[] = [];
  const schedule = () => {
    const nodes: Node[] = [...parts, ...buses];
    keyNodes = new Map(nodes.map((n) => [n.id, n]));
    if (!nodes.some((n) => n.listens.length > 0)) {
      order = nodes;
      return;
    }
    for (const n of nodes) for (const id of n.listens) {
      const source = keyNodes.get(id);
      if (source) source.key ??= [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    }
    // Kahn's order, the first declared of the ready nodes first: with no sidechain it is the order above.
    const index = new Map(nodes.map((n, i) => [n, i]));
    const next: number[][] = nodes.map(() => []);
    const before: number[][] = nodes.map(() => []);
    const waiting = nodes.map(() => 0);
    const edge = (from: Node | undefined, to: Node) => {
      const i = from && index.get(from);
      if (i === undefined) return;
      const j = index.get(to)!;
      next[i]!.push(j);
      before[j]!.push(i);
      waiting[j]!++;
    };
    for (const n of nodes) {
      if (n.out) edge(n, n.out);
      for (const send of n.sends) edge(n, send.to);
      for (const id of n.listens) edge(keyNodes.get(id), n);
    }
    const done = nodes.map(() => false);
    const made: Node[] = [];
    for (;;) {
      const i = waiting.findIndex((w, k) => w === 0 && !done[k]);
      if (i < 0) break;
      done[i] = true;
      made.push(nodes[i]!);
      for (const j of next[i]!) waiting[j]!--;
    }
    if (made.length < nodes.length) {
      // Every node left waits on another node left: walk back until one repeats.
      const path: number[] = [];
      let at = done.indexOf(false);
      while (!path.includes(at)) {
        path.push(at);
        at = before[at]!.find((k) => !done[k])!;
      }
      const cycle = path.slice(path.indexOf(at)).reverse();
      throw new Error(`the sidechains and the buses make a cycle: ${[...cycle, cycle[0]!].map((k) => nodes[k]!.id).join(" → ")}`);
    }
    order = made;
  };
  schedule();
  const keyFor = (effect: Effect): SidechainKey | undefined => {
    const id = listening.get(effect);
    return id === undefined ? undefined : (keyNodes.get(id)?.key ?? silentKey);
  };
  const runChain = (effects: readonly Effect[], left: Float32Array, right: Float32Array) => {
    for (const effect of effects) effect.process(left, right, BLOCK, clock, keyFor(effect));
  };
  const keep = (n: Node, sounded: boolean) => {
    if (!n.key) return;
    if (sounded) {
      n.key[0].set(n.left);
      n.key[1].set(n.right);
    } else {
      n.key[0].fill(0);
      n.key[1].fill(0);
    }
  };

  const masterLeft = new Float32Array(BLOCK);
  const masterRight = new Float32Array(BLOCK);
  const stemLeft = new Map<string, Float32Array>();
  const stemRight = new Map<string, Float32Array>();
  for (const part of parts) {
    stemLeft.set(part.id, new Float32Array(BLOCK));
    stemRight.set(part.id, new Float32Array(BLOCK));
  }
  // What a crossfade works in: only a live change uses them.
  let spareLeft: Float32Array | null = null;
  let spareRight: Float32Array | null = null;
  const spare = (): [Float32Array, Float32Array] => [(spareLeft ??= new Float32Array(BLOCK)), (spareRight ??= new Float32Array(BLOCK))];
  let swapLeft: Float32Array | null = null;
  let swapRight: Float32Array | null = null;
  const swap = (): [Float32Array, Float32Array] => [(swapLeft ??= new Float32Array(BLOCK)), (swapRight ??= new Float32Array(BLOCK))];

  const route = (from: Node) => {
    const { left, right } = from;
    const l = from.out ? from.out.left : masterLeft;
    const r = from.out ? from.out.right : masterRight;
    for (let i = 0; i < BLOCK; i++) {
      l[i] = l[i]! + left[i]!;
      r[i] = r[i]! + right[i]!;
    }
    if (from.out) from.out.fed = true;
    for (const send of from.sends) {
      const sl = send.to.left, sr = send.to.right, g = send.gain;
      if (send.target !== g) {
        const step = (send.target - g) / BLOCK;
        for (let i = 0; i < BLOCK; i++) {
          const at = g + step * (i + 1);
          sl[i] = sl[i]! + left[i]! * at;
          sr[i] = sr[i]! + right[i]! * at;
        }
        send.gain = send.target;
      } else {
        for (let i = 0; i < BLOCK; i++) {
          sl[i] = sl[i]! + left[i]! * g;
          sr[i] = sr[i]! + right[i]! * g;
        }
      }
      send.to.fed = true;
    }
  };

  /** Makes the block a crossfade from the old path's output to its own over SWAP frames; `done` of them are made. */
  const cross = (left: Float32Array, right: Float32Array, oldLeft: Float32Array, oldRight: Float32Array, done: number) => {
    for (let i = 0; i < BLOCK; i++) {
      const g = Math.min(1, (done + i + 1) / SWAP);
      left[i] = left[i]! * g + oldLeft[i]! * (1 - g);
      right[i] = right[i]! * g + oldRight[i]! * (1 - g);
    }
  };

  const finish = (n: Node) => {
    if (n.oldEffects) {
      const [l, r] = spare();
      l.set(n.left);
      r.set(n.right);
      runChain(n.oldEffects, l, r);
      runChain(n.effects, n.left, n.right);
      cross(n.left, n.right, l, r, n.effectsFade);
      n.effectsFade += BLOCK;
      if (n.effectsFade >= SWAP) n.oldEffects = null;
      return;
    }
    runChain(n.effects, n.left, n.right);
  };

  const fader = (n: Node) => {
    const { left, right, gainLeft, gainRight } = n;
    if (n.targetLeft !== gainLeft || n.targetRight !== gainRight) {
      const stepLeft = (n.targetLeft - gainLeft) / BLOCK, stepRight = (n.targetRight - gainRight) / BLOCK;
      for (let i = 0; i < BLOCK; i++) {
        left[i] = left[i]! * (gainLeft + stepLeft * (i + 1));
        right[i] = right[i]! * (gainRight + stepRight * (i + 1));
      }
      n.gainLeft = n.targetLeft;
      n.gainRight = n.targetRight;
      return;
    }
    for (let i = 0; i < BLOCK; i++) {
      left[i] = left[i]! * gainLeft;
      right[i] = right[i]! * gainRight;
    }
  };

  /** Adds the clips of `count` frames of the performance from `from`, at index `base` of the part's block. */
  const addClips = (clips: ClipPlay[], left: Float32Array, right: Float32Array, base: number, from: number, count: number) => {
    for (const clip of clips) {
      if (clip.end <= from || clip.start >= from + count) continue;
      const cl = clip.channels[0]!;
      const cr = clip.channels[1] ?? cl;
      const length = clip.end - clip.start;
      for (let i = Math.max(0, clip.start - from); i < count && from + i < clip.end; i++) {
        const at = from + i - clip.start;
        let g = clip.gain;
        if (at < clip.fadeIn) g *= at / clip.fadeIn;
        if (length - at <= clip.fadeOut) g *= (length - at) / clip.fadeOut;
        left[base + i] = left[base + i]! + cl[clip.from + at]! * g;
        right[base + i] = right[base + i]! + cr[clip.from + at]! * g;
      }
    }
  };
  const clipsIn = (clips: ClipPlay[], from: number, count: number) => clips.some((clip) => clip.end > from && clip.start < from + count);

  const block = () => {
    masterLeft.fill(0);
    masterRight.fill(0);
    // Where the cycle turns inside this block: the frames before it are the performance's up to `at`, the frames
    // from it on are the performance's from `to`.
    let turn = -1;
    if (cycle) {
      const at = cycle.at + shift;
      if (at >= frame && at < frame + BLOCK) {
        turn = at;
        shiftBefore = shift;
        shift = at - cycle.to;
        shiftedAt = at;
      }
    }
    blockAt = frame;
    const head = turn < 0 ? frame - shift : frame - shiftBefore;
    const headCount = turn < 0 ? BLOCK : turn - frame;
    let fedRoom = false;
    /** Starts the notes of this block on an instrument, from `next` of its list; answers the next one after them. */
    const feed = (instrument: Instrument | null, notes: Timed[], next: number): number => {
      if (turn < 0) {
        while (next < notes.length && notes[next]!.frame < head + BLOCK) {
          const { note, frame: at } = notes[next++]!;
          instrument?.noteOn(note, at + shift);
        }
        return next;
      }
      while (next < notes.length && notes[next]!.frame < cycle!.at) {
        const { note, frame: at } = notes[next++]!;
        instrument?.noteOn(note, at + shiftBefore);
      }
      next = firstAt(notes, cycle!.to);
      while (next < notes.length && notes[next]!.frame < cycle!.to + BLOCK - headCount) {
        const { note, frame: at } = notes[next++]!;
        instrument?.noteOn(note, at + shift);
      }
      return next;
    };
    let departed = false;
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p]!;
      if (part.gone && part.gainLeft === 0 && part.gainRight === 0) {
        parts.splice(p--, 1);
        stemLeft.delete(part.id);
        stemRight.delete(part.id);
        departed = true;
      }
    }
    if (departed) schedule();
    for (const n of order) {
      if (!n.isPart) {
        const bus = n;
        bus.ring = bus.fed || bus.oldEffects !== null ? bus.tailFrames + BLOCK : bus.ring - BLOCK;
        if (bus.ring > 0) {
          finish(bus);
          keep(bus, true);
          fader(bus);
          route(bus);
        } else keep(bus, false);
        bus.fed = false;
        bus.left.fill(0);
        bus.right.fill(0);
        continue;
      }
      const part = n as PartNode;
      part.next = feed(part.instrument, part.notes, part.next);
      if (part.old) part.old.next = feed(part.old.instrument, part.old.notes, part.old.next);
      if (part.liveOn.length > 0) {
        for (const note of part.liveOn) part.instrument?.noteOn(note, frame);
        part.liveOn.length = 0;
      }
      if (part.liveOff.length > 0) {
        for (const note of part.liveOff) {
          part.instrument?.noteOff?.(note, frame);
          part.old?.instrument?.noteOff?.(note, frame);
        }
        part.liveOff.length = 0;
      }
      const clipped = turn < 0 ? clipsIn(part.clips, head, BLOCK) : clipsIn(part.clips, head, headCount) || clipsIn(part.clips, cycle!.to, BLOCK - headCount);
      const sounding = (part.instrument?.active() ?? false) || clipped || part.old !== null;
      part.sounded = sounding;
      part.ring = sounding || part.oldEffects !== null || part.oldPlace !== null ? part.tailFrames + (part.wait?.left.length ?? 0) + BLOCK : part.ring - BLOCK;
      const stemL = stemLeft.get(part.id)!, stemR = stemRight.get(part.id)!;
      if (part.ring <= 0) {
        stemL.fill(0);
        stemR.fill(0);
        keep(part, false);
        continue;
      }
      part.left.fill(0);
      part.right.fill(0);
      const clipsInto = (clips: ClipPlay[], left: Float32Array, right: Float32Array) => {
        if (turn < 0) addClips(clips, left, right, 0, head, BLOCK);
        else {
          addClips(clips, left, right, 0, head, headCount);
          addClips(clips, left, right, headCount, cycle!.to, BLOCK - headCount);
        }
      };
      if (sounding) {
        part.instrument?.process(part.left, part.right, frame, BLOCK, part.control);
        clipsInto(part.clips, part.left, part.right);
      }
      const old = part.old;
      if (old) {
        // The source a live change replaced plays on with its own notes, and crosses to the new source: before
        // the chain when they share it, after the two chains when the chain changed too. Two sources that are
        // the same sound (a part and its recording) cross with no change.
        const [l, r] = swap();
        l.fill(0);
        r.fill(0);
        old.instrument?.process(l, r, frame, BLOCK, part.control);
        clipsInto(old.clips, l, r);
        if (old.effects) {
          runChain(old.effects, l, r);
          runChain(part.effects, part.left, part.right);
        }
        cross(part.left, part.right, l, r, old.fade);
        if (!old.effects) finish(part);
        old.fade += BLOCK;
        if (old.fade >= SWAP) part.old = null;
      } else finish(part);
      keep(part, true);
      if (part.wait) {
        const { left, right } = part.wait;
        let at = part.wait.at;
        for (let i = 0; i < BLOCK; i++) {
          const l = left[at]!, r = right[at]!;
          left[at] = part.left[i]!;
          right[at] = part.right[i]!;
          part.left[i] = l;
          part.right[i] = r;
          at = at + 1 === left.length ? 0 : at + 1;
        }
        part.wait.at = at;
      }
      stemL.set(part.left);
      stemR.set(part.right);
      fader(part);
      if (part.oldPlace) {
        const [l, r] = spare();
        l.set(part.left);
        r.set(part.right);
        part.oldPlace.process(l, r, BLOCK);
        part.place.process(part.left, part.right, BLOCK);
        cross(part.left, part.right, l, r, part.placeFade);
        part.placeFade += BLOCK;
        if (part.placeFade >= SWAP) part.oldPlace = null;
      } else part.place.process(part.left, part.right, BLOCK);
      if (part.inRoom) fedRoom = true;
      route(part);
    }
    // The late field of every placed part goes straight to the master sum: it has no side to pan and no bus.
    roomRing = fedRoom ? roomTail + BLOCK : roomRing - BLOCK;
    if (roomRing > 0) room.late(masterLeft, masterRight, BLOCK);
    frame += BLOCK;
    ready = skip;
    skip = 0;
  };

  const partById = (id: string) => parts.find((part) => part.id === id && !part.gone);

  const swapEffects = (n: Node, effects: Effect[], key: string) => {
    n.oldEffects = n.effects;
    n.effectsFade = 0;
    n.effects = effects;
    n.effectsKey = key;
    n.tailFrames = tailOf(effects, sampleRate);
  };

  const update = (next: Performance, changes: UpdateOptions = {}): boolean => {
    if ((next.tuningHz ?? 440) !== tuningHz || (next.seed ?? 0) !== seed) return false;
    if (JSON.stringify(next.room ?? null) !== roomKey) return false;
    if (JSON.stringify((next.buses ?? []).map((bus) => bus.id)) !== busesKey) return false;
    if (listensKey(next) !== listened || JSON.stringify(next.beats ?? null) !== JSON.stringify(beats ?? null)) return false;
    const kept = media;
    if (changes.media) media = { ...media, ...changes.media };
    // The performance's frame at the next inner block.
    const at = changes.position === undefined ? frame - shift : Math.max(0, Math.round(changes.position * sampleRate));
    const undo = () => {
      media = kept;
      return false;
    };
    try {
      // First everything that can refuse or throw, with nothing changed; then the change.
      const acts: (() => void)[] = [];
      for (const bus of next.buses ?? []) {
        const had = busById.get(bus.id)!;
        if (wiringOf(bus.out, bus.sends) !== had.wiring) return undo();
        const key = keyOf(bus.effects);
        let effects: Effect[] | null = null;
        if (key !== had.effectsKey) {
          effects = chain(bus.effects, context(`bus/${bus.id}`), seed, `bus/${bus.id}`);
          if (latencyOf(effects) !== had.latency) return undo();
        }
        acts.push(() => {
          [had.targetLeft, had.targetRight] = balance(bus.pan, bus.gainDb);
          (bus.sends ?? []).forEach((send, i) => (had.sends[i]!.target = dbToGain(send.gainDb)));
          if (effects) swapEffects(had, effects, key);
        });
      }
      const ids = new Set<string>();
      for (const part of next.parts) {
        if (ids.has(part.id)) throw new Error(`part "${part.id}" is declared twice`);
        ids.add(part.id);
        const had = partById(part.id);
        if (!had) {
          if (part.mute) continue;
          const made = makePart(part);
          if (pathLatency(made) > latency) return undo();
          const wait = latency - pathLatency(made);
          if (wait > 0) made.wait = { left: new Float32Array(wait), right: new Float32Array(wait), at: 0 };
          acts.push(() => {
            made.next = firstAt(made.notes, at);
            // The part comes in under its fader, from silence.
            made.gainLeft = made.gainRight = 0;
            parts.push(made);
            stemLeft.set(made.id, new Float32Array(BLOCK));
            stemRight.set(made.id, new Float32Array(BLOCK));
          });
          continue;
        }
        if (wiringOf(part.out, part.sends) !== had.wiring) return undo();
        const effectsKey = keyOf(part.effects);
        let effects: Effect[] | null = null;
        if (effectsKey !== had.effectsKey) {
          effects = chain(part.effects, context(part.id), seed, part.id);
          if (latencyOf(effects) !== had.latency) return undo();
        }
        const instrumentKey = keyOf(part.instrument);
        const instrument = instrumentKey !== had.instrumentKey ? (part.instrument ? instrumentOf(part, context(part.id)) : null) : undefined;
        const placeKey = placeKeyOf(part);
        const place = placeKey !== had.placeKey ? room.source(part.place, part.pan ?? 0) : undefined;
        const notes = timed(part.notes);
        const clips = (part.clips ?? []).map((clip) => clipOf(part, clip));
        acts.push(() => {
          // A muted part goes on under a closed fader, so that it is in the middle of its phrase when it is opened.
          had.targetLeft = had.targetRight = part.mute ? 0 : balance(undefined, part.gainDb)[0];
          (part.sends ?? []).forEach((send, i) => (had.sends[i]!.target = dbToGain(send.gainDb)));
          const was = { notes: had.notes, next: had.next };
          had.notes = notes;
          had.next = firstAt(notes, at);
          had.control = reader(part.controls);
          if (instrument !== undefined) {
            // The source is another one: the one that sounds goes out with its own clips, and with its own chain
            // when that changed too.
            // Its notes go on through the crossfade, unless the time moved under them.
            had.old = { instrument: had.instrument, notes: at === frame - shift ? was.notes : [], next: was.next, clips: had.clips, effects: effects ? had.effects : null, fade: 0 };
            had.instrument = instrument;
            had.instrumentKey = instrumentKey;
            if (effects) {
              had.oldEffects = null;
              had.effects = effects;
              had.effectsKey = effectsKey;
              had.tailFrames = tailOf(effects, sampleRate) + had.placeTail;
            }
          } else if (effects) {
            swapEffects(had, effects, effectsKey);
            had.tailFrames += had.placeTail;
          }
          had.clips = clips;
          had.lastClipEnd = clips.reduce((end, clip) => Math.max(end, clip.end), 0);
          if (place) {
            const tail = Math.ceil((place.tail ?? 0) * sampleRate);
            had.oldPlace = had.place;
            had.placeFade = 0;
            had.place = place;
            had.placeKey = placeKey;
            had.inRoom = hasRoom && part.place !== undefined;
            had.tailFrames += tail - had.placeTail;
            had.placeTail = tail;
          }
        });
      }
      for (const part of parts) {
        if (ids.has(part.id) || part.gone) continue;
        acts.push(() => {
          part.gone = true;
          part.targetLeft = part.targetRight = 0;
          // Its clips go on for the one block of the fade; its notes do not start.
          part.notes = [];
          part.next = 0;
        });
      }
      for (const act of acts) act();
      // A part that came or went changes the order only where the sidechains make one.
      schedule();
    } catch (error) {
      undo();
      throw error;
    }
    if (changes.position !== undefined && at !== frame - shift) {
      shiftBefore = shift;
      shift = frame - at;
      shiftedAt = frame;
    }
    return true;
  };

  return {
    sampleRate,
    latency,
    get frame() {
      return frame - (BLOCK - ready) + skip;
    },
    get position() {
      const at = frame - (BLOCK - ready) + skip;
      return at - shiftAt(at);
    },
    process(left, right, frames, stems) {
      let done = 0;
      while (done < frames) {
        if (ready >= BLOCK) block();
        const n = Math.min(frames - done, BLOCK - ready);
        left.set(masterLeft.subarray(ready, ready + n), done);
        right.set(masterRight.subarray(ready, ready + n), done);
        if (stems) {
          for (const id in stems) {
            const l = stemLeft.get(id);
            if (!l) continue;
            stems[id]![0].set(l.subarray(ready, ready + n), done);
            stems[id]![1].set(stemRight.get(id)!.subarray(ready, ready + n), done);
          }
        }
        ready += n;
        done += n;
      }
    },
    active() {
      for (const part of parts) if (part.next < part.notes.length || part.ring > 0 || part.lastClipEnd > frame - shift || part.liveOn.length > 0) return true;
      for (const bus of buses) if (bus.ring > 0) return true;
      return roomRing > 0;
    },
    sounding: (id) => partById(id)?.sounded ?? false,
    ringing(id) {
      const part = partById(id);
      return part ? part.tailFrames + (part.wait?.left.length ?? 0) : 0;
    },
    update,
    cycle(span) {
      if (!span) {
        cycle = null;
        return;
      }
      const at = Math.round(span.at * sampleRate), to = Math.max(0, Math.round(span.to * sampleRate));
      // A cycle shorter than a block would turn more than once inside one.
      cycle = at - to >= BLOCK ? { at, to } : null;
    },
    noteOn(id, note) {
      const part = partById(id);
      if (!part?.instrument) return false;
      part.liveOn.push(note);
      return true;
    },
    noteOff(id, note) {
      const part = partById(id);
      if (!part) return;
      const waiting = part.liveOn.indexOf(note);
      // A note let go before its block began was never heard: it does not start.
      if (waiting >= 0) part.liveOn.splice(waiting, 1);
      else part.liveOff.push(note);
    },
  };
}

/** What `render` may be given beside the render's options. */
export interface RenderWatch {
  /** Called about once for every second rendered, with the seconds made and the seconds of the music (the tails
   *  and the master chain come after them). It changes no sample. */
  progress?(seconds: number, of: number): void;
}

/** The whole performance, or the span `from`..`to` of it, with the tails that sound after the music's end. */
export function render(performance: Performance, options: RenderOptions & RenderWatch = {}): Rendered {
  const renderer = createRenderer(performance, options);
  const fs = renderer.sampleRate;
  const from = Math.max(0, Math.round((options.from ?? 0) * fs)) + renderer.latency;
  const to = options.to === undefined ? -1 : Math.max(from, Math.round(options.to * fs) + renderer.latency);
  const musicEnd = Math.round(performance.duration * fs) + renderer.latency;
  // A voice that never ends (a held loop with no release) must not hold the render for ever.
  const limit = musicEnd + 120 * fs;
  const ids = options.stems ? performance.parts.filter((part) => !part.mute).map((part) => part.id) : [];

  const skipLeft = new Float32Array(BLOCK), skipRight = new Float32Array(BLOCK);
  for (let at = 0; at < from; ) {
    const n = Math.min(BLOCK, from - at);
    renderer.process(skipLeft, skipRight, n);
    at += n;
  }

  let capacity = Math.max(BLOCK, (to >= 0 ? to : musicEnd) - from + BLOCK);
  let left = new Float32Array(capacity), right = new Float32Array(capacity);
  const stems: Record<string, [Float32Array, Float32Array]> = {};
  for (const id of ids) stems[id] = [new Float32Array(capacity), new Float32Array(capacity)];
  const views: Record<string, [Float32Array, Float32Array]> = {};
  let length = 0;
  let reported = 0;
  const grow = (buffer: Float32Array) => {
    const bigger = new Float32Array(capacity);
    bigger.set(buffer);
    return bigger;
  };
  while (to >= 0 ? from + length < to : from + length < musicEnd || (renderer.active() && from + length < limit)) {
    const end = to >= 0 ? to : musicEnd;
    const n = from + length < end ? Math.min(BLOCK, end - from - length) : BLOCK;
    if (length + n > capacity) {
      capacity *= 2;
      left = grow(left);
      right = grow(right);
      for (const id of ids) stems[id] = [grow(stems[id]![0]), grow(stems[id]![1])];
    }
    for (const id of ids) views[id] = [stems[id]![0].subarray(length, length + n), stems[id]![1].subarray(length, length + n)];
    renderer.process(left.subarray(length, length + n), right.subarray(length, length + n), n, options.stems ? views : undefined);
    length += n;
    if (options.progress && from + length >= reported + fs) {
      reported = from + length;
      options.progress(reported / fs, Math.max(reported, to >= 0 ? to : musicEnd) / fs);
    }
  }

  const mix: Pcm = { sampleRate: fs, channels: [left.slice(0, length), right.slice(0, length)] };
  let rendered: Rendered;
  if (performance.master) {
    // The master works on what was rendered: of a span, it is the span's loudness that meets the target.
    const context: KernelContext = { sampleRate: fs, tuningHz: performance.tuningHz ?? 440, media: options.media ?? {}, random: prng(seedOf(performance.seed ?? 0, "master")), ...(performance.beats ? { beats: performance.beats } : {}) };
    const mastered = createMaster(performance.master, context).process(mix);
    rendered = { ...mastered.pcm, lufs: mastered.lufs, truePeakDb: mastered.truePeakDb, notes: mastered.notes };
  } else {
    const measured = measureLoudness(mix);
    rendered = { ...mix, lufs: measured.lufs, truePeakDb: measured.truePeakDb };
  }
  if (options.stems) {
    rendered.stems = {};
    for (const id of ids) rendered.stems[id] = { sampleRate: fs, channels: [stems[id]![0].slice(0, length), stems[id]![1].slice(0, length)] };
  }
  return rendered;
}
