/**
 * A native USB serial port in the shape the shared byte-framed drivers take (Web Serial's: `open({ baudRate })`,
 * `readable.getReader()`, `writable.getWriter()`, `close()`; packages/runtime/adapters/drivers/serial-bytes.js), over
 * the bytes-only native module. So the phone runs the same servo-bus session as the page and the host, and the native
 * side only moves bytes.
 *
 * A port that closes or is lost ends the reader (`done`), so the session writes `state: unknown`. Nothing reconnects.
 */
import type { CommandagiRobotNativeModule } from "./CommandagiRobotModule";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? "=" : B64[c & 63]!;
  }
  return out;
}
export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0, acc = 0, n = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error("invalid base64 from the serial port");
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

/** What the drivers use of a Web Serial port. */
export interface BytePort {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: { getReader(): { read(): Promise<{ value?: Uint8Array; done: boolean }>; cancel(): Promise<void>; releaseLock(): void } };
  writable: { getWriter(): { write(bytes: Uint8Array): Promise<void>; releaseLock(): void } };
}

/** The native port `port` (an id from listPorts) as a Web Serial-shaped port. */
export function nativePort(mod: CommandagiRobotNativeModule, port: string): BytePort {
  const chunks: Uint8Array[] = [];
  const waiting: ((r: { value?: Uint8Array; done: boolean }) => void)[] = [];
  let ended = false, opened = false;
  const subs: { remove(): void }[] = [];
  const end = () => {
    if (ended) return;
    ended = true;
    for (const s of subs.splice(0)) s.remove();
    for (const w of waiting.splice(0)) w({ done: true });
  };
  return {
    async open({ baudRate }) {
      subs.push(
        mod.addListener("onSerialData", (e) => {
          if (e.port !== port || ended || typeof e.data !== "string") return;
          const bytes = fromBase64(e.data);
          const w = waiting.shift();
          if (w) w({ value: bytes, done: false });
          else chunks.push(bytes);
        }),
        mod.addListener("onSerialClose", (e) => {
          if (e.port === port) end();
        }),
      );
      if (!(await mod.openPort(port, baudRate))) {
        end();
        throw new Error(`the serial port ${port} did not open (unplugged, no USB permission, or already open)`);
      }
      opened = true;
    },
    async close() {
      if (opened) await mod.closePort(port);
      end();
    },
    readable: {
      getReader: () => ({
        read: () =>
          chunks.length ? Promise.resolve({ value: chunks.shift(), done: false }) : ended ? Promise.resolve({ done: true }) : new Promise((r) => waiting.push(r)),
        cancel: async () => end(),
        releaseLock() {},
      }),
    },
    writable: {
      getWriter: () => ({
        write: (bytes: Uint8Array) => mod.writePort(port, toBase64(bytes)),
        releaseLock() {},
      }),
    },
  };
}
