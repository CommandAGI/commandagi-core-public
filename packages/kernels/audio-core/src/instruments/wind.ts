// `wind`: a bore (a delay line the pressure wave travels and returns in) and what lets the breath into it. A reed
// closes as the pressure across it grows (a clarinet); the lips open and shut as a mass on a spring tuned near the
// note (a trumpet); a jet of air switches in and out of the pipe's mouth (a flute). The player's breath pressure
// drives the valve: more breath pushes it further into its bend, so a louder note has more partials. Breath is
// never steady: its noise goes through the bore with the tone.
//
// A reed on a cone is the cylinder model of a conical bore (Ollivier, Dalmont & Kergomard 2004, as Cook and Scavone's
// STK `Saxofony` runs it): the bore from the reed to the bell, and beside it a short pipe as long as the part of
// the cone that is cut off. The reed sits where the two meet, as a bow sits on a string, and the pressure there is
// a pulse that lasts that share of the period. The loop is a whole period long, and it needs no correction of its
// pitch (within 6 cents from pitch 48 to 90 at a share of 0.36).
//
// The valve is a hard nonlinearity, so the bore runs at twice the render's rate (`dsp/halfband.ts`).
import type { InstrumentSpec, NoteEvent } from "../performance";
import { curveAt, dbToGain, pitchToHz } from "../performance";
import type { ControlReader, KernelContext } from "../registry";
import { registerInstrument } from "../registry";
import { DelayLine } from "../dsp/delay";
import { Body, type BodySpec } from "../dsp/body";
import { Halver } from "../dsp/halfband";
import { noteRandom, number, panGains, polyphonic, strength, type Voice } from "./voices";

export interface WindSpec extends InstrumentSpec {
  kind: "wind";
  /** What lets the breath in. Default "reed". */
  bore?: "reed" | "lip" | "jet";
  /** A reed's bore as a cone (a saxophone, an oboe): 0.3..0.45, the share of the bore's loop that is the short pipe
   *  beside the reed (the part of the cone that is cut off). The bore then sounds the even harmonics too, where a
   *  cylinder (a clarinet) sounds the odd ones. Default 0: a cylinder. Read with a reed. Under 0.3 this reed speaks
   *  the bore's second register, so a smaller share is read as 0.3. */
  cone?: number;
  /** 0..1, the share of noise in the breath. Defaults: 0.08 reed, 0.03 lip, 0.14 jet. */
  noise?: number;
  /** Seconds the breath takes to rise for a normal note (an accent or a staccato is tongued: a third of it), and
   *  to fall at the note's end. Defaults 0.04 and 0.06. */
  attack?: number;
  release?: number;
  /** 0..1, how much of the high sound the bore's end sends back (an open bell loses it; 1 is a bright bore).
   *  A note's `timbreCurve` adds to it: the embouchure. Default 0.5. */
  brightness?: number;
  /** The bell and the air around it: resonances the sound leaves through. */
  body?: BodySpec;
  /** 0..1, how far the notes spread from left (low) to right (high). Default 0. */
  spread?: number;
  gainDb?: number;
  voices?: number;
}

const CONTROL = 32;
const OVER = 2;
const LIP_Q = 25;
const LIP_OPEN = 1.35;
const LIP_TUNE = 1;
/** The level that makes a reed on a cone as loud as a reed on a cylinder at a middle breath. */
const CONE_LEVEL = 0.36;

/** Cents the three valves pull the pitch from the bore's own, measured on rendered notes at a middle breath from
 *  pitch 36 to 96 in steps of 12: the bore is made longer or shorter by this much. */
const PULL: Record<NonNullable<WindSpec["bore"]>, readonly number[]> = {
  reed: [1.3, 1.3, 1.3, 1.3, 1.3, 1.4],
  lip: [57.3, 57.6, 58.1, 59.2, 61.3, 65.4],
  jet: [23.4, 23.7, 24.5, 26.1, 29.3, 35.8],
};

function pull(bore: NonNullable<WindSpec["bore"]>, pitch: number): number {
  const table = PULL[bore];
  const x = Math.min(table.length - 1, Math.max(0, (pitch - 36) / 12));
  const i = Math.min(table.length - 2, Math.floor(x));
  return table[i]! + (table[i + 1]! - table[i]!) * (x - i);
}

interface Shared {
  spec: WindSpec;
  ctx: KernelContext;
  inner: Float64Array;
  mono: Float32Array;
}

class WindVoice implements Voice {
  private readonly bore: DelayLine;
  private readonly jet: DelayLine;
  private readonly halver = new Halver();
  private readonly kind: NonNullable<WindSpec["bore"]>;
  /** The share of a cone that is cut off at the reed; 0: a cylinder. */
  private readonly cone: number;
  private period: number;
  private targetPeriod: number;
  private length = 0;
  private breath = 0;
  private low = 0;
  private dc = 0;
  private dcIn = 0;
  private lip1 = 0;
  private lip2 = 0;
  private edge = 0;
  private age = 0;
  private noteStart = 0;
  private hold: number;
  private note: NoteEvent;
  private strength: number;
  private released = false;
  private quiet = 0;
  private fade = -1;
  private gain = 1;
  private loud = -1;
  private attack: number;
  private readonly pan: [number, number];
  private readonly random: () => number;
  private readonly sway: number;

  constructor(private readonly shared: Shared, note: NoteEvent) {
    const { spec, ctx } = shared;
    const rate = OVER * ctx.sampleRate;
    this.kind = spec.bore ?? "reed";
    const cone = number(spec.cone, 0);
    this.cone = this.kind === "reed" && cone > 0 ? Math.min(0.45, Math.max(0.3, cone)) : 0;
    this.note = note;
    this.random = noteRandom(ctx);
    const longest = Math.ceil((2.2 * rate) / pitchToHz(Math.min(note.pitch, 30) - 14, ctx.tuningHz));
    this.bore = new DelayLine(longest);
    this.jet = new DelayLine(longest);
    this.targetPeriod = this.periodOf(note.pitch);
    this.period = this.targetPeriod;
    this.hold = Math.max(1, Math.round(note.dur * ctx.sampleRate));
    this.strength = strength(note);
    this.attack = this.attackOf(note);
    this.sway = 0.97 + 0.06 * this.random();
    this.pan = panGains(number(spec.spread, 0) * Math.max(-1, Math.min(1, (note.pitch - 60) / 30)));
  }

  private periodOf(pitch: number): number {
    const { ctx } = this.shared;
    return (OVER * ctx.sampleRate) / (pitchToHz(pitch, ctx.tuningHz) * 2 ** (-(this.cone > 0 ? 0 : pull(this.kind, pitch)) / 1200));
  }

  private attackOf(note: NoteEvent): number {
    const base = number(this.shared.spec.attack, 0.04);
    const a = note.articulation;
    return a === "accent" || a === "marcato" || a === "staccato" ? base / 3 : base;
  }

  join(note: NoteEvent, _frame: number): boolean {
    if (this.fade >= 0 || this.released) return false;
    this.targetPeriod = this.periodOf(note.pitch);
    this.note = note;
    this.noteStart = this.age;
    this.hold = this.age + Math.max(1, Math.round(note.dur * this.shared.ctx.sampleRate));
    this.strength = strength(note);
    return true;
  }

  steal(): void {
    if (this.fade < 0) this.fade = Math.round(0.005 * this.shared.ctx.sampleRate);
  }

  release(): void {
    if (this.hold > this.age) this.hold = this.age;
  }

  render(left: Float32Array, right: Float32Array, offset: number, count: number, _frame: number, _control: ControlReader): boolean {
    const { spec, ctx, inner, mono } = this.shared;
    const fs = ctx.sampleRate;
    const rate = OVER * fs;
    const kind = this.kind;
    const cone = this.cone;
    const bore = this.bore, jet = this.jet;
    const random = this.random;
    const note = this.note;
    const noise = number(spec.noise, kind === "reed" ? 0.08 : kind === "lip" ? 0.03 : 0.14);
    const [pl, pr] = this.pan;
    const flutter = note.articulation === "tremolo";
    const accent = note.articulation === "accent" || note.articulation === "marcato";
    let done = 0;
    while (done < count) {
      const n = Math.min(CONTROL, count - done);
      const t = (this.age - this.noteStart + n) / fs;
      if (!this.released && this.age >= this.hold) this.released = true;
      const s = this.strength;
      const amp = note.ampCurve ? curveAt(note.ampCurve, t, 1) : 1;
      const embouchure = note.timbreCurve ? curveAt(note.timbreCurve, t, 0.5) - 0.5 : 0;
      const effort = Math.min(1, Math.max(0, s * amp));
      // The breath that just holds the tone, and the breath of the hardest note, for each valve.
      let target = kind === "reed" ? 0.62 + 0.3 * effort : kind === "lip" ? 0.4 + 0.5 * effort : 0.85 + 0.3 * effort;
      // An accent overshoots for a twentieth of a second. A flutter is the tongue rolling, about 25 times a second.
      if (accent && t < 0.05) target *= 1.2;
      const roll = flutter ? 0.7 + 0.3 * Math.sin(2 * Math.PI * 25 * t) : 1;
      if (flutter) target *= 0.85 + 0.15 * roll;
      if (this.released) target = 0;
      const ease = 1 - Math.exp(-1 / ((this.released ? number(spec.release, 0.06) : this.attack) * rate));

      // Fingers land in a hundredth of a second: a joined note moves the bore's length, and the breath goes on.
      this.period += (this.targetPeriod - this.period) * (1 - Math.exp(-n / (0.008 * fs)));
      const cents = note.pitchCurve ? curveAt(note.pitchCurve, t, 0) : 0;
      const period = this.period * (cents === 0 ? 1 : 2 ** (-cents / 1200));
      const brightness = Math.min(1, Math.max(0, number(spec.brightness, 0.5) + embouchure + 0.3 * (effort - 0.5)));
      const hz = rate / period;
      const cutoff = Math.min(0.2 * rate, Math.max(600, hz * (2.5 + 14 * brightness)));
      const pole = Math.exp((-2 * Math.PI * cutoff) / rate);
      // The low-pass at the bore's end is late by this many samples at the note's pitch: the bore is that much shorter.
      const w = (2 * Math.PI) / period;
      const late = Math.atan2(pole * Math.sin(w), 1 - pole * Math.cos(w)) / w;
      // A reed's bore is closed at the reed: the wave returns turned over, and two trips make a period. The lips
      // play the bore's second resonance. The flute's pipe and its jet are in the ratio that makes the note the
      // one frequency both loops share.
      // The two pipes of a cone make one loop of a whole period.
      const lengthEnd = cone > 0 ? period - late : kind === "reed" ? period / 2 - late : kind === "lip" ? 2 * period - late : 1.5 * period - late;
      if (this.length === 0) this.length = lengthEnd;
      let length = this.length;
      const lengthStep = (lengthEnd - length) / (OVER * n);
      const moving = Math.abs(lengthStep) > 1e-12;
      const jetShare = 0.32;
      const set = (total: number) => {
        bore.setDelay(cone > 0 ? total * (1 - cone) : total);
        if (kind === "jet") jet.setDelay(total * jetShare);
        else if (cone > 0) jet.setDelay(total * cone);
      };
      if (!moving) set(length);

      // The lips are a resonator at the note: their mass and spring pass the bore's pressure near that frequency.
      // Their sharpness is the same number of periods at every pitch, and so is how far a steady pressure opens them.
      const lipAt = w * LIP_TUNE * (1 + 0.02 * embouchure);
      const lipRadius = 1 - lipAt / (2 * LIP_Q);
      const lipA1 = -2 * lipRadius * Math.cos(lipAt), lipA2 = lipRadius * lipRadius;
      const lipGain = LIP_OPEN * (1 + lipA1 + lipA2);
      // The slow part of the pressure is not sound: it is taken out below an eighth of the note's frequency.
      const dcPole = 1 - w / 8;
      const loud = (0.15 + 0.85 * effort ** 1.3) * this.sway * roll;
      if (this.loud < 0) this.loud = loud;
      let out = this.loud;
      this.loud += (loud - out) * (1 - Math.exp(-n / ((flutter ? 0.003 : 0.015) * fs)));
      const outStep = (this.loud - out) / (OVER * n);
      const push = 0.95 + 0.2 * effort;
      // This reed's pulse on a cone keeps its shape at every breath, where a real reed beats harder and its pulse
      // gets sharper edges. So the sound at the reed passes a low-pass that opens with the breath.
      const edgePole = cone > 0 ? Math.exp((-2 * Math.PI * Math.min(0.2 * rate, hz * (1.5 + 12 * effort ** 1.5 + 8 * Math.max(0, embouchure)))) / rate) : 0;
      let edge = this.edge;
      let breath = this.breath, low = this.low, dc = this.dc, dcIn = this.dcIn, lip1 = this.lip1, lip2 = this.lip2;
      let g = this.gain;
      const gStep = this.fade >= 0 ? -g / Math.max(1, OVER * this.fade) : 0;
      for (let i = 0; i < OVER * n; i++) {
        if (moving) {
          length += lengthStep;
          set(length);
        }
        breath += (target - breath) * ease;
        const blown = breath * (1 + noise * (random() * 2 - 1));
        let back = bore.read();
        low = (1 - pole) * back + pole * low;
        if (cone > 0) {
          // The bell sends the wave back turned over; the short pipe gives back what it was sent a moment ago.
          const bell = -0.95 * low;
          const atReed = bell - jet.read();
          const across = atReed - blown;
          let opening = 0.7 - 0.3 * across;
          if (opening > 1) opening = 1;
          else if (opening < -1) opening = -1;
          jet.push(bell);
          bore.push(blown + across * opening - bell);
          // What is heard is the pressure where the reed sits.
          edge = (1 - edgePole) * atReed + edgePole * edge;
          back = edge;
        } else if (kind === "reed") {
          // The reed's opening falls as the mouth's pressure rises over the bore's, until it shuts.
          const across = -0.95 * low - blown;
          let opening = 0.7 - 0.3 * across;
          if (opening > 1) opening = 1;
          else if (opening < -1) opening = -1;
          bore.push(blown + across * opening);
        } else if (kind === "lip") {
          const mouth = 0.3 * blown;
          const inside = 0.85 * low;
          const across = mouth - inside;
          const moved = lipGain * across - lipA1 * lip1 - lipA2 * lip2;
          lip2 = lip1;
          lip1 = moved;
          let opening = moved * moved;
          if (opening > 1) opening = 1;
          const entered = opening * mouth + (1 - opening) * inside;
          dc = entered - dcIn + dcPole * dc;
          dcIn = entered;
          bore.push(dc);
        } else {
          // The jet crosses the mouth in a part of the period, and then is in the pipe or out of it.
          const returned = -low;
          const blocked = returned - dcIn + dcPole * dc;
          dcIn = returned;
          dc = blocked;
          jet.push(blown - 0.5 * blocked);
          // A harder breath drives the jet further past the edge, and the jet does not sit square on it.
          let crossed = jet.read() * push + 0.08 * (breath < 1 ? breath : 1);
          crossed = crossed * (crossed * crossed - 1);
          if (crossed > 1) crossed = 1;
          else if (crossed < -1) crossed = -1;
          // No breath, no jet: the pipe then only rings down.
          if (breath < 0.5) crossed *= 2 * breath;
          bore.push(crossed + 0.5 * blocked);
        }
        out += outStep;
        g += gStep;
        // What is heard is the wave that comes back down the bore: the breath's noise has been through the pipe.
        inner[i] = back * out * (g < 0 ? 0 : g);
      }
      this.breath = breath;
      this.low = Math.abs(low) < 1e-30 ? 0 : low;
      this.dc = Math.abs(dc) < 1e-30 ? 0 : dc;
      this.dcIn = dcIn;
      this.lip1 = Math.abs(lip1) < 1e-30 ? 0 : lip1;
      this.lip2 = Math.abs(lip2) < 1e-30 ? 0 : lip2;
      this.edge = Math.abs(edge) < 1e-30 ? 0 : edge;
      this.length = lengthEnd;
      for (let i = 0; i < n; i++) mono[i] = 0;
      this.halver.process(inner, mono, 0, n);
      const level = (cone > 0 ? CONE_LEVEL : kind === "reed" ? 0.5 : kind === "lip" ? 1.5 : 0.25) * dbToGain(number(spec.gainDb, 0));
      let peak = 0;
      for (let i = 0; i < n; i++) {
        const v = mono[i]! * level;
        const a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        left[offset + done + i] = left[offset + done + i]! + v * pl;
        right[offset + done + i] = right[offset + done + i]! + v * pr;
      }
      if (this.fade >= 0) {
        this.fade = Math.max(0, this.fade - n);
        this.gain = Math.max(0, g);
        if (this.fade === 0) return false;
      }
      this.age += n;
      done += n;
      this.quiet = this.released && peak < 1e-5 ? this.quiet + n : 0;
      if (this.quiet > 0.03 * fs) return false;
    }
    return true;
  }
}

registerInstrument("wind", (raw, ctx) => {
  const spec = raw as WindSpec;
  const shared: Shared = { spec, ctx, inner: new Float64Array(OVER * CONTROL), mono: new Float32Array(CONTROL) };
  const body = spec.body ? new Body(spec.body, ctx.sampleRate) : null;
  return polyphonic({
    sampleRate: ctx.sampleRate,
    voices: typeof spec.voices === "number" ? spec.voices : undefined,
    after: body ? (left, right, frames) => body.process(left, right, frames) : undefined,
    tail: 0.3,
    start: (note) => new WindVoice(shared, note),
  });
});
