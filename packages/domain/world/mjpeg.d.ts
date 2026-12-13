/** Types for mjpeg.js (a stream's `video.mjpeg`: stamped JPEG frames; docs/worlds-and-runs.md). */
export interface MjpegFrame {
  offset: number;
  length: number;
  /** The frame's capture time (ISO), or null when it carries no stamp. */
  t: string | null;
}
export declare function stampFrame(frame: Uint8Array | ArrayBuffer, t: string): Uint8Array;
export declare function parseMjpeg(bytes: Uint8Array | ArrayBuffer): {
  frames: MjpegFrame[];
  incomplete: number;
  problems: Array<{ offset: number; message: string }>;
};
export declare function frameTimes(
  frames: MjpegFrame[],
  startMs?: number | null,
): { times: number[]; duration: number; stamped: boolean };
export declare function frameAt(times: number[], seconds: number): number;
/** Frame indices to sample: `fps` a second when stamped (`times` in seconds), else spread across the frames. */
export declare function sampledFrames(
  frames: MjpegFrame[],
  times: number[],
  opts?: { fps?: number; limit?: number; stamped?: boolean },
): number[];
export declare function nextStampedFrame(
  bytes: Uint8Array | ArrayBuffer,
  from?: number,
): { offset: number; t: string } | null;
/** A JPEG's size from its start-of-frame segment, or null when it has none. */
export declare function jpegSize(frame: Uint8Array | ArrayBuffer): { width: number; height: number } | null;
