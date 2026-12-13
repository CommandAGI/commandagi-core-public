import type { FsStat, ReadOptions, WriteOptions } from "@commandagi/fs-core";
// types.ts — the contract for a POSIX-ish shell that runs ANYWHERE a JS engine runs.
//
// WHY this package exists: a terminal used to mean "we must first boot a machine." That is a ~40s,
// capacity-consuming answer to `ls`. This interpreter is the other answer — a real lexer → parser →
// expansion → executor pipeline plus ~90 builtins, over an abstract filesystem, with no VM, no
// container, and no connected computer. Bind `ShellFs` to the VFS kernel and a Cloudflare Worker can
// serve a shell; bind it to memory and you get a test fixture; the interpreter never knows which.
//
// WHAT BREAKS WITHOUT IT: every "just run one command over the Drive" path has to allocate a embodiment.
//
// The one hard constraint on everything in this package: it must be SERVER-SAFE. No DOM, no `window`,
// no node built-ins, no `eval`/`new Function` (Workers forbid dynamic code generation outright). Only
// web-standard globals — `TextEncoder`, `crypto.subtle`, `atob`/`btoa`, `setTimeout`.
//
// This file is the single source of truth every other module compiles against; keep it stable.

// ─── AST ──────────────────────────────────────────────────────────────────────

/** A word is a sequence of parts; expansion turns it into zero or more fields (after split + glob). */
export type Word = WordPart[];

// Every part carries an optional `quoted` flag: true when it appeared inside double/single quotes (or
// from a backslash escape). A quoted part's expansion is NOT word-split or glob-expanded.
export type WordPart =
  | { t: "lit"; v: string; quoted?: boolean } // literal text; quoted → not subject to split/glob
  | { t: "param"; name: string; op?: ParamOp; arg?: Word; quoted?: boolean } // $NAME / ${NAME:-arg} / ${#NAME} …
  | { t: "cmd"; script: Script; quoted?: boolean } // $( … ) or ` … `
  | { t: "arith"; src: string; quoted?: boolean } // $(( … ))
  | { t: "glob"; pattern: string }; // (unused by the parser; the expander globs unquoted lit runs)

/** Parameter-expansion operators (the `${NAME<op>arg}` forms). */
export type ParamOp =
  | ":-"
  | "-"
  | ":="
  | "="
  | ":+"
  | "+"
  | ":?"
  | "?" // defaults / alternates / assert
  | "#"
  | "##"
  | "%"
  | "%%" // prefix/suffix strip
  | "len" // ${#NAME}
  | "sub"; // ${NAME:offset:length} — arg holds "offset:length" literal

export type Redirect = {
  fd?: number; // explicit fd (e.g. 2> → fd 2); default depends on op
  op: ">" | ">>" | "<" | "<<" | "<<<" | ">&" | "<&" | "&>"; // here-doc body lives in `here`
  target?: Word; // file path / word; for >& and <& it's the dup target fd as a word
  here?: string; // here-doc / here-string body (already collected)
};

export interface SimpleCommand {
  type: "simple";
  assigns: { name: string; value: Word }[]; // leading NAME=VALUE assignments
  words: Word[]; // command name + args (may be empty if only assigns)
  redirs: Redirect[];
}

export interface Pipeline {
  type: "pipeline";
  commands: Command[]; // joined by |
  negate?: boolean; // leading !
}

export interface AndOr {
  type: "andor";
  // left, then a chain of {op, pipeline}; op is "&&" or "||"
  first: Pipeline;
  rest: { op: "&&" | "||"; pipeline: Pipeline }[];
}

/** A list of and-or chains separated by ; & or newline. `background` marks a chain ended by &. */
export interface Script {
  type: "script";
  items: { andor: AndOr; background: boolean }[];
}

export interface Subshell {
  type: "subshell";
  body: Script;
  redirs: Redirect[];
}
export interface Group {
  type: "group";
  body: Script;
  redirs: Redirect[];
} // { …; }
export interface IfClause {
  type: "if";
  cond: Script;
  then: Script;
  elifs: { cond: Script; then: Script }[];
  else?: Script;
  redirs: Redirect[];
}
export interface ForClause {
  type: "for";
  var: string;
  items: Word[];
  hasIn: boolean;
  body: Script;
  redirs: Redirect[];
}
export interface WhileClause {
  type: "while";
  until: boolean;
  cond: Script;
  body: Script;
  redirs: Redirect[];
}
export interface CaseClause {
  type: "case";
  word: Word;
  cases: { patterns: Word[]; body: Script }[];
  redirs: Redirect[];
}
export interface FunctionDef {
  type: "func";
  name: string;
  body: Command;
}

/** Any single command node a pipeline element can be. */
export type Command =
  | SimpleCommand
  | Subshell
  | Group
  | IfClause
  | ForClause
  | WhileClause
  | CaseClause
  | FunctionDef;

// ─── Runtime: streams, context, builtins ───────────────────────────────────────

/** A captured command result. stdout/stderr are accumulated strings (the model is buffered, not
 *  byte-streamed — adequate for virtually all real usage and keeps the executor simple). */
export interface CmdIO {
  stdout: string;
  stderr: string;
  status: number;
}

/** Special control statuses thrown out of the executor for `break`/`continue`/`return`/`exit`. */
export class ShellControl extends Error {
  constructor(
    public kind: "break" | "continue" | "return" | "exit",
    public n = 0,
  ) {
    super(kind);
  }
}

/**
 * The filesystem the shell sees. THE CALLER IMPLEMENTS THIS — the package ships no real fs, only the
 * in-memory one in `memfs.ts` (fixtures + tests). Bind it to the server VFS kernel, to a Drive
 * snapshot, to a remote host — the interpreter cannot tell.
 *
 * Path convention: every `abs` is normalized with NO leading slash; `""` is the root (see `path.ts`).
 * The sync predicates (`isFile`/`isDir`/`exists`/`list`/`glob`) are deliberately NOT async: the
 * builtins call them in tight loops, and an implementation is expected to answer them from an index it
 * already holds (a Drive snapshot, a VFS listing) rather than round-tripping storage per question.
 */
export interface ShellFs {
  /** Resolve a user path against cwd → normalized absolute path (handles . .. / ~ relative). */
  resolve(cwd: string, path: string): string;
  /** True if a file (not a dir) exists at the absolute path. */
  isFile(abs: string): boolean;
  /** True if a directory exists at the absolute path (always true for the root). */
  isDir(abs: string): boolean;
  /** True if anything (file or dir) exists. */
  exists(abs: string): boolean;
  stat(abs: string): Promise<Omit<FsStat, "id">>;
  /** Byte offsets, including when an offset splits a UTF-8 character. */
  read(abs: string, options?: ReadOptions): Promise<Uint8Array>;
  write(abs: string, bytes: Uint8Array, options?: Pick<WriteOptions, "type">): Promise<void>;
  append(abs: string, bytes: Uint8Array): Promise<void>;
  /** Delete a file (or, with recursive, a dir's files). */
  remove(abs: string, recursive?: boolean): Promise<void>;
  /** Make a directory appear (backings with no empty dirs drop a `.keep`). */
  mkdir(abs: string, options?: Pick<WriteOptions, "type">): Promise<void>;
  readdir(abs: string): Promise<{ name: string; dir: boolean }[]>;
  /** Immediate children names of a dir (folders get no trailing slash here). */
  list(abs: string): { name: string; dir: boolean }[];
  /** The backing file id at an absolute path, if it is a real file — for the `open` hook. */
  fileId(abs: string): string | null;
  /** Expand a glob pattern (may contain a path) against the fs from cwd → sorted matches. */
  glob(cwd: string, pattern: string): string[];
  /** Whether the workspace is writable (false → mutating builtins fail cleanly). */
  readonly canEdit: boolean;
  /** Set when any mutation happened, so the host re-lists / invalidates afterward. */
  dirty: boolean;
}

/** The live, mutable shell session — persists across command lines within one terminal. */
export interface ShellSession {
  cwd: string; // absolute path (normalized, no leading slash; "" = root)
  rootPath: string; // the workspace root this shell is pinned under
  vars: Map<string, string>; // shell + environment variables (exported set tracked separately)
  exported: Set<string>; // names marked `export`
  aliases: Map<string, string>;
  functions: Map<string, Command>;
  options: Set<string>; // set -e, -u, -x, -o pipefail (as "e","u","x","pipefail")
  status: number; // $? of the last command
  history: string[];
  dirs: string[]; // pushd/popd stack (abs paths), [0] = current
  positional: string[]; // $1, $2, … (set inside functions / by `set --`); $@ / $* / $#
  name: string; // $0
  lastBg: number; // $! (best-effort; backgrounding is synchronous here)
  /** Whether the workspace `.profile` has been sourced yet (lazy, once, on first command). */
  initialized: boolean;
}

/** The result of handing source code to a real interpreter (see `ShellContext.exec`). */
export interface ExecResult {
  stdout: string;
  stderr: string;
  status: number;
}

/** Everything a builtin or the executor needs for one invocation. */
export interface ShellContext {
  signal?: AbortSignal;
  emitStdout?: (text: string) => void;
  session: ShellSession;
  fs: ShellFs;
  /** The command registry (builtins + coreutils), looked up by name. */
  builtins: Map<string, BuiltinFn>;
  /** Run a parsed script and return its captured IO — used by `$( )`, `eval`, `source`, control flow. */
  runScript(script: Script, stdin: string): Promise<CmdIO>;
  /**
   * Hand SOURCE CODE to a real interpreter. This generalizes the deleted browser shell's `evalJs`
   * hook: that one could only reach the page's JS engine, so it hard-coded a language. Here the
   * language is a parameter, which is what lets `node` / `python` / `js` all be one builtin wired to
   * a sandbox (`run_code`) that the host chooses. Absent → those builtins fail cleanly (they must
   * never crash the shell), and every other builtin still works.
   */
  exec?: (language: string, source: string) => Promise<ExecResult>;
  /** A side-channel for `open <file>` to surface a file id to the host (e.g. an editor tab). */
  openFile?: (id: string) => void;
  /** Ask the host to clear the scrollback (the `clear` builtin). */
  requestClear?: () => void;
}

/** A builtin / coreutil: pure async over args + stdin → captured IO. Builtins never touch a platform. */
export type BuiltinFn = (
  ctx: ShellContext,
  args: string[],
  stdin: string,
) => Promise<CmdIO> | CmdIO;

/** Helpers for building a CmdIO concisely (used everywhere). */
export const ok = (stdout = "", status = 0): CmdIO => ({ stdout, stderr: "", status });
export const fail = (stderr = "", status = 1): CmdIO => ({
  stdout: "",
  stderr: stderr.endsWith("\n") || stderr === "" ? stderr : stderr + "\n",
  status,
});
/** Append a trailing newline to a non-empty body that lacks one (POSIX line convention). */
export const line = (s: string): string => (s === "" || s.endsWith("\n") ? s : s + "\n");

/** Text commands decode at their boundary; filesystem positions always count bytes. */
export const readText = async (fs: ShellFs, path: string): Promise<string> =>
  new TextDecoder().decode(await fs.read(path));
export const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text);
