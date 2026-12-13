/**
 * Chrome native-messaging wire framing: each message is a 4-byte **little-endian** length prefix
 * followed by that many bytes of UTF-8 JSON (the exact protocol Claude Code's
 * `com.anthropic.claude_code_browser_extension` host speaks — see docs/architecture/platform/SURFACES.md §2b).
 * Chrome caps host→browser messages at 1MB and browser→host at 64MB; we stay under the former.
 */

export const MAX_OUT_BYTES = 1024 * 1024 - 64; // headroom under Chrome's 1MB host→browser cap

/** Encode one JSON message as a length-prefixed native-messaging frame. */
export function encodeFrame(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  if (body.length > MAX_OUT_BYTES) {
    throw new Error(`native message too large (${body.length} bytes > ${MAX_OUT_BYTES})`);
  }
  const frame = Buffer.alloc(4 + body.length);
  frame.writeUInt32LE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

/**
 * Incremental decoder: feed it arbitrary chunk boundaries (stdin gives no framing guarantees),
 * get whole JSON messages out. Malformed JSON inside a well-formed frame is surfaced to onError
 * and skipped — one bad frame must not kill the channel.
 */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);

  constructor(
    private onMessage: (msg: unknown) => void,
    private onError?: (err: Error) => void,
  ) {}

  feed(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 4) return;
      const len = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + len) return;
      const body = this.buf.subarray(4, 4 + len);
      this.buf = this.buf.subarray(4 + len);
      try {
        this.onMessage(JSON.parse(body.toString("utf8")));
      } catch (err) {
        this.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }
}
