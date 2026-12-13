// What every dynamics processor shares: how loud the signal is (a detector), how much gain that level asks for (the
// static curve), and how fast the gain moves there (attack and release). All gains here are in dB, 0 or less.

/**
 * The gain a compressor's static curve gives at `levelDb`: none under the threshold, `1/ratio` of each dB above
 * it, and a quadratic bend `kneeDb` wide between the two (Giannoulis, Massberg and Reiss, 2012).
 */
export function compressionDb(levelDb: number, thresholdDb: number, ratio: number, kneeDb: number): number {
  const over = levelDb - thresholdDb;
  const slope = 1 / ratio - 1;
  if (2 * over <= -kneeDb) return 0;
  if (2 * over >= kneeDb) return slope * over;
  return (slope * (over + kneeDb / 2) ** 2) / (2 * kneeDb);
}

/**
 * A gain that moves to its target with one time for more reduction (attack) and one for less (release). Each is the
 * time to cover 63% of the way, in dB. With `program` above 0 the release depends on the programme: a second,
 * eight times slower follower holds `program` of a reduction that has lasted, so a short peak releases fast and a
 * long loud passage releases slowly and does not pump.
 */
export class Ballistics {
  private fast = 0;
  private slow = 0;
  private readonly attack: number;
  private readonly release: number;
  private readonly slowCoef: number;

  constructor(
    attackSeconds: number,
    releaseSeconds: number,
    sampleRate: number,
    private readonly program = 0,
  ) {
    this.attack = attackSeconds <= 0 ? 0 : Math.exp(-1 / (attackSeconds * sampleRate));
    this.release = releaseSeconds <= 0 ? 0 : Math.exp(-1 / (releaseSeconds * sampleRate));
    this.slowCoef = Math.exp(-1 / (8 * Math.max(releaseSeconds, 0.001) * sampleRate));
  }

  tick(targetDb: number): number {
    const coef = targetDb < this.fast ? this.attack : this.release;
    this.fast = targetDb + coef * (this.fast - targetDb);
    if (this.fast > -1e-9) this.fast = 0;
    if (this.program <= 0) return this.fast;
    this.slow = this.fast + this.slowCoef * (this.slow - this.fast);
    if (this.slow > -1e-9) this.slow = 0;
    const held = this.program * this.slow;
    return held < this.fast ? held : this.fast;
  }
}

/** The level of a stereo pair as one number (the two channels are linked, so the image does not move): the larger
 *  magnitude (`peak`), or the root of the mean square over `rmsSeconds` (`rms`). A full-scale sine reads 0 dB as
 *  peak and −3.01 dB as RMS. */
export class Detector {
  private mean = 0;
  private readonly coef: number;
  constructor(
    private readonly mode: "peak" | "rms",
    sampleRate: number,
    rmsSeconds = 0.03,
  ) {
    this.coef = Math.exp(-1 / (Math.max(rmsSeconds, 0.0005) * sampleRate));
  }
  /** The level as a factor (not dB). */
  tick(left: number, right: number): number {
    if (this.mode === "peak") {
      const l = left < 0 ? -left : left;
      const r = right < 0 ? -right : right;
      return l > r ? l : r;
    }
    const square = 0.5 * (left * left + right * right);
    this.mean = square + this.coef * (this.mean - square);
    if (this.mean < 1e-30) this.mean = 0;
    return Math.sqrt(this.mean);
  }
}

export const toDb = (factor: number) => (factor > 1e-10 ? 20 * Math.log10(factor) : -200);
export const fromDb = (db: number) => 10 ** (db / 20);
