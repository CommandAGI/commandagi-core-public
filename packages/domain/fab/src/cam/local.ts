/**
 * WHICH ENGINE ANSWERS AN OPERATION of a machining setup, and the local one's job when it is this one.
 *
 * `./job` is the in-browser 2D engine (adaptive pocket, tabbed profile) and `/fab/cam` the CAM service
 * (FreeCAD Path on a solid). The rule is `./job`'s own — **is there a stated 2D region?** — applied to the
 * document, never guessed from the solid:
 *
 *   - a pocket (`mill_pocket`, `mill_adaptive`) whose operation STATES a region → the local engine clears it;
 *   - a contour (`mill_contour`) when the part's footprint and the stock thickness are stated → the local
 *     engine cuts the footprint free, one cutter radius outside it, with the operation's tabs;
 *   - everything else (a pocket with no region, a face, a drill, a chamfer, …) → the CAM service, which
 *     needs the `.step`. Never a 2D clear of the model's shadow: a substitution between two engines with
 *     different guarantees is the quiet-wrong the boundary exists to refuse.
 *
 * Pure; the caller runs `planJob` on what comes back, or `localPrograms` runs it on every enabled operation.
 */
import type { CamDoc, CamOperation } from "./doc";
import { planJob, type MillingJob } from "./job";

export type EngineChoice =
  | { engine: "local"; job: MillingJob }
  /** The CAM service answers this one; `reason` names what the local engine would have needed. */
  | { engine: "service"; reason: LocalRefusal };

export type LocalRefusal =
  | "not-a-2d-operation"
  | "no-region"
  | "no-footprint"
  | "no-thickness"
  | "no-tool-diameter"
  | "no-flutes";

/** The engine for one operation, and the local job when it is the local engine. */
export function engineFor(doc: CamDoc, op: CamOperation): EngineChoice {
  const local = op.op === "mill_pocket" || op.op === "mill_adaptive" || op.op === "mill_contour";
  if (!local) return { engine: "service", reason: "not-a-2d-operation" };
  const p = op.params;
  if (op.op !== "mill_contour" && !op.region) return { engine: "service", reason: "no-region" };
  if (op.op === "mill_contour" && !doc.part) return { engine: "service", reason: "no-footprint" };
  const thickness = doc.stock.thicknessMm;
  if (thickness === null || !(thickness > 0)) return { engine: "service", reason: "no-thickness" };
  if (!(p.toolDiameterMm && p.toolDiameterMm > 0)) return { engine: "service", reason: "no-tool-diameter" };
  if (!(p.flutes && p.flutes > 0)) return { engine: "service", reason: "no-flutes" };

  const tool = { diameterMm: p.toolDiameterMm, flutes: p.flutes };
  const stock = { materialId: doc.stock.materialId, thicknessMm: thickness, topZMm: 0 };
  const limits = {
    ...(doc.machine.maxSpindleRpm !== null ? { maxSpindleRpm: doc.machine.maxSpindleRpm } : {}),
    ...(doc.machine.maxFeedMmPerMin !== null ? { maxFeedMmPerMin: doc.machine.maxFeedMmPerMin } : {}),
    ...(doc.machine.spindlePowerKw !== null ? { spindlePowerKw: doc.machine.spindlePowerKw } : {}),
    ...(doc.machine.travelMm !== null ? { travelMm: doc.machine.travelMm } : {}),
  };
  const overrides = {
    ...(p.spindleRpm !== undefined ? { spindleRpm: p.spindleRpm } : {}),
    ...(p.feedMmPerMin !== undefined ? { feedMmPerMin: p.feedMmPerMin } : {}),
    ...(p.plungeMmPerMin !== undefined ? { plungeFeedMmPerMin: p.plungeMmPerMin } : {}),
    ...(p.stepdownMm !== undefined ? { stepdownMm: p.stepdownMm } : {}),
  };

  if (op.op === "mill_contour") {
    const part = doc.part!;
    const r = tool.diameterMm / 2;
    const x0 = part.atXMm - r;
    const y0 = part.atYMm - r;
    const x1 = part.atXMm + part.footprintXMm + r;
    const y1 = part.atYMm + part.footprintYMm + r;
    // Climb-milling an outside profile runs clockwise seen from above; the loop's corners are sharp and
    // one radius out from both edges, so the cutter is never nearer the part than its radius.
    const loop: [number, number][] = [
      [x0, y0],
      [x0, y1],
      [x1, y1],
      [x1, y0],
    ];
    return {
      engine: "local",
      job: {
        op: "profile",
        loop,
        tool,
        stock,
        ...(op.tabs ? { tabs: op.tabs } : {}),
        ...(p.safeZMm !== undefined ? { safeZMm: p.safeZMm } : {}),
        limits,
        overrides,
      },
    };
  }

  const region = op.region!;
  return {
    engine: "local",
    job: {
      op: "pocket",
      region: { boundary: region.boundary, ...(region.islands ? { islands: region.islands } : {}) },
      tool,
      stock,
      ...(region.depthMm !== undefined ? { depthMm: region.depthMm } : {}),
      ...(p.stepoverFrac !== undefined ? { engagementFrac: p.stepoverFrac } : {}),
      limits,
      overrides,
    },
  };
}

/**
 * Each enabled operation the local engine answers, with its program: what a setup's picture draws. An operation
 * `planJob` refuses throws, in `planJob`'s words: a picture of part of a setup would hide the refusal.
 */
export function localPrograms(doc: CamDoc): { op: CamOperation; gcode: string }[] {
  const programs: { op: CamOperation; gcode: string }[] = [];
  for (const op of doc.operations.filter((o) => o.enabled)) {
    const choice = engineFor(doc, op);
    if (choice.engine === "local") programs.push({ op, gcode: planJob(choice.job).gcode });
  }
  return programs;
}
