/** Types for the part of sim-mesh.js a 3D view uses to draw a person (docs/formats.md § a person in the scene). */
export interface SkinnedPbrSet { albedo?: number; normal?: number; roughness?: number; normalScale?: number; metalness?: number; sheen?: number; sheenRoughness?: number; sheenColor?: readonly [number, number, number] }
export interface SkinnedPbr { sets: Record<string, SkinnedPbrSet>; images: readonly ({ mimeType: string; bytes: Uint8Array } | null)[] }
export interface SkinnedPart { name: string; rest: Float32Array; restNormals: Float32Array; index: Uint8Array; weight: Float32Array; colors: Float32Array; uvs?: Float32Array; material?: { name?: string; metallic?: number; roughness?: number }; positions: Float32Array; normals: Float32Array; follow?: { id: string; corners: Int32Array; freedom: Float32Array; count: number; around: number; slot: number; weights: Float32Array; offsets: Float32Array } }
export interface SkinnedLook { meshes: SkinnedPart[]; slots: string[]; start: { p: number[]; q: number[] }[]; unit?: string; pbr?: SkinnedPbr; bakeMean?: readonly number[] }
export interface PersonCloth { id: string; garment: string; vertices: number[]; around: number }
export interface PersonStrands { id: string; garment: string; holds: string; strands: number[][][] }
export declare function skinnedLook(person: { id: string; definition: unknown; look: unknown; at: number[]; yaw: number; rest?: Record<string, { p: number[]; q: number[] }>; carried: Map<string, string | null>; cloths?: readonly PersonCloth[]; strands?: readonly PersonStrands[] }, meshes: readonly unknown[], bodies: readonly { id: string; at?: number[]; rot?: number[] }[]): SkinnedLook | null;
export type PoseOf = (id: string) => { p: number[]; q: number[] } | null;
export type ClothAt = (id: string, i: number) => number[] | null;
export type FaceOf = (unit: string) => Record<string, number> | null;
export declare function poseSkinned(look: SkinnedLook, poseOf: PoseOf, clothAt?: ClothAt | null, faceOf?: FaceOf | null): SkinnedPart[];
export declare function framePoser(layout: { bodies?: { id: string; at: number }[]; particles?: { id: string; at: number; per: number; every?: number; slots?: number[] }[]; faces?: { unit: string; at: number; names: string[] }[] } | null, frame: ArrayLike<number> | null): { poseOf: PoseOf; clothAt: ClothAt; faceOf: FaceOf };
