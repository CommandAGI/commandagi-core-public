import { normalizePath, pathWithin } from "@commandagi/fs-core";
import { readText, textBytes } from "./types";
// builtins-files.ts — file & directory coreutil builtins.
//
// Every command is a pure async function over a ShellContext: it reaches the filesystem ONLY through
// `ctx.fs` (whatever the caller bound — the VFS kernel, a Drive snapshot, `makeMemoryFs`) and uses
// `ctx.session.cwd` as the current directory. That indirection is the whole reason these can run in a
// Worker: there is no `fs` import to fail here, no path module, no platform. Paths the fs hands back
// are normalized with NO leading slash ("" = workspace root); to DISPLAY a path we prefix it with "/".
//
// Ported unchanged from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/builtins/files.ts`.

// `ls` owns its own `-a` flag — a POSIX flag a user types, not the UI's display preference — but it
// takes the DEFINITION of hidden from core, so the shell and the file browsers can never disagree
// about which names are hidden.
import { isDirectory, isHiddenName } from "@commandagi/primitives";
import { baseName, parentOf } from "./path";
import { globToRegExp } from "./glob";
import { fail, line, ok, type BuiltinFn, type CmdIO, type ShellContext } from "./types";

// ─── tiny helpers ───────────────────────────────────────────────────────────────

/** Format an absolute Drive path for display to the user (root "" → "/"). */
const disp = (abs: string): string => (abs === "" ? "/" : "/" + abs);

/** Join an absolute dir with a child segment (abs "" = root). */
const childPath = (abs: string, name: string): string => (abs === "" ? name : `${abs}/${name}`);

/** Split text into lines, remembering whether it ended in a newline (so we can round-trip exactly). */
function splitLines(text: string): { lines: string[]; trailingNL: boolean } {
  const trailingNL = text.endsWith("\n");
  const lines = text.split("\n");
  if (trailingNL) lines.pop();
  return { lines, trailingNL };
}
const joinLines = (lines: string[], trailingNL: boolean): string =>
  lines.join("\n") + (trailingNL && lines.length ? "\n" : "");

/** Argument parser: separates `-flags` (clustered short, `--long`, `--long=val`) from positionals.
 *  `value` is the set of SHORT flag chars that consume a value (`-n 5`, `-n5`, or `--n=5`). */
function parseArgs(
  args: string[],
  value: Set<string> = new Set(),
): { flags: Map<string, string | true>; pos: string[] } {
  const flags = new Map<string, string | true>();
  const pos: string[] = [];
  let noMore = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (noMore || a === "-" || !a.startsWith("-")) {
      pos.push(a);
      continue;
    }
    if (a === "--") {
      noMore = true;
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq >= 0) flags.set(a.slice(2, eq), a.slice(eq + 1));
      else flags.set(a.slice(2), true);
      continue;
    }
    const chars = a.slice(1);
    for (let j = 0; j < chars.length; j++) {
      const c = chars[j]!;
      if (value.has(c)) {
        const rest = chars.slice(j + 1);
        if (rest) flags.set(c, rest);
        else flags.set(c, args[++i] ?? "");
        break;
      }
      flags.set(c, true);
    }
  }
  return { flags, pos };
}

const numFlag = (v: string | true | undefined, dflt: number): number => {
  if (v === undefined || v === true) return dflt;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? dflt : n;
};

/** All file paths under a dir (recursive), skipping the synthetic `.keep` markers. */
async function walkFiles(ctx: ShellContext, abs: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await ctx.fs.readdir(abs)) {
    const child = childPath(abs, e.name);
    if (e.dir) out.push(...(await walkFiles(ctx, child)));
    else if (e.name !== ".keep") out.push(child);
  }
  return out;
}

/** Read the listed source paths (or stdin for "-" / no args) → [{name, text}] plus any errors. */
async function readSources(
  ctx: ShellContext,
  cmd: string,
  paths: string[],
  stdin: string,
): Promise<{ items: { name: string; text: string; bytes: Uint8Array }[]; errs: string[] }> {
  const items: { name: string; text: string; bytes: Uint8Array }[] = [];
  const errs: string[] = [];
  const srcs = paths.length ? paths : ["-"];
  for (const p of srcs) {
    if (p === "-") {
      items.push({ name: "-", text: stdin, bytes: textBytes(stdin) });
      continue;
    }
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    try {
      if (isDirectory((await ctx.fs.stat(abs)).type)) {
        errs.push(`${cmd}: ${p}: Is a directory`);
        continue;
      }
      const bytes = await ctx.fs.read(abs);
      items.push({ name: p, text: new TextDecoder().decode(bytes), bytes });
    } catch (e) {
      errs.push(`${cmd}: ${p}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { items, errs };
}

/** Build a CmdIO that may carry both stdout and stderr (partial-failure commands). */
const both = (stdout: string, stderr: string, status: number): CmdIO => ({
  stdout,
  stderr: stderr === "" || stderr.endsWith("\n") ? stderr : stderr + "\n",
  status,
});

const mutErr = (cmd: string, e: unknown): CmdIO =>
  fail(`${cmd}: ${e instanceof Error ? e.message : String(e)}`);

// ─── ls ─────────────────────────────────────────────────────────────────────────

const ls: BuiltinFn = async (ctx, args) => {
  const { flags, pos } = parseArgs(args);
  const long = flags.has("l");
  const all = flags.has("a");
  const one = flags.has("1") || long;
  const recurse = flags.has("R");
  void flags.has("F"); // -F: dirs already get a trailing slash below
  const paths = pos.length ? pos : ["."];

  const errs: string[] = [];
  const fileItems: string[] = [];
  const dirItems: { p: string; abs: string }[] = [];

  for (const p of paths) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    try {
      if (isDirectory((await ctx.fs.stat(abs)).type)) dirItems.push({ p, abs });
      else fileItems.push(p);
    } catch {
      errs.push(`ls: cannot access '${p}': No such file or directory`);
    }
  }

  const fmt = (e: { name: string; dir: boolean }) => e.name + (e.dir ? "/" : "");
  const fmtLong = async (e: { name: string; dir: boolean }, parent: string) => {
    const st = await ctx.fs.stat(ctx.fs.resolve(parent, e.name));
    return `${e.dir ? "drwxr-xr-x" : "-rw-r--r--"}  ${st.size}  ${new Date(st.mtime).toISOString()}  ${e.name}${e.dir ? "/" : ""}`;
  };

  const entriesFor = async (abs: string) => {
    const es = (await ctx.fs.readdir(abs)).filter((e) => all || !isHiddenName(e.name));
    return all ? [{ name: ".", dir: true }, { name: "..", dir: true }, ...es] : es;
  };
  const blockFor = async (abs: string): Promise<string> => {
    const es = await entriesFor(abs);
    if (long) return (await Promise.all(es.map((e) => fmtLong(e, abs)))).join("\n");
    if (one) return es.map(fmt).join("\n");
    return es.map(fmt).join("  ");
  };

  const labeled = paths.length > 1 || fileItems.length > 0 || recurse;
  const blocks: string[] = [];
  if (fileItems.length) {
    const es = fileItems.map((p) => ({ name: p, dir: false }));
    blocks.push(
      long
        ? (await Promise.all(es.map((e) => fmtLong(e, ctx.session.cwd)))).join("\n")
        : one
          ? es.map(fmt).join("\n")
          : es.map(fmt).join("  "),
    );
  }

  const emitDir = async (p: string, abs: string) => {
    const body = await blockFor(abs);
    blocks.push(labeled ? `${p}:\n${body}` : body);
    if (recurse) {
      for (const e of await ctx.fs.readdir(abs)) {
        if (e.dir && (all || !isHiddenName(e.name))) {
          const sub = childPath(abs, e.name);
          await emitDir(p === "." ? `./${e.name}` : `${p}/${e.name}`, sub);
        }
      }
    }
  };
  for (const d of dirItems) await emitDir(d.p, d.abs);

  const stdout = blocks.filter((b) => b !== "").join("\n\n");
  return both(line(stdout), errs.join("\n"), errs.length ? 1 : 0);
};

// ─── cat / tac / nl ───────────────────────────────────────────────────────────────

const cat: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, pos } = parseArgs(args);
  const number = flags.has("n");
  const showEnds = flags.has("E") || flags.has("A");
  const { items, errs } = await readSources(ctx, "cat", pos, stdin);
  let out = items.map((i) => i.text).join("");
  if (number || showEnds) {
    const { lines, trailingNL } = splitLines(out);
    const mapped = lines.map((l, i) => {
      const body = l + (showEnds ? "$" : "");
      return number ? `${String(i + 1).padStart(6)}\t${body}` : body;
    });
    out = joinLines(mapped, trailingNL);
  }
  return both(out, errs.join("\n"), errs.length ? 1 : 0);
};

const tac: BuiltinFn = async (ctx, args, stdin) => {
  const { items, errs } = await readSources(ctx, "tac", args, stdin);
  const out = items.map((i) => i.text).join("");
  const { lines } = splitLines(out);
  const rev = [...lines].reverse();
  return both(rev.length ? rev.join("\n") + "\n" : "", errs.join("\n"), errs.length ? 1 : 0);
};

const nl: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, pos } = parseArgs(args, new Set(["b", "w", "s"]));
  void flags;
  const { items, errs } = await readSources(ctx, "nl", pos, stdin);
  const out = items.map((i) => i.text).join("");
  const { lines, trailingNL } = splitLines(out);
  let n = 0;
  const mapped = lines.map((l) =>
    l.trim() === "" ? `       \t${l}` : `${String(++n).padStart(6)}\t${l}`,
  );
  return both(joinLines(mapped, trailingNL), errs.join("\n"), errs.length ? 1 : 0);
};

// ─── head / tail ──────────────────────────────────────────────────────────────────

const head: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, pos } = parseArgs(args, new Set(["n", "c"]));
  const byBytes = flags.has("c");
  const c = numFlag(flags.get("c"), 0);
  const n = numFlag(flags.get("n"), 10);
  const { items, errs } = await readSources(ctx, "head", pos, stdin);
  const multi = items.length > 1;
  const parts = items.map((it) => {
    let body: string;
    if (byBytes) body = new TextDecoder().decode(it.bytes.slice(0, c));
    else {
      const { lines, trailingNL } = splitLines(it.text);
      const sl = lines.slice(0, n);
      body =
        sl.length === lines.length
          ? joinLines(sl, trailingNL)
          : sl.join("\n") + (sl.length ? "\n" : "");
    }
    return multi && it.name !== "-" ? `==> ${it.name} <==\n${body}` : body;
  });
  return both(parts.join(multi ? "\n" : ""), errs.join("\n"), errs.length ? 1 : 0);
};

const tail: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, pos } = parseArgs(args, new Set(["n", "c"]));
  const byBytes = flags.has("c");
  const c = numFlag(flags.get("c"), 0);
  const nRaw = flags.get("n");
  const fromStart = typeof nRaw === "string" && nRaw.startsWith("+");
  const n = numFlag(typeof nRaw === "string" ? nRaw.replace(/^\+/, "") : nRaw, 10);
  if (flags.has("f") || flags.has("follow"))
    return followFile(ctx, pos, n, byBytes ? c : undefined);
  const { items, errs } = await readSources(ctx, "tail", pos, stdin);
  const multi = items.length > 1;
  const parts = items.map((it) => {
    let body: string;
    if (byBytes)
      body = new TextDecoder().decode(
        it.bytes.slice(
          typeof flags.get("c") === "string" && String(flags.get("c")).startsWith("+")
            ? Math.max(0, c - 1)
            : -c || it.bytes.length,
        ),
      );
    else {
      const { lines, trailingNL } = splitLines(it.text);
      const sl = fromStart
        ? lines.slice(Math.max(0, n - 1))
        : lines.slice(n === 0 ? lines.length : -n);
      body = joinLines(sl, trailingNL);
    }
    return multi && it.name !== "-" ? `==> ${it.name} <==\n${body}` : body;
  });
  return both(parts.join(multi ? "\n" : ""), errs.join("\n"), errs.length ? 1 : 0);
};

/** Follow an ordinary growing file using byte positions; decoding spans partial UTF-8 writes. */
async function followFile(
  ctx: ShellContext,
  paths: string[],
  lines: number,
  byteCount?: number,
): Promise<CmdIO> {
  if (paths.length !== 1 || paths[0] === "-") return fail("tail -f: exactly one file is required");
  if (!ctx.signal || !ctx.emitStdout)
    return fail("tail -f: host must supply cancellation and incremental output");
  const abs = ctx.fs.resolve(ctx.session.cwd, paths[0]!);
  let offset = 0;
  let decoder = new TextDecoder();
  const initial = await ctx.fs.read(abs);
  offset = initial.byteLength;
  let start = byteCount === undefined ? initial.length : Math.max(0, initial.length - byteCount);
  if (byteCount === undefined && lines > 0) {
    let remaining = lines;
    start = initial.length;
    if (initial[start - 1] === 10) start--;
    while (start > 0) {
      start--;
      if (initial[start] === 10 && --remaining === 0) {
        start++;
        break;
      }
    }
  }
  ctx.emitStdout(decoder.decode(initial.subarray(start), { stream: true }));
  while (!ctx.signal.aborted) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        ctx.signal!.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, 100);
      ctx.signal!.addEventListener("abort", finish, { once: true });
      if (ctx.signal!.aborted) finish();
    });
    if (ctx.signal.aborted) break;
    const st = await ctx.fs.stat(abs);
    // A store that reports no byte length gives `follow` nothing to compare an offset against, so the
    // tick is SKIPPED rather than read as "the file shrank to zero" — which a `?? 0` would say, and
    // which would reset the decoder and re-read from the start on every tick, forever.
    if (st.size === undefined) continue;
    if (st.size < offset) {
      offset = 0;
      decoder = new TextDecoder();
    }
    if (st.size > offset) {
      const bytes = await ctx.fs.read(abs, { offset, length: st.size - offset });
      offset += bytes.byteLength;
      const text = decoder.decode(bytes, { stream: true });
      if (text) ctx.emitStdout(text);
    }
  }
  return ok("", 130);
}

// ─── wc ─────────────────────────────────────────────────────────────────────────

const wc: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, pos } = parseArgs(args);
  const want = {
    l: flags.has("l"),
    w: flags.has("w"),
    c: flags.has("c"),
    m: flags.has("m"),
  };
  const none = !want.l && !want.w && !want.c && !want.m;
  if (none) want.l = want.w = want.c = true;
  const count = (text: string) => ({
    l: (text.match(/\n/g) || []).length,
    w: text.trim() === "" ? 0 : text.trim().split(/\s+/).length,
    c: textBytes(text).byteLength,
    m: [...text].length,
  });
  const fmtRow = (cn: ReturnType<typeof count>, name?: string) => {
    const cols: number[] = [];
    if (want.l) cols.push(cn.l);
    if (want.w) cols.push(cn.w);
    if (want.c) cols.push(cn.c);
    if (want.m) cols.push(cn.m);
    return cols.map((v) => String(v).padStart(7)).join(" ") + (name ? ` ${name}` : "");
  };

  const { items, errs } = await readSources(ctx, "wc", pos, stdin);
  const rows: string[] = [];
  const total = { l: 0, w: 0, c: 0, m: 0 };
  for (const it of items) {
    const cn = { ...count(it.text), c: it.bytes.byteLength };
    total.l += cn.l;
    total.w += cn.w;
    total.c += cn.c;
    total.m += cn.m;
    rows.push(fmtRow(cn, it.name === "-" ? undefined : it.name));
  }
  if (items.length > 1) rows.push(fmtRow(total, "total"));
  return both(rows.length ? rows.join("\n") + "\n" : "", errs.join("\n"), errs.length ? 1 : 0);
};

// ─── cp / mv ──────────────────────────────────────────────────────────────────────

async function copyOne(
  ctx: ShellContext,
  srcAbs: string,
  dstAbs: string,
  recursive: boolean,
): Promise<void> {
  const sourceStat = await ctx.fs.stat(srcAbs);
  if (srcAbs === dstAbs || (isDirectory(sourceStat.type) && pathWithin(normalizePath(dstAbs), normalizePath(srcAbs))))
    throw new Error("cannot copy a directory into itself");
  if (isDirectory(sourceStat.type)) {
    if (!recursive) throw new Error(`-r not specified; omitting directory '${disp(srcAbs)}'`);
    await ctx.fs.mkdir(dstAbs, { type: sourceStat.type });
    for (const child of await ctx.fs.readdir(srcAbs))
      await copyOne(ctx, childPath(srcAbs, child.name), childPath(dstAbs, child.name), true);
  } else {
    await ctx.fs.write(dstAbs, await ctx.fs.read(srcAbs), { type: sourceStat.type });
  }
}

const cp: BuiltinFn = async (ctx, args) => {
  const { flags, pos } = parseArgs(args);
  const recursive = flags.has("r") || flags.has("R");
  if (pos.length < 2) return fail("cp: missing destination file operand");
  const dst = pos[pos.length - 1]!;
  const srcs = pos.slice(0, -1);
  const dstAbs = ctx.fs.resolve(ctx.session.cwd, dst);
  const dstIsDir = ctx.fs.isDir(dstAbs);
  if (srcs.length > 1 && !dstIsDir) return fail(`cp: target '${dst}' is not a directory`);
  const errs: string[] = [];
  try {
    for (const s of srcs) {
      const srcAbs = ctx.fs.resolve(ctx.session.cwd, s);
      const target = dstIsDir ? childPath(dstAbs, baseName(srcAbs)) : dstAbs;
      try {
        await copyOne(ctx, srcAbs, target, recursive);
      } catch (e) {
        errs.push(`cp: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } catch (e) {
    return mutErr("cp", e);
  }
  return errs.length ? both("", errs.join("\n"), 1) : ok();
};

const mv: BuiltinFn = async (ctx, args) => {
  const { pos } = parseArgs(args);
  if (pos.length < 2) return fail("mv: missing destination file operand");
  const dst = pos[pos.length - 1]!;
  const srcs = pos.slice(0, -1);
  const dstAbs = ctx.fs.resolve(ctx.session.cwd, dst);
  const dstIsDir = ctx.fs.isDir(dstAbs);
  if (srcs.length > 1 && !dstIsDir) return fail(`mv: target '${dst}' is not a directory`);
  const errs: string[] = [];
  try {
    for (const s of srcs) {
      const srcAbs = ctx.fs.resolve(ctx.session.cwd, s);
      const target = dstIsDir ? childPath(dstAbs, baseName(srcAbs)) : dstAbs;
      try {
        await copyOne(ctx, srcAbs, target, true);
        await ctx.fs.remove(srcAbs, true);
      } catch (e) {
        errs.push(`mv: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } catch (e) {
    return mutErr("mv", e);
  }
  return errs.length ? both("", errs.join("\n"), 1) : ok();
};

// ─── rm / mkdir / rmdir / touch ─────────────────────────────────────────────────────

const rm: BuiltinFn = async (ctx, args) => {
  const { flags, pos } = parseArgs(args);
  const recursive = flags.has("r") || flags.has("R");
  const force = flags.has("f");
  if (pos.length === 0 && !force) return fail("rm: missing operand");
  const errs: string[] = [];
  for (const p of pos) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (!ctx.fs.exists(abs)) {
      if (!force) errs.push(`rm: cannot remove '${p}': No such file or directory`);
      continue;
    }
    if (ctx.fs.isDir(abs) && !recursive) {
      errs.push(`rm: cannot remove '${p}': Is a directory`);
      continue;
    }
    try {
      await ctx.fs.remove(abs, recursive);
    } catch (e) {
      if (!force) errs.push(`rm: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errs.length ? both("", errs.join("\n"), 1) : ok();
};

const mkdir: BuiltinFn = async (ctx, args) => {
  const { flags, pos } = parseArgs(args);
  const parents = flags.has("p");
  if (pos.length === 0) return fail("mkdir: missing operand");
  const errs: string[] = [];
  for (const p of pos) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (ctx.fs.exists(abs)) {
      if (ctx.fs.isDir(abs) && parents) continue;
      errs.push(`mkdir: cannot create directory '${p}': File exists`);
      continue;
    }
    if (!parents && !ctx.fs.isDir(parentOf(abs))) {
      errs.push(`mkdir: cannot create directory '${p}': No such file or directory`);
      continue;
    }
    try {
      await ctx.fs.mkdir(abs);
    } catch (e) {
      errs.push(`mkdir: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errs.length ? both("", errs.join("\n"), 1) : ok();
};

const rmdir: BuiltinFn = async (ctx, args) => {
  const { pos } = parseArgs(args);
  if (pos.length === 0) return fail("rmdir: missing operand");
  const errs: string[] = [];
  for (const p of pos) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (!ctx.fs.exists(abs)) {
      errs.push(`rmdir: failed to remove '${p}': No such file or directory`);
      continue;
    }
    if (!ctx.fs.isDir(abs)) {
      errs.push(`rmdir: failed to remove '${p}': Not a directory`);
      continue;
    }
    const children = ctx.fs.list(abs).filter((e) => e.name !== ".keep");
    if (children.length) {
      errs.push(`rmdir: failed to remove '${p}': Directory not empty`);
      continue;
    }
    try {
      await ctx.fs.remove(abs, true);
    } catch (e) {
      errs.push(`rmdir: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errs.length ? both("", errs.join("\n"), 1) : ok();
};

const touch: BuiltinFn = async (ctx, args) => {
  const { pos } = parseArgs(args);
  if (pos.length === 0) return fail("touch: missing file operand");
  const errs: string[] = [];
  for (const p of pos) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (ctx.fs.exists(abs)) continue; // can't bump mtime in this model; no-op when present
    try {
      await ctx.fs.write(abs, textBytes(""));
    } catch (e) {
      errs.push(`touch: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errs.length ? both("", errs.join("\n"), 1) : ok();
};

// ─── find ──────────────────────────────────────────────────────────────────────────

const find: BuiltinFn = (ctx, args) => {
  const paths: string[] = [];
  let name: string | undefined;
  let type: string | undefined;
  let maxdepth: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-name" || a === "-iname") name = args[++i];
    else if (a === "-type") type = args[++i];
    else if (a === "-maxdepth") maxdepth = numFlag(args[++i], Infinity);
    else if (a.startsWith("-"))
      continue; // unsupported predicate → ignore
    else paths.push(a);
  }
  if (paths.length === 0) paths.push(".");
  const re = name ? globToRegExp(name) : null;
  const matches = (abs: string, isDir: boolean) => {
    if (type === "f" && isDir) return false;
    if (type === "d" && !isDir) return false;
    if (re && !re.test(baseName(abs))) return false;
    return true;
  };
  const results: string[] = [];
  const errs: string[] = [];
  const rec = (abs: string, dispPath: string, depth: number) => {
    const isDir = ctx.fs.isDir(abs);
    if (matches(abs, isDir)) results.push(dispPath);
    if (isDir && depth < (maxdepth ?? Infinity)) {
      for (const e of ctx.fs.list(abs)) {
        if (e.name === ".keep") continue;
        const child = childPath(abs, e.name);
        const cdisp = dispPath === "." ? `./${e.name}` : `${dispPath}/${e.name}`;
        rec(child, cdisp, depth + 1);
      }
    }
  };
  for (const p of paths) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (!ctx.fs.exists(abs)) {
      errs.push(`find: '${p}': No such file or directory`);
      continue;
    }
    rec(abs, p, 0);
  }
  return both(
    results.length ? results.join("\n") + "\n" : "",
    errs.join("\n"),
    errs.length ? 1 : 0,
  );
};

// ─── basename / dirname / realpath ───────────────────────────────────────────────────

const basenameCmd: BuiltinFn = (_ctx, args) => {
  if (args.length === 0) return fail("basename: missing operand");
  let p = args[0]!.replace(/\/+$/, "");
  const suffix = args[1];
  const i = p.lastIndexOf("/");
  let nm = i < 0 ? p : p.slice(i + 1);
  if (nm === "") nm = "/";
  if (suffix && nm !== suffix && nm.endsWith(suffix)) nm = nm.slice(0, -suffix.length);
  return ok(nm + "\n");
};

const dirnameCmd: BuiltinFn = (_ctx, args) => {
  if (args.length === 0) return fail("dirname: missing operand");
  const p = args[0]!.replace(/\/+$/, "");
  const i = p.lastIndexOf("/");
  if (i < 0) return ok(".\n");
  if (i === 0) return ok("/\n");
  return ok(p.slice(0, i) + "\n");
};

const realpath: BuiltinFn = (ctx, args) => {
  if (args.length === 0) return fail("realpath: missing operand");
  const out = args.map((p) => disp(ctx.fs.resolve(ctx.session.cwd, p))).join("\n");
  return ok(out + "\n");
};

// ─── stat ──────────────────────────────────────────────────────────────────────────

const stat: BuiltinFn = async (ctx, args) => {
  const { pos } = parseArgs(args);
  if (pos.length === 0) return fail("stat: missing operand");
  const blocks: string[] = [];
  const errs: string[] = [];
  for (const p of pos) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (!ctx.fs.exists(abs)) {
      errs.push(`stat: cannot statx '${p}': No such file or directory`);
      continue;
    }
    const isDir = ctx.fs.isDir(abs);
    const size = isDir ? "-" : String((await ctx.fs.stat(abs)).size);
    blocks.push(`  File: ${disp(abs)}\n  Type: ${isDir ? "directory" : "file"}\n  Size: ${size}`);
  }
  return both(blocks.length ? blocks.join("\n") + "\n" : "", errs.join("\n"), errs.length ? 1 : 0);
};

// ─── du ────────────────────────────────────────────────────────────────────────────

const du: BuiltinFn = async (ctx, args) => {
  const { flags, pos } = parseArgs(args);
  const summary = flags.has("s");
  const human = flags.has("h");
  const paths = pos.length ? pos : ["."];
  const fmt = (bytes: number) => {
    if (human) {
      if (bytes < 1024) return String(bytes);
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
      return `${(bytes / 1024 / 1024).toFixed(1)}M`;
    }
    return String(Math.ceil(bytes / 1024)); // 1K blocks
  };
  const lines: string[] = [];
  const errs: string[] = [];

  const walk = async (abs: string, dispPath: string): Promise<number> => {
    let total = 0;
    for (const e of ctx.fs.list(abs)) {
      const child = childPath(abs, e.name);
      const cdisp = dispPath === "." ? `./${e.name}` : `${dispPath}/${e.name}`;
      if (e.dir) total += await walk(child, cdisp);
      // `?? 0` is `du`'s own answer, not a guess: a node with no byte length contributes nothing to a
      // byte TOTAL, which is exactly what du reports for a device or a stream.
      else if (e.name !== ".keep") total += (await ctx.fs.stat(child)).size ?? 0;
    }
    if (!summary && ctx.fs.isDir(abs)) lines.push(`${fmt(total)}\t${dispPath}`);
    return total;
  };

  for (const p of paths) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (!ctx.fs.exists(abs)) {
      errs.push(`du: cannot access '${p}': No such file or directory`);
      continue;
    }
    if (ctx.fs.isFile(abs)) {
      lines.push(`${fmt((await ctx.fs.stat(abs)).size ?? 0)}\t${p}`);
      continue;
    }
    const total = await walk(abs, p);
    if (summary) lines.push(`${fmt(total)}\t${p}`);
  }
  return both(lines.length ? lines.join("\n") + "\n" : "", errs.join("\n"), errs.length ? 1 : 0);
};

// ─── tree ────────────────────────────────────────────────────────────────────────────

const tree: BuiltinFn = (ctx, args) => {
  const { pos } = parseArgs(args);
  const start = pos[0] ?? ".";
  const abs = ctx.fs.resolve(ctx.session.cwd, start);
  if (!ctx.fs.exists(abs)) return fail(`${start} [error opening dir]`);
  const out: string[] = [start];
  let dirCount = 0;
  let fileCount = 0;
  const rec = (dirAbs: string, prefix: string) => {
    const entries = ctx.fs.list(dirAbs).filter((e) => e.name !== ".keep");
    entries.forEach((e, i) => {
      const last = i === entries.length - 1;
      out.push(`${prefix}${last ? "└── " : "├── "}${e.name}${e.dir ? "/" : ""}`);
      if (e.dir) {
        dirCount++;
        rec(childPath(dirAbs, e.name), prefix + (last ? "    " : "│   "));
      } else {
        fileCount++;
      }
    });
  };
  if (ctx.fs.isDir(abs)) rec(abs, "");
  out.push(
    "",
    `${dirCount} director${dirCount === 1 ? "y" : "ies"}, ${fileCount} file${fileCount === 1 ? "" : "s"}`,
  );
  return ok(out.join("\n") + "\n");
};

// ─── file ──────────────────────────────────────────────────────────────────────────

const fileCmd: BuiltinFn = async (ctx, args) => {
  const { pos } = parseArgs(args);
  if (pos.length === 0) return fail("file: missing operand");
  const lines: string[] = [];
  for (const p of pos) {
    const abs = ctx.fs.resolve(ctx.session.cwd, p);
    if (!ctx.fs.exists(abs)) {
      lines.push(`${p}: cannot open \`${p}' (No such file or directory)`);
      continue;
    }
    if (ctx.fs.isDir(abs)) {
      lines.push(`${p}: directory`);
      continue;
    }
    const text = await readText(ctx.fs, abs);
    lines.push(`${p}: ${guessType(p, text)}`);
  }
  return ok(lines.join("\n") + "\n");
};

function guessType(name: string, text: string): string {
  if (text === "") return "empty";
  const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();
  if (text.startsWith("#!")) return "script text executable";
  if (ext === "json" || (/^[\s]*[[{]/.test(text) && tryJson(text))) return "JSON data";
  if (ext === "md" || ext === "markdown") return "ASCII text";
  if (ext === "html" || /^\s*<(!doctype|html)/i.test(text)) return "HTML document text";
  if (ext === "xml" || /^\s*<\?xml/i.test(text)) return "XML document text";
  if (ext === "csv") return "CSV text";
  // eslint-disable-next-line no-control-regex
  const nonPrintable = /[\x00-\x08\x0e-\x1f]/.test(text);
  return nonPrintable ? "data" : "ASCII text";
}
function tryJson(t: string): boolean {
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

// ─── registry ──────────────────────────────────────────────────────────────────────

export const fileBuiltins: Record<string, BuiltinFn> = {
  ls,
  cat,
  tac,
  nl,
  head,
  tail,
  wc,
  cp,
  mv,
  rm,
  mkdir,
  rmdir,
  touch,
  find,
  basename: basenameCmd,
  dirname: dirnameCmd,
  realpath,
  stat,
  du,
  tree,
  file: fileCmd,
};
