// CODE PARTS IN A 3D DOCUMENT (docs/wave-h.md §3) — a `code` feature names a file that declares features with the
// CommandAGI SDK (or JSCAD, replicad or CadQuery through its importers).
//
// The file declares the 3D feature graph as an op graph (`commandagi/design` `part()`): a node per feature,
// its type the feature type, its literal ports the feature's fields, and its references wires
// (`@commandagi/3d-core/part-graph` reads that form: one node as a feature, here, or a whole part as a document).
//
// On open, each code feature's file runs in the sandbox with the feature's `inputs`, and what it declares
// takes the code feature's place: the file's first terminal takes the code feature's id (so a feature that
// consumes the code part follows its result), the rest are `<code id>/<node id>`. Every declared feature
// carries `declaredBy` (the code feature as stored) and `declaredAs` (itself, as declared).
//
// A file may also declare a whole 3D document (a `.3d.tsx`, `.3d.py`, `.3d.rs`; `./code-source.ts`): then its features take the
// code feature's place the same way (its last body-making feature, in the file's order, takes the code feature's id),
// with each reference between them renamed. AN EDIT TO SUCH A PART IS WRITTEN INTO ITS FILE (`writeDeclaredThreeD`):
// the file's own document with the edit, written back as the 3D write-back writes any edit, then the file runs
// again. A part in the SDK's call form (`part(…)`) is written the same way, into the literals of its calls
// (`./part-calls.ts`). One through another library (JSCAD, replicad, CadQuery) has no call of the SDK to write into: an
// edit to it is refused, naming the file. A save writes the code feature back in the place of what it declared.
//
// PURE apart from `run` (the host's sandbox).

import { canonical, codeWiredInputs, codeWiredMessage, isWire, type CodeRun, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { presentationOrder, producesBody } from "@commandagi/3d-core/feature-graph";
import { featureOfPartNode } from "@commandagi/3d-core/part-graph";
import type { CodeFeature, Feature, HostCode, ThreeDDocument } from "@commandagi/3d-core/types";
import { getFieldPath, setFieldPath } from "@commandagi/3d-core/parameters";
import { isPartGraph } from "@commandagi/3d-core/part-graph";
import { documentOfGraph, threeDMeaning, writeBackThreeD } from "./code-source";
import { sourceLanguage } from "@commandagi/document/code/source-map";

export interface ExpandedPart {
  doc: ThreeDDocument;
  /** Per code feature: why its file did not run or could not be read as features. */
  errors: Record<string, string>;
}

type Declared = Feature & { declaredAs?: string };

/** What a declared feature MEANS (not its in-memory bookkeeping, nor a rebuild's error on it). */
function substance(f: Feature): string {
  const { declaredBy: _by, declaredAs: _as, error: _err, ...rest } = f as Declared;
  return canonical(rest);
}

/**
 * The features an op graph of the 3D feature vocabulary declares, ids under `prefix` (its first terminal takes
 * `prefix` itself). Nested code nodes are run (`run`) and expanded in their node's place.
 */
export async function featuresFromGraph(
  graph: OpGraph,
  prefix: string,
  code: CodeFeature,
  run: CodeRun,
  depth = 0,
): Promise<Record<string, Feature>> {
  if (isThreeDBody(graph)) return featuresFromBody(graph, prefix, code);
  if (graph.meta?.domain !== undefined && graph.meta.domain !== "cad")
    throw new Error(`${code.source} declares a ${String(graph.meta.domain)} graph, not a part`);
  const terminals = graph.outputs?.length ? graph.outputs : [];
  const first = terminals[0];
  const idOf = (sub: string) => (sub === first ? prefix : `${prefix}/${sub}`);
  const out: Record<string, Feature> = {};
  for (const node of Object.values(graph.nodes) as GraphNode[]) {
    const id = idOf(node.id);
    if (node.type === "code") {
      if (depth >= 8) throw new Error(`${code.source}: code parts nest too deep`);
      const source = node.inputs.source;
      if (typeof source !== "string") throw new Error(`${code.source}: code node ${node.id} names no source`);
      const wired = codeWiredInputs(node.inputs);
      if (wired.length) throw new Error(codeWiredMessage(source, wired));
      const inputs = Object.fromEntries(Object.entries(node.inputs).filter(([k]) => k !== "source"));
      const entry = await run(source, inputs);
      if (entry.error || !entry.graph) throw new Error(entry.error ?? `${source} declared nothing`);
      Object.assign(out, await featuresFromGraph(entry.graph, id, code, run, depth + 1));
      continue;
    }
    if (node.type === "input") throw new Error(`${code.source}: a part takes its values as the file's params, not graph inputs (${node.id})`);
    const feature = { ...featureOfPartNode(node, idOf, code.source), declaredBy: code } as Declared;
    feature.declaredAs = substance(feature);
    out[id] = feature;
  }
  if (first === undefined || !out[prefix]) throw new Error(`${code.source} declares no result (a part returns the body it is)`);
  return out;
}

/** Whether a code part's graph is a whole 3D document (the SDK's `<part>`: it always has the built-in planes). */
export function isThreeDBody(graph: OpGraph): boolean {
  return Object.values(graph.nodes).some((n) => n.type === "plane" && typeof n.inputs.builtin === "string");
}

/** A value with every string that is a key of `ids` replaced by its value (a feature's references), `name` kept. */
function renamed<T>(value: T, ids: Map<string, string>, key = ""): T {
  if (typeof value === "string") return (key === "name" ? value : (ids.get(value) ?? value)) as T;
  if (Array.isArray(value)) return value.map((v) => renamed(v, ids)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, k === "id" ? v : renamed(v, ids, k)])) as T;
  return value;
}
/** A sketch's own entity ids are not references to features: they are kept as they are. */
function renamedFeature(f: Feature, ids: Map<string, string>, id: string): Feature {
  const { sketch, ...rest } = f as Feature & { sketch?: unknown };
  const out = { ...renamed(rest, ids), id } as Record<string, unknown>;
  if (sketch !== undefined) out.sketch = sketch;
  return out as unknown as Feature;
}

/** The ids a whole-document code part's features take: `<code id>/<id>`, its result the code feature's id. */
function bodyIds(doc: ThreeDDocument, prefix: string, source: string): Map<string, string> {
  const order = presentationOrder(doc);
  const result = [...order].reverse().find((id) => producesBody(doc.features[id]!));
  if (!result) throw new Error(`${source} declares no body (a part's last body-making feature is its result)`);
  return new Map(order.map((id) => [id, id === result ? prefix : `${prefix}/${id}`]));
}

/** The ids a part in the SDK's call form takes: as `featuresFromGraph` gives them. */
function partIds(graph: OpGraph, prefix: string): Map<string, string> {
  const first = graph.outputs?.[0];
  return new Map(Object.keys(graph.nodes).map((id) => [id, id === first ? prefix : `${prefix}/${id}`]));
}

/** Whether an edit can be written into a file: a document in code, or a part whose nodes say the calls that made them. */
export function writesEdits(graph: OpGraph): boolean {
  return isThreeDBody(graph) || (isPartGraph(graph) && Object.values(graph.nodes).some((n) => n.meta?.source));
}

/** The features a whole 3D document declares, under `prefix`. */
function featuresFromBody(graph: OpGraph, prefix: string, code: CodeFeature): Record<string, Feature> {
  const doc = documentOfGraph(graph);
  if (Object.keys(doc.parameters).length)
    throw new Error(`${code.source}: a code part takes its values as the file's params, not <parameter>s (${Object.keys(doc.parameters).join(", ")})`);
  const ids = bodyIds(doc, prefix, code.source);
  const out: Record<string, Feature> = {};
  for (const [id, f] of Object.entries(doc.features)) {
    const feature = { ...renamedFeature(f, ids, ids.get(id)!), declaredBy: code } as Declared;
    feature.declaredAs = substance(feature);
    out[feature.id] = feature;
  }
  return out;
}

/** A code part's file as it last ran: its text and what it declared (the spans of `graph` are of `text`). */
export interface DeclaredFile {
  text: string;
  graph: OpGraph;
}
export type DeclaredWrite = { kind: "ok"; writes: { source: string; text: string }[] } | { kind: "refused"; reason: string; source: string };

/**
 * THE EDIT TO WHAT CODE PARTS DECLARE, written into their files: per code part whose declared features `next` changes,
 * the file's own document with the change (each feature by its id in the file, its references renamed back), written
 * as the smallest text edit in the file's language (`writeBackThreeD`). A part in the SDK's call form is written into
 * its calls' literals. A file through another library (JSCAD, CadQuery) has no call to write into: refused, naming it.
 * A feature added beside a code part is the document's own, not the file's.
 */
export function writeDeclaredThreeD(next: ThreeDDocument, files: (source: string) => DeclaredFile | undefined): DeclaredWrite {
  const byCode = new Map<string, { code: CodeFeature; features: Declared[] }>();
  for (const f of Object.values(next.features) as Declared[]) {
    if (!f.declaredBy) continue;
    const entry = byCode.get(f.declaredBy.id) ?? { code: f.declaredBy, features: [] };
    entry.features.push(f);
    byCode.set(f.declaredBy.id, entry);
  }
  const writes: { source: string; text: string }[] = [];
  for (const { code, features } of byCode.values()) {
    const changed = features.filter((f) => substance(f) !== f.declaredAs);
    const file = files(code.source);
    if (!file) {
      if (changed.length) return { kind: "refused", source: code.source, reason: `${changed.map((f) => f.name).join(", ")}: declared by ${code.source}, which was not read; open the code` };
      continue;
    }
    if (!writesEdits(file.graph)) {
      if (changed.length)
        return {
          kind: "refused",
          source: code.source,
          reason: `${changed.map((f) => f.name).slice(0, 3).join(", ")} ${changed.length > 1 ? "are" : "is"} declared by ${code.source} through another library, which has no call to write an edit into; edit the code`,
        };
      continue;
    }
    const before = documentOfGraph(file.graph);
    const calls = !isThreeDBody(file.graph);
    const ids = calls ? partIds(file.graph, code.id) : bodyIds(before, code.id, code.source);
    const back = new Map([...ids].map(([a, b]) => [b, a]));
    const edited: Record<string, Feature> = {};
    // A code part inside a part of calls is its own file's: what it declared is not this file's to write.
    if (calls) for (const [id, f] of Object.entries(before.features)) if (f.type === "code") edited[id] = f;
    for (const f of features) {
      const own = back.get(f.id);
      if (own === undefined) continue;
      const { declaredBy: _by, declaredAs: _as, error: _e, ...rest } = f;
      edited[own] = renamedFeature(rest as Feature, back, own);
    }
    const after = { ...before, features: edited };
    if (threeDMeaning(after) === threeDMeaning(before)) continue;
    const r = writeBackThreeD(file.text, file.graph, before, after, before.name, after, { language: sourceLanguage(code.source) ?? "tsx" });
    if (r.kind === "refused") return { kind: "refused", source: code.source, reason: `${code.source}: ${r.reason}` };
    writes.push({ source: code.source, text: r.text });
  }
  return { kind: "ok", writes };
}

// A HOST CODE PART (`<code host={…}>`, docs/code-sandbox.md § a host code part): a program the local host runs with its
// folder's own Python, which writes files. Each STEP output is a placed file (an `externalPart` with `importer="step"`
// naming the output's path; the first takes the code part's id), read from the drive and imported by the kernel as any
// `<externalPart importer="step">` is: the host's answer names it by reference, and its text never travels in the
// answer or in the document. Each `bind` puts a number of a JSON output into a field at the rebuild
// (`applyHostBindings`). With no host to run it (the hosted site, the phone), the part shows the outputs the folder
// holds — the last result a host wrote — and says so (`hostRun.last`); with none there, it says that it needs a host.
// A run that fails keeps the last good result on screen, says so, and carries the program's words (`hostRun.failed`).

/**
 * One output of a host run, by reference: its path (relative to the document, as declared), its address, its size and
 * the SHA-256 of its bytes. A JSON output small enough also carries its `value`; a larger one is read from the drive.
 */
export interface HostCodeOutput {
  format: "step" | "json";
  path?: string;
  address?: string;
  size?: number;
  sha256?: string;
  value?: unknown;
}
export interface HostCodeAnswer {
  key?: string;
  cached?: boolean;
  ranAt?: string;
  outputs: Record<string, HostCodeOutput>;
  logs?: string;
}
/**
 * How the editor reaches a host code part's program: `run` on the local host (absent where there is none), `read` a file
 * beside the document, and `version` a marker of one without reading it (null: there is none).
 */
export interface HostCodeDoor {
  run?(request: { source: string; inputs: Record<string, unknown>; host: HostCode }): Promise<HostCodeAnswer>;
  read?(path: string): Promise<ArrayBuffer | Uint8Array | string | null>;
  version?(path: string): Promise<string | null> | string | null;
}
/** The code run of a part: the sandbox's, with the door to the host for its host code parts. */
export type PartCodeRun = CodeRun & { host?: HostCodeDoor };
/** A host run that failed: the host's words (its exit code and the program's stderr tail, when the program ran). */
export interface HostRunFailure {
  message: string;
  exitCode?: number;
  stderr?: string;
}
/** What the last run of a host code part gave, kept in memory on what it declared (`declaredBy.hostRun`), never written. */
export interface HostRunState {
  /** The values of the JSON outputs that `bind` reads, by output path (only those keys: the rest stay in the files). */
  json: Record<string, unknown>;
  /** Each output's size and SHA-256, by path, as the host answered (absent for the folder's last result). */
  outputs?: Record<string, { size?: number; sha256?: string }>;
  cached: boolean;
  ranAt?: string;
  /** No host ran it here: the outputs are the last result the folder holds. */
  last: boolean;
  /** The run with the values the document holds failed: what is shown is the last good result, and this says why. */
  failed?: HostRunFailure;
}
export type HostDeclaredBy = CodeFeature & { hostRun?: HostRunState };

/** `run` with the door to the host its host code parts go through. */
export function withHostDoor<R extends CodeRun>(run: R, door: HostCodeDoor): R & { host: HostCodeDoor } {
  return Object.assign(run, { host: door });
}

/** The code feature as the document stores it: no error, no last run. */
function storedCode(code: CodeFeature): Feature {
  const { error: _e, hostRun: _r, ...stored } = code as HostDeclaredBy;
  return stored as Feature;
}

const isStep = (p: string) => /\.(step|stp)$/i.test(p);
const decoded = (raw: ArrayBuffer | Uint8Array | string) => (typeof raw === "string" ? raw : new TextDecoder().decode(raw instanceof Uint8Array ? raw : new Uint8Array(raw)));
const needsHost = (code: CodeFeature, path: string) =>
  `${code.source} is not run on this page, and ${path} holds no last result here`;

/** A host run that failed, with what the host said of it. */
class HostRunFailed extends Error {
  constructor(readonly failure: HostRunFailure) {
    super(failure.message);
  }
}

/**
 * The file's outputs, from the host's run or, with no host, as the folder holds them (the same paths, read the same
 * way). → the answer and whether it is the last result. A STEP output is never read here: the editor reads it as a
 * placed file. With no host, only whether it is there is asked (its version, else a read of its bytes).
 */
async function hostAnswer(code: CodeFeature, inputs: Record<string, unknown>, door: HostCodeDoor | undefined): Promise<{ answer: HostCodeAnswer; last: boolean }> {
  const host = code.host!;
  if (door?.run) {
    try {
      return { answer: await door.run({ source: code.source, inputs, host }), last: false };
    } catch (e) {
      const err = e as Error & { exitCode?: number; stderr?: string };
      throw new HostRunFailed({ message: err.message ?? String(e), ...(err.exitCode !== undefined ? { exitCode: err.exitCode, stderr: err.stderr ?? "" } : {}) });
    }
  }
  const outputs: Record<string, HostCodeOutput> = {};
  for (const path of host.outputs) {
    if (isStep(path)) {
      // A version says the file is there without reading it; none (a drive that keeps no times) is asked by a read.
      const version = door?.version ? await Promise.resolve(door.version(path)).catch(() => null) : null;
      const there = version !== null || (door?.read ? (await door.read(path).catch(() => null)) != null : false);
      if (!there) throw new Error(needsHost(code, path));
    }
    outputs[path] = { format: isStep(path) ? "step" : "json", path };
  }
  return { answer: { outputs }, last: true };
}

/** A JSON output's value: inline in the answer when small, else read from the drive at its path. */
async function jsonOutput(code: CodeFeature, path: string, out: HostCodeOutput, door: HostCodeDoor | undefined): Promise<unknown> {
  if ("value" in out) return out.value;
  const raw = door?.read ? await door.read(path).catch(() => null) : null;
  if (raw === null || raw === undefined) throw new Error(door?.run ? `${code.source}: ${path} cannot be read beside the document` : needsHost(code, path));
  try {
    return JSON.parse(decoded(raw));
  } catch (e) {
    throw new Error(`${code.source}: ${path} is not JSON (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** Only the values at the keys `bind` reads, by output: what the document carries of a run (the rest stays in the files). */
function boundValues(host: HostCode, json: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const b of host.bind ?? []) out[b.output] = setFieldPath((out[b.output] ?? {}) as object, b.key, getFieldPath(json[b.output], b.key) as number);
  return out;
}

/** The id a STEP output takes: the first the code part's own, each other `<code id>/<its path's stem>`. */
const outputId = (code: CodeFeature, path: string, i: number) =>
  i === 0 ? code.id : `${code.id}/${path.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_.-]+/g, "_")}`;

/**
 * The features a host code part declares: one placed file (`externalPart`, `importer="step"`, at its output's path, at
 * the document's origin) per STEP output. Checks its bindings against its JSON.
 */
async function hostFeatures(code: CodeFeature, inputs: Record<string, unknown>, door: HostCodeDoor | undefined): Promise<Record<string, Feature>> {
  const host = code.host!;
  const steps = host.outputs.filter(isStep);
  if (!steps.length) throw new Error(`${code.source}: a host code part of a 3D document declares a STEP output (host.outputs)`);
  const { answer, last } = await hostAnswer(code, inputs, door);
  const json: Record<string, unknown> = {};
  const sizes: NonNullable<HostRunState["outputs"]> = {};
  for (const path of host.outputs) {
    const out = answer.outputs[path];
    if (!out) throw new Error(`${code.source} gave no ${path}`);
    if (out.size !== undefined || out.sha256 !== undefined) sizes[path] = { ...(out.size !== undefined ? { size: out.size } : {}), ...(out.sha256 ? { sha256: out.sha256 } : {}) };
    if (out.format === "json" && (host.bind ?? []).some((b) => b.output === path)) json[path] = await jsonOutput(code, path, out, door);
  }
  for (const b of host.bind ?? []) {
    if (!host.outputs.includes(b.output) || isStep(b.output)) throw new Error(`${code.source}: bind reads ${b.output}, which is not one of its JSON outputs`);
    if (getFieldPath(json[b.output], b.key) === undefined) throw new Error(`${code.source}: ${b.output} has no number at ${b.key}`);
  }
  const hostRun: HostRunState = {
    json: boundValues(host, json),
    ...(Object.keys(sizes).length ? { outputs: sizes } : {}),
    cached: !!answer.cached,
    ...(answer.ranAt ? { ranAt: answer.ranAt } : {}),
    last,
  };
  const by: HostDeclaredBy = { ...code, hostRun };
  const out: Record<string, Feature> = {};
  steps.forEach((path, i) => {
    const id = outputId(code, path, i);
    const feature = {
      id,
      name: i === 0 ? code.name : (path.split("/").pop() ?? path),
      type: "externalPart",
      path,
      importer: "step",
      placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
      operation: "new",
      declaredBy: by,
    } as Declared;
    feature.declaredAs = substance(feature);
    out[id] = feature;
  });
  return out;
}

/**
 * What a host code part whose run failed shows: the features its last good run declared in `previous` (the document on
 * screen), each carrying the failure (`hostRun.failed`), declared by the code feature with the inputs it failed with.
 * Null when there is no good result to keep.
 */
function keptAfterFailure(code: CodeFeature, failure: HostRunFailure, previous: ThreeDDocument | undefined): Record<string, Feature> | null {
  const kept = Object.values(previous?.features ?? {}).filter((f) => f.declaredBy?.id === code.id && (f.declaredBy as HostDeclaredBy).hostRun) as Declared[];
  if (!kept.length) return null;
  const was = (kept[0]!.declaredBy as HostDeclaredBy).hostRun!;
  const by: HostDeclaredBy = { ...code, hostRun: { ...was, failed: failure } };
  return Object.fromEntries(kept.map((f) => [f.id, { ...f, declaredBy: by } as Feature]));
}

/** A host code part whose run failed: its program, what the host said, and whether a last good result is shown. */
export interface HostCodeFailureState {
  id: string;
  source: string;
  failure: HostRunFailure;
  /** The body on screen is the last good result (`hostRun.failed`), not one run with the values the document holds. */
  kept: boolean;
}

/**
 * The host code parts of `doc` whose last run failed: one that keeps its last good result carries the failure on what it
 * declared; one with none is the code feature with its error (whose message ends with the program's stderr).
 */
export function hostCodeFailures(doc: ThreeDDocument): HostCodeFailureState[] {
  const out: HostCodeFailureState[] = [];
  for (const f of Object.values(doc.features)) {
    const by = f.declaredBy as HostDeclaredBy | undefined;
    const failure = by?.hostRun?.failed;
    if (by && failure && f.id === by.id) out.push({ id: by.id, source: by.source, failure, kept: true });
    else if (f.type === "code" && f.host && f.error) out.push({ id: f.id, source: f.source, failure: { message: f.error }, kept: false });
  }
  return out;
}

/**
 * The inputs a code part runs with: its own, with each document parameter bound to one of them (`field` "inputs.<name>")
 * written in, so a parameter of the document drives the file as it drives a feature's field.
 */
export function codeInputsOf(doc: ThreeDDocument, code: CodeFeature): Record<string, unknown> {
  let feature: CodeFeature = code;
  for (const p of Object.values(doc.parameters ?? {}))
    for (const b of p.bindings ?? []) if (b.target === code.id && b.field.startsWith("inputs.")) feature = setFieldPath(feature, b.field, p.value);
  return feature.inputs ?? {};
}

/**
 * Run a part's code features and put what each declares in its place. `previous`: the document on screen; a host code
 * part whose run fails there keeps what it declared, as its last good result, with the failure on it.
 */
export async function expandPartCode(doc: ThreeDDocument, run: PartCodeRun, previous?: ThreeDDocument): Promise<ExpandedPart> {
  const codes = Object.values(doc.features).filter((f): f is CodeFeature => f.type === "code");
  if (!codes.length) return { doc, errors: {} };
  const features: Record<string, Feature> = { ...doc.features };
  const errors: Record<string, string> = {};
  for (const code of codes) {
    if (code.suppressed) continue;
    const inputs = codeInputsOf(doc, code);
    // A wire is a value only where the graph is evaluated; this editor reads what the file declares.
    const wired = codeWiredInputs(inputs);
    if (wired.length) {
      const message = codeWiredMessage(code.source, wired);
      errors[code.id] = message;
      features[code.id] = { ...code, error: message };
      continue;
    }
    try {
      if (code.host) {
        const declared = await hostFeatures(code, inputs, run.host);
        for (const id of Object.keys(declared)) if (id !== code.id && features[id]) throw new Error(`${code.source} declares ${id}, which this part already has`);
        delete features[code.id];
        Object.assign(features, declared);
        continue;
      }
      const entry = await run(code.source, inputs);
      if (entry.error || !entry.graph) throw new Error(entry.error ?? `${code.source} declared nothing`);
      const declared = await featuresFromGraph(entry.graph, code.id, code, run);
      for (const id of Object.keys(declared)) if (id !== code.id && features[id]) throw new Error(`${code.source} declares ${id}, which this part already has`);
      delete features[code.id];
      Object.assign(features, declared);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      errors[code.id] = message;
      const kept = e instanceof HostRunFailed ? keptAfterFailure(code, e.failure, previous) : null;
      if (kept) {
        delete features[code.id];
        Object.assign(features, kept);
        continue;
      }
      // The code feature carries the error; a program's stderr tail is in it (the host's message ends with it).
      features[code.id] = { ...code, error: message };
    }
  }
  return { doc: { ...doc, features }, errors };
}

/** Whether a feature was declared by a code part (and so is never written). */
export const isDeclared = (f: Feature | undefined): boolean => !!f?.declaredBy;

/**
 * Whether an edit changed what a code part's file DECLARED (`declaredAs`). Suppressing the part's block is not such a
 * change: the block is the code feature as this document stores it, and the document's own file says
 * `<code suppressed />` for it (the part's file declares no such thing). Every other change to a declared feature is.
 */
function changedFromDeclared(f: Declared): boolean {
  if (substance(f) === f.declaredAs) return false;
  if (f.id !== f.declaredBy!.id) return true;
  const { declaredBy: _by, declaredAs: _as, error: _err, suppressed: _s, ...rest } = f;
  return canonical(rest) !== f.declaredAs;
}

/** The block a code part shows as: its declared result (which has the code feature's id). */
export const isCodeBlock = (f: Feature | undefined): boolean => !!f?.declaredBy && f.id === f.declaredBy.id;

/**
 * THE EDITOR'S GATE: the declared features an edit would change (their names and files), so the editor blocks it
 * where it is made — `commitDoc` does not take it — instead of letting it stand until a save refuses it. An edit
 * that removes a whole code part (its block goes, and everything it declared with it) or that re-declares one
 * (`withCodeInputs`: new `declaredBy`) is not a change to a declared feature.
 */
export function declaredChanges(before: ThreeDDocument, next: ThreeDDocument): { names: string[]; sources: string[] } {
  const names: string[] = [];
  const sources = new Set<string>();
  for (const f of Object.values(before.features) as Declared[]) {
    const code = f.declaredBy;
    if (!code) continue;
    const after = next.features[f.id] as Declared | undefined;
    if (!after) {
      const block = next.features[code.id] as Declared | undefined;
      if (!block || block.declaredBy !== code) continue;
    } else if (after.declaredBy !== code) continue;
    else if (!changedFromDeclared(after)) continue;
    names.push(f.name);
    sources.add(code.source);
  }
  return { names, sources: [...sources] };
}

/**
 * The part with one code feature run again with new inputs (its declared parameters, set in the properties panel or on
 * its block in the graph dock): the code feature as stored takes them, and what its file declares with them takes
 * its place.
 */
export async function withCodeInputs(
  doc: ThreeDDocument,
  codeId: string,
  inputs: Record<string, unknown>,
  run: PartCodeRun,
): Promise<ExpandedPart> {
  const block = doc.features[codeId] as Declared | undefined;
  const code = block?.declaredBy ?? (block?.type === "code" ? (block as CodeFeature) : undefined);
  if (!code) throw new Error(`${codeId} is not a code part`);
  // Refused before it is committed: a wire would be written into the part's file as a parameter's value.
  const wired = codeWiredInputs(inputs);
  if (wired.length) throw new Error(codeWiredMessage(code.source, wired));
  const features: Record<string, Feature> = {};
  for (const [id, f] of Object.entries(doc.features) as [string, Declared][]) {
    if (f.declaredBy?.id === code.id || id === code.id) continue;
    features[id] = f;
  }
  features[code.id] = { ...storedCode(code), inputs } as Feature;
  return expandPartCode({ ...doc, features }, run, doc);
}

/**
 * The feature graph as the graph dock shows it (`opgraph-projection.ts` featureDocToOpGraph's graph): each code part
 * ONE `code` block naming its file, with its inputs (its declared parameters are the block's ports), and the
 * features it declared hidden; a wire to a hidden feature is left out of the view.
 */
export function codeBlockGraph(graph: OpGraph, doc: ThreeDDocument): OpGraph {
  const declared = (id: string) => (doc.features[id] as Declared | undefined)?.declaredBy;
  if (!Object.keys(graph.nodes).some((id) => declared(id))) return graph;
  const nodes: Record<string, GraphNode> = {};
  const hidden = new Set(Object.keys(graph.nodes).filter((id) => declared(id) && declared(id)!.id !== id));
  for (const [id, n] of Object.entries(graph.nodes)) {
    if (hidden.has(id)) continue;
    const code = declared(id);
    if (code) {
      nodes[id] = { id, type: "code", label: code.source.split("/").pop() ?? code.source, inputs: { source: code.source, ...(code.inputs ?? {}) }, ...(n.meta ? { meta: n.meta } : {}) };
      continue;
    }
    const inputs: GraphNode["inputs"] = {};
    for (const [port, v] of Object.entries(n.inputs)) inputs[port] = isWire(v) && hidden.has(v.wire.node) ? null : v;
    nodes[id] = { ...n, inputs };
  }
  return { ...graph, nodes, ...(graph.outputs ? { outputs: graph.outputs.filter((id) => !hidden.has(id)) } : {}) };
}

/** The code feature as this document stores it, with the block's own suppression: suppressing the block is the
 *  document's edit, and the code feature it was run with cannot know it. */
function storedBlock(block: Declared): Feature {
  return { ...storedCode(block.declaredBy!), ...(block.suppressed !== undefined ? { suppressed: block.suppressed } : {}) } as Feature;
}

/**
 * The part as it is written: every code feature back in the place of what its file declared. Refuses, naming
 * the files, when a declared feature was changed or deleted here (it would silently come back on the next
 * open). Deleting a code part's block deletes the part: everything it declared goes with it.
 */
/** The part with every code feature back in the place of what its file declared (no check: see `partForSave`). */
export function collapseCode(doc: ThreeDDocument): ThreeDDocument {
  const all = Object.values(doc.features);
  if (!all.some((f) => f.declaredBy || f.type === "code")) return doc;
  const live = new Set(all.filter(isCodeBlock).map((f) => f.id));
  const features: Record<string, Feature> = {};
  for (const f of all) {
    if (f.type === "code") {
      const { error: _e, ...stored } = f;
      features[f.id] = stored as Feature;
    } else if (!f.declaredBy) features[f.id] = f;
    else if (live.has(f.declaredBy.id) && f.id === f.declaredBy.id) features[f.id] = storedBlock(f);
  }
  return { ...doc, features };
}

export function partForSave(doc: ThreeDDocument): ThreeDDocument {
  const all = Object.values(doc.features);
  if (!all.some((f) => f.declaredBy || f.type === "code")) return doc;
  const features: Record<string, Feature> = {};
  const refused: string[] = [];
  const liveBlocks = new Set(all.filter(isCodeBlock).map((f) => f.id));
  for (const f of all) {
    if (f.type === "code") {
      const { error: _e, ...stored } = f;
      features[f.id] = stored as Feature;
      continue;
    }
    if (!f.declaredBy) {
      features[f.id] = f;
      continue;
    }
    if (!liveBlocks.has(f.declaredBy.id)) continue;
    if (changedFromDeclared(f as Declared)) refused.push(`${f.name} (${f.declaredBy.source})`);
    if (f.id === f.declaredBy.id) features[f.id] = storedBlock(f as Declared);
  }
  if (refused.length)
    throw new Error(`${refused.slice(0, 4).join(", ")}${refused.length > 4 ? ", …" : ""}: declared by code and changed here; code parts are edited in their file`);
  return { ...doc, features };
}
