/**
 * SHA-1 and CRC-32 for the pack indexer (packfile.ts).
 *
 * A whole object in memory is hashed with `crypto.subtle` (native everywhere). A stream that is too large
 * to hold — a pushed pack's checksum, a large blob — is hashed in parts: with the Workers runtime's native
 * `crypto.DigestStream` where it exists, else with the JavaScript compression function below (Node, the
 * tests). Both give the same digest; the choice is only about speed.
 */

export interface Sha1Stream {
  update(bytes: Uint8Array): void;
  digest(): Promise<Uint8Array>;
}

/** SHA-1 of bytes held in memory. */
export async function sha1(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-1", bytes as Uint8Array<ArrayBuffer>));
}

type DigestStreamCtor = new (algorithm: string) => WritableStream<Uint8Array> & {
  digest: Promise<ArrayBuffer>;
};

/** SHA-1 over bytes that arrive in parts. */
export function sha1Stream(): Sha1Stream {
  const Native = (globalThis.crypto as unknown as { DigestStream?: DigestStreamCtor }).DigestStream;
  if (!Native) return new JsSha1();
  const stream = new Native("SHA-1");
  const writer = stream.getWriter();
  let failed: unknown = null;
  return {
    update(bytes) {
      // The writes queue in order; an error is kept and thrown by digest().
      writer.write(bytes).catch((e) => (failed ??= e));
    },
    async digest() {
      await writer.close();
      if (failed) throw failed;
      return new Uint8Array(await stream.digest);
    },
  };
}

class JsSha1 implements Sha1Stream {
  private readonly h = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  private readonly w = new Int32Array(80);
  private readonly block = new Uint8Array(64);
  private fill = 0;
  private total = 0;

  update(data: Uint8Array): void {
    let i = 0;
    const n = data.length;
    this.total += n;
    if (this.fill) {
      const take = Math.min(64 - this.fill, n);
      this.block.set(data.subarray(0, take), this.fill);
      this.fill += take;
      i = take;
      if (this.fill < 64) return;
      this.compress(this.block, 0);
      this.fill = 0;
    }
    for (; i + 64 <= n; i += 64) this.compress(data, i);
    if (i < n) {
      this.block.set(data.subarray(i), 0);
      this.fill = n - i;
    }
  }

  private compress(b: Uint8Array, o: number): void {
    const w = this.w;
    for (let t = 0; t < 16; t++) {
      const j = o + t * 4;
      w[t] = (b[j]! << 24) | (b[j + 1]! << 16) | (b[j + 2]! << 8) | b[j + 3]!;
    }
    for (let t = 16; t < 80; t++) {
      const x = w[t - 3]! ^ w[t - 8]! ^ w[t - 14]! ^ w[t - 16]!;
      w[t] = (x << 1) | (x >>> 31);
    }
    const h = this.h;
    let a = h[0]!,
      b1 = h[1]!,
      c = h[2]!,
      d = h[3]!,
      e = h[4]!;
    for (let t = 0; t < 80; t++) {
      const f =
        t < 20
          ? ((b1 & c) | (~b1 & d)) + 0x5a827999
          : t < 40
            ? (b1 ^ c ^ d) + 0x6ed9eba1
            : t < 60
              ? ((b1 & c) | (b1 & d) | (c & d)) - 0x70e44324
              : (b1 ^ c ^ d) - 0x359d3e2a;
      const tmp = (((a << 5) | (a >>> 27)) + f + e + w[t]!) | 0;
      e = d;
      d = c;
      c = (b1 << 30) | (b1 >>> 2);
      b1 = a;
      a = tmp;
    }
    h[0] = (h[0]! + a) | 0;
    h[1] = (h[1]! + b1) | 0;
    h[2] = (h[2]! + c) | 0;
    h[3] = (h[3]! + d) | 0;
    h[4] = (h[4]! + e) | 0;
  }

  async digest(): Promise<Uint8Array> {
    const bits = this.total * 8;
    const pad = new Uint8Array((this.fill < 56 ? 56 : 120) - this.fill + 8);
    pad[0] = 0x80;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, Math.floor(bits / 2 ** 32));
    view.setUint32(pad.length - 4, bits >>> 0);
    this.update(pad);
    const out = new Uint8Array(20);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 5; i++) outView.setInt32(i * 4, this.h[i]!);
    return out;
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** Running CRC-32 (the .idx's per-object checksum). Start with `CRC_START`, end with `crcEnd`. */
export const CRC_START = 0xffffffff;
export function crcUpdate(crc: number, bytes: Uint8Array): number {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return c >>> 0;
}
export function crcByte(crc: number, byte: number): number {
  return (CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0;
}
export function crcEnd(crc: number): number {
  return (crc ^ 0xffffffff) >>> 0;
}
