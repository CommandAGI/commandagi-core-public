/**
 * TEST-ONLY loaders for the mirrored CC0 data in `./data`.
 *
 * Node-only (`node:fs`, `node:zlib`) and imported by nothing outside a `*.test.ts` — the engine itself
 * never reads a file. It exists so the tests can assert against MakeHuman's REAL published bytes rather
 * than fixtures we wrote ourselves: a test built from this port's own output would lock in whatever this
 * port currently does, including its bugs.
 *
 * The committed subset is deliberately small (1.2 MB): the whole repacked corpus is 43 MB and lives on
 * R2. What is here is exactly what the anchors need — the base mesh, the 564-name index, one target in
 * its ORIGINAL ASCII form (so the lossless claim has something outside our own codec to be checked
 * against), the eight targets a neutral body actually uses, and one sparse target for codec coverage.
 */

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import {
  decodeBaseMesh,
  decodeSkinWeights,
  decodeTarget,
  type BaseMesh,
  type PackedSkinWeights,
  type PackedTarget,
  type SkinWeightRow,
  type TargetDelta,
} from "./format";
import { decodeThoraxRibs, type ThoraxRibModel } from "./ribs";
import { decodeSkeleton, type MakeHumanSkeleton, type SkeletonJson } from "./skeleton";

const dataUrl = (name: string): URL => new URL(`./data/${name}`, import.meta.url);

function readGz(name: string): Uint8Array {
  return new Uint8Array(gunzipSync(readFileSync(dataUrl(name))));
}

let cachedBaseMesh: BaseMesh | null = null;

/** The hm08 base mesh: 19,158 vertices, 21,334 uvs, 18,486 quads, 139 groups. */
export function baseMesh(): BaseMesh {
  if (!cachedBaseMesh) cachedBaseMesh = decodeBaseMesh(readGz("basemesh-hm08.mhb.gz"));
  return cachedBaseMesh;
}

/**
 * The 564 macro target paths, exactly as they appear in `makehumancommunity/makehuman@a8bc2d54`.
 *
 * Produced by `tools/stage-corpus.ts` from a directory walk of the real tree, NOT from this port's own
 * `enumerateMacroTargets()` — which is the whole point, since that is what it is used to check.
 */
export function macroTargetIndex(): string[] {
  return JSON.parse(readFileSync(dataUrl("macro-target-index.json"), "utf8")) as string[];
}

/** One `macro.json` segment: a slider interval and the value keyword at each end (`""` = no target). */
export interface MacroJsonPart {
  lowest: number;
  highest: number;
  low: string;
  high: string;
}

export interface MacroJson {
  macrotargets: Record<string, { label: string; parts: MacroJsonPart[] }>;
  combinations: Record<string, string[]>;
}

/** MPFB2's `macro.json`, mirrored verbatim. The declaration `macro.ts` is checked against. */
export function macroJson(): MacroJson {
  return JSON.parse(readFileSync(dataUrl("macro.json"), "utf8")) as MacroJson;
}

/** The one target kept in its upstream ASCII form, parsed. Decimetres. */
export function asciiTarget(): { path: string; deltas: TargetDelta[] } {
  const text = new TextDecoder().decode(readGz("fixtures/caucasian-female-young.target.gz"));
  const deltas: TargetDelta[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const p = line.split(/\s+/);
    deltas.push({
      index: Number.parseInt(p[0]!, 10),
      dx: Number.parseFloat(p[1]!),
      dy: Number.parseFloat(p[2]!),
      dz: Number.parseFloat(p[3]!),
    });
  }
  return { path: "macrodetails/caucasian-female-young.target", deltas };
}

/** Packed-target fixtures, keyed by the corpus path the solver produces. */
const PACKED_FIXTURES: Record<string, string> = {
  "macrodetails/african-female-young.target": "fixtures/african-female-young.mht.gz",
  "macrodetails/african-male-young.target": "fixtures/african-male-young.mht.gz",
  "macrodetails/asian-female-young.target": "fixtures/asian-female-young.mht.gz",
  "macrodetails/asian-male-young.target": "fixtures/asian-male-young.mht.gz",
  "macrodetails/caucasian-female-young.target": "fixtures/caucasian-female-young.mht.gz",
  "macrodetails/caucasian-male-young.target": "fixtures/caucasian-male-young.mht.gz",
  "macrodetails/universal-female-young-averagemuscle-averageweight.target":
    "fixtures/universal-female-young-averagemuscle-averageweight.mht.gz",
  "macrodetails/universal-male-young-averagemuscle-averageweight.target":
    "fixtures/universal-male-young-averagemuscle-averageweight.mht.gz",
  // The four corners of the muscle × weight square, for the female young body. These are here for one
  // reason: the detail channel's must-fail control is "a body at weight = 1 shows no rib relief", and a
  // suite that can only build the NEUTRAL body cannot state that control at all — it would be asserting
  // the absence of ribs on a body it never varied. Fetched from the mirror and checked byte-for-byte
  // against `MANIFEST.json`'s recorded SHA-256 before being committed, like every other fixture here.
  "macrodetails/universal-female-young-averagemuscle-maxweight.target":
    "fixtures/universal-female-young-averagemuscle-maxweight.mht.gz",
  "macrodetails/universal-female-young-averagemuscle-minweight.target":
    "fixtures/universal-female-young-averagemuscle-minweight.mht.gz",
  "macrodetails/universal-female-young-maxmuscle-averageweight.target":
    "fixtures/universal-female-young-maxmuscle-averageweight.mht.gz",
  "macrodetails/universal-female-young-maxmuscle-minweight.target":
    "fixtures/universal-female-young-maxmuscle-minweight.mht.gz",
  "macrodetails/universal-female-young-minmuscle-maxweight.target":
    "fixtures/universal-female-young-minmuscle-maxweight.mht.gz",
  "breast/female-young-averagemuscle-averageweight-maxcup-maxfirmness.target":
    "fixtures/breast-female-young-averagemuscle-averageweight-maxcup-maxfirmness.mht.gz",
};

/** Raw packed bytes for one fixture path. Throws on anything not committed — never a silent empty. */
export function packedTargetBytes(path: string): Uint8Array {
  const file = PACKED_FIXTURES[path];
  if (!file)
    throw new Error(
      `no committed fixture for ${path}; the committed subset is ${Object.keys(PACKED_FIXTURES).join(", ")}`,
    );
  return readGz(file);
}

/** Decoded fixture target. */
export function packedTarget(path: string): PackedTarget {
  return decodeTarget(packedTargetBytes(path));
}

/** Every fixture path that is committed. */
export function fixturePaths(): string[] {
  return Object.keys(PACKED_FIXTURES);
}

// ---------------------------------------------------------------------------------------------
// Rig data
// ---------------------------------------------------------------------------------------------

let cachedWeights: PackedSkinWeights | null = null;

/** The shipped skin weights, repacked: 139 groups, 57,107 pairs, still UNNORMALISED. */
export function packedSkinWeights(): PackedSkinWeights {
  if (!cachedWeights) cachedWeights = decodeSkinWeights(readGz("default-weights.mhw1.gz"));
  return cachedWeights;
}

/**
 * `default_weights.mhw` in its ORIGINAL upstream JSON, parsed.
 *
 * Committed alongside the packed blob for the same reason `asciiTarget()` is: a codec checked only
 * against its own output proves nothing. This is MakeHuman's published bytes, so "the uint16 repack is
 * lossless" has something outside this port to be checked against.
 */
export function sourceSkinWeights(): { name: string; rows: SkinWeightRow[] }[] {
  const text = new TextDecoder().decode(readGz("fixtures/default_weights.mhw.gz"));
  const parsed = JSON.parse(text) as { weights: Record<string, [number, number][]> };
  return Object.entries(parsed.weights).map(([name, rows]) => ({
    name,
    rows: rows.map(([index, weight]) => ({ index, weight })),
  }));
}

let cachedSkeleton: MakeHumanSkeleton | null = null;

/**
 * `default.mhskel`, restaged and decoded: 163 bones, 326 joint vertex sets, 163 rotation planes.
 *
 * Committed for the same reason the base mesh and the weight file are — every rigged body needs this
 * exact declaration, and at 8 KB gzipped it is smaller than either.
 */
export function skeletonDeclaration(): MakeHumanSkeleton {
  if (!cachedSkeleton)
    cachedSkeleton = decodeSkeleton(
      JSON.parse(new TextDecoder().decode(readGz("default-rig.json.gz"))) as SkeletonJson,
    );
  return cachedSkeleton;
}

/**
 * The 163 bone names `default.mhskel` declares, in file order.
 *
 * Staged from the real skeleton file, NOT from the weight groups — which is the point: it is the
 * independent list the "24 bones deform nothing" claim is checked against. Deriving it from the weight
 * file would make that check vacuous.
 */
export function skeletonBoneNames(): string[] {
  return JSON.parse(readFileSync(dataUrl("rig-bone-names.json"), "utf8")) as string[];
}

/**
 * The base mesh's exact left/right vertex pairing: `mirrorPairs()[v]` is the vertex at `(-x, y, z)`.
 *
 * hm08 IS exactly mirror-symmetric — all 19,158 vertices pair, every one unambiguously, with a residual
 * of **0.0 in double precision** (verified here rather than asserted: `mirror.test.ts` recomputes it).
 * That makes it the sharpest anchor this port has, because index bugs, planar-unpacking bugs and
 * weight-scaling bugs all break the symmetry and **nothing else in the suite notices** — a body that is
 * subtly wrong everywhere still has the right vertex count, the right bounds and the right triangles.
 */
/**
 * The baked thorax rib model — twelve centrelines in hm08's frame plus the measured attenuation law.
 *
 * Committed under `data/` like the base mesh and the weights, and for the same reason: at 12 KB it is
 * smaller than any of them, and every body that renders a chest needs this exact file.
 */
export function thoraxRibs(): ThoraxRibModel {
  return decodeThoraxRibs(readGz("thorax-ribs.json.gz"));
}

export function mirrorPairs(): Int32Array {
  const base = baseMesh();
  const byPosition = new Map<string, number>();
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  for (let v = 0; v < base.vertexCount; v++)
    byPosition.set(
      key(base.positions[v * 3]!, base.positions[v * 3 + 1]!, base.positions[v * 3 + 2]!),
      v,
    );
  const pairs = new Int32Array(base.vertexCount).fill(-1);
  for (let v = 0; v < base.vertexCount; v++) {
    // `-0` and `0` stringify differently, so normalise the sign-flipped x through `+ 0`.
    const mirrored = byPosition.get(
      key(-base.positions[v * 3]! + 0, base.positions[v * 3 + 1]!, base.positions[v * 3 + 2]!),
    );
    if (mirrored === undefined) throw new Error(`base mesh vertex ${v} has no mirror partner`);
    pairs[v] = mirrored;
  }
  return pairs;
}

/** The mirror of a bone/weight-group name: `X.L` ⇄ `X.R`, and a centre bone is its own mirror. */
export function mirrorBoneName(name: string): string {
  if (name.endsWith(".L")) return `${name.slice(0, -2)}.R`;
  if (name.endsWith(".R")) return `${name.slice(0, -2)}.L`;
  return name;
}
