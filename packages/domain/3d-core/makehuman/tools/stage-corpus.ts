/**
 * OFFLINE STAGER — turn a checkout of MakeHuman's CC0 data into the mirror this port reads.
 *
 * Run it against a sparse clone of `makehumancommunity/makehuman` pinned to the commit in
 * `../provenance.ts`:
 *
 *   git clone --depth 1 --filter=blob:none --no-checkout --sparse \
 *       https://github.com/makehumancommunity/makehuman.git /tmp/makehuman
 *   git -C /tmp/makehuman sparse-checkout set --no-cone \
 *       makehuman/data/targets/macrodetails makehuman/data/targets/breast \
 *       makehuman/data/3dobjs makehuman/data/rigs
 *   git -C /tmp/makehuman checkout
 *
 *   node --import tsx src/model/makehuman/tools/stage-corpus.ts --source /tmp/makehuman --out /tmp/mh-mirror
 *
 * What it emits:
 *   <out>/targets/**.mht            564 packed targets, the objects that go to R2
 *   <out>/basemesh-hm08.mhb         the packed base mesh (also committed, gzipped, under ../data)
 *   <out>/default-weights.mhw1      the packed skin weights (also committed, gzipped, under ../data)
 *   <out>/rig-bone-names.json       default.mhskel's 163 bone names — the anchor for "24 deform nothing"
 *   <out>/MANIFEST.json             provenance + SHA-256 per file, upstream and packed
 *   <out>/macro-target-index.json   the 564 upstream paths, sorted — the anti-toy anchor for the tests
 *
 * It writes NOTHING into the package by itself. Copying the small artefacts into `../data` (with a prettier
 * pass on the JSON, so the formatter and this generator do not disagree forever) and pushing the blobs to
 * R2 are separate, deliberate steps — both spelled out in `../data/NOTICE.md`.
 *
 * This is a data-mirroring tool, not part of the engine: it is the only file here allowed to touch the
 * filesystem, and nothing in `../` imports it.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import {
  encodeBaseMesh,
  encodeSkinWeights,
  encodeTarget,
  type SkinWeightRow,
  type TargetDelta,
} from "../format";
import {
  MAKEHUMAN_R2_PREFIX,
  MAKEHUMAN_SOURCES,
  type CorpusManifest,
  type MirroredObject,
} from "../provenance";

// ---------------------------------------------------------------------------------------------
// arguments
// ---------------------------------------------------------------------------------------------

function argument(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || i + 1 >= process.argv.length) throw new Error(`missing required argument --${name}`);
  return process.argv[i + 1]!;
}

const SOURCE = resolve(argument("source"));
const OUT = resolve(argument("out"));

const DATA = join(SOURCE, "makehuman", "data");
const TARGETS = join(DATA, "targets");

// ---------------------------------------------------------------------------------------------
// the macro subset, read off the tree rather than declared
// ---------------------------------------------------------------------------------------------

/**
 * The macro-reachable subset is exactly: everything under `targets/macrodetails/`, plus the
 * `targets/breast/female-*` family. The other 12 files in `breast/` (`breast-dist-decr` and friends) are
 * detail modifiers driven by their own sliders, not by the macro system, and the other 716 targets in the
 * corpus belong to the non-macro modifier system this track does not cover.
 *
 * Discovered from the directory rather than generated from our own family declaration ON PURPOSE: the
 * index this produces is what `targets.test.ts` checks our enumeration AGAINST, so generating it from the
 * enumeration would make the check vacuous.
 */
function macroTargetPaths(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.endsWith(".target")) continue;
      const rel = relative(TARGETS, full);
      if (rel.startsWith("macrodetails/") || rel.startsWith("breast/female-")) out.push(rel);
    }
  };
  walk(TARGETS);
  return out.sort();
}

// ---------------------------------------------------------------------------------------------
// parsers
// ---------------------------------------------------------------------------------------------

/** `<index> <dx> <dy> <dz>` per line, `#` comments, decimetres. */
function parseTarget(text: string, path: string): TargetDelta[] {
  const out: TargetDelta[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 4) throw new Error(`${path}: malformed line ${JSON.stringify(line)}`);
    out.push({
      index: Number.parseInt(parts[0]!, 10),
      dx: Number.parseFloat(parts[1]!),
      dy: Number.parseFloat(parts[2]!),
      dz: Number.parseFloat(parts[3]!),
    });
  }
  return out;
}

interface ParsedObj {
  positions: number[];
  uvs: number[];
  faceVertices: number[];
  faceUvs: number[];
  groups: { name: string; vertices: number[]; faces: number[] }[];
  bodyVertexCount: number;
}

function parseObj(text: string): ParsedObj {
  const positions: number[] = [];
  const uvs: number[] = [];
  const faceVertices: number[] = [];
  const faceUvs: number[] = [];
  const groupFaces = new Map<string, number[]>();
  const order: string[] = [];
  let current: string | null = null;
  let faceCount = 0;

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("v ")) {
      const p = line.split(/\s+/);
      positions.push(Number.parseFloat(p[1]!), Number.parseFloat(p[2]!), Number.parseFloat(p[3]!));
    } else if (line.startsWith("vt ")) {
      const p = line.split(/\s+/);
      uvs.push(Number.parseFloat(p[1]!), Number.parseFloat(p[2]!));
    } else if (line.startsWith("g ")) {
      current = line.slice(2).trim();
      if (!groupFaces.has(current)) {
        groupFaces.set(current, []);
        order.push(current);
      }
    } else if (line.startsWith("f ")) {
      if (current === null) throw new Error("face before any group declaration");
      const corners = line.split(/\s+/).slice(1);
      // Every face in hm08 is a quad. A triangle or an n-gon would need a different split in
      // surface.ts, so it stops the stager rather than being silently fanned.
      if (corners.length !== 4)
        throw new Error(`face ${faceCount} has ${corners.length} corners; hm08 is all quads`);
      for (const corner of corners) {
        const [v, t] = corner.split("/");
        if (!t) throw new Error(`face ${faceCount} corner ${corner} has no texture index`);
        faceVertices.push(Number.parseInt(v!, 10) - 1);
        faceUvs.push(Number.parseInt(t, 10) - 1);
      }
      groupFaces.get(current)!.push(faceCount);
      faceCount++;
    }
  }

  const groups = order.map((name) => {
    const faces = groupFaces.get(name)!;
    const vertices = new Set<number>();
    for (const f of faces) for (let c = 0; c < 4; c++) vertices.add(faceVertices[f * 4 + c]!);
    return { name, vertices: [...vertices].sort((a, b) => a - b), faces };
  });

  const body = groups.find((g) => g.name === "body");
  if (!body) throw new Error("base.obj has no `body` group");
  // The body block must be the contiguous prefix 0…n-1, because everything downstream treats "strip the
  // helpers" as a slice. If upstream ever reorders the mesh, this is where we find out.
  for (let i = 0; i < body.vertices.length; i++)
    if (body.vertices[i] !== i)
      throw new Error(
        `body vertices are not the contiguous prefix: index ${i} is vertex ${body.vertices[i]}`,
      );

  return {
    positions,
    uvs,
    faceVertices,
    faceUvs,
    groups,
    bodyVertexCount: body.vertices.length,
  };
}

/**
 * `default_weights.mhw` is JSON: `{license, name, version, weights: {"<bone>": [[vertex, weight], …]}}`.
 *
 * Group order is the file's key order, preserved rather than sorted — the packed blob's group list is
 * what `MANIFEST.json` digests, so a re-stage that reordered groups would produce a different digest for
 * identical data and make the provenance check unable to tell that apart from a real corpus change.
 */
function parseWeights(text: string): { name: string; rows: SkinWeightRow[] }[] {
  const parsed = JSON.parse(text) as { weights?: Record<string, [number, number][]> };
  if (!parsed.weights) throw new Error("weight file has no `weights` object");
  return Object.entries(parsed.weights).map(([name, rows]) => ({
    name,
    rows: rows.map(([index, weight]) => {
      if (typeof index !== "number" || typeof weight !== "number")
        throw new Error(`weight group ${name} has a malformed row`);
      return { index, weight };
    }),
  }));
}

/**
 * `default.mhskel` is JSON: a `bones` object keyed by bone name, a `joints` table mapping
 * `<bone>____head` / `<bone>____tail` to the base-mesh vertices whose centroid IS that end, and a
 * `planes` table mapping `<bone>____plane` to three joint keys.
 *
 * The upstream file is 118 KB of which most is whitespace and the `reference` field, which is `null` for
 * all 163 bones. Restaged compactly it is 38 KB (6.5 KB gzipped) and carries everything the rig needs.
 *
 * THE `____head` / `____tail` / `____plane` NAMING IS ASSERTED, NOT ASSUMED. Every one of the 163 bones
 * derives its three keys from its own name upstream, so the keys could be dropped and rebuilt — but a
 * convention that holds today and is relied on silently is how a future upstream breaks a rig without
 * anything saying so. They are written out, AND the convention is checked here, at stage time.
 */
function parseSkeleton(text: string): {
  names: string[];
  json: {
    name: string;
    bones: { name: string; parent: string | null; head: string; tail: string; plane: string }[];
    joints: Record<string, number[]>;
    planes: Record<string, string[]>;
  };
} {
  const parsed = JSON.parse(text) as {
    name?: string;
    bones?: Record<string, { parent: string | null; head: string; tail: string; rotation_plane: string }>;
    joints?: Record<string, number[]>;
    planes?: Record<string, string[]>;
  };
  if (!parsed.bones) throw new Error("skeleton file has no `bones` object");
  if (!parsed.joints) throw new Error("skeleton file has no `joints` object");
  if (!parsed.planes) throw new Error("skeleton file has no `planes` object");
  const names = Object.keys(parsed.bones);
  const bones = names.map((name) => {
    const bone = parsed.bones![name]!;
    for (const [suffix, got] of [
      ["head", bone.head],
      ["tail", bone.tail],
      ["plane", bone.rotation_plane],
    ] as const)
      if (got !== `${name}____${suffix}`)
        throw new Error(
          `bone ${name} names its ${suffix} ${got}, not ${name}____${suffix} — the naming convention ` +
            `the rig import relies on no longer holds upstream`,
        );
    return {
      name,
      parent: bone.parent,
      head: bone.head,
      tail: bone.tail,
      plane: bone.rotation_plane,
    };
  });
  return {
    names,
    json: {
      name: parsed.name ?? "MakeHuman default skeleton",
      bones,
      joints: parsed.joints,
      planes: parsed.planes,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function write(path: string, bytes: Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

function main(): void {
  const objects: MirroredObject[] = [];
  let upstreamBytes = 0;
  let packedBytes = 0;
  let deltaRows = 0;

  // --- base mesh -----------------------------------------------------------------------------
  const objPath = join(DATA, "3dobjs", "base.obj");
  const objBytes = readFileSync(objPath);
  const parsed = parseObj(objBytes.toString("utf8"));
  const basemesh = encodeBaseMesh(parsed);
  write(join(OUT, "basemesh-hm08.mhb"), basemesh);
  objects.push({
    path: "basemesh-hm08.mhb",
    upstream: "makehuman/data/3dobjs/base.obj",
    upstreamSha256: sha256(objBytes),
    upstreamBytes: objBytes.byteLength,
    packedSha256: sha256(basemesh),
    packedBytes: basemesh.byteLength,
  });
  upstreamBytes += objBytes.byteLength;
  packedBytes += basemesh.byteLength;
  console.log(
    `base mesh: ${parsed.positions.length / 3} vertices, ${parsed.uvs.length / 2} uvs, ` +
      `${parsed.faceVertices.length / 4} quads, ${parsed.groups.length} groups, ` +
      `body = ${parsed.bodyVertexCount} vertices, ${objBytes.byteLength} -> ${basemesh.byteLength} bytes`,
  );

  // --- skin weights --------------------------------------------------------------------------
  const weightsPath = join(DATA, "rigs", "default_weights.mhw");
  const weightsBytes = readFileSync(weightsPath);
  const weightGroups = parseWeights(weightsBytes.toString("utf8"));
  const packedWeights = encodeSkinWeights(parsed.positions.length / 3, weightGroups);
  write(join(OUT, "default-weights.mhw1"), packedWeights);
  const weightPairs = weightGroups.reduce((n, g) => n + g.rows.length, 0);
  const weightedVertices = new Set<number>();
  for (const g of weightGroups) for (const r of g.rows) weightedVertices.add(r.index);
  let unweightedBody = 0;
  for (let v = 0; v < parsed.bodyVertexCount; v++) if (!weightedVertices.has(v)) unweightedBody++;
  objects.push({
    path: "default-weights.mhw1",
    upstream: "makehuman/data/rigs/default_weights.mhw",
    upstreamSha256: sha256(weightsBytes),
    upstreamBytes: weightsBytes.byteLength,
    packedSha256: sha256(packedWeights),
    packedBytes: packedWeights.byteLength,
    deltas: weightPairs,
  });
  upstreamBytes += weightsBytes.byteLength;
  packedBytes += packedWeights.byteLength;
  console.log(
    `skin weights: ${weightGroups.length} groups, ${weightPairs} pairs, ` +
      `${weightedVertices.size} vertices weighted, ${unweightedBody} body vertices UNWEIGHTED, ` +
      `${weightsBytes.byteLength} -> ${packedWeights.byteLength} bytes`,
  );

  // --- skeleton bone names (names only — the rig import is a separate track) -------------------
  const skelPath = join(DATA, "rigs", "default.mhskel");
  const skelBytes = readFileSync(skelPath);
  const skeleton = parseSkeleton(skelBytes.toString("utf8"));
  const boneNames = skeleton.names;
  const deforming = new Set(weightGroups.map((g) => g.name));
  const nonDeforming = boneNames.filter((n) => !deforming.has(n));
  write(join(OUT, "rig-bone-names.json"), Buffer.from(`${JSON.stringify(boneNames, null, 0)}\n`));
  const rigJson = Buffer.from(`${JSON.stringify(skeleton.json, null, 0)}\n`);
  write(join(OUT, "default-rig.json"), rigJson);
  objects.push({
    path: "default-rig.json",
    upstream: "makehuman/data/rigs/default.mhskel",
    upstreamSha256: sha256(skelBytes),
    upstreamBytes: skelBytes.byteLength,
    packedSha256: sha256(rigJson),
    packedBytes: rigJson.byteLength,
  });
  upstreamBytes += skelBytes.byteLength;
  packedBytes += rigJson.byteLength;
  console.log(
    `skeleton: ${boneNames.length} bones, ${nonDeforming.length} of them in no weight group ` +
      `(${nonDeforming.join(", ")}); ${Object.keys(skeleton.json.joints).length} joint sets, ` +
      `${Object.keys(skeleton.json.planes).length} rotation planes, ` +
      `${skelBytes.byteLength} -> ${rigJson.byteLength} bytes`,
  );

  // --- targets -------------------------------------------------------------------------------
  const paths = macroTargetPaths();
  console.log(`macro corpus: ${paths.length} target files`);
  let maxAbsDm = 0;
  for (const rel of paths) {
    const full = join(TARGETS, rel);
    const bytes = readFileSync(full);
    const deltas = parseTarget(bytes.toString("utf8"), rel);
    for (const d of deltas)
      maxAbsDm = Math.max(maxAbsDm, Math.abs(d.dx), Math.abs(d.dy), Math.abs(d.dz));
    const packed = encodeTarget(deltas);
    write(join(OUT, "targets", rel.replace(/\.target$/, ".mht")), packed);
    objects.push({
      path: rel,
      upstream: `makehuman/data/targets/${rel}`,
      upstreamSha256: sha256(bytes),
      upstreamBytes: bytes.byteLength,
      packedSha256: sha256(packed),
      packedBytes: packed.byteLength,
      deltas: deltas.length,
    });
    upstreamBytes += bytes.byteLength;
    packedBytes += packed.byteLength;
    deltaRows += deltas.length;
  }
  console.log(
    `largest delta anywhere in the corpus: ${maxAbsDm} dm ` +
      `(${Math.round(maxAbsDm * 1000)} of int16's 32767 steps)`,
  );

  const manifest: CorpusManifest = {
    generatedAt: new Date().toISOString().slice(0, 10),
    sources: MAKEHUMAN_SOURCES,
    prefix: MAKEHUMAN_R2_PREFIX,
    objects,
    totals: { files: objects.length, upstreamBytes, packedBytes, deltas: deltaRows },
  };
  write(join(OUT, "MANIFEST.json"), Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
  write(join(OUT, "macro-target-index.json"), Buffer.from(`${JSON.stringify(paths, null, 0)}\n`));

  console.log(
    `staged ${objects.length} objects: ${(upstreamBytes / 1e6).toFixed(2)} MB upstream -> ` +
      `${(packedBytes / 1e6).toFixed(2)} MB packed (${deltaRows} deltas)`,
  );
  console.log(`out: ${OUT}`);
}

main();
