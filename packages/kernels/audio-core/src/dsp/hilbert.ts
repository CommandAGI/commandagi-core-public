// Two all-pass chains whose outputs are 90° apart over almost the whole band (Olli Niemitalo's pair of four
// second-order sections in z⁻²; the first chain is one sample later). Their difference from 90° stays under about
// 0.7° from 20 Hz to 0.45 of the sample rate at 48 kHz, so a shift made from them leaves the other sideband about
// 40 dB under. The two outputs are an analytic signal: `re` is the sound with a phase turn, `im` the same turned 90°.
const A = [0.6923878, 0.9360654322959, 0.988229522686, 0.9987488452737].map((a) => a * a);
const B = [0.4021921162426, 0.856171088242, 0.9722909545651, 0.9952884791278].map((a) => a * a);

class Chain {
  // Per section: the input and output one and two samples ago.
  private readonly x1 = new Float64Array(4);
  private readonly x2 = new Float64Array(4);
  private readonly y1 = new Float64Array(4);
  private readonly y2 = new Float64Array(4);
  constructor(private readonly c: number[]) {}
  tick(x: number): number {
    for (let s = 0; s < 4; s++) {
      const y = this.c[s]! * (x + this.y2[s]!) - this.x2[s]!;
      this.x2[s] = this.x1[s]!;
      this.x1[s] = x;
      this.y2[s] = this.y1[s]!;
      this.y1[s] = y;
      x = y;
    }
    return x;
  }
  flush() {
    for (const a of [this.x1, this.x2, this.y1, this.y2]) for (let s = 0; s < 4; s++) if (Math.abs(a[s]!) < 1e-30) a[s] = 0;
  }
}

export class Hilbert {
  re = 0;
  im = 0;
  private readonly a = new Chain(A);
  private readonly b = new Chain(B);
  private late = 0;
  tick(x: number) {
    this.re = this.late;
    this.late = this.a.tick(x);
    this.im = this.b.tick(x);
  }
  flush() {
    this.a.flush();
    this.b.flush();
    if (Math.abs(this.late) < 1e-30) this.late = 0;
  }
}
