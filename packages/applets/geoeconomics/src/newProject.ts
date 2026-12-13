// THE PROJECT MANIFEST — `<name>.geo.tsx`, a geo project in code (docs/formats.md § the ontology's files).
//
// Geoeconomics is a multi-file workbench: datasets, layers, formulas, models, scenarios, events,
// simulations, views and reports are all real files in a folder. A pane opens ONE file, so that file
// is the project's manifest and **the folder that contains it is the project root**. Everything else
// in the project is resolved against that folder. No folder path is hard-coded: a user can keep as
// many geo projects as they like, anywhere.
//
// The manifest's code declares the project envelope (`<geoproject>`: the SDK's ontology vocabulary);
// the studio holds that envelope in memory and reads it here (`parseGeoProject`), checked by the
// project schema, rather than through `parseGeoFile`, which resolves a type from a file's extension.

import {
  CURRENT_SCHEMA_VERSION,
  makeGeoFile,
  projectDataSchema,
  serializeGeoFile,
  type DataForKey,
} from "./schemas";
import { localId } from "./format";
import { writeBackDocument } from "@commandagi/document/code/documents";

/** The name ending of a new geo project: a geo project in code. */
export const GEO_PROJECT_EXT = ".geo.tsx";
/** A geo project in code, in any of its languages (TSX, JSX, Python, Rust): what the geoeconomics app opens. */
export const GEO_PROJECT = /\.geo\.(tsx|jsx|py|rs)$/i;

export type GeoProjectData = DataForKey<"project">;

/**
 * A fresh project's defaults: a whole-world camera and the range the shipped models are fit over.
 *
 * NO `description`. It carried "Geoeconomic modeling workbench — energy, trade & supply-chain
 * exposure." until 2026-08-13, which the i18n sweep flagged: those bytes are written into every new
 * project a user creates, so the phrase was baked into the document in the language of whoever wrote
 * the code, permanently, for every viewer.
 *
 * Translating it at creation would have been the consistent fix (the pattern the thread-title seeds
 * use). Deleting it is the better one. `description` is optional in `projectDataSchema`, nothing in
 * the applet renders it, and a description of what the APP is is not a description of the user's
 * PROJECT — it is placeholder text wearing content's clothes. A blank project starts blank; the field
 * is there for what the user writes in it.
 */
export const NEW_PROJECT_DATA: GeoProjectData = {
  defaultDateRange: { start: "2015-01", end: "2030-01" },
  defaultCamera: { centerLng: 40, centerLat: 25, scale: 320 },
};

/**
 * A new project's envelope, as the studio holds it (the JSON text `parseGeoProject` reads). An empty
 * project is a legitimate, openable document: the applet mounts on it with an empty file tree and
 * offers the demo project as an explicit, user-chosen action.
 */
export function makeGeoProjectBytes(name = "Untitled", now = new Date().toISOString()): string {
  return serializeGeoFile(makeGeoFile("project", name, localId("geo"), NEW_PROJECT_DATA, now));
}

/**
 * The file a new project is: `<name>.geo.tsx`, written as the studio writes a manifest's first edit (the
 * shared layer's write-back of the new envelope). Visiting an app never creates anything — the create
 * VERB writes this.
 */
export function makeGeoProjectCode(name = "Untitled", now = new Date().toISOString()): string {
  const w = writeBackDocument("geo", "", null, JSON.parse(makeGeoProjectBytes(name, now)), name);
  if (w.kind !== "ok") throw new Error(`a new geo project could not be written: ${w.reason}`);
  return w.text;
}

export type ParsedGeoProject = { ok: true; data: GeoProjectData } | { ok: false; error: string };

/**
 * Read a project envelope (what the manifest's code declares, as JSON text). One that does not parse is
 * an explicit error surface in the applet, not a silently-defaulted empty project — mounting a globe over
 * a manifest we could not read would hide the one fact the user needs (this file is not a geo project).
 */
export function parseGeoProject(body: string): ParsedGeoProject {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${(e as Error).message}` };
  }
  const envelope = json as { type?: unknown; schemaVersion?: unknown; data?: unknown };
  if (envelope?.type !== "geoeconomics/project") {
    return {
      ok: false,
      error: `Not a geoeconomics project (type "${String(envelope?.type ?? "—")}").`,
    };
  }
  if (envelope.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported project schema ${String(envelope.schemaVersion)} (this build reads ${CURRENT_SCHEMA_VERSION}).`,
    };
  }
  const parsed = projectDataSchema.safeParse(envelope.data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: `Invalid project data: ${issue?.path.join(".")} — ${issue?.message}`,
    };
  }
  return { ok: true, data: parsed.data };
}
