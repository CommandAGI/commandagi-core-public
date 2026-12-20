// A 3D design stepped in Node as its live world steps it (docs/formats.md § a person in the scene): its code run, its
// placed models read by their addresses (a public folder of the Drive, through its public content route; cached; their
// images are not read: the physics needs none), the
// document rebuilt and compiled by the one compiler, its declared robots' definitions read from this repository's
// global/ (a person is placed as its bodies), and the engine and its policies stepped together in lockstep, as the
// session's host steps them (runtime/adapters/sim-policy-step.js). It says each policy's phases and whether anyone fell.
//
//   node --import tsx packages/applets/3d-design/src/sim/step-design.ts <file.3d.tsx> [--seconds 60]
//   node --import tsx packages/applets/3d-design/src/sim/step-design.ts <file.3d.tsx> --keyboards   (measureKeyboards)
//   node --import tsx packages/applets/3d-design/src/sim/step-design.ts <file.3d.tsx> --benches     (measureBenches)
//   node --import tsx packages/applets/3d-design/src/sim/step-design.ts <placing.3d.tsx> --placed-against <placed.3d.tsx> [--seconds 60]
//                                         (comparePlaced: a placed file's scene steps as the file does alone)
//
// A placed model this cannot read stops it with the reason: nothing stands in for it.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import RAPIER from "@dimforge/rapier3d-compat";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { validateSim } from "@commandagi/world/sim.js";
import { shippedPath } from "@commandagi/world/addresses.js";
import { SimEngine } from "@commandagi/adapters/sim-engine.js";
import { policySteps } from "@commandagi/adapters/sim-policy-step.js";
import { policyFileRefs } from "@commandagi/world/sim-policies.js";
import { resolveRef } from "@commandagi/world/addresses.js";
import { withPlacedScenes } from "@commandagi/world/placed-scenes.js";
import { resolveLinkedModel } from "../ui/model/linkedAsset";
import { filePlacements, loadPlacedFiles } from "../ui/model/nested-parts";
import { rebuild } from "../ui/model/rebuild";
import { documentOfGraph } from "../ui/model/code-source";
import { boundingSphere, documentToSimScene, sceneRobotDevices, type BodyGeom } from "./compile";
import { geomsOfResult } from "./scene-looks";

// three.js's file loader (a glTF's buffers) reports progress with the DOM's ProgressEvent, which Node lacks.
(globalThis as { ProgressEvent?: unknown }).ProgressEvent ??= class extends Event {
  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type);
    Object.assign(this, init);
  }
};
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const PUBLIC = "https://api.commandagi.com/drive/public/content?owner=user&ownerScope=";
const CACHE = path.join(os.homedir(), ".cache/commandagi/linked-models");

/** The bytes at a Drive address (cloud://home/<account>/<path>) from its public content route, cached by address. */
async function fetchAddress(address: string): Promise<ArrayBuffer | null> {
  const m = /^cloud:\/\/home\/([^/]+)\/(.+)$/.exec(address);
  if (!m) throw Error(`${address}: not a Drive address of a home`);
  const file = path.join(CACHE, createHash("sha256").update(address).digest("hex"));
  if (existsSync(file)) {
    const b = readFileSync(file);
    return b.length ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  }
  const r = await fetch(`${PUBLIC}${m[1]}&path=${encodeURIComponent(m[2]!)}`);
  mkdirSync(CACHE, { recursive: true });
  if (r.status === 404) {
    writeFileSync(file, new Uint8Array());
    return null;
  }
  if (!r.ok) throw Error(`${address}: ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  writeFileSync(file, bytes);
  return bytes.buffer;
}
/** A glTF (or GLB) with no images, textures or samplers: Node draws nothing, and the physics needs only the triangles. */
function withoutImages(bytes: ArrayBuffer, glb: boolean): ArrayBuffer {
  const strip = (json: Record<string, any>) => {
    delete json.images;
    delete json.textures;
    delete json.samplers;
    for (const m of json.materials ?? []) {
      for (const k of ["normalTexture", "occlusionTexture", "emissiveTexture"]) delete m[k];
      for (const k of ["baseColorTexture", "metallicRoughnessTexture"]) delete m.pbrMetallicRoughness?.[k];
      delete m.extensions;
    }
    json.extensionsUsed = (json.extensionsUsed ?? []).filter((e: string) => !/texture|KHR_materials/i.test(e));
    delete json.extensionsRequired;
    return json;
  };
  if (!glb) return new TextEncoder().encode(JSON.stringify(strip(JSON.parse(new TextDecoder().decode(bytes))))).buffer as ArrayBuffer;
  const dv = new DataView(bytes), len = dv.getUint32(12, true), json = strip(JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, len))));
  const rest = new Uint8Array(bytes, 20 + len), text = new TextEncoder().encode(JSON.stringify(json)), pad = (4 - (text.length % 4)) % 4;
  const out = new Uint8Array(20 + text.length + pad + rest.length), o = new DataView(out.buffer);
  o.setUint32(0, 0x46546c67, true);
  o.setUint32(4, 2, true);
  o.setUint32(8, out.length, true);
  o.setUint32(12, text.length + pad, true);
  o.setUint32(16, 0x4e4f534a, true);
  out.set(text, 20);
  out.fill(0x20, 20 + text.length, 20 + text.length + pad);
  out.set(rest, 20 + text.length + pad);
  return out.buffer;
}
/**
 * The file a ref names: what ships (cloud://home/user-commandagi/global/… and …/examples/…) is the checkout's working/home+user-commandagi+global/ and …+examples/; a relative ref is from the
 * design's folder.
 */
const fileAt = (ref: string, from: string) => {
  const shipped = shippedPath(ref);
  if (shipped === null) return path.resolve(path.dirname(from), ref);
  const [folder, ...rest] = shipped.split("/");
  return path.join(ROOT, `working/home+user-commandagi+${folder}`, ...rest);
};
/** A definition by the key a scene names it with (a unit run at its own values carries them: factory.js deviceKey). */
async function definitionAt(key: string, from: string): Promise<unknown> {
  const { readOntology, importTextAt } = await import(path.join(ROOT, "packages/runtime/local-host/ontology.mjs"));
  const { splitDeviceKey } = await import(path.join(ROOT, "packages/domain/world/factory.js"));
  const { ref, inputs } = splitDeviceKey(key), file = fileAt(ref, from);
  return readOntology(file, readFileSync(file, "utf8"), importTextAt(file), inputs ? { inputs } : {});
}

/**
 * The address a file of this checkout has: what ships is its Drive address (working/home+user-commandagi+global/… is
 * cloud://home/user-commandagi/global/…); any other file is `local://checkout/files/<its absolute path>`.
 */
export function addressOfFile(file: string): string {
  const rel = path.relative(path.join(ROOT, "working"), path.resolve(file)).split(path.sep);
  const m = /^home\+user-commandagi\+(global|examples)$/.exec(rel[0] ?? "");
  if (m && !rel.includes("..")) return `cloud://home/user-commandagi/${m[1]}/${rel.slice(1).join("/")}`;
  return `local://checkout/files${path.resolve(file)}`;
}
/** The file an address of addressOfFile names. */
function fileOfAddress(address: string): string {
  if (address.startsWith("local://checkout/files/")) return address.slice("local://checkout/files".length);
  return fileAt(address, ROOT);
}

/**
 * The geometry kernel the page's kernel worker and the 3D design service run (OCCT in our occt-wasm build, PlaneGCS for
 * sketches), loaded once here, so a placed document's sketches and extrusions build in Node as they build on the page.
 */
let kernel: Promise<unknown> | null = null;
function geometryKernel(): Promise<unknown> {
  return (kernel ??= (async () => {
    const { OcctKernel } = await import("occt-wasm");
    // @ts-expect-error -- the Emscripten module factory ships without types
    const { default: createModule } = await import("occt-wasm/dist/occt-wasm.js");
    const { OccApiImpl } = await import("../ui/kernel/occ/impl");
    const { createNodePlaneGcs } = await import("@commandagi/gcs-core/node");
    const module = await (createModule as (o: Record<string, unknown>) => Promise<unknown>)({ print: () => {}, printErr: (text: string) => console.error(`[occt] ${text}`) });
    const occt = new (OcctKernel as unknown as new (m: unknown) => unknown)(module);
    return { occ: new OccApiImpl(occt as never), gcs: await createNodePlaneGcs() };
  })());
}

/** A 3D document in code, run: its code part evaluated in the sandbox and read as the 3D app's document. */
async function documentOfFile(file: string) {
  const { evaluateCodePart } = await import(path.join(ROOT, "packages/runtime/local-host/code.mjs"));
  const { runs } = await evaluateCodePart({ rel: path.basename(file), read: (rel: string) => Promise.resolve(readFileSync(path.join(path.dirname(file), rel), "utf8")) });
  if (runs[0]?.error) throw Error(`${file}: ${runs[0].error}`);
  return documentOfGraph(runs[0].graph);
}

/**
 * The design's code run, the files it places read (its placed 3D documents run the same way, at every depth; its
 * models by their addresses), the scenes its `scene` placements bring merged in (world/placed-scenes.js), and its
 * document compiled to its scene (`routes`: whom it sends where it cannot go), with its robots' definitions.
 */
export async function compileDesignFile(file: string, { log = console.log } = {}) {
  const { ensureCodeSandbox } = await import(path.join(ROOT, "scripts/workbench/code-sandbox.mjs"));
  await ensureCodeSandbox();
  const doc = await documentOfFile(file), at = addressOfFile(file);
  // Its placed files at every depth: each placed document re-pointed from this file's folder (nested-parts.ts), a
  // model by its address and its companions (a glTF's buffers and images) beside it.
  const { part, loaded } = await loadPlacedFiles(filePlacements(doc), {
    cached: () => undefined,
    async open(ref) {
      const where = ref.path ?? ref.fileName ?? "";
      if ((ref.importer ?? "") === "3d") return { geometry: { kind: "document", doc: await documentOfFile(fileOfAddress(resolveRef(at, where))) }, warnings: [] };
      const bytes = await fetchAddress(where);
      if (!bytes) throw Error(`${ref.id}: ${where} does not read`);
      const dir = where.slice(0, where.lastIndexOf("/") + 1);
      const resolved = await resolveLinkedModel(withoutImages(bytes, where.endsWith(".glb")), ref, { readCompanion: async (uri: string) => fetchAddress(dir + uri) });
      return { geometry: resolved.geometry, warnings: [] };
    },
  });
  for (const [id, p] of part) if ("error" in p) throw Error(`${id}: ${p.error.message}`);
  // A placed document's placements were re-pointed from this file's folder: each placed file's address is from here.
  const read = (f: ExternalPartRef) => {
    const got = loaded.get(linkedModelCacheKey(f));
    return got?.kind === "document" ? { doc: got.doc, at: resolveRef(at, f.path ?? f.fileName ?? "") } : null;
  };
  const placed = withPlacedScenes(doc, { at, read });
  const result = rebuild(placed.doc, (await geometryKernel()) as never, loaded as never);
  const errors = Object.entries(result.errors ?? {});
  const unbuilt = errors.filter(([k]) => (result.doc.features as Record<string, { type?: string }>)[k]?.type !== "box");
  if (unbuilt.length) throw Error(`rebuild: ${unbuilt.length} feature(s) did not build: ${unbuilt.slice(0, 3).map(([k, v]) => `${k}: ${String(v)}`).join("; ")}`);
  const geoms: BodyGeom[] = geomsOfResult(result);
  // A box the kernel did not build here (this runs with no geometry kernel) is its eight corners: a box's hull is the box.
  for (const f of Object.values(result.doc.features ?? {}) as { id: string; type: string; center?: number[]; size?: number[] }[]) {
    if (f.type !== "box" || !f.center || !f.size || geoms.some((g) => g.featureId === f.id)) continue;
    const v: number[] = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) v.push(f.center[0]! + (sx * f.size[0]!) / 2, f.center[1]! + (sy * f.size[1]!) / 2, f.center[2]! + (sz * f.size[2]!) / 2);
    const vertices = new Float32Array(v), { center, radius } = boundingSphere(vertices);
    geoms.push({ featureId: f.id, featureLineage: [f.id], bodyId: f.id, center, radius, vertices, isMesh: false } as BodyGeom);
  }
  const devices: Record<string, unknown> = {};
  for (const ref of sceneRobotDevices(placed.doc)) devices[ref] ??= await definitionAt(ref, file);
  // What its policies read besides definitions (a G1's walking network), by the refs the scene writes, as the page sends them.
  const models = Object.fromEntries(policyFileRefs((placed.doc as { scene?: { policies?: Record<string, unknown>[] } }).scene).map((ref) => [ref, new Uint8Array(readFileSync(fileAt(ref, file)))]));
  const t0 = Date.now();
  const compiled = documentToSimScene(result.doc, geoms, { solidsAsHulls: true, devices, stated: placed.stated });
  validateSim(compiled.scene);
  log(`compiled ${compiled.bodies.length} bodies of the document and ${compiled.people?.length ?? 0} people in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return { compiled, devices, models, doc: placed.doc };
}

/** A sit is late when it takes longer than this (s) from its goal to seated; a body is thrown above THROWN m/s. */
const SIT_LATE_S = 25, THROWN = 8;

/**
 * Where each seated typist's keyboard is (`--keyboards`): for each `idle` goal that types after a `sit`, the desk's top
 * in front of the seat, found by casting rays down through the compiled scene (its Library models' colliders, the
 * people left out) every 5 cm along the way the typist faces, from 25 to 70 cm out: the first top between 40 and 95 cm
 * high is the desk's (the offices' desks are models, some of them low), and the keyboard is 8 cm past its edge, its keys 3 cm over the top. → [{ policy, step, at, top }].
 */
export async function measureKeyboards(file: string) {
  const { scene, topAt } = await furnitureRays(file);
  const out: { policy: string; step: number; at: number[]; top: number }[] = [];
  for (const p of ((scene as { policies?: { id: string; routine?: Record<string, unknown>[] }[] }).policies ?? [])) {
    let seat: number[] | null = null, heading: number | null = null;
    (p.routine ?? []).forEach((g, step) => {
      if (g.do === "sit") seat = g.seat as number[];
      if (g.do === "turn") heading = g.heading as number;
      if (g.do !== "idle" || g.activity !== "type" || !seat || heading === null) return;
      const c = Math.cos(heading), sn = Math.sin(heading);
      for (let d = 0.25; d <= 0.7 + 1e-9; d += 0.05) {
        const top = topAt(seat[0]! + c * d, seat[1]! + sn * d);
        if (top !== null && top >= 0.4 && top <= 0.95) {
          const r3 = (x: number) => Math.round(x * 1000) / 1000;
          out.push({ policy: p.id, step, at: [r3(seat[0]! + c * (d + 0.08)), r3(seat[1]! + sn * (d + 0.08)), r3(top + 0.03)], top: r3(top) });
          return;
        }
      }
      out.push({ policy: p.id, step, at: [], top: NaN });
    });
  }
  return out;
}

/**
 * The bench in front of each standing person (`--benches`): from its pelvis along the way it faces, every 2.5 cm from
 * 15 to 90 cm out, a ray down through the compiled furniture; the first top between 60 cm and 1.2 m high is its bench's
 * front edge. → { <unit>: { edge (m ahead of the pelvis), top (m) } }, or nothing for one with no bench before it.
 */
export async function measureBenches(file: string) {
  const { scene, topAt } = await furnitureRays(file);
  const r3 = (x: number) => Math.round(x * 1000) / 1000, out: Record<string, { edge: number; top: number }> = {};
  for (const b of (scene as { bodies?: { unit?: string; assist?: unknown; at?: number[]; rot?: number[] }[] }).bodies ?? []) {
    if (!b.unit || !b.assist || !b.at) continue;
    const q = b.rot ?? [0, 0, 0, 1], yaw = Math.atan2(2 * (q[3]! * q[2]! + q[0]! * q[1]!), 1 - 2 * (q[1]! * q[1]! + q[2]! * q[2]!)), c = Math.cos(yaw), sn = Math.sin(yaw);
    for (let d = 0.15; d <= 0.9 + 1e-9; d += 0.025) {
      const top = topAt(b.at[0]! + c * d, b.at[1]! + sn * d);
      if (top !== null && top >= 0.6 && top <= 1.2) {
        out[b.unit] = { edge: r3(d), top: r3(top) };
        break;
      }
    }
  }
  return out;
}

/** A design compiled and one step taken (its furniture's colliders in place): → { scene, topAt(x, y) (the first top under 1.3 m there, people left out, or null) }. */
async function furnitureRays(file: string) {
  const { compiled, devices } = await compileDesignFile(file, { log: () => {} }), scene = compiled.scene;
  await (RAPIER.init as (o: object) => Promise<void>)({});
  const engine = new (SimEngine as unknown as new (scene: unknown, o: unknown) => object)(scene, { rapier: RAPIER, devices });
  // Every desk is cast at, near a person or not: no fixed body leaves the world (the engine's stepReach).
  (engine as unknown as { reach: unknown }).reach = null;
  // One step builds the world's query structures; the furniture is fixed, so it stands where it is placed.
  (engine as unknown as { step(): void }).step();
  const R = RAPIER as unknown as { Ray: new (o: object, d: object) => unknown };
  const world = (engine as unknown as { world: { castRay(ray: unknown, toi: number, solid: boolean, flags?: number, groups?: number, collider?: unknown, body?: unknown, pred?: (c: { parent(): { handle: number } | null }) => boolean): { timeOfImpact?: number; toi?: number } | null }; k: number; bodies: Map<string, { rb: { raw: { handle: number } }; spec: { unit?: string } }> });
  const people = new Set([...world.bodies.values()].filter((b) => b.spec.unit).map((b) => b.rb.raw.handle)), k = world.k ?? 1;
  const topAt = (x: number, y: number) => {
    const hit = world.world.castRay(new R.Ray({ x: x * k, y: y * k, z: 1.3 * k }, { x: 0, y: 0, z: -1 }), 1.3 * k, true, undefined, undefined, undefined, undefined, (c) => !people.has(c.parent()?.handle ?? -1));
    const toi = hit ? hit.timeOfImpact ?? hit.toi ?? null : null;
    return toi === null ? null : 1.3 - toi / k;
  };
  return { scene, topAt };
}

/** How far (m) a piece of furniture may be pushed, and how far it may tip (its up axis from upright, rad), before it counts as knocked over. */
const PUSHED = 0.3, TIPPED = 0.5;

/**
 * Step a design for `seconds` of scene time with its policies, as the session's host does. → who fell, what was thrown,
 * knocked over or refused, each policy's phases, and `walked`: each person's pelvis (by its unit) and each moving body
 * the scene declares (by its id), [t, x, y, z] (m) every second
 * (`commands(t)`: the commands given to the engine before the step at scene time t, as the session gives them).
 */
export async function stepDesign(file: string, { seconds = 60, log = console.log, commands }: { seconds?: number; log?: (s: string) => void; commands?: (t: number) => Record<string, unknown>[] } = {}) {
  const { compiled, devices, models } = await compileDesignFile(file, { log });
  // A routine that sends a person where it cannot go is refused here, naming the person and the goal.
  const routes = (compiled.routes ?? []).map((r) => `${r.person} (${r.policy} goal ${r.goal}, ${r.do} to [${r.at.map((v) => v.toFixed(2)).join(", ")}]): ${r.why === "inside" ? "the place is in furniture" : "no way there round the furniture"}`);
  if (routes.length) throw Error(`${path.basename(file)}: ${routes.length} goal(s) no one can reach: ${routes.join("; ")}`);
  await (RAPIER.init as (o: object) => Promise<void>)({});
  // The engine's typing (adapters/sim-engine.d.ts) names less than the engine has: its devices, sensors and commands.
  type Body = { id: string; type?: string; unit?: string; sensor?: boolean };
  const Engine = SimEngine as unknown as new (scene: unknown, o: unknown) => { hz: number; t: number; steps: number; scene: { bodies: Body[] }; layout: { bodies: { id: string; at: number }[] }; frame(): Float64Array; step(): void };
  const engine = new Engine(compiled.scene, { rapier: RAPIER, devices }), pol = policySteps(engine as never, { context: { models }, privilegedOracle: true });
  for (const [id, why] of Object.entries(pol.view().stopped)) throw Error(`policy ${id} does not run: ${why}`);
  const policies = ((compiled.scene as { policies?: { id: string }[] }).policies ?? []).map((spec) => ({ p: { id: spec.id }, phases: [] as string[], last: "", sitFrom: null as number | null, sits: [] as number[] }));
  // The furniture that can move (not fixed, not a person's): where it starts, to see one pushed or knocked over.
  const people = new Set(engine.scene.bodies.filter((b) => b.unit && (b as { assist?: unknown }).assist).map((b) => b.unit));
  const movers = engine.scene.bodies.filter((b) => !b.sensor && b.type !== "fixed" && b.type !== "kinematic" && !(b.unit && people.has(b.unit))).map((b) => ({ id: b.id, at: engine.layout.bodies.find((x) => x.id === b.id)!.at, from: [0, 0, 0] }));
  const f0 = engine.frame();
  for (const m of movers) m.from = [f0[m.at]!, f0[m.at + 1]!, f0[m.at + 2]!];
  // How far a body has tipped since the start: the world's up, turned by its turn since then, from the world's up (rad).
  const tipOf = (f: Float64Array, o: number) => {
    const q = [f[o + 3]!, f[o + 4]!, f[o + 5]!, f[o + 6]!], p = [-f0[o + 3]!, -f0[o + 4]!, -f0[o + 5]!, f0[o + 6]!];
    const r = [q[3]! * p[0]! + q[0]! * p[3]! + q[1]! * p[2]! - q[2]! * p[1]!, q[3]! * p[1]! - q[0]! * p[2]! + q[1]! * p[3]! + q[2]! * p[0]!, q[3]! * p[2]! + q[0]! * p[1]! - q[1]! * p[0]! + q[2]! * p[3]!];
    return Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (r[0]! * r[0]! + r[1]! * r[1]!))));
  };
  const refused: string[] = [], knocked = new Map<string, string>();
  // Each person's pelvis (the body its balance aid acts on, by its unit), and each moving body the scene declares (a
  // plate, a cart, a pallet: not made from the document's features, no unit's link), sampled every second of scene time.
  const fromFeatures = new Set(compiled.bodies.map((m) => m.sceneId));
  const pelvises = engine.scene.bodies.filter((b) => b.unit && (b as { assist?: unknown }).assist).map((b) => ({ key: b.unit!, at: engine.layout.bodies.find((x) => x.id === b.id)!.at }));
  const declaredMovers = engine.scene.bodies.filter((b) => !b.unit && !b.sensor && b.type !== "fixed" && !fromFeatures.has(b.id)).map((b) => ({ key: b.id, at: engine.layout.bodies.find((x) => x.id === b.id)!.at }));
  const tracked = [...pelvises, ...declaredMovers];
  const walked: Record<string, number[][]> = Object.fromEntries(tracked.map((p) => [p.key, []]));
  const sample = (f: Float64Array) => { for (const p of tracked) walked[p.key]!.push([Math.round(engine.t * 1000) / 1000, f[p.at]!, f[p.at + 1]!, f[p.at + 2]!]); };
  sample(f0);
  const perSecond = Math.round(engine.hz);
  let explosion: string | null = null;
  for (let i = Math.round(seconds * engine.hz); i > 0; i--) {
    for (const c of commands?.(engine.t) ?? []) {
      try {
        (engine as unknown as { apply(c: unknown): void }).apply(c);
      } catch (e) {
        refused.push(`${String(c.verb)}: ${(e as Error).message}`);
      }
    }
    for (const d of pol.tick()) for (const c of d.commands) if (c.error !== undefined) refused.push(`${d.policy} ${(c.cmd as { verb: string }).verb}: ${c.error}`);
    const { phases, stopped } = pol.view();
    for (const [id, why] of Object.entries(stopped)) throw Error(`${engine.t.toFixed(2)} s: policy ${id} stopped: ${why}`);
    for (const x of policies) {
      const phase = phases[x.p.id];
      if (phase !== undefined && phase !== x.last) {
        x.phases.push(`${engine.t.toFixed(1)} ${phase}`);
        // A sit: from its approach to seated.
        if (phase.startsWith("sit: approach")) x.sitFrom = engine.t;
        if (phase.startsWith("seated") && x.sitFrom !== null) {
          x.sits.push(engine.t - x.sitFrom);
          x.sitFrom = null;
        }
        x.last = phase;
      }
    }
    engine.step();
    if (engine.steps % perSecond === 0) sample(engine.frame());
    if (i % 24 === 0) {
      const f = engine.frame();
      for (const b of engine.layout.bodies) if (!explosion && Math.hypot(f[b.at + 7]!, f[b.at + 8]!, f[b.at + 9]!) > THROWN) explosion = `${engine.t.toFixed(2)} s: ${b.id} flew`;
      for (const m of movers) {
        if (knocked.has(m.id)) continue;
        const moved = Math.hypot(f[m.at]! - m.from[0]!, f[m.at + 1]! - m.from[1]!), tip = tipOf(f, m.at);
        if (moved > PUSHED || tip > TIPPED) knocked.set(m.id, `${engine.t.toFixed(1)} s: ${m.id} ${moved > PUSHED ? `pushed ${moved.toFixed(2)} m` : `tipped ${tip.toFixed(2)} rad`}`);
      }
    }
  }
  const fell = policies.filter((x) => x.phases.some((p) => p.endsWith("fallen"))).map((x) => x.p.id);
  const late = policies.flatMap((x) => [...x.sits.filter((d) => d > SIT_LATE_S).map((d) => `${x.p.id} took ${d.toFixed(1)} s to sit`), ...(x.sitFrom !== null && engine.t - x.sitFrom > SIT_LATE_S ? [`${x.p.id} not seated ${(engine.t - x.sitFrom).toFixed(1)} s after it went to sit`] : [])]);
  for (const x of policies) log(`  ${x.p.id}: ${x.phases.join(" | ")}`);
  const sits = policies.flatMap((x) => x.sits.map((d) => `${x.p.id} ${d.toFixed(1)} s`));
  log(`${seconds} s: ${policies.length} harnesses, fell: ${fell.join(", ") || "none"}, thrown: ${explosion ?? "none"}, knocked over: ${[...knocked.values()].join("; ") || "none"}, sits: ${sits.join(", ") || "none"}, late: ${late.join("; ") || "none"}, refused: ${refused.length}`);
  return { fell, explosion, knocked: [...knocked.values()], late, sits, refused, policies: policies.map((x) => ({ id: x.p.id, phases: x.phases })), walked };
}

/**
 * A design that places `placed` with its scene (`<externalPart id=… scene />`, at the origin, unturned) against `placed`
 * stepped alone: each person and each moving body of the placed file (`<id>-<unit>` in the placing one) goes where it goes alone, within
 * `tolerance` m at every second, each policy goes through the same phases in the same order, and nobody falls or is
 * thrown in either. The engine is not bit for bit the same (its bodies are made in another order under other names), so
 * a person ends a step a few hundredths of a second sooner or later, and stands a few centimetres apart. → { alone,
 * placing, worst: { unit, t, m }, apart: [further apart than the tolerance], phases: [policies whose phases differ] }.
 */
export async function comparePlaced(placingFile: string, placedFile: string, { id = "place", seconds = 60, tolerance = 0.25, log = console.log } = {}) {
  const alone = await stepDesign(placedFile, { seconds, log });
  const placing = await stepDesign(placingFile, { seconds, log });
  let worst = { unit: "", t: 0, m: 0 };
  const apart: string[] = [];
  // A plant's bodies are named by a hash of its system's id (sim-ops-bridge.js poolPrefix), which the placement changes.
  const pool = (k: string) => k.replace(/^ops-(.+)-[a-z0-9]{1,6}-(\d+)$/, "ops-$1-#-$2");
  const placedKeys = new Map(Object.keys(placing.walked).map((k) => [pool(k), k]));
  for (const [unit, path] of Object.entries(alone.walked)) {
    const other = placing.walked[`${id}-${unit}`] ?? (unit.startsWith("ops-") ? placing.walked[placedKeys.get(pool(unit)) ?? ""] : undefined);
    if (!other) throw Error(`${unit} of ${path.length ? placedFile : ""} is not in the placing design as ${id}-${unit}`);
    let far = 0;
    for (let i = 0; i < Math.min(path.length, other.length); i++) {
      const m = Math.hypot(path[i]![1]! - other[i]![1]!, path[i]![2]! - other[i]![2]!, path[i]![3]! - other[i]![3]!);
      far = Math.max(far, m);
      if (m > worst.m) worst = { unit, t: path[i]![0]!, m };
    }
    if (far > tolerance) apart.push(`${unit} ${far.toFixed(3)} m`);
  }
  // Each policy's phases in order, their times left out, its ids as the file names them.
  // A phase that starts in the last 2 s may start just after the end in the other run: those are left out.
  const order = (p: { phases: string[] }) => p.phases.filter((x) => parseFloat(x) < seconds - 2).map((x) => x.replace(/^\S+ /, "").replaceAll(`${id}-`, ""));
  const phases = alone.policies.filter((p) => JSON.stringify(order(p)) !== JSON.stringify(order(placing.policies.find((q) => q.id === `${id}-${p.id}`) ?? { phases: [] }))).map((p) => p.id);
  const aloneKeys = new Set(Object.keys(alone.walked).map(pool));
  const extra = Object.keys(placing.walked).filter((u) => !(u.startsWith(`${id}-`) && u.slice(id.length + 1) in alone.walked) && !(u.startsWith("ops-") && aloneKeys.has(pool(u))));
  log(`${path.basename(placedFile)} alone and placed: ${Object.keys(alone.walked).length} people and moving bodies, the furthest apart ${worst.unit} ${worst.m.toFixed(4)} m at ${worst.t} s; apart past ${tolerance} m: ${apart.join(", ") || "none"}; phases not as alone: ${phases.join(", ") || "none"}; the placing file's own: ${extra.join(", ") || "none"}`);
  return { alone, placing, worst, apart, phases, extra };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2), opt = (k: string, d: number) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : d; };
  if (args.includes("--benches")) {
    console.log(JSON.stringify(await measureBenches(path.resolve(args[0]!))));
    process.exit(0);
  }
  if (args.includes("--keyboards")) {
    console.log(JSON.stringify(await measureKeyboards(path.resolve(args[0]!))));
    process.exit(0);
  }
  const against = args.indexOf("--placed-against");
  if (against >= 0) {
    const c = await comparePlaced(path.resolve(args[0]!), path.resolve(args[against + 1]!), { seconds: opt("seconds", 60) });
    process.exit(c.apart.length || c.phases.length || c.alone.fell.length || c.placing.fell.length || c.alone.explosion || c.placing.explosion ? 1 : 0);
  }
  const r = await stepDesign(path.resolve(args[0]!), { seconds: opt("seconds", 60) });
  process.exit(r.fell.length || r.explosion || r.knocked.length || r.late.length || r.refused.length ? 1 : 0);
}
