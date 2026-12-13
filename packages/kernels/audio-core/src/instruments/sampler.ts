// `sampler`: recorded notes from the render's media, chosen by pitch and by how hard the note is played, read at
// any pitch by a windowed sinc. Several recordings of one note take turns (round robin, started from the seed), and
// a soft note is dulled as well as lowered, so a single recording still changes its tone with loudness.
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { readSinc } from "../dsp/resample";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";

export interface SamplerZone {
  /** A key of the render's media. */
  src: string;
  /** The pitch the recording sounds. Default 60. */
  root?: number;
  /** The pitches the zone serves, inclusive. Default: every pitch. */
  low?: number;
  high?: number;
  /** The strengths the zone serves, 0..1: from `lowVelocity` (inclusive) to `highVelocity` (exclusive, but 1). */
  lowVelocity?: number;
  highVelocity?: number;
  /** Seconds in the source that repeat while the note is held: `[start, end]`. */
  loop?: readonly [number, number];
  /** Seconds into the source where the note starts. Default 0. */
  start?: number;
  /** Cents. */
  tune?: number;
  gainDb?: number;
}

export interface SamplerSpec extends InstrumentSpec {
  kind: "sampler";
  zones: readonly SamplerZone[];
  /** Seconds. Defaults 0.002 and 0.15 (the release is the time to fall 60 dB). */
  attack?: number;
  release?: number;
  /** True: the recording plays to its end whatever the note's length (a drum). Default false. */
  oneShot?: boolean;
  /** 0..1, how much a soft note is dulled: at 1 the softest note is cut four octaves lower than the hardest.
   *  Default 0.5. */
  velocityTone?: number;
  /** 0..1, the seeded change from note to note: at 1, ±10 cents and ±1.5 dB. Default 0.3. */
  humanize?: number;
  /** 0..1, how far the notes spread from left (low) to right (high). Default 0. */
  spread?: number;
  /** The exponent from a note's strength to its amplitude. Default 1.3. */
  velocityCurve?: number;
  gainDb?: number;
  voices?: number;
}

const CONTROL = 32;

/** What a voice does to its recording beyond the zone and the spec: the `sampled` kind's own (sampled.ts). Absent,
 *  a voice is the plain sampler's. */
export interface VoiceShape {
  /** The note's amplitude, in place of the sampler's own law (strength, humanize, the spec's gain). */
  amplitude?: number;
  /** -1..1, in place of the spec's spread. */
  pan?: number;
  /** Seconds of rise over the recording's own start, in place of the spec's attack. */
  fadeIn?: number;
  /** Seconds to fall 60 dB after the let-go, in place of the spec's release. */
  release?: number;
  /** The recording plays to its end whatever the note's length. */
  oneShot?: boolean;
  /** dB a second added to the recording's own fall while it sounds (negative: it dies sooner), between -120 and
   *  +12 dB in all. */
  fallDb?: number;
  /** dB on what is over 1.5 kHz (a one-pole shelf). */
  shelfDb?: number;
  /** Seconds over which the end of the loop is crossfaded into what is before its start. */
  loopFade?: number;
  /** Seconds into the source where its recorded let-go begins: a note let go while it loops goes on from there,
   *  over 30 ms, and plays the recording's own end. */
  tail?: number;
  /** True: the part's `sustain` control at a half or more holds the note after its key is let go (a damper pedal). */
  pedal?: boolean;
}

export interface SamplerShared {
  spec: SamplerSpec;
  ctx: KernelContext;
  /** The next turn of each set of zones that serve the same notes. */
  turns: Map<string, number>;
}
type Shared = SamplerShared;

const TAIL_FADE = 0.03;

export class SamplerVoice implements Voice {
  private position: number;
  private readonly rate: number;
  private readonly channels: Float32Array[];
  private readonly loopStart: number;
  private readonly loopEnd: number;
  private readonly end: number;
  private age = 0;
  private hold: number;
  private level = 0;
  private released = false;
  private fade = -1;
  private readonly amplitude: number;
  private readonly pan: [number, number];
  private readonly pole: number;
  private readonly low = new Float64Array(4);
  private readonly shelf: number;
  private readonly shelfState = new Float64Array(2);
  private readonly loopFade: number;
  private readonly tail: number;
  /** The place the sound came from when it went to its recorded let-go, and the frames of that crossfade left. */
  private from = 0;
  private crossing = 0;
  private inTail = false;

  constructor(private readonly shared: Shared, private readonly note: NoteEvent, zone: SamplerZone, private readonly shape: VoiceShape = {}) {
    const { spec, ctx } = shared;
    const fs = ctx.sampleRate;
    const random = noteRandom(ctx);
    const source = ctx.media[zone.src]!;
    const humanize = number(spec.humanize, 0.3);
    const s = strength(note);
    const cents = (note.pitch - number(zone.root, 60)) * 100 + number(zone.tune, 0) + humanize * 20 * (random() - 0.5);
    this.channels = source.channels;
    this.rate = (source.sampleRate / fs) * 2 ** (cents / 1200);
    this.position = number(zone.start, 0) * source.sampleRate;
    this.end = source.channels[0]!.length;
    this.loopStart = zone.loop ? Math.round(zone.loop[0] * source.sampleRate) : -1;
    this.loopEnd = zone.loop ? Math.min(this.end, Math.round(zone.loop[1] * source.sampleRate)) : -1;
    this.hold = (shape.oneShot ?? spec.oneShot) ? Infinity : Math.max(1, Math.round(note.dur * fs));
    const own = dbToGain(number(spec.gainDb, 0) + number(zone.gainDb, 0) + humanize * 3 * (random() - 0.5)) * s ** number(spec.velocityCurve, 1.3);
    this.amplitude = shape.amplitude ?? own;
    this.pan = panGains(shape.pan ?? number(spec.spread, 0) * Math.max(-1, Math.min(1, (note.pitch - 60) / 30)));
    this.shelf = shape.shelfDb ? dbToGain(shape.shelfDb) : 1;
    this.loopFade = this.loopEnd > 0 ? Math.min(Math.max(0, this.loopStart), Math.round(number(shape.loopFade, 0) * source.sampleRate)) : 0;
    this.tail = shape.tail !== undefined && this.loopEnd > 0 ? Math.round(shape.tail * source.sampleRate) : -1;
    const cutoff = Math.min(fs * 0.49, 20000 * 2 ** (-4 * number(spec.velocityTone, 0.5) * (1 - s)));
    this.pole = cutoff >= fs * 0.45 ? 0 : Math.exp((-2 * Math.PI * cutoff) / fs);
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (!(this.shape.oneShot ?? this.shared.spec.oneShot) && this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, frame: number, control: ControlReader): boolean {
    const { spec, ctx } = this.shared;
    const fs = ctx.sampleRate;
    const note = this.note;
    const shape = this.shape;
    const attack = 1 / Math.max(1, (shape.fadeIn ?? number(spec.attack, 0.002)) * fs);
    const release = 10 ** (-3 / Math.max(1, (shape.release ?? number(spec.release, 0.15)) * fs));
    const shelf = this.shelf, shelfState = this.shelfState;
    // The shelf's corner in the performance's time: 1.5 kHz.
    const shelfPole = shelf !== 1 ? Math.exp((-2 * Math.PI * 1500) / fs) : 0;
    const loopFade = this.loopFade, span = this.loopEnd - this.loopStart;
    const cl = this.channels[0]!, cr = this.channels[1] ?? cl;
    const stereo = cr !== cl;
    // A mono source sounds at equal power in the middle; a stereo one keeps its own two channels.
    const [pl, pr] = stereo ? [this.pan[0] * Math.SQRT2, this.pan[1] * Math.SQRT2] : this.pan;
    const low = this.low, pole = this.pole;
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      const t = (this.age + n) / fs;
      const rate = this.rate * (note.pitchCurve ? 2 ** (curveAt(note.pitchCurve, t, 0) / 1200) : 1);
      const scale = rate > 1 ? 1 / rate : 1;
      let amp = this.amplitude * (note.ampCurve ? curveAt(note.ampCurve, t, 1) : 1);
      if (shape.fallDb) amp *= dbToGain(Math.max(-120, Math.min(12, shape.fallDb * t)));
      const pedal = shape.pedal === true && control("sustain", frame + done, 0) >= 0.5;
      for (let i = 0; i < n; i++) {
        if (this.age + i >= this.hold && !pedal && !this.released) {
          this.released = true;
          // The recording's own let-go, where it has one and the note is still before it.
          if (this.tail >= 0 && this.position < this.tail) {
            this.from = this.position;
            this.position = this.tail;
            this.crossing = Math.max(1, Math.round(TAIL_FADE * fs));
            this.inTail = true;
          }
        }
        if (this.fade >= 0) {
          this.level *= this.fade > 0 ? (this.fade - 1) / this.fade : 0;
          this.fade = Math.max(0, this.fade - 1);
        } else if (this.released && !this.inTail) this.level *= release;
        else if (this.level < 1) this.level = Math.min(1, this.level + attack);
        let position = this.position;
        const looping = this.loopEnd > 0 && !this.released;
        if (looping && position >= this.loopEnd) position -= span;
        const wrap = looping && loopFade === 0;
        let a = readSinc(cl, position, scale, 8, wrap ? this.loopStart : -1, wrap ? this.loopEnd : -1);
        let b = stereo ? readSinc(cr, position, scale, 8, wrap ? this.loopStart : -1, wrap ? this.loopEnd : -1) : a;
        if (looping && loopFade > 0 && position >= this.loopEnd - loopFade) {
          // The loop's end over what is before its start, at equal power: the two are not the same wave.
          const w = ((position - (this.loopEnd - loopFade)) / loopFade) * (Math.PI / 2);
          const out = Math.cos(w), into = Math.sin(w);
          a = a * out + readSinc(cl, position - span, scale, 8) * into;
          b = stereo ? b * out + readSinc(cr, position - span, scale, 8) * into : a;
        }
        if (this.crossing > 0) {
          const total = Math.max(1, Math.round(TAIL_FADE * fs));
          const w = (this.crossing / total) * (Math.PI / 2);
          const old = Math.sin(w), now = Math.cos(w);
          const oa = readSinc(cl, this.from, scale, 8);
          a = a * now + oa * old;
          b = stereo ? b * now + readSinc(cr, this.from, scale, 8) * old : a;
          this.from += rate;
          this.crossing--;
        }
        if (pole > 0) {
          low[0] = a = (1 - pole) * a + pole * low[0]!;
          low[1] = a = (1 - pole) * a + pole * low[1]!;
          if (stereo) {
            low[2] = b = (1 - pole) * b + pole * low[2]!;
            low[3] = b = (1 - pole) * b + pole * low[3]!;
          } else b = a;
        }
        if (shelf !== 1) {
          shelfState[0] = (1 - shelfPole) * a + shelfPole * shelfState[0]!;
          a = shelfState[0]! + shelf * (a - shelfState[0]!);
          if (stereo) {
            shelfState[1] = (1 - shelfPole) * b + shelfPole * shelfState[1]!;
            b = shelfState[1]! + shelf * (b - shelfState[1]!);
          } else b = a;
        }
        this.position = position + rate;
        const g = amp * this.level;
        left[offset + done + i] = left[offset + done + i]! + a * g * pl;
        right[offset + done + i] = right[offset + done + i]! + b * g * pr;
      }
      this.age += n;
      done += n;
      if (this.fade === 0) return false;
      if (this.released && !this.inTail && this.level < 1e-5) return false;
      if (this.position >= this.end + 8) return false;
    }
    return true;
  }
}

registerInstrument("sampler", (raw, ctx) => {
  const spec = raw as SamplerSpec;
  if (!Array.isArray(spec.zones) || spec.zones.length === 0) throw new Error('a "sampler" instrument needs zones');
  for (const zone of spec.zones) if (!ctx.media[zone.src]) throw new Error(`a sampler zone plays "${zone.src}", which the render's media does not have`);
  const shared: Shared = { spec, ctx, turns: new Map() };
  const first = Math.floor(ctx.random() * 65536);
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    start(note) {
      const s = strength(note);
      const serving: number[] = [];
      spec.zones.forEach((zone, i) => {
        const high = number(zone.highVelocity, 1);
        if (note.pitch >= number(zone.low, -Infinity) && note.pitch <= number(zone.high, Infinity) && s >= number(zone.lowVelocity, 0) && (s < high || high >= 1)) serving.push(i);
      });
      if (serving.length === 0) return null;
      const key = serving.join(",");
      const turn = shared.turns.get(key) ?? first;
      shared.turns.set(key, turn + 1);
      return new SamplerVoice(shared, note, spec.zones[serving[turn % serving.length]!]!);
    },
  });
});
