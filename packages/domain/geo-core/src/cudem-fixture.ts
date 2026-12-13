// A small CUDEM file built the way NCEI's are (tiled, Deflate, floating-point predictor), for tests: ./cudem.test.ts and
// the viewer's water job (packages/applets/3d-design/src/ui/ui/waterJob.test.ts). Not exported from `index.ts`.
import { deflateSync } from "node:zlib";

/** TIFF's floating-point predictor, forward: the bytes of each row in four planes, most significant first, then differenced. */
export function predict(rows: Float32Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const w = new DataView(new ArrayBuffer(4));
  for (let r = 0; r < height; r++) {
    const o = r * width * 4;
    for (let j = 0; j < width; j++) {
      w.setFloat32(0, rows[r * width + j]!, false);
      for (let b = 0; b < 4; b++) out[o + b * width + j] = w.getUint8(b);
    }
    for (let i = width * 4 - 1; i > 0; i--) out[o + i] = (out[o + i]! - out[o + i - 1]!) & 255;
  }
  return out;
}

/** Where a fixture file lies: the north-west corner of its first pixel and the pixel size (degrees). */
export interface CudemCorner {
  west: number;
  north: number;
  pixel: number;
}

/** A 16 × 16 file of 8 × 8 blocks, georeferenced at (-122.5, 38.0) with 1/100° pixels unless `corner` says otherwise, heights a function of the pixel. */
export function smallCudem(height: (x: number, y: number) => number, corner: CudemCorner = { west: -122.5, north: 38.0, pixel: 0.01 }): Uint8Array {
  const W = 16, T = 8;
  const blocks: Uint8Array[] = [];
  for (let by = 0; by < 2; by++)
    for (let bx = 0; bx < 2; bx++) {
      const f = new Float32Array(T * T);
      for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) f[y * T + x] = height(bx * T + x, by * T + y);
      blocks.push(new Uint8Array(deflateSync(predict(f, T, T))));
    }
  const entries: Array<[number, number, number, number[]]> = []; // tag, type, count, values
  const dataStart = 8 + 2 + 13 * 12 + 4;
  let extra = dataStart;
  const parts: Uint8Array[] = [];
  const place = (bytes: Uint8Array): number => {
    const at = extra;
    parts.push(bytes);
    extra += bytes.length;
    return at;
  };
  const u32s = (v: number[]) => new Uint8Array(new Uint32Array(v).buffer);
  const f64s = (v: number[]) => new Uint8Array(new Float64Array(v).buffer);
  const offsetsAt = place(new Uint8Array(16)), countsAt = place(new Uint8Array(16));
  const scaleAt = place(f64s([corner.pixel, corner.pixel, 0])), tieAt = place(f64s([0, 0, 0, corner.west, corner.north, 0]));
  const ndAt = place(new Uint8Array([...Buffer.from("-9999\0")]));
  const offs: number[] = [], cnts: number[] = [];
  for (const b of blocks) (offs.push(extra), cnts.push(b.length), place(b));
  parts[0] = u32s(offs);
  parts[1] = u32s(cnts);
  entries.push([256, 3, 1, [W]], [257, 3, 1, [W]], [258, 3, 1, [32]], [259, 3, 1, [8]], [317, 3, 1, [3]], [322, 3, 1, [T]], [323, 3, 1, [T]], [339, 3, 1, [3]]);
  const out = new Uint8Array(extra);
  const dv = new DataView(out.buffer);
  out.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  type Entry = [number, number, number, number];
  const all: Entry[] = [
    ...entries.map(([t, ty, c, v]): Entry => [t, ty, c, v[0]!]),
    [324, 4, 4, offsetsAt], [325, 4, 4, countsAt], [33550, 12, 3, scaleAt], [33922, 12, 6, tieAt], [42113, 2, 6, ndAt],
  ];
  all.sort((a, b) => a[0] - b[0]);
  dv.setUint16(8, all.length, true);
  all.forEach(([tag, type, count, val], k) => {
    const e = 10 + k * 12;
    dv.setUint16(e, tag, true);
    dv.setUint16(e + 2, type, true);
    dv.setUint32(e + 4, count, true);
    if (type === 3 && count === 1) dv.setUint16(e + 8, val, true);
    else dv.setUint32(e + 8, val, true);
  });
  let at = dataStart;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}
