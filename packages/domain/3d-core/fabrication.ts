// Fabrication OUTPUT links — a commandagi extension to the 3D document (NOT part of the verbatim
// cad-x model). Pure + server-safe.
//
// The 3D assembly is the COORDINATING source of truth for making a part real: a document (optionally a
// specific part/body within it) carries typed links to the downstream files that *fabricate* it — a
// sliced `.gcode`, a `.cam.tsx` machining setup, an exported mesh. Slicing / CAM therefore live in their own
// files & tools (a server-side slicer, external CAM), while 3D stays the origin — you never duplicate
// the geometry into the manufacturing tool; you link the output back onto the part. These links resolve
// through the general References system (role "fabrication"), so opening a 3D document pulls its outputs
// into the ProjectBundle. See docs/architecture/platform/EDITORS.md (References) + deployments/workloads/kernels/slicer.

import type { FileRef } from "@commandagi/document/references";
import type { NodeType } from "@commandagi/node-kinds";

/** What a linked fabrication output IS. */
export type FabricationKind = "gcode" | "cam" | "mesh" | "other";

/** How the output was produced. `slicer` = additive (FDM); `cam` = subtractive/cutting (mill/drill/laser). */
export type FabricationSource = "slicer" | "cam" | "export" | "manual";

/** A link from a 3D document (optionally one part/body) to a fabrication output file it produced. */
export interface FabricationLink {
  /** Stable id for this link (React keys, remove/update). */
  id: string;
  /** Host file id of the output (`.gcode` / `.cam.tsx` / `.stl` / …), when the host has ids. */
  fileId: string;
  /** The output's path relative to this document's folder — what the reference resolves by. */
  path?: string;
  /** Cached file name — shown while the reference is unresolved / the file is elsewhere. */
  fileName?: string;
  /** Which kind of output this is (drives the icon + the resolved FileRef kind). */
  kind: FabricationKind;
  /**
   * The part this output is for: an {@link import("./types").ExternalPartRef} feature id (assembly doc)
   * or a rebuild body id (single-part doc). Omitted = the whole document / its single body.
   */
  partId?: string;
  /** Human label of the machine/printer this targets (e.g. "Prusa MK4"). */
  machine?: string;
  /** Material/filament (e.g. "PLA"). */
  material?: string;
  /** Named slice/CAM profile the output was produced with (e.g. "0.2mm draft"). */
  profile?: string;
  /** The fabrication OPERATION that produced it — "print" (FDM), "drill", "mill", "laser", … (open
   *  vocabulary). Drives the panel's grouping/icon; informational. */
  operation?: string;
  /** Provenance. */
  source?: FabricationSource;
  /** Epoch ms when produced/linked (stamped by the caller — the pure model never reads a clock). */
  createdAt?: number;
}

/** A 3D-document-like value carrying optional fabrication links (kept structural so both the full
 *  `ThreeDDocument` and lightweight callers satisfy it). */
export interface WithFabrication {
  fabrication?: FabricationLink[];
}

export function fabricationLinks(doc: WithFabrication): FabricationLink[] {
  return doc.fabrication ?? [];
}

/** Fabrication links for one part (its `partId`), plus the document-wide ones (no `partId`). */
export function fabricationLinksForPart(doc: WithFabrication, partId?: string): FabricationLink[] {
  return fabricationLinks(doc).filter((l) => l.partId === partId);
}

/** Upsert a link (replaces one with the same id). Immutable. */
export function addFabricationLink<D extends WithFabrication>(doc: D, link: FabricationLink): D {
  const rest = (doc.fabrication ?? []).filter((l) => l.id !== link.id);
  return { ...doc, fabrication: [...rest, link] };
}

export function removeFabricationLink<D extends WithFabrication>(doc: D, id: string): D {
  return { ...doc, fabrication: (doc.fabrication ?? []).filter((l) => l.id !== id) };
}

// Known output kinds → the NodeType we expect (for validation / viewer routing). `cam`/`other` stay
// undefined — a machining setup opens in the 3D app's CAM mode, not as a fabrication output's viewer.
const KIND_TO_FILEKIND: Record<FabricationKind, NodeType | undefined> = {
  gcode: "gcode",
  mesh: "model",
  cam: undefined,
  other: undefined,
};

/** Typed FileRefs for a document's fabrication outputs (role "fabrication") — fed to the References
 *  engine so a 3D document's produced files resolve into its ProjectBundle. */
export function fabricationRefs(doc: WithFabrication): FileRef[] {
  return fabricationLinks(doc).map((l) => ({
    role: "fabrication",
    locator: l.path
      ? ({ by: "relative", path: l.path } as const)
      : ({ by: "name", name: l.fileName ?? "" } as const),
    kind: KIND_TO_FILEKIND[l.kind],
    optional: true, // a moved/deleted output shouldn't block opening the part — surfaced as unresolved
  }));
}
