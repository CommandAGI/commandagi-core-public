/**
 * A CIRCUIT WRITTEN AS CODE — the files a circuit in memory is, as the circuit editor writes them: the schematic
 * (`<stem>.sch.tsx`), the board (`<stem>.pcb.tsx`) when it has one, and the KiCad libraries beside them that its parts
 * name by ref (`<stem>.kicad_sym`, `<stem>.pretty/<footprint>.kicad_mod`). docs/formats.md § circuits.
 *
 * A KiCad import is saved this way, and so is the one-time conversion to code
 * (the one-time conversion to code, 2026-10, docs/migration.md). There is no second generator: each file is the first edit of an empty file
 * (`writeBackSheet`, `writeBackCode`), and the files are run again and compared with the circuit by meaning
 * (`sheetMeaning`, `boardMeaningKey`). A circuit the files do not say exactly is refused, with the reason; nothing is written then.
 *
 *   - A part placed from a library holds that library's copy of its symbol. Its symbols are written once into the
 *     circuit's own library, `<stem>.kicad_sym`: from the KiCad drawing it was imported with (its `lib_symbols`,
 *     verbatim) when it has one, else from the parts' pins (`writeSymbolLibrary`).
 *   - A part's footprint is written once per footprint identity into `<stem>.pretty/` (`exportKicadMod`,
 *     `footprintIdentity`); the board names it by its ref there. A second variant of one footprint (other pads or
 *     artwork) is written beside as `<name> 2.kicad_mod`, and its parts' `library` names that file.
 *   - A KiCad file the circuit carries (an imported drawing, a project) is named by its path: the file it came from
 *     (`attachments`), else `<stem>.<ext>` written beside.
 *
 * PURE apart from the `read` and `run` it is given.
 */

import type { OpGraph } from "@commandagi/document/graph";
import { attributeText } from "@commandagi/document/code/jsx-source";
import { child, childrenOf, head, isList, node, parse, serialize, strOf, str, type SList } from "../lib/core/sexpr";
import { readParts, readSources, type EdaPartParams } from "./circuit";
import { boardFormsOf, circuitHasBoard } from "./files";
import { boardMeaningKey, circuitHalf, footprintFile, footprintIdentity } from "./board-code";
import { openCodeDocument, writeBackCode, type CodeDeps } from "./code-document";
import { exportKicadMod } from "./kicad-export";
import { normalizeBoardArtwork } from "./board-graphics";
import { emptySheet, sheetMeaning, writeBackSheet } from "./schematic/code-source";
import { writeSymbolLibrary } from "./schematic/library-authoring";

export interface CircuitFiles {
  /** Each file to write, by its path relative to the circuit's folder (`<stem>.sch.tsx` first). */
  files: { path: string; text: string }[];
}
export type CircuitCodeResult = ({ kind: "ok" } & CircuitFiles) | { kind: "refused"; reason: string };

export interface CircuitCodeOptions {
  /** A file the circuit carries, by its attachment's name → the path of the file in the drive it came from. */
  attachments?: ReadonlyMap<string, string>;
}

const isLibrarySymbol = (p: EdaPartParams) => !!p.symbol && !/^Ideal:/.test(p.symbol) && p.pins.some((x) => x.sym);
const bare = (ref: string) => ref.slice(ref.indexOf(":") + 1);

/**
 * The symbols an attached KiCad drawing holds (`lib_symbols`), as a `.kicad_sym` with these names (each without its
 * library's nickname, as a library file names them), or null when the drawing does not hold them all.
 */
function librarySymbolsFrom(schematic: string, symbols: readonly string[]): string | null {
  let root: SList;
  try {
    root = parse(schematic);
  } catch {
    return null;
  }
  const lib = child(root, "lib_symbols");
  if (!lib) return null;
  const by = new Map(childrenOf(lib, "symbol").map((s) => [strOf(s.items[1]), s]));
  const out: SList[] = [];
  const names = new Set<string>();
  for (const ref of [...new Set(symbols)].sort()) {
    const s = by.get(ref);
    if (!s) return null;
    const name = bare(ref);
    if (names.has(name)) throw new Error(`two symbols are called ${name} (${symbols.filter((x) => bare(x) === name).join(", ")}); one library cannot hold both`);
    names.add(name);
    const copy = structuredClone(s);
    copy.items[1] = str(name);
    // A derived symbol names its parent in the same library.
    for (const item of copy.items) if (isList(item) && head(item) === "extends" && item.items[1]) item.items[1] = str(bare(strOf(item.items[1])));
    out.push(copy);
  }
  return serialize(node("kicad_symbol_lib", node("version", { kind: "atom", v: "20231120", q: false }), node("generator", str("commandagi")), ...out));
}

/** The circuit's files as code, run again and compared with it; or why they cannot say it. */
export async function circuitToCode(graph: OpGraph, stem: string, deps: CodeDeps, opts: CircuitCodeOptions = {}): Promise<CircuitCodeResult> {
  try {
    return { kind: "ok", ...(await write(graph, stem, deps, opts)) };
  } catch (e) {
    return { kind: "refused", reason: e instanceof Error ? e.message : String(e) };
  }
}

async function write(original: OpGraph, stem: string, deps: CodeDeps, opts: CircuitCodeOptions): Promise<CircuitFiles> {
  // The board's drawings as the editor holds them: KiCad drawing forms a builder carries become the board's artwork.
  const graph: OpGraph = normalizeBoardArtwork({ ...original, nodes: structuredClone(original.nodes) });
  const files: { path: string; text: string }[] = [];
  /** A file written beside: created, or one already there with this text. */
  const beside = async (path: string, text: string) => {
    const there = await deps.read(path);
    if (there != null && there !== text) throw new Error(`${path} would be written, and another file of that name is there`);
    files.push({ path, text });
  };

  // ── files the circuit carries ──
  for (const source of readSources(graph)) {
    const named = opts.attachments?.get(source.params.name);
    const ext = /\.([A-Za-z0-9_]+)$/.exec(source.params.name)?.[1] ?? "txt";
    let file = named;
    // An attachment names the file the drawing came from, and only while that file still holds that drawing. A
    // drawing edited here (a supplier offer set in the KiCad sheet, a symbol moved) is the circuit's own copy: it is
    // written beside under the first name no other file holds, and the file it came from is left as it is.
    if (!named) file = source.params.role === "library" ? source.params.name : `${stem}.${ext}`;
    else if ((await deps.read(named)) !== source.params.text)
      for (let n = 1; file === named; n++) {
        const name = n === 1 ? `${stem}.${ext}` : `${stem} ${n}.${ext}`;
        const there = await deps.read(name);
        if (there == null || there === source.params.text) file = name;
      }
    await beside(file!, source.params.text);
    graph.nodes[source.node.id] = { ...source.node, inputs: { ...source.node.inputs, file: file! } };
  }

  // ── the circuit's own symbol library ──
  const local = readParts(graph).filter((p) => !p.params.library && isLibrarySymbol(p.params));
  if (local.length) {
    const name = `${stem}.kicad_sym`;
    const drawing = readSources(graph).find((s) => s.params.role === "schematic")?.params.text;
    const lib = (drawing && librarySymbolsFrom(drawing, local.map((p) => p.params.symbol!))) ?? writeSymbolLibrary(local.map((p) => p.params));
    await beside(name, lib);
    for (const part of local) graph.nodes[part.node.id] = { ...part.node, inputs: { ...part.node.inputs, library: name } };
  }

  // ── the circuit's own footprint library ──
  // One file per footprint identity (`footprintIdentity`). A board that carries a second variant of one library
  // footprint (KiCad keeps each footprint's own copy, edited on the board or placed from another version of its library)
  // keeps it under its own name, `<name> 2.kicad_mod`, the next number no other file of the library holds; the part
  // still names the footprint it is (`interf_u:DIP-20_W7.62mm`), and its `library` names that file.
  const board = circuitHasBoard(graph);
  if (board) {
    const pretty = `${stem}.pretty`;
    // A footprint named and not on the board (its pads are not here, it has no place) is named, not written into a
    // library. A placed footprint with no pads (a logo) is on the board.
    const onBoard = readParts(graph).filter(({ params: p }) => p.footprint && !p.footprintLibrary && !p.footprint.startsWith("Authored:") && (p.pins.some((x) => x.pad) || p.placement));
    const taken = new Set(onBoard.map((part) => footprintFile(pretty, part.params.footprint!)));
    const variants = new Map<string, { key: string; file: string }[]>();
    for (const part of onBoard) {
      const p = part.params;
      const named = footprintFile(pretty, p.footprint!);
      const identity = footprintIdentity(part);
      const key = `${identity.pads}\n${identity.body}`;
      const known = variants.get(named) ?? [];
      let file = known.find((v) => v.key === key)?.file;
      if (!file) {
        file = named;
        for (let n = 2; known.length && (file === named || taken.has(file)); n++) file = named.replace(/\.kicad_mod$/, ` ${n}.kicad_mod`);
        taken.add(file);
        known.push({ key, file });
        variants.set(named, known);
        // The library holds what the footprint gave, never the part's own fields (its maker and MPN are the schematic's).
        await beside(file, exportKicadMod({ ...p, foreign: boardFormsOf(part.node) }));
      }
      graph.nodes[part.node.id] = { ...part.node, inputs: { ...part.node.inputs, footprintLibrary: file === named ? pretty : file } };
    }
  }

  // Each file the circuit is, read back from what is written (else from the drive).
  const written = (): CodeDeps => ({ ...deps, read: async (p) => files.find((f) => f.path === p)?.text ?? deps.read(p) });

  // ── the schematic ──
  const schName = `${stem}.sch.tsx`;
  const sheet = writeBackSheet("", emptySheet(stem), circuitHalf(graph), stem, "tsx");
  if (sheet.kind === "refused") throw new Error(sheet.reason);
  files.unshift({ path: schName, text: sheet.text });
  const sch = await openCodeDocument(schName, sheet.text, written());
  const differs = (a: string, b: string) => {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i === a.length && i === b.length ? null : `…${a.slice(Math.max(0, i - 40), i + 60)}… where the circuit says …${b.slice(Math.max(0, i - 40), i + 60)}…`;
  };
  // What the circuit's own files say (a code part's file says what it declares; it is not written here).
  const meaning = (g: OpGraph, board: boolean) => `${sheetMeaning(circuitHalf(g))}${board ? `\n${boardMeaningKey(g)}` : ""}`;
  const sheetDiff = differs(meaning(sch.graph, false), meaning(graph, false));
  if (sheetDiff) throw new Error(`the written ${schName} declares another schematic than the circuit: ${sheetDiff}`);
  if (!board) return { files };

  // ── the board ──
  const pcbName = `${stem}.pcb.tsx`;
  const empty = await openCodeDocument(pcbName, "", written());
  const r = writeBackCode(empty, graph);
  if (r.kind === "refused") throw new Error(r.reason);
  if (r.writes.some((w) => w.path !== pcbName)) throw new Error("writing the board would also change its schematic's code");
  const text = r.writes[0]?.text ?? "";
  files.splice(1, 0, { path: pcbName, text });
  const again = await openCodeDocument(pcbName, text, written());
  const boardDiff = differs(meaning(again.graph, true), meaning(graph, true));
  if (boardDiff) throw new Error(`the written ${pcbName} declares another circuit than the one it was written from: ${boardDiff}`);
  return { files };
}

/** A new circuit: its schematic in code, with nothing in it yet (each edit in the editor is written into it). */
export function blankSchematicCode(name: string): string {
  return [
    `// ${name}: a schematic in code. The circuit editor writes each edit to this file; edit it here as well.`,
    "export default () => (",
    `  <group ${attributeText("name", name)}>`,
    "  </group>",
    ");",
    "",
  ].join("\n");
}
