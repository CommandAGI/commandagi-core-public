/** A camera of a robot of bodies (g1-camera.js): a G1's head camera, a person's eyes. */
export interface MountedAt { body: string; offset: [number, number, number] }
export declare function mountOf(scene: unknown, person: Record<string, any>, mount: { node: string; position_mm: number[]; pitch_rad?: number }): MountedAt;
/** Where a camera channel sees from at a frame: world metres, the lens's turn (x out, z up), its forward and up. */
export interface EyePose { at: [number, number, number]; q: [number, number, number, number]; forward: [number, number, number]; up: [number, number, number]; body: string; view: { width?: number; height?: number; hz?: number; fov_deg?: number } }
export declare function eyePose(args: { scene: unknown; layout: { bodies: { id: string; at: number }[] }; frame: ArrayLike<number>; person: Record<string, any>; channel?: string }): EyePose;
export declare function headCamera(args: { scene: unknown; layout: unknown; frame: ArrayLike<number>; person: Record<string, any>; channel?: string; meshes?: unknown[] | null }): { width: number; height: number; data: Uint8Array; depth: Float64Array; channel: string; view: Record<string, number> };
