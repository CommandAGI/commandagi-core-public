/**
 * Acceptance self-test for the gaussian-splat / point-cloud PLY + antimatter `.splat` parsers.
 *
 * The app-3d-design package has NO configured test runner (only `typecheck`/`clean`), so this is a
 * standalone tsx script that builds binary fixtures in-code with DataView and asserts with plain
 * `if (!ok) throw`. Run it with:  pnpm dlx tsx@latest src/cad/io/scientific.selftest.ts
 *
 * Coverage (from the g-splat fidelity note):
 *   - binary little-endian 3DGS PLY WITH f_rest (deg 1) → shDegree 1, sh length = N·3·3, colors correct
 *   - ascii PLY fallback
 *   - generic point-cloud PLY (no gaussian fields) → parsePlyPointCloud works, parsePlySplat throws
 *   - bad/denormalized quaternion → normalized in output
 *   - missing f_rest → shDegree 0, sh undefined
 *   - raw opacity through sigmoid; raw scale through exp (PLY path)
 *   - antimatter `.splat` 32-byte record decodes (linear scale, packed quaternion)
 */

import {
  importScientificFile,
  parsePlyPointCloud,
  parsePlySplat,
  parseSplatAntimatter,
} from "./scientific";

// ----------------------------------------------------------------------------
// tiny assert harness
// ----------------------------------------------------------------------------

let passed = 0;
function check(ok: boolean, msg: string): void {
  if (!ok) throw new Error(`FAIL: ${msg}`);
  passed++;
}
function approx(a: number, b: number, eps = 1e-5): boolean {
  return Math.abs(a - b) <= eps;
}

const SH_C0 = 0.28209479177387814;
function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

// ----------------------------------------------------------------------------
// binary PLY fixture builder (little-endian, all float32 vertex props)
// ----------------------------------------------------------------------------

/** Build a binary_little_endian float32 PLY from an ordered prop-name list and per-vertex rows. */
function buildBinaryPly(propNames: string[], rows: number[][]): ArrayBuffer {
  const header =
    `ply\n` +
    `format binary_little_endian 1.0\n` +
    `element vertex ${rows.length}\n` +
    propNames.map((p) => `property float ${p}\n`).join("") +
    `end_header\n`;
  const headerBytes = new TextEncoder().encode(header);
  const stride = propNames.length * 4;
  const buf = new ArrayBuffer(headerBytes.length + rows.length * stride);
  const u8 = new Uint8Array(buf);
  u8.set(headerBytes, 0);
  const view = new DataView(buf, headerBytes.length);
  let off = 0;
  for (const row of rows) {
    for (const v of row) {
      view.setFloat32(off, v, true);
      off += 4;
    }
  }
  return buf;
}

function textToBuffer(s: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(s);
  // Return a standalone ArrayBuffer slice.
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

// Splat property order (deg 1: 9 f_rest props). f_rest is channel-major: R(0..2) G(3..5) B(6..8).
const SPLAT_PROPS_DEG1 = [
  "x",
  "y",
  "z",
  "scale_0",
  "scale_1",
  "scale_2",
  "rot_0",
  "rot_1",
  "rot_2",
  "rot_3",
  "f_dc_0",
  "f_dc_1",
  "f_dc_2",
  "f_rest_0",
  "f_rest_1",
  "f_rest_2",
  "f_rest_3",
  "f_rest_4",
  "f_rest_5",
  "f_rest_6",
  "f_rest_7",
  "f_rest_8",
  "opacity",
];

const SPLAT_PROPS_DEG0 = [
  "x",
  "y",
  "z",
  "scale_0",
  "scale_1",
  "scale_2",
  "rot_0",
  "rot_1",
  "rot_2",
  "rot_3",
  "f_dc_0",
  "f_dc_1",
  "f_dc_2",
  "opacity",
];

// ============================================================================
// Test 1 — binary LE 3DGS PLY WITH f_rest (deg 1)
// ============================================================================

{
  // Two splats. Distinctive f_dc, log-scales, denormalized quat, raw opacity, distinctive f_rest.
  // f_rest laid out channel-major so we can verify the per-coeff-RGB reinterleave.
  //   splat 0 R band = [10,11,12], G band = [13,14,15], B band = [16,17,18]
  //   splat 1 R band = [20,21,22], G band = [23,24,25], B band = [26,27,28]
  const rows: number[][] = [
    [
      1,
      2,
      3, // xyz
      Math.log(0.1),
      Math.log(0.2),
      Math.log(0.3), // scale_0..2 (log)
      2,
      0,
      0,
      0, // rot_0..3 (w,x,y,z) denormalized (|q|=2)
      1.0,
      -1.0,
      0.0, // f_dc_0..2
      10,
      11,
      12,
      13,
      14,
      15,
      16,
      17,
      18, // f_rest_0..8
      0.0, // opacity → sigmoid(0)=0.5
    ],
    [
      4,
      5,
      6,
      Math.log(1),
      Math.log(1),
      Math.log(1),
      0,
      0,
      3,
      0, // pure-y quat, denormalized
      0.0,
      0.0,
      0.0,
      20,
      21,
      22,
      23,
      24,
      25,
      26,
      27,
      28,
      2.0, // opacity → sigmoid(2)
    ],
  ];
  const buf = buildBinaryPly(SPLAT_PROPS_DEG1, rows);
  const feat = parsePlySplat(buf, "deg1.ply");

  check(feat.type === "gaussianSplat", "t1: type gaussianSplat");
  check(feat.count === 2, "t1: count 2");
  check(feat.shDegree === 1, `t1: shDegree 1 (got ${feat.shDegree})`);
  check(feat.sh !== undefined, "t1: sh present");
  check(feat.sh!.length === 2 * 3 * 3, `t1: sh length N*3*3=18 (got ${feat.sh!.length})`);
  check(feat.source?.shDegree === 1, "t1: source.shDegree 1");
  check(feat.source?.splatCount === 2, "t1: source.splatCount 2");
  check(feat.source?.format === "ply-splat", "t1: source.format ply-splat");

  // colors: DC → base color; opacity → sigmoid.
  check(approx(feat.colors[0]!, 0.5 + SH_C0 * 1.0), "t1: r0");
  check(approx(feat.colors[1]!, 0.5 + SH_C0 * -1.0), "t1: g0");
  check(approx(feat.colors[2]!, 0.5 + SH_C0 * 0.0), "t1: b0");
  check(approx(feat.colors[3]!, sigmoid(0)), "t1: a0 sigmoid");
  check(approx(feat.colors[7]!, sigmoid(2)), "t1: a1 sigmoid(2)");

  // scale exp'd.
  check(approx(feat.scales[0]!, 0.1), "t1: scale exp 0.1");
  check(approx(feat.scales[1]!, 0.2), "t1: scale exp 0.2");
  check(approx(feat.scales[2]!, 0.3), "t1: scale exp 0.3");

  // sh reinterleave for splat 0: per coeff c → [R_c, G_c, B_c]
  //   c0 → [10,13,16], c1 → [11,14,17], c2 → [12,15,18]
  const expect0 = [10, 13, 16, 11, 14, 17, 12, 15, 18];
  for (let k = 0; k < 9; k++) {
    check(approx(feat.sh![k]!, expect0[k]!), `t1: sh0[${k}] = ${expect0[k]} (got ${feat.sh![k]})`);
  }
  // splat 1 → c0[20,23,26] c1[21,24,27] c2[22,25,28]
  const expect1 = [20, 23, 26, 21, 24, 27, 22, 25, 28];
  for (let k = 0; k < 9; k++) {
    check(approx(feat.sh![9 + k]!, expect1[k]!), `t1: sh1[${k}] = ${expect1[k]}`);
  }

  // quaternion normalized: rot0 was (w=2,x,y,z=0) → [x,y,z,w] = [0,0,0,1]
  check(
    approx(feat.rotations[0]!, 0) && approx(feat.rotations[3]!, 1),
    "t1: quat0 normalized to [0,0,0,1]",
  );
  const qn = Math.hypot(...feat.rotations.slice(0, 4));
  check(approx(qn, 1), `t1: quat0 unit norm (got ${qn})`);
}

// ============================================================================
// Test 2 — ascii PLY splat fallback (deg 0)
// ============================================================================

{
  const asciiHeader =
    `ply\n` +
    `format ascii 1.0\n` +
    `element vertex 1\n` +
    SPLAT_PROPS_DEG0.map((p) => `property float ${p}\n`).join("") +
    `end_header\n`;
  // x y z s0 s1 s2 r0 r1 r2 r3 dc0 dc1 dc2 opacity
  const body = `0 0 0 ${Math.log(2)} ${Math.log(2)} ${Math.log(2)} 1 0 0 0 0 0 0 0\n`;
  const buf = textToBuffer(asciiHeader + body);
  const feat = parsePlySplat(buf, "ascii.ply");
  check(feat.count === 1, "t2: ascii count 1");
  check(feat.shDegree === 0, "t2: ascii shDegree 0");
  check(feat.sh === undefined, "t2: ascii sh undefined");
  check(approx(feat.scales[0]!, 2), "t2: ascii scale exp 2");
  check(approx(feat.colors[3]!, 0.5), "t2: ascii opacity sigmoid(0)=0.5");
}

// ============================================================================
// Test 3 — generic point-cloud PLY: pointcloud works, splat throws
// ============================================================================

{
  const buf = buildBinaryPly(
    ["x", "y", "z"],
    [
      [1, 2, 3],
      [4, 5, 6],
    ],
  );
  let threw = false;
  try {
    parsePlySplat(buf);
  } catch {
    threw = true;
  }
  check(threw, "t3: parsePlySplat throws on plain point cloud");

  const pc = parsePlyPointCloud(buf, "cloud.ply");
  check(pc.type === "pointCloud", "t3: pointCloud type");
  check(pc.positions.length === 6, "t3: pointCloud 2 pts");
  check(pc.colors === undefined, "t3: pointCloud no colors");
  check(approx(pc.positions[3]!, 4), "t3: pointCloud x1");
}

// ============================================================================
// Test 4 — missing f_rest → shDegree 0, sh undefined (deg 0 binary)
// ============================================================================

{
  const rows: number[][] = [
    [7, 8, 9, Math.log(0.5), Math.log(0.5), Math.log(0.5), 1, 0, 0, 0, 0.2, 0.3, 0.4, 1.0],
  ];
  const buf = buildBinaryPly(SPLAT_PROPS_DEG0, rows);
  const feat = parsePlySplat(buf);
  check(feat.shDegree === 0, "t4: shDegree 0 when no f_rest");
  check(feat.sh === undefined, "t4: sh undefined");
  check(feat.source?.shDegree === 0, "t4: source.shDegree 0");
  check(approx(feat.scales[0]!, 0.5), "t4: scale exp 0.5");
  check(approx(feat.colors[3]!, sigmoid(1.0)), "t4: opacity sigmoid(1)");
}

// ============================================================================
// Test 5 — antimatter15 `.splat` 32-byte record decode
// ============================================================================

{
  const N = 3;
  const buf = new ArrayBuffer(N * 32);
  const view = new DataView(buf);
  for (let i = 0; i < N; i++) {
    const b = i * 32;
    view.setFloat32(b, i + 0.5, true); // x
    view.setFloat32(b + 4, i + 1.5, true); // y
    view.setFloat32(b + 8, i + 2.5, true); // z
    view.setFloat32(b + 12, 0.11, true); // scale x (LINEAR, not log)
    view.setFloat32(b + 16, 0.22, true); // scale y
    view.setFloat32(b + 20, 0.33, true); // scale z
    view.setUint8(b + 24, 255); // r
    view.setUint8(b + 25, 128); // g
    view.setUint8(b + 26, 0); // b
    view.setUint8(b + 27, 64); // a
    // Quaternion packed [w,x,y,z] as q*128+128. Choose w=1,x=y=z=0 → bytes 256(clamp→255),128,128,128.
    view.setUint8(b + 28, 255); // w ~ (255-128)/128 ≈ 0.992
    view.setUint8(b + 29, 128); // x = 0
    view.setUint8(b + 30, 128); // y = 0
    view.setUint8(b + 31, 128); // z = 0
  }
  const feat = parseSplatAntimatter(buf, "scene.splat");
  check(feat.type === "gaussianSplat", "t5: type");
  check(feat.count === N, `t5: count ${N}`);
  check(feat.shDegree === 0, "t5: shDegree 0");
  check(feat.source?.format === "splat", "t5: source.format splat");
  check(feat.source?.splatCount === N, "t5: source.splatCount");

  check(approx(feat.positions[0]!, 0.5), "t5: pos x0");
  check(approx(feat.positions[3]!, 1.5), "t5: pos x1");

  // scales LINEAR — NOT exp'd.
  check(approx(feat.scales[0]!, 0.11), "t5: scale x linear 0.11");
  check(approx(feat.scales[1]!, 0.22), "t5: scale y linear 0.22");
  check(approx(feat.scales[2]!, 0.33), "t5: scale z linear 0.33");

  // colors /255
  check(approx(feat.colors[0]!, 1), "t5: r=255/255");
  check(approx(feat.colors[1]!, 128 / 255), "t5: g=128/255");
  check(approx(feat.colors[2]!, 0), "t5: b=0");
  check(approx(feat.colors[3]!, 64 / 255), "t5: a=64/255");

  // quaternion output [x,y,z,w], normalized to unit.
  const qn = Math.hypot(...feat.rotations.slice(0, 4));
  check(approx(qn, 1), `t5: quat unit (got ${qn})`);
  check(
    approx(feat.rotations[0]!, 0) && approx(feat.rotations[1]!, 0) && approx(feat.rotations[2]!, 0),
    "t5: quat xyz≈0",
  );
  check(feat.rotations[3]! > 0.99, "t5: quat w≈1");

  // Bad byte length → throws.
  let threw = false;
  try {
    parseSplatAntimatter(new ArrayBuffer(31));
  } catch {
    threw = true;
  }
  check(threw, "t5: non-32-multiple throws");
}

// ============================================================================
// Test 6 — dispatcher: .splat picks antimatter, then falls back to PLY-splat
// ============================================================================

{
  // A 32-multiple antimatter buffer routed via importScientificFile(".splat").
  const buf = new ArrayBuffer(32);
  const view = new DataView(buf);
  view.setFloat32(0, 1, true);
  view.setUint8(28, 200);
  view.setUint8(29, 128);
  view.setUint8(30, 128);
  view.setUint8(31, 128);
  const feat = importScientificFile("scene.splat", buf);
  check(feat !== null && feat.type === "gaussianSplat", "t6: .splat → gaussianSplat");
  check((feat as any).source?.format === "splat", "t6: routed to antimatter parser");

  // A gaussian PLY saved with a `.splat` name (NOT a 32-multiple) → falls back to parsePlySplat.
  const plyRows: number[][] = [
    [0, 0, 0, Math.log(1), Math.log(1), Math.log(1), 1, 0, 0, 0, 0, 0, 0, 0.0],
  ];
  const plyBuf = buildBinaryPly(SPLAT_PROPS_DEG0, plyRows);
  // Guard: header+body length must not be a clean 32-multiple for this test to exercise the fallback.
  if (plyBuf.byteLength % 32 !== 0) {
    const feat2 = importScientificFile("weird.splat", plyBuf);
    check(
      feat2 !== null && feat2.type === "gaussianSplat",
      "t6: .splat PLY fallback → gaussianSplat",
    );
    check((feat2 as any).source?.format === "ply-splat", "t6: fallback used parsePlySplat");
  } else {
    // If it happened to be a 32-multiple, at least confirm import returns a splat.
    const feat2 = importScientificFile("weird.splat", plyBuf);
    check(
      feat2 !== null && feat2.type === "gaussianSplat",
      "t6: .splat 32-multiple → gaussianSplat",
    );
  }
}

// eslint-disable-next-line no-console
console.log(`OK — ${passed} assertions passed`);
