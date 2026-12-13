/** Types for sim-cameras.js (a simulation's cameras: docs/formats.md § a simulation on a thread, its cameras). */
export interface SceneCamera { [k: string]: unknown; id: string; at: number[]; look_at: number[]; up?: number[]; fov_deg?: number; width?: number; height?: number; hz?: number }
export interface CameraStream { channel: string; label: string; camera: { at: number[]; look_at: number[]; up: number[]; fov_deg: number }; width: number; height: number; hz: number; depth: boolean }
export declare const SCENE_CAMERA: { readonly width: number; readonly height: number; readonly hz: number; readonly fov_deg: number };
export declare const HEAD_CHANNEL: string;
export declare const DEPTH_CHANNEL: string;
export declare function unitSceneCameras(units?: Array<{ uid?: string; id?: string; deviceAddress: string; position?: number[]; rotation?: number; channels?: unknown }>, defOf?: (address: string) => unknown): SceneCamera[];
export declare function framingCamera(scene?: Record<string, unknown>): CameraStream["camera"];
export declare function cameraStreams(scene?: Record<string, unknown>): CameraStream[];
