/** Types for sha256.js (SHA-256 in parts). */
export interface Sha256State {
  h: number[];
  block: Uint8Array;
  total: number;
}
export interface Sha256Parts {
  clone(): Sha256Parts;
  update(part: Uint8Array | ArrayBuffer): Sha256Parts;
  state(): Sha256State;
  hex(): string;
  bytes(): Uint8Array;
}
export function sha256Parts(from?: Sha256State): Sha256Parts;
