/** The step-response study runner (docs/formats.md § a step-response study): types for step-response-run.js. */
import type { StudySink } from "./study-run.js";
import type { StudyVerdict } from "../../domain/world/studies.js";

export interface StepMachine {
  definition: unknown;
  deviceRef: string;
  unit: string | null;
  calibration: unknown | null;
  calibrationRef: string | null;
}
export declare function refFrom(fileRef: string, ref: string): string;
/** The machine a study's `part` names: `read(ref)` → the document the code file at that ref declares. */
export declare function stepMachine(part: string, read: (ref: string) => Promise<unknown>): Promise<StepMachine>;
export declare function runStepResponseSweep(
  sink: StudySink,
  options: {
    study: unknown;
    studyRef: string;
    name?: string;
    machine: StepMachine;
    principal: string;
    replica: string;
    now?: () => string;
    inputs?: Record<string, { ref: string; id: string }>;
    candidate?: { joint: string; kp: number; kv: number }[] | null;
    onStep?: (step: { id: string; joint: string; from: number; to: number }, measures: Record<string, number | null>) => void;
  },
): Promise<{ sweep: string; steps: string[]; verdict: StudyVerdict; gains: { joint: string; kp: number; kv: number; from: string }[] }>;
