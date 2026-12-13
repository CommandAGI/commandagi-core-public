/** Types for simready.js: the index of a folder of NVIDIA SimReady assets, from its file paths. */
export declare const SIMREADY_PACKAGING: string;
export declare const SIMREADY_ATTRIBUTION: string;
export declare const SIMREADY_CENTRAL_FOLDER: string;
export declare const SIMREADY_CENTRAL: readonly { dataset: string; publisher: string }[];
export declare function simreadyMountName(dataset: string): string;
export declare function simreadyAttribution(location: string): string;
export interface SimreadyAsset {
  name: string;
  folder: string;
  root: string;
  picture: string | null;
  packaging: string;
}
export interface SimreadyIndex {
  kind: "simready";
  assets: SimreadyAsset[];
  unplaceable: string[];
}
export declare function simreadyKeeps(path: string): boolean;
export declare function simreadyIndex(files: Iterable<string | { path: string }>, root?: string): SimreadyIndex | null;
export declare function licenceOfPackaging(text: string | Uint8Array | ArrayBuffer): string | null;
