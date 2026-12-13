import { hasSheet } from "./schematic/sheet";
import { admitBoardContacts } from "./conductor-bindings";
// THE CIRCUIT DOCUMENT IN MEMORY, AND ITS KICAD BOUNDARY.
//
// A circuit document is an OP-GRAPH (see `./circuit`); on disk it is the pair of `./files`. The document
// carries NO KiCad text of its own making. `.kicad_sch` / `.kicad_pcb` / `.kicad_pro` are an IMPORT
// (`./kicad-import`) and an EXPORT (`./kicad-export`) — interop, not persistence.

import type { OpGraph } from "@commandagi/document/graph";
import {
  blankCircuit,
  buildCircuit,
  boardParams,
  circuitMeta,
  conductorSpecs,
  masksOf,
  readParts,
  readNets,
  readSources,
  stackOf,
  type EdaSourceParams,
  type NetSpec,
} from "./circuit";
import {
  LOOSE_ROLE,
  importKicad,
  looseKicadExtension,
  parseLooseKicadText,
  reimportSchematic,
  type EdaImportReport,
  type KicadSource,
  type LooseKicadExtension,
} from "./kicad-import";
import { exportKicadPcb, exportKicadPro, exportKicadSch } from "./kicad-export";

import { wiresInto, literals } from "@commandagi/document/graph";
/**
 * A circuit document IS its op-graph.
 *
 * The alias exists because "the document" is what callers mean, and because the day this stops being a
 * bare graph — if a circuit ever carries something that is genuinely not a node — the alias is the one
 * place that changes.
 */
export type EdaDocument = OpGraph;

// ── Opening a file ───────────────────────────────────────────────────────────────────────────────────

export type ReadLooseSibling = (name: string) => Promise<ArrayBuffer | null>;
export type LooseEdaExtension = LooseKicadExtension;

export { looseKicadExtension as looseEdaExtension, parseLooseKicadText as parseLooseEdaText };
export type { EdaImportReport, KicadSource };

/** Provenance of an import, kept as file meta in the graph so a linked source can be reconciled later. */
export interface EdaImportSource {
  schema: "commandagi.import-source/v1";
  id: string;
  provider: "kicad";
  locator: string;
  sourceFileName: string;
  mode: "snapshot" | "linked" | "pinned";
  refreshPolicy: "manual" | "on-open";
  contentHash?: string;
  revision?: string;
  members: { fileName: string; role: "schText" | "pcbText" | "proText"; contentHash?: string }[];
}

export interface EdaImportOptions {
  sourceId?: string;
  locator?: string;
  mode?: EdaImportSource["mode"];
  refreshPolicy?: EdaImportSource["refreshPolicy"];
  revision?: string;
}

export function edaProjectStem(fileName: string): string {
  return fileName.replace(/\.(?:kicad_sch|kicad_pcb|kicad_pro)$/i, "") || "Imported circuit";
}

async function sha256(value: string): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return undefined;
  const encoded = new TextEncoder().encode(value);
  const copy = new Uint8Array(encoded.byteLength);
  copy.set(encoded);
  const digest = await subtle.digest("SHA-256", copy.buffer);
  return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * IMPORT one loose KiCad project member, plus its same-stem companions, into a native circuit.
 *
 * Missing companions are valid; present-but-invalid companions fail explicitly, so a Save-As cannot
 * quietly bake corrupt or misnamed source text into the native document.
 */
export async function importLooseEdaBytes(
  bytes: Uint8Array | ArrayBuffer,
  fileName: string,
  readSibling?: ReadLooseSibling,
  options: EdaImportOptions = {},
): Promise<EdaDocument> {
  const primaryExt = looseKicadExtension(fileName);
  if (!primaryExt)
    throw new Error(
      `Unsupported EDA source “${fileName}”. Expected .kicad_sch, .kicad_pcb, or .kicad_pro.`,
    );
  const stem = edaProjectStem(fileName);
  const source: KicadSource = {};
  const primaryText = parseLooseKicadText(bytes, primaryExt, fileName);
  source[LOOSE_ROLE[primaryExt]] = primaryText;
  const members: EdaImportSource["members"] = [
    { fileName, role: LOOSE_ROLE[primaryExt], contentHash: await sha256(primaryText) },
  ];

  if (readSibling) {
    const companions = (Object.keys(LOOSE_ROLE) as LooseKicadExtension[]).filter(
      (ext) => ext !== primaryExt,
    );
    const loaded = await Promise.all(
      companions.map(async (ext) => {
        const name = `${stem}.${ext}`;
        const sibling = await readSibling(name);
        if (!sibling) return null;
        const text = parseLooseKicadText(sibling, ext, name);
        return [ext, name, text, await sha256(text)] as const;
      }),
    );
    for (const pair of loaded) {
      if (!pair) continue;
      source[LOOSE_ROLE[pair[0]]] = pair[2];
      members.push({ fileName: pair[1], role: LOOSE_ROLE[pair[0]], contentHash: pair[3] });
    }
  }
  members.sort((a, b) => a.fileName.localeCompare(b.fileName));
  const combinedHash = await sha256(
    members.map((m) => `${m.role}\u0000${m.fileName}\u0000${m.contentHash ?? ""}`).join("\u0000"),
  );

  const provenance: EdaImportSource = {
    schema: "commandagi.import-source/v1",
    id: options.sourceId ?? `kicad:${fileName}`,
    provider: "kicad",
    locator: options.locator ?? `file:${fileName}`,
    sourceFileName: fileName,
    mode: options.mode ?? "snapshot",
    refreshPolicy: options.refreshPolicy ?? "manual",
    ...(combinedHash ? { contentHash: combinedHash } : {}),
    ...(options.revision ? { revision: options.revision } : {}),
    members,
  };

  const { graph: freshlyImported } = importKicad(source, { id: options.sourceId ?? stem, name: stem });
  // ADMIT DECLARED CONTACTS at the KiCad boundary: a person opening a KiCad board. `importKicad` itself
  // stays pure ("PURE: text in, graph + report out"). See `admitBoardContacts`'s own comment
  // (`conductor-bindings.ts`) for the argument that this coincidence test is honest here.
  const graph = source.pcbText ? admitBoardContacts(freshlyImported) : freshlyImported;
  return { ...graph, meta: { ...(graph.meta ?? {}), imports: [provenance] } };
}

// ── The KiCad exports, and the attached schematic drawing the KiCad schematic view edits ──────────────

/** The document's board as `.kicad_pcb` text, or null when it has no board. Throws on an unplaced part. */
export function boardText(graph: EdaDocument): string | null {
  return exportKicadPcb(graph);
}

/** The attached schematic drawing, or null. Never synthesized — see `./kicad-export`. */
export function schematicText(graph: EdaDocument): string | null {
  return exportKicadSch(graph);
}

/** The attached `.kicad_pro`, or null. */
export function projectText(graph: EdaDocument): string | null {
  return exportKicadPro(graph);
}

/**
 * Replace the ATTACHED schematic drawing and re-import its connectivity.
 *
 * Editing the schematic is editing a drawing, and a drawing's connectivity is what it is — so a save from
 * the schematic view is KiCad's "update from schematic", applied at once and named as such. This is the
 * one direction that has an inverse; the graph → drawing direction does not exist and is not faked.
 */
export function withSchematicText(graph: EdaDocument, schText: string): EdaDocument {
  const hasSchematic = readSources(graph).some((s) => s.params.role === "schematic");
  const withSource = hasSchematic
    ? graph
    : withSources(graph, [
        ...readSources(graph).map((s) => s.params),
        { name: "schematic.kicad_sch", role: "schematic", mime: "text/plain", text: schText },
      ]);
  return reimportSchematic(withSource, schText);
}

/** Rebuild the document with a different set of attached sources, leaving the circuit itself alone. */
export function withSources(graph: EdaDocument, sources: EdaSourceParams[]): EdaDocument {
  if (hasSheet(graph)) {
    const nodes = {...graph.nodes};
    for (const source of readSources(graph)) delete nodes[source.node.id];
    for (const [i,source] of sources.entries()) {
      let id = `source_${i}`;
      while (nodes[id]) id += '_';
      nodes[id] = {id,type:'eda.source',label:source.name,inputs:{...source}};
    }
    return {...graph,nodes};
  }

  const meta = circuitMeta(graph);
  const partNodeIds = new Map<string, string>();
  for (const part of readParts(graph)) partNodeIds.set(part.node.id, part.params.ref);
  // Copper is carried across the rebuild whole — an attachment says nothing about routing, and a
  // rebuild that forgot it would unroute the board while reporting that it stored a file.
  const { conductors, conductorIds, copperByNet } = conductorSpecs(graph);
  const nets: NetSpec[] = readNets(graph).map((net) => ({
    name: net.name,
    ...(net.params.code !== undefined ? { code: net.params.code } : {}),
    ...(copperByNet.has(net.name) ? { copper: copperByNet.get(net.name)! } : {}),
    contacts: wiresInto(net.node, "pins").flatMap((b) => {
      const ref = partNodeIds.get(b.node);
      return ref ? [{ ref, pin: b.port }] : [];
    }),
  }));
  return buildCircuit({
    id: graph.id.replace(/^eda:/, ""),
    ...(meta.name ? { name: meta.name } : {}),
    rung: meta.rung,
    parts: readParts(graph).map((p) => p.params),
    nets,
    conductors,
    conductorIds,
    board: boardParams(graph),
    stack: stackOf(graph),
    masks: masksOf(graph),
    sources,
    meta: { ...(graph.meta ?? {}) },
  });
}

/** The report of what the last import could not carry natively, or null when the document was authored here. */
export function importReport(graph: EdaDocument): EdaImportReport | null {
  const report = (graph.meta as { import?: EdaImportReport } | undefined)?.import;
  return report ?? null;
}

/** A new, empty circuit document. */
export { blankCircuit };
