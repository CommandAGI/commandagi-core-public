/** A study's judgement (docs/formats.md § studies): types for studies.js. */
export declare const STUDY_UNITS: "mm-N-MPa-t";
export declare const GCI_LIMIT: number;
export declare const SINGULAR_GROWTH: number;
export declare const CHECK_STATUSES: readonly ["pass", "fail", "unknown"];
/** One check: the shape every kind of study writes in evidence/checks.json. */
export interface CheckRecord {
  id: string;
  status: "pass" | "fail" | "unknown";
  detail: string;
  value?: unknown;
  limit?: unknown;
  where?: { at?: number[]; near?: string };
  correction?: string;
}
export interface StudyLevel {
  level: number;
  size: number;
  order: number;
}
export interface StudyMaterial {
  grade: string;
  E: number;
  nu: number;
  yield?: number;
  tensile?: number;
  density: number;
  source: string;
}
export interface MaterialsTable {
  address: string;
  text: string;
}
export interface CriterionResult {
  id: string;
  loadCase?: string;
  /** A step-response criterion's step. */
  step?: string;
  quantity: string;
  status: "pass" | "fail" | "unknown";
  limit?: number;
  values?: (number | null)[];
  value?: number;
  at?: number[];
  detail?: string;
}
export interface StudyVerdict {
  status: "pass" | "fail" | "unknown";
  checks: CheckRecord[];
  criteria: CriterionResult[];
}
export declare function checkRecord(id: string, status: CheckRecord["status"], detail: string, extra?: Partial<CheckRecord>): CheckRecord;
export declare function studyLevels(study: unknown): { levels: StudyLevel[]; assumed: string[] };
export declare function studyMaterial(material: unknown, tables: readonly MaterialsTable[]): StudyMaterial;
export declare function limitValue(limit: unknown, material: Partial<StudyMaterial>): number;
export declare function convergence(values: readonly (number | null)[], cells: readonly (number | null)[]): { status: CheckRecord["status"]; order?: number | null; extrapolated?: number | null; gci?: number; ratios?: number[]; twoLevels?: boolean; detail: string };
/** Whether the finest value ± GCI and the Richardson value all lie on one side of the limit (null: the mesh can change the verdict). */
export declare function verdictBand(conv: ReturnType<typeof convergence>, value: number | null | undefined, limit: number): { holds: boolean; bound: number } | null;
export declare function studyVerdict(study: unknown, material: StudyMaterial, levels: readonly unknown[], options?: { assumed?: string[] }): StudyVerdict;
/** The 3D kernel's answer to one face pick, as much of it as a fixture's region is judged by. */
export type FacePickAnswer = { faces: readonly { bbox: { min: number[]; max: number[] } }[] } | { refused: string };
/**
 * Why a fixture's region holds none of the faces its pick finds, or null: a level holds a node in the region only
 * where a face lies in its box. `boxes`: each picked face's box, in the part's own coordinates, or null when the picks
 * were not answered.
 */
export declare function fixtureRegionProblem(fixture: unknown, boxes: readonly { min: number[]; max: number[] }[] | null): string | null;
/**
 * `facePick`: why a face pick is refused, or null (app-3d-design face-picks.ts `facePickProblem`). `bounds`: the part's
 * bounds (mm), when the caller has them, so a region outside the part is caught before a run. `faces`: the 3D kernel's
 * answer to a pick (`FacePickAnswer`), or undefined when it was not asked, so a fixture's region inside the part is
 * judged against the faces it picks.
 */
export declare function studyProblems(study: unknown, tables: readonly MaterialsTable[], options?: { facePick?: (pick: unknown) => string | null; bounds?: { min: [number, number, number]; max: [number, number, number] }; faces?: (pick: unknown) => FacePickAnswer | undefined; machine?: unknown }): CheckRecord[];
// ── step response (docs/formats.md § a step-response study) ──
export declare const STEP_RESPONSE: "step-response";
export declare const STEP_RESPONSE_UNITS: "rad-s";
export declare const STEP_QUANTITIES: Readonly<{ overshoot: "%"; riseTime: "s"; settlingTime: "s"; steadyStateError: "rad" }>;
export declare const ASSUMED_RESPONSE: Readonly<{ dt: number; band: number }>;
export declare const STEP_HOLD_S: number;
export declare function stepPart(part: unknown): { file: string; unit: string | null };
export declare function stepWindow(study: unknown): { duration: number; dt: number; band: number; assumed: string[] };
/** `model`: the machine the part declares (sim-robots.js `robotModel`), when the caller has read it. */
export declare function stepResponseProblems(study: unknown, options?: { model?: unknown }): CheckRecord[];
export interface StepMeasures { overshoot: number; riseTime: number | null; settlingTime: number | null; steadyStateError: number; peak: number }
export interface GainTry { gains: { joint: string; kp: number; kv: number }[]; pass: boolean; distance: number }
export declare function verdictDistance(verdict: { status: string; checks?: { status: string }[]; criteria?: { status: string; value?: number; limit: number }[] }): number;
export declare const TUNE_POINTS: number;
export declare function tuneStep(range: unknown, field: "kp" | "kv", points?: number): number | null;
export declare function setTuneBound<T extends { joint: string; kp?: [number, number]; kv?: [number, number] }>(tune: readonly T[] | undefined, joint: string, field: "kp" | "kv", index: 0 | 1, value: number): T[] | null;
export declare function addTuneBounds<T extends { joint: string; kp?: [number, number]; kv?: [number, number] }>(tune: readonly T[] | undefined, joint: string, gains: { kp?: number; kv?: number }): T[];
export declare function gainGrid(range: [number, number], count: number, log: boolean): number[];
export declare function searchGains(tune: readonly { joint: string; kp?: [number, number]; kv?: [number, number] }[], start: Record<string, { kp: number; kv: number }>, evaluate: (gains: { joint: string; kp: number; kv: number }[]) => Promise<{ pass: boolean; distance: number }>, options?: { points?: number; rounds?: number; maxRuns?: number }): Promise<GainTry & { tried: GainTry[]; reason: string }>;
export declare function tunedModel(model: unknown, study: unknown, calibration?: unknown): { model: unknown; gains: { joint: string; kp: number; kv: number; from: "study" | "calibration" | "definition" }[] };
export declare function simulateStep(model: unknown, options: { joint: string; from: number; to: number; duration: number; dt: number; start?: Record<string, number>; substeps?: number; gravity?: [number, number, number] }): { start: number; samples: { t: number; q: number; qd: number }[]; torqueLimited: number; speedLimited: number; substeps: number };
export declare function stepMetrics(samples: readonly { t: number; q: number }[], options: { start: number; to: number; band: number }): StepMeasures;
export declare function stepResponseVerdict(study: unknown, steps: readonly unknown[], options?: { gains?: unknown[]; machine?: { name: string; source?: unknown } | null; assumed?: string[] }): StudyVerdict;
/** Every face pick of a structural study: `holder[key]` is the pick, `where` names it. */
export declare function studyFacePicks(study: unknown): { holder: Record<string, unknown>; key: "faces"; where: string }[];
export declare const STUDY_OUTCOMES: Readonly<{ id: string; dir: "out"; medium: "records"; format: string }>;
export declare const STUDY_SOLVE: Readonly<{ id: string; dir: "out"; medium: "records"; format: string }>;
