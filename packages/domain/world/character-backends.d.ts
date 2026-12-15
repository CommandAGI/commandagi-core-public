/** Type definitions for Universal Multi-Backend Character & Human Rig Adapters (`character-backends.js`). */
import type { SkinnedLook } from './sim-mesh.js';

export type CharacterBackendId =
  | 'makehuman_cc0'
  | 'charbaby'
  | 'mhr'
  | 'anny'
  | 'cc5'
  | 'metahuman'
  | 'vrm'
  | 'mixamo'
  | 'rigify'
  | 'smplx'
  | 'generic_glb';

export interface CharacterBackendSpec {
  id: CharacterBackendId;
  name: string;
  sourceUrl: string | null;
  license: string;
  commercialSafe: boolean;
  redistributable: boolean;
  importMode: 'builtin' | 'generator+glb' | 'byo_glb';
  formats: readonly string[];
  supportsParametricShape: boolean;
  supportsFacialMorphs: boolean;
  supportsDigitalHumanShaders: boolean;
  supportsSoftTissue: boolean;
  notes: string;
}

export interface CharacterBackendDetection {
  backend: CharacterBackendId;
  name: string;
  confidence: number;
  evidence: string[];
  license: string;
  commercialSafe: boolean;
  redistributable: boolean;
  hasCharbabyShaders: boolean;
  hasFacialMorphs: boolean;
  morphCount: number;
  jointCount: number;
}

export interface RigRetargetResult {
  jointToSegment: Int16Array;
  segmentNames: string[];
  mappedByVrm: number;
  mappedByName: number;
  mappedBySpatial: number;
  unmapped: string[];
  coveredSegments: string[];
  coverage: number;
}

export declare const CANONICAL_HUMAN_SEGMENTS: readonly string[];
export declare const CHARACTER_BACKENDS: Readonly<Record<CharacterBackendId, CharacterBackendSpec>>;
export declare function listCharacterBackends(opts?: { commercialSafeOnly?: boolean }): CharacterBackendSpec[];
export declare function detectCharacterBackend(meshes: readonly unknown[], meta?: Record<string, unknown> | null): CharacterBackendDetection;
export declare function mapJointNameToSegment(rawName: string): string | null;
export declare function retargetRigToCommandAGI(jointNames: readonly string[], opts?: { vrmHumanBones?: Record<string, string> | null; jointWorldPositions?: Float32Array | null }): RigRetargetResult;
export declare function collapseSkinWeightsToSegments(skinIndex: Uint8Array | Uint16Array, skinWeight: Float32Array, jointToSegment: Int16Array): { index: Uint8Array; weight: Float32Array };
export declare function mapFacialExpressionToMorphs(targetNames: readonly string[], faceWeights: Record<string, number> | null | undefined): Record<string, number>;
export declare function computeExpressionWrinkleWeights(faceWeights: Record<string, number> | null | undefined): [number, number, number];
export declare function classifyCharacterMaterial(mesh: Record<string, unknown>, backendId?: CharacterBackendId): Record<string, unknown>;
export declare function buildUniversalSkinnedLook(person: Record<string, unknown>, meshes: readonly unknown[], bodies: readonly { id: string; at?: number[]; rot?: number[] }[], opts?: { attachSoftTissue?: boolean }): SkinnedLook | null;
