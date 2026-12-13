// expand.ts — word expansion: parameter / command / arithmetic substitution, tilde, then (for unquoted
// results) word-splitting on IFS and pathname globbing. Quoted parts pass through whole.
//
// Ported from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/expand.ts` with ONE behavioral
// rewrite, called out here because it is the single largest portability change in the package:
// `$(( … ))` used to be evaluated by rewriting the expression into JavaScript and handing it to
// `Function(...)`. Cloudflare Workers forbid dynamic code generation outright (`EvalError: Code
// generation from strings disallowed`), so that shell arithmetic would have thrown on every use in the
// exact environment this package exists to serve. `evalArith` below is now a real tokenizer +
// precedence-climbing evaluator (see `arith.ts`) — no `eval`, no `Function`, and it fixes two bugs the
// regex-rewrite had along the way: an identifier inside a string-ish context could be clobbered, and
// integer division/modulo followed JS float semantics instead of truncating like the shell.

import type { ShellContext, Word, WordPart, ParamOp, Script } from "./types";
import { globToRegExp, patternToRegExp } from "./glob";
import { evalArith } from "./arith";

export { patternToRegExp, evalArith };

const IFS_RE = /[ \t\n]+/;
const GLOB_RE = /[*?[]/;

/** Expand a whole word to fields. `split`/`glob` default true (command args); pass false for assignment
 *  RHS, redirect targets, case words, and `for`-less heads where the shell does no splitting. */
export async function expandWord(
  ctx: ShellContext,
  word: Word,
  opts: { split?: boolean; glob?: boolean } = {},
): Promise<string[]> {
  const split = opts.split !== false;
  const glob = opts.glob !== false;

  // Tilde expansion: a leading unquoted `~` or `~/…` on the word → $HOME.
  const head = word[0];
  if (head && head.t === "lit" && !head.quoted && (head.v === "~" || head.v.startsWith("~/"))) {
    const home = ctx.session.vars.get("HOME") ?? "";
    word = [{ ...head, v: home + head.v.slice(1) }, ...word.slice(1)];
  }

  type Field = { buf: string; quoted: boolean; globbable: boolean };
  const fields: Field[] = [{ buf: "", quoted: false, globbable: false }];
  const last = () => fields[fields.length - 1]!;

  for (const part of word) {
    const quoted = "quoted" in part ? !!part.quoted : false;

    // $@ / $* splice into multiple fields when unquoted.
    if (part.t === "param" && (part.name === "@" || part.name === "*") && !part.op) {
      const pos = ctx.session.positional;
      if (quoted && part.name === "@") {
        // "$@" → one field per positional, joined to surrounding text on the edges.
        pos.forEach((p, i) => {
          if (i === 0) last().buf += p;
          else fields.push({ buf: p, quoted: true, globbable: false });
        });
        if (pos.length === 0) {
          /* nothing */
        }
        continue;
      }
      const joined = pos.join(" ");
      appendSplittable(joined);
      continue;
    }

    const value = await expandPart(ctx, part);
    if (quoted) {
      last().buf += value;
      last().quoted = true;
    } else if (split) {
      appendSplittable(
        value,
        part.t === "lit" || part.t === "param" || part.t === "cmd" || part.t === "arith",
      );
    } else {
      // no splitting, but unquoted globs still expand later
      last().buf += value;
      if (part.t === "lit" && GLOB_RE.test(value)) last().globbable = true;
    }
  }

  // Drop fields that are empty AND were never quoted (unquoted empty expansions vanish).
  let result = fields.filter((f) => f.buf !== "" || f.quoted);

  if (glob) {
    const expanded: string[] = [];
    for (const f of result) {
      if (f.globbable && GLOB_RE.test(f.buf)) expanded.push(...(await expandPathname(ctx, f.buf)));
      else expanded.push(f.buf);
    }
    return expanded;
  }
  return result.map((f) => f.buf);

  function appendSplittable(v: string, allow = true) {
    const hasGlob = GLOB_RE.test(v);
    if (!allow) {
      last().buf += v;
      return;
    }
    const pieces = v.split(IFS_RE);
    pieces.forEach((piece, i) => {
      if (i === 0) {
        last().buf += piece;
        if (hasGlob) last().globbable = true;
      } else {
        fields.push({ buf: piece, quoted: false, globbable: hasGlob });
      }
    });
  }
}

/** Expand a SINGLE word to exactly one string (no split/glob) — for assignments, redirect targets, etc. */
export async function expandToString(ctx: ShellContext, word: Word): Promise<string> {
  const out = await expandWord(ctx, word, { split: false, glob: false });
  return out.join("");
}

/** Expand one part to its string value (params, cmdsub, arith, literal). */
async function expandPart(ctx: ShellContext, part: WordPart): Promise<string> {
  switch (part.t) {
    case "lit":
      return part.v;
    case "arith":
      return String(evalArith(ctx, part.src));
    case "cmd": {
      const io = await ctx.runScript(part.script, "");
      ctx.session.status = io.status;
      return io.stdout.replace(/\n+$/, ""); // command substitution strips trailing newlines
    }
    case "param":
      return paramExpand(ctx, part);
    case "glob":
      return part.pattern;
  }
}

/** Resolve a parameter value, applying any ${…op…} operator. */
async function paramExpand(
  ctx: ShellContext,
  part: Extract<WordPart, { t: "param" }>,
): Promise<string> {
  const { session } = ctx;
  const name = part.name;
  const rawVal = specialOrVar(ctx, name);
  const isSet = rawVal !== undefined;
  const val = rawVal ?? "";

  // `set -u` — CHANGED from the original, which declared this "handled in expansion (throws)" in a
  // comment in exec.ts but never actually implemented it, so `-u` was silently inert. Referencing an
  // unset parameter with no default operator now throws; the executor turns that into a status-1
  // failure with a diagnostic, which is what a non-interactive shell does.
  if (!isSet && !part.op && ctx.session.options.has("u"))
    throw new Error(`${name}: unbound variable`);

  if (!part.op) return val;
  const argStr = async () => (part.arg ? await expandToString(ctx, part.arg) : "");

  switch (part.op) {
    case "len":
      return String(name === "@" || name === "*" ? session.positional.length : val.length);
    case ":-":
      return isSet && val !== "" ? val : await argStr();
    case "-":
      return isSet ? val : await argStr();
    case ":=":
    case "=": {
      const empty = part.op === ":=" ? val === "" : false;
      if (!isSet || empty) {
        const a = await argStr();
        session.vars.set(name, a);
        return a;
      }
      return val;
    }
    case ":+":
      return isSet && val !== "" ? await argStr() : "";
    case "+":
      return isSet ? await argStr() : "";
    case ":?":
    case "?":
      if (!isSet || (part.op === ":?" && val === ""))
        throw new Error(`${name}: ${(await argStr()) || "parameter null or not set"}`);
      return val;
    case "#":
    case "##":
      return stripAffix(val, await argStr(), "prefix", part.op === "##");
    case "%":
    case "%%":
      return stripAffix(val, await argStr(), "suffix", part.op === "%%");
    case "sub": {
      const spec = await argStr(); // "offset" or "offset:length"
      const [offS, lenS] = spec.split(":");
      let off = parseInt(offS ?? "0", 10) || 0;
      if (off < 0) off = Math.max(0, val.length + off);
      const len = lenS !== undefined ? parseInt(lenS, 10) : undefined;
      return len === undefined
        ? val.slice(off)
        : len < 0
          ? val.slice(off, val.length + len)
          : val.slice(off, off + len);
    }
    default:
      return val;
  }
}

/** Lookup a special param ($?, $#, $@, $*, $0, $1.., $$, $!, $-) or a normal variable. undefined = unset. */
function specialOrVar(ctx: ShellContext, name: string): string | undefined {
  const s = ctx.session;
  switch (name) {
    case "?":
      return String(s.status);
    case "#":
      return String(s.positional.length);
    case "@":
    case "*":
      return s.positional.join(" ");
    case "$":
      return "1"; // no real pid in the sandbox
    case "!":
      return s.lastBg ? String(s.lastBg) : "";
    case "-":
      return [...s.options].join("");
    case "0":
      return s.name;
  }
  if (/^[1-9][0-9]*$/.test(name)) return s.positional[parseInt(name, 10) - 1];
  return s.vars.has(name) ? s.vars.get(name)! : undefined;
}

/** ${VAR#pat} / ${VAR##pat} / ${VAR%pat} / ${VAR%%pat} — strip a glob-matched prefix/suffix. */
function stripAffix(val: string, pat: string, end: "prefix" | "suffix", longest: boolean): string {
  if (!pat) return val;
  const re = patternToRegExp(pat);
  if (end === "prefix") {
    const candidates: number[] = [];
    for (let i = val.length; i >= 0; i--) if (re.test(val.slice(0, i))) candidates.push(i);
    if (!candidates.length) return val;
    const cut = longest ? Math.max(...candidates) : Math.min(...candidates);
    return val.slice(cut);
  } else {
    const candidates: number[] = [];
    for (let i = 0; i <= val.length; i++) if (re.test(val.slice(i))) candidates.push(i);
    if (!candidates.length) return val;
    const cut = longest ? Math.min(...candidates) : Math.max(...candidates);
    return val.slice(0, cut);
  }
}

/** Re-export type for callers that pass a Script around. */
export type { Script };

/** Directory discovery is asynchronous: an uncached mounted directory is still a directory. */
async function expandPathname(ctx: ShellContext, pattern: string): Promise<string[]> {
  const slash = pattern.lastIndexOf("/");
  const dir = slash < 0 ? "" : pattern.slice(0, slash);
  const base = slash < 0 ? pattern : pattern.slice(slash + 1);
  const entries = await ctx.fs.readdir(ctx.fs.resolve(ctx.session.cwd, dir || "."));
  const re = globToRegExp(base);
  const matches = entries
    .filter((entry) => re.test(entry.name) && (!entry.name.startsWith(".") || base.startsWith(".")))
    .map((entry) => (dir ? `${dir}/${entry.name}` : entry.name))
    .sort((a, b) => a.localeCompare(b));
  return matches.length ? matches : [pattern];
}
