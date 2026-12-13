// The room: one shoebox that the placed parts share, as a listener in it hears them.
//
// Each source gives three things.
// 1. The direct sound. Its level falls as 1 / distance (1 at one metre), the air takes off its highs with distance,
//    and it reaches each ear at its own time and through its own filter (a rigid sphere for a head: Woodworth's
//    arrival times, and the one-pole, one-zero head shadow of Brown and Duda, 1998). A source with a width is two
//    points, its left and its right channel, at the two ends of the width, each with its phases scrambled so
//    that a sound in both channels is heard broad and does not cancel at the ears.
// 2. The early reflections. Every image of the source in the walls up to the second order (6 + 18 images, Allen and
//    Berkley's method) is a copy that arrives later, from its own direction, quieter by its path and by the walls
//    it met. A wall's absorption per band is what the room's decay time says (Eyring).
// 3. The late field. Each source feeds one feedback delay network that all share. It decays at the room's RT60 in
//    each band, and its level against the direct sound at distance r is (critical distance / r)², with the critical
//    distance 0.057 √(V / RT60): near sources are dry and far ones are wet, as in a real room.
//
// The listener is on the room's middle line, a third of the depth from the back wall, and looks down the depth.
// Sources are at the listener's height.
import type { Placement, Room } from "../performance";
import type { Effect, KernelContext } from "../registry";
import { Biquad } from "../biquad";
import { DelayLine } from "../dsp/delay";
import { fitBandGains } from "../dsp/band-gains";
import { Fdn } from "../dsp/fdn";
import { Pan } from "./pan";
import { num } from "./spec";

export const SPEED_OF_SOUND = 343;
export const HEAD_RADIUS = 0.0875;

/** Seconds a sound reaches an ear after it would reach the head's nearest point. `angle`: radians between the
 *  sound's direction and the ear's own axis (0: the sound comes straight at this ear). */
export function earDelay(angle: number): number {
  const a = HEAD_RADIUS / SPEED_OF_SOUND;
  return angle < Math.PI / 2 ? a * (1 - Math.cos(angle)) : a * (1 + angle - Math.PI / 2);
}

/** The head shadow's gain far above 1 kHz, as a factor: 2 straight at the ear, least at 150° from it. */
export function earHighGain(angle: number): number {
  return 1.05 + 0.95 * Math.cos((angle / ((150 * Math.PI) / 180)) * Math.PI);
}

/** The head shadow's gain at `hz`, as a factor: 1 at low frequencies, `earHighGain` at high ones. */
export function earGain(angle: number, hz: number): number {
  const w = 2 * Math.PI * hz;
  const beta = (2 * SPEED_OF_SOUND) / HEAD_RADIUS;
  const alpha = earHighGain(angle);
  return Math.sqrt((alpha * alpha * w * w + beta * beta) / (w * w + beta * beta));
}

/** The head shadow as a filter: (alpha s + beta) / (s + beta), by the bilinear transform. */
class Shadow {
  private readonly b0: number;
  private readonly b1: number;
  private readonly a1: number;
  private x1 = 0;
  private y1 = 0;
  constructor(angle: number, sampleRate: number) {
    const beta = (2 * SPEED_OF_SOUND) / HEAD_RADIUS;
    const alpha = earHighGain(angle);
    const k = 2 * sampleRate;
    this.b0 = (k * alpha + beta) / (k + beta);
    this.b1 = (beta - k * alpha) / (k + beta);
    this.a1 = (beta - k) / (k + beta);
  }
  tick(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 - this.a1 * this.y1;
    this.x1 = x;
    this.y1 = Math.abs(y) < 1e-30 ? 0 : y;
    return y;
  }
}

/** The air's loss of highs over `metres`, as a one-pole low-pass (about 0.1 dB per metre at 8 kHz, rising with the
 *  square of the frequency: ISO 9613-1 at 20 °C and 50% humidity). */
class Air {
  private readonly k: number;
  private y = 0;
  constructor(metres: number, sampleRate: number) {
    const corner = 51400 / Math.sqrt(Math.max(metres, 0.1));
    this.k = corner >= 0.45 * sampleRate ? 1 : 1 - Math.exp((-2 * Math.PI * corner) / sampleRate);
  }
  tick(x: number): number {
    this.y += this.k * (x - this.y);
    if (Math.abs(this.y) < 1e-30) this.y = 0;
    return this.y;
  }
}

/** The angle between a direction (azimuth 0 in front, positive to the right; elevation up) and each ear's axis. */
function earAngles(azimuth: number, elevation: number): [number, number] {
  const toRight = Math.acos(Math.min(1, Math.max(-1, Math.sin(azimuth) * Math.cos(elevation))));
  return [Math.PI - toRight, toRight];
}

/** Scrambles a signal's phases by three all-pass delays: the level at every frequency stays, the wave's shape does
 *  not. Two ends of a wide source that play the same sound through two of these do not cancel at the ears as two
 *  exact copies would (a comb): they are heard as one broad source. */
class Spread {
  private readonly lines: DelayLine[];
  private readonly lengths: number[];
  constructor(sampleRate: number, seconds: readonly number[]) {
    this.lengths = seconds.map((s) => Math.round(s * sampleRate) | 1);
    this.lines = this.lengths.map((length) => new DelayLine(length));
  }
  tick(x: number): number {
    for (let k = 0; k < 3; k++) {
      const d = this.lines[k]!.tap(this.lengths[k]!);
      const w = x + 0.6 * d;
      this.lines[k]!.push(Math.abs(w) < 1e-30 ? 0 : w);
      x = d - 0.6 * w;
    }
    return x;
  }
}

interface Point {
  channel: "mono" | "left" | "right";
  gain: number;
  air: Air;
  line: DelayLine;
  delay: [number, number];
  shadow: [Shadow, Shadow];
}

interface Shared {
  sampleRate: number;
  size: [number, number, number];
  listener: [number, number, number];
  level: number;
  wall: () => [Biquad, Biquad, number];
  lateGain: number;
  lateDelay: number;
  lateIn: Float64Array;
}

/** The frequency at which one gain stands for the head shadow on a reflection. */
const REFLECTION_SHADOW_HZ = 2000;

class RoomSource implements Effect {
  readonly latency = 0;
  readonly tail: number;
  private readonly points: Point[] = [];
  private readonly mono: DelayLine;
  private readonly once: DelayLine;
  private readonly twice: DelayLine;
  private readonly wallOnce: [Biquad, Biquad, number];
  private readonly wallTwice: [Biquad, Biquad, number];
  private readonly airOnce: Air;
  private readonly airTwice: Air;
  // One row per reflection: which line, the two ears' delays in samples, the two ears' gains.
  private readonly order: Uint8Array;
  private readonly delayLeft: Int32Array;
  private readonly delayRight: Int32Array;
  private readonly gainLeft: Float64Array;
  private readonly gainRight: Float64Array;
  private readonly lateDelay: number;
  private spread?: [Spread, Spread];

  constructor(
    private readonly shared: Shared,
    place: Placement,
  ) {
    const fs = shared.sampleRate;
    const azimuth = (num(place.azimuth, 0, -180, 180) * Math.PI) / 180;
    const distance = num(place.distance, 2, 0.3, 1000);
    const width = (num(place.width, 0, 0, 180) * Math.PI) / 180;
    const direct = (channel: Point["channel"], at: number, gain: number): Point => {
      const [left, right] = earAngles(at, 0);
      const base = (distance / SPEED_OF_SOUND) * fs + 1;
      return {
        channel,
        gain: gain / distance,
        air: new Air(distance, fs),
        line: new DelayLine(base + earDelay(Math.PI) * fs),
        delay: [base + earDelay(left) * fs, base + earDelay(right) * fs],
        shadow: [new Shadow(left, fs), new Shadow(right, fs)],
      };
    };
    if (width > 0) {
      // Two scrambled ends add in power, not in amplitude: each takes half the power.
      this.points.push(direct("left", azimuth - width / 2, Math.SQRT1_2), direct("right", azimuth + width / 2, Math.SQRT1_2));
      this.spread = [new Spread(fs, [0.0007, 0.0017, 0.0029]), new Spread(fs, [0.0009, 0.0013, 0.0033])];
    } else {
      this.points.push(direct("mono", azimuth, 1));
    }

    // The images. The source is kept inside the walls for them, so a part placed farther than the room is long
    // still has a real set of reflections.
    const [lx, ly, lz] = shared.listener;
    const inside = (v: number, max: number) => Math.min(Math.max(v, 0.2), max - 0.2);
    const sx = inside(lx + distance * Math.sin(azimuth), shared.size[0]);
    const sy = inside(ly + distance * Math.cos(azimuth), shared.size[1]);
    const sz = lz;
    const images = (s: number, size: number): [number, number][] => [
      [s, 0],
      [-s, 1],
      [2 * size - s, 1],
      [s + 2 * size, 2],
      [s - 2 * size, 2],
    ];
    const rows: { order: number; left: number; right: number; gainLeft: number; gainRight: number; metres: number }[] = [];
    for (const [x, nx] of images(sx, shared.size[0])) {
      for (const [y, ny] of images(sy, shared.size[1])) {
        for (const [z, nz] of images(sz, shared.size[2])) {
          const order = nx + ny + nz;
          if (order < 1 || order > 2) continue;
          const dx = x - lx;
          const dy = y - ly;
          const dz = z - lz;
          const metres = Math.max(Math.hypot(dx, dy, dz), 0.3);
          const [left, right] = earAngles(Math.atan2(dx, dy), Math.asin(dz / metres));
          const samples = (metres / SPEED_OF_SOUND) * fs + 1;
          const gain = shared.level / metres;
          rows.push({
            order,
            metres,
            left: Math.round(samples + earDelay(left) * fs),
            right: Math.round(samples + earDelay(right) * fs),
            gainLeft: gain * earGain(left, REFLECTION_SHADOW_HZ),
            gainRight: gain * earGain(right, REFLECTION_SHADOW_HZ),
          });
        }
      }
    }
    this.order = Uint8Array.from(rows, (r) => r.order);
    this.delayLeft = Int32Array.from(rows, (r) => r.left);
    this.delayRight = Int32Array.from(rows, (r) => r.right);
    this.gainLeft = Float64Array.from(rows, (r) => r.gainLeft);
    this.gainRight = Float64Array.from(rows, (r) => r.gainRight);
    const longest = (order: number) => Math.max(1, ...rows.filter((r) => r.order === order).map((r) => Math.max(r.left, r.right)));
    const meanPath = (order: number) => {
      const of = rows.filter((r) => r.order === order);
      return of.reduce((a, r) => a + r.metres, 0) / Math.max(1, of.length);
    };
    this.once = new DelayLine(longest(1));
    this.twice = new DelayLine(longest(2));
    this.wallOnce = shared.wall();
    this.wallTwice = shared.wall();
    this.airOnce = new Air(meanPath(1), fs);
    this.airTwice = new Air(meanPath(2), fs);
    this.lateDelay = Math.round((distance / SPEED_OF_SOUND) * fs) + shared.lateDelay;
    this.mono = new DelayLine(this.lateDelay);
    this.tail = Math.max(longest(2), this.lateDelay) / fs;
  }

  process(left: Float32Array, right: Float32Array, frames: number) {
    const shared = this.shared;
    if (shared.lateIn.length < frames) {
      const grown = new Float64Array(frames);
      grown.set(shared.lateIn);
      shared.lateIn = grown;
    }
    const lateIn = shared.lateIn;
    const count = this.order.length;
    for (let i = 0; i < frames; i++) {
      const l = left[i]!;
      const r = right[i]!;
      const mono = 0.5 * (l + r);
      let outLeft = 0;
      let outRight = 0;
      const endLeft = this.spread ? this.spread[0].tick(l) : 0;
      const endRight = this.spread ? this.spread[1].tick(r) : 0;
      for (const p of this.points) {
        p.line.push(p.air.tick((p.channel === "mono" ? mono : p.channel === "left" ? endLeft : endRight) * p.gain));
        outLeft += p.shadow[0].tick(p.line.readAt(p.delay[0]));
        outRight += p.shadow[1].tick(p.line.readAt(p.delay[1]));
      }
      const once = this.airOnce.tick(this.wallOnce[1].tick(this.wallOnce[0].tick(mono)) * this.wallOnce[2]);
      const twice = this.airTwice.tick(this.wallTwice[1].tick(this.wallTwice[0].tick(once)) * this.wallTwice[2]);
      this.once.push(once);
      this.twice.push(twice);
      for (let k = 0; k < count; k++) {
        const line = this.order[k] === 1 ? this.once : this.twice;
        outLeft += this.gainLeft[k]! * line.tap(this.delayLeft[k]!);
        outRight += this.gainRight[k]! * line.tap(this.delayRight[k]!);
      }
      this.mono.push(mono);
      lateIn[i] = lateIn[i]! + shared.lateGain * this.mono.tap(this.lateDelay + 1);
      left[i] = outLeft;
      right[i] = outRight;
    }
    for (const wall of [this.wallOnce, this.wallTwice]) {
      wall[0].flush();
      wall[1].flush();
    }
  }
}

export interface RoomSound {
  /**
   * A part's place in the room (stereo in, stereo out). With no room, or for a part with no place, it is the pan
   * alone. Every source processes a block of the same frames, once, and then `late` is called for that block.
   */
  source(place: Placement | undefined, pan: number): Effect;
  /** Adds the block's late field, of all the sources together, into the master sum. */
  late(left: Float32Array, right: Float32Array, frames: number): void;
  /** Seconds the room still sounds after its last source stops. */
  tail: number;
}

export function createRoom(room: Room | undefined, ctx: KernelContext): RoomSound {
  if (!room) return { source: (_place, pan) => new Pan(pan), late: () => {}, tail: 0 };
  const fs = ctx.sampleRate;
  const size: [number, number, number] = [num(room.size?.[0], 8, 1.5, 200), num(room.size?.[1], 10, 1.5, 200), num(room.size?.[2], 3, 1.5, 100)];
  const rt60 = { low: num(room.rt60?.low, 0.6, 0.05, 30), mid: num(room.rt60?.mid, 0.5, 0.05, 30), high: num(room.rt60?.high, 0.4, 0.05, 30) };
  const level = num(room.level, 1, 0, 4);
  const volume = size[0] * size[1] * size[2];
  const surface = 2 * (size[0] * size[1] + size[0] * size[2] + size[1] * size[2]);
  const meanFreePath = (4 * volume) / surface;
  // Eyring: RT60 = 0.161 V / (−S ln(1 − a)). One meeting with a wall leaves (1 − a) of the energy.
  const wallDb = (seconds: number) => (-4.343 * 0.161 * volume) / (surface * seconds);
  const wallBands = fitBandGains(fs, 250, 4000, wallDb(rt60.low), wallDb(rt60.mid), wallDb(rt60.high));
  const fdn = new Fdn({
    sampleRate: fs,
    rt60,
    // Lines a few mean free paths long, and never so short that the low band has too few modes to decay evenly.
    minDelay: Math.min(Math.max((2 * meanFreePath) / SPEED_OF_SOUND, 0.021), 0.04),
    maxDelay: Math.min(Math.max((2 * meanFreePath) / SPEED_OF_SOUND, 0.021), 0.04) * 4.2,
    random: ctx.random,
  });
  const criticalDistance = 0.057 * Math.sqrt(volume / rt60.mid);
  const shared: Shared = {
    sampleRate: fs,
    size,
    listener: [size[0] / 2, size[1] / 3, Math.min(1.2, size[2] / 2)],
    level,
    wall: () => [new Biquad(wallBands.lowShelf), new Biquad(wallBands.highShelf), wallBands.gain],
    lateGain: (level * fdn.unitEnergyGain) / criticalDistance,
    // The late field starts when the second reflections do: two mean free paths after the direct sound.
    lateDelay: Math.round(((2 * meanFreePath) / SPEED_OF_SOUND) * fs),
    lateIn: new Float64Array(0),
  };
  const diagonal = Math.hypot(size[0], size[1], size[2]);
  return {
    source: (place, pan) => (place ? new RoomSource(shared, place) : new Pan(pan)),
    late(left, right, frames) {
      const lateIn = shared.lateIn;
      const n = Math.min(frames, lateIn.length);
      for (let i = 0; i < n; i++) {
        fdn.tick(lateIn[i]!, 0);
        lateIn[i] = 0;
        left[i] = left[i]! + fdn.outLeft;
        right[i] = right[i]! + fdn.outRight;
      }
      for (let i = n; i < frames; i++) {
        fdn.tick(0, 0);
        left[i] = left[i]! + fdn.outLeft;
        right[i] = right[i]! + fdn.outRight;
      }
      fdn.flush();
    },
    tail: Math.max(rt60.low, rt60.mid, rt60.high) + (3 * diagonal) / SPEED_OF_SOUND,
  };
}
