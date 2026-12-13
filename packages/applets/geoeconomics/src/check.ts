// `commandagi check <a geo document>` (docs/formats.md § the ontology's files): a geo project's file read as the studio
// reads it, headless, writing nothing. The file runs (`./code-files.ts`); what it declares is held to its type's schema
// (`./schemas.ts`); then what it names is looked at:
//
//   a project (`.geo.tsx`)          its manifest
//   a shock (`.shock.tsx`)          each target is a place of the built-in world
//   a scenario (`.scenario.tsx`)    each shock, model and parameter set it names is there and checks as its own kind;
//                                   one of its models has a runtime that runs
//   a model (`.geomodel.tsx`)       its runtime is one this studio runs; each parameter's default is within its bounds
//   a parameter set (`.geoparams.tsx`)  the model it is for is one this studio runs
//   a layer (`.geolayer.tsx`)       its renderer is one the globe draws; its dataset, formula and denominator are there
//   a formula (`.geoformula.tsx`)   each input is there and is a dataset or a formula; its expression reads only them
//   a saved view (`.geoview.tsx`)   each layer it draws is there and checks as a layer
//   a report (`.georeport.tsx`)     each file a block refers to is there
//   a graph (`.geograph.tsx`)       each edge joins two of its nodes
//
// A problem is a file that does not run or does not validate, a ref that is not there or is of another kind, or a
// name the studio does not know. The local host bundles this module (`dist-apps/code/geo-check.js`) and gives it the
// files of this computer and the headless sandbox.

import { GEO_DOCUMENT, geoCodeFiles, type GeoCodeRun, type GeoTextFiles } from "./code-files";
import { compileFormula } from "./formula";
import { getRenderer } from "./layers";
import { getModelRuntime } from "./models";
import { GEO_PROJECT, parseGeoProject } from "./newProject";
import { resolveRel } from "./project-operations";
import {
  FILE_TYPES,
  geoTypeForPath,
  parseGeoFile,
  type EventData,
  type FormulaData,
  type GeoFileTypeKey,
  type GraphData,
  type LayerData,
  type ModelData,
  type ParamsData,
  type ReportData,
  type ScenarioData,
  type ViewData,
} from "./schemas";
import { entityLocation } from "./world";

export interface GeoCheckProblem {
  what: string;
  message: string;
}

export interface GeoCheckReport {
  file: string;
  kind: "geo";
  /** The file type (`event` is a shock), or null when its name is of no geo type. */
  type: GeoFileTypeKey | null;
  name: string | null;
  problems: GeoCheckProblem[];
  /** The files it names that were read and checked. */
  read: string[];
}

/** Whether `commandagi check` reads this file as a geo document. */
export const isGeoCheckFile = (path: string): boolean => GEO_DOCUMENT.test(path);

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** One geo document's check: `path` in the frame of `files`, run by `run`. */
export async function checkGeoFile(path: string, files: GeoTextFiles, run: GeoCodeRun): Promise<{ report: GeoCheckReport; problems: number }> {
  const io = geoCodeFiles(files, run, files.read);
  const problems: GeoCheckProblem[] = [];
  const read: string[] = [];
  const report: GeoCheckReport = { file: path, kind: "geo", type: GEO_PROJECT.test(path) ? "project" : geoTypeForPath(path), name: null, problems, read };
  const done = () => ({ report, problems: problems.length });

  /** A file's envelope checked against its type (one of `want`); null (with the problem) when it does not read or validate. */
  const open = async (at: string, what: string, want?: GeoFileTypeKey | readonly GeoFileTypeKey[]) => {
    let body: string | null;
    try {
      body = await io.read(at);
    } catch (e) {
      problems.push({ what, message: e instanceof Error ? e.message : String(e) });
      return null;
    }
    if (body === null) {
      problems.push({ what, message: `${at} is not there` });
      return null;
    }
    const parsed = parseGeoFile(body);
    if (!parsed.ok || !parsed.file) {
      problems.push({ what, message: `${at}: ${parsed.error}` });
      return null;
    }
    const wanted = want === undefined ? [] : typeof want === "string" ? [want] : want;
    if (wanted.length && !wanted.includes(parsed.key!)) {
      problems.push({ what, message: `${at} is ${FILE_TYPES[parsed.key!].label.toLowerCase()}, not ${wanted.map((k) => FILE_TYPES[k].label.toLowerCase()).join(" or ")}` });
      return null;
    }
    return parsed.file;
  };

  if (report.type === "project") {
    let body: string | null = null;
    try {
      body = await io.read(path);
    } catch (e) {
      problems.push({ what: "project", message: e instanceof Error ? e.message : String(e) });
    }
    if (body !== null) {
      const parsed = parseGeoProject(body);
      if (!parsed.ok) problems.push({ what: "project", message: parsed.error });
      else report.name = (JSON.parse(body) as { name?: string }).name ?? null;
    } else if (!problems.length) problems.push({ what: "project", message: `${path} is not there` });
    return done();
  }

  const file = await open(path, report.type === "event" ? "shock" : (report.type ?? "file"), report.type ?? undefined);
  if (!file) return done();
  report.name = file.name;
  const dir = folderOf(path);

  if (report.type === "event") {
    for (const t of (file.data as EventData).targets) if (!entityLocation(t)) problems.push({ what: "target", message: `${t} is not a place this studio knows` });
  } else if (report.type === "scenario") {
    const s = file.data as ScenarioData;
    for (const [list, what, want] of [
      [s.events, "shock", "event"],
      [s.models, "model", "model"],
      [s.parameterSets, "parameter set", "params"],
    ] as const) {
      for (const rel of list) {
        const at = resolveRel(dir, rel);
        read.push(at);
        const named = await open(at, `${what} ${rel}`, want);
        if (named && want === "event")
          for (const t of (named.data as EventData).targets) if (!entityLocation(t)) problems.push({ what: `shock ${rel}`, message: `${t} is not a place this studio knows` });
      }
    }
    if (!s.models.length) problems.push({ what: "scenario", message: "it names no model, so it cannot run" });
  } else if (report.type === "model") {
    const m = file.data as ModelData;
    if (!getModelRuntime(m.runtime)) problems.push({ what: "model", message: `${m.runtime} is not a runtime this studio runs` });
    for (const [name, p] of Object.entries(m.parameterSchema))
      if (!(p.min <= p.default && p.default <= p.max)) problems.push({ what: `parameter ${name}`, message: `its default ${p.default} is outside [${p.min}, ${p.max}]` });
  } else if (report.type === "params") {
    const p = file.data as ParamsData;
    if (!getModelRuntime(p.forModel)) problems.push({ what: "parameter set", message: `${p.forModel} is not a runtime this studio runs` });
  } else if (report.type === "layer") {
    const l = file.data as LayerData;
    if (!getRenderer(l.renderer)) problems.push({ what: "layer", message: `${l.renderer} is not a renderer the globe draws` });
    if (!l.sourceDataset && !l.sourceFormula) problems.push({ what: "layer", message: "it names no dataset and no formula to draw" });
    for (const [rel, what, want] of [
      [l.sourceDataset, "dataset", "dataset"],
      [l.sourceFormula, "formula", "formula"],
      [l.normalizeBy, "denominator", "dataset"],
    ] as const) {
      if (!rel) continue;
      const at = resolveRel(dir, rel);
      read.push(at);
      await open(at, `${what} ${rel}`, want);
    }
  } else if (report.type === "formula") {
    const f = file.data as FormulaData;
    for (const [name, rel] of Object.entries(f.inputs)) {
      const at = resolveRel(dir, rel);
      read.push(at);
      await open(at, `input ${name}`, ["dataset", "formula"]);
    }
    let value = NaN;
    try {
      value = compileFormula(f.expression)(Object.fromEntries(Object.keys(f.inputs).map((n) => [n, 1])));
    } catch (e) {
      problems.push({ what: "expression", message: e instanceof Error ? e.message : String(e) });
    }
    if (!problems.some((p) => p.what === "expression") && Number.isNaN(value))
      problems.push({ what: "expression", message: `${f.expression} reads a name that is not one of its inputs (${Object.keys(f.inputs).join(", ")})` });
  } else if (report.type === "view") {
    for (const rel of (file.data as ViewData).enabledLayers) {
      const at = resolveRel(dir, rel);
      read.push(at);
      await open(at, `layer ${rel}`, "layer");
    }
  } else if (report.type === "report") {
    for (const b of (file.data as ReportData).blocks) {
      if (b.kind !== "ref") continue;
      const at = resolveRel(dir, b.path);
      read.push(at);
      await open(at, `block ${b.path}`);
    }
  } else if (report.type === "graph") {
    const g = file.data as GraphData;
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) for (const end of [e.from, e.to]) if (!ids.has(end)) problems.push({ what: `edge ${e.from} → ${e.to}`, message: `${end} is not one of its nodes` });
  }
  return done();
}
