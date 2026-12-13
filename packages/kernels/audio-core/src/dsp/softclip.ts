// A soft clip, tanh(g·x), computed by its antiderivative ln cosh (Parker, Zavalishin & Le Bivic 2016): the output is
// the curve's mean between two samples, so the harmonics it makes above the half rate fold back far weaker than the
// curve's own, with no oversampling. It is half a sample late.

const logCosh = (u: number) => {
  const a = Math.abs(u);
  return a + Math.log1p(Math.exp(-2 * a)) - Math.LN2;
};

export class SoftClip {
  private x1 = 0;
  private readonly norm: number;

  /** `gain` is the factor into the curve. `full`: a sample at ±1 comes out at ±1 (the curve is divided by tanh(g)). */
  constructor(private readonly gain: number, full = false) {
    this.norm = full ? 1 / Math.tanh(gain) : 1;
  }

  run(x: number): number {
    const g = this.gain, d = x - this.x1;
    const y = Math.abs(d) < 1e-6 ? Math.tanh(g * 0.5 * (x + this.x1)) : (logCosh(g * x) - logCosh(g * this.x1)) / (g * d);
    this.x1 = x;
    return y * this.norm;
  }
}
