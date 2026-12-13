/**
 * AN OPERATION TOOL ON THE LOCAL HOST (docs/operations-and-tools.md § the local host's MCP): the tool made from a
 * declaration, with the function that runs the declared operation on a file of this computer.
 *
 * The host (`packages/runtime/local-host/mcp.mjs`, plain Node) reads the file, calls `run`, and writes what comes
 * back: it owns the address, the files grant, the version check and the record of each write. `run` owns the document:
 * it opens the file's code in the host's sandbox, runs the operation's `run` with a context of that document, and
 * says what to write. The modules that export these tools are bundled into the code sandbox
 * (scripts/workbench/bundle.mjs): `code/operation-tools.js` (the documents in code) and `code/pdf-operation-tools.js`.
 *
 * Pure: no React, no Node.
 */
import { hostSurface, operationAppTool, type AgentSurface, type Operation, type OperationAppTool } from "./define";

/** The file a tool's `path` names: its name (`Plate.3d.tsx`) and its bytes now. */
export interface HostFile {
  name: string;
  bytes: Uint8Array;
}

/** A file to write, by a path relative to the folder of the tool's file (the file itself: its name). */
export interface HostWrite {
  path: string;
  bytes: Uint8Array;
  /** A file the operation makes (an export, a Gerber): it replaces what is there. Absent: an edit of what was read. */
  made?: boolean;
  /**
   * What the run read at this path before it made `bytes` (null: no file was there). The host writes only while the
   * file is still that, and checks every write of the outcome before it writes the first, so a file that changed
   * while the operation ran is not written over and no part of the outcome lands alone. Absent: the path is the
   * tool's own file (the host holds the version it read) or a file read by no one.
   */
  read?: Uint8Array | null;
  /**
   * The file at `path` goes (`bytes` is empty): the second half of a move, after the write of its copy. It names what
   * the run read there (`read`), and the host removes it only while it is still that, under the same files grant.
   */
  remove?: boolean;
}

export interface HostOutcome {
  /** What the tool answers. */
  result: unknown;
  /** The files to write, in order (a data file before the code that names it). Nothing is written on an error. */
  writes?: HostWrite[];
  error?: boolean;
}

/** What the host lends a run. */
export interface HostIO {
  /** A file beside the tool's file, by a path relative to its folder; null when there is none. */
  read(path: string): Promise<Uint8Array | null>;
  /** The names of the files in the tool's file's folder. */
  siblings(): Promise<string[]>;
  /** What a folder beside the tool's file holds, by a path relative to its folder (`""`: that folder); none: empty. */
  list(path: string): Promise<{ name: string; directory: boolean }[]>;
  /**
   * Every file under the tool's folder (its file's folder, or the folder its call is about), by paths relative to it:
   * what an operation over a folder's documents reads (the tasks of a folder). The host leaves out dotfiles and what
   * it never lists.
   */
  files(): Promise<string[]>;
  /** A named kernel operation of the local 3D design service (`commandagi threed install`); rejects with why not. */
  kernel(route: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
  /**
   * One op of the fea kernel (Gmsh and CalculiX: its `quadmesh`, the quad mesh export), placed as the host places it:
   * `files` by name as texts or bytes → the kernel's status and answer. Absent where the host runs no fea kernel.
   */
  fea?(op: string, files: Record<string, string | Uint8Array>, params: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }>;
  /** The PDF app's engine (packages/applets/pdf), as the host loads it. */
  pdfEngine(): Promise<unknown>;
  /** The run id of the thread the call runs in (a task write is that thread's hold), or none. */
  thread?: string | null;
  /** A path of the call's folder as its address, for what a refusal names. */
  addressOf?(path: string): string;
}

export interface HostTool extends Omit<OperationAppTool, "action"> {
  /** The operation writes nothing into the file it reads (it may make files beside it). */
  readOnly: boolean;
  /**
   * `file` is the file the tool's `path` names; null for a tool whose surface names no file (Create a PDF): it acts in
   * the folder its call is about, and `io` reads and `writes` name files of that folder.
   */
  run(file: HostFile | null, args: Readonly<Record<string, unknown>>, io: HostIO): Promise<HostOutcome>;
}

/** The host's tool of an operation: `operationAppTool` over the app's host surface, and its run. */
export function hostTool(op: Operation<any, any, any>, app: AgentSurface, run: (file: HostFile, args: Readonly<Record<string, unknown>>, io: HostIO) => Promise<HostOutcome>): HostTool {
  const { action: _action, ...tool } = operationAppTool(op, hostSurface(app));
  // A surface with a `path` always gets its file from the host.
  return { ...tool, readOnly: op.readOnly === true, run: (file, args, io) => run(file!, args, io) };
}

/** The host's tool of an operation that needs no open document: it acts in the call's folder. */
export function folderTool(op: Operation<any, any, any>, app: AgentSurface, run: (args: Readonly<Record<string, unknown>>, io: HostIO) => Promise<HostOutcome>): HostTool {
  const surface = hostSurface(app);
  if (surface.target.properties.path) throw new Error(`operation ${op.id}: a folder tool's surface names no file`);
  const { action: _action, ...tool } = operationAppTool(op, surface);
  return { ...tool, readOnly: op.readOnly === true, run: (_file, args, io) => run(args, io) };
}

/** A tool's arguments as the app's own surface names them: the host's `path` is its `fileId` (or its `file`). */
export function surfaceArgs(app: AgentSurface, args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const key = app.file ?? "fileId";
  if (!app.target.properties[key]) return { ...args };
  const { path, ...rest } = args;
  return { ...rest, ...(path !== undefined ? { [key]: path } : {}) };
}

/** A file's name without its code extension and kind: `Plate.3d.tsx` → `Plate`, `Brief.pdf` → `Brief`. */
export const fileStem = (name: string): string => name.replace(/\.(?:[jt]sx?|py|rs)$/i, "").replace(/\.[A-Za-z0-9]+$/, "");

/**
 * An English catalog message with its values, for a context whose operation words a file name or a note
 * (`ctx.t("split.part", { n: 2 })`): `{name}` and `{name, plural, one {…} other {…}}` with `#`. An agent reads
 * English, so no locale data is loaded here; the editors format with the translator.
 */
export function englishMessage(pattern: string, values: Readonly<Record<string, string | number>> = {}): string {
  return pattern
    .replace(/\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g, (_m, name: string, one: string, other: string) => (Number(values[name]) === 1 ? one : other).replace(/#/g, String(values[name])))
    .replace(/\{(\w+)\}/g, (m, name: string) => (values[name] === undefined ? m : String(values[name])));
}

const encoder = new TextEncoder();
/** Text as a file's bytes. */
export const textBytes = (text: string): Uint8Array => encoder.encode(text);
