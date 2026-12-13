/**
 * Minimal WebSerial typings and the page's serial entry point. The servo buses themselves are the one servo-bus
 * session (packages/runtime/adapters/drivers/servo-bus.js); see webSerialArm.ts.
 */

// ── Minimal Web Serial typings (lib.dom doesn't ship them everywhere) ───────────
export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}
export interface SerialLike {
  requestPort(options?: {
    filters?: { usbVendorId?: number; usbProductId?: number }[];
  }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}
export function serial(): SerialLike | null {
  const s = (navigator as unknown as { serial?: SerialLike }).serial;
  return s ?? null;
}
