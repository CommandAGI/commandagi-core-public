// What the effects that move share: a slow wave, and how long a fed-back sound lasts.

export type LfoShape = "sine" | "triangle" | "square";

/** A slow wave between −1 and 1. `phase` is in turns (0..1), so two waves a quarter turn apart differ by 0.25. */
export class Lfo {
  private turn: number;
  private readonly step: number;
  constructor(
    hz: number,
    sampleRate: number,
    phase = 0,
    private readonly shape: LfoShape = "sine",
  ) {
    this.turn = phase - Math.floor(phase);
    this.step = hz / sampleRate;
  }
  tick(): number {
    const t = this.turn;
    this.turn = t + this.step;
    if (this.turn >= 1) this.turn -= 1;
    if (this.shape === "sine") return Math.sin(2 * Math.PI * t);
    if (this.shape === "triangle") return t < 0.25 ? 4 * t : t < 0.75 ? 2 - 4 * t : 4 * t - 4;
    return t < 0.5 ? 1 : -1;
  }
}

/** Seconds for a sound fed back with `gain` every `seconds` to fall 60 dB. */
export function feedbackTail(seconds: number, gain: number): number {
  const g = Math.abs(gain);
  if (g < 1e-3) return seconds;
  return Math.min(120, seconds * Math.ceil(Math.log(0.001) / Math.log(Math.min(g, 0.999))));
}
