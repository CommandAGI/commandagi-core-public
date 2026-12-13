/** A unit's calibration (docs/formats.md § a unit's calibration): types for calibration.js. */
export interface CalibrationDocument {
  device: string;
  serial?: string;
  note?: string;
  /** Who measured its joints, and when (a guided calibration). */
  by?: string;
  at?: number;
  joints: { name: string; zero?: number; kp?: number; kv?: number; run?: string; min?: number; max?: number; wraps?: boolean; reversed?: boolean; id?: number }[];
  rezeros: { joint: string; zero: number; at: number; by: string; reason?: string }[];
  cameras?: CameraCalibration[];
}
/** A camera's calibration (docs/formats.md § a camera): one `<camera>` of a unit's calibration. */
export interface CameraCalibration {
  channel: string;
  robot?: string;
  /** k1, k2, k3 (radial) and p1, p2 (tangential): the lens's Brown–Conrady distortion, when it was measured. */
  intrinsics: { width: number; height: number; fx: number; fy: number; cx: number; cy: number; k1?: number; k2?: number; p1?: number; p2?: number; k3?: number };
  extrinsics: { position_mm: [number, number, number]; quaternion: [number, number, number, number] };
  marker?: { position_mm: [number, number, number]; quaternion: [number, number, number, number] };
  residual: { rms_px: number; max_px?: number; position_mm?: number | null; rotation_deg?: number | null; views?: number; points?: number };
  run?: string;
  reality?: "physical" | "simulation";
  at?: number;
  by?: string;
}
export declare function cameraProblems(camera: unknown): string[];
export declare function calibrationMaxAgeDays(definition: unknown): number | null;
export declare function calibrationAgeCheck(doc: unknown, options: { maxAgeDays: number | null; now: number }): { id: "calibration-age"; status: "pass" | "fail" | "unknown"; detail: string; maxAgeDays?: number; parts: { part: string; at: number | null; age_days: number | null; status: "pass" | "fail" | "unknown" }[] };
export declare function calibratedCamera(doc: unknown, channel?: string | null): CameraCalibration | null;
export declare function withCamera(doc: CalibrationDocument, camera: CameraCalibration): CalibrationDocument;
export declare function cameraSummary(camera: CameraCalibration): { channel: string; lens: string; at: string; residual: string; measured: string };
export interface JointCalibration {
  zero: number;
  zeroFrom: "rezero" | "joint" | "none";
  kp?: number;
  kv?: number;
  run?: string;
  min?: number;
  max?: number;
  reversed?: boolean;
  id?: number;
  rezeroed?: { at: number; by: string; reason?: string };
}
export declare function calibrationProblems(doc: unknown, model?: unknown): string[];
export declare function effectiveCalibration(doc: unknown): Record<string, JointCalibration>;
export declare function chainAngle(effective: Record<string, JointCalibration>, joint: string, reading: number): number;
export interface AppliedCalibration {
  ref: string;
  zeros: Record<string, number>;
  gains: Record<string, { kp?: number; kv?: number }>;
  ranges?: Record<string, { min: number; max: number; wraps?: boolean }>;
  reversed?: string[];
  ids?: Record<string, number>;
  rezeroed: { joint: string; at: number; by: string } | null;
}
export declare function calibratedJoints<J extends { name: string }>(joints: J[], applied: AppliedCalibration | null): J[];
export declare function calibratedChannel<C>(channel: C, applied: AppliedCalibration | null): C;
export declare const MIN_TRAVEL: number;
export declare function median(xs: number[]): number | null;
export interface MeasuredJoint { name: string; min: number; max: number; wraps?: boolean; reversed: boolean; zero?: number; id?: number; offset?: number }
export declare const MOVED: number;
export declare const STILL: number;
export declare function movedServo(travel: Record<string, number>, options?: { moved?: number; still?: number }): number | null;
export declare function assignServo(map: Record<string, number>, joint: string, id: number): { map: Record<string, number>; swapped: string | null };
export declare function measuredJoint(channel: unknown, name: string, ends: { first: number; second: number; crossed?: boolean }, options?: { minTravel?: number; perTurn?: number }): MeasuredJoint;
export declare function crossedSeam(reads: number[], perTurn?: number): boolean;
export declare function seamOffset(m: MeasuredJoint, options?: { first?: number; second?: number; perTurn?: number }): { by: number; ends(delta: number): { first: number; second: number; min: number; max: number } };
export declare function guidedCalibration(doc: CalibrationDocument | null, measured: MeasuredJoint[], options: { device: string; by: string; at: number }): CalibrationDocument;
export interface JointAngles {
  has(name: string): boolean;
  zero(name: string): number;
  angleOf(name: string, value: number): number | null;
  valueOf(name: string, rad: number): number | null;
  angles(values: Record<string, number>): Record<string, number>;
}
export declare function appliedCalibration(doc: unknown, ref: string): AppliedCalibration;
export declare function calibrationTag(applied: AppliedCalibration, names: string[]): { ref: string; zeros: Record<string, number>; reversed?: string[] };
export declare function jointAngles(channel: unknown, applied?: AppliedCalibration | null): JointAngles;
export declare function calibratedModel<M>(model: M, applied: AppliedCalibration | null): M;
export declare function goalOfAngles(frames: JointAngles, angles: Record<string, number>): Record<string, number>;
export declare function angleFields(frames: JointAngles, applied: AppliedCalibration | null, values: Record<string, number>, options?: { command?: boolean }): { angles?: Record<string, number>; calibration?: { ref: string; zeros: Record<string, number> } };
export declare function calibrationNote(applied: AppliedCalibration, where: string, options: { gains: true | string }): { kind: "note"; text: string; calibration: Record<string, unknown> };
export declare function calibrationEvent(prev: AppliedCalibration | null, next: AppliedCalibration): { src: "operator"; kind: "event"; event: "calibration"; text: string; calibration: { ref: string; zeros: Record<string, number>; from: Record<string, number>; ranges?: Record<string, { min: number; max: number; wraps?: boolean }>; reversed?: string[]; ids?: Record<string, number>; rezeroed?: { joint: string; at: number; by: string } } } | null;
export declare const DRIFT_BOUND: number;
export interface ZeroDrift { joint: string; reading: number; reference: number; zero: number; measured: number; drift: number }
export declare function zeroDrift(channel: unknown, applied: AppliedCalibration | null, values: Record<string, number>, options?: { reference?: Record<string, number> | null; bound?: number }): { drifts: ZeroDrift[]; unread: string[] };
export declare function rezeroProposal(doc: CalibrationDocument, drifts: ZeroDrift[], options: { at: number; by: string; model?: unknown }): CalibrationDocument;
export declare function rezero(doc: CalibrationDocument, event: { joint: string; zero: number; at: number; by: string; reason?: string }, model?: unknown): CalibrationDocument;
