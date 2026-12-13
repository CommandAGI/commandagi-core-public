// What every instrument kind shares: voices that start at their exact sample, a legato note that joins the voice
// before it, a bound on the voices only when the spec gives one, and one place where articulation changes loudness.
import type { NoteEvent } from "../performance";
import type { ControlReader, Instrument, KernelContext } from "../registry";
import { prng } from "../registry";

export interface Voice {
  /** Adds `count` samples at `offset` of the two buffers. `frame` is the performance's frame of the first one.
   *  False: the voice has ended. */
  render(left: Float32Array, right: Float32Array, offset: number, count: number, frame: number, control: ControlReader): boolean;
  /** A legato note joins this voice. False: it cannot, and the note starts a voice of its own. */
  join?(note: NoteEvent, frame: number): boolean;
  /** Ends the voice in a few milliseconds: another note took its place. */
  steal(): void;
  /** The player lets go now, before the note's `dur` has passed (a key held in the studio). The note ends here: the
   *  voice does what it does when a written note's `dur` has passed, so a key held and let go is the samples of
   *  the note written with that duration. What that is belongs to the kind: a damper, a bow that stops, a breath
   *  that stops, an envelope's release, or nothing (a bar or a drum rings on). */
  release(): void;
}

export interface Polyphony {
  start(note: NoteEvent, frame: number): Voice | null;
  /** The most voices that sound at once. None: no bound. */
  voices?: number;
  /** Runs over the instrument's own sum of a block before it is added to the part (a body, a cabinet). */
  after?(left: Float32Array, right: Float32Array, frames: number): void;
  /** Seconds `after` still sounds when the last voice has ended. */
  tail?: number;
  sampleRate: number;
}

interface Pending {
  note: NoteEvent;
  frame: number;
}

export function polyphonic(poly: Polyphony): Instrument {
  const voices: Voice[] = [];
  const stolen = new Set<Voice>();
  const pending: Pending[] = [];
  let last: Voice | null = null;
  let ownLeft = new Float32Array(0);
  let ownRight = new Float32Array(0);
  const tailFrames = Math.ceil((poly.after ? (poly.tail ?? 0) : 0) * poly.sampleRate);
  let ringing = 0;
  // Live notes: a note-off names its note, so each note's voice is kept while the note object lives.
  const voiceOf = new WeakMap<NoteEvent, Voice>();
  const offs: Pending[] = [];
  /** The note each voice plays now: a legato note that joined a voice took it from the note before it. */
  const playing = new WeakMap<Voice, NoteEvent>();

  const letGo = ({ note }: Pending) => {
    const voice = voiceOf.get(note);
    if (!voice || playing.get(voice) !== note || !voices.includes(voice) || stolen.has(voice)) return;
    voice.release();
  };

  const begin = ({ note, frame }: Pending) => {
    if (note.articulation === "legato" && last && voices.includes(last) && !stolen.has(last) && last.join?.(note, frame)) {
      voiceOf.set(note, last);
      playing.set(last, note);
      return;
    }
    const voice = poly.start(note, frame);
    if (!voice) return;
    voiceOf.set(note, voice);
    playing.set(voice, note);
    if (poly.voices !== undefined) {
      while (voices.length - stolen.size >= poly.voices) {
        const oldest = voices.find((v) => !stolen.has(v));
        if (!oldest) break;
        oldest.steal();
        stolen.add(oldest);
      }
    }
    voices.push(voice);
    last = voice;
  };

  return {
    noteOn(note, frame) {
      let at = pending.length;
      while (at > 0 && pending[at - 1]!.frame > frame) at--;
      pending.splice(at, 0, { note, frame });
    },
    noteOff(note, frame) {
      let at = offs.length;
      while (at > 0 && offs[at - 1]!.frame > frame) at--;
      offs.splice(at, 0, { note, frame });
    },
    process(left, right, startFrame, frames, control) {
      const direct = !poly.after;
      if (!direct && ownLeft.length < frames) {
        ownLeft = new Float32Array(frames);
        ownRight = new Float32Array(frames);
      }
      const l = direct ? left : ownLeft;
      const r = direct ? right : ownRight;
      if (!direct) {
        if (voices.length === 0 && pending.length === 0 && ringing <= 0) return;
        l.fill(0, 0, frames);
        r.fill(0, 0, frames);
      }
      let at = 0;
      while (at < frames) {
        while (pending.length > 0 && pending[0]!.frame <= startFrame + at) begin(pending.shift()!);
        while (offs.length > 0 && offs[0]!.frame <= startFrame + at) letGo(offs.shift()!);
        let next = pending.length > 0 ? Math.min(frames, pending[0]!.frame - startFrame) : frames;
        if (offs.length > 0) next = Math.min(next, Math.max(at + 1, offs[0]!.frame - startFrame));
        for (let v = 0; v < voices.length; ) {
          const voice = voices[v]!;
          if (voice.render(l, r, at, next - at, startFrame + at, control)) v++;
          else {
            voices.splice(v, 1);
            stolen.delete(voice);
          }
        }
        at = next;
      }
      if (!direct) {
        ringing = voices.length > 0 ? tailFrames : ringing - frames;
        poly.after!(l, r, frames);
        for (let i = 0; i < frames; i++) {
          left[i] = left[i]! + l[i]!;
          right[i] = right[i]! + r[i]!;
        }
      }
    },
    active: () => voices.length > 0 || pending.length > 0 || ringing > 0,
  };
}

/** How hard a note is played, 0..1, after its articulation. */
export function strength(note: NoteEvent): number {
  const v = Math.min(1, Math.max(0, note.vel));
  switch (note.articulation) {
    case "accent":
      return Math.min(1, v * 1.2 + 0.08);
    case "marcato":
      return Math.min(1, v * 1.35 + 0.1);
    case "ghost":
      return v * 0.4;
    default:
      return v;
  }
}

/** Equal-power gains of a position -1 (left) .. 1 (right), as [left, right]. */
export function panGains(position: number): [number, number] {
  const angle = ((Math.min(1, Math.max(-1, position)) + 1) * Math.PI) / 4;
  return [Math.cos(angle), Math.sin(angle)];
}

/** A stream of random numbers of one note's own. A note's sound then never depends on how many numbers the notes
 *  before it drew. */
export function noteRandom(ctx: KernelContext): () => number {
  return prng(Math.floor(ctx.random() * 4294967296));
}

export const number = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
