/** The arm-design study runner (docs/formats.md § an arm-design study): types for arm-design-run.js. */
import type { StudySink } from "./study-run.js";
import type { CheckRecord } from "../../domain/world/studies.js";
import type { ArmBody, ArmCriterion, ArmRankedVariant, CadBuiltBody } from "../../domain/world/arm-design.js";

export declare function runArmDesignSweep(
  sink: StudySink,
  options: {
    study: unknown;
    studyRef: string;
    name?: string;
    definition: unknown;
    principal: string;
    replica: string;
    now?: () => string;
    inputs?: Record<string, { ref: string; id: string }>;
    rapier: unknown;
    /** The part `cad` built with the parameters `values` by the 3D kernel; without it a link that names its part is stretched. */
    readLink?: ((link: { after: string; cad: string; values: Record<string, number> }) => Promise<{ bodies: CadBuiltBody[]; parameters: string[] }>) | null;
    onVariant?: (entry: Omit<ArmRankedVariant, "rank"> & { bodies: Record<string, ArmBody> }) => void;
  },
): Promise<{ sweep: string; verdict: { status: "pass" | "fail" | "unknown"; best: string; criteria: ArmCriterion[]; checks: CheckRecord[] }; ranked: (ArmRankedVariant & { bodies: Record<string, ArmBody> })[] }>;
/** A variant's trajectory stepped in the engine; `onStep` sees each step's joint angles and the robot's contact. */
export declare function stepArmTrajectory(options: {
  rapier: unknown;
  definition: unknown;
  part: string;
  model: unknown;
  trajectory: { dt: number; targets: ArrayLike<number>[] };
  start: ArrayLike<number>;
  payload: { mass: number; gravity: [number, number, number] };
  obstacles?: unknown[];
  onStep?: (step: { k: number; t: number; q: Float64Array; contact: { body: string; link: string; joints: string[] } | null }) => void;
}): { steps: number; saturated_s: number; saturated: Record<string, number>; lag_mm: number; table_s: number; obstacle_s: number; first_contact: { link: string; joints: string[]; t: number } | null; self_s: number };
/** The edit that writes a variant into the definition the study varies, through `writeBack(doc, before)` → the file's new text. */
export declare function armDesignEdit(options: {
  study: { kind: string; part: string };
  definition: unknown;
  before: string;
  best: { values: Record<string, number>; bodies?: Record<string, ArmBody> };
  sweep: string | null;
  writeBack(doc: unknown, before: string): string | Promise<string>;
}): Promise<{ file: string; text: string; before: string }>;
