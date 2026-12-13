/** Types for clips.js (an audio stream recorded as whole clips; docs/formats.md § audio clips). */
export type ClipContainer = 'webm' | 'ogg' | 'wav' | 'mp4';
export declare const CLIP_CONTAINERS: Readonly<Record<ClipContainer, string>>;
export declare function clipContainer(bytes: Uint8Array | ArrayBuffer | null | undefined): ClipContainer | null;
export interface Clip {
  offset: number;
  length: number;
  /** The clip's capture time (ISO). */
  t: string;
}
export declare function clipsOf(
  timing: ReadonlyArray<{ t?: unknown; data?: unknown }> | null | undefined,
  size?: number,
): { clips: Clip[]; problems: number };
export declare function clipAt(clips: ReadonlyArray<Clip> | null | undefined, t: number): number;
