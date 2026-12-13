/** A camera's calibration against an arm (docs/formats.md § a unit's calibration, a camera): types for hand-eye.js. */
export type Rotation = number[];
export interface Pose { R: Rotation; t: [number, number, number] | number[] }
/** The lens's Brown–Conrady distortion (OpenCV's order); an absent term is 0. */
export interface Distortion { k1?: number; k2?: number; p1?: number; p2?: number; k3?: number }
export interface Intrinsics extends Distortion { fx: number; fy: number; cx: number; cy: number }
export type DistortionTerm = "k1" | "k2" | "p1" | "p2" | "k3";
export declare const DISTORTION: readonly DistortionTerm[];
export declare function distort(lens: Distortion, x: number, y: number): [number, number];
export declare function undistort(lens: Distortion, x: number, y: number, options?: { iterations?: number }): [number, number];
export interface MarkerDot { at: readonly [number, number]; color: readonly [number, number, number] }
export interface Marker { plate: { hx: number; hy: number; hz: number; color: readonly number[] }; dot: number; dots: readonly MarkerDot[] }
export interface HandEyeView { tool: Pose; points: { marker: number[]; size?: number; pixel: [number, number] | number[] }[] }
export interface HandEyeSolution {
  intrinsics: Intrinsics & { width: number; height: number };
  camera: Pose;
  marker: Pose;
  closedForm: { camera: Pose; rms_px: number };
  residual: { rms_px: number; max_px: number; position_mm: number | null; rotation_deg: number | null; views: number; points: number };
  perView: number[];
}
export declare const CALIBRATION_MARKER: Marker;
export declare function mul3(A: Rotation, B: Rotation): Rotation;
export declare function tr3(A: Rotation): Rotation;
export declare function mv3(A: Rotation, v: number[]): number[];
export declare function rotationOf(w: number[]): Rotation;
export declare function rotvecOf(R: Rotation): number[];
export declare function angleBetween(A: Rotation, B: Rotation): number;
export declare function compose(a: Pose, b: Pose): Pose;
export declare function invert(a: Pose): Pose;
export declare function apply(a: Pose, p: number[]): number[];
export declare function symmetricEigen(M: number[][]): { values: number[]; vector(k: number): number[] };
export declare function solveLinear(A: number[][], b: number[]): number[];
export declare function nearestRotation(M: number[]): Rotation;
export declare function homography(from: number[][], to: number[][]): number[];
export declare function focalFromHomographies(Hs: number[][], cx: number, cy: number): [number, number] | null;
export declare function poseFromHomography(H: number[], K: Intrinsics): Pose;
export declare function parkMartin(pairs: { A: Pose; B: Pose }[], options?: { minAngle?: number }): Pose;
export declare function project(K: Intrinsics, p: number[]): [number, number] | null;
export declare function markerDots(img: { width: number; height: number; data: Uint8Array | Uint8ClampedArray }, dots: readonly MarkerDot[], options?: { hi?: number; lo?: number; dark?: number }): { pixel: [number, number] | null; count: number; edge: boolean }[];
export declare function solveHandEye(views: HandEyeView[], options: { width: number; height: number; guess?: { fx: number; fy: number } | null; iterations?: number; distortion?: readonly DistortionTerm[] }): HandEyeSolution;
export declare function viewOfPose(pose: Pose): { at: number[]; look_at: number[]; up: number[] };
export declare function poseOfView(view: { at: number[]; look_at: number[]; up?: number[] }): Pose;
