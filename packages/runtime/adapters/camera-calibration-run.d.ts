/** A camera's calibration run (docs/formats.md § a unit's calibration, a camera): types for camera-calibration-run.js. */
import type { CameraCalibration } from "../../domain/world/calibration.js";
import type { HandEyeSolution, DistortionTerm } from "../../domain/world/hand-eye.js";

export declare const CAMERA_CALIBRATION: "camera-calibration";
export declare const RUN_DISTORTION: readonly DistortionTerm[];
export declare const MARKER_MOUNT: { axis: string; t: readonly number[]; w: readonly number[] };
export interface CalibrationView {
  pose: number;
  joints: Record<string, number>;
  dots: { pixel: [number, number] | null; count: number }[];
  kept: boolean;
  reason?: string;
}
export declare function runCameraCalibration(
  sink: unknown,
  options: {
    world: { units?: unknown[] };
    worldRef: string;
    scene: unknown;
    camera: string;
    channel?: string | null;
    robot?: string | null;
    cameraDefinition: unknown;
    robotDefinition: unknown;
    poses?: number;
    seed?: number;
    distortion?: readonly DistortionTerm[];
    principal: string;
    replica: string;
    now?: () => string;
  },
): Promise<{ run: string; camera: CameraCalibration; solution: HandEyeSolution; views: CalibrationView[] }>;
