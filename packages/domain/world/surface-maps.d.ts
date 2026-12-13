/** Types for surface-maps.js (a body's photographed maps: the coordinates, the slots and the scalars every view uses). */
export declare const DEFAULT_MAP_SIZE: readonly [number, number];
export interface MapSlot {
  field: "color" | "normal" | "roughness" | "metalness" | "ao" | "alpha";
  slot: "map" | "normalMap" | "roughnessMap" | "metalnessMap" | "aoMap" | "alphaMap";
  colour: boolean;
}
export declare const MAP_SLOTS: readonly MapSlot[];
export interface MappedMaterial {
  color?: string;
  roughness?: number;
  metalness?: number;
  maps?: { color?: string; normal?: string; roughness?: string; metalness?: string; ao?: string; alpha?: string; size?: readonly number[] };
}
export declare function hasMaps(material: MappedMaterial | null | undefined): boolean;
export declare function underMaps(material: MappedMaterial | null | undefined): { color?: string; roughness?: number; metalness?: number };
export declare function surfaceUv(positions: ArrayLike<number>, normals: ArrayLike<number>, size?: readonly number[] | null, out?: Float32Array): Float32Array;
export declare function mapSize(material: MappedMaterial | null | undefined): readonly [number, number];
