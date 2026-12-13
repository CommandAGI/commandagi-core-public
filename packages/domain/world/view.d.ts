/** Types for view.js (how a file means to open: a world's or a design's `view`). */
export interface FileView {
  camera?: { yaw: number; pitch: number; distance?: number; target?: number[]; fit?: true };
  quality?: string;
  walls?: boolean;
  selected?: string;
  backdrop?: string;
  /** Above this height (mm) nothing is drawn while the camera is above it. */
  cut_mm?: number;
}
export declare const VIEW_DEFAULTS: Readonly<Record<string, unknown>>;
export declare const PROTECTED_KEYS: readonly string[];
export declare function resolveView(userPref: unknown, docSuggestion: unknown, myState: unknown, defaults?: Record<string, unknown>): { values: Record<string, unknown>; from: Record<string, string> };
export declare function validCamera(c: unknown): boolean;
export declare function validateWorldView<V>(v: V): V;
export declare function cutAt(v: FileView | null | undefined, eye: readonly number[]): number | null;
export declare function exportWorldView(v: FileView): FileView;
