/**
 * THE MATRIX'S QUALITY STEPS (docs/next/matrix-photoreal.md § what each quality step costs). The Matrix is drawn in
 * the visitor's own browser, on whatever GPU it has: nothing is rendered for it elsewhere. So the viewer steps its
 * own cost down where frames are slow, and up again where there is room.
 *
 * - **Where it starts** is the device's budget (./gpuBudget): a full GPU at step 0, a small one (a software
 *   renderer, 4 GB of memory or less, small textures, a lost context) at step 2.
 * - **Down**: when more than `SLOW_SHARE` of the frames of a `DOWN_WINDOW_MS` window took longer than `SLOW_MS`
 *   (under 25 a second), it goes one step down, to step 3 at most.
 * - **Up**: when for `UP_WINDOW_MS` nine frames in ten took less than `FAST_MS` (a frame of 30 a second and a
 *   little: a device bound by its processor draws step 0 as fast as step 3), it goes one step up, never over
 *   where it started, and never back to a step it had to leave within `REGRET_MS` of reaching it (that step is too
 *   dear for this device: asking again would only make the picture stutter every minute).
 * - One frame that came after more than `STALL_MS` is not counted (a hidden tab, a tile's decode); the next long one
 *   is: a device whose every frame takes a second is slow, not stalled (a software renderer stayed at its step, at
 *   1.5 s a frame, while every frame was taken for a stall: 2026-11-25). Nor are the frames of `SETTLE_MS` after a
 *   step counted (the pictures are made again at their new size).
 *
 * Each step's parts are in `QUALITY_STEPS`: the clouds' picture and their steps, the lamps' picture, the share of the
 * trees drawn, the lamps' sparks on the water, and the share of the view's pixels that are drawn. The clouds' shadows on the ground and the sky stay at every step.
 *
 * Pure: frame times in, a step out.
 */
export interface QualityStep {
  /** The view's side over the clouds' picture's (./cloudPass); the most steps a ray takes in cloud; whether clouds are marched at all. */
  cloudScale: number;
  cloudSteps: number;
  clouds: boolean;
  /** The side of the lamps' picture (px; ./nightFixtures). */
  lampFieldPx: number;
  /** The share of each tile's trees that is drawn. */
  treeShare: number;
  /** The lamps' sparks on the water (./nightLayer). */
  sparks: boolean;
  /** The share of the view's own pixels a side that are drawn (the canvas is stretched to the view): what a weak GPU's fill rate is spent on. */
  pixelScale: number;
  /** The share of the buildings' reach (round the place looked at, and ahead of the eye) whose tiles are held: a city's far blocks are most of a frame's triangles. */
  buildingsReach: number;
}

export const QUALITY_STEPS: readonly QualityStep[] = [
  { cloudScale: 2, cloudSteps: 72, clouds: true, lampFieldPx: 2048, treeShare: 1, sparks: true, pixelScale: 1, buildingsReach: 1 },
  { cloudScale: 3, cloudSteps: 40, clouds: true, lampFieldPx: 1024, treeShare: 1, sparks: true, pixelScale: 1, buildingsReach: 1 },
  { cloudScale: 4, cloudSteps: 16, clouds: true, lampFieldPx: 1024, treeShare: 0.5, sparks: false, pixelScale: 0.75, buildingsReach: 0.6 },
  { cloudScale: 4, cloudSteps: 16, clouds: false, lampFieldPx: 512, treeShare: 0.25, sparks: false, pixelScale: 0.5, buildingsReach: 0.35 },
];

export const SLOW_MS = 40;
export const FAST_MS = 34;
export const SLOW_SHARE = 0.6;
export const DOWN_WINDOW_MS = 3_000;
export const UP_WINDOW_MS = 12_000;
export const STALL_MS = 250;
export const SETTLE_MS = 1_500;
export const REGRET_MS = 20_000;

export class QualityGovernor {
  /** The step now (0 the dearest). */
  level: number;
  /** The lowest step number it may go back up to: where it started, or one under a step it had to leave. */
  private floor: number;
  private readonly start: number;
  private frames: Array<{ at: number; ms: number }> = [];
  private pinned = false;
  private lastLong = false;
  private steppedAt = -Infinity;
  private wentUpAt = -Infinity;
  private last: { from: number; to: number; why: string } | null = null;

  constructor(start: number) {
    this.start = this.level = this.floor = Math.min(QUALITY_STEPS.length - 1, Math.max(0, Math.round(start)));
  }

  get step(): QualityStep {
    return QUALITY_STEPS[this.level]!;
  }

  /** A measure holds one step (null: the frames' time decides again). */
  pin(level: number | null): void {
    this.pinned = level !== null;
    if (level !== null) this.level = Math.min(QUALITY_STEPS.length - 1, Math.max(0, Math.round(level)));
    this.frames = [];
  }

  /** One frame that took `ms` since the one before it, at `now` (the page's clock, ms). True when the step changed. */
  frame(ms: number, now: number): boolean {
    if (this.pinned || !(ms > 0) || now - this.steppedAt < SETTLE_MS) return false;
    // One long frame is a stall; the next one is the device.
    const long = ms > STALL_MS, stall = long && !this.lastLong;
    this.lastLong = long;
    if (stall) return false;
    this.frames.push({ at: now, ms });
    while (this.frames.length > 4 && now - this.frames[0]!.at > UP_WINDOW_MS) this.frames.shift();
    // The last seconds' frames, or the last four where a frame takes most of a second.
    let recent = this.frames.filter((f) => now - f.at <= DOWN_WINDOW_MS);
    if (recent.length < 4) recent = this.frames.slice(-4);
    // Down: most of the last seconds' frames were slow, and the window is full (its frames span most of it).
    if (this.level < QUALITY_STEPS.length - 1 && recent.length >= 4 && recent[recent.length - 1]!.at - recent[0]!.at >= 0.6 * DOWN_WINDOW_MS) {
      const slow = recent.filter((f) => f.ms > SLOW_MS).length / recent.length;
      if (slow > SLOW_SHARE) {
        // A step it went up to and had to leave at once is too dear for this device.
        if (now - this.wentUpAt < REGRET_MS) this.floor = this.level + 1;
        return this.go(this.level + 1, now, `${Math.round(slow * 100)} % of the frames of ${DOWN_WINDOW_MS / 1000} s took over ${SLOW_MS} ms`);
      }
    }
    // Up: a long window of fast frames, and a step to go back to.
    if (this.level > this.floor && this.frames.length >= 60 && this.frames[this.frames.length - 1]!.at - this.frames[0]!.at >= 0.9 * UP_WINDOW_MS) {
      const sorted = this.frames.map((f) => f.ms).sort((a, b) => a - b);
      if (sorted[Math.floor(sorted.length * 0.9)]! < FAST_MS) {
        this.wentUpAt = now;
        return this.go(this.level - 1, now, `nine frames in ten of ${UP_WINDOW_MS / 1000} s took under ${FAST_MS} ms`);
      }
    }
    return false;
  }

  private go(to: number, now: number, why: string): boolean {
    this.last = { from: this.level, to, why };
    this.level = to;
    this.steppedAt = now;
    this.frames = [];
    return true;
  }

  /** What the viewer's record says of the step. */
  stats(): Record<string, unknown> {
    const recent = this.frames.slice(-120).map((f) => f.ms).sort((a, b) => a - b);
    return {
      step: this.level,
      of: QUALITY_STEPS.length - 1,
      startedAt: this.start,
      ...(this.pinned ? { held: "by a measure" } : {}),
      ...this.step,
      ...(recent.length ? { frameMs: { median: Math.round(recent[recent.length >> 1]! * 10) / 10, p90: Math.round(recent[Math.floor(recent.length * 0.9)]! * 10) / 10 } } : {}),
      ...(this.last ? { lastStep: `${this.last.from} to ${this.last.to}: ${this.last.why}` } : {}),
      rule: `down a step when over ${SLOW_SHARE * 100} % of ${DOWN_WINDOW_MS / 1000} s of frames take over ${SLOW_MS} ms; up when nine in ten of ${UP_WINDOW_MS / 1000} s take under ${FAST_MS} ms; drawn in this browser at every step`,
    };
  }
}
