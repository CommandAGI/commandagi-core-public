// What a request's `parts` (the files an assembly places) make of its document, for every place that rebuilds it: the
// service (./rebuilds.ts, ./eval.ts) and the page's engine (./engine.ts). No Node module here: the page runs it too.
import { deserializeDocument } from "@commandagi/3d-core/io";
import { linkedDocument, type PlacedAssembly, type PlacedDocuments } from "@commandagi/3d-core/linked-parts";
import type { LoadedPart } from "@commandagi/app-3d-design/ui/model/rebuild";
import type { LinkedParts } from "@commandagi/app-3d-design/ui/model/placed-parts";
import { sourceKey } from "@commandagi/app-3d-design/ui/model/sources";
import { objPolylines } from "@commandagi/3d-core/rod";
import { decodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { keyText, sha256Hex } from "@commandagi/app-3d-design/ui/model/feature-cache";

/**
 * The files a document places as parts, which a kernel cannot read: it has no files. A caller that has them sends
 * each one under the key the placement resolves to (`linkedModelCacheKey`: `3d:name:bolt.3d.tsx`,
 * `step:name:bracket.step`): a 3D document as its graph's text, an exact interchange file as its text
 * (`ui/model/placed-parts.ts` gathers them, for the page and the api worker alike). Without them every placed part
 * fails with "linked part geometry not loaded yet", which refuses the operation.
 */
export type { LinkedParts };

/**
 * The placed meshes a kernel was sent, by sha256, decoded once each: an edit of an assembly names its meshes again,
 * unchanged. The page's kernel transport sends a worker a mesh's bytes once and names it by its sha256 after
 * (packages/appkit/workbench/page-kernel.js `sendable`); `hold` keeps the bytes as a message arrives, before the
 * request waits on anything. Bounded by the arrays held, oldest first. A request that names a mesh the store lacks is
 * refused with {@link NeedParts}: its sender sends it again with the bytes.
 */
export interface MeshStore {
  /** Keep the bytes of each mesh `parts` carries, not decoded yet. */
  hold(parts: unknown): void;
  /** The mesh `sha256` names, decoded; the transfer `part` carries when the store has none. Undefined: neither. */
  get(sha256: string, part: { mesh?: unknown; physics?: unknown }): LoadedPart | undefined;
}

/** A request named placed meshes by sha256 that this kernel does not hold: `need`, their sha256. */
export class NeedParts extends Error {
  constructor(readonly need: string[]) {
    super(`the placed meshes ${need.join(", ")} were named by their sha256 and this kernel does not hold them`);
    this.name = "NeedParts";
  }
}

/** A store of placed meshes (`MeshStore`) of at most `maxBytes` of arrays. */
export function createMeshStore(maxBytes = 512 * 1024 * 1024): MeshStore {
  const held = new Map<string, { transfer?: BodyMeshTransfer; physics?: unknown; decoded?: LoadedPart; bytes: number }>();
  let bytes = 0;
  const bound = (keep: string) => {
    for (const [sha, h] of held) {
      if (bytes <= maxBytes) break;
      if (sha === keep) continue;
      held.delete(sha);
      bytes -= h.bytes;
    }
  };
  const put = (sha: string, entry: { transfer?: BodyMeshTransfer; physics?: unknown; decoded?: LoadedPart; bytes: number }) => {
    const was = held.get(sha);
    if (was) bytes -= was.bytes;
    held.delete(sha);
    held.set(sha, entry);
    bytes += entry.bytes;
    bound(sha);
  };
  const transferBytes = (m: BodyMeshTransfer) => m.positions.length + m.normals.length + m.indices.length;
  return {
    hold(parts) {
      if (!parts || typeof parts !== "object") return;
      for (const part of Object.values(parts as Record<string, unknown>)) {
        const p = part as { format?: unknown; sha256?: unknown; mesh?: BodyMeshTransfer; physics?: unknown } | null;
        if (p?.format !== "mesh" || typeof p.sha256 !== "string" || !p.mesh || held.get(p.sha256)) continue;
        put(p.sha256, { transfer: p.mesh, ...(p.physics ? { physics: p.physics } : {}), bytes: transferBytes(p.mesh) });
      }
    },
    get(sha, part) {
      const h = held.get(sha);
      if (h?.decoded) {
        held.delete(sha);
        held.set(sha, h);
        return h.decoded;
      }
      const transfer = h?.transfer ?? (part.mesh as BodyMeshTransfer | undefined);
      if (!transfer) return undefined;
      const physics = part.physics ?? h?.physics;
      const m = decodeMesh(transfer);
      const decoded: LoadedPart = { kind: "mesh", positions: m.positions, normals: m.normals, indices: m.indices, ...(physics ? { physics: physics as never } : {}) };
      put(sha, { decoded, bytes: m.positions.byteLength + m.normals.byteLength + m.indices.byteLength });
      return decoded;
    },
  };
}

/** The store of the callers that keep none of their own (the 3D service). */
const shared = createMeshStore();

/**
 * The hash of each placed file, by its key (the rebuild's `partDigests`): a file that names its sha256 is that hash, so
 * its text (the exocortex helmet's 79 MB) or its triangles are not hashed again on each call; any other part is hashed
 * whole.
 */
export function partDigests(parts: LinkedParts | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!parts || typeof parts !== "object") return out;
  for (const [key, v] of Object.entries(parts)) {
    const named = v && typeof (v as { sha256?: unknown }).sha256 === "string" ? (v as { sha256: string }).sha256 : null;
    out.set(key, named ? `${(v as { format?: string }).format}:${named}` : sha256Hex(keyText(v)));
  }
  return out;
}

export function loadedParts(parts: LinkedParts | undefined, meshes: MeshStore = shared): Map<string, LoadedPart> | undefined {
  if (parts === undefined) return undefined;
  if (!parts || typeof parts !== "object" || Array.isArray(parts)) throw new Error("parts is an object: each placed file under its key");
  const out = new Map<string, LoadedPart>();
  const need: string[] = [];
  for (const [key, part] of Object.entries(parts)) {
    if (part && typeof (part as { docText?: unknown }).docText === "string") out.set(key, { kind: "document", doc: deserializeDocument((part as { docText: string }).docText) });
    else if (part && typeof (part as { data?: unknown }).data === "string" && ["step", "iges"].includes((part as { format: string }).format)) {
      const { format, data, sha256 } = part as { format: "step" | "iges"; data: string; sha256?: unknown };
      // A file that names its sha256 is a source a kernel worker may have built already (`ui/model/sources.ts`).
      out.set(key, { kind: "solid", format, data, ...(typeof sha256 === "string" ? { key: sourceKey(format, sha256) } : {}) });
    }
    else if (part && (part as { format?: unknown }).format === "strands" && typeof (part as { data?: unknown }).data === "string") {
      // A rod's strands file: its OBJ's polylines, as the page reads them (ui/store/document.ts).
      try {
        out.set(key, { kind: "strands", strands: objPolylines((part as { data: string }).data) });
      } catch (e) {
        throw new Error(`parts["${key}"]: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    else if (part && (part as { format?: unknown }).format === "mesh" && typeof (part as { sha256?: unknown }).sha256 === "string") {
      // A placed mesh the page decoded (`loadedMeshParts`), decoded once per sha256; named by its sha256 alone when this
      // kernel was sent its bytes before.
      const { sha256 } = part as { sha256: string };
      let decoded: LoadedPart | undefined;
      try {
        decoded = meshes.get(sha256, part as { mesh?: unknown; physics?: unknown });
      } catch (e) {
        throw new Error(`parts["${key}"]: its mesh is not base64 of its arrays: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (decoded) out.set(key, decoded);
      else need.push(sha256);
    }
    else throw new Error(`parts["${key}"] is { docText } (a 3D document's graph), { format: "step" | "iges", data }, { format: "strands", data } (a rod's OBJ) or { format: "mesh", mesh, sha256 } (a placed mesh)`);
  }
  if (need.length) throw new NeedParts(need);
  return out;
}

/**
 * The document a request names, with its placed files resolved into it (`@commandagi/3d-core/linked-parts`), and the
 * placed files as the rebuild loads them: every operation (and `/eval`, and the page's `observe`) reads one and the same.
 */
export function linkedRequest(docText: string, parts?: LinkedParts, meshes?: MeshStore): { doc: ReturnType<typeof deserializeDocument>; linked?: Map<string, LoadedPart>; placed: PlacedDocuments; assemblies: PlacedAssembly[] } {
  const linked = loadedParts(parts, meshes);
  const sent: PlacedDocuments = {};
  for (const [key, part] of linked ?? []) if (part.kind === "document") sent[key] = part.doc;
  const { doc, extra, assemblies } = linkedDocument(deserializeDocument(docText), sent);
  for (const [key, d] of Object.entries(extra)) linked?.set(key, { kind: "document", doc: d });
  return { doc, linked, placed: { ...sent, ...extra }, assemblies };
}
