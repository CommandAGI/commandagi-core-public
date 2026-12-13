import { isDirectory } from "@commandagi/fs-core";
import { readText, textBytes } from "./types";
// builtins-core.ts — the shell's own builtins (state, control, environment) + a few small utils.
// File ops live in builtins-files.ts and text filters in builtins-text.ts; this is everything that
// touches the session, plus the `node`/`python`/`js` bridges to a real code runtime.
//
// Ported from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/builtins/core.ts`. CHANGED for
// server-safety: the browser original's `js` builtin called `ctx.evalJs`, a hook that could only ever
// reach the page's own JS engine. That hook is gone. In its place the three interpreter builtins
// (`node`, `python`/`python3`, `js`) all route to `ctx.exec(language, source)` — the generalized hook
// the caller wires to a code sandbox (`run_code`). When no runtime is wired they fail with a clear
// message instead of crashing, so the shell is fully usable without one.

import {
  ShellControl,
  ok,
  fail,
  line,
  type BuiltinFn,
  type ShellContext,
  type CmdIO,
} from "./types";
import { formatDate } from "@commandagi/primitives/format";
import { evalArith, expandWord } from "./expand";
import { parse } from "./parser";

const display = (abs: string) => "/" + abs;

export const coreBuiltins: Record<string, BuiltinFn> = {
  ":": () => ok(),
  true: () => ok("", 0),
  false: () => ok("", 1),

  echo: (_ctx, args) => {
    let nl = true;
    let interpret = false;
    let i = 0;
    while (
      args[i] === "-n" ||
      args[i] === "-e" ||
      args[i] === "-E" ||
      args[i] === "-ne" ||
      args[i] === "-en"
    ) {
      if (args[i]!.includes("n")) nl = false;
      if (args[i]!.includes("e")) interpret = true;
      if (args[i] === "-E") interpret = false;
      i++;
    }
    let s = args.slice(i).join(" ");
    if (interpret)
      s = s
        .replace(/\\n/g, "\n")
        .replace(/\\t/g, "\t")
        .replace(/\\r/g, "\r")
        .replace(/\\\\/g, "\\")
        .replace(/\\0/g, "\0");
    return ok(s + (nl ? "\n" : ""));
  },

  pwd: (ctx) => ok(display(ctx.session.cwd) + "\n"),

  cd: async (ctx, args) => {
    const target = args[0];
    let dest: string;
    if (!target || target === "~") dest = ctx.session.rootPath;
    else if (target === "-") dest = ctx.session.dirs[1] ?? ctx.session.cwd;
    else dest = ctx.fs.resolve(ctx.session.cwd, target);
    try {
      if (!isDirectory((await ctx.fs.stat(dest)).type))
        return fail(`cd: ${target}: Not a directory`);
    } catch {
      return fail(`cd: ${target}: No such file or directory`);
    }
    ctx.session.dirs[0] = dest;
    ctx.session.cwd = dest;
    return ok();
  },

  clear: (ctx) => {
    ctx.requestClear?.();
    return ok();
  },

  echo_err: () => ok(),

  export: (ctx, args) => {
    if (args.length === 0 || args[0] === "-p") {
      const lines = [...ctx.session.exported]
        .sort()
        .map((n) => `export ${n}="${ctx.session.vars.get(n) ?? ""}"`);
      return ok(lines.join("\n") + (lines.length ? "\n" : ""));
    }
    for (const a of args) {
      const eq = a.indexOf("=");
      if (eq >= 0) {
        const n = a.slice(0, eq);
        ctx.session.vars.set(n, a.slice(eq + 1));
        ctx.session.exported.add(n);
      } else ctx.session.exported.add(a);
    }
    return ok();
  },

  unset: (ctx, args) => {
    for (const a of args) {
      if (a === "-f") continue;
      ctx.session.vars.delete(a);
      ctx.session.exported.delete(a);
      ctx.session.functions.delete(a);
    }
    return ok();
  },

  env: (ctx, args) => listEnv(ctx, args),
  printenv: (ctx, args) => {
    if (args[0])
      return ok(line(ctx.session.vars.get(args[0]) ?? ""), ctx.session.vars.has(args[0]) ? 0 : 1);
    return listEnv(ctx, []);
  },

  set: (ctx, args) => {
    if (args.length === 0) {
      const lines = [...ctx.session.vars.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([k, v]) => `${k}=${v}`);
      return ok(lines.join("\n") + (lines.length ? "\n" : ""));
    }
    let i = 0;
    for (; i < args.length; i++) {
      const a = args[i]!;
      if (a === "--") {
        i++;
        break;
      }
      if (a === "-o" || a === "+o") {
        const opt = args[++i];
        if (opt) a === "-o" ? ctx.session.options.add(opt) : ctx.session.options.delete(opt);
        continue;
      }
      if (a[0] === "-" || a[0] === "+") {
        for (const ch of a.slice(1))
          a[0] === "-" ? ctx.session.options.add(ch) : ctx.session.options.delete(ch);
        continue;
      }
      break;
    }
    if (i < args.length || args.includes("--")) ctx.session.positional = args.slice(i);
    return ok();
  },

  shift: (ctx, args) => {
    const n = args[0] ? parseInt(args[0], 10) || 1 : 1;
    ctx.session.positional = ctx.session.positional.slice(n);
    return ok();
  },

  alias: (ctx, args) => {
    if (args.length === 0) {
      const lines = [...ctx.session.aliases.entries()].sort().map(([k, v]) => `alias ${k}='${v}'`);
      return ok(lines.join("\n") + (lines.length ? "\n" : ""));
    }
    for (const a of args) {
      const eq = a.indexOf("=");
      if (eq > 0) ctx.session.aliases.set(a.slice(0, eq), unquote(a.slice(eq + 1)));
      else {
        const v = ctx.session.aliases.get(a);
        if (v === undefined) return fail(`alias: ${a}: not found`, 1);
        return ok(`alias ${a}='${v}'\n`);
      }
    }
    return ok();
  },
  unalias: (ctx, args) => {
    for (const a of args) ctx.session.aliases.delete(a);
    return ok();
  },

  type: (ctx, args) => typeOf(ctx, args, "type"),
  which: (ctx, args) => typeOf(ctx, args, "which"),
  command: async (ctx, args, stdin) => {
    let i = 0;
    while (args[i]?.startsWith("-")) i++;
    const name = args[i];
    if (!name) return ok();
    const b = ctx.builtins.get(name);
    if (b) return b(ctx, args.slice(i + 1), stdin);
    return fail(`command: ${name}: not found`, 127);
  },

  help: () => ok(HELP + "\n"),
  history: (ctx) =>
    ok(ctx.session.history.map((h, i) => `${String(i + 1).padStart(4)}  ${h}`).join("\n") + "\n"),

  source: (ctx, args, stdin) => sourceFile(ctx, args, stdin),
  ".": (ctx, args, stdin) => sourceFile(ctx, args, stdin),

  eval: async (ctx, args, stdin) => {
    const src = args.join(" ");
    if (!src.trim()) return ok();
    try {
      return await ctx.runScript(parse(src), stdin);
    } catch (e) {
      return fail(`eval: ${msg(e)}`, 2);
    }
  },

  exit: (ctx, args) => {
    throw new ShellControl("exit", args[0] ? parseInt(args[0], 10) || 0 : ctx.session.status);
  },
  return: (ctx, args) => {
    throw new ShellControl("return", args[0] ? parseInt(args[0], 10) || 0 : ctx.session.status);
  },
  break: (_ctx, args) => {
    throw new ShellControl("break", Math.max(1, args[0] ? parseInt(args[0], 10) || 1 : 1));
  },
  continue: (_ctx, args) => {
    throw new ShellControl("continue", Math.max(1, args[0] ? parseInt(args[0], 10) || 1 : 1));
  },

  let: (ctx, args) => {
    let last = 0;
    for (const a of args) last = evalArith(ctx, a);
    return ok("", last !== 0 ? 0 : 1);
  },

  declare: (ctx, args) => assignLike(ctx, args),
  typeset: (ctx, args) => assignLike(ctx, args),
  local: (ctx, args) => assignLike(ctx, args),
  readonly: (ctx, args) => assignLike(ctx, args),

  read: (ctx, args, stdin) => {
    let i = 0;
    let raw = false;
    while (args[i]?.startsWith("-")) {
      if (args[i] === "-r") raw = true;
      if (args[i] === "-p") i++; // skip prompt arg
      i++;
    }
    const names = args.slice(i);
    const nl = stdin.indexOf("\n");
    if (stdin === "") return ok("", 1);
    const lineStr = nl === -1 ? stdin : stdin.slice(0, nl);
    const valLine = raw ? lineStr : lineStr.replace(/\\(.)/g, "$1");
    if (names.length === 0) {
      ctx.session.vars.set("REPLY", valLine);
      return ok();
    }
    const parts = valLine.split(/\s+/).filter(Boolean);
    names.forEach((n, idx) => {
      ctx.session.vars.set(
        n,
        idx === names.length - 1 ? parts.slice(idx).join(" ") : (parts[idx] ?? ""),
      );
    });
    return ok();
  },

  test: (ctx, args) => testCmd(ctx, args),
  "[": (ctx, args) => {
    if (args[args.length - 1] !== "]") return fail("[: missing `]'", 2);
    return testCmd(ctx, args.slice(0, -1));
  },

  sleep: async (_ctx, args) => {
    const sec = Math.min(5, Math.max(0, parseFloat(args[0] ?? "0") || 0));
    await new Promise((r) => setTimeout(r, sec * 1000));
    return ok();
  },

  date: (ctx, args) => {
    const d = new Date();
    if (args[0]?.startsWith("+")) return ok(line(strftime(ctx, d, args[0].slice(1))));
    return ok(d.toString() + "\n");
  },
  whoami: () => ok("you\n"),
  hostname: () => ok("commandagi-sandbox\n"),
  uname: (_ctx, args) =>
    ok((args.includes("-a") ? "CommandAGI serverless-shell js" : "CommandAGI") + "\n"),
  id: () => ok("uid=1000(you) gid=1000(you)\n"),

  open: (ctx, args) => {
    const p = args[0];
    if (!p) return fail("open: missing file");
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    const fid = ctx.fs.fileId(abs);
    if (!fid) return fail(`open: no such file: ${p}`);
    ctx.openFile?.(fid);
    return ok(`opening ${p}…\n`);
  },

  // ─── code runtimes: node / python / js ─────────────────────────────────────────
  // Each reads its program from `-c <src>`, from a script-file argument, or (failing both) from stdin,
  // then hands (language, source) to the wired `exec` sandbox. `js` is kept for source-compat with the
  // old browser shell but now means "run JavaScript in the sandbox" like the others, not "eval in this
  // page." With no runtime wired, every one fails cleanly — never throws.
  node: (ctx, args, stdin) => runCode(ctx, "node", args, stdin),
  python: (ctx, args, stdin) => runCode(ctx, "python", args, stdin),
  python3: (ctx, args, stdin) => runCode(ctx, "python", args, stdin),
  js: (ctx, args, stdin) => runCode(ctx, "javascript", args, stdin),

  man: (ctx, args, stdin) => ctx.builtins.get("help")!(ctx, args, stdin),

  pushd: (ctx, args) => {
    const p = args[0];
    if (p) {
      const abs = ctx.fs.resolve(ctx.session.cwd, p);
      if (!ctx.fs.isDir(abs)) return fail(`pushd: ${p}: Not a directory`);
      ctx.session.dirs.unshift(abs);
      ctx.session.cwd = abs;
    } else if (ctx.session.dirs.length > 1) {
      [ctx.session.dirs[0], ctx.session.dirs[1]] = [ctx.session.dirs[1]!, ctx.session.dirs[0]!];
      ctx.session.cwd = ctx.session.dirs[0]!;
    }
    return ok(ctx.session.dirs.map(display).join(" ") + "\n");
  },
  popd: (ctx) => {
    if (ctx.session.dirs.length < 2) return fail("popd: directory stack empty");
    ctx.session.dirs.shift();
    ctx.session.cwd = ctx.session.dirs[0]!;
    return ok(ctx.session.dirs.map(display).join(" ") + "\n");
  },
  dirs: (ctx) => ok(ctx.session.dirs.map(display).join(" ") + "\n"),
};

// remove the stub
delete (coreBuiltins as Record<string, unknown>).echo_err;

// ─── helpers ───────────────────────────────────────────────────────────────────

function listEnv(ctx: ShellContext, args: string[]): CmdIO {
  // `env CMD` form: run command with assignments — pragmatic: ignore assignments, run the rest.
  const names = ctx.session.exported.size
    ? [...ctx.session.exported]
    : [...ctx.session.vars.keys()];
  const lines = names.sort().map((n) => `${n}=${ctx.session.vars.get(n) ?? ""}`);
  void args;
  return ok(lines.join("\n") + (lines.length ? "\n" : ""));
}

function assignLike(ctx: ShellContext, args: string[]): CmdIO {
  for (const a of args) {
    if (a.startsWith("-")) continue;
    const eq = a.indexOf("=");
    if (eq > 0) ctx.session.vars.set(a.slice(0, eq), unquote(a.slice(eq + 1)));
  }
  return ok();
}

async function sourceFile(ctx: ShellContext, args: string[], stdin: string): Promise<CmdIO> {
  const p = args[0];
  if (!p) return fail("source: filename argument required", 2);
  try {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    const text = await readText(ctx.fs, abs);
    const saved = ctx.session.positional;
    if (args.length > 1) ctx.session.positional = args.slice(1);
    try {
      return await ctx.runScript(parse(text), stdin);
    } finally {
      ctx.session.positional = saved;
    }
  } catch (e) {
    return fail(`source: ${msg(e)}`, 1);
  }
}

function typeOf(ctx: ShellContext, args: string[], mode: "type" | "which"): CmdIO {
  const out: string[] = [];
  let status = 0;
  for (const n of args) {
    if (ctx.session.aliases.has(n))
      out.push(mode === "which" ? n : `${n} is aliased to \`${ctx.session.aliases.get(n)}'`);
    else if (ctx.session.functions.has(n)) out.push(mode === "which" ? n : `${n} is a function`);
    else if (ctx.builtins.has(n)) out.push(mode === "which" ? n : `${n} is a shell builtin`);
    else {
      out.push(mode === "which" ? "" : `${n}: not found`);
      status = 1;
    }
  }
  return {
    stdout: out.filter(Boolean).join("\n") + (out.some(Boolean) ? "\n" : ""),
    stderr: "",
    status,
  };
}

function testCmd(ctx: ShellContext, a: string[]): CmdIO {
  const f = ctx.fs;
  const cwd = ctx.session.cwd;
  const truth = (b: boolean): CmdIO => ok("", b ? 0 : 1);
  if (a.length === 0) return truth(false);
  if (a.length === 1) return truth(a[0] !== "");
  if (a.length === 2) {
    const [op, x] = a;
    if (op === "!") return truth(x === "");
    const abs = f.resolve(cwd, x!);
    switch (op) {
      case "-e":
        return truth(f.exists(abs));
      case "-f":
        return truth(f.isFile(abs));
      case "-d":
        return truth(f.isDir(abs));
      case "-s":
        return truth(f.isFile(abs)); // size>0 not cheaply known → existence
      case "-z":
        return truth(x === "");
      case "-n":
        return truth(x !== "");
      case "-r":
      case "-w":
      case "-x":
        return truth(f.exists(abs));
    }
    return truth(false);
  }
  if (a.length === 3) {
    const [x, op, y] = a as [string, string, string];
    switch (op) {
      case "=":
      case "==":
        return truth(x === y);
      case "!=":
        return truth(x !== y);
      case "-eq":
        return truth(Number(x) === Number(y));
      case "-ne":
        return truth(Number(x) !== Number(y));
      case "-lt":
        return truth(Number(x) < Number(y));
      case "-le":
        return truth(Number(x) <= Number(y));
      case "-gt":
        return truth(Number(x) > Number(y));
      case "-ge":
        return truth(Number(x) >= Number(y));
    }
    if (x === "!") {
      const inner = testCmd(ctx, a.slice(1));
      return truth(inner.status !== 0);
    }
  }
  // a && b / a || b style (-a / -o)
  const ai = a.indexOf("-a");
  const oi = a.indexOf("-o");
  if (ai > 0)
    return truth(
      testCmd(ctx, a.slice(0, ai)).status === 0 && testCmd(ctx, a.slice(ai + 1)).status === 0,
    );
  if (oi > 0)
    return truth(
      testCmd(ctx, a.slice(0, oi)).status === 0 || testCmd(ctx, a.slice(oi + 1)).status === 0,
    );
  return truth(false);
}

/**
 * `%A` IS A LOCALE-DEPENDENT SPECIFIER, AND ITS DEFAULT IS THE C LOCALE — not the machine's.
 *
 * POSIX says `strftime`'s `%A`/`%a`/`%B`/`%b` come from `LC_TIME`, and that an unset/`C`/`POSIX`
 * `LC_TIME` means the C locale, whose weekday names are these English ones. This shipped as
 * `d.toLocaleDateString(undefined, { weekday: "long" })`, which is neither: it reads the *host's*
 * ambient locale, so `date +%A` printed `lunes` on a Spanish workstation and `Monday` in CI, for a shell
 * whose `%Y`/`%m`/`%d` are ASCII either way. That is a correctness bug rather than a cosmetic one,
 * because `date +%A` output gets piped into `case`/`test` comparisons inside scripts — and this
 * package's own oracle suite pins the system side to `LC_ALL=C` (`coreutils-oracle.test.ts`), so the two
 * would have disagreed on any non-English box.
 *
 * The fix is therefore NOT "thread the viewer's locale in". A shell has no viewer; it has an
 * environment, and this is a real invariant default in the sense .old/docs/product/I18N.md §4 blesses (the
 * same category as the KG extractors' explicit tag: output that is DATA, whose formatting must not
 * depend on who ran the job). A user who genuinely wants localized weekday names says so the POSIX way,
 * by exporting `LC_TIME`/`LC_ALL`/`LANG`, and then {@link weekdayName} honours it through the shared
 * formatter.
 */
const C_WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** 1970-01-04T00:00:00Z was a Sunday: the anchor that turns a weekday INDEX back into a nameable date. */
const SUNDAY_UTC_MS = Date.UTC(1970, 0, 4);
const DAY_MS = 86_400_000;

/**
 * The `LC_TIME` category as a BCP-47 tag, or `null` for the C locale (unset, `C`, `POSIX`, `C.UTF-8`).
 * POSIX precedence: `LC_ALL` overrides the category, which overrides `LANG`.
 */
function timeLocaleTag(ctx: ShellContext): string | null {
  const v = ctx.session.vars;
  const name = (v.get("LC_ALL") || v.get("LC_TIME") || v.get("LANG") || "").trim();
  if (!name || name === "C" || name === "POSIX" || name.startsWith("C.")) return null;
  // `es_ES.UTF-8@euro` → `es-ES`. A codeset and a modifier are POSIX-only decorations with no BCP-47
  // equivalent; anything that does not survive as a plausible tag falls back to the C locale rather
  // than being handed to Intl, which would throw a RangeError and take down the whole `date` builtin.
  const tag = (name.split(/[.@]/)[0] ?? "").replace(/_/g, "-");
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag) ? tag : null;
}

/** `%A` — the weekday NAME, per {@link C_WEEKDAY_NAMES}. */
function weekdayName(ctx: ShellContext, d: Date): string {
  const tag = timeLocaleTag(ctx);
  if (!tag) return C_WEEKDAY_NAMES[d.getDay()] ?? "";
  // The locale supplies the NAME; the host-local calendar supplies the INDEX (`d.getDay()`), exactly as
  // `%d` uses `d.getDate()`. Re-anchoring on a known UTC Sunday is what keeps those two consistent — ask
  // Intl to format `d` itself in some other zone and `%A` can name a different day than `%d` numbers,
  // which is a worse bug than the one being fixed.
  const ref = new Date(SUNDAY_UTC_MS + d.getDay() * DAY_MS);
  return formatDate(ref, { locale: tag, timeZone: "UTC" }, "weekdayLong");
}

function strftime(ctx: ShellContext, d: Date, fmt: string): string {
  const p2 = (n: number) => String(n).padStart(2, "0");
  return fmt.replace(/%[YmdHMSjA%]/g, (t) => {
    switch (t) {
      case "%Y":
        return String(d.getFullYear());
      case "%m":
        return p2(d.getMonth() + 1);
      case "%d":
        return p2(d.getDate());
      case "%H":
        return p2(d.getHours());
      case "%M":
        return p2(d.getMinutes());
      case "%S":
        return p2(d.getSeconds());
      case "%A":
        return weekdayName(ctx, d);
      case "%%":
        return "%";
      default:
        return t;
    }
  });
}

/** Read a code builtin's program (from `-c src`, a file arg, or stdin), run it through `ctx.exec`. */
async function runCode(
  ctx: ShellContext,
  language: string,
  args: string[],
  stdin: string,
): Promise<CmdIO> {
  let source: string | null = null;
  const scriptArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-c") {
      source = args[++i] ?? "";
    } else if (a.startsWith("-")) {
      continue; // ignore other interpreter flags (-u, -O, …) — the sandbox owns real flag handling
    } else if (source === null && scriptArgs.length === 0) {
      // First bare token is a script path to read from the fs.
      try {
        source = await readText(ctx.fs, ctx.fs.resolve(ctx.session.cwd, a));
      } catch {
        return fail(`${language}: can't open file '${a}': No such file or directory`, 2);
      }
    } else {
      scriptArgs.push(a);
    }
  }
  if (source === null) source = stdin; // no -c and no file → read the program from stdin
  if (!ctx.exec) {
    return fail(
      `${language}: no code runtime is wired into this shell (this environment can run shell builtins, ` +
        `but not ${language} — launch a computer, or configure a code sandbox)`,
      127,
    );
  }
  try {
    const res = await ctx.exec(language, source);
    return { stdout: res.stdout, stderr: res.stderr, status: res.status };
  } catch (e) {
    return fail(`${language}: ${msg(e)}`, 1);
  }
}

function unquote(s: string): string {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
    return s.slice(1, -1);
  return s;
}
function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Avoid an unused-import error on expandWord (kept for future builtins that need word expansion).
void expandWord;

const HELP = [
  "CommandAGI serverless shell — a real POSIX-ish shell over your files (no machine needed).",
  "Pipes | , redirection > >> < << , && || ; , $(...) , ${VAR} , $((...)) , globs *?[], if/for/while/case,",
  "functions, and ~90 builtins (ls cat grep sed awk sort cut tr find xargs … and shell builtins).",
  "`node`/`python`/`js` run source through the wired code sandbox. For native binaries, launch a computer.",
].join("\n");
