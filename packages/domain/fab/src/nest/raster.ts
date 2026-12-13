/**
 * RASTER ENGRAVING — a bitmap burned line by line, and the same machine cutting depth instead of tone.
 *
 * `./emit` makes the laser trace outlines. This makes it fill areas, which is the other half of what a
 * laser is for and the half the app was missing: "engrave" and "emboss" were words with nothing behind
 * them. The output is the SAME G-code dialect `./emit` emits — `G21`/`G90`, rapid, `M3 S<power>` to arm,
 * `G1 … F<feed>` to burn, `M5` to disarm, `M2` to end — because a second dialect for the same machines
 * is two things to keep in step and only one of them ever gets tested.
 *
 * Two deliberate departures from the vector emitter, both because a raster is one continuous operation
 * rather than a sequence of discrete cuts:
 *
 *   - **Z is set once.** `./emit` lifts to `safeZMm` between loops because each loop is a separate cut
 *     that may need the head moved clear. A raster runs at focus height for its whole duration; lifting
 *     between scan lines would be tens of thousands of Z moves that do nothing.
 *   - **`F` is modal.** `./emit` repeats `F<feed>` on every `G1`, which is free at a few hundred moves.
 *     A raster is 10^5–10^6 moves and F is modal in every dialect that matters, so it is written once per
 *     scan line. Nothing on the machine reads it differently; the file is a third the size.
 *
 * ## The darkness convention, stated once
 *
 * **0 is black and burns hardest; 255 is white and is not burned at all.** That is the byte order every
 * image decoder hands you for an 8-bit luminance channel, so it is the one that does not require the
 * caller to remember an inversion. Power is linear in DARKNESS between {@link ScanParams.minPowerPct}
 * and {@link ScanParams.maxPowerPct}:
 *
 *     power% = min + (max − min) · (255 − gray) / 255
 *
 * `minPowerPct` is not "the power of a light pixel", it is the LASING THRESHOLD — the power below which
 * the tube marks nothing at all. Mapping white to 0% and letting the linear ramp pass through the dead
 * zone is what produces an engraving whose highlights are all identically blank; anchoring the ramp at
 * the threshold is what gives it a usable tonal range. Pixels at or above {@link ScanParams.blankThreshold}
 * are excluded from the ramp entirely and get no beam.
 *
 * ## Dither: tone as dot density instead of power
 *
 * Power modulation only works on a material whose mark darkens smoothly with energy. Many do not: anodised
 * aluminium, slate, coated tiles and most painted stock mark fully or not at all, and a photograph burned
 * on them as a power ramp comes out as a blotch. {@link ScanParams.dither} turns the image into on/off dots
 * first, so the tone is carried by how many pixels burn rather than by how hard. A dithered pixel burns at
 * {@link ScanParams.maxPowerPct} or not at all. Each image pixel is one dot, so the image must already be at
 * the scan resolution (one pixel per line interval) before it is dithered.
 *
 *   - `"ordered"`: each pixel is compared with an 8×8 Bayer threshold matrix tiled over the image. It is
 *     local (a pixel's dot depends on no other pixel), so a flat grey gives the same regular cross-hatch
 *     everywhere and its density is exactly the grey's darkness, in steps of 1/64.
 *   - `"floyd-steinberg"`: each pixel is set to black or white by a 50% threshold, and the error is passed
 *     on to the neighbours not yet visited (7/16 right; 3/16, 5/16, 1/16 to the row below). It keeps more
 *     detail in a photograph and has no regular pattern, but the dots cluster less evenly.
 *
 * ## Why emboss is passes and not power
 *
 * Engraving modulates TONE: energy in, darkness out, one pass, and the depth is whatever that energy
 * happened to remove. Relief needs DEPTH to be the controlled variable, and a single pass cannot deliver
 * it, because ablation depth saturates — past roughly the material's per-pass limit, more power widens
 * the kerf and chars the walls instead of going deeper. Asking one pass for a 2 mm relief gets a burnt
 * 0.3 mm one.
 *
 * So {@link embossGcode} removes LAYERS. The height map is read as depth (same convention: darker =
 * deeper, which is also what a white-is-high height map already means), the total depth is divided into
 * layers of {@link EmbossParams.depthPerPassMm}, and on pass *k* a pixel is burned only if its target
 * depth still exceeds `k · depthPerPass`. Each pass is a full raster over a progressively smaller island
 * of the image, and the stack of them is the relief.
 *
 * The refinement that makes it look like a relief rather than a staircase: on the pass where a pixel has
 * LESS than a full layer left to remove, its power is scaled by the fraction remaining. Without that,
 * every depth quantises to a multiple of the layer height and a smooth gradient comes out as visible
 * terraces. With it, the last layer of each pixel is a partial burn and the terraces blend.
 *
 * ## The scan strategy, and why each part of it is there
 *
 * See {@link planScan}. In short: bidirectional (a unidirectional raster spends half its time returning
 * with the beam off), blank runs skipped as rapids rather than traced at zero power (the single largest
 * saving on typical artwork, and it also stops the beam idling over blank stock), runs merged when the
 * gap between them is too short to be worth stopping for, and every burn preceded and followed by an
 * overscan margin outside the image so the head is at speed before the beam turns on.
 */

// ─── Bounds ─────────────────────────────────────────────────────────────────────────────────────────
//
// Envelopes, not preferences. Each one is a number below or above which the request describes something
// other than an engraving, and returning G-code for it would be answering a question nobody asked.

/** Below this the scan lines are more than a millimetre apart: that is hatching, not an engraving. */
export const MIN_DPI = 25;
/** Above this the line interval is under 10 µm. No laser's spot is that small; it is the same burn twice. */
export const MAX_DPI = 2540;
/** A raster this large is a memory accident, not a job — 8000×8000 is already a 20-minute burn. */
export const MAX_PIXELS = 64_000_000;
/** More layers than this is an unattended overnight burn on a machine with an open flame in it. */
export const MAX_EMBOSS_PASSES = 64;
/**
 * The default refusal: a program longer than a day. Overridable — some jobs really are that long — but
 * it must be overridden ON PURPOSE, because the usual cause is a DPI two decimal places off.
 */
export const DEFAULT_MAX_SECONDS = 24 * 3600;
/**
 * Typical CO2/diode spot diameter, mm — the FALLBACK when the caller does not name the real one.
 *
 * Used only to warn: a line interval far below the spot just burns the same material twice, costing
 * time and adding heat without adding resolution, and one far above it leaves unburned ridges. Both
 * warnings are about a specific machine, so `ScanParams.spotMm` overrides this whenever it is known —
 * `LaserMachine.spotMm` in `./materials` carries it, and warning a 0.08 mm diode about a 0.2 mm spot
 * would be a warning about somebody else's machine.
 */
export const TYPICAL_SPOT_MM = 0.2;

/** How tone becomes dots. See the header's dither section. */
export type Dither = "none" | "ordered" | "floyd-steinberg";
export const DITHERS: readonly Dither[] = ["none", "ordered", "floyd-steinberg"];

// ─── Inputs ─────────────────────────────────────────────────────────────────────────────────────────

/** A grayscale bitmap. Row-major, row 0 is the TOP — the order every image decoder produces. */
export interface GrayImage {
  widthPx: number;
  heightPx: number;
  /** One byte per pixel, `widthPx * heightPx` of them. 0 = black = burn hardest, 255 = white. */
  gray: Uint8Array;
}

/** Where the image sits on the bed and how big it is there. */
export interface RasterGeometry {
  /**
   * Dots per inch. Sets the physical size when {@link widthMm}/{@link heightMm} are absent, and is what
   * `lineIntervalMm` (the Y step between scan lines) is 25.4/dpi of.
   */
  dpi: number;
  /** Override the physical width, mm. The pixel pitch becomes `widthMm / widthPx`. */
  widthMm?: number;
  /** Override the physical height, mm. The LINE INTERVAL becomes `heightMm / heightPx`. */
  heightMm?: number;
  /** Bed coordinate of the image's LOWER-LEFT corner — the sheet origin `./emit` uses. Default 0,0. */
  originXMm?: number;
  originYMm?: number;
}

export interface ScanParams extends RasterGeometry {
  /** Lasing threshold, % — the power a barely-marking pixel gets. See the darkness convention above. */
  minPowerPct: number;
  /** Power a fully black pixel gets, %. */
  maxPowerPct: number;
  /** Feedrate while engraving, mm/min. */
  engraveFeedMmMin: number;
  /** Rapid rate, mm/min — used for the blank-run skips and the time estimate, never emitted as an F. */
  travelMmMin: number;
  /** Rapid clearance height, mm, as `./emit` means it. Default 5. */
  safeZMm?: number;
  /**
   * The machine's focused spot diameter, mm. Only used to decide whether the line interval makes sense
   * — see {@link TYPICAL_SPOT_MM}, which is what stands in when this is absent.
   */
  spotMm?: number;
  /** Repeat the whole raster this many times (deeper engraving). Default 1. */
  passes?: number;
  /**
   * Extra travel outside the image on each end of a burn, mm, so the head is at speed before the beam
   * arms. Defaults to the acceleration distance when {@link accelMmS2} is known, else 2.5 mm.
   */
  overscanMm?: number;
  /** Alternate scan direction per line. Default true. See {@link planScan}. */
  bidirectional?: boolean;
  /** Start the first line right-to-left. Used by {@link embossGcode} to alternate between passes. */
  startReversed?: boolean;
  /** A pixel at or above this gray value gets no beam. Default 255 — only pure white is skipped. */
  blankThreshold?: number;
  /** Treat white as the burn value instead of black. For a height map authored dark-is-high. */
  invert?: boolean;
  /**
   * Turn tone into on/off dots before the scan. Default `"none"`: tone is power. See the header's dither
   * section. Engrave only: a relief is cut to depth, and dots would cut a field of pits.
   */
  dither?: Dither;
  /**
   * Machine acceleration, mm/s². Optional, and it changes the estimate a lot: at 0.1 mm line spacing a
   * head spends most of every line accelerating, so the constant-velocity number is a fantasy. Also what
   * lets the overscan be checked rather than guessed.
   */
  accelMmS2?: number;
  /**
   * Gap below which two burn runs on one line are joined rather than skipped between, mm. Stopping costs
   * two decelerations and two overscans; below that break-even it is cheaper to traverse the gap at feed
   * with the beam off. Defaults to `2 × overscan`, which is exactly that break-even.
   */
  minSkipGapMm?: number;
  /** Refuse to emit a program longer than this, seconds. Default {@link DEFAULT_MAX_SECONDS}; `null` disables. */
  maxSeconds?: number | null;
}

export interface EmbossParams extends ScanParams {
  /** Depth a fully black pixel is cut to, mm. */
  maxDepthMm: number;
  /**
   * Material removed per pass at {@link ScanParams.maxPowerPct}, mm. This is a MATERIAL + BEAM property,
   * not a preference — it is the number to measure on a test coupon, and it is what decides the pass
   * count. Typical: ~0.1 mm/pass in hardwood, ~0.3 mm in cast acrylic on a 40 W CO2 tube.
   */
  depthPerPassMm: number;
}

// ─── The plan ───────────────────────────────────────────────────────────────────────────────────────

/** One constant-power stretch of one scan line, in bed millimetres. `s` of 0 means the beam is off. */
export interface ScanSegment {
  /** Where this stretch begins — may be greater than {@link x1} on a right-to-left line. */
  x0: number;
  x1: number;
  /** Integer power %, as the S word carries it. */
  s: number;
}

/** A contiguous burn, overscan included at both ends. Separated from its neighbours by a rapid. */
export interface ScanRun {
  segments: ScanSegment[];
}

export interface ScanLine {
  /** Image row, 0 at the top. */
  row: number;
  /** Bed Y of the row's CENTRE, mm. */
  yMm: number;
  /** True when this line is traversed right-to-left. */
  reversed: boolean;
  runs: ScanRun[];
}

export interface ProgramEstimate {
  /** Distance travelled with the beam actually marking, mm. The number the material sees. */
  beamOnMm: number;
  /** Distance travelled at feed with the beam off — overscan and joined gaps. Costs time, not material. */
  feedOffMm: number;
  /** Distance travelled as `G0`, mm. */
  rapidMm: number;
  /**
   * Wall-clock seconds. Without {@link ScanParams.accelMmS2} this is `distance / rate` and therefore a
   * LOWER BOUND — a real head never reaches feed on a 10 mm line. With it, each move is integrated as a
   * trapezoid (or a triangle, when the move is too short to reach the target rate), which is close.
   */
  seconds: number;
}

export interface RasterPlan {
  lines: ScanLine[];
  /** Physical size of the image on the bed, mm. */
  widthMm: number;
  heightMm: number;
  /** Y step between scan lines, mm — `25.4 / dpi` unless the height was overridden. */
  lineIntervalMm: number;
  /** X extent of the pixel grid, mm. */
  pixelPitchMm: number;
  overscanMm: number;
  /** Bed extents the program will actually reach, overscan included. A caller checks these against the bed. */
  minXMm: number;
  maxXMm: number;
  minYMm: number;
  maxYMm: number;
  estimate: ProgramEstimate;
  /** Things an operator would want said out loud. Not decoration — see the spot-size and blank notes. */
  warnings: string[];
}

// ─── Validation ─────────────────────────────────────────────────────────────────────────────────────
//
// Total and throwing, the way `./doc`'s parser is total and throwing, and for the same reason: a raster
// that silently defaulted a bad DPI to something plausible burns a picture at the wrong size onto stock
// that is now scrap. A crash costs nothing.

function fail(what: string): never {
  throw new Error(`raster: ${what}`);
}

function positive(v: unknown, name: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${name} must be a finite number`);
  if (v <= 0) fail(`${name} must be greater than 0 (got ${v})`);
  return v;
}

function validateImage(image: GrayImage): void {
  if (!Number.isInteger(image.widthPx) || image.widthPx < 1)
    fail("widthPx must be a positive integer");
  if (!Number.isInteger(image.heightPx) || image.heightPx < 1) {
    fail("heightPx must be a positive integer");
  }
  const want = image.widthPx * image.heightPx;
  if (want > MAX_PIXELS) fail(`${want} pixels exceeds the ${MAX_PIXELS} limit`);
  // A short buffer would read `undefined` off the end and quietly engrave the tail of the image as
  // pure black — the most expensive possible way to discover a stride bug.
  if (image.gray.length !== want) {
    fail(
      `gray has ${image.gray.length} bytes but ${image.widthPx}×${image.heightPx} needs ${want}`,
    );
  }
}

function validateScan(p: ScanParams): void {
  const dpi = positive(p.dpi, "dpi");
  if (dpi < MIN_DPI || dpi > MAX_DPI) {
    fail(`dpi ${dpi} is outside the ${MIN_DPI}–${MAX_DPI} envelope`);
  }
  if (typeof p.minPowerPct !== "number" || p.minPowerPct < 0 || p.minPowerPct > 100) {
    fail("minPowerPct must be between 0 and 100");
  }
  if (typeof p.maxPowerPct !== "number" || p.maxPowerPct < 0 || p.maxPowerPct > 100) {
    fail("maxPowerPct must be between 0 and 100");
  }
  if (p.minPowerPct > p.maxPowerPct) {
    fail(`minPowerPct ${p.minPowerPct} exceeds maxPowerPct ${p.maxPowerPct}`);
  }
  positive(p.engraveFeedMmMin, "engraveFeedMmMin");
  positive(p.travelMmMin, "travelMmMin");
  if (p.widthMm !== undefined) positive(p.widthMm, "widthMm");
  if (p.heightMm !== undefined) positive(p.heightMm, "heightMm");
  if (p.accelMmS2 !== undefined) positive(p.accelMmS2, "accelMmS2");
  if (p.overscanMm !== undefined && (!Number.isFinite(p.overscanMm) || p.overscanMm < 0)) {
    fail("overscanMm must be zero or more");
  }
  if (p.passes !== undefined && (!Number.isInteger(p.passes) || p.passes < 1)) {
    fail("passes must be a positive integer");
  }
  const bt = p.blankThreshold ?? 255;
  if (!Number.isFinite(bt) || bt < 1 || bt > 255) fail("blankThreshold must be between 1 and 255");
  if (p.dither !== undefined && !DITHERS.includes(p.dither)) {
    fail(`dither must be one of ${DITHERS.join(", ")} (got ${String(p.dither)})`);
  }
}

function validateEmboss(p: EmbossParams): number {
  positive(p.maxDepthMm, "maxDepthMm");
  positive(p.depthPerPassMm, "depthPerPassMm");
  if ((p.dither ?? "none") !== "none") {
    fail("dither is for an engrave: a relief is cut to depth, and dots would cut a field of pits");
  }
  return Math.ceil(p.maxDepthMm / p.depthPerPassMm);
}

// ─── Dither ─────────────────────────────────────────────────────────────────────────────────────────

/** The 8×8 Bayer index matrix, built by its recurrence M(2n) = [[4M, 4M+2], [4M+3, 4M+1]] from M(1) = [0]. */
function bayer8(): Uint8Array {
  let size = 1;
  let m = [0];
  while (size < 8) {
    const next = new Array<number>(4 * size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = 4 * m[y * size + x]!;
        const n = 2 * size;
        next[y * n + x] = v;
        next[y * n + x + size] = v + 2;
        next[(y + size) * n + x] = v + 3;
        next[(y + size) * n + x + size] = v + 1;
      }
    }
    m = next;
    size *= 2;
  }
  return Uint8Array.from(m);
}

const BAYER8 = bayer8();

/**
 * Tone bytes (0 = black) to dots: every output byte is 0 (burn) or 255 (no beam). Row-major, row 0 at the
 * top, like {@link GrayImage}. `"none"` returns the input unchanged.
 */
export function ditherTone(
  tone: Uint8Array,
  widthPx: number,
  heightPx: number,
  method: Dither,
): Uint8Array {
  if (method === "none") return tone;
  const out = new Uint8Array(tone.length);
  if (method === "ordered") {
    for (let y = 0; y < heightPx; y++) {
      for (let x = 0; x < widthPx; x++) {
        const i = y * widthPx + x;
        // Threshold at the centre of the cell's 1/64 band, so a grey g burns exactly the cells whose
        // threshold is above it: density = (number of thresholds > g) / 64.
        const threshold = (BAYER8[(y % 8) * 8 + (x % 8)]! + 0.5) * 4;
        out[i] = tone[i]! < threshold ? 0 : 255;
      }
    }
    return out;
  }
  // Floyd–Steinberg. Two rows of carried error are enough: the error only ever moves right or one row down.
  let here = new Float32Array(widthPx + 2);
  let below = new Float32Array(widthPx + 2);
  for (let y = 0; y < heightPx; y++) {
    for (let x = 0; x < widthPx; x++) {
      const i = y * widthPx + x;
      const v = tone[i]! + here[x + 1]!;
      const dot = v < 128 ? 0 : 255;
      out[i] = dot;
      const err = v - dot;
      here[x + 2] = here[x + 2]! + (err * 7) / 16;
      below[x] = below[x]! + (err * 3) / 16;
      below[x + 1] = below[x + 1]! + (err * 5) / 16;
      below[x + 2] = below[x + 2]! + err / 16;
    }
    [here, below] = [below, here];
    below.fill(0);
  }
  return out;
}

// ─── The power field ────────────────────────────────────────────────────────────────────────────────
//
// Both features reduce to ONE array of per-pixel power percentages with 0 meaning "no beam here", so
// every optimization in the scanner is shared rather than written twice and drifting.

/** Gray byte → power %, or 0 for a pixel the beam skips. The convention in the header, as code. */
function powerFor(gray: number, p: ScanParams): number {
  const v = p.invert ? 255 - gray : gray;
  if (v >= (p.blankThreshold ?? 255)) return 0;
  const darkness = (255 - v) / 255;
  return p.minPowerPct + (p.maxPowerPct - p.minPowerPct) * darkness;
}

/** The engrave field: one power per pixel, straight off the darkness ramp. */
export function engravePowerField(image: GrayImage, p: ScanParams): Float32Array {
  const out = new Float32Array(image.gray.length);
  const dither = p.dither ?? "none";
  if (dither === "none") {
    for (let i = 0; i < image.gray.length; i++) out[i] = powerFor(image.gray[i]!, p);
    return out;
  }
  // A dot burns at full power or not at all; the tone is in the dot density, so no ramp and no threshold.
  const tone = p.invert ? image.gray.map((g) => 255 - g) : image.gray;
  const dots = ditherTone(tone, image.widthPx, image.heightPx, dither);
  for (let i = 0; i < dots.length; i++) out[i] = dots[i] === 0 ? p.maxPowerPct : 0;
  return out;
}

/**
 * The field for ONE emboss pass — the layer-removal rule from the header.
 *
 * A pixel is in this pass only if material is still owed at this depth. When less than a full layer is
 * owed, the power is scaled by the fraction remaining, which is what stops a gradient terracing into
 * visible steps at every multiple of the layer height.
 */
export function embossPowerField(image: GrayImage, p: EmbossParams, pass: number): Float32Array {
  const out = new Float32Array(image.gray.length);
  const alreadyCut = pass * p.depthPerPassMm;
  for (let i = 0; i < image.gray.length; i++) {
    const v = p.invert ? 255 - image.gray[i]! : image.gray[i]!;
    if (v >= (p.blankThreshold ?? 255)) continue;
    const depth = ((255 - v) / 255) * p.maxDepthMm;
    const remaining = depth - alreadyCut;
    if (remaining <= 0) continue;
    const fraction = Math.min(1, remaining / p.depthPerPassMm);
    out[i] = p.minPowerPct + (p.maxPowerPct - p.minPowerPct) * fraction;
  }
  return out;
}

// ─── Scanning ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Turn a power field into scan lines. This is where every claim about a good raster is cashed:
 *
 * **Bidirectional.** Line *n* runs left-to-right, line *n+1* right-to-left. A unidirectional raster has
 * to return to the left margin with the beam off before every line, so it spends very close to half its
 * moving time producing nothing. The cost is that any lag between the controller's S word and the tube's
 * actual output shifts the image one way on even lines and the other way on odd ones — visible as a
 * comb on vertical edges. That is a machine calibration (a scan-offset value), not a reason to give up
 * half the throughput, so this defaults on and {@link ScanParams.bidirectional} turns it off.
 *
 * **Blank runs are rapids.** Most of a typical engraving is background. A line that traced its blanks as
 * `G1 S0` would move at engrave feed — often 20× slower than a rapid — through the majority of the job,
 * and would hold a nominally-off beam over bare stock long enough for the leakage to show as a haze.
 * Blank stretches become `G0`, which is usually the single biggest time saving in the whole file.
 *
 * **…except short ones.** Breaking a line costs a deceleration, a rapid, an acceleration and two
 * overscans. Below that break-even the skip is slower than the thing it replaced, so runs closer than
 * {@link ScanParams.minSkipGapMm} are joined and the gap between them is traversed at feed with S0. The
 * default is `2 × overscan`, which is that break-even written down.
 *
 * **Overscan.** The head cannot be at feed the instant it starts moving. If the beam arms at the image
 * edge, the first millimetres are burned by a head still accelerating — more dwell per unit length, so
 * the edge comes out darker and deeper than the middle, on both ends of every line. The fix is to begin
 * the move OUTSIDE the image with the beam off and only arm it once the head is up to speed. Given
 * {@link ScanParams.accelMmS2}, the distance needed is `v²/2a` and this warns when the configured
 * overscan is short of it.
 *
 * **Line interval.** The Y step is `25.4 / dpi` (or `heightMm / heightPx`). It should be at or a little
 * under the beam's spot diameter: much larger and the lines do not overlap, leaving unburned ridges
 * between them; much smaller and each pass of the beam is mostly re-burning material the previous line
 * already removed, which costs time and adds heat but no detail.
 */
export function planScan(
  field: Float32Array,
  image: Pick<GrayImage, "widthPx" | "heightPx">,
  p: ScanParams,
): RasterPlan {
  const warnings: string[] = [];
  const widthMm = p.widthMm ?? (image.widthPx * 25.4) / p.dpi;
  const heightMm = p.heightMm ?? (image.heightPx * 25.4) / p.dpi;
  const pixelPitchMm = widthMm / image.widthPx;
  const lineIntervalMm = heightMm / image.heightPx;
  const originX = p.originXMm ?? 0;
  const originY = p.originYMm ?? 0;

  // Feed in mm/s, which is what every acceleration relation is written in.
  const v = p.engraveFeedMmMin / 60;
  const accelDistanceMm = p.accelMmS2 === undefined ? undefined : (v * v) / (2 * p.accelMmS2);
  const overscanMm = p.overscanMm ?? accelDistanceMm ?? 2.5;
  if (accelDistanceMm !== undefined && overscanMm < accelDistanceMm - 1e-9) {
    warnings.push(
      `overscan is ${overscanMm.toFixed(2)} mm but reaching ${p.engraveFeedMmMin} mm/min at ` +
        `${p.accelMmS2} mm/s² needs ${accelDistanceMm.toFixed(2)} mm — the beam will arm while the head ` +
        `is still accelerating and both edges of every line will burn darker and deeper than the middle.`,
    );
  }
  // The machine's own spot when it is known; the typical one only stands in. Warning a 0.08 mm diode
  // against a 0.2 mm figure would be a warning about a machine the caller does not have.
  const spotMm = p.spotMm ?? TYPICAL_SPOT_MM;
  const spotLabel =
    p.spotMm === undefined ? `a typical ${spotMm} mm spot` : `this machine's ${spotMm} mm spot`;
  if (lineIntervalMm > spotMm * 1.5) {
    warnings.push(
      `line interval is ${lineIntervalMm.toFixed(3)} mm against ${spotLabel} — ` +
        `the lines will not overlap and unburned ridges will be left between them. Raise the DPI.`,
    );
  } else if (lineIntervalMm < spotMm / 3) {
    warnings.push(
      `line interval is ${lineIntervalMm.toFixed(3)} mm, far below ${spotLabel} — ` +
        `each line mostly re-burns what the last one removed. That is time and heat, not resolution.`,
    );
  }

  const minSkipGapMm = p.minSkipGapMm ?? 2 * overscanMm;
  const bidirectional = p.bidirectional ?? true;
  const startReversed = p.startReversed ?? false;

  let blanks = 0;
  const lines: ScanLine[] = [];
  for (let row = 0; row < image.heightPx; row++) {
    // Row 0 is the top of the image; the bed's Y origin is its lower-left corner, exactly as `./emit`
    // and `./svg` mean it. The beam is aimed at the row's CENTRE, not its edge.
    const yMm = originY + heightMm - (row + 0.5) * lineIntervalMm;
    const reversed = bidirectional ? (row + (startReversed ? 1 : 0)) % 2 === 1 : startReversed;
    const base = row * image.widthPx;

    // Maximal stretches of burning pixels, then joined where the gap is not worth stopping for.
    const raw: [number, number][] = [];
    let c = 0;
    while (c < image.widthPx) {
      if (field[base + c]! > 0) {
        const start = c;
        while (c < image.widthPx && field[base + c]! > 0) c++;
        raw.push([start, c - 1]);
      } else {
        blanks++;
        c++;
      }
    }
    const joined: [number, number][] = [];
    for (const run of raw) {
      const last = joined[joined.length - 1];
      if (last && (run[0] - last[1] - 1) * pixelPitchMm < minSkipGapMm) last[1] = run[1];
      else joined.push([run[0], run[1]]);
    }
    if (joined.length === 0) continue;

    const order = reversed ? [...joined].reverse() : joined;
    const runs: ScanRun[] = order.map(([start, end]) => {
      const leftMm = originX + start * pixelPitchMm;
      const rightMm = originX + (end + 1) * pixelPitchMm;
      const segments: ScanSegment[] = [];
      const push = (x0: number, x1: number, s: number) => {
        if (Math.abs(x1 - x0) < 1e-9) return;
        const prev = segments[segments.length - 1];
        // Adjacent stretches at the same power are one move. On flat artwork this collapses a whole
        // line into a single `G1`, and on a photograph it is what keeps the file from being one move
        // per pixel for power values that quantise to the same S word anyway.
        if (prev && prev.s === s) prev.x1 = x1;
        else segments.push({ x0, x1, s });
      };
      if (reversed) {
        push(rightMm + overscanMm, rightMm, 0);
        for (let i = end; i >= start; i--) {
          const x1 = originX + i * pixelPitchMm;
          push(x1 + pixelPitchMm, x1, Math.round(field[base + i]!));
        }
        push(leftMm, leftMm - overscanMm, 0);
      } else {
        push(leftMm - overscanMm, leftMm, 0);
        for (let i = start; i <= end; i++) {
          const x0 = originX + i * pixelPitchMm;
          push(x0, x0 + pixelPitchMm, Math.round(field[base + i]!));
        }
        push(rightMm, rightMm + overscanMm, 0);
      }
      return { segments };
    });
    lines.push({ row, yMm, reversed, runs });
  }

  if (blanks === 0 && lines.length > 0 && (p.dither ?? "none") === "none") {
    warnings.push(
      "no pixel is blank at this threshold, so nothing can be skipped and the whole field will be " +
        "burned at or above minPowerPct. If this is a photograph, set dither (\"floyd-steinberg\" or " +
        "\"ordered\") or raise blankThreshold.",
    );
  }

  const estimate = estimatePlan(lines, p);
  const halfLine = lineIntervalMm / 2;
  return {
    lines,
    widthMm,
    heightMm,
    lineIntervalMm,
    pixelPitchMm,
    overscanMm,
    minXMm: originX - overscanMm,
    maxXMm: originX + widthMm + overscanMm,
    minYMm: originY + halfLine,
    maxYMm: originY + heightMm - halfLine,
    estimate,
    warnings,
  };
}

// ─── Time ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * Seconds for one move of `mm` at `rateMmMin`, honouring acceleration when it is known.
 *
 * A move long enough to reach the target rate is a trapezoid: `L/v + v/a` (the accelerate and decelerate
 * halves together cost exactly one extra `v/a`). A move too short to get there is a triangle and never
 * reaches `v` at all: `2·√(L/a)`. At 0.1 mm line spacing on real artwork most moves are the second kind,
 * which is why a constant-velocity estimate reads as half the real time.
 */
function moveSeconds(mm: number, rateMmMin: number, accelMmS2?: number): number {
  if (mm <= 0) return 0;
  const v = rateMmMin / 60;
  if (accelMmS2 === undefined) return mm / v;
  const rampDistance = (v * v) / accelMmS2;
  return mm >= rampDistance ? mm / v + v / accelMmS2 : 2 * Math.sqrt(mm / accelMmS2);
}

function estimatePlan(lines: ScanLine[], p: ScanParams): ProgramEstimate {
  let beamOnMm = 0;
  let feedOffMm = 0;
  let rapidMm = 0;
  let seconds = 0;
  let x = 0;
  let y = 0;
  const passes = p.passes ?? 1;
  for (const line of lines) {
    for (const run of line.runs) {
      const first = run.segments[0];
      if (!first) continue;
      const jump = Math.hypot(first.x0 - x, line.yMm - y);
      rapidMm += jump;
      seconds += moveSeconds(jump, p.travelMmMin, p.accelMmS2);
      // A run is one continuous constant-feed move as far as the head is concerned; the S changes
      // inside it do not stop it. So the whole run gets ONE acceleration profile, not one per segment,
      // which is the difference between a believable estimate and one that is 10× too slow.
      let runMm = 0;
      for (const seg of run.segments) {
        const d = Math.abs(seg.x1 - seg.x0);
        runMm += d;
        if (seg.s > 0) beamOnMm += d;
        else feedOffMm += d;
      }
      seconds += moveSeconds(runMm, p.engraveFeedMmMin, p.accelMmS2);
      const last = run.segments[run.segments.length - 1]!;
      x = last.x1;
      y = line.yMm;
    }
  }
  return {
    beamOnMm: beamOnMm * passes,
    feedOffMm: feedOffMm * passes,
    rapidMm: rapidMm * passes,
    seconds: seconds * passes,
  };
}

// ─── The estimator the vector side shares ───────────────────────────────────────────────────────────

/**
 * Measure a finished G-code program: how far the beam actually marks, and how long it will take.
 *
 * Deliberately a G-CODE reader rather than a second traversal of a document, so `./emit`'s vector output
 * and this file's raster output are measured by the SAME code. `cutLengthMm` in `./emit` answers the
 * distance question for a nest by walking its polygons; running this over `sheetGcode`'s output must
 * produce that same number, which is a check neither module could perform on itself.
 *
 * `F` and `S` are modal, `M3`/`M4` arm the beam and `M5` disarms it, and a move only counts as beam-on
 * when the beam is armed AND `S` is above zero — which is what makes overscan and joined gaps cost time
 * without costing material.
 */
export function estimateProgram(
  gcode: string,
  opts: { rapidMmMin: number; accelMmS2?: number } = { rapidMmMin: 3000 },
): ProgramEstimate {
  let x = 0;
  let y = 0;
  let feed = 0;
  let s = 0;
  let armed = false;
  let beamOnMm = 0;
  let feedOffMm = 0;
  let rapidMm = 0;
  let seconds = 0;
  for (const rawLine of gcode.split("\n")) {
    const line = rawLine.split(";")[0]!.trim();
    if (!line) continue;
    const words = line.toUpperCase().match(/[A-Z]-?\d*\.?\d*/g);
    if (!words) continue;
    let motion: 0 | 1 | null = null;
    let nx = x;
    let ny = y;
    for (const word of words) {
      const letter = word[0]!;
      const value = Number(word.slice(1));
      switch (letter) {
        case "G":
          if (value === 0) motion = 0;
          else if (value === 1) motion = 1;
          break;
        case "M":
          if (value === 3 || value === 4) armed = true;
          else if (value === 5) armed = false;
          break;
        case "X":
          if (Number.isFinite(value)) nx = value;
          break;
        case "Y":
          if (Number.isFinite(value)) ny = value;
          break;
        case "F":
          if (Number.isFinite(value) && value > 0) feed = value;
          break;
        case "S":
          if (Number.isFinite(value)) s = value;
          break;
        default:
          break;
      }
    }
    if (motion === null) continue;
    const d = Math.hypot(nx - x, ny - y);
    x = nx;
    y = ny;
    if (d === 0) continue;
    if (motion === 0) {
      rapidMm += d;
      seconds += moveSeconds(d, opts.rapidMmMin, opts.accelMmS2);
    } else {
      if (armed && s > 0) beamOnMm += d;
      else feedOffMm += d;
      // A `G1` before any `F` has been seen is a program error, not a free move: refusing to guess a
      // feedrate here is the same discipline `./doc`'s parser applies to a missing kerf.
      if (feed <= 0) fail("a G1 appears before any F word — the program has no feedrate");
      seconds += moveSeconds(d, feed, opts.accelMmS2);
    }
  }
  return { beamOnMm, feedOffMm, rapidMm, seconds };
}

/** Seconds as `1h 04m 12s` — what a UI puts next to the estimate. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

// ─── Emission ───────────────────────────────────────────────────────────────────────────────────────

const f3 = (n: number): string => (Object.is(n, -0) ? 0 : n).toFixed(3);

function enforceTime(estimate: ProgramEstimate, maxSeconds: number | null | undefined): void {
  const cap = maxSeconds === undefined ? DEFAULT_MAX_SECONDS : maxSeconds;
  if (cap === null) return;
  if (estimate.seconds > cap) {
    fail(
      `this program runs for ${formatDuration(estimate.seconds)}, past the ${formatDuration(cap)} ` +
        `limit. Lower the DPI, raise the feed, or pass maxSeconds to say you meant it.`,
    );
  }
}

/** One pass of a plan, appended to `lines`. The Z moves and the program end are the caller's. */
function emitPlan(out: string[], plan: RasterPlan, p: ScanParams): void {
  const feed = p.engraveFeedMmMin;
  for (const line of plan.lines) {
    for (const run of line.runs) {
      const first = run.segments[0];
      if (!first) continue;
      // The beam is armed only between a rapid and an `M5` — the invariant `./emit`'s tests assert of
      // the vector output, held here too. `S0` at the moment of arming means the overscan lead-in moves
      // with the tube live but silent, which is what lets the head reach speed before the first burn.
      out.push(`G0 X${f3(first.x0)} Y${f3(line.yMm)}`, "M3 S0");
      let wroteFeed = false;
      for (const seg of run.segments) {
        out.push(`G1 X${f3(seg.x1)} S${seg.s}${wroteFeed ? "" : ` F${f3(feed)}`}`);
        wroteFeed = true;
      }
      out.push("M5");
    }
  }
}

/**
 * A grayscale bitmap as G-code. `header` is the comment the program opens with — normally the file name,
 * so an operator holding a program can tell what it burns.
 *
 * Throws when the program would run longer than {@link ScanParams.maxSeconds}. That refusal is the
 * point of the estimate: the usual cause of a four-day raster is a DPI entered one decimal place out,
 * and the only cheap moment to catch it is before the file reaches the machine.
 */
export function rasterGcode(image: GrayImage, params: ScanParams, header: string): string {
  const safeZ = params.safeZMm ?? 5;
  const out: string[] = [`; ${header}`, ...rasterSection(image, params), `G0 Z${f3(safeZ)}`, "M2"];
  return `${out.join("\n")}\n`;
}

/**
 * The engrave as lines of a program that is already set up (`G21`/`G90` are written here too, so the section
 * stands alone): its comments, the move to focus height, every pass. It ends at focus height with the beam off;
 * the caller lifts and ends the program. `./emit` puts one at the head of a sheet's program, before the cuts
 * that would free the parts it is burned on. Throws as {@link rasterGcode} does.
 */
export function rasterSection(image: GrayImage, params: ScanParams, label = "raster engrave"): string[] {
  validateImage(image);
  validateScan(params);
  const plan = planScan(engravePowerField(image, params), image, params);
  enforceTime(plan.estimate, params.maxSeconds);

  const passes = params.passes ?? 1;
  const safeZ = params.safeZMm ?? 5;
  const out: string[] = [
    `; ${label} · ${image.widthPx}x${image.heightPx} px · ${f3(plan.widthMm)} x ${f3(plan.heightMm)} mm` +
      ` · ${params.dpi} dpi · line interval ${f3(plan.lineIntervalMm)} mm` +
      ((params.dither ?? "none") === "none" ? "" : ` · ${params.dither} dither`),
    `; power ${params.minPowerPct}-${params.maxPowerPct}% · feed ${params.engraveFeedMmMin} mm/min` +
      ` · overscan ${f3(plan.overscanMm)} mm · ${passes} pass(es)`,
    `; beam-on ${f3(plan.estimate.beamOnMm)} mm · estimated ${formatDuration(plan.estimate.seconds)}`,
    ...plan.warnings.map((w) => `; WARNING ${w}`),
    "G21",
    "G90",
    `G0 Z${f3(safeZ)}`,
    // Z once, not per line — see the header. A raster is one operation at focus height.
    "G0 Z0",
  ];
  for (let pass = 0; pass < passes; pass++) {
    if (passes > 1) out.push(`; pass ${pass + 1} of ${passes}`);
    emitPlan(out, plan, params);
  }
  return out;
}

/**
 * The image at another size, each output pixel the mean of the source area it covers (a box filter). An engrave
 * dithers one image pixel per dot, so the image is brought to the scan resolution first: a photo of 4000 px
 * engraved 40 mm wide at 254 DPI is 400 dots across, not 4000.
 */
export function resampleGray(image: GrayImage, widthPx: number, heightPx: number): GrayImage {
  validateImage(image);
  if (!Number.isInteger(widthPx) || widthPx < 1 || !Number.isInteger(heightPx) || heightPx < 1)
    fail(`a resample needs a positive whole size (got ${widthPx}x${heightPx})`);
  if (widthPx * heightPx > MAX_PIXELS) fail(`${widthPx * heightPx} pixels exceeds the ${MAX_PIXELS} limit`);
  if (widthPx === image.widthPx && heightPx === image.heightPx) return image;
  const gray = new Uint8Array(widthPx * heightPx);
  const sx = image.widthPx / widthPx;
  const sy = image.heightPx / heightPx;
  for (let y = 0; y < heightPx; y++) {
    const y0 = y * sy;
    const y1 = y0 + sy;
    for (let x = 0; x < widthPx; x++) {
      const x0 = x * sx;
      const x1 = x0 + sx;
      let sum = 0;
      let area = 0;
      for (let iy = Math.floor(y0); iy < Math.min(image.heightPx, Math.ceil(y1)); iy++) {
        const wy = Math.min(y1, iy + 1) - Math.max(y0, iy);
        for (let ix = Math.floor(x0); ix < Math.min(image.widthPx, Math.ceil(x1)); ix++) {
          const w = wy * (Math.min(x1, ix + 1) - Math.max(x0, ix));
          sum += w * image.gray[iy * image.widthPx + ix]!;
          area += w;
        }
      }
      gray[y * widthPx + x] = Math.round(sum / area);
    }
  }
  return { widthPx, heightPx, gray };
}

/**
 * A grayscale HEIGHT MAP as a relief, cut to depth rather than to tone. See the header for why this is
 * layers rather than power.
 *
 * Each pass alternates its starting direction. Bidirectional scanning leaves a small directional bias
 * (the beam's rise and fall time shifts the burn a few tens of microns along the direction of travel);
 * over a single engraving that is invisible, but stacked over eight passes it would build into a
 * consistent lean on every wall. Flipping the phase per pass cancels it.
 */
export function embossGcode(image: GrayImage, params: EmbossParams, header: string): string {
  validateImage(image);
  validateScan(params);
  const passes = validateEmboss(params);
  if (passes > MAX_EMBOSS_PASSES) {
    fail(
      `${params.maxDepthMm} mm at ${params.depthPerPassMm} mm per pass needs ${passes} passes, past the ` +
        `${MAX_EMBOSS_PASSES} limit. A relief this deep is milled, not lasered.`,
    );
  }

  const plans: RasterPlan[] = [];
  const total: ProgramEstimate = { beamOnMm: 0, feedOffMm: 0, rapidMm: 0, seconds: 0 };
  for (let pass = 0; pass < passes; pass++) {
    const plan = planScan(embossPowerField(image, params, pass), image, {
      ...params,
      // `passes` on ScanParams means "repeat the raster"; here the passes ARE the layers and each one
      // has its own field, so the per-plan repeat must be 1 or every layer would be counted twice.
      passes: 1,
      startReversed: (params.startReversed ?? false) !== (pass % 2 === 1),
    });
    plans.push(plan);
    total.beamOnMm += plan.estimate.beamOnMm;
    total.feedOffMm += plan.estimate.feedOffMm;
    total.rapidMm += plan.estimate.rapidMm;
    total.seconds += plan.estimate.seconds;
  }
  enforceTime(total, params.maxSeconds);

  const first = plans[0]!;
  const safeZ = params.safeZMm ?? 5;
  const out: string[] = [
    `; ${header}`,
    `; raster emboss · ${image.widthPx}x${image.heightPx} px · ${f3(first.widthMm)} x ${f3(first.heightMm)} mm` +
      ` · ${params.dpi} dpi · line interval ${f3(first.lineIntervalMm)} mm`,
    `; relief ${params.maxDepthMm} mm deep in ${passes} layers of ${params.depthPerPassMm} mm`,
    `; power ${params.minPowerPct}-${params.maxPowerPct}% · feed ${params.engraveFeedMmMin} mm/min` +
      ` · overscan ${f3(first.overscanMm)} mm`,
    `; beam-on ${f3(total.beamOnMm)} mm · estimated ${formatDuration(total.seconds)}`,
    ...first.warnings.map((w) => `; WARNING ${w}`),
    "G21",
    "G90",
    `G0 Z${f3(safeZ)}`,
    "G0 Z0",
  ];
  plans.forEach((plan, pass) => {
    out.push(
      `; layer ${pass + 1} of ${passes} · removes to ${f3((pass + 1) * params.depthPerPassMm)} mm`,
    );
    emitPlan(out, plan, params);
  });
  out.push(`G0 Z${f3(safeZ)}`, "M2");
  return `${out.join("\n")}\n`;
}

/**
 * Plan without emitting — the call a UI makes to show the time, the extents and the warnings before the
 * operator commits. Never throws on duration: it is the thing that TELLS you the duration, and a caller
 * that wants the refusal calls {@link rasterGcode}.
 */
export function planRaster(image: GrayImage, params: ScanParams): RasterPlan {
  validateImage(image);
  validateScan(params);
  return planScan(engravePowerField(image, params), image, params);
}

/** The same, for a relief: one plan per layer, plus the summed estimate the refusal is checked against. */
export function planEmboss(
  image: GrayImage,
  params: EmbossParams,
): { layers: RasterPlan[]; estimate: ProgramEstimate } {
  validateImage(image);
  validateScan(params);
  const passes = validateEmboss(params);
  if (passes > MAX_EMBOSS_PASSES) fail(`${passes} passes is past the ${MAX_EMBOSS_PASSES} limit`);
  const layers: RasterPlan[] = [];
  const estimate: ProgramEstimate = { beamOnMm: 0, feedOffMm: 0, rapidMm: 0, seconds: 0 };
  for (let pass = 0; pass < passes; pass++) {
    const plan = planScan(embossPowerField(image, params, pass), image, {
      ...params,
      passes: 1,
      startReversed: (params.startReversed ?? false) !== (pass % 2 === 1),
    });
    layers.push(plan);
    estimate.beamOnMm += plan.estimate.beamOnMm;
    estimate.feedOffMm += plan.estimate.feedOffMm;
    estimate.rapidMm += plan.estimate.rapidMm;
    estimate.seconds += plan.estimate.seconds;
  }
  return { layers, estimate };
}
