// @ts-nocheck — tight per-sample DSP loops; noUncheckedIndexedAccess is too noisy
// for Float32Array inner loops. Consistent with other engine modules in `@commandagi/document`.
//
// Pure audio-engineering DSP model + sample processors for the CommandAGI video/audio editor.
//
// This module is INTENTIONALLY free of any DOM / WebAudio / AudioContext dependency. It defines:
//   1. A serializable audio processing GRAPH model (`AudioNodeSpec` union, `AudioChain`,
//      `MixTrack`, `MixSpec`) — the shape the UI edits and that gets persisted.
//   2. REAL pure sample-processing functions over Float32Array buffers. These run IDENTICALLY
//      in the browser (as a reference / offline path) and in a Node offline-render service.
//
// The client can translate an `AudioNodeSpec` into a live WebAudio node graph for realtime
// preview (GainNode, BiquadFilterNode, DynamicsCompressorNode, ...), while a Node service can
// call the exact same `processBiquad` / `compressor` / `renderChain` here to render the final
// bounce. Because the model is one shared source of truth, preview and bounce stay in sync.
//
// Biquad coefficients follow the standard RBJ "Audio EQ Cookbook" (Robert Bristow-Johnson).

// ============================================================================
// 1. GRAPH MODEL
// ============================================================================

export type BiquadFilterType = "peaking" | "lowshelf" | "highshelf" | "lowpass" | "highpass";

export interface EqBand {
  /** Center / corner frequency in Hz. */
  freq: number;
  /** Quality factor. For shelves this shapes the transition slope. */
  q: number;
  /** Band gain in dB (used by peaking / lowshelf / highshelf; ignored by pass filters). */
  gainDb: number;
  type: BiquadFilterType;
}

export interface GainNodeSpec {
  kind: "gain";
  /** Gain in decibels (0 dB = unity). */
  db: number;
}

export interface EqNodeSpec {
  kind: "eq";
  bands: EqBand[];
}

export interface CompressorNodeSpec {
  kind: "compressor";
  /** Threshold in dBFS below which no reduction happens. */
  thresholdDb: number;
  /** Compression ratio, e.g. 4 = 4:1. */
  ratio: number;
  attackMs: number;
  releaseMs: number;
  /** Make-up gain applied after compression, in dB. */
  makeupDb: number;
}

export interface FadeNodeSpec {
  kind: "fade";
  inMs: number;
  outMs: number;
}

export interface PanNodeSpec {
  kind: "pan";
  /** -1 = hard left, 0 = center, +1 = hard right. */
  pos: number;
}

export interface LimiterNodeSpec {
  kind: "limiter";
  /** Hard output ceiling in dBFS (e.g. -0.3). */
  ceilingDb: number;
}

export interface DelayNodeSpec {
  kind: "delay";
  ms: number;
  /** Feedback amount 0..<1 (values >= 1 would self-oscillate; clamped). */
  feedback: number;
  /** Wet/dry mix 0..1. */
  mix: number;
}

export interface ReverbNodeSpec {
  kind: "reverb";
  /** 0..1 — scales the reverb tail length / density. */
  roomSize: number;
  /** Wet/dry mix 0..1. */
  mix: number;
}

/**
 * The room taken out: ffmpeg's FFT denoiser (`afftdn`). Not run here: this module is pure, and the headless
 * renderer (packages/applets/video/eval) owns ffmpeg. {@link renderChain} passes it through.
 */
export interface DenoiseNodeSpec {
  kind: "denoise";
  /** Noise reduction in dB (afftdn `nr`). */
  reductionDb: number;
  /** The noise floor in dBFS (afftdn `nf`). */
  floorDb: number;
}

/**
 * One gain that brings the whole signal to `targetLufs` integrated (EBU R128 / BS.1770), then peaks held under
 * `peakDb`. It needs the whole signal before its first sample, so only an offline renderer runs it (the headless
 * renderer, with ffmpeg's ebur128 and alimiter). {@link renderChain} passes it through.
 */
export interface LoudnessNodeSpec {
  kind: "loudness";
  targetLufs: number;
  peakDb: number;
}

/** Discriminated union of every processing node the editor supports. */
export type AudioNodeSpec =
  | GainNodeSpec
  | EqNodeSpec
  | CompressorNodeSpec
  | FadeNodeSpec
  | PanNodeSpec
  | LimiterNodeSpec
  | DelayNodeSpec
  | ReverbNodeSpec
  | DenoiseNodeSpec
  | LoudnessNodeSpec;

/** An ordered list of processing nodes; applied first→last. */
export type AudioChain = AudioNodeSpec[];

/** A single mixer channel with its own fader, pan, mute/solo and insert chain. */
export interface MixTrack {
  id: string;
  name: string;
  /** Channel fader gain in dB. */
  gainDb: number;
  /** Channel pan -1..1. */
  pan: number;
  mute: boolean;
  solo: boolean;
  /** Insert-effect chain applied to this channel before the fader/pan. */
  chain: AudioChain;
}

/** A full mix: sample rate, per-channel tracks, and a master-bus chain. */
export interface MixSpec {
  sampleRate: number;
  tracks: MixTrack[];
  /** Master-bus insert chain applied to the summed stereo mix. */
  master: AudioChain;
}

/** Interleaved-by-channel stereo buffer. */
export interface StereoBuffer {
  left: Float32Array;
  right: Float32Array;
}

// ============================================================================
// 2. UTILITIES
// ============================================================================

/** Convert decibels to a linear amplitude multiplier. dbToGain(0) === 1. */
export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/** Convert a linear amplitude multiplier to decibels. Floors at -Infinity for 0. */
export function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(gain, 1e-12));
}

/** Peak absolute sample value in a buffer (0..). */
export function peak(buf: Float32Array): number {
  let p = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > p) p = a;
  }
  return p;
}

/** Root-mean-square level of a buffer. */
export function rms(buf: Float32Array): number {
  if (buf.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

/**
 * Normalize in place so the peak hits `targetDb` dBFS (default -0.3). No-op on silence.
 * Returns the buffer for chaining.
 */
export function normalize(buf: Float32Array, targetDb = -0.3): Float32Array {
  const p = peak(buf);
  if (p <= 0) return buf;
  const target = dbToGain(targetDb);
  const g = target / p;
  for (let i = 0; i < buf.length; i++) buf[i] *= g;
  return buf;
}

// ============================================================================
// 3. PRIMITIVE SAMPLE PROCESSORS
// ============================================================================

/** Apply a constant gain (in dB) to a mono buffer, in place. Returns the buffer. */
export function applyGain(buf: Float32Array, db: number): Float32Array {
  const g = dbToGain(db);
  if (g === 1) return buf;
  for (let i = 0; i < buf.length; i++) buf[i] *= g;
  return buf;
}

/**
 * Pan a MONO buffer into a stereo pair using equal-power (constant-power) panning.
 * pos: -1 hard left … 0 center … +1 hard right.
 */
export function applyPan(buf: Float32Array, pos: number): StereoBuffer {
  const p = Math.max(-1, Math.min(1, pos));
  // Map -1..1 → 0..1, then use the sin/cos equal-power law so total power is constant.
  const angle = ((p + 1) / 2) * (Math.PI / 2);
  const gl = Math.cos(angle);
  const gr = Math.sin(angle);
  const left = new Float32Array(buf.length);
  const right = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) {
    left[i] = buf[i] * gl;
    right[i] = buf[i] * gr;
  }
  return { left, right };
}

/** Apply an equal-power pan to an existing stereo buffer, in place. */
export function applyStereoPan(st: StereoBuffer, pos: number): StereoBuffer {
  const p = Math.max(-1, Math.min(1, pos));
  const angle = ((p + 1) / 2) * (Math.PI / 2);
  const gl = Math.cos(angle) * Math.SQRT2; // *sqrt2 so center (45deg) is unity
  const gr = Math.sin(angle) * Math.SQRT2;
  for (let i = 0; i < st.left.length; i++) {
    st.left[i] *= gl;
    st.right[i] *= gr;
  }
  return st;
}

/**
 * Apply a linear fade-in over the first `inMs` and a fade-out over the last `outMs`,
 * in place. Returns the buffer.
 */
export function applyFade(
  buf: Float32Array,
  sampleRate: number,
  inMs: number,
  outMs: number,
): Float32Array {
  const n = buf.length;
  const inSamples = Math.min(n, Math.round((inMs / 1000) * sampleRate));
  const outSamples = Math.min(n, Math.round((outMs / 1000) * sampleRate));
  for (let i = 0; i < inSamples; i++) {
    buf[i] *= i / inSamples;
  }
  for (let i = 0; i < outSamples; i++) {
    // ramp from 1 down to 0 across the last outSamples
    buf[n - 1 - i] *= i / outSamples;
  }
  return buf;
}

// ============================================================================
// 4. BIQUAD FILTERS — RBJ Audio EQ Cookbook
// ============================================================================

/**
 * Transfer-function coefficients for a biquad, already normalized by a0.
 * Difference eqn (Direct Form I):
 *   y[n] = b0*x[n] + b1*x[n-1] + b2*x[n-2] - a1*y[n-1] - a2*y[n-2]
 */
export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Design a biquad from the RBJ Audio EQ Cookbook.
 *
 * Common intermediate terms (all cookbook filters):
 *   A     = 10^(gainDb/40)         (amplitude, used by peaking/shelf)
 *   w0    = 2*pi*freq/sampleRate
 *   cosw0 = cos(w0), sinw0 = sin(w0)
 *   alpha = sinw0 / (2*Q)
 *
 * Coefficients are returned normalized by a0.
 */
export function designBiquad(
  type: BiquadFilterType,
  freq: number,
  q: number,
  gainDb: number,
  sampleRate: number,
): BiquadCoeffs {
  const Q = Math.max(1e-4, q);
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const alpha = sinw0 / (2 * Q);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (type) {
    case "lowpass": {
      b0 = (1 - cosw0) / 2;
      b1 = 1 - cosw0;
      b2 = (1 - cosw0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    }
    case "highpass": {
      b0 = (1 + cosw0) / 2;
      b1 = -(1 + cosw0);
      b2 = (1 + cosw0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    }
    case "peaking": {
      b0 = 1 + alpha * A;
      b1 = -2 * cosw0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosw0;
      a2 = 1 - alpha / A;
      break;
    }
    case "lowshelf": {
      const sqrtA = Math.sqrt(A);
      const twoSqrtAalpha = 2 * sqrtA * alpha;
      b0 = A * (A + 1 - (A - 1) * cosw0 + twoSqrtAalpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosw0);
      b2 = A * (A + 1 - (A - 1) * cosw0 - twoSqrtAalpha);
      a0 = A + 1 + (A - 1) * cosw0 + twoSqrtAalpha;
      a1 = -2 * (A - 1 + (A + 1) * cosw0);
      a2 = A + 1 + (A - 1) * cosw0 - twoSqrtAalpha;
      break;
    }
    case "highshelf": {
      const sqrtA = Math.sqrt(A);
      const twoSqrtAalpha = 2 * sqrtA * alpha;
      b0 = A * (A + 1 + (A - 1) * cosw0 + twoSqrtAalpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosw0);
      b2 = A * (A + 1 + (A - 1) * cosw0 - twoSqrtAalpha);
      a0 = A + 1 - (A - 1) * cosw0 + twoSqrtAalpha;
      a1 = 2 * (A - 1 - (A + 1) * cosw0);
      a2 = A + 1 - (A - 1) * cosw0 - twoSqrtAalpha;
      break;
    }
  }

  // Normalize by a0.
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

/**
 * Process a mono buffer through a biquad, in place, using Direct Form I.
 * State (x1,x2,y1,y2) is local to this call — buffers are treated as whole segments.
 * Returns the buffer.
 */
export function processBiquad(buf: Float32Array, c: BiquadCoeffs): Float32Array {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < buf.length; i++) {
    const x0 = buf[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    buf[i] = y0;
  }
  return buf;
}

/**
 * Apply a multi-band EQ as a cascade of biquads, in place. Each band's filter is
 * designed and run in sequence (series topology, the standard for parametric EQ).
 */
export function applyEq(buf: Float32Array, bands: EqBand[], sampleRate: number): Float32Array {
  for (const band of bands) {
    const coeffs = designBiquad(band.type, band.freq, band.q, band.gainDb, sampleRate);
    processBiquad(buf, coeffs);
  }
  return buf;
}

// ============================================================================
// 5. DYNAMICS — feed-forward compressor, limiter
// ============================================================================

/**
 * Real feed-forward compressor with a peak envelope follower and separate
 * attack/release time constants, operating per sample, in place.
 *
 * Algorithm:
 *   1. Detect the input level (peak-tracking envelope with one-pole attack/release).
 *   2. Convert to dB, compute the desired reduction above the threshold from the ratio.
 *   3. Smooth the gain-reduction envelope with the same attack/release ballistics.
 *   4. Apply the linear gain, then make-up gain.
 *
 * This is a hard-knee design (no soft-knee interpolation) which is honest and predictable.
 */
export function compressor(
  buf: Float32Array,
  sampleRate: number,
  opts: {
    thresholdDb: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
    makeupDb: number;
  },
): Float32Array {
  const { thresholdDb, ratio, attackMs, releaseMs, makeupDb } = opts;
  const ratioSafe = Math.max(1, ratio);
  // One-pole time constants: coeff = exp(-1 / (timeSec * sampleRate)).
  const attackCoeff = Math.exp(-1 / (Math.max(1e-4, attackMs / 1000) * sampleRate));
  const releaseCoeff = Math.exp(-1 / (Math.max(1e-4, releaseMs / 1000) * sampleRate));
  const makeup = dbToGain(makeupDb);

  // Envelope of the smoothed gain reduction, in dB (>= 0).
  let grDb = 0;

  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const level = Math.abs(x);
    const levelDb = gainToDb(level);

    // Target gain reduction (dB) for this sample under a hard-knee ratio.
    let targetGrDb = 0;
    if (levelDb > thresholdDb) {
      const over = levelDb - thresholdDb;
      // Output over-threshold = over/ratio; reduction = over - over/ratio.
      targetGrDb = over - over / ratioSafe;
    }

    // Attack when reduction must increase, release when it must relax.
    const coeff = targetGrDb > grDb ? attackCoeff : releaseCoeff;
    grDb = coeff * grDb + (1 - coeff) * targetGrDb;

    const gain = dbToGain(-grDb) * makeup;
    buf[i] = x * gain;
  }

  return buf;
}

/**
 * Brick-wall hard limiter: clamp every sample to +/- the linear ceiling. This is a
 * simple clipper-style ceiling (no look-ahead), suitable as a safety catch on the
 * master bus. Returns the buffer, processed in place.
 */
export function limiter(buf: Float32Array, ceilingDb: number): Float32Array {
  const ceil = dbToGain(ceilingDb);
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] > ceil) buf[i] = ceil;
    else if (buf[i] < -ceil) buf[i] = -ceil;
  }
  return buf;
}

// ============================================================================
// 6. TIME-BASED EFFECTS — feedback delay, reduced Schroeder reverb
// ============================================================================

/**
 * Feedback delay line with wet/dry mix, in place.
 *   y[n] = dry*x[n] + wet*d[n], where d[n] = x[n-D] + feedback*d[n-D]
 * `feedback` is clamped below 1 to stay stable. Returns the buffer.
 */
export function applyDelay(
  buf: Float32Array,
  sampleRate: number,
  opts: { ms: number; feedback: number; mix: number },
): Float32Array {
  const delaySamples = Math.max(1, Math.round((opts.ms / 1000) * sampleRate));
  const fb = Math.max(0, Math.min(0.99, opts.feedback));
  const mix = Math.max(0, Math.min(1, opts.mix));
  const dry = 1 - mix;
  const line = new Float32Array(delaySamples); // circular buffer
  let w = 0;
  for (let i = 0; i < buf.length; i++) {
    const delayed = line[w];
    const x = buf[i];
    // Store input plus feedback of the delayed signal.
    line[w] = x + delayed * fb;
    buf[i] = dry * x + mix * delayed;
    w++;
    if (w >= delaySamples) w = 0;
  }
  return buf;
}

/**
 * REDUCED-FIDELITY reverb. This is an honest, small Schroeder-style reverb:
 * 4 parallel feedback comb filters summed, then run through 2 series allpass
 * filters, mixed with the dry signal. It is NOT a convolution/impulse-response
 * reverb and will not match a real hall — it is a lightweight algorithmic
 * approximation adequate for preview and quick sweetening. `roomSize` scales the
 * comb delay lengths and feedback; `mix` is the wet/dry blend.
 *
 * Comb/allpass delay lengths are the classic Freeverb-derived primes, scaled by
 * sampleRate/44100 so the character is roughly rate-independent.
 */
export function applyReverb(
  buf: Float32Array,
  sampleRate: number,
  opts: { roomSize: number; mix: number },
): Float32Array {
  const room = Math.max(0, Math.min(1, opts.roomSize));
  const mix = Math.max(0, Math.min(1, opts.mix));
  const dry = 1 - mix;
  const scale = sampleRate / 44100;

  // Feedback grows with room size (0.7..0.98), damping fixed for simplicity.
  const feedback = 0.7 + 0.28 * room;
  const combTuning = [1116, 1188, 1277, 1356];
  const allpassTuning = [556, 441];
  const allpassFb = 0.5;

  // Scale delay lengths by room size a touch so bigger rooms = longer combs.
  const roomLenScale = 0.5 + 0.5 * room;

  const combs = combTuning.map((t) => ({
    line: new Float32Array(Math.max(1, Math.round(t * scale * roomLenScale))),
    idx: 0,
  }));
  const allpasses = allpassTuning.map((t) => ({
    line: new Float32Array(Math.max(1, Math.round(t * scale))),
    idx: 0,
  }));

  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) {
    const input = buf[i];
    let wet = 0;
    // Parallel comb filters.
    for (const c of combs) {
      const y = c.line[c.idx];
      c.line[c.idx] = input + y * feedback;
      c.idx++;
      if (c.idx >= c.line.length) c.idx = 0;
      wet += y;
    }
    wet /= combs.length;
    // Series allpass filters.
    for (const a of allpasses) {
      const bufOut = a.line[a.idx];
      const y = -wet + bufOut;
      a.line[a.idx] = wet + bufOut * allpassFb;
      a.idx++;
      if (a.idx >= a.line.length) a.idx = 0;
      wet = y;
    }
    out[i] = wet;
  }

  for (let i = 0; i < buf.length; i++) {
    buf[i] = dry * buf[i] + mix * out[i];
  }
  return buf;
}

// ============================================================================
// 7. CHAIN + MIXDOWN
// ============================================================================

/**
 * Apply a whole AudioChain to a MONO buffer, in place, in node order.
 *
 * Note: pan is a mono→stereo operation, so within a mono chain a `pan` node is a
 * no-op here (panning happens at mixdown time from the track's `pan`). Everything
 * else (gain, eq, compressor, fade, limiter, delay, reverb) is applied in order.
 * Returns the buffer.
 */
export function renderChain(
  buf: Float32Array,
  chain: AudioChain,
  sampleRate: number,
): Float32Array {
  for (const node of chain) {
    switch (node.kind) {
      case "gain":
        applyGain(buf, node.db);
        break;
      case "eq":
        applyEq(buf, node.bands, sampleRate);
        break;
      case "compressor":
        compressor(buf, sampleRate, {
          thresholdDb: node.thresholdDb,
          ratio: node.ratio,
          attackMs: node.attackMs,
          releaseMs: node.releaseMs,
          makeupDb: node.makeupDb,
        });
        break;
      case "fade":
        applyFade(buf, sampleRate, node.inMs, node.outMs);
        break;
      case "pan":
        // Mono chain: panning is deferred to mixdown. No-op on a mono buffer.
        break;
      case "limiter":
        limiter(buf, node.ceilingDb);
        break;
      case "delay":
        applyDelay(buf, sampleRate, { ms: node.ms, feedback: node.feedback, mix: node.mix });
        break;
      case "reverb":
        applyReverb(buf, sampleRate, { roomSize: node.roomSize, mix: node.mix });
        break;
      case "denoise":
      case "loudness":
        // Offline ops with ffmpeg engines: the headless renderer runs them (see their specs).
        break;
    }
  }
  return buf;
}

/**
 * Apply a whole AudioChain to a STEREO buffer, in place, per channel. Used for the
 * master bus. `pan` on a stereo buffer applies a stereo balance. Returns the buffer.
 */
export function renderChainStereo(
  st: StereoBuffer,
  chain: AudioChain,
  sampleRate: number,
): StereoBuffer {
  for (const node of chain) {
    switch (node.kind) {
      case "pan":
        applyStereoPan(st, node.pos);
        break;
      default:
        // Every other node is a per-channel mono operation; run it on both channels.
        renderChain(st.left, [node], sampleRate);
        renderChain(st.right, [node], sampleRate);
        break;
    }
  }
  return st;
}

/**
 * Mix down per-track mono input buffers into a single stereo buffer.
 *
 * For each track: apply its insert chain, its fader gain, then equal-power pan into
 * stereo; sum all tracks; then apply the master chain to the stereo bus.
 *
 * Solo/mute rules: if ANY track is soloed, only soloed (and non-muted) tracks are
 * audible; otherwise all non-muted tracks are audible.
 *
 * `trackBuffers` maps MixTrack.id → that track's decoded mono samples. Sourcing and
 * decoding audio is the caller's job. Tracks with no buffer are treated as silent.
 * All input buffers are assumed to share `spec.sampleRate`; the output length is the
 * longest input.
 */
export function mixdown(trackBuffers: Record<string, Float32Array>, spec: MixSpec): StereoBuffer {
  const sr = spec.sampleRate;
  const anySolo = spec.tracks.some((t) => t.solo);

  // Output length = longest contributing track.
  let maxLen = 0;
  for (const t of spec.tracks) {
    const b = trackBuffers[t.id];
    if (b && b.length > maxLen) maxLen = b.length;
  }

  const outL = new Float32Array(maxLen);
  const outR = new Float32Array(maxLen);

  for (const track of spec.tracks) {
    const audible = anySolo ? track.solo && !track.mute : !track.mute;
    if (!audible) continue;
    const src = trackBuffers[track.id];
    if (!src || src.length === 0) continue;

    // Copy so we don't mutate the caller's source buffer.
    const work = new Float32Array(src);
    // Insert chain, then channel fader.
    renderChain(work, track.chain, sr);
    applyGain(work, track.gainDb);
    // Equal-power pan into stereo and sum.
    const st = applyPan(work, track.pan);
    for (let i = 0; i < work.length; i++) {
      outL[i] += st.left[i];
      outR[i] += st.right[i];
    }
  }

  const bus: StereoBuffer = { left: outL, right: outR };
  renderChainStereo(bus, spec.master, sr);
  return bus;
}

// ============================================================================
// 8. FACTORY HELPERS (sane defaults for building specs from the UI)
// ============================================================================

/** Build an empty mixer track with unity gain, centered, no inserts. */
export function makeMixTrack(id: string, name: string): MixTrack {
  return { id, name, gainDb: 0, pan: 0, mute: false, solo: false, chain: [] };
}

/** Build an empty mix spec at the given sample rate. */
export function makeMixSpec(sampleRate = 48000): MixSpec {
  return { sampleRate, tracks: [], master: [] };
}
