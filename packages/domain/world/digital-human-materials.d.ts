/** Type definitions for Digital Human Shaders v2 (`digital-human-materials.js`). */
export declare function buildDigitalHumanSkinMaterial(T: any, orig?: any, cfg?: Record<string, any>, aux?: Record<string, any>): any;
export declare function buildDigitalHumanCorneaMaterial(T: any, orig?: any): any;
export declare function buildDigitalHumanIrisMaterial(T: any, orig?: any, cfg?: Record<string, any>): any;
export declare function buildDigitalHumanEyeOcclusionMaterial(T: any, orig?: any, cfg?: Record<string, any>): any;
export declare function buildDigitalHumanTearlineMaterial(T: any, orig?: any, cfg?: Record<string, any>): any;
export declare function buildDigitalHumanHairMaterial(T: any, orig?: any, cfg?: Record<string, any>, aux?: Record<string, any>, passKind?: 'core' | 'fringe'): any;
export declare function buildDigitalHumanMaterial(T: any, orig?: any, cfg?: Record<string, any>, aux?: Record<string, any>): any;
export declare function updateDigitalHumanWrinkles(material: any, weights: readonly [number, number, number]): boolean;
export declare function upgradeDigitalHumanMaterials(T: any, root: any, gltfParser?: any): Promise<number>;
export declare const upgradeCharbabyMaterials: typeof upgradeDigitalHumanMaterials;
