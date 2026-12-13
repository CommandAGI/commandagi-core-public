/**
 * ADAPTIVE (TROCHOIDAL) CLEARING — holding the cutter's radial engagement CONSTANT while it empties a
 * pocket, which is the one thing a conventional offset pocket cannot do.
 *
 * A contour-parallel pocket walks concentric offsets of the boundary at a fixed STEPOVER, and a fixed
 * stepover is not a fixed load. At a pocket corner the previous pass left a fillet of the tool's own
 * radius, so when the next pass arrives it meets a wedge of material several times wider than the
 * stepover and the engagement angle spikes — for a 90° corner at a 10% stepover, from about 37° of arc
 * to over 100°. The spike is where cutters snap, and because a G-code file has no feed override that
 * knows about it, the ONLY protection is to run the entire program slow enough to survive its worst
 * moment. That is the tax: the whole pocket is cut at corner speed.
 *
 * Hold the engagement constant instead and the arithmetic inverts. A cutter that never sees more than
 * a tenth of its diameter radially can be buried two or three diameters AXIALLY at several times the
 * feed, use its whole flute length instead of its tip, and load every tooth the same amount. It is the
 * biggest single improvement in small-shop milling in twenty years, and this tree had nothing like it.
 *
 * ## The algorithm, and the two it is not
 *
 * REJECTED — the exact one. True adaptive (the Cura/Fusion lineage) tracks the boundary between cleared
 * and uncleared material as an explicit curve and solves for a path offset from it whose engagement
 * ANGLE is constant, with a curvature limit so the machine can follow it. That needs robust polygon
 * offsetting, a medial axis to seed from, and Boolean updates of the cleared region thousands of times
 * per pocket. Every one of those has degenerate cases, and the failure mode is a path that looks
 * plausible and gouges — the tool crosses a wall or an island by half a millimetre, and nothing in the
 * output says so. This is `nest.ts`'s argument about the no-fit polygon, in a domain where being wrong
 * breaks a spindle rather than a sheet of plywood.
 *
 * REJECTED — the simple one. Trochoidal SLOTTING advances a circular loop along a centreline, and for a
 * SLOT it is both correct and trivial. For a pocket it is the wrong shape of answer: the loops must be
 * laid along some serpentine centreline that something else has to invent, the tool spends most of each
 * loop in air, and adjacent loops leave scallops that need a second strategy to remove. It solves a
 * different problem well and this one badly.
 *
 * CHOSEN — a discretized ENGAGEMENT FIELD. The remaining stock is a raster at a declared
 * {@link AdaptiveOptions.resolutionMm}. From the current tool position the engine samples candidate
 * headings inside a turn limit, and for each one counts the stock cells the tool disc would cover after
 * a short advance. Area removed divided by distance advanced IS the radial engagement width, in
 * millimetres, by definition — a groove of width w advanced by ds removes w·ds. Pick the heading whose
 * value lands nearest the target and the path curves itself: it eases outward as the cleared region
 * grows, and at a corner, where the naive path would dive into a wedge, the same measurement sees the
 * wedge and turns away from it. Concavity, islands and previously-cut material all fall out for free,
 * because a raster does not care what shape it is.
 *
 * ## The split that makes the approximation honest
 *
 * The raster answers exactly one question: HOW MUCH material is under the cutter. That is a scalar, its
 * error is bounded by the cell area, and being a few percent heavy or light on one move is a feed
 * question, not a safety question.
 *
 * WHERE IT IS SAFE TO BE is a different question and the raster does not get to answer it. Every
 * candidate position — and the midpoint of every move, so a chord cannot clip a corner its endpoints
 * clear — must be a full tool radius plus {@link GOUGE_MARGIN_MM} from the boundary and from every
 * island, measured against the polygon itself. A cached distance field settles the queries that are not
 * close to the decision, but only in the conservative direction: it is a distance field, so it is
 * 1-Lipschitz, so a cell centre's value bounds every point in that cell from both sides, and anything
 * the bound cannot settle falls through to the exact point-to-segment walk. So the resolution parameter
 * can make the cut slightly heavy; there is no value of it that makes the cutter gouge.
 * Approximate-and-declared, with the approximation confined to the half where it is survivable.
 *
 * ## The guarantee is the product, so it is MEASURED
 *
 * Every cutting move carries the engagement it actually achieved ({@link AdaptiveMove.engagementMm}) and
 * {@link AdaptiveResult.engagement} carries the distribution. A module that promised constant engagement
 * and reported nothing would be indistinguishable from one that did not work, which is exactly the trap
 * the exact-offset approach falls into. A caller can assert on these numbers; so can a test; so can a
 * UI that wants to draw the load along the path.
 *
 * ## Entry is never a plunge
 *
 * An endmill's centre has no cutting edge — `deployments/platform/cloudflare/api-worker/src/cam-params.ts` refuses a plunge rate above the
 * cutting feed for exactly this reason. An adaptive path makes it worse, because its whole premise is an
 * axial depth several times what a conventional pass takes, so the hole it would have to plunge is
 * deeper than any endmill can bore. So this engine will not emit a vertical descent into material at
 * all: entry is a HELIX (default) at a stated ramp angle, or a back-and-forth RAMP along a straight
 * clear run for regions too narrow to helix in. If a helix does not fit, that is a refusal naming the
 * ramp, not a silent plunge. {@link adaptiveGcode} re-checks the invariant on the way out, because a
 * vertical `G1 Z` into stock is the one line in the file that is unrecoverable.
 *
 * ## Geometry out, G-code optional
 *
 * {@link clearRegion} returns MOVES, not text. The moves are what a viewport draws, what a simulator
 * sweeps, and what a test measures; a caller that wants a file calls {@link adaptiveGcode}, which speaks
 * the dialect `packages/applets/lasers/src/emit.ts` and `planarCam.ts` already speak — `G21`, `G90`, rapid to
 * the start at safe Z, `M3 S`, `G1 … F`, `M5`, `M2`. Feeds and speeds arrive as plain numbers: this
 * module does not import `./feeds`, because a toolpath engine that recomputed the shop's numbers behind
 * its back would be a second, quieter opinion about them.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Geometry types
// ─────────────────────────────────────────────────────────────────────────────

/** A point in millimetres. */
export type Point = readonly [number, number];

/** A closed outline in millimetres. First and last point are joined implicitly. */
export type Polygon = readonly Point[];

/**
 * The material to remove, in the XY plane.
 *
 * `islands` are regions the cutter must go AROUND — a boss left standing in the middle of a pocket, a
 * hole that already exists, a clamp. They are not holes in the sense of a part outline: they are
 * KEEP-OUT, and the engine treats their edges exactly like the outer boundary for the gouge test.
 */
export interface ClearingRegion {
  boundary: Polygon;
  islands?: readonly Polygon[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Declared bounds. Each one is a refusal, and each refusal names the input to change.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Radial engagement as a fraction of cutter diameter. Below 2% the strategy stops paying for itself —
 * the path length goes up faster than the feed can compensate — and above 40% the engagement angle is
 * past 78°, which is not an adaptive cut any more, it is a heavy conventional one that wants a shallow
 * depth and a different strategy.
 */
const MIN_ENGAGEMENT_FRAC = 0.02;
const MAX_ENGAGEMENT_FRAC = 0.4;

/** How far the tool must stay from the boundary ON TOP of its radius. One resolution cell of paranoia. */
const GOUGE_MARGIN_MM = 0.01;

/** A grid bigger than this is a resolution mistake, not a big pocket. 4M cells is ~64 MB of bookkeeping. */
const MAX_GRID_CELLS = 4_000_000;

/** A program with more cutting moves than this is not a program anyone runs; it is a runaway. */
const MAX_CUT_MOVES = 400_000;

/** Relocations and re-entries are bounded so a pathological region cannot spin forever. */
const MAX_RELOCATIONS = 500;
const MAX_RE_ENTRIES = 200;

/** Ramp angles. Shallower than 0.5° is a plunge with extra steps; steeper than 15° buries the centre. */
const MIN_RAMP_ANGLE_DEG = 0.5;
const MAX_RAMP_ANGLE_DEG = 15;

/** A candidate is "acceptable" — stop halving — once it is within this much of target. */
const OVER_TARGET_TOLERANCE = 0.1;

/** Weight on turning, relative to target engagement. Small: it breaks ties and damps chatter, and must
 *  never outvote the engagement itself. */
const TURN_PENALTY = 0.12;

/**
 * How much worse it is to be OVER target than under, in the heading choice.
 *
 * Not a tuning knob — the asymmetry IS the promise. Under-engagement costs path length, which is money;
 * over-engagement costs the cutter, which is the thing this strategy exists to protect. Measured on a
 * 40x28 mm pocket with a 6 mm cutter at 10% (target 0.6 mm): symmetric scoring peaks at 1.00 mm with
 * 0.51% of moves over 1.1x target and 2,669 mm of path; weighting the overshoot 3x peaks at 0.65 mm with
 * NO move over 1.1x, for 4,080 mm of path. Half again the cutting time, and the peak load is where it
 * was promised. That trade is the entire point of the module.
 */
const OVER_TARGET_WEIGHT = 3;

/**
 * Weight on the look-ahead term relative to this move's own engagement.
 *
 * Half, deliberately. The horizon exists to stop the controller diving at material it cannot see past;
 * given equal weight it also lets the controller defer — every heading that skims now and cuts later
 * scores as well as one that cuts now — and the path grows a tail of moves that remove nothing.
 */
const HORIZON_WEIGHT = 0.5;

// ─────────────────────────────────────────────────────────────────────────────
// Options and results
// ─────────────────────────────────────────────────────────────────────────────

/** How the cutter gets from above the stock to depth. There is no third option, and no vertical one. */
export type EntryStrategy = "helix" | "ramp";

export interface AdaptiveOptions {
  region: ClearingRegion;
  /** Cutter diameter, mm. */
  toolDiameterMm: number;
  /**
   * Target radial engagement as a fraction of diameter. 0.05–0.15 is the usual adaptive window; 0.1 is
   * the number most posts ship with. This is the promise the engine keeps, not a stepover it walks.
   */
  engagementFrac: number;
  /** Total depth to clear below {@link topZMm}, mm. */
  depthMm: number;
  /**
   * Axial depth per level, mm. The whole point of constant engagement is that this can be 1–3× the tool
   * diameter instead of the 0.2× a conventional pocket tolerates.
   */
  stepdownMm: number;
  /** Z of the stock surface. Default 0. */
  topZMm?: number;
  /** Clearance height for rapids. Default 5 mm above `topZMm`. */
  safeZMm?: number;
  /**
   * Cell pitch of the engagement raster, mm. The declared approximation: halving it quadruples the work
   * per query and refines the engagement measurement, and it never affects whether the path is safe.
   *
   * The default is a quarter of the TARGET ENGAGEMENT, capped at a twentieth of the diameter — scaled to
   * what is being measured rather than to the tool, because the quantity the raster has to resolve is the
   * engagement and not the cutter. Measured on the three test fixtures with an INDEPENDENT sweep, against
   * a 0.6 mm target: at half the target engagement the path peaks between 0.91 and 1.24 mm with 0.4-1.0%
   * of moves over 1.25x target; at a quarter it peaks between 0.72 and 0.89 mm with 0-0.07% over, for
   * about 1.4x the time. A caller who wants the coarse answer can ask for it, and the peak it gets is
   * reported rather than assumed.
   */
  resolutionMm?: number;
  /** Distance advanced per cutting move, mm. Default 15% of the tool diameter. */
  stepMm?: number;
  /**
   * How far the path may turn per move, degrees. The curvature limit, expressed where the engine can
   * enforce it. Default 40°, which at the default step is a minimum radius of about 0.2 diameters.
   */
  maxTurnDeg?: number;
  /**
   * Smallest radius the path may turn at, mm — the machine's limit, in the units the machine has it in.
   *
   * Absent means only `maxTurnDeg` binds, and because that is an angle PER MOVE while the engine shortens
   * moves, the radius that comes out is an emergent number rather than a promise. A controller that
   * cannot hold the radius at the programmed feed rounds the corner itself, and a rounded corner cuts
   * more than the engagement this path was solved for — which is the failure the whole module exists to
   * avoid, arriving through the back door.
   *
   * IT IS NOT FREE, and the trade is the mechanism rather than an implementation limit: the tight curl
   * away from a heavy patch is HOW the engagement is held constant, so pinning the radius takes the lever
   * away. On a 40x28 mm pocket with a 6 mm cutter at 10% — target 0.6 mm, unpinned it turns at 0.17 mm,
   * peaks at 0.65 mm and leaves 0.1 mm² after ten links — it degrades in two stages. Pin it at 0.6 mm and
   * the coverage still holds but the peak goes to 5.2 mm, because in a corner there is nowhere to turn
   * and the cut has to be taken. Pin it at 1.5 mm and the engine will not take that cut, so it pays in
   * reach instead: 23.6 mm² left after two hundred and forty-four links. Both are reported, and past a
   * tenth of the region the second one is a refusal. If the machine really cannot turn tighter than this,
   * the answer is a smaller cutter.
   */
  minArcRadiusMm?: number;
  entry?: EntryStrategy;
  /** Helix radius as a fraction of diameter. Must be below 0.5 or the helix leaves an uncut core it
   *  then has to plunge through. Default 0.45. */
  helixRadiusFrac?: number;
  /** Descent angle of the helix or ramp, degrees. Default 3°. */
  rampAngleDeg?: number;
  /** Hard ceiling on cutting moves before the engine refuses. Default {@link MAX_CUT_MOVES}. */
  maxCutMoves?: number;
}

/**
 * One move.
 *
 * `plunge` is the only kind that descends while cutting, and it is NEVER vertical — see the header. A
 * `rapid` may descend, but only to a Z and XY where this level has already been cleared, so it is
 * travelling through air.
 */
export interface AdaptiveMove {
  kind: "rapid" | "plunge" | "cut";
  x: number;
  y: number;
  z: number;
  /**
   * Radial engagement achieved by this move, mm — area of stock removed divided by distance advanced.
   * Present on `cut` moves only: a `plunge` is boring or ramping, not cutting at a radial width, and
   * reporting a number there would invite a caller to average it into the load.
   */
  engagementMm?: number;
}

/** The measurement that is the whole point. All widths in mm. */
export interface EngagementReport {
  /** `engagementFrac × diameter` — what the engine was aiming at. */
  targetMm: number;
  targetFrac: number;
  maxMm: number;
  meanMm: number;
  /** 95th percentile — the number to quote, because one move at the tail is a transient and not a load. */
  p95Mm: number;
  /** Cutting moves whose engagement exceeded target by more than 10%. */
  overTargetMoves: number;
  cutMoves: number;
}

export interface AdaptiveResult {
  moves: AdaptiveMove[];
  engagement: EngagementReport;
  /** Z levels the path was replayed at. */
  levels: number;
  /** How the cutter entered, and how many times it had to. */
  entry: EntryStrategy;
  entries: number;
  /** Retract-and-reposition links, per level. */
  relocations: number;
  /** Total XY distance under feed (cut + plunge), across all levels, mm. */
  cutLengthMm: number;
  /**
   * Tightest turn in the emitted path, mm — measured from the moves, not from the turn limit.
   *
   * The number to check against the machine: a controller that cannot hold this radius at the programmed
   * feed will round the corner itself, and where it rounds it is cutting more than the engagement this
   * path promised. Small radii are not a defect — the curl away from a heavy patch is what the strategy
   * does — but they are the reason a feed and a radius have to be quoted together.
   */
  minArcRadiusMm: number;
  /**
   * Region area no path of this cutter can reach — the sharp corners a round tool cannot get into.
   * Not a failure: it is the geometric consequence of the tool diameter, and a rest-machining pass with
   * a smaller cutter is what removes it.
   *
   * A raster estimate, and one that errs HIGH: reachability is decided at cell centres, so a sliver less
   * than a cell wide that a continuous path could just touch is counted as unreachable. Over-reporting
   * material left behind is the safe direction; under-reporting it is how a second operation gets
   * skipped.
   */
  unreachableAreaMm2: number;
  /**
   * Reachable area the walk did not clear. Should be a rounding artefact; anything more is reported as a
   * warning too, because material left behind is the failure a toolpath must never hide.
   */
  uncutAreaMm2: number;
  resolutionMm: number;
  stepMm: number;
  warnings: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Polygon primitives
// ─────────────────────────────────────────────────────────────────────────────

/** Signed area x2 — sign carries winding, which is why it is not abs()'d here. */
function shoelace(poly: Polygon): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += poly[j]![0] * poly[i]![1] - poly[i]![0] * poly[j]![1];
  }
  return a;
}

/** Area enclosed by a ring, mm². */
export function polygonArea(poly: Polygon): number {
  return Math.abs(shoelace(poly)) / 2;
}

/** Area of the material this region asks to have removed — boundary minus islands. */
export function regionArea(region: ClearingRegion): number {
  const outer = polygonArea(region.boundary);
  const inner = (region.islands ?? []).reduce((s, h) => s + polygonArea(h), 0);
  return Math.max(0, outer - inner);
}

/** Even-odd point-in-polygon, matching `nest.ts`: an imported outline's winding cannot be trusted. */
function inside(poly: Polygon, x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * The exact half of the engine: distance from a point to the region's boundary, positive inside.
 *
 * Every edge of the outer boundary and of every island is one wall. Edge bounding boxes are kept so the
 * inner loop can skip an edge that cannot beat the best distance so far — a region imported as a 400
 * segment spline is otherwise the whole cost of the run.
 */
class RegionField {
  private readonly ax: Float64Array;
  private readonly ay: Float64Array;
  private readonly bx: Float64Array;
  private readonly by: Float64Array;
  private readonly minX: Float64Array;
  private readonly minY: Float64Array;
  private readonly maxX: Float64Array;
  private readonly maxY: Float64Array;
  private readonly count: number;

  constructor(
    readonly boundary: Polygon,
    readonly islands: readonly Polygon[],
  ) {
    const rings = [boundary, ...islands];
    const n = rings.reduce((s, r) => s + r.length, 0);
    this.ax = new Float64Array(n);
    this.ay = new Float64Array(n);
    this.bx = new Float64Array(n);
    this.by = new Float64Array(n);
    this.minX = new Float64Array(n);
    this.minY = new Float64Array(n);
    this.maxX = new Float64Array(n);
    this.maxY = new Float64Array(n);
    let k = 0;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j]!;
        const b = ring[i]!;
        this.ax[k] = a[0];
        this.ay[k] = a[1];
        this.bx[k] = b[0];
        this.by[k] = b[1];
        this.minX[k] = Math.min(a[0], b[0]);
        this.minY[k] = Math.min(a[1], b[1]);
        this.maxX[k] = Math.max(a[0], b[0]);
        this.maxY[k] = Math.max(a[1], b[1]);
        k++;
      }
    }
    this.count = k;
  }

  /** Inside the boundary and outside every island. */
  contains(x: number, y: number): boolean {
    if (!inside(this.boundary, x, y)) return false;
    for (const island of this.islands) if (inside(island, x, y)) return false;
    return true;
  }

  /** Distance to the nearest wall, unsigned. */
  wallDistance(x: number, y: number): number {
    let best = Infinity;
    for (let i = 0; i < this.count; i++) {
      const dx = x < this.minX[i]! ? this.minX[i]! - x : x > this.maxX[i]! ? x - this.maxX[i]! : 0;
      const dy = y < this.minY[i]! ? this.minY[i]! - y : y > this.maxY[i]! ? y - this.maxY[i]! : 0;
      if (dx * dx + dy * dy >= best * best) continue;
      const d = distToSegment(x, y, this.ax[i]!, this.ay[i]!, this.bx[i]!, this.by[i]!);
      if (d < best) best = d;
    }
    return best;
  }

  /** Positive inside the material, negative outside. The clearance a tool centre has here. */
  clearance(x: number, y: number): number {
    const d = this.wallDistance(x, y);
    return this.contains(x, y) ? d : -d;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// The stock raster
// ─────────────────────────────────────────────────────────────────────────────

interface Grid {
  nx: number;
  ny: number;
  res: number;
  x0: number;
  y0: number;
  cellArea: number;
  /** 1 while material is still there. Cleared to 0 by the tool. */
  stock: Uint8Array;
  /** 1 where the tool CENTRE may sit — clearance ≥ radius. */
  reach: Uint8Array;
  /** 1 where a region cell is within a tool radius of some reachable centre, i.e. cuttable at all. */
  coverable: Uint8Array;
  /**
   * Signed distance to the nearest wall at each cell centre, positive inside — a CACHE of the exact
   * field, never a replacement for it.
   *
   * A distance field is 1-Lipschitz, so the value anywhere within `d` of a sample differs from the
   * sample by at most `d`, and a cell centre is at most `res·√2/2` from any point in its cell. That
   * turns the cache into a two-sided bound: comfortably clear and comfortably buried are both decided in
   * O(1), and only the band of width one cell around the decision boundary pays for the exact
   * point-to-segment walk. The gouge guarantee is untouched because the bound is used in the
   * conservative direction — a query that cannot be decided from the cache is decided exactly.
   *
   * It is not an optimisation for its own sake. `escapable` alone issues on the order of 750 clearance
   * queries per move, and without the cache every one of them walks every edge of the region — on a
   * 64-segment circular pocket that is billions of point-to-segment distances. The cache does NOT help
   * where the cutter is working right up against a wall, which is exactly the endgame; that case is what
   * {@link Grid.blockCount} is for.
   */
  clearance: Float32Array;
  /**
   * Stock cells per BLOCK_SIZE x BLOCK_SIZE block of cells — the summary that makes the endgame finish.
   *
   * Every hot loop in this engine scans a bounding box and asks each cell whether it still holds stock.
   * That is cheap per cell and ruinous in aggregate: the look-ahead corridor alone touches ~2,600 cells
   * for each of 25 candidate headings on every move, and by the time the pocket is nearly empty almost
   * all of them answer no. Keeping an exact count per block lets a scan skip 64 cells at a time, which
   * took a Ø40 mm circular pocket from nineteen seconds to eleven. Exact, not
   * approximate: `clearSwept` decrements it as it clears, so a zero really is empty.
   */
  blockCount: Int32Array;
  blockNx: number;
  /** Cells that are both stock and coverable, decremented as they are cut. */
  remaining: number;
}

function buildGrid(field: RegionField, radius: number, res: number): Grid {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of field.boundary) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const nx = Math.ceil((maxX - minX) / res) + 2;
  const ny = Math.ceil((maxY - minY) / res) + 2;
  if (nx * ny > MAX_GRID_CELLS) {
    throw new Error(
      `adaptive: resolutionMm=${res} over a ${(maxX - minX).toFixed(1)}x${(maxY - minY).toFixed(1)} mm region needs ${nx * ny} cells, past the ${MAX_GRID_CELLS} ceiling — raise resolutionMm`,
    );
  }
  const x0 = minX - res / 2;
  const y0 = minY - res / 2;

  const stock = new Uint8Array(nx * ny);
  const reach = new Uint8Array(nx * ny);
  const clearance = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    const cy = y0 + (j + 0.5) * res;
    for (let i = 0; i < nx; i++) {
      const cx = x0 + (i + 0.5) * res;
      const c = field.clearance(cx, cy);
      clearance[j * nx + i] = c;
      if (c <= 0) continue;
      stock[j * nx + i] = 1;
      if (c >= radius + GOUGE_MARGIN_MM) reach[j * nx + i] = 1;
    }
  }

  // Dilate `reach` by the tool radius to get what a cutter can actually touch. Everything else is the
  // corner a round tool cannot get into, and reporting it as unreachable area is more useful than
  // leaving a caller to wonder why the pocket is not quite empty.
  const coverable = new Uint8Array(nx * ny);
  const rc = Math.ceil(radius / res);
  const r2 = radius * radius;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!reach[j * nx + i]) continue;
      for (let dj = -rc; dj <= rc; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= ny) continue;
        for (let di = -rc; di <= rc; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= nx) continue;
          if ((di * di + dj * dj) * res * res > r2) continue;
          coverable[jj * nx + ii] = 1;
        }
      }
    }
  }

  let remaining = 0;
  for (let k = 0; k < stock.length; k++) if (stock[k] && coverable[k]) remaining++;

  const blockNx = (nx + BLOCK_SIZE - 1) >> BLOCK_SHIFT;
  const blockNy = (ny + BLOCK_SIZE - 1) >> BLOCK_SHIFT;
  const blockCount = new Int32Array(blockNx * blockNy);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (stock[j * nx + i]) blockCount[(j >> BLOCK_SHIFT) * blockNx + (i >> BLOCK_SHIFT)]!++;
    }
  }

  return {
    nx,
    ny,
    res,
    x0,
    y0,
    cellArea: res * res,
    stock,
    reach,
    coverable,
    clearance,
    blockCount,
    blockNx,
    remaining,
  };
}

/**
 * Stock the cutter would remove by sweeping down a short path — the CONTROL signal.
 *
 * WHY A CORRIDOR AND NOT THE NEXT MOVE. Divide the area removed by ONE move by that move's length and you
 * have the radial engagement, by definition; it is the right number to report and the wrong number to
 * steer by. It is an increment against a disc the cutter has just emptied, so when the path has drifted a
 * fraction of a millimetre outside the front it reads exactly zero, and the most it can be made to read
 * by turning through the entire 40° turn limit in one move is about half the target — the controller can
 * never see that it has arrived. The first version of this engine steered on it and oscillated: "under
 * target, turn harder", bury, "far over target, turn back out", at a period of two or three moves, with
 * 30% of its moves cutting nothing at all. Steering instead on the protrusion into the nearest stock is
 * worse still, because the cutter has just cleared a full radius around itself, so from anywhere the
 * nearest remaining stock is at least `radius - step` away whatever the geometry is, and the signal
 * saturates into a full-width slot.
 *
 * So the signal is a RECEDING HORIZON: sweep the cutter four moves down the ARC it would trace if it kept
 * turning at the rate this candidate turns, and average the engagement over that. Long enough that
 * turning inside the turn limit can move the answer across the target, and long enough to reach past the
 * disc the cutter just emptied.
 *
 * The arc is the load-bearing detail, not a refinement. A STRAIGHT corridor was tried first and it made
 * the engine cut nothing at all: coming off a pilot hole the size of a couple of tool diameters, every
 * heading with an outward component looks — in a straight line — like a full-width slot, because a chord
 * of a small circle leaves it immediately. So every such heading scored terribly, the cutter orbited the
 * pilot rim at zero engagement forever, and 88% of the pocket came back uncut. The path this engine
 * emits is a spiral; predicting it with a straight line predicts the wrong path.
 *
 * What the result REPORTS is still the honest per-move area rate, so the number the tests assert on is
 * never the number the solver optimised.
 */
function sweptAreaAlong(
  g: Grid,
  xs: readonly number[],
  ys: readonly number[],
  radius: number,
): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < xs.length; k++) {
    if (xs[k]! < minX) minX = xs[k]!;
    if (xs[k]! > maxX) maxX = xs[k]!;
    if (ys[k]! < minY) minY = ys[k]!;
    if (ys[k]! > maxY) maxY = ys[k]!;
  }
  const i0 = Math.max(0, Math.floor((minX - radius - g.x0) / g.res));
  const i1 = Math.min(g.nx - 1, Math.ceil((maxX + radius - g.x0) / g.res));
  const j0 = Math.max(0, Math.floor((minY - radius - g.y0) / g.res));
  const j1 = Math.min(g.ny - 1, Math.ceil((maxY + radius - g.y0) / g.res));
  const r2 = radius * radius;
  let n = 0;
  for (let bj = j0 >> BLOCK_SHIFT; bj <= j1 >> BLOCK_SHIFT; bj++) {
    for (let bi = i0 >> BLOCK_SHIFT; bi <= i1 >> BLOCK_SHIFT; bi++) {
      if (g.blockCount[bj * g.blockNx + bi] === 0) continue;
      const jb0 = Math.max(j0, bj << BLOCK_SHIFT);
      const jb1 = Math.min(j1, (bj << BLOCK_SHIFT) + BLOCK_SIZE - 1);
      const ib0 = Math.max(i0, bi << BLOCK_SHIFT);
      const ib1 = Math.min(i1, (bi << BLOCK_SHIFT) + BLOCK_SIZE - 1);
      for (let j = jb0; j <= jb1; j++) {
        const cy = g.y0 + (j + 0.5) * g.res;
        const row = j * g.nx;
        for (let i = ib0; i <= ib1; i++) {
          if (!g.stock[row + i]) continue;
          const cx = g.x0 + (i + 0.5) * g.res;
          for (let k = 1; k < xs.length; k++) {
            const ax = xs[k - 1]!;
            const ay = ys[k - 1]!;
            const ex = xs[k]! - ax;
            const ey = ys[k]! - ay;
            const len2 = ex * ex + ey * ey;
            let t = len2 === 0 ? 0 : ((cx - ax) * ex + (cy - ay) * ey) / len2;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const dx = cx - (ax + t * ex);
            const dy = cy - (ay + t * ey);
            if (dx * dx + dy * dy <= r2) {
              n++;
              break;
            }
          }
        }
      }
    }
  }
  return n * g.cellArea;
}

/** Log2 of the block edge, in cells. 8x8 is small enough to stay tight around a spiral's cut band and
 *  big enough that the skip pays for the extra indexing. */
const BLOCK_SHIFT = 3;
const BLOCK_SIZE = 1 << BLOCK_SHIFT;

/** Stock cells the tool disc at (px, py) would cover — the engagement measurement, before dividing. */
function countStock(g: Grid, px: number, py: number, r: number): number {
  const i0 = Math.max(0, Math.floor((px - r - g.x0) / g.res));
  const i1 = Math.min(g.nx - 1, Math.ceil((px + r - g.x0) / g.res));
  const j0 = Math.max(0, Math.floor((py - r - g.y0) / g.res));
  const j1 = Math.min(g.ny - 1, Math.ceil((py + r - g.y0) / g.res));
  const r2 = r * r;
  let n = 0;
  for (let bj = j0 >> BLOCK_SHIFT; bj <= j1 >> BLOCK_SHIFT; bj++) {
    for (let bi = i0 >> BLOCK_SHIFT; bi <= i1 >> BLOCK_SHIFT; bi++) {
      if (g.blockCount[bj * g.blockNx + bi] === 0) continue;
      const jb0 = Math.max(j0, bj << BLOCK_SHIFT);
      const jb1 = Math.min(j1, (bj << BLOCK_SHIFT) + BLOCK_SIZE - 1);
      const ib0 = Math.max(i0, bi << BLOCK_SHIFT);
      const ib1 = Math.min(i1, (bi << BLOCK_SHIFT) + BLOCK_SIZE - 1);
      for (let j = jb0; j <= jb1; j++) {
        const dy = g.y0 + (j + 0.5) * g.res - py;
        const row = j * g.nx;
        for (let i = ib0; i <= ib1; i++) {
          if (!g.stock[row + i]) continue;
          const dx = g.x0 + (i + 0.5) * g.res - px;
          if (dx * dx + dy * dy <= r2) n++;
        }
      }
    }
  }
  return n;
}

/** Take one cell out of the stock, keeping the block summary and the remaining-work count exact. */
function takeCell(g: Grid, i: number, j: number): boolean {
  const k = j * g.nx + i;
  g.stock[k] = 0;
  g.blockCount[(j >> BLOCK_SHIFT) * g.blockNx + (i >> BLOCK_SHIFT)]!--;
  if (!g.coverable[k]) return false;
  g.remaining--;
  return true;
}

/**
 * Remove everything the cutter sweeps moving from (ax, ay) to (bx, by) — a STADIUM, not the disc at
 * either end.
 *
 * The disc at the endpoint is the cheap approximation and it is wrong in exactly the place that matters:
 * where the path turns, the side lobes of the sweep are material the endpoint disc never accounts for, so
 * the engine believes it is still there, and the engagement it reports for the corner is lower than the
 * corner really is. An independent sweep of the same path measured 2.1 mm of engagement where the engine
 * reported 0.8 — and the independent one is right, because a real cutter sweeps a stadium. Both the
 * clearing and the measurement use this now, so the number this module publishes is the number a
 * simulator gets.
 */
function clearSwept(g: Grid, ax: number, ay: number, bx: number, by: number, r: number): number {
  const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - g.x0) / g.res));
  const i1 = Math.min(g.nx - 1, Math.ceil((Math.max(ax, bx) + r - g.x0) / g.res));
  const j0 = Math.max(0, Math.floor((Math.min(ay, by) - r - g.y0) / g.res));
  const j1 = Math.min(g.ny - 1, Math.ceil((Math.max(ay, by) + r - g.y0) / g.res));
  const ex = bx - ax;
  const ey = by - ay;
  const len2 = ex * ex + ey * ey;
  const r2 = r * r;
  let n = 0;
  for (let bj = j0 >> BLOCK_SHIFT; bj <= j1 >> BLOCK_SHIFT; bj++) {
    for (let bi = i0 >> BLOCK_SHIFT; bi <= i1 >> BLOCK_SHIFT; bi++) {
      if (g.blockCount[bj * g.blockNx + bi] === 0) continue;
      const jb0 = Math.max(j0, bj << BLOCK_SHIFT);
      const jb1 = Math.min(j1, (bj << BLOCK_SHIFT) + BLOCK_SIZE - 1);
      const ib0 = Math.max(i0, bi << BLOCK_SHIFT);
      const ib1 = Math.min(i1, (bi << BLOCK_SHIFT) + BLOCK_SIZE - 1);
      for (let j = jb0; j <= jb1; j++) {
        const cy = g.y0 + (j + 0.5) * g.res;
        const row = j * g.nx;
        for (let i = ib0; i <= ib1; i++) {
          if (!g.stock[row + i]) continue;
          const cx = g.x0 + (i + 0.5) * g.res;
          let t = len2 === 0 ? 0 : ((cx - ax) * ex + (cy - ay) * ey) / len2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const dx = cx - (ax + t * ex);
          const dy = cy - (ay + t * ey);
          if (dx * dx + dy * dy > r2) continue;
          if (takeCell(g, i, j)) n++;
        }
      }
    }
  }
  return n;
}

/** The cutter standing still — a sweep of zero length. Same bookkeeping, one call site's worth of clarity. */
function clearDisc(g: Grid, px: number, py: number, r: number): number {
  return clearSwept(g, px, py, px, py, r);
}

/** Vector from a point towards the bulk of the stock near it. Zero when there is none. */
function stockGradient(g: Grid, px: number, py: number, r: number): Point {
  const i0 = Math.max(0, Math.floor((px - r - g.x0) / g.res));
  const i1 = Math.min(g.nx - 1, Math.ceil((px + r - g.x0) / g.res));
  const j0 = Math.max(0, Math.floor((py - r - g.y0) / g.res));
  const j1 = Math.min(g.ny - 1, Math.ceil((py + r - g.y0) / g.res));
  const r2 = r * r;
  let gx = 0;
  let gy = 0;
  for (let j = j0; j <= j1; j++) {
    const dy = g.y0 + (j + 0.5) * g.res - py;
    const row = j * g.nx;
    for (let i = i0; i <= i1; i++) {
      if (!g.stock[row + i]) continue;
      const dx = g.x0 + (i + 0.5) * g.res - px;
      if (dx * dx + dy * dy > r2) continue;
      gx += dx;
      gy += dy;
    }
  }
  return [gx, gy];
}

const cellX = (g: Grid, i: number): number => g.x0 + (i + 0.5) * g.res;
const cellY = (g: Grid, j: number): number => g.y0 + (j + 0.5) * g.res;

// ─────────────────────────────────────────────────────────────────────────────
// The plan — one XY program, replayed at every Z level
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A prismatic pocket is the same shape at every depth, so the clearing is solved ONCE in XY and replayed
 * per level. That is not only a saving: it means every level cuts the identical path, so the "already
 * cleared at this level" state a relocation relies on is guaranteed to hold at level 7 exactly as it did
 * at level 1. Re-solving per level with a fresh raster would let rounding put one level's link over the
 * other's uncut material.
 */
type PlanMove =
  | { k: "travel"; x: number; y: number }
  | { k: "approach"; x: number; y: number }
  | { k: "descend"; x: number; y: number }
  | { k: "entry"; x: number; y: number; t: number }
  | { k: "cut"; x: number; y: number; ae: number };

interface Engine {
  g: Grid;
  field: RegionField;
  radius: number;
  step: number;
  targetAe: number;
  maxTurn: number;
  candidates: number;
  lookaheadR: number;
  maxAirMoves: number;
  /** Machine turning-radius limit, mm. 0 means only `maxTurn` binds. */
  minArcRadius: number;
  /**
   * Shortest advance the engine may shorten a move to.
   *
   * Shortening the move is the lever against one that has to drive into a face — engagement falls with
   * the advance — and it is the difference between a corner that peaks at 4x target and one that peaks at
   * 1.3x. But the raster measures area in whole cells, so at an advance of `res²/target` a SINGLE cell
   * already reads as a full target's worth of engagement, and past that the measurement is inventing the
   * number it reports. The floor is where the lever runs out: half a cell, or the advance at which one
   * cell is a whole target, whichever is longer.
   */
  stepFloor: number;
  budget: number;
  plan: PlanMove[];
  cutMoves: number;
}

/**
 * Is a tool centre here clear of every wall?
 *
 * Answered from the cached distance field when the cache can settle it either way, and EXACTLY otherwise
 * — see {@link Grid.clearance}. The margin subtracted from the cache is the largest distance from a point
 * to its own cell centre, so a "yes" from the cache is a yes about the true field and not about the
 * raster.
 */
function safeAt(e: Engine, x: number, y: number): boolean {
  const need = e.radius + GOUGE_MARGIN_MM;
  const g = e.g;
  const i = Math.round((x - g.x0) / g.res - 0.5);
  const j = Math.round((y - g.y0) / g.res - 0.5);
  if (i >= 0 && i < g.nx && j >= 0 && j < g.ny) {
    const c = g.clearance[j * g.nx + i]!;
    const half = g.res * 0.70711;
    if (c - half >= need) return true;
    if (c + half < need) return false;
  }
  return e.field.clearance(x, y) >= need;
}

/** A move is only safe if its midpoint is too: two clear endpoints can still bracket a corner. */
function safeMove(e: Engine, x0: number, y0: number, x1: number, y1: number): boolean {
  return safeAt(e, x1, y1) && safeAt(e, (x0 + x1) / 2, (y0 + y1) / 2);
}

/** Moves of arc the controller looks down before committing to one. See {@link sweptAreaAlong}. */
const HORIZON_MOVES = 4;

/** How many moves ahead a candidate must still have somewhere to go. See {@link escapable}. */
const ESCAPE_STEPS = 3;

/**
 * The turn limit at one move length, in degrees.
 *
 * `maxTurn` is an angle per move; `minArcRadius` is a length. They are the same constraint expressed in
 * the two units the two parties have it in — the solver's and the machine's — and the binding one is
 * whichever is tighter at this move length. Deriving it per `ds` is what keeps a shortened move from
 * quietly turning three times as sharply as a full one.
 */
function turnLimitAt(e: Engine, ds: number): number {
  return e.minArcRadius > 0
    ? Math.min(e.maxTurn, ((ds / e.minArcRadius) * 180) / Math.PI)
    : e.maxTurn;
}

/**
 * Can the cutter still get out from here?
 *
 * A one-move safety test is not enough, and the failure it misses is the one that dominated the first
 * working version of this engine: with a turn limit of 40° a move, a cutter heading at a wall is legal
 * right up until the move where every one of its 25 headings would gouge — and at a 90° pocket corner it
 * needs three moves of warning, not one. The engine then had nowhere to go, abandoned the walk, and paid
 * for a full retract-and-reposition; a 60x40 pocket took TWO THOUSAND of them and left 30% of the stock
 * standing.
 *
 * So a candidate is admissible only if a short greedy escape exists from it: three moves, each taking the
 * first safe heading within the turn limit. That is a sufficient condition and not a necessary one — it
 * can refuse a position a cleverer path could have used — which is the conservative direction, and the
 * only one available without turning this into a search.
 *
 * It is skipped entirely when the candidate has more than two steps of clearance, because out in the open
 * the answer is always yes and this is the inner loop.
 */
function escapable(e: Engine, x: number, y: number, dx: number, dy: number): boolean {
  if (e.field.clearance(x, y) > e.radius + 2 * e.step) return true;
  let px = x;
  let py = y;
  let ux = dx;
  let uy = dy;
  const limit = turnLimitAt(e, e.step);
  for (let s = 0; s < ESCAPE_STEPS; s++) {
    let moved = false;
    for (const frac of [0, 0.5, -0.5, 1, -1]) {
      const ang = (frac * limit * Math.PI) / 180;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const vx = ux * ca - uy * sa;
      const vy = ux * sa + uy * ca;
      const qx = px + e.step * vx;
      const qy = py + e.step * vy;
      if (!safeMove(e, px, py, qx, qy)) continue;
      px = qx;
      py = qy;
      ux = vx;
      uy = vy;
      moved = true;
      break;
    }
    if (!moved) return false;
  }
  return true;
}

interface WalkPose {
  x: number;
  y: number;
  dx: number;
  dy: number;
}

interface Candidate {
  x: number;
  y: number;
  dx: number;
  dy: number;
  cells: number;
  ae: number;
  cost: number;
}

/**
 * Follow the engagement target until there is nothing left in front of the cutter.
 *
 * Returns the number of grid cells cleared, so the caller can tell "this relocation did work" from "this
 * relocation was a no-op and the target must be blacklisted" — without that distinction a region with an
 * unenterable sliver spins forever.
 */
function walk(e: Engine, start: WalkPose): number {
  let x = start.x;
  let y = start.y;
  let dx = start.dx;
  let dy = start.dy;
  let idle = 0;

  // THE INVARIANT THE MEASUREMENT RESTS ON: the stock under the cutter where it stands is already gone,
  // so `stock ∩ disc(next)` IS the material this move removes and nothing else. Without it the engine
  // charges a move for material the previous move ate, and — because the step may be shortened — divides
  // that stale area by an ever smaller advance, reporting engagements in the hundreds of millimetres for
  // a 6 mm cutter. Established here, and preserved by clearing on every cutting move and by refusing to
  // let an air move land anywhere its disc is not already empty.
  let cleared = clearDisc(e.g, x, y, e.radius);

  /** Every admissible heading at one advance length, scored against the engagement target. */
  const survey = (ds: number): { best: Candidate | null; maxCells: number } => {
    const limit = turnLimitAt(e, ds);
    const spread = (2 * limit) / (e.candidates - 1);
    let best: Candidate | null = null;
    let maxCells = 0;
    for (let c = 0; c < e.candidates; c++) {
      const ang = ((-limit + c * spread) * Math.PI) / 180;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const ux = dx * ca - dy * sa;
      const uy = dx * sa + dy * ca;
      const qx = x + ds * ux;
      const qy = y + ds * uy;
      if (!safeMove(e, x, y, qx, qy)) continue;
      if (!escapable(e, qx, qy, ux, uy)) continue;
      // The stadium this move actually sweeps, which is exactly what `clearSwept` will remove. The disc at
      // the endpoint is cheaper and wrong where the path turns: it misses the side lobes of the sweep, so
      // the engine under-reports precisely at the corners the module exists to get right.
      const swept = sweptAreaAlong(e.g, [x, qx], [y, qy], e.radius);
      const cells = Math.round(swept / e.g.cellArea);
      if (cells > maxCells) maxCells = cells;
      // REPORTED: area this move removes, over this move's length. STEERED: the same rate averaged over a
      // corridor several moves long. See the header on `sweptAreaAlong` for why these cannot be one number.
      const ae = swept / ds;
      // The arc this heading commits to if it keeps turning at the same rate. See `sweptAreaAlong`.
      const hx = [x, qx];
      const hy = [y, qy];
      let px2 = qx;
      let py2 = qy;
      let vx = ux;
      let vy = uy;
      for (let k = 1; k < HORIZON_MOVES; k++) {
        const nx2 = vx * ca - vy * sa;
        const ny2 = vx * sa + vy * ca;
        vx = nx2;
        vy = ny2;
        px2 += e.step * vx;
        py2 += e.step * vy;
        hx.push(px2);
        hy.push(py2);
      }
      const horizonAe = sweptAreaAlong(e.g, hx, hy, e.radius) / (ds + (HORIZON_MOVES - 1) * e.step);
      // ASYMMETRIC on purpose: see OVER_TARGET_WEIGHT. Being light costs time; being heavy costs the tool.
      const deviation = (v: number): number =>
        v > e.targetAe ? OVER_TARGET_WEIGHT * (v - e.targetAe) : e.targetAe - v;
      const cost =
        deviation(ae) +
        HORIZON_WEIGHT * deviation(horizonAe) +
        (TURN_PENALTY * e.targetAe * Math.abs(ang)) / (Math.PI / 4);
      if (!best || cost < best.cost) best = { x: qx, y: qy, dx: ux, dy: uy, cells, ae, cost };
    }
    return { best, maxCells };
  };

  while (e.cutMoves < e.budget) {
    let chosen: Candidate | null = null;
    let anyStock = 0;

    // Shorten the advance only when the sharpest allowed turn is still too heavy — a move driving into a
    // face sheds engagement as the square root of its length. Floored at `stepFloor`, because the raster
    // can only measure area in whole cells and dividing one cell by an ever smaller advance is how a
    // measurement invents a spike that is not there.
    for (let ds = e.step; ; ds /= 2) {
      const { best, maxCells } = survey(ds);
      if (!best) break;
      chosen = best;
      anyStock = maxCells;
      if (best.ae <= e.targetAe * (1 + OVER_TARGET_TOLERANCE)) break;
      if (ds / 2 < e.stepFloor) break;
    }

    if (!chosen) return cleared; // boxed in: every heading would gouge or strand the cutter.

    if (chosen.cells === 0 && anyStock === 0) {
      // Nothing under the cutter and nothing under any heading: travel through cleared material towards
      // whatever is left, rather than paying for a retract when the front is a millimetre away.
      idle++;
      if (idle > e.maxAirMoves) return cleared;
      let lx = 0;
      let ly = 0;
      let ldx = 0;
      let ldy = 0;
      let lookCost = Infinity;
      let found = false;
      const airLimit = turnLimitAt(e, e.step);
      const airSpread = (2 * airLimit) / (e.candidates - 1);
      for (let c = 0; c < e.candidates; c++) {
        const ang = ((-airLimit + c * airSpread) * Math.PI) / 180;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const ux = dx * ca - dy * sa;
        const uy = dx * sa + dy * ca;
        const qx = x + e.step * ux;
        const qy = y + e.step * uy;
        if (!safeMove(e, x, y, qx, qy)) continue;
        if (!escapable(e, qx, qy, ux, uy)) continue;
        // Must land in air: see the invariant above.
        if (countStock(e.g, qx, qy, e.radius) !== 0) continue;
        const look = countStock(e.g, qx, qy, e.lookaheadR);
        if (look === 0) continue;
        const cost = -look + (TURN_PENALTY * Math.abs(ang)) / (Math.PI / 4);
        if (cost < lookCost) {
          lookCost = cost;
          found = true;
          lx = qx;
          ly = qy;
          ldx = ux;
          ldy = uy;
        }
      }
      if (!found) return cleared;
      x = lx;
      y = ly;
      dx = ldx;
      dy = ldy;
      e.plan.push({ k: "cut", x, y, ae: 0 });
      e.cutMoves++;
      continue;
    }

    if (chosen.cells === 0) {
      // Skirting: there IS material within reach but every heading that touches it is far heavier than
      // target, so the path curls away through cleared stock and comes back at it — a trochoidal loop,
      // arrived at by the engagement objective rather than laid down as a template.
      idle++;
      if (idle > e.maxAirMoves) return cleared;
    } else {
      idle = 0;
      cleared += clearSwept(e.g, x, y, chosen.x, chosen.y, e.radius);
    }
    e.plan.push({ k: "cut", x: chosen.x, y: chosen.y, ae: chosen.ae });
    e.cutMoves++;
    x = chosen.x;
    y = chosen.y;
    dx = chosen.dx;
    dy = chosen.dy;
  }

  throw new Error(
    `adaptive: the walk hit the ${e.budget}-move ceiling with ${(e.g.remaining * e.g.cellArea).toFixed(1)} mm² still uncut — raise maxCutMoves, raise engagementFrac, or coarsen resolutionMm`,
  );
}

/** Heading that grazes the stock front rather than driving into it — perpendicular to where the bulk is. */
function tangentHeading(e: Engine, x: number, y: number): Point {
  const [gx, gy] = stockGradient(e.g, x, y, e.radius + 2 * e.step);
  const m = Math.hypot(gx, gy);
  if (m < 1e-9) return [1, 0];
  return [-gy / m, gx / m];
}

// ─────────────────────────────────────────────────────────────────────────────
// Entry
// ─────────────────────────────────────────────────────────────────────────────

/** Segments per helix turn. 32 keeps the chord error under 0.5% of the helix radius. */
const HELIX_SEGMENTS_PER_TURN = 32;

/**
 * Bore a pilot hole with a helix, and leave the cutter on its rim.
 *
 * The helix radius is capped below half a diameter so the tool overlaps its own centre and the pilot is a
 * full hole — a helix wider than the cutter leaves a core standing in the middle, which the next pass
 * would have to plunge into. The pilot's radius is `helixRadius + toolRadius`, and the walk starts on the
 * rim moving tangentially, so the first cutting moves ease outward from ZERO engagement rather than
 * arriving at a face. That is why the default entry is a helix and not a ramp.
 */
function emitHelix(
  e: Engine,
  cx: number,
  cy: number,
  helixR: number,
  descent: number,
  rampAngleDeg: number,
): WalkPose {
  const pitch = 2 * Math.PI * helixR * Math.tan((rampAngleDeg * Math.PI) / 180);
  const turns = Math.max(1, Math.ceil(descent / pitch));
  const segments = turns * HELIX_SEGMENTS_PER_TURN;

  e.plan.push({ k: "travel", x: cx + helixR, y: cy });
  e.plan.push({ k: "approach", x: cx + helixR, y: cy });
  clearDisc(e.g, cx + helixR, cy, e.radius);

  let lastX = cx + helixR;
  let lastY = cy;
  for (let s = 1; s <= segments; s++) {
    const a = (2 * Math.PI * s) / HELIX_SEGMENTS_PER_TURN;
    const px = cx + helixR * Math.cos(a);
    const py = cy + helixR * Math.sin(a);
    e.plan.push({ k: "entry", x: px, y: py, t: s / segments });
    clearSwept(e.g, lastX, lastY, px, py, e.radius);
    lastX = px;
    lastY = py;
  }
  // One flat lap at depth: the helix's last turn descended through the floor it just cut, so without this
  // the bottom of the pilot is a shallow spiral ramp rather than a plane.
  for (let s = 1; s <= HELIX_SEGMENTS_PER_TURN; s++) {
    const a = (2 * Math.PI * s) / HELIX_SEGMENTS_PER_TURN;
    const px = cx + helixR * Math.cos(a);
    const py = cy + helixR * Math.sin(a);
    e.plan.push({ k: "cut", x: px, y: py, ae: 0 });
    e.cutMoves++;
    clearSwept(e.g, lastX, lastY, px, py, e.radius);
    lastX = px;
    lastY = py;
  }
  // Tangent to the rim, in the direction the helix was already travelling.
  return { x: cx + helixR, y: cy, dx: 0, dy: 1 };
}

/**
 * Ramp down a straight clear run, back and forth.
 *
 * For a region too narrow to swing a helix in — a rib, a slot, a keyway. It cuts a full-width trench,
 * which is heavier than anything else this engine emits, and the walk that follows it has to ease out of
 * a straight face rather than off a circular rim, so the first few cutting moves carry a transient the
 * helix does not have. That is the cost of the geometry, it is stated here, and it is still not a plunge.
 */
function emitRamp(
  e: Engine,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  descent: number,
  rampAngleDeg: number,
): WalkPose {
  const runLength = Math.hypot(bx - ax, by - ay);
  const needed = descent / Math.tan((rampAngleDeg * Math.PI) / 180);
  const passes = Math.max(1, Math.ceil(needed / runLength));
  const perPass = 1 / passes;
  const segments = Math.max(4, Math.ceil(runLength / e.step));

  e.plan.push({ k: "travel", x: ax, y: ay });
  e.plan.push({ k: "approach", x: ax, y: ay });
  clearDisc(e.g, ax, ay, e.radius);

  let t = 0;
  let fromX = ax;
  let fromY = ay;
  let toX = bx;
  let toY = by;
  for (let p = 0; p < passes; p++) {
    for (let s = 1; s <= segments; s++) {
      const f = s / segments;
      const px = fromX + (toX - fromX) * f;
      const py = fromY + (toY - fromY) * f;
      e.plan.push({ k: "entry", x: px, y: py, t: Math.min(1, t + perPass * f) });
      clearSwept(
        e.g,
        px - (toX - fromX) / segments,
        py - (toY - fromY) / segments,
        px,
        py,
        e.radius,
      );
    }
    t += perPass;
    const sx = fromX;
    const sy = fromY;
    fromX = toX;
    fromY = toY;
    toX = sx;
    toY = sy;
  }
  // Level the trench floor, then start the walk from its middle: the ends are a face on three sides and
  // the middle is a face on two, so the middle is the cheaper place to ease out from.
  for (let s = 1; s <= segments; s++) {
    const f = s / segments;
    const px = fromX + (toX - fromX) * f;
    const py = fromY + (toY - fromY) * f;
    e.plan.push({ k: "cut", x: px, y: py, ae: 0 });
    e.cutMoves++;
    clearSwept(e.g, px - (toX - fromX) / segments, py - (toY - fromY) / segments, px, py, e.radius);
  }
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  e.plan.push({ k: "cut", x: mx, y: my, ae: 0 });
  e.cutMoves++;
  const [tx, ty] = tangentHeading(e, mx, my);
  return { x: mx, y: my, dx: tx, dy: ty };
}

/** The longest straight run through a point along which the tool stays clear, capped at 3 diameters. */
function longestClearRun(
  e: Engine,
  cx: number,
  cy: number,
): { ax: number; ay: number; bx: number; by: number; length: number } | null {
  const cap = 6 * e.radius;
  let best: { ax: number; ay: number; bx: number; by: number; length: number } | null = null;
  for (let d = 0; d < 12; d++) {
    const a = (d * Math.PI) / 12;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    let fwd = 0;
    while (
      fwd + e.g.res <= cap &&
      safeAt(e, cx + (fwd + e.g.res) * ux, cy + (fwd + e.g.res) * uy)
    ) {
      fwd += e.g.res;
    }
    let back = 0;
    while (
      back + e.g.res <= cap &&
      safeAt(e, cx - (back + e.g.res) * ux, cy - (back + e.g.res) * uy)
    ) {
      back += e.g.res;
    }
    const length = fwd + back;
    if (!best || length > best.length) {
      best = {
        ax: cx - back * ux,
        ay: cy - back * uy,
        bx: cx + fwd * ux,
        by: cy + fwd * uy,
        length,
      };
    }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────────────
// The clearing loop
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The nearest grid cell to (px, py) satisfying `want`, searched outward in square rings.
 *
 * Outward rather than over the whole grid, because both callers ask this hundreds of times in the
 * endgame and the answer is almost always a few millimetres away. Once a ring produces a hit, one more
 * ring is scanned before answering — a square ring is not a circle, so the true nearest can be one ring
 * further out — and ties break on the lower index so the result never depends on scan order.
 */
function nearestCell(
  g: Grid,
  px: number,
  py: number,
  want: (index: number, x: number, y: number) => boolean,
  withinMm?: number,
): number {
  const ci = Math.round((px - g.x0) / g.res - 0.5);
  const cj = Math.round((py - g.y0) / g.res - 0.5);
  const maxRing =
    withinMm === undefined
      ? Math.max(g.nx, g.ny)
      : Math.min(Math.max(g.nx, g.ny), Math.ceil(withinMm / g.res));
  let best = -1;
  let bestD = Infinity;
  let grace = -1;
  for (let ring = 0; ring <= maxRing; ring++) {
    if (grace >= 0 && ring > grace) break;
    const i0 = ci - ring;
    const i1 = ci + ring;
    const j0 = cj - ring;
    const j1 = cj + ring;
    for (let j = j0; j <= j1; j++) {
      if (j < 0 || j >= g.ny) continue;
      const edge = j === j0 || j === j1;
      for (let i = i0; i <= i1; i += edge ? 1 : i1 - i0 || 1) {
        if (i < 0 || i >= g.nx) continue;
        const x = cellX(g, i);
        const y = cellY(g, j);
        if (!want(j * g.nx + i, x, y)) continue;
        const d = (x - px) * (x - px) + (y - py) * (y - py);
        if (d < bestD) {
          bestD = d;
          best = j * g.nx + i;
        }
      }
    }
    if (best >= 0 && grace < 0) grace = ring + 1;
  }
  return best;
}

/**
 * Nearest cell that still holds stock a cutter of this radius could take.
 *
 * NOT "stock the tool centre can stand on". The last material in a pocket is the band within one radius
 * of the wall — the tool centre can never go there, but the tool SWEEPS there from a centre further in,
 * which is exactly what `coverable` means. Seeding on `reach` instead ended the relocation loop with 3%
 * of an L-shaped pocket still standing and only one link spent, because every remaining cell failed a
 * test it was never supposed to take.
 */
function nearestWork(g: Grid, blocked: Uint8Array, px: number, py: number): number {
  return nearestCell(g, px, py, (k) => g.stock[k] === 1 && g.coverable[k] === 1 && !blocked[k]);
}

/** Take a whole patch out of consideration, not one cell of it. */
function blockDisc(g: Grid, blocked: Uint8Array, seed: number, r: number): void {
  const si = seed % g.nx;
  const sj = Math.floor(seed / g.nx);
  const span = Math.ceil(r / g.res);
  for (let dj = -span; dj <= span; dj++) {
    for (let di = -span; di <= span; di++) {
      const j = sj + dj;
      const i = si + di;
      if (i < 0 || i >= g.nx || j < 0 || j >= g.ny) continue;
      blocked[j * g.nx + i] = 1;
    }
  }
}

/**
 * A place to arrive next to `seed` WITHOUT cutting on the way in: the tool disc must be entirely in
 * already-cleared material, with stock just outside it. Landing anywhere else means the descent to depth
 * is a plunge into stock, which is the one thing this engine refuses to emit.
 */
function findArrival(e: Engine, seed: number): { x: number; y: number } | null {
  const g = e.g;
  const sx = cellX(g, seed % g.nx);
  const sy = cellY(g, Math.floor(seed / g.nx));
  const hit = nearestCell(
    g,
    sx,
    sy,
    (k, x, y) => {
      if (!g.reach[k]) return false;
      // Nothing under the cutter where it lands — otherwise the descent to depth is a plunge into stock.
      if (countStock(g, x, y, e.radius) !== 0) return false;
      // ...but something within a move or two of it, or the trip buys nothing.
      return countStock(g, x, y, e.radius + 1.5 * e.step) !== 0;
      // BOUNDED, and the bound is load-bearing rather than a speed trick. A landing on the far side of the
      // pocket satisfies both tests and is useless: the cutter retracts, crosses the work, and starts a
      // walk that has nothing to do with the material that prompted the trip. Left unbounded, a 70x50 mm
      // pocket with an island spent all five hundred of its links doing exactly that and came back 49%
      // uncut. Out of range means "there is no way in near here", which is what a fresh helix is for.
    },
    2 * e.radius + 3 * e.step,
  );
  if (hit < 0) return null;
  return { x: cellX(g, hit % g.nx), y: cellY(g, Math.floor(hit / g.nx)) };
}

/** The reachable cell with the most room around it, among those still carrying stock. Where a helix fits. */
function deepestWork(
  e: Engine,
  blocked: Uint8Array,
  near?: number,
): { x: number; y: number; clearance: number } | null {
  const g = e.g;
  let i0 = 0;
  let i1 = g.nx - 1;
  let j0 = 0;
  let j1 = g.ny - 1;
  if (near !== undefined) {
    const span = Math.ceil((4 * e.radius) / g.res);
    const ni = near % g.nx;
    const nj = Math.floor(near / g.nx);
    i0 = Math.max(0, ni - span);
    i1 = Math.min(g.nx - 1, ni + span);
    j0 = Math.max(0, nj - span);
    j1 = Math.min(g.ny - 1, nj + span);
  }
  let best: { x: number; y: number; clearance: number } | null = null;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const k = j * g.nx + i;
      if (!g.reach[k] || blocked[k]) continue;
      // Stock UNDER the cutter, not stock under its centre — same reason as `nearestWork`. The cheap
      // test first, because in a full pocket almost every reachable cell passes it.
      if (!g.stock[k] && countStock(g, cellX(g, i), cellY(g, j), e.radius) === 0) continue;
      const x = cellX(g, i);
      const y = cellY(g, j);
      const c = e.field.clearance(x, y);
      if (!best || c > best.clearance) best = { x, y, clearance: c };
    }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public entry point
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Clear a region at constant radial engagement.
 *
 * Throws rather than degrading: a tool too big for the region, an engagement fraction outside the window
 * the strategy is defined on, a region with no interior, a helix with nowhere to turn, a program that
 * would run for days. Every message names the input to change, because a toolpath that silently returns
 * an empty move list is a spindle running over stock it never touches.
 */
export function clearRegion(options: AdaptiveOptions): AdaptiveResult {
  const {
    region,
    toolDiameterMm: D,
    engagementFrac,
    depthMm,
    stepdownMm,
    topZMm = 0,
    entry = "helix",
  } = options;

  if (!(D > 0)) throw new Error("adaptive: toolDiameterMm must be positive");
  if (!(depthMm > 0)) throw new Error("adaptive: depthMm must be positive");
  if (!(stepdownMm > 0)) throw new Error("adaptive: stepdownMm must be positive");
  if (region.boundary.length < 3) {
    throw new Error("adaptive: the boundary needs at least three points to enclose anything");
  }
  if (engagementFrac < MIN_ENGAGEMENT_FRAC || engagementFrac > MAX_ENGAGEMENT_FRAC) {
    throw new Error(
      `adaptive: engagementFrac ${engagementFrac} is outside ${MIN_ENGAGEMENT_FRAC}–${MAX_ENGAGEMENT_FRAC} — below that the path length outruns the feed it buys, above it the engagement angle is past 78° and you want a conventional pocket at a shallow depth instead`,
    );
  }
  const rampAngleDeg = options.rampAngleDeg ?? 3;
  if (rampAngleDeg < MIN_RAMP_ANGLE_DEG || rampAngleDeg > MAX_RAMP_ANGLE_DEG) {
    throw new Error(
      `adaptive: rampAngleDeg ${rampAngleDeg} is outside ${MIN_RAMP_ANGLE_DEG}–${MAX_RAMP_ANGLE_DEG} — shallower is a plunge with extra steps, steeper buries the tool's dead centre`,
    );
  }
  const helixRadiusFrac = options.helixRadiusFrac ?? 0.45;
  if (!(helixRadiusFrac > 0 && helixRadiusFrac < 0.5)) {
    throw new Error(
      `adaptive: helixRadiusFrac ${helixRadiusFrac} must be between 0 and 0.5 — at or above half a diameter the helix leaves an uncut core standing in the middle of its own hole`,
    );
  }
  const safeZMm = options.safeZMm ?? topZMm + 5;
  if (safeZMm <= topZMm) {
    throw new Error(`adaptive: safeZMm ${safeZMm} must be above the stock top ${topZMm}`);
  }

  const radius = D / 2;
  const targetAe = engagementFrac * D;
  const res = options.resolutionMm ?? Math.min(D / 20, targetAe / 4);
  if (!(res > 0)) throw new Error("adaptive: resolutionMm must be positive");
  const step = options.stepMm ?? D * 0.15;
  if (!(step > 0)) throw new Error("adaptive: stepMm must be positive");
  const budget = options.maxCutMoves ?? MAX_CUT_MOVES;

  const field = new RegionField(region.boundary, region.islands ?? []);
  const area = regionArea(region);
  if (!(area > 0)) throw new Error("adaptive: the region encloses no area");

  // Refuse a runaway BEFORE building anything. Path length is area over engagement width, which is the
  // strategy's own arithmetic and needs no raster to evaluate.
  const levels = Math.ceil(depthMm / stepdownMm);
  const estimatedMoves = Math.ceil((area / targetAe / step) * levels);
  if (estimatedMoves > budget) {
    throw new Error(
      `adaptive: this region needs roughly ${estimatedMoves} cutting moves (${(area / targetAe / 1000).toFixed(1)} m of path per level across ${levels} levels), past the ${budget} ceiling — raise engagementFrac, raise stepdownMm, raise stepMm, or raise maxCutMoves if you really mean it`,
    );
  }

  const g = buildGrid(field, radius, res);
  let reachCells = 0;
  for (let k = 0; k < g.reach.length; k++) if (g.reach[k]) reachCells++;
  if (reachCells === 0) {
    // Report the widest point so the message is actionable rather than "no".
    let widest = 0;
    for (let j = 0; j < g.ny; j++) {
      for (let i = 0; i < g.nx; i++) {
        if (!g.stock[j * g.nx + i]) continue;
        const c = field.clearance(cellX(g, i), cellY(g, j));
        if (c > widest) widest = c;
      }
    }
    throw new Error(
      `adaptive: a Ø${D} mm cutter does not fit anywhere in this region — its widest point admits Ø${(2 * widest).toFixed(2)} mm. Use a smaller tool, or clear this feature with a profile pass instead of a pocket.`,
    );
  }

  const e: Engine = {
    g,
    field,
    radius,
    step,
    targetAe,
    maxTurn: options.maxTurnDeg ?? 85,
    candidates: 25,
    lookaheadR: radius + 3 * step,
    maxAirMoves: Math.ceil((4 * D) / step),
    minArcRadius: options.minArcRadiusMm ?? 0,
    stepFloor: Math.max(res / 2, (res * res) / targetAe),
    budget,
    plan: [],
    cutMoves: 0,
  };
  if (!(e.maxTurn > 0 && e.maxTurn <= 90)) {
    throw new Error("adaptive: maxTurnDeg must be in (0, 90] — past 90 a 'turn' is a reversal");
  }
  if (options.minArcRadiusMm !== undefined) {
    if (!(options.minArcRadiusMm > 0)) {
      throw new Error("adaptive: minArcRadiusMm must be positive");
    }
    // Judged at the ORDINARY move length, not at the floor. A shortened move turning less is the
    // constraint working; an ordinary move that cannot turn is a path that can only go straight, and this
    // strategy has nothing left to steer with.
    const turn = ((step / options.minArcRadiusMm) * 180) / Math.PI;
    if (turn < 5) {
      throw new Error(
        `adaptive: minArcRadiusMm ${options.minArcRadiusMm} leaves only ${turn.toFixed(1)}° of turn on a ${step.toFixed(2)} mm move — the path could not curl away from anything. Raise stepMm, or accept a tighter radius.`,
      );
    }
  }

  const warnings: string[] = [];
  const blocked = new Uint8Array(g.nx * g.ny);
  const stepdownPerLevel = Math.min(stepdownMm, depthMm);

  // ── first entry ──────────────────────────────────────────────────────────
  const openEntry = (seedIdx?: number): WalkPose | null => {
    const spot = deepestWork(e, blocked, seedIdx);
    if (!spot) return null;
    if (entry === "helix") {
      const helixR = Math.min(helixRadiusFrac * D, spot.clearance - radius - GOUGE_MARGIN_MM);
      if (helixR < 0.1 * D) return null;
      return emitHelix(e, spot.x, spot.y, helixR, stepdownPerLevel, rampAngleDeg);
    }
    const run = longestClearRun(e, spot.x, spot.y);
    if (!run || run.length < 1.2 * D) return null;
    return emitRamp(e, run.ax, run.ay, run.bx, run.by, stepdownPerLevel, rampAngleDeg);
  };

  const first = openEntry();
  if (!first) {
    const spot = deepestWork(e, blocked);
    const room = spot ? (2 * spot.clearance).toFixed(2) : "0";
    throw new Error(
      entry === "helix"
        ? `adaptive: no point in this region has room for a Ø${D} mm cutter plus a helix — the widest point admits Ø${room} mm and a helix needs Ø${(D + 0.2 * D).toFixed(2)} mm. Pass entry:"ramp", lower helixRadiusFrac, or use a smaller tool.`
        : `adaptive: no straight run in this region is long enough to ramp a Ø${D} mm cutter down (${(1.2 * D).toFixed(1)} mm needed). Use a smaller tool, or pre-drill and start in the hole.`,
    );
  }
  let entries = 1;
  let relocations = 0;
  walk(e, first);

  // ── relocate until the reachable stock is gone ───────────────────────────
  while (g.remaining > 0) {
    const seed = nearestWork(
      g,
      blocked,
      e.plan[e.plan.length - 1]?.x ?? 0,
      e.plan[e.plan.length - 1]?.y ?? 0,
    );
    if (seed < 0) break;

    const arrival = findArrival(e, seed);
    let cleared = 0;
    if (arrival) {
      if (relocations >= MAX_RELOCATIONS) {
        warnings.push(
          `stopped after ${MAX_RELOCATIONS} repositioning links with ${(g.remaining * g.cellArea).toFixed(1)} mm² still uncut — the region is fragmenting at this engagement; try a larger engagementFrac or a smaller tool`,
        );
        break;
      }
      relocations++;
      e.plan.push({ k: "travel", x: arrival.x, y: arrival.y });
      e.plan.push({ k: "descend", x: arrival.x, y: arrival.y });
      const [tx, ty] = tangentHeading(e, arrival.x, arrival.y);
      cleared = walk(e, { x: arrival.x, y: arrival.y, dx: tx, dy: ty });
    } else {
      if (entries >= MAX_RE_ENTRIES) {
        warnings.push(
          `stopped after ${MAX_RE_ENTRIES} entries with ${(g.remaining * g.cellArea).toFixed(1)} mm² still uncut — the remaining stock is in disconnected slivers that each need their own helix`,
        );
        break;
      }
      const pose = openEntry(seed);
      if (!pose) {
        // No way in here. Blacklist the whole disc so the next pass does not pick a neighbour of it.
        blockDisc(g, blocked, seed, radius);
        continue;
      }
      entries++;
      cleared = walk(e, pose);
    }

    if (cleared === 0) {
      // The link did no work. Blacklist the whole PATCH, not the one cell: its neighbours are the same
      // sliver and would each buy another retract. Blacklisting a single cell let a 70x50 mm pocket churn
      // through three hundred links without the remaining area moving at all.
      blockDisc(g, blocked, seed, radius);
    }
  }

  // ── materialize the plan at every Z level ────────────────────────────────
  const moves: AdaptiveMove[] = [];
  let cutLengthMm = 0;
  let lastX = e.plan[0]?.x ?? 0;
  let lastY = e.plan[0]?.y ?? 0;

  for (let level = 0; level < levels; level++) {
    const zPrev = level === 0 ? topZMm : topZMm - Math.min(depthMm, level * stepdownMm);
    const zLevel = topZMm - Math.min(depthMm, (level + 1) * stepdownMm);
    for (const m of e.plan) {
      switch (m.k) {
        case "travel": {
          moves.push({ kind: "rapid", x: lastX, y: lastY, z: safeZMm });
          moves.push({ kind: "rapid", x: m.x, y: m.y, z: safeZMm });
          break;
        }
        case "approach": {
          moves.push({ kind: "rapid", x: m.x, y: m.y, z: zPrev });
          break;
        }
        case "descend": {
          moves.push({ kind: "rapid", x: m.x, y: m.y, z: zLevel });
          break;
        }
        case "entry": {
          moves.push({
            kind: "plunge",
            x: m.x,
            y: m.y,
            z: zPrev + (zLevel - zPrev) * m.t,
          });
          cutLengthMm += Math.hypot(m.x - lastX, m.y - lastY);
          break;
        }
        case "cut": {
          moves.push({ kind: "cut", x: m.x, y: m.y, z: zLevel, engagementMm: m.ae });
          cutLengthMm += Math.hypot(m.x - lastX, m.y - lastY);
          break;
        }
      }
      lastX = m.x;
      lastY = m.y;
    }
  }
  moves.push({ kind: "rapid", x: lastX, y: lastY, z: safeZMm });

  // The invariant, checked on real output rather than asserted in prose: no descending move may have zero
  // XY travel. If this ever fires it is a bug in this file, not in the caller's input.
  for (let i = 1; i < moves.length; i++) {
    const m = moves[i]!;
    const p = moves[i - 1]!;
    if (m.kind !== "plunge") continue;
    if (Math.hypot(m.x - p.x, m.y - p.y) < 1e-9 && m.z < p.z) {
      throw new Error(
        "adaptive: internal invariant broken — a plunge move descends with no XY travel, which is the vertical plunge this engine exists not to emit",
      );
    }
  }

  // ── the measurement ──────────────────────────────────────────────────────
  const aes: number[] = [];
  for (const m of moves)
    if (m.kind === "cut" && m.engagementMm !== undefined) aes.push(m.engagementMm);
  const sorted = [...aes].sort((a, b) => a - b);
  const p95 =
    sorted.length === 0
      ? 0
      : sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))]!;
  const engagement: EngagementReport = {
    targetMm: targetAe,
    targetFrac: engagementFrac,
    maxMm: sorted.length === 0 ? 0 : sorted[sorted.length - 1]!,
    meanMm: aes.length === 0 ? 0 : aes.reduce((s, v) => s + v, 0) / aes.length,
    p95Mm: p95,
    overTargetMoves: aes.filter((v) => v > targetAe * (1 + OVER_TARGET_TOLERANCE)).length,
    cutMoves: aes.length,
  };

  // Tightest turn actually emitted, from the moves themselves. Consecutive cutting segments; the radius
  // implied by turning `theta` over an arc of length `len` is `len / theta`.
  let minArcRadiusMm = Infinity;
  for (let i = 2; i < moves.length; i++) {
    const a = moves[i - 2]!;
    const b = moves[i - 1]!;
    const c = moves[i]!;
    if (b.kind === "rapid" || c.kind === "rapid") continue;
    const ux = b.x - a.x;
    const uy = b.y - a.y;
    const vx = c.x - b.x;
    const vy = c.y - b.y;
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu < 1e-9 || lv < 1e-9) continue;
    const cosT = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)));
    const theta = Math.acos(cosT);
    if (theta < 1e-6) continue;
    const r = lv / theta;
    if (r < minArcRadiusMm) minArcRadiusMm = r;
  }

  let unreachableCells = 0;
  for (let k = 0; k < g.stock.length; k++) {
    if (g.coverable[k]) continue;
    // A region cell no tool position covers. `stock` still holds the original region here because
    // clearDisc can never have reached it.
    if (g.stock[k]) unreachableCells++;
  }
  const uncutAreaMm2 = g.remaining * g.cellArea;
  // A toolpath that quietly leaves a third of the pocket standing is worse than no toolpath: the next
  // operation is cut against stock that was supposed to be gone. Past a tenth this is a refusal, not a
  // note — and the causes are few enough to name.
  if (uncutAreaMm2 > 0.1 * area) {
    throw new Error(
      `adaptive: this path would leave ${uncutAreaMm2.toFixed(0)} mm² of ${area.toFixed(0)} mm² (${((100 * uncutAreaMm2) / area).toFixed(0)}%) uncut — the region fragments into pieces the cutter cannot work at these settings. ${
        options.minArcRadiusMm !== undefined
          ? `minArcRadiusMm ${options.minArcRadiusMm} is the first thing to relax: the tight curl is how the path reaches into a corner.`
          : "Raise engagementFrac, or use a smaller tool."
      }`,
    );
  }
  if (uncutAreaMm2 > 0.02 * area) {
    warnings.push(
      `${uncutAreaMm2.toFixed(1)} mm² of reachable stock (${((100 * uncutAreaMm2) / area).toFixed(1)}%) was left uncut — inspect the path before running it`,
    );
  }
  // The guarantee is geometric, not magical: a channel narrower than about two diameters has nowhere for
  // the path to curl, so the cutter is committed to whatever the walls give it. Say so rather than let a
  // caller read a max engagement five times target and assume the engine is broken.
  if (engagement.maxMm > 1.5 * targetAe) {
    warnings.push(
      `radial engagement peaked at ${engagement.maxMm.toFixed(2)} mm against a ${targetAe.toFixed(2)} mm target (p95 ${engagement.p95Mm.toFixed(2)} mm) — somewhere in this region the cutter had no room to curl away, which is what a channel narrower than about two diameters looks like. Feed for the peak or use a smaller cutter there.`,
    );
  }
  if (stepdownMm > 3 * D) {
    warnings.push(
      `a ${stepdownMm} mm stepdown is more than 3x the ${D} mm cutter — adaptive buys depth, but not more than the flute length, and chip evacuation ends the argument`,
    );
  }

  return {
    moves,
    engagement,
    levels,
    entry,
    entries,
    relocations,
    cutLengthMm,
    minArcRadiusMm: Number.isFinite(minArcRadiusMm) ? minArcRadiusMm : 0,
    unreachableAreaMm2: unreachableCells * g.cellArea,
    uncutAreaMm2,
    resolutionMm: res,
    stepMm: step,
    warnings,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// G-code
// ─────────────────────────────────────────────────────────────────────────────

export interface AdaptiveGcodeParams {
  /** Comment the program opens with — normally the file name, so an operator can tell what it cuts. */
  header: string;
  spindleRpm: number;
  /**
   * Cutting feed, mm/min. A plain number ON PURPOSE: it comes from `./feeds` (or from the shop's own
   * table, or from the tooling catalogue), and this module recomputing it would be a second opinion
   * nobody asked for.
   */
  feedMmPerMin: number;
  /** Feed while ramping or helixing down, mm/min. Must not exceed the cutting feed. */
  plungeFeedMmPerMin: number;
}

const f3 = (n: number): string => (Object.is(n, -0) ? 0 : n).toFixed(3);

/**
 * The toolpath as G-code, in the dialect `packages/applets/lasers/src/emit.ts` and `planarCam.ts` already
 * speak: `G21` millimetres, `G90` absolute, rapid to the start at safe Z, `M3 S` to start the spindle,
 * `G1 … F` under feed, `M5`, `M2`.
 *
 * Everything is `G1`, including the helix. `G2`/`G3` with `K`/`J` would be shorter and smoother, but the
 * existing dialect has never emitted an arc, and a controller that mis-reads an arc plane turns a helix
 * into a full-depth straight line through the wall. A discretized helix at 32 segments a turn is within
 * half a percent of the circle and is the same instruction every other emitter in this tree writes.
 *
 * Refuses a plunge feed above the cutting feed for the reason `deployments/platform/cloudflare/api-worker/src/cam-params.ts` gives: the
 * tool's centre has no cutting edge, so descending faster than it cuts sideways drives its dead centre
 * into solid stock.
 */
export function adaptiveGcode(result: AdaptiveResult, params: AdaptiveGcodeParams): string {
  if (!(params.feedMmPerMin > 0)) throw new Error("adaptive: feedMmPerMin must be positive");
  if (!(params.plungeFeedMmPerMin > 0))
    throw new Error("adaptive: plungeFeedMmPerMin must be positive");
  if (!(params.spindleRpm > 0)) throw new Error("adaptive: spindleRpm must be positive");
  if (params.plungeFeedMmPerMin > params.feedMmPerMin) {
    throw new Error(
      `adaptive: plungeFeedMmPerMin ${params.plungeFeedMmPerMin} is faster than the cutting feed ${params.feedMmPerMin} — an endmill's centre has no cutting edge, so descending faster than it cuts sideways drives its dead centre into solid stock`,
    );
  }

  const lines: string[] = [
    `; ${result.entry === "helix" ? "helical" : "ramped"} entry · ${result.levels} level${result.levels === 1 ? "" : "s"} · ${result.entries} entr${result.entries === 1 ? "y" : "ies"} · ${result.relocations} link${result.relocations === 1 ? "" : "s"}`,
    `; radial engagement target ${result.engagement.targetMm.toFixed(3)} mm (${(100 * result.engagement.targetFrac).toFixed(1)}% of diameter) · achieved mean ${result.engagement.meanMm.toFixed(3)} p95 ${result.engagement.p95Mm.toFixed(3)} max ${result.engagement.maxMm.toFixed(3)} mm`,
    ...result.warnings.map((w) => `; warning: ${w}`),
    "G21",
    "G90",
  ];
  lines.unshift(`; ${params.header}`);

  let spindleOn = false;
  let prev: AdaptiveMove | null = null;
  for (const m of result.moves) {
    switch (m.kind) {
      case "rapid": {
        lines.push(`G0 X${f3(m.x)} Y${f3(m.y)} Z${f3(m.z)}`);
        break;
      }
      case "plunge": {
        if (prev && Math.hypot(m.x - prev.x, m.y - prev.y) < 1e-9 && m.z < prev.z) {
          throw new Error(
            "adaptive: refusing to emit a vertical plunge into stock — an endmill's centre cannot bore its own hole",
          );
        }
        if (!spindleOn) {
          lines.push(`M3 S${Math.round(params.spindleRpm)}`);
          spindleOn = true;
        }
        lines.push(`G1 X${f3(m.x)} Y${f3(m.y)} Z${f3(m.z)} F${f3(params.plungeFeedMmPerMin)}`);
        break;
      }
      case "cut": {
        if (!spindleOn) {
          lines.push(`M3 S${Math.round(params.spindleRpm)}`);
          spindleOn = true;
        }
        lines.push(`G1 X${f3(m.x)} Y${f3(m.y)} Z${f3(m.z)} F${f3(params.feedMmPerMin)}`);
        break;
      }
    }
    prev = m;
  }
  if (spindleOn) lines.push("M5");
  lines.push("M2");
  return `${lines.join("\n")}\n`;
}
