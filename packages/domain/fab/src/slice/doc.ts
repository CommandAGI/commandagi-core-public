/**
 * A SLICING SETUP (`<name>.slice.tsx`), which is a question, not an answer.
 *
 * The question is: *this mesh, through this machine, at these numbers.* The answer is a `.gcode`, and
 * the answer is deliberately NOT in here.
 *
 * ## Why the toolpath is not stored in the document
 *
 * Same reason a nest does not store its layout (`packages/applets/lasers/src/doc.ts`), with a sharper
 * edge: a stored G-code is a copy that goes stale the instant any parameter above it changes, and a
 * stale toolpath does not look stale — it renders perfectly, reports a plausible print time, and prints
 * the part you had before you raised the infill. So slicing writes a REAL Drive file (the `.gcode` you
 * can hand to a machine, open in the toolpath viewer, or send to someone) and this document keeps only
 * the inputs that produced it.
 *
 * ## Two file references, because the platform genuinely needs two different things
 *
 * `source` is **the mesh that gets sliced** — `POST /fab/slice` takes raw STL bytes, so this is an
 * `.stl`. `design` is **the 3D document (`.3d.tsx`) that mesh was exported from**, and it exists because
 * `POST /fab/job` records a print as an observed fabrication run OVER A DESIGN, and
 * `deployments/platform/cloudflare/api-worker/src/data/fab-run.ts` will only pin a `.3d.tsx`: a run is an overlay on a design, never on a
 * toolpath.
 *
 * Collapsing them would break one half or the other. Keeping only the design would mean this workspace
 * had to run the b-rep kernel to get triangles — a 63 MB dependency the slicing surface has no other
 * use for. Keeping only the `.stl` would mean every job this workspace starts is unrecorded, which the
 * job route reports as `recording: skipped` and which nothing can reconstruct later.
 *
 * So they are two fields, both stated, and `design` is allowed to be null — with the consequence said
 * out loud in the workspace rather than discovered afterwards. Guessing it from a matching file name
 * would be worse than leaving it empty: a run pinned to the WRONG design is a file that opens, renders,
 * and lies about which part it is a recording of.
 */
import { FILAMENT_DIAMETERS_MM, filamentIdForProfile } from "./estimate";
import type { SliceParams } from "./slice-params";

/** A Drive file this setup points at. The id is the address; the name is what a person recognises, and
 *  is kept so the rail can say something before the file has been re-read. */
export interface SliceDocRef {
  fileId: string;
  name: string;
}

/** The unit a job goes to: a unit of a world (`<world address>#<uid>`, the unit key: docs/addresses.md) and the channel that takes its program
 *  (a G-code or print-job channel). A device is a device: its channels decide, not what kind it is. */
export interface SliceDocMachine {
  unit: string;
  channel: string;
  name: string;
}

export interface SliceDocSpool {
  /** A {@link FILAMENTS} id — what the mass estimate's density comes from. */
  materialId: string;
  /** Filament diameter, mm. A fact about the spool, and the one the volume is computed from. */
  diameterMm: number;
}

export interface SliceDoc {
  /** The mesh that is sliced. */
  source: SliceDocRef | null;
  /** The 3D document (`.3d.tsx`) the mesh came from — what makes a job a recorded run. Null is a real, stated state. */
  design: SliceDocRef | null;
  /** The validated machine bundle the overrides sit on top of (`fdm_pla_0.20_draft`, …). */
  profile: string;
  /** Overrides. An absent field means "whatever the profile says" — see `slice-params.ts`. */
  params: SliceParams;
  spool: SliceDocSpool;
  /** The machine this setup last aimed at. Remembered, never auto-selected on open. */
  machine: SliceDocMachine | null;
  /**
   * The printer, by its device definition (`<slice device>`: a ref from the setup's folder, or an address): its
   * `process.print` says the build volume, the nozzle and the slicer bundles. Absent: the printer of `machine`'s unit,
   * else the slicer's default printer.
   */
  device?: string;
}

/** The profile a fresh document starts on — the same id `POST /fab/slice` falls back to, so a document
 *  that has never been touched slices identically to a bare request. */
export const DEFAULT_PROFILE = "fdm_pla_0.20_draft";

export function emptySliceDoc(): SliceDoc {
  return {
    source: null,
    design: null,
    profile: DEFAULT_PROFILE,
    // EMPTY on purpose. Seeding these with the profile's own numbers would look helpful and would in
    // fact convert every one of them into an override — pinning a fresh document to today's bundle and
    // silently ignoring the machine-specific values it is updated with later.
    params: {},
    spool: { materialId: filamentIdForProfile(DEFAULT_PROFILE) ?? "pla", diameterMm: 1.75 },
    machine: null,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function readRef(v: unknown, what: string): SliceDocRef | null {
  if (v === null || v === undefined) return null;
  if (!isRecord(v) || typeof v.fileId !== "string" || typeof v.name !== "string")
    throw new Error(`${what} must be {fileId, name} or null`);
  return { fileId: v.fileId, name: v.name };
}

function readParams(v: unknown): SliceParams {
  if (v === undefined || v === null) return {};
  if (!isRecord(v)) throw new Error("params must be an object");
  const out: SliceParams = {};
  for (const [key, value] of Object.entries(v)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "number") {
      // NaN survives to be REJECTED by validation rather than dropped: a field that silently vanished
      // would re-inherit the profile's value while the input still showed the number you typed.
      (out as Record<string, unknown>)[key] = value;
    } else if (typeof value === "boolean") {
      (out as Record<string, unknown>)[key] = value;
    } else {
      throw new Error(`params.${key} must be a number or a boolean`);
    }
  }
  return out;
}

/**
 * Read a slicing setup from its JSON (what a `.slice.tsx` declares, `@commandagi/document/code/documents`). THROWS on
 * anything it cannot read.
 *
 * Refusing is the whole point: an editor that opened a damaged setup as an empty one would let you
 * edit that emptiness and write it over the file, and the parameters somebody tuned would be gone with
 * no error ever shown. An empty file is a different case (a setup just made) and the caller starts from
 * {@link emptySliceDoc}.
 */
export function parseSliceDoc(text: string): SliceDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("this file is not valid JSON, so it is not a slicing setup");
  }
  if (!isRecord(raw)) throw new Error("a slicing setup is a JSON object");
  if (typeof raw.profile !== "string" || !raw.profile)
    throw new Error("a slicing setup must name a profile");

  const spool = isRecord(raw.spool) ? raw.spool : {};
  const diameterMm =
    typeof spool.diameterMm === "number" ? spool.diameterMm : FILAMENT_DIAMETERS_MM[0]!;
  const materialId = typeof spool.materialId === "string" ? spool.materialId : "pla";

  let machine: SliceDocMachine | null = null;
  if (raw.machine !== null && raw.machine !== undefined) {
    const m = raw.machine;
    if (
      !isRecord(m) ||
      typeof m.unit !== "string" ||
      !/^[a-z]+:\/\/.+#[a-z0-9][a-z0-9-]*$/.test(m.unit) ||
      typeof m.channel !== "string" ||
      typeof m.name !== "string"
    )
      throw new Error("machine must be {unit: <world address>#<uid>, channel, name} or null");
    machine = { unit: m.unit, channel: m.channel, name: m.name };
  }

  if (raw.device !== undefined && raw.device !== null && (typeof raw.device !== "string" || !raw.device.trim()))
    throw new Error("device must be a ref to a device definition (definition.tsx)");

  return {
    source: readRef(raw.source, "source"),
    design: readRef(raw.design, "design"),
    profile: raw.profile,
    params: readParams(raw.params),
    spool: { materialId, diameterMm },
    machine,
    ...(typeof raw.device === "string" ? { device: raw.device } : {}),
  };
}

/** `foo.slice.tsx` → `foo`, `foo.stl` → `foo`: the stem an exported toolpath's name is built from, and a design matched by. */
export { stemOf } from "../cam/doc";

/** Whether a file name is a mesh `/fab/slice` can take. STL only, and stated as a positive list: the
 *  route reads raw STL bytes, so an `.obj` renamed to `.stl` is a failure the Lambda reports and an
 *  `.obj` offered in the picker is a failure this workspace invited. */
export function isSliceableMesh(name: string): boolean {
  return /\.stl$/i.test(name);
}

/** Whether a file name is a design a job can be RECORDED against (`deployments/platform/cloudflare/api-worker/src/data/fab-run.ts`). */
export { isRecordableDesign } from "../cam/doc";
