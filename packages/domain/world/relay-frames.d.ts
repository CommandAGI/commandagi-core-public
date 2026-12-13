/** Types for relay-frames.js (the relay's binary push frame). */
export declare const FRAME_MAGIC: number;
export declare const FRAME_VERSION: number;
export declare const BYTE_KINDS: readonly string[];
export declare const FRAME_MAX: number;
export declare function isPushFrame(buf: Uint8Array | ArrayBuffer): boolean;
export declare function encodePush(
  stream: string,
  meta: Record<string, unknown>,
  bytes?: Uint8Array | ArrayBuffer,
): Uint8Array;
export declare function decodePush(
  buf: Uint8Array | ArrayBuffer,
): { stream: string; meta: Record<string, unknown>; bytes: Uint8Array } | null;
export declare function toBase64(bytes: Uint8Array | ArrayBuffer): string;
export declare function fromBase64(text: string): Uint8Array;
export declare function pushJson(
  meta: Record<string, unknown>,
  bytes: Uint8Array | ArrayBuffer,
): Record<string, unknown>;
export declare function pushFromJson(data: unknown): { meta: Record<string, unknown>; bytes: Uint8Array } | null;
export declare function pushWeight(data: unknown): number;
export declare function encodeFollowFrame(message: Record<string, unknown>, bytes?: Uint8Array | ArrayBuffer): Uint8Array;
export declare function followFrameReader(): {
  feed(chunk: Uint8Array | ArrayBuffer): Array<Record<string, any>>;
};
