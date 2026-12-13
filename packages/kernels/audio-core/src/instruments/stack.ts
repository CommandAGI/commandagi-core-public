// `stack`: several instruments that one note plays at once, each with its own level, place, transposition, range of
// strength and delay. A song names one player and gets the layered sound: an epic hit is a sub, a drum and a brass
// cluster struck together; a section of strings is desks of one bowed string, each a little out of tune and late.
// A layer is any instrument spec (a kind with its fields, or a preset), made by the registry as a part's would be.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { dbToGain } from "../performance";
import type { Instrument, KernelContext } from "../registry";
import { makeInstrument, prng, registerInstrument } from "../registry";
import { number, panGains, strength } from "./voices";
import { resolveInstrument, type WrittenInstrument } from "./presets";

export interface StackLayer {
  /** The layer's instrument: a kind with its fields, or a preset. */
  instrument: WrittenInstrument;
  /** dB. Default 0. */
  gainDb?: number;
  /** −1..1: a mono layer is placed there; a stereo layer is weighted to that side. Default 0. */
  pan?: number;
  /** Semitones added to the note's pitch (a fraction is a detune). Default 0. */
  transpose?: number;
  /** The strengths the layer plays, 0..1: from `lowVelocity` (inclusive) to `highVelocity` (exclusive, but 1). */
  lowVelocity?: number;
  highVelocity?: number;
  /** Seconds the layer starts after the note. Default 0. */
  delay?: number;
}

export interface StackSpec extends InstrumentSpec {
  kind: "stack";
  layers: readonly StackLayer[];
  gainDb?: number;
}

interface Layer {
  instrument: Instrument;
  gain: number;
  left: number;
  right: number;
  transpose: number;
  low: number;
  high: number;
  /** A layer that starts late is played on time and its sound goes through a delay line: then a key let go reaches
   *  it at the block's edge, as it reaches a part, and a held key is the samples of the note written down. */
  delay: number;
  lineLeft: Float32Array;
  lineRight: Float32Array;
  at: number;
  /** Frames the line still holds sound after the layer fell silent. */
  draining: number;
}

registerInstrument("stack", (raw, ctx) => {
  const spec = raw as StackSpec;
  if (!Array.isArray(spec.layers) || spec.layers.length === 0) throw new Error('a "stack" instrument needs layers');
  const depth = ctx.depth ?? 0;
  if (depth >= 4) throw new Error("a stack's layer is inside four other instruments: is a preset its own layer?");
  const fs = ctx.sampleRate;
  const gain = dbToGain(number(spec.gainDb, 0));
  const layers: Layer[] = spec.layers.map((layer, i) => {
    const made = resolveInstrument(layer.instrument ?? {}, `the stack's layer ${i + 1}`);
    const own: KernelContext = { ...ctx, random: prng(Math.floor(ctx.random() * 4294967296)), depth: depth + 1 };
    // A stereo layer keeps its two channels: at the middle each passes at 1, and a side takes the other down.
    const pan = number(layer.pan, 0);
    const delay = Math.max(0, Math.round(number(layer.delay, 0) * fs));
    const [l, r] = pan === 0 ? [Math.SQRT1_2, Math.SQRT1_2] : panGains(pan);
    return {
      instrument: makeInstrument(made, own),
      gain: gain * dbToGain(number(layer.gainDb, 0)),
      left: pan === 0 ? 1 : l * Math.SQRT2,
      right: pan === 0 ? 1 : r * Math.SQRT2,
      transpose: number(layer.transpose, 0),
      low: number(layer.lowVelocity, 0),
      high: number(layer.highVelocity, 1),
      delay,
      lineLeft: new Float32Array(delay),
      lineRight: new Float32Array(delay),
      at: 0,
      draining: 0,
    };
  });
  /** The note each layer was given for a note of the stack: a note-off names it. */
  const given = new WeakMap<NoteEvent, (NoteEvent | null)[]>();
  let scratchLeft = new Float32Array(0), scratchRight = new Float32Array(0);
  return {
    noteOn(note, frame) {
      const s = strength(note);
      given.set(
        note,
        layers.map((layer) => {
          if (s < layer.low || (s >= layer.high && layer.high < 1)) return null;
          const own: NoteEvent = { ...note, pitch: note.pitch + layer.transpose };
          layer.instrument.noteOn(own, frame);
          return own;
        }),
      );
    },
    noteOff(note, frame) {
      given.get(note)?.forEach((own, i) => {
        if (own) layers[i]!.instrument.noteOff?.(own, frame);
      });
    },
    process(left, right, startFrame, frames, control) {
      if (scratchLeft.length < frames) {
        scratchLeft = new Float32Array(frames);
        scratchRight = new Float32Array(frames);
      }
      for (const layer of layers) {
        const sounding = layer.instrument.active();
        if (!sounding && layer.draining <= 0) continue;
        scratchLeft.fill(0, 0, frames);
        scratchRight.fill(0, 0, frames);
        if (sounding) layer.instrument.process(scratchLeft, scratchRight, startFrame, frames, control);
        layer.draining = sounding ? layer.delay : layer.draining - frames;
        if (layer.delay > 0) {
          const ll = layer.lineLeft, lr = layer.lineRight, size = layer.delay;
          let at = layer.at;
          for (let i = 0; i < frames; i++) {
            const a = ll[at]!, b = lr[at]!;
            ll[at] = scratchLeft[i]!;
            lr[at] = scratchRight[i]!;
            scratchLeft[i] = a;
            scratchRight[i] = b;
            if (++at === size) at = 0;
          }
          layer.at = at;
        }
        const gl = layer.gain * layer.left, gr = layer.gain * layer.right;
        for (let i = 0; i < frames; i++) {
          left[i] = left[i]! + scratchLeft[i]! * gl;
          right[i] = right[i]! + scratchRight[i]! * gr;
        }
      }
    },
    active: () => layers.some((layer) => layer.instrument.active() || layer.draining > 0),
  };
});
