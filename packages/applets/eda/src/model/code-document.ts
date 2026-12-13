/**
 * A CIRCUIT, as the circuit editor opens it: a schematic in code (`<name>.sch.tsx`, `.sch.py` or `.sch.rs`), or a board
 * in code (`<name>.pcb.tsx`) joined onto the schematic it names. docs/formats.md § circuits.
 *
 * `openCodeDocument` reads and runs the files and gives the circuit the editor shows; `writeBackCode` turns an edit
 * of that circuit into the new text of each file it changed (the board's facts into the board file, the schematic's
 * into the schematic file, an attached KiCad file's text into that file), or the reason it cannot.
 *
 * A schematic in code may hold code parts (`<code source inputs>`): each runs (`expandCircuitCode`) and what it
 * declares is merged in under its id. Its file is one of the document's files, and an edit to what it declares is
 * written into it (`writeDeclared`). A library part names its `.kicad_sym` by path; the library is read and the part
 * takes its pins, units and body from it (`resolveLibrarySymbols`).
 *
 * PURE apart from the `read` and `run` it is given.
 */

import { CODE_OP, canonical, codeSource, collapseCode, isCodeDerived, resolveCodePath, type CodeRun, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import type { CodeSessionOptions } from "@commandagi/document/code/session";
import { sourceLanguage } from "@commandagi/document/code/source";
import { createCodeRun } from "@commandagi/document/code";
import { isCircuitOfCalls, writeBackCircuitCalls } from "./circuit-calls";
import { declaredGraph, expandCircuitCode, writeDeclared } from "./code-parts";
import { librariesNamed, readSymbolLibrary, resolveLibrarySymbols } from "./schematic/library-authoring";
import { circuitHasBoard } from "./files";

/** A ref that is an address (`cloud://…`): a file on another drive, never a path from the circuit. */
const isAddressRef = (ref: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(ref);
import { BOARD_SOURCE, adoptBoardIds, boardMeaning, boardMeaningKey, boardSchematicRef, circuitHalf, emptyBoard, footprintFilesNamed, joinBoardCode, writeBackBoard } from "./board-code";
import { resolveIdealSymbols } from "./schematic/authoring";
import { SOURCE_NODE_TYPE, readSources } from "./circuit";
import { adoptIds, emptySheet, sheetMeaning, writeBackSheet } from "./schematic/code-source";

export type CodeKind = "sch" | "pcb";
const KINDS: [RegExp, CodeKind][] = [
  [/\.sch\.(tsx|jsx|py|rs)$/i, "sch"],
  [/\.pcb\.(tsx|jsx|py|rs)$/i, "pcb"],
];
/** The languages a circuit's halves are written in, in the order a partner beside a file is looked for. */
const EXTENSIONS = ["tsx", "jsx", "py", "rs"] as const;
/**
 * The schematic a board's text names, when it is a plain string, by the board's language. Only the board takes
 * `schematic`, so in Python and Rust the attribute names it.
 */
const SCHEMATIC_REF: Record<"tsx" | "jsx" | "py" | "rs", RegExp> = {
  tsx: /<board\b[^>]*?\bschematic=(["'])([^"'\n]*)\1/,
  jsx: /<board\b[^>]*?\bschematic=(["'])([^"'\n]*)\1/,
  py: /\bschematic\s*=\s*(["'])([^"'\n]*)\1/,
  rs: /\.schematic\(\s*(")([^"\n]*)"/,
};

/** Whether a file is a circuit in code, and which half. */
export function codeKindOf(fileName: string): CodeKind | null {
  return KINDS.find(([re]) => re.test(fileName))?.[1] ?? null;
}
/** `Divider.pcb.tsx` → `Divider`. */
export function codeStem(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  return base.replace(/\.(sch|pcb)\.(tsx|jsx|py|rs)$/i, "") || "Circuit";
}

/** One file of the document: its path relative to the opened file's folder, and its text as it ran. */
export interface CodeFile {
  path: string;
  text: string;
  /** A code part's file: the code node that runs it, and its `source` as that node names it. */
  part?: { code: string; source: string };
  /** A file the circuit carries (an attachment, by its name): its text is the attachment's. */
  attachment?: string;
}
export interface CircuitCode {
  kind: CodeKind;
  /** The opened file first; for a board, then its schematic; then the files of the schematic's code parts. */
  files: CodeFile[];
  /** The circuit the files declare (each declared node's `meta.source` is a span of its file's text). */
  graph: OpGraph;
  /** A board: where its file's elements are (a Python or Rust run's map), apart from the schematic's. */
  boardMap?: unknown;
}
export interface CodeDeps {
  /** A file's text by a path relative to the opened file's folder, or null when there is none. */
  read(path: string): Promise<string | null>;
  /** Run a code file in the sandbox (a code part with its inputs). */
  run(path: string, text: string, inputs?: Record<string, unknown>): Promise<OpGraph>;
  /** How code parts run, by a path relative to the opened file's folder (the editor's cached sandbox); else `run`. */
  code?: CodeRun;
}

const isCode = (path: string) => sourceLanguage(path) !== null;
const languageOf = (path: string) => sourceLanguage(path) ?? "tsx";

/** Run a schematic file: the schematic's circuit, and the files it names (its code parts', its attachments'). */
async function schematicGraph(path: string, text: string, deps: CodeDeps): Promise<{ graph: OpGraph; parts: CodeFile[] }> {
  if (!isCode(path)) throw new Error(`${path} is not a schematic (a .sch.tsx, .sch.jsx, .sch.py or .sch.rs)`);
  if (!text.trim()) return { graph: emptySheet(codeStem(path)), parts: [] };
  let graph = await deps.run(path, text);
  // A code part names its file, and a library part its library, relative to the schematic.
  // A ref that is an address (a library in a folder on another drive) is read where it is.
  const beside = (p: string) => (isAddressRef(p) ? p : resolveCodePath(path, p));
  const parts: CodeFile[] = [];
  if (Object.values(graph.nodes).some((n) => n.type === CODE_OP)) {
    const run = deps.code ?? codeRunOf(deps);
    const expanded = await expandCircuitCode(graph, (source, inputs) => run(beside(source), inputs));
    const failed = Object.entries(expanded.errors);
    if (failed.length) throw new Error(failed.map(([code, e]) => `the code part ${code}: ${e}`).join("; "));
    graph = expanded.doc;
    for (const node of Object.values(graph.nodes)) {
      const source = node.type === CODE_OP && !isCodeDerived(node) ? codeSource(node) : undefined;
      if (!source) continue;
      const t = await deps.read(beside(source));
      if (t != null) parts.push({ path: beside(source), text: t, part: { code: node.id, source } });
    }
  }
  // A file the circuit carries is read from its path; an edit to its text is written there.
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== SOURCE_NODE_TYPE || typeof node.inputs.file !== "string" || isCodeDerived(node)) continue;
    const file = beside(node.inputs.file);
    const t = await deps.read(file);
    if (t == null) throw new Error(`the attached ${String(node.inputs.name)} is read from ${node.inputs.file}, which cannot be read`);
    graph = { ...graph, nodes: { ...graph.nodes, [node.id]: { ...node, inputs: { ...node.inputs, text: t } } } };
    parts.push({ path: file, text: t, attachment: String(node.inputs.name) });
  }
  const libraries = new Map<string, ReturnType<typeof readSymbolLibrary>>();
  for (const library of librariesNamed(graph)) {
    const t = await deps.read(beside(library));
    if (t == null) throw new Error(`the library ${library} cannot be read`);
    try {
      libraries.set(library, readSymbolLibrary(t));
    } catch (e) {
      throw new Error(`the library ${library}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { graph: resolveSpice(resolveLibrarySymbols(resolveIdealSymbols(graph), libraries)), parts };
}

/**
 * A part's SPICE bindings as the code says them (`spice`, each formal by pin number) → `spiceInstances` (each formal
 * by the part's pin id), once its pins are known. A number the part does not have, or has twice, is an error naming it.
 */
function resolveSpice(graph: OpGraph): OpGraph {
  let nodes: OpGraph["nodes"] | null = null;
  for (const node of Object.values(graph.nodes)) {
    const spice = node.inputs.spice as { id: string; model: string; terminals: Record<string, string> }[] | undefined;
    if (!spice) continue;
    const pins = (node.inputs.pins ?? []) as { id: string; number: string }[];
    const ref = String(node.inputs.ref ?? node.id);
    const instances = spice.map((b) => ({
      ...b,
      terminals: Object.fromEntries(
        Object.entries(b.terminals).map(([formal, number]) => {
          const found = pins.filter((p) => p.number === number);
          if (found.length !== 1) throw new Error(`${ref}: its SPICE package ${b.id} binds ${formal} to pin ${number}, which it has ${found.length ? "twice" : "not"}`);
          return [formal, found[0]!.id];
        }),
      ),
    }));
    const { spice: _s, ...inputs } = node.inputs;
    (nodes ??= { ...graph.nodes })[node.id] = { ...node, inputs: { ...inputs, spiceInstances: instances } };
  }
  return nodes ? { ...graph, nodes } : graph;
}

/** Code parts run with `deps.run`, by a path relative to the opened file's folder. */
function codeRunOf(deps: CodeDeps): CodeRun {
  return createCodeRun({ read: deps.read, execute: async ({ path, source, inputs }) => ({ graph: await deps.run(path, source, inputs), params: {}, logs: [] }) });
}

/**
 * Open a circuit in code. `text` is the opened file's text. A board reads the schematic it names; an empty board
 * names none yet and takes the schematic of its own name beside it. A schematic opens with the board of its name
 * beside it when that board names it (the circuit is the two files): the board's file comes first then.
 */
export async function openCodeDocument(fileName: string, text: string, deps: CodeDeps): Promise<CircuitCode> {
  const kind = codeKindOf(fileName);
  if (!kind) throw new Error(`${fileName} is not a circuit in code`);
  if (kind === "sch") {
    const board = await boardOf(fileName, deps);
    if (board) return evaluateBoard(board.path, board.text, { path: baseName(fileName), text }, deps, fileName);
    const sheet = await schematicGraph(fileName, text, deps);
    return { kind, files: [{ path: fileName, text }, ...sheet.parts], graph: sheet.graph };
  }
  return evaluateBoard(fileName, text, null, deps);
}

const baseName = (path: string) => path.split("/").pop() ?? path;
const folderOf = (path: string) => path.slice(0, path.length - baseName(path).length);

/** The board of a schematic's name beside it (`<stem>.pcb.<language>`), when it names that schematic; else null. */
async function boardOf(schematic: string, deps: CodeDeps): Promise<CodeFile | null> {
  const stem = codeStem(schematic);
  for (const ext of EXTENSIONS) {
    const path = `${folderOf(schematic)}${stem}.pcb.${ext}`;
    const text = await deps.read(path);
    if (text == null) continue;
    // An empty board names no schematic yet: it takes the one of its name (this one).
    if (!text.trim()) return { path, text };
    const ref = SCHEMATIC_REF[ext].exec(text)?.[2];
    if (ref === baseName(schematic)) return { path, text };
  }
  return null;
}

/**
 * The board file run and joined onto its schematic. `schematic` is the schematic's source when it is in hand (its path
 * relative to the board's folder); `opened`, the schematic's path as it was opened, when the circuit was opened there.
 */
async function evaluateBoard(fileName: string, text: string, schematic: CodeFile | null, deps: CodeDeps, opened?: string): Promise<CircuitCode> {
  const stem = codeStem(fileName);
  const base = fileName.split("/").pop() ?? fileName;
  const declared = text.trim() ? await deps.run(fileName, text) : null;
  let ref = declared ? boardSchematicRef(declared) : null;
  if (declared && !ref) throw new Error(`${base} declares no <board schematic="…">`);
  let partner = schematic && (!ref || schematic.path === ref) ? schematic : null;
  if (!partner && ref) {
    const t = await deps.read(ref);
    if (t == null) throw new Error(`${base} names its schematic ${ref}, which cannot be read`);
    partner = { path: ref, text: t };
  }
  if (!partner)
    for (const ext of EXTENSIONS) {
      const t = await deps.read(`${stem}.sch.${ext}`);
      if (t != null) {
        partner = { path: `${stem}.sch.${ext}`, text: t };
        break;
      }
    }
  if (!partner) throw new Error(`${base} names no schematic yet, and there is no ${stem}.sch.tsx, .sch.jsx, .sch.py or .sch.rs beside it`);
  ref ??= partner.path;
  // Opened at the schematic: its path as it was opened is the one its code parts and libraries are beside.
  const sheet = await schematicGraph(opened ?? partner.path, partner.text, deps);
  const board = declared ?? emptyBoard(stem, ref);
  // A library footprint's pads are read from its `.kicad_mod`, by its path from the board file. All at once: one by one,
  // a board of 25 footprints waited 25 round trips (4 s at 150 ms) before a page drew it.
  const footprints = new Map<string, string>();
  const files = [...footprintFilesNamed(board)];
  const texts = await Promise.all(files.map((file) => deps.read(isAddressRef(file) ? file : resolveCodePath(fileName, file))));
  files.forEach((file, i) => {
    if (texts[i] != null) footprints.set(file, texts[i]!);
  });
  return {
    kind: "pcb",
    files: [{ path: fileName, text }, { path: partner.path, text: partner.text }, ...sheet.parts],
    graph: joinBoardCode(sheet.graph, board, partner.path, footprints),
    // The joined graph keeps the schematic's meta; the board file's own map is kept here.
    boardMap: board.meta?.sourceMap,
  };
}

/**
 * The file a declared node of the circuit is in, by its path from the opened file's folder: a code part's file for
 * a node it declares, else the schematic (a node's `meta.source` is a span of that file). A check names it beside
 * the element's line (`model/schematic/erc.ts`).
 */
export function sourceFileOf(doc: CircuitCode): (node: GraphNode) => string | undefined {
  const schematic = doc.files.find((f) => !f.part && !f.attachment && codeKindOf(f.path) === "sch");
  return (node) => {
    if (!isCodeDerived(node)) return schematic?.path;
    const code = String(node.meta?.code ?? "").split("/")[0];
    return doc.files.find((f) => f.part?.code === code)?.path;
  };
}

/** Run the document again from texts in hand (after a write-back): no file is read. */
export async function evaluateCodeDocument(doc: CircuitCode, deps: CodeDeps): Promise<CircuitCode> {
  // A code part's text is read where it runs: the texts in hand are what was written.
  const inHand = new Map(doc.files.map((f) => [f.path, f.text]));
  const known: CodeDeps = { ...deps, read: async (p) => inHand.get(p) ?? deps.read(p) };
  const own = doc.files[0]!, partner = doc.files.find((f, i) => i > 0 && !f.part && !f.attachment);
  if (doc.kind === "sch") return openCodeDocument(own.path, own.text, known);
  return evaluateBoard(own.path, own.text, partner ?? null, known);
}

export type CodeWrites = { kind: "ok"; writes: CodeFile[] } | { kind: "refused"; reason: string; source: string };

/** The files an edit `next` of the document changes, with their new text; or why one of them cannot say it. */
export function writeBackCode(doc: CircuitCode, next: OpGraph): CodeWrites {
  // A file the circuit comes to carry (Board setup's KiCad project) is a file beside the schematic, `<stem>.<ext>`.
  const schematic = doc.files.find((f) => codeKindOf(f.path) === "sch") ?? doc.files[0]!;
  const added: CodeFile[] = [];
  let nodes: OpGraph["nodes"] | null = null;
  for (const s of readSources(next)) {
    if (s.params.file) continue;
    const ext = /\.([A-Za-z0-9_]+)$/.exec(s.params.name)?.[1] ?? "txt";
    const file = `${codeStem(schematic.path)}.${ext}`;
    (nodes ??= { ...next.nodes })[s.node.id] = { ...s.node, inputs: { ...s.node.inputs, file } };
    added.push({ path: `${folderOf(schematic.path)}${file}`, text: s.params.text, attachment: s.params.name });
  }
  if (nodes) next = { ...next, nodes };
  const r = writeCode(doc, next);
  if (r.kind === "refused") return r;
  // A file the circuit carries whose text the edit changed (the KiCad schematic view's save) is written as that file.
  const was = new Map(readSources(doc.graph).map((s) => [s.params.name, s.params.text]));
  const changed: CodeFile[] = [];
  for (const s of readSources(next)) {
    const file = doc.files.find((f) => f.attachment === s.params.name);
    if (file && was.get(s.params.name) !== s.params.text) changed.push({ path: file.path, text: s.params.text });
  }
  return { kind: "ok", writes: [...r.writes, ...added, ...changed] };
}

function writeCode(doc: CircuitCode, next: OpGraph): CodeWrites {
  const own = doc.files[0]!;
  const partner = doc.files.find((f, i) => i > 0 && !f.part && !f.attachment);
  const stem = codeStem(own.path);
  /** An edit to what a code part declares, written into its file (`writeDeclared`). */
  const parts = doc.files.filter((f) => f.part);
  const declared = (before: OpGraph, after: OpGraph): CodeWrites => {
    if (!parts.length) return { kind: "ok", writes: [] };
    const r = writeDeclared(after, before, new Map(parts.map((f) => [f.part!.source, f.text])));
    const pathOf = (source: string) => parts.find((f) => f.part!.source === source)?.path ?? source;
    if (r.kind === "refused") return { kind: "refused", reason: r.reason, source: pathOf(r.source) };
    return { kind: "ok", writes: r.writes.map((w) => ({ path: pathOf(w.source), text: w.text })) };
  };
  if (doc.kind === "sch") {
    const d = declared(doc.graph, next);
    if (d.kind === "refused") return d;
    // A board made from the schematic is a new file beside it in the schematic's language, `<stem>.pcb.<language>`,
    // that names the schematic. A board a code part declares is that file's: an edit that leaves the board as it was
    // writes no board file, and neither does one whose parts its code part's file just took (a part's place or value).
    const declaredBoard = d.writes.length > 0 && Object.values(next.nodes).some((n) => n.type === "eda.board" && isCodeDerived(n));
    // A schematic that is itself a circuit of calls holds its parts and its board in those calls.
    const calls = isCircuitOfCalls(collapseCode(doc.graph).graph);
    const board = !calls && !declaredBoard && circuitHasBoard(next) && boardMeaningKey(next) !== boardMeaningKey(doc.graph);
    const r = calls
      ? writeBackCircuitCalls(own.text, doc.graph, next, languageOf(own.path))
      : writeBackSheet(own.text, doc.graph, board ? circuitHalf(next) : next, stem, languageOf(own.path));
    if (r.kind === "refused") return { kind: "refused", reason: r.reason, source: own.path };
    const writes: CodeFile[] = [...(r.text === own.text ? [] : [{ path: own.path, text: r.text }]), ...d.writes];
    if (board) {
      const language = languageOf(own.path);
      const path = `${folderOf(own.path)}${stem}.pcb.${language}`;
      const b = writeBackBoard("", doc.graph, next, { schematic: baseName(own.path), name: stem, language });
      if (b.kind === "refused") return { kind: "refused", reason: b.reason, source: path };
      writes.unshift({ path, text: b.text });
    }
    return { kind: "ok", writes };
  }
  const writes: CodeFile[] = [];
  const sheetBefore = circuitHalf(doc.graph), sheetAfter = circuitHalf(next);
  const d = declared(sheetBefore, sheetAfter);
  if (d.kind === "refused") return d;
  writes.push(...d.writes);
  if (sheetMeaning(sheetBefore) !== sheetMeaning(sheetAfter)) {
    if (!partner || !isCode(partner.path))
      return { kind: "refused", reason: `the schematic is ${partner?.path ?? "another file"}; open it to change the circuit`, source: partner?.path ?? own.path };
    const r = writeBackSheet(partner.text, sheetBefore, sheetAfter, codeStem(partner.path), languageOf(partner.path));
    if (r.kind === "refused") return { kind: "refused", reason: r.reason, source: partner.path };
    if (r.text !== partner.text) writes.push({ path: partner.path, text: r.text });
  }
  // A part a code part declares with its board facts (its footprint, where it sits) is that file's on the board too.
  const was = boardMeaning(doc.graph).components, now = boardMeaning(next).components;
  for (const [ref, b] of was) {
    const a = now.get(ref);
    if (!isCodeDerived(b.part.node) || b.part.node.meta?.[BOARD_SOURCE]) continue;
    if (canonical([a?.footprint, a?.placement, a?.pads]) === canonical([b.footprint, b.placement, b.pads])) continue;
    const code = String(b.part.node.meta?.code ?? "").split("/")[0];
    const file = parts.find((f) => f.part!.code === code);
    return { kind: "refused", reason: `${ref}'s footprint and place on the board are declared by ${file?.path ?? "a code part"}; edit them there`, source: file?.path ?? own.path };
  }
  // The partner's path is relative to this file's folder: what a new `<board schematic>` says.
  const r = writeBackBoard(own.text, doc.graph, next, { schematic: partner!.path, name: stem, language: languageOf(own.path), map: doc.boardMap });
  if (r.kind === "refused") return { kind: "refused", reason: r.reason, source: own.path };
  if (r.text !== own.text) writes.unshift({ path: own.path, text: r.text });
  return { kind: "ok", writes };
}

/** The document with these files' new texts (a write-back's); a new board comes first, a new attached file last. */
export function withFiles(doc: CircuitCode, writes: readonly CodeFile[]): CircuitCode {
  const added = writes.filter((w) => !doc.files.some((f) => f.path === w.path));
  const boards = added.filter((w) => codeKindOf(w.path) === "pcb");
  return { ...doc, files: [...boards, ...doc.files.map((s) => writes.find((w) => w.path === s.path) ?? s), ...added.filter((w) => !boards.includes(w))] };
}

/**
 * What a circuit in code means, as one comparable value: the view stays when the files say what it shows. What each
 * code part declares is part of it.
 */
export function codeMeaning(kind: CodeKind, graph: OpGraph): string {
  const sheet = kind === "sch" ? graph : circuitHalf(graph);
  const codes = Object.values(sheet.nodes).filter((n) => n.type === CODE_OP && !isCodeDerived(n)).map((n) => n.id).sort();
  const declared = codes.length ? `\n${canonical(codes.map((c) => [c, sheetMeaning(declaredGraph(sheet, c))]))}` : "";
  return kind === "sch" ? `${sheetMeaning(graph)}${declared}` : `${sheetMeaning(sheet)}${declared}\n${boardMeaningKey(graph)}`;
}

/** The evaluated circuit with the ids of the edited one where both mean the same (the view keeps its selection). */
export function adoptCodeIds(kind: CodeKind, evaluated: OpGraph, edited: OpGraph): OpGraph {
  const sheet = adoptIds(evaluated, edited);
  return kind === "sch" ? sheet : adoptBoardIds(sheet, edited);
}

type CircuitSessionOptions = Pick<
  CodeSessionOptions<OpGraph, CircuitCode, CodeFile[]>,
  "read" | "write" | "run" | "sameText" | "view" | "writeBack" | "adopt" | "same" | "watchFile"
>;

/**
 * A circuit in code as the one session loop holds it (`@commandagi/document/code/session` `codeSession`): its source is
 * its files, the opened one first (for a board, then the schematic it names). An edit writes each file it changed; a
 * change to any of them from elsewhere is read and run.
 */
/** The host's watch, as a format gives it to `codeSession` (`@commandagi/document/code/session`). */
type WatchFiles = NonNullable<CodeSessionOptions<unknown, unknown>["watchFile"]>;

export function circuitSession(fileName: string, deps: CodeDeps & { write(path: string, text: string): Promise<void>; watchFile?: WatchFiles }): CircuitSessionOptions {
  const kind = codeKindOf(fileName);
  if (!kind) throw new Error(`${fileName} is not a circuit in code`);
  /** The files the last run read: a board's schematic is known once the board has run. */
  let last: CircuitCode | null = null;
  return {
    read: async () => {
      const paths = last?.files.map((f) => f.path) ?? [fileName];
      const texts = await Promise.all(paths.map((path) => deps.read(path)));
      if (texts[0] == null) return null;
      return paths.map((path, i) => ({ path, text: texts[i] ?? "" }));
    },
    write: async (files, previous) => {
      for (const f of files) if (previous.find((p) => p.path === f.path)?.text !== f.text) await deps.write(f.path, f.text);
    },
    run: async (files) => {
      const own = files[0] ?? { path: fileName, text: "" };
      last = files.length > 1 ? await evaluateCodeDocument({ kind, files, graph: { id: own.path, nodes: {} } }, deps) : await openCodeDocument(fileName, own.text, deps);
      return last;
    },
    sameText: (a, b) => a.length === b.length && a.every((f, i) => f.path === b[i]!.path && f.text === b[i]!.text),
    view: (x) => x.graph,
    writeBack: (_files, before, after) => {
      const r = writeBackCode(before, after);
      return r.kind === "refused" ? { kind: "refused", reason: r.reason, at: r.source } : { kind: "ok", text: withFiles(before, r.writes).files };
    },
    adopt: (x, shown) => ({ ...x, graph: adoptCodeIds(x.kind, x.graph, shown) }),
    // A schematic may be opened with its board: what the circuit means is both halves.
    same: (a, b) => codeMeaning("pcb", a) === codeMeaning("pcb", b),
    // The circuit is its files: a change to the schematic alone reaches an open board too, not only on reopen.
    ...(deps.watchFile ? { watchFile: (onChange: () => void) => deps.watchFile!(onChange, () => last?.files.map((f) => f.path) ?? [fileName]) } : {}),
  };
}
