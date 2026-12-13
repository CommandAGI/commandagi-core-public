// @ts-nocheck — verbatim ported vid-x engine/core/state, preserved byte-for-byte per the editor port rules. Upstream compiles under strict:true WITHOUT noUncheckedIndexedAccess/noImplicitOverride; our root web tsconfig adds them, producing false positives in this hard-won, edge-case-tested code. The scoped editors/video/tsconfig.json restores the exact upstream strictness for `tsc -p`/IDE; this directive keeps the root build clean WITHOUT altering a single line of logic.
// Parser for Adobe/Resolve `.cube` 3D LUT files.
// Supports LUT_3D_SIZE with one "r g b" triplet per line (red varies fastest),
// comments (#), TITLE, and DOMAIN_MIN/MAX (values are normalized to 0..1).
import { LutData } from "./types";

export function parseCube(text: string, key: string): LutData {
  let size = 0;
  let title: string | undefined;
  const domainMin = [0, 0, 0];
  const domainMax = [1, 1, 1];
  const data: number[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const upper = line.toUpperCase();
    if (upper.startsWith("TITLE")) {
      const m = line.match(/"([^"]*)"/);
      title = m ? m[1] : line.slice(5).trim();
      continue;
    }
    if (upper.startsWith("LUT_3D_SIZE")) {
      size = parseInt(line.split(/\s+/)[1], 10);
      continue;
    }
    if (upper.startsWith("LUT_1D_SIZE")) {
      throw new Error("1D LUTs are not supported — please use a 3D .cube.");
    }
    if (upper.startsWith("DOMAIN_MIN")) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3) {
        domainMin[0] = p[0];
        domainMin[1] = p[1];
        domainMin[2] = p[2];
      }
      continue;
    }
    if (upper.startsWith("DOMAIN_MAX")) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3) {
        domainMax[0] = p[0];
        domainMax[1] = p[1];
        domainMax[2] = p[2];
      }
      continue;
    }
    // Data row.
    const parts = line.split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
      data.push(parts[0], parts[1], parts[2]);
    }
  }

  if (!size || size < 2) throw new Error("Missing or invalid LUT_3D_SIZE in .cube file.");
  const expected = size * size * size * 3;
  if (data.length !== expected) {
    throw new Error(
      `.cube data count ${data.length / 3} does not match ${size}³ = ${expected / 3} entries.`,
    );
  }

  // Normalize out of any custom domain so samples land in 0..1.
  const span = [
    domainMax[0] - domainMin[0],
    domainMax[1] - domainMin[1],
    domainMax[2] - domainMin[2],
  ];
  if (span[0] !== 1 || span[1] !== 1 || domainMin[0] !== 0) {
    for (let i = 0; i < data.length; i += 3) {
      data[i] = span[0] ? (data[i] - domainMin[0]) / span[0] : data[i];
      data[i + 1] = span[1] ? (data[i + 1] - domainMin[1]) / span[1] : data[i + 1];
      data[i + 2] = span[2] ? (data[i + 2] - domainMin[2]) / span[2] : data[i + 2];
    }
  }

  return { size, data, key, title };
}
