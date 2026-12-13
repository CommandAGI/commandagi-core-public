import { readText, textBytes } from "./types";
// index.ts — the public entry: assemble the builtin registry and run a command line against a
// persistent session over a caller-supplied `ShellFs`.
//
// This is the seam a host binds to. The web terminal, an agent tool, and a Worker route all call
// `runShellLine(raw, session, fs, hooks)`; only `fs` and the `exec` hook differ between them. Nothing
// here imports a platform — the package's whole job is that this file compiles and runs in a Worker.
//
// Ported from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/index.ts`. CHANGED: the old entry
// built its own Drive-backed fs from a snapshot; here the fs is a parameter (the caller owns the binding).
//
// `.env` seeding uses `parseDotenv` from `@commandagi/core` — the SAME reader the API's cascade uses. It
// briefly had a local inline copy to keep this package dependency-free, but that meant one `.env` file
// parsed two ways depending on which layer read it (the copy handled neither inline comments nor escapes),
// so a workspace `.env` and the drive cascade above it disagreed about their own contents.

import { parseDotenv } from "@commandagi/primitives";
import {
  ShellControl,
  type BuiltinFn,
  type CmdIO,
  type ExecResult,
  type ShellContext,
  type ShellFs,
  type ShellSession,
} from "./types";
import { parse } from "./parser";
import { runScript } from "./exec";
import { coreBuiltins } from "./builtins-core";
import { fileBuiltins } from "./builtins-files";
import { textBuiltins } from "./builtins-text";
import { createShellSession } from "./session";
import { makeMemoryFs } from "./memfs";

export { createShellSession, makeMemoryFs };
export { parse, ShellParseError } from "./parser";
export { runScript } from "./exec";
export { expandWord, expandToString, evalArith, patternToRegExp } from "./expand";
export { normPath, joinPath, parentOf, baseName, displayPath } from "./path";
export { globToRegExp } from "./glob";
export * from "./types";

/** The full command registry (later spreads win on name collisions — the groups own disjoint names). */
function buildBuiltins(): Map<string, BuiltinFn> {
  const all: Record<string, BuiltinFn> = { ...coreBuiltins, ...fileBuiltins, ...textBuiltins };
  return new Map(Object.entries(all));
}

const BUILTINS = buildBuiltins();

/** The number of distinct commands this shell understands (for help / landing copy). */
export const BUILTIN_COUNT = BUILTINS.size;

/** The command names this shell knows, sorted — handy for tab-completion and diagnostics. */
export function builtinNames(): string[] {
  return [...BUILTINS.keys()].sort();
}

export interface ShellHooks {
  signal?: AbortSignal;
  /** Incremental output for following files. */
  emitStdout?: (text: string) => void;
  /** Hand SOURCE CODE to a real interpreter (node/python/js builtins). Absent → those fail cleanly. */
  exec?: (language: string, source: string) => Promise<ExecResult>;
  /** `open <file>` surfaces a file id to the host (editor tab). */
  openFile?: (id: string) => void;
  /**
   * The DRIVE-CASCADE shell profile (org ‹ user ‹ project `.profile`, concatenated in that order by the
   * caller — `resolveDriveProfile` in the API). Sourced once, lazily, BEFORE the workspace's own
   * `.profile` at cwd, so the cwd copy is the most-specific `local` layer and wins. Passed in rather than
   * read here because the cascade spans drives this interpreter's `ShellFs` cannot see.
   */
  profile?: string;
}

export interface ShellRunResult {
  /** Ordered output blocks (stdout then stderr of the whole line). */
  out: { kind: "out" | "err"; text: string }[];
  /** The new cwd to persist (display form; "" = root). */
  cwd: string;
  clear: boolean;
  openFileId?: string;
  filesChanged: boolean;
  status: number;
}

/**
 * Run ONE command line (which may contain pipes, lists, control flow, …) against a session, over the
 * caller's filesystem. The session is mutated in place (cwd, vars, aliases, functions). Returns the
 * captured output + side-effects for the host to render.
 */
export async function runShellLine(
  raw: string,
  session: ShellSession,
  fs: ShellFs,
  hooks: ShellHooks = {},
): Promise<ShellRunResult> {
  const trimmed = raw.trim();
  if (trimmed) session.history.push(trimmed);
  if (!trimmed) return { out: [], cwd: session.cwd, clear: false, filesChanged: false, status: 0 };

  let clear = false;
  let openFileId: string | undefined;

  const ctx: ShellContext = {
    signal: hooks.signal,
    emitStdout: hooks.emitStdout,
    session,
    fs,
    builtins: BUILTINS,
    runScript: (script, stdin) => runScript(ctx, script, stdin),
    exec: hooks.exec,
    openFile: (id) => {
      openFileId = id;
      hooks.openFile?.(id);
    },
    requestClear: () => {
      clear = true;
    },
  };

  // Lazy, once-per-session init: source the caller's drive-cascade `.profile`, then seed the workspace's
  // own plaintext `.env` config + source its `.profile`, so the shell shares the workspace's environment
  // (docs/architecture/platform/SERVERLESS_OS.md §4b/§4c). Cascade SECRETS are not read here — decryption is the
  // caller's boundary, never this interpreter's; they arrive pre-resolved via `createShellSession(root, env)`.
  if (!session.initialized) {
    session.initialized = true;
    await initWorkspaceEnv(ctx, hooks.profile);
  }

  let io: CmdIO;
  try {
    io = await runScript(ctx, parse(trimmed), "");
  } catch (e) {
    if (e instanceof ShellControl)
      io = { stdout: "", stderr: "", status: e.kind === "exit" || e.kind === "return" ? e.n : 0 };
    else
      io = { stdout: "", stderr: (e instanceof Error ? e.message : String(e)) + "\n", status: 2 };
  }

  const out: { kind: "out" | "err"; text: string }[] = [];
  if (io.stdout) out.push({ kind: "out", text: io.stdout.replace(/\n$/, "") });
  if (io.stderr) out.push({ kind: "err", text: io.stderr.replace(/\n$/, "") });

  session.status = io.status;
  session.vars.set("PWD", "/" + session.cwd);
  return { out, cwd: session.cwd, clear, openFileId, filesChanged: fs.dirty, status: io.status };
}

/**
 * Convenience one-shot: fresh session over a memory fs, run a line, return combined stdout. This is the
 * public surface the tests drive (and a fine REPL primitive) — it exercises the same code path as a
 * host, so tests that pass here pass in a Worker.
 */
export async function runOnce(
  line: string,
  seed: Record<string, string> = {},
  hooks: ShellHooks = {},
): Promise<{ stdout: string; stderr: string; status: number; fs: ShellFs; session: ShellSession }> {
  const fs = makeMemoryFs(seed);
  const session = createShellSession("");
  const r = await runShellLine(line, session, fs, hooks);
  const stdout = r.out
    .filter((o) => o.kind === "out")
    .map((o) => o.text)
    .join("\n");
  const stderr = r.out
    .filter((o) => o.kind === "err")
    .map((o) => o.text)
    .join("\n");
  return { stdout, stderr, status: r.status, fs, session };
}

/**
 * Seed a shell session from the drive-cascade profile (least specific, passed in) then the workspace
 * root's own `.env` (exported vars) and `.profile` (sourced) — the `local` layer, most specific, last.
 */
async function initWorkspaceEnv(ctx: ShellContext, cascadeProfile?: string): Promise<void> {
  const { fs, session } = ctx;
  if (cascadeProfile && cascadeProfile.trim()) {
    try {
      await ctx.runScript(parse(cascadeProfile), "");
    } catch {
      /* a broken cascade .profile shouldn't break the shell */
    }
  }
  const envPath = fs.resolve(session.cwd, ".env");
  if (fs.isFile(envPath)) {
    try {
      const map = parseDotenv(await readText(fs, envPath));
      for (const [k, v] of Object.entries(map)) {
        session.vars.set(k, v);
        session.exported.add(k);
      }
    } catch {
      /* unreadable .env — skip */
    }
  }
  const profPath = fs.resolve(session.cwd, ".profile");
  if (fs.isFile(profPath)) {
    try {
      await ctx.runScript(parse(await readText(fs, profPath)), "");
    } catch {
      /* a broken .profile shouldn't break the shell */
    }
  }
}

