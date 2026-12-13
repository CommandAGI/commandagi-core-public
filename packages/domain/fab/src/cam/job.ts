/**
 * THE 2D MILLING JOB — the caller `adaptive.ts` and `tabs.ts` did not have.
 *
 * The PLANNING half of both engines was reachable and the EMITTING half was not, which is a worse state
 * than either being missing. `MachiningPanel` calls `clearRegion` and `planTabs` to preview an operation
 * — so the workspace could show you a constant-engagement path and where the part would be held — and
 * `adaptiveGcode` and `tabbedPass`, the two functions that turn those plans into a program, had ZERO
 * callers anywhere in the tree. You could look at the cut and not make it.
 *
 * Two implementations of an idea are defensible while the boundary between them is enforced and VISIBLE
 * (`docs/records/decisions/2026-08-20-two-adaptive-clearers-is-one-boundary-not-a-duplicate.md`). An engine
 * that can only be previewed is neither: it is a second version of a capability, free to drift from the
 * one that actually runs, and nothing exercises the part of it that a machine would execute.
 *
 * ## What decides which engine, restated where it is executed
 *
 * **Is there a solid?** A job that starts from a `.step` or a 3D document's body goes to `/fab/cam`, because
 * the operation has to reason about B-rep faces and real Z depths, and FreeCAD is the only thing here
 * that can. A job that starts from a 2D REGION — a nest, a face selection, an imported outline — comes
 * here, because there is no solid to hand FreeCAD and shipping one to a Lambda to clear a rectangle
 * would be absurd. Every PREVIEW comes here whatever the job is, because a preview that needs a network
 * round trip is not a preview.
 *
 * Neither is a fallback for the other, and this module implements no path to the other one. If a job
 * has a solid and the CAM service is unconfigured the answer is "the CAM service is not available" —
 * not a silent 2D clear of the model's shadow, which is exactly the quiet-wrong this codebase refuses
 * everywhere else.
 *
 * ## The two operations, and why they are the two
 *
 * `pocket` removes material inside a boundary; `profile` cuts a part free along one. They are the whole
 * of 2D milling, and they are also the two that need the two engines: a pocket wants constant
 * engagement, and a profile wants tabs, because the last pass of a profile is the one that releases the
 * part into the cutter.
 *
 * ## Feeds are joined, not invented
 *
 * The numbers come from `./feeds` — one evaluation per operation, from the tool, the material and the
 * machine's ceilings — and the result is reported alongside the program rather than baked into it
 * silently. A caller may state its own and they are used as stated: a shop overrides a table for good
 * reasons. What it may not do is get a program with no numbers attached, because a G-code file that
 * looks fine and a spindle that stalls in the first pass is what silence buys. `machining` then reports
 * the cut the program makes: the stated numbers, and the chip load, removal rate and power they give.
 *
 * ## An override replaces a table, never the machine
 *
 * A stated spindle speed or feed is held to `limits`, the machine's declared bounds, and one past them
 * throws: the override, its number, the bound and its number. It is not clamped, because a stated number
 * is never silently replaced, and it is not passed on, because the machine cannot do it. A number that is
 * not positive throws too, since a profile would otherwise emit it. A plunge override needs no check of
 * its own: it stays under the cutting feed, and the cutting feed is under the ceiling. No limit stated is
 * no refusal.
 *
 * ## A program stays inside the machine
 *
 * `limits.travelMm` is the machine's travel, and a job whose toolpath spans more on any axis throws: the
 * axis, the span and the travel. The span is of the cutter's centre, which is what the axes move, from the
 * clearance height to the bottom of the cut. Only a span can be held here: where the work zero sits is set
 * at the machine, so a program that fits can still start too near an end stop. No travel stated is no
 * refusal, because a ceiling nobody wrote is not a number to guess. `/fab/cam` is the other engine and
 * does not pass through here.
 */
import { adaptiveGcode, clearRegion, type AdaptiveResult, type ClearingRegion } from "./adaptive";
import { evaluateCut, type CutResult, type MachineLimits } from "./feeds";
import { planTabs, tabbedLengthMm, tabbedPass, type TabPlan, type TabSpec } from "./tabs";

export type { ClearingRegion, TabSpec };

/** The tool doing the cutting. Same shape `./feeds` takes, restated so a caller needs one import. */
export interface JobTool {
  diameterMm: number;
  flutes: number;
  material?: "carbide" | "hss";
}

export interface JobStock {
  materialId: string;
  /** Z of the stock surface. Default 0. */
  topZMm?: number;
  /** Thickness of the stock, mm — how far a `profile` must cut to release the part. */
  thicknessMm: number;
}

/** Numbers the caller states instead of deriving. Each one is used AS STATED, or refused when it is past
 *  the machine's declared limits; none is a hint. */
export interface JobOverrides {
  spindleRpm?: number;
  feedMmPerMin?: number;
  /** Plunge/ramp feed. Defaults to a third of the cutting feed — never above it. */
  plungeFeedMmPerMin?: number;
  /** Axial depth per pass, mm. Defaults per operation: a pocket takes the tool's diameter (that is what
   *  constant engagement buys), a profile takes half of it. */
  stepdownMm?: number;
}

/** What a job is held to: the feeds engine's ceilings, and the machine's travel, [x, y, z] mm. */
export interface JobLimits extends MachineLimits {
  travelMm?: readonly [number, number, number];
}

export interface PocketJob {
  op: "pocket";
  region: ClearingRegion;
  tool: JobTool;
  stock: JobStock;
  /** How deep to clear below the stock top, mm. Defaults to the full thickness (a through pocket). */
  depthMm?: number;
  /** Target radial engagement as a fraction of diameter. Default 0.1 — what most posts ship with. */
  engagementFrac?: number;
  limits?: JobLimits;
  overrides?: JobOverrides;
  /** Passed through to `clearRegion` — the declared approximation, not a safety knob. */
  resolutionMm?: number;
  minArcRadiusMm?: number;
  entry?: "helix" | "ramp";
  header?: string;
}

export interface ProfileJob {
  op: "profile";
  /** The closed outline to cut along. Already offset by the caller: this module cuts ON the loop it is
   *  given, and inventing a cutter-compensation side is how a part comes out one diameter small. */
  loop: readonly (readonly [number, number])[];
  tool: JobTool;
  stock: JobStock;
  /** Holding tabs. Absent means NO tabs, which is correct for a part that is clamped or taped down —
   *  and is a choice the caller makes, not one this module makes for it. */
  tabs?: TabSpec;
  /** Clearance height for rapids, mm above the stock top. Default 5. */
  safeZMm?: number;
  limits?: JobLimits;
  overrides?: JobOverrides;
  header?: string;
}

export type MillingJob = PocketJob | ProfileJob;

export interface JobResult {
  /**
   * WHICH ENGINE PRODUCED THIS. Always `"local"` here, and present rather than implied because the
   * obligation the boundary decision creates is that a workspace can SAY: the two engines' guarantees
   * differ, ours reports measured engagement and FreeCAD's reports `unvalidated: true`.
   */
  engine: "local";
  op: MillingJob["op"];
  gcode: string;
  /** The feeds evaluation of this program: its numbers are the ones it runs at, derived or stated. */
  machining: CutResult;
  /** Depth passes the program makes. */
  passes: number;
  /** Total XY distance under feed, mm — what the cut costs in time at the programmed feed. */
  cutLengthMm: number;
  /** `pocket` only: the measurement the adaptive engine exists to make. */
  engagement?: AdaptiveResult["engagement"];
  /** `profile` only: where the part is held while it is cut free. */
  tabs?: { plan: TabPlan; heldMm: number };
  warnings: string[];
}

const f3 = (n: number): string => (Object.is(n, -0) ? 0 : n).toFixed(3);

/**
 * Resolve the numbers for one operation.
 *
 * The width of cut handed to `./feeds` is the RADIAL ENGAGEMENT, not the tool diameter, because that is
 * what the engagement-controlled path actually takes — quoting a slot's feed for a 10%-engagement path
 * would leave most of the machine's capability unused, and quoting it the other way round breaks
 * cutters.
 */
function resolveFeeds(
  tool: JobTool,
  stock: JobStock,
  depthOfCutMm: number,
  widthOfCutMm: number,
  limits: MachineLimits | undefined,
  overrides: JobOverrides | undefined,
): { machining: CutResult; spindleRpm: number; feed: number; plungeFeed: number } {
  holdOverrides(overrides, limits);
  const request = {
    tool: {
      diameterMm: tool.diameterMm,
      flutes: tool.flutes,
      material: tool.material ?? "carbide",
    },
    materialId: stock.materialId,
    depthOfCutMm,
    widthOfCutMm,
  } as const;
  const derived = evaluateCut({ ...request, limits });
  const spindleRpm = overrides?.spindleRpm ?? derived.spindleRpm;
  const feed = overrides?.feedMmPerMin ?? derived.feedMmPerMin;
  const rpmStated = overrides?.spindleRpm !== undefined;
  const feedStated = overrides?.feedMmPerMin !== undefined;
  // The stated numbers go back through the same arithmetic as a surface speed and a chip load, so the
  // report and its warnings describe the program. Only the power rating is passed: nothing here may clamp.
  const machining: CutResult =
    rpmStated || feedStated
      ? {
          ...evaluateCut({
            ...request,
            surfaceSpeedMPerMin: (Math.PI * tool.diameterMm * spindleRpm) / 1000,
            chipLoadMm: feed / (tool.flutes * spindleRpm),
            limits: { spindlePowerKw: limits?.spindlePowerKw },
          }),
          spindleRpm,
          feedMmPerMin: feed,
          limits: derived.limits.filter((l) => !(l === "clamped_feed_max" ? feedStated : rpmStated)),
        }
      : derived;
  // A third of the cutting feed is the shop default, and the ceiling is not a style choice: an
  // endmill's centre has no cutting edge, so descending faster than it cuts sideways drives its dead
  // centre into solid stock. `adaptiveGcode` refuses it too — this keeps the refusal from being the
  // first thing a caller hears about a number it did not set.
  const plungeFeed = Math.min(overrides?.plungeFeedMmPerMin ?? feed / 3, feed);
  return { machining, spindleRpm, feed, plungeFeed };
}

/** A stated number the machine's declared bounds refuse. `message` is the refusal's words, shared by `planJob` and the cloud door. */
export interface CeilingRefusal {
  field: "spindleRpm" | "feedMmPerMin";
  message: string;
}

/**
 * Every stated number past a declared bound of the machine, in the words both doors use. Written so that NaN is
 * refused too. A bound nobody stated holds nothing.
 */
export function overrideRefusals(
  overrides: { spindleRpm?: number; feedMmPerMin?: number } | undefined,
  limits: { maxSpindleRpm?: number; minSpindleRpm?: number; maxFeedMmPerMin?: number } | undefined,
): CeilingRefusal[] {
  const { spindleRpm, feedMmPerMin } = overrides ?? {};
  const { maxSpindleRpm, minSpindleRpm, maxFeedMmPerMin } = limits ?? {};
  const change = (name: string): string => `state a number the machine can do, or leave ${name} out for the feeds engine's`;
  const out: CeilingRefusal[] = [];
  for (const [field, stated] of [["spindleRpm", spindleRpm], ["feedMmPerMin", feedMmPerMin]] as const) {
    if (stated !== undefined && !(stated > 0)) out.push({ field, message: `overrides.${field} ${stated} must be positive` });
  }
  if (out.length) return out;
  if (spindleRpm !== undefined && maxSpindleRpm !== undefined && spindleRpm > maxSpindleRpm) {
    out.push({ field: "spindleRpm", message: `overrides.spindleRpm ${spindleRpm} is over the machine's maxSpindleRpm ${maxSpindleRpm}: ${change("spindleRpm")}` });
  }
  if (spindleRpm !== undefined && minSpindleRpm !== undefined && spindleRpm < minSpindleRpm) {
    out.push({ field: "spindleRpm", message: `overrides.spindleRpm ${spindleRpm} is under the machine's minSpindleRpm ${minSpindleRpm}: ${change("spindleRpm")}` });
  }
  if (feedMmPerMin !== undefined && maxFeedMmPerMin !== undefined && feedMmPerMin > maxFeedMmPerMin) {
    out.push({ field: "feedMmPerMin", message: `overrides.feedMmPerMin ${feedMmPerMin} is over the machine's maxFeedMmPerMin ${maxFeedMmPerMin}: ${change("feedMmPerMin")}` });
  }
  return out;
}

/** Throws on the first refusal of {@link overrideRefusals}. */
function holdOverrides(overrides: JobOverrides | undefined, limits: MachineLimits | undefined): void {
  const [first] = overrideRefusals(overrides, limits);
  if (first) throw new Error(`job: ${first.message}`);
}

/**
 * Throws when the moves span more of an axis than the machine travels. No travel stated: nothing to hold. The one
 * rule: `planJob` holds its own toolpath with it, and the `/fab/cam` route holds the CAM service's program with it.
 */
export function holdTravel(moves: Iterable<{ x: number; y: number; z: number }>, travel: JobLimits["travelMm"]): void {
  if (!travel) return;
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { x, y, z } of moves) {
    [x, y, z].forEach((v, axis) => {
      low[axis] = Math.min(low[axis]!, v);
      high[axis] = Math.max(high[axis]!, v);
    });
  }
  travel.forEach((reach, axis) => {
    const span = high[axis]! - low[axis]!;
    // The comparison is at the program's own precision: a span that rounds to the travel is the travel.
    if (Number(span.toFixed(3)) > reach) {
      throw new Error(`job: the toolpath spans ${f3(span)} mm along ${"XYZ"[axis]}, and the machine travels ${reach} mm`);
    }
  });
}

/**
 * The points a G-code program moves to, in mm, for a program from a CAM service: absolute or incremental
 * (G90/G91), millimetres or inches (G21/G20). An arc counts by its end point, as the service writes its
 * arcs between points on the cut.
 */
export function gcodeMoves(program: string): { x: number; y: number; z: number }[] {
  const at = [0, 0, 0];
  const out: { x: number; y: number; z: number }[] = [];
  let relative = false;
  let scale = 1;
  let moving = false;
  for (const raw of program.split("\n")) {
    const line = raw.replace(/\(.*?\)|;.*$/g, "").toUpperCase();
    for (const [, g] of line.matchAll(/G0*(\d+)(?!\d|\.)/g)) {
      const code = Number(g);
      if (code === 90) relative = false;
      else if (code === 91) relative = true;
      else if (code === 20) scale = 25.4;
      else if (code === 21) scale = 1;
      if (code <= 3) moving = true;
      else if (code === 38 || code === 80 || code === 81 || code === 83) moving = false;
    }
    if (!moving) continue;
    let moved = false;
    for (const [, axis, value] of line.matchAll(/([XYZ])\s*(-?\d*\.?\d+)/g)) {
      const i = "XYZ".indexOf(axis!);
      at[i] = relative ? at[i]! + Number(value) * scale : Number(value) * scale;
      moved = true;
    }
    if (moved) out.push({ x: at[0]!, y: at[1]!, z: at[2]! });
  }
  return out;
}

function runPocket(job: PocketJob): JobResult {
  const engagementFrac = job.engagementFrac ?? 0.1;
  const depthMm = job.depthMm ?? job.stock.thicknessMm;
  const stepdownMm = job.overrides?.stepdownMm ?? job.tool.diameterMm;
  const { machining, spindleRpm, feed, plungeFeed } = resolveFeeds(
    job.tool,
    job.stock,
    stepdownMm,
    engagementFrac * job.tool.diameterMm,
    job.limits,
    job.overrides,
  );
  const cleared = clearRegion({
    region: job.region,
    toolDiameterMm: job.tool.diameterMm,
    engagementFrac,
    depthMm,
    stepdownMm,
    topZMm: job.stock.topZMm ?? 0,
    resolutionMm: job.resolutionMm,
    minArcRadiusMm: job.minArcRadiusMm,
    entry: job.entry,
  });
  holdTravel(cleared.moves, job.limits?.travelMm);
  return {
    engine: "local",
    op: "pocket",
    gcode: adaptiveGcode(cleared, {
      header: job.header ?? `pocket · ${job.tool.diameterMm} mm · ${job.stock.materialId}`,
      spindleRpm,
      feedMmPerMin: feed,
      plungeFeedMmPerMin: plungeFeed,
    }),
    machining,
    passes: cleared.levels,
    cutLengthMm: cleared.cutLengthMm,
    engagement: cleared.engagement,
    warnings: [...machining.warnings, ...cleared.warnings],
  };
}

function runProfile(job: ProfileJob): JobResult {
  const topZ = job.stock.topZMm ?? 0;
  const safeZ = topZ + (job.safeZMm ?? 5);
  const stepdown = job.overrides?.stepdownMm ?? job.tool.diameterMm / 2;
  if (!(stepdown > 0)) throw new Error("job: stepdown must be positive");
  if (!(job.stock.thicknessMm > 0)) throw new Error("job: stock thickness must be positive");
  // A profile is a slot: both flanks of the cutter are engaged, so the width of cut is the full
  // diameter and the feed that comes back is the conservative one. That is the correct conservatism
  // here and the wrong one for a pocket, which is why the two operations ask separately.
  const { machining, spindleRpm, feed, plungeFeed } = resolveFeeds(
    job.tool,
    job.stock,
    stepdown,
    job.tool.diameterMm,
    job.limits,
    job.overrides,
  );

  // Tabs lift within the cut and stay on the loop, so the loop, the clearance height and the bottom of the cut
  // are the whole span.
  const bottomZ = topZ - job.stock.thicknessMm;
  holdTravel(job.loop.flatMap(([x, y]) => [{ x, y, z: safeZ }, { x, y, z: bottomZ }]), job.limits?.travelMm);

  const passes = Math.ceil(job.stock.thicknessMm / stepdown);
  const plan = job.tabs
    ? planTabs(job.loop, job.tabs)
    : { tabs: [], perimeterMm: 0, warnings: [] as string[] };

  const lines: string[] = [
    `; ${job.header ?? `profile · ${job.tool.diameterMm} mm · ${job.stock.materialId}`}`,
    `; ${passes} pass${passes === 1 ? "" : "es"} at ${f3(stepdown)} mm through ${f3(job.stock.thicknessMm)} mm stock`,
    ...(job.tabs
      ? [
          `; ${plan.tabs.length} tab${plan.tabs.length === 1 ? "" : "s"} · ${f3(job.tabs.lengthMm)} mm long · ${f3(job.tabs.heightMm)} mm of stock left under each`,
        ]
      : ["; NO TABS — the part comes free on the last pass; it must be clamped or taped"]),
    ...plan.warnings.map((w) => `; warning: ${w}`),
    "G21",
    "G90",
  ];

  let cutLengthMm = 0;
  let prev: { x: number; y: number } | null = null;
  let spindleOn = false;
  for (let pass = 1; pass <= passes; pass++) {
    const depthZ = Math.max(topZ - job.stock.thicknessMm, topZ - pass * stepdown);
    // A tab exists only where the cut would otherwise break through — on a pass that stops short of
    // the tab's top there is nothing to lift over, and lifting anyway would leave a bump on every pass.
    // Measured UP FROM THE BOTTOM OF THE CUT, which is how `TabSpec.heightMm` is defined and the
    // reason it does not change when the stock does.
    const tabTopZ = job.tabs ? topZ - job.stock.thicknessMm + job.tabs.heightMm : depthZ;
    const tabsApply = !!job.tabs && depthZ < tabTopZ;
    const moves = tabsApply
      ? tabbedPass(job.loop, plan, depthZ, tabTopZ)
      : job.loop.map(([x, y]) => ({ x, y, z: depthZ, overTab: false }));
    // Close the loop: `tabbedPass` and the raw loop both stop at the last vertex.
    const closed = [...moves, { ...moves[0]!, z: moves[0]!.z }];

    lines.push(`G0 Z${f3(safeZ)}`);
    lines.push(`G0 X${f3(closed[0]!.x)} Y${f3(closed[0]!.y)}`);
    if (!spindleOn) {
      lines.push(`M3 S${Math.round(spindleRpm)}`);
      spindleOn = true;
    }
    lines.push(`G1 Z${f3(closed[0]!.z)} F${f3(plungeFeed)}`);
    prev = { x: closed[0]!.x, y: closed[0]!.y };
    for (const m of closed.slice(1)) {
      lines.push(`G1 X${f3(m.x)} Y${f3(m.y)} Z${f3(m.z)} F${f3(feed)}`);
      cutLengthMm += Math.hypot(m.x - prev.x, m.y - prev.y);
      prev = { x: m.x, y: m.y };
    }
  }
  lines.push(`G0 Z${f3(safeZ)}`, "M5", "M2", "");

  return {
    engine: "local",
    op: "profile",
    gcode: lines.join("\n"),
    machining,
    passes,
    cutLengthMm,
    ...(job.tabs ? { tabs: { plan, heldMm: tabbedLengthMm(plan) } } : {}),
    warnings: [
      ...machining.warnings,
      ...plan.warnings,
      ...(job.tabs
        ? []
        : [
            "no holding tabs: the part is released on the final pass and must be clamped or taped down",
          ]),
    ],
  };
}

/**
 * Plan one 2D milling operation and emit its program.
 *
 * Throws rather than returning a degraded program — every refusal below it comes from an engine that
 * names the input to change (`adaptive`'s engagement bounds, `tabs`' minimum bridge length, `feeds`'
 * zero-diameter tool) or from the machine's travel and limits, and swallowing one here would turn a named problem
 * into a file that cuts wrong.
 */
export function planJob(job: MillingJob): JobResult {
  switch (job.op) {
    case "pocket":
      return runPocket(job);
    case "profile":
      return runProfile(job);
  }
}
