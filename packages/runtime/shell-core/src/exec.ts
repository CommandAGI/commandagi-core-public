import { readText, textBytes } from "./types";
// exec.ts — the executor: runs a parsed Script over a ShellContext. Pipelines are buffered (stdout of
// stage N becomes stdin of stage N+1), redirections divert to/from files on the caller's ShellFs,
// control-flow nodes (if/for/while/case/functions) drive sub-scripts. Honors set -e / -u / pipefail and
// break/continue/return/exit via the ShellControl exception.
//
// WHY buffered rather than streamed: a Worker request has no processes to schedule against, so there is
// nothing to gain from interleaving stages — and buffering is what lets a whole pipeline be a single
// awaited expression. `while` carries a hard iteration cap for the same reason: an unbounded loop must
// not be able to burn a request's CPU budget.
//
// Ported unchanged from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/exec.ts`.

import {
  ShellControl,
  type Command,
  type CmdIO,
  type Pipeline,
  type Redirect,
  type Script,
  type ShellContext,
  type SimpleCommand,
} from "./types";
import { expandWord, expandToString, patternToRegExp } from "./expand";
import { parse } from "./parser";

const empty = (): CmdIO => ({ stdout: "", stderr: "", status: 0 });

/** Run a full Script, returning accumulated IO. stdin is fed to each top-level command in turn. */
export async function runScript(ctx: ShellContext, script: Script, stdin: string): Promise<CmdIO> {
  const acc: CmdIO = empty();
  for (const item of script.items) {
    if (ctx.signal?.aborted) throw new ShellControl("exit", 130);
    const io = await runAndOr(ctx, item.andor, stdin);
    acc.stdout += io.stdout;
    acc.stderr += io.stderr;
    acc.status = io.status;
    ctx.session.status = io.status;
    if (item.background) ctx.session.lastBg = 1; // synchronous "background" — best effort
    if (ctx.session.options.has("e") && io.status !== 0 && !item.background) break; // set -e
  }
  return acc;
}

async function runAndOr(
  ctx: ShellContext,
  andor: { first: Pipeline; rest: { op: "&&" | "||"; pipeline: Pipeline }[] },
  stdin: string,
): Promise<CmdIO> {
  const acc = empty();
  let io = await runPipeline(ctx, andor.first, stdin);
  acc.stdout += io.stdout;
  acc.stderr += io.stderr;
  acc.status = io.status;
  for (const { op, pipeline } of andor.rest) {
    const proceed = op === "&&" ? acc.status === 0 : acc.status !== 0;
    if (!proceed) continue;
    io = await runPipeline(ctx, pipeline, stdin);
    acc.stdout += io.stdout;
    acc.stderr += io.stderr;
    acc.status = io.status;
  }
  return acc;
}

async function runPipeline(ctx: ShellContext, pipeline: Pipeline, stdin: string): Promise<CmdIO> {
  let cur: CmdIO = { stdout: stdin, stderr: "", status: 0 };
  let stderrAcc = "";
  const statuses: number[] = [];
  for (let i = 0; i < pipeline.commands.length; i++) {
    // Only the terminal stage owns the host output sink. Earlier stages are buffered inputs.
    const stage = i === pipeline.commands.length - 1 ? ctx : { ...ctx, emitStdout: undefined };
    const io = await runCommand(stage, pipeline.commands[i]!, cur.stdout);
    stderrAcc += io.stderr; // stderr of every stage surfaces (not piped)
    statuses.push(io.status);
    cur = io;
  }
  let status = pipeline.commands.length ? statuses[statuses.length - 1]! : 0;
  if (ctx.session.options.has("pipefail")) status = statuses.find((s) => s !== 0) ?? status;
  if (pipeline.negate) status = status === 0 ? 1 : 0;
  ctx.session.status = status;
  return { stdout: cur.stdout, stderr: stderrAcc, status };
}

/** Run one command node with a given stdin, after applying its redirections. */
async function runCommand(ctx: ShellContext, cmd: Command, stdin: string): Promise<CmdIO> {
  if (ctx.signal?.aborted) throw new ShellControl("exit", 130);
  // Buffered redirection must never leak incremental output to the terminal.
  if ("redirs" in cmd && cmd.redirs.some((r) => r.op === ">" || r.op === ">>" || r.op === "&>"))
    ctx = { ...ctx, emitStdout: undefined };
  switch (cmd.type) {
    case "func":
      ctx.session.functions.set(cmd.name, cmd.body);
      return empty();
    case "simple":
      return withRedirs(ctx, cmd.redirs, stdin, (sin) => runSimple(ctx, cmd, sin));
    case "subshell":
      return withRedirs(ctx, cmd.redirs, stdin, (sin) => runSubshell(ctx, cmd.body, sin));
    case "group":
      return withRedirs(ctx, cmd.redirs, stdin, (sin) => runScript(ctx, cmd.body, sin));
    case "if":
      return withRedirs(ctx, cmd.redirs, stdin, (sin) => runIf(ctx, cmd, sin));
    case "for":
      return withRedirs(ctx, cmd.redirs, stdin, (sin) => runFor(ctx, cmd, sin));
    case "while":
      return withRedirs(ctx, cmd.redirs, stdin, (sin) => runWhile(ctx, cmd, sin));
    case "case":
      return withRedirs(ctx, cmd.redirs, stdin, (sin) => runCase(ctx, cmd, sin));
  }
}

// ─── Simple command ─────────────────────────────────────────────────────────

async function runSimple(ctx: ShellContext, cmd: SimpleCommand, stdin: string): Promise<CmdIO> {
  const { session } = ctx;

  // Pure assignment (no command word): set variables in the session.
  if (cmd.words.length === 0) {
    for (const a of cmd.assigns) {
      const v = await expandToString(ctx, a.value);
      session.vars.set(a.name, v);
    }
    return empty();
  }

  // Expand the argv.
  let argv: string[] = [];
  try {
    for (const w of cmd.words) argv.push(...(await expandWord(ctx, w)));
  } catch (e) {
    return { stdout: "", stderr: msg(e) + "\n", status: 1 };
  }
  if (argv.length === 0) return empty();

  // Alias expansion (one level, guarded) — re-parse and run.
  let name = argv[0]!;
  if (session.aliases.has(name) && !ALIAS_GUARD.has(name)) {
    const aliasLine = session.aliases.get(name)! + " " + argv.slice(1).map(shQuote).join(" ");
    ALIAS_GUARD.add(name);
    try {
      return await runScript(ctx, parse(aliasLine), stdin);
    } finally {
      ALIAS_GUARD.delete(name);
    }
  }

  // Temporary assignments scoped to this command (NAME=v cmd …): apply, restore after.
  const restore: [string, string | undefined][] = [];
  for (const a of cmd.assigns) {
    restore.push([a.name, session.vars.get(a.name)]);
    session.vars.set(a.name, await expandToString(ctx, a.value));
  }
  try {
    // set -u: error on unset var was handled in expansion (throws) — argv already expanded.

    // User function?
    const fn = session.functions.get(name);
    if (fn) return await runFunction(ctx, fn, argv.slice(1), stdin);

    // Builtin / coreutil?
    const b = ctx.builtins.get(name);
    if (b) {
      try {
        return await b(ctx, argv.slice(1), stdin);
      } catch (e) {
        if (e instanceof ShellControl) throw e; // break/continue/return/exit are signals, not errors
        return { stdout: "", stderr: `${name}: ${msg(e)}\n`, status: 1 };
      }
    }

    // Unknown command — honest message. (Changed from the browser original, which advertised the "+
    // menu": this shell now also runs server-side for agents, where there is no menu to point at.)
    return {
      stdout: "",
      stderr: `${name}: command not found (serverless shell — builtins only; launch a computer for native binaries)\n`,
      status: 127,
    };
  } finally {
    for (const [n, v] of restore) v === undefined ? session.vars.delete(n) : session.vars.set(n, v);
  }
}

const ALIAS_GUARD = new Set<string>();

async function runFunction(
  ctx: ShellContext,
  body: Command,
  args: string[],
  stdin: string,
): Promise<CmdIO> {
  const s = ctx.session;
  const savedPos = s.positional;
  s.positional = args;
  try {
    return await runCommand(ctx, body, stdin);
  } catch (e) {
    if (e instanceof ShellControl && e.kind === "return")
      return { stdout: "", stderr: "", status: e.n };
    throw e;
  } finally {
    s.positional = savedPos;
  }
}

// ─── Compound commands ────────────────────────────────────────────────────────

async function runSubshell(ctx: ShellContext, body: Script, stdin: string): Promise<CmdIO> {
  // Isolate env + cwd changes: clone the mutable session state for the subshell.
  const s = ctx.session;
  const sub: ShellContext = {
    ...ctx,
    session: {
      ...s,
      cwd: s.cwd,
      vars: new Map(s.vars),
      exported: new Set(s.exported),
      aliases: new Map(s.aliases),
      functions: new Map(s.functions),
      options: new Set(s.options),
      positional: [...s.positional],
      dirs: [...s.dirs],
      history: s.history,
    },
  };
  sub.runScript = (sc, sin) => runScript(sub, sc, sin);
  try {
    return await runScript(sub, body, stdin);
  } catch (e) {
    if (e instanceof ShellControl && e.kind === "exit")
      return { stdout: "", stderr: "", status: e.n };
    throw e;
  }
}

async function runIf(
  ctx: ShellContext,
  cmd: Extract<Command, { type: "if" }>,
  stdin: string,
): Promise<CmdIO> {
  const acc = empty();
  const cond = await runScript(ctx, cmd.cond, stdin);
  acc.stderr += cond.stderr;
  if (cond.status === 0) return merge(acc, await runScript(ctx, cmd.then, stdin));
  for (const elif of cmd.elifs) {
    const c = await runScript(ctx, elif.cond, stdin);
    acc.stderr += c.stderr;
    if (c.status === 0) return merge(acc, await runScript(ctx, elif.then, stdin));
  }
  if (cmd.else) return merge(acc, await runScript(ctx, cmd.else, stdin));
  acc.status = 0;
  return acc;
}

async function runFor(
  ctx: ShellContext,
  cmd: Extract<Command, { type: "for" }>,
  stdin: string,
): Promise<CmdIO> {
  const acc = empty();
  let items: string[] = [];
  if (cmd.hasIn) for (const w of cmd.items) items.push(...(await expandWord(ctx, w)));
  else items = [...ctx.session.positional];
  for (const it of items) {
    ctx.session.vars.set(cmd.var, it);
    try {
      merge(acc, await runScript(ctx, cmd.body, stdin));
    } catch (e) {
      if (e instanceof ShellControl && e.kind === "continue") {
        if (--e.n > 0) throw e;
        continue;
      }
      if (e instanceof ShellControl && e.kind === "break") {
        if (--e.n > 0) throw e;
        break;
      }
      throw e;
    }
  }
  return acc;
}

async function runWhile(
  ctx: ShellContext,
  cmd: Extract<Command, { type: "while" }>,
  stdin: string,
): Promise<CmdIO> {
  const acc = empty();
  let guard = 0;
  while (guard++ < 100000) {
    const c = await runScript(ctx, cmd.cond, stdin);
    acc.stderr += c.stderr;
    const go = cmd.until ? c.status !== 0 : c.status === 0;
    if (!go) break;
    try {
      merge(acc, await runScript(ctx, cmd.body, stdin));
    } catch (e) {
      if (e instanceof ShellControl && e.kind === "continue") {
        if (--e.n > 0) throw e;
        continue;
      }
      if (e instanceof ShellControl && e.kind === "break") {
        if (--e.n > 0) throw e;
        break;
      }
      throw e;
    }
  }
  return acc;
}

async function runCase(
  ctx: ShellContext,
  cmd: Extract<Command, { type: "case" }>,
  stdin: string,
): Promise<CmdIO> {
  const subject = await expandToString(ctx, cmd.word);
  for (const branch of cmd.cases) {
    for (const pat of branch.patterns) {
      const p = await expandToString(ctx, pat);
      if (patternToRegExp(p).test(subject)) return runScript(ctx, branch.body, stdin);
    }
  }
  return empty();
}

// ─── Redirections ─────────────────────────────────────────────────────────────

/** Apply input redirs to derive stdin, run `body`, then divert outputs per output redirs. */
async function withRedirs(
  ctx: ShellContext,
  redirs: Redirect[],
  stdin: string,
  body: (sin: string) => Promise<CmdIO>,
): Promise<CmdIO> {
  let sin = stdin;
  // Input redirections (last wins).
  for (const r of redirs) {
    try {
      if (r.op === "<")
        sin = await readText(
          ctx.fs,
          ctx.fs.resolve(ctx.session.cwd, await expandToString(ctx, r.target ?? [])),
        );
      else if (r.op === "<<<") sin = (await expandToString(ctx, r.target ?? [])) + "\n";
      else if (r.op === "<<") sin = r.here ?? "";
    } catch (e) {
      return { stdout: "", stderr: msg(e) + "\n", status: 1 };
    }
  }

  const io = await body(sin);

  // Output redirections (in order). `2>`/`2>>` arrive as op ">"/">>" with fd===2; `&>` is both streams.
  for (const r of redirs) {
    try {
      if (r.op === ">" || r.op === ">>" || r.op === "&>") {
        const target = ctx.fs.resolve(ctx.session.cwd, await expandToString(ctx, r.target ?? []));
        const append = r.op === ">>";
        const which = r.op === "&>" ? "both" : r.fd === 2 ? "stderr" : "stdout";
        const content =
          which === "both" ? io.stdout + io.stderr : which === "stderr" ? io.stderr : io.stdout;
        if (append) await ctx.fs.append(target, textBytes(content));
        else await ctx.fs.write(target, textBytes(content));
        if (which === "both") ((io.stdout = ""), (io.stderr = ""));
        else if (which === "stderr") io.stderr = "";
        else io.stdout = "";
      } else if (r.op === ">&") {
        const tgt = (await expandToString(ctx, r.target ?? [])).trim();
        if (tgt === "2")
          ((io.stderr += io.stdout), (io.stdout = "")); // 1>&2
        else if (tgt === "1") ((io.stdout += io.stderr), (io.stderr = "")); // 2>&1
      }
    } catch (e) {
      io.stderr += msg(e) + "\n";
      io.status = 1;
    }
  }
  return io;
}

function merge(acc: CmdIO, io: CmdIO): CmdIO {
  acc.stdout += io.stdout;
  acc.stderr += io.stderr;
  acc.status = io.status;
  return acc;
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Minimal shell-quote for re-emitting alias args. */
function shQuote(s: string): string {
  return /[^A-Za-z0-9_./-]/.test(s) ? `'${s.replace(/'/g, `'\\''`)}'` : s;
}
