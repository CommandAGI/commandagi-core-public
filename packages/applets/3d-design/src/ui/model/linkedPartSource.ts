// WHERE A LINKED PART'S BYTES COME FROM — by its path, as a file.
//
// An assembly names each component by the part file's path relative to the assembly's own folder
// (`ExternalPartRef.path`, or `fileName` when that is all it has: `Sensor mount.3d.tsx` names
// `Mounting bracket.3d.tsx` and `spacer.stl` beside it). References are paths and ids (AGENTS.md § files),
// so the path is read first, through the host's `readSibling` (the workbench resolves it against the
// document's folder and refuses climbing out of the project); a drive id is the fallback for a reference
// that carries one and whose path does not resolve. A part on another drive is named by its address
// (`cloud://home/<account>/assets/simready/…`, a library tile from a folder of another account): it is read
// where it is, and `readSibling` takes the address. A companion a linked source names (a glTF's `.bin`, a USD
// layer's payloads and textures) resolves beside that source by its path, the same way, so a SimReady asset's
// relative references reach the asset's own folder.
//
// Pure: the host's two readers are injected.

import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { resolveRef } from "@commandagi/world/addresses.js";

export interface LinkedPartFiles {
  /** Read a file by its path relative to the open document's folder (`../x`, `parts/y.3d.tsx`), or by its address. */
  readSibling?: (path: string) => Promise<ArrayBuffer | null>;
  /** Read a file by the host's id for it. */
  readFileById?: (id: string) => Promise<ArrayBuffer | null>;
}

/**
 * The largest texture file a linked or imported source carries at full size: the `3d.textureCapMiB` setting (apps.json),
 * the one settings model. A SimReady material names 2 to 33 MB of PNG per map, and carried whole they stall a placement;
 * the USD import reads a PNG over the cap at a smaller size and says so (`io/usd.ts`).
 */
export const TEXTURE_CAP_KEY = "3d.textureCapMiB";
export const DEFAULT_TEXTURE_CAP_MIB = 4;
const TEXTURE_CAP_MIB_MIN = 0.25;
const TEXTURE_CAP_MIB_MAX = 1024;

/** The setting's value in bytes, within its bounds; the default when it is not a number. */
export function textureCapBytes(mib: unknown): number {
  const value = typeof mib === "number" && Number.isFinite(mib) ? mib : DEFAULT_TEXTURE_CAP_MIB;
  return Math.round(Math.min(TEXTURE_CAP_MIB_MAX, Math.max(TEXTURE_CAP_MIB_MIN, value)) * 1024 * 1024);
}

/** A drive address (docs/addresses.md): a file read where it is. A web URL is not one. */
const DRIVE_ADDRESS = /^(?:cloud|local|browser|share|folder|picked):\/\//;

/** The path a reference names, relative to the assembly's folder or a drive address, or `null` when it names none. */
export function linkedPartPath(ref: Pick<ExternalPartRef, "path" | "fileName">): string | null {
  const raw = (ref.path ?? ref.fileName ?? "").replaceAll("\\", "/").replace(/^\.\//, "");
  if (!raw || raw.startsWith("${")) return null;
  if (DRIVE_ADDRESS.test(raw)) return raw;
  if (raw.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  return raw;
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i + 1);
}

/** True for a permanent missing-file error that retrying will not fix. */
function isNotFound(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  if (status === 404) return true;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /\b404\b|not found|ENOENT/i.test(msg);
}

/** `resolvePart` and `resolveCompanion` for the 3D store's part host (`store/hostBridge.ts`). */
export function linkedPartSource(files: LinkedPartFiles, retryMs: readonly number[] = [400, 1000]) {
  // Coalesce concurrent reads of the same path and retry transient failures (e.g. rate-limited public mounts).
  const inflight = new Map<string, Promise<ArrayBuffer | null>>();
  const readOnce = async (path: string): Promise<ArrayBuffer | null> => {
    for (let attempt = 0; attempt <= retryMs.length; attempt++) {
      try {
        return await files.readSibling!(path);
      } catch (err) {
        if (attempt === retryMs.length || isNotFound(err)) return null;
        await new Promise((r) => setTimeout(r, retryMs[attempt]));
      }
    }
    return null;
  };
  const read = async (path: string | null): Promise<ArrayBuffer | null> => {
    if (!path || !files.readSibling) return null;
    const pending = inflight.get(path);
    if (pending) return pending;
    const req = readOnce(path).finally(() => inflight.delete(path));
    inflight.set(path, req);
    return req;
  };
  return {
    resolvePart: async (ref: ExternalPartRef): Promise<ArrayBuffer | null> => {
      const byPath = await read(linkedPartPath(ref));
      if (byPath) return byPath;
      // A part found in either of two places (a board's KiCad model: beside the board, else the shipped library) names
      // the first by its path and the second by its file name.
      if (ref.path && ref.fileName && ref.fileName !== ref.path) {
        const second = await read(linkedPartPath({ fileName: ref.fileName }));
        if (second) return second;
      }
      return ref.fileId && files.readFileById ? await files.readFileById(ref.fileId) : null;
    },
    /** A companion `uri` beside the linked source, by path; `null` for an absolute or remote URI. */
    resolveCompanionByPath: async (ref: Pick<ExternalPartRef, "path" | "fileName">, uri: string): Promise<ArrayBuffer | null> => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(uri)) return null;
      const source = linkedPartPath(ref);
      if (source && DRIVE_ADDRESS.test(source)) {
        // `../Textures/x.png` from a payload layer resolves inside the source's drive; a path that leaves it reads nothing.
        let at: string;
        try {
          at = resolveRef(source, uri);
        } catch {
          return null;
        }
        return read(at);
      }
      return read(`${source ? dirOf(source) : ""}${uri.replace(/^\.\//, "")}`);
    },
  };
}
