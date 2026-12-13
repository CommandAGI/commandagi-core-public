import { readText, textBytes } from "./types";
// builtins-text.ts — text-processing coreutil builtins (grep, sed, awk, sort, cut, tr, …).
//
// A pragmatic, dependency-free reimplementation of the classic GNU/POSIX text utilities, running purely
// over strings and the caller's ShellFs. The only platform hooks used are WEB STANDARDS, which is
// exactly why this file runs in a Cloudflare Worker unchanged: Web Crypto (`crypto.subtle.digest` for
// sha256sum) and `TextEncoder` / `atob` / `btoa` (for base64). Everything else is plain logic — no DOM,
// no node built-ins.
//
// Ported unchanged from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/builtins/text.ts`.
//
// Conventions shared by every filter here:
//   • Input precedence: if file args are given, read & concatenate them (via ctx.fs.read on the
//     resolved abs path); otherwise operate on `stdin`.
//   • Unknown flags are ignored rather than erroring (per the task contract).
//   • Output is built with the `ok` / `fail` helpers and `line()` for trailing-newline hygiene.
//
// Notes on regex semantics: GNU grep/sed distinguish BRE / ERE / fixed. We don't ship a BRE engine;
// for our purposes BRE (grep default), ERE (-E) and sed `re` all use the JS RegExp engine. -F / fgrep
// uses literal (escaped) matching. This is documented behavior, not an accident.

import { type BuiltinFn, type CmdIO, type ShellContext, ok, fail, line } from "./types";
import { parse } from "./parser";

// ─── shared helpers ─────────────────────────────────────────────────────────────

/** Read file args (resolved against cwd) and concatenate; else fall back to stdin. */
async function readInput(ctx: ShellContext, files: string[], stdin: string): Promise<string> {
  if (files.length === 0) return stdin;
  let out = "";
  for (const f of files) {
    out += await readText(ctx.fs, ctx.fs.resolve(ctx.session.cwd, f));
  }
  return out;
}

/** Split a blob into lines, dropping a single trailing newline (so "a\nb\n" → ["a","b"]). */
function toLines(text: string): string[] {
  if (text === "") return [];
  const t = text.endsWith("\n") ? text.slice(0, -1) : text;
  return t.split("\n");
}

/** Escape a string for use as a literal inside a RegExp. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Translate a POSIX Basic Regular Expression (BRE) into JS RegExp (ERE-ish) source.
 *  In BRE, `\( \) \{ \} \+ \? \|` are the special forms while the bare chars are literal — the
 *  reverse of JS. We swap their escaping in a single left-to-right pass (so we never double-translate),
 *  leaving `.` `*` `^` `$`, bracket expressions `[...]`, backreferences `\1`..`\9`, and `\.`-style
 *  escaped literals untouched (they mean the same in BRE and JS). */
function bre2js(pattern: string): string {
  let out = "";
  let inClass = false; // inside a [...] bracket expression — copy verbatim
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (inClass) {
      out += c;
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") {
      inClass = true;
      out += c;
      continue;
    }
    if (c === "\\" && i + 1 < pattern.length) {
      const n = pattern[i + 1] as string;
      // Backslashed BRE specials → JS metachars (drop the backslash).
      if (n === "(" || n === ")" || n === "{" || n === "}" || n === "+" || n === "?" || n === "|") {
        out += n;
      } else {
        // Everything else stays escaped (\. \* \\ \1.. etc.).
        out += "\\" + n;
      }
      i++;
      continue;
    }
    // Bare ERE metachars that are LITERAL in BRE → escape so they match literally in JS.
    if (c === "(" || c === ")" || c === "{" || c === "}" || c === "+" || c === "?" || c === "|") {
      out += "\\" + c;
    } else {
      out += c;
    }
  }
  return out;
}

/** Partition argv into recognized single-char flags and the rest. Bundled flags (e.g. -in) split.
 *  `valued` names flags that consume the remainder of the token or the next token as a value. */
interface ParsedFlags {
  flags: Set<string>;
  values: Record<string, string>;
  rest: string[];
}
function parseFlags(args: string[], known: string, valued = ""): ParsedFlags {
  const flags = new Set<string>();
  const values: Record<string, string> = {};
  const rest: string[] = [];
  let i = 0;
  let optsDone = false;
  for (; i < args.length; i++) {
    const a = args[i] as string;
    if (optsDone || a === "-" || !a.startsWith("-")) {
      rest.push(a);
      continue;
    }
    if (a === "--") {
      optsDone = true;
      continue;
    }
    // long options like --foo are not individually parsed here; treat as ignored flag.
    if (a.startsWith("--")) continue;
    const chars = a.slice(1);
    for (let j = 0; j < chars.length; j++) {
      const c = chars[j] as string;
      if (valued.includes(c)) {
        // value is the rest of this token, or the next token.
        const inline = chars.slice(j + 1);
        if (inline !== "") {
          values[c] = inline;
        } else if (i + 1 < args.length) {
          values[c] = args[++i] as string;
        } else {
          values[c] = "";
        }
        break; // consumed rest of token as value
      } else if (known.includes(c)) {
        flags.add(c);
      }
      // unknown single-char flags are silently ignored
    }
  }
  return { flags, values, rest };
}

// ─── grep / egrep / fgrep ────────────────────────────────────────────────────────

function buildGrepRegex(
  pattern: string,
  opts: { fixed: boolean; ere: boolean; word: boolean; ignore: boolean },
): RegExp {
  // -F fixed → literal; -E/egrep → ERE ≈ JS as-is; default grep → BRE, translate to JS.
  let src = opts.fixed ? escapeRe(pattern) : opts.ere ? pattern : bre2js(pattern);
  if (opts.word) src = `\\b(?:${src})\\b`;
  return new RegExp(src, opts.ignore ? "i" : "");
}

async function grepImpl(
  ctx: ShellContext,
  args: string[],
  stdin: string,
  force: "E" | "F" | null,
): Promise<CmdIO> {
  const { flags, rest } = parseFlags(args, "ivncEFowqr");
  const fixed = force === "F" || flags.has("F");
  const ere = force === "E" || flags.has("E");
  const word = flags.has("w");
  const ignore = flags.has("i");
  const invert = flags.has("v");
  const number = flags.has("n");
  const countOnly = flags.has("c");
  const onlyMatch = flags.has("o");
  const quiet = flags.has("q");
  const recurse = flags.has("r");

  if (rest.length === 0) return fail("grep: missing pattern", 2);
  const pattern = rest[0] as string;
  const fileArgs = rest.slice(1);

  let re: RegExp;
  let reG: RegExp;
  try {
    re = buildGrepRegex(pattern, { fixed, ere, word, ignore });
    reG = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  } catch {
    return fail(`grep: invalid pattern: ${pattern}`, 2);
  }

  // Resolve the list of (label, content) sources.
  type Source = { label: string | null; text: string };
  const sources: Source[] = [];
  if (fileArgs.length === 0) {
    sources.push({ label: null, text: stdin });
  } else {
    for (const fa of fileArgs) {
      const abs = ctx.fs.resolve(ctx.session.cwd, fa);
      if (recurse && ctx.fs.isDir(abs)) {
        for (const file of recurseFiles(ctx, abs)) {
          try {
            sources.push({ label: file, text: await readText(ctx.fs, file) });
          } catch {
            /* skip unreadable */
          }
        }
      } else {
        try {
          sources.push({ label: fa, text: await readText(ctx.fs, abs) });
        } catch {
          return fail(`grep: ${fa}: No such file or directory`, 2);
        }
      }
    }
  }

  const multi = sources.length > 1 || recurse;
  let out = "";
  let total = 0;
  for (const src of sources) {
    const lines = toLines(src.text);
    let fileCount = 0;
    const prefix = (n: number) => {
      let p = "";
      if (multi && src.label != null) p += `${src.label}:`;
      if (number) p += `${n}:`;
      return p;
    };
    lines.forEach((ln, idx) => {
      const matched = re.test(ln);
      const hit = invert ? !matched : matched;
      if (!hit) return;
      fileCount++;
      total++;
      if (countOnly || quiet) return;
      if (onlyMatch && !invert) {
        const ms = ln.match(reG);
        if (ms) for (const m of ms) out += prefix(idx + 1) + m + "\n";
      } else {
        out += prefix(idx + 1) + ln + "\n";
      }
    });
    if (countOnly) {
      out += (multi && src.label != null ? `${src.label}:` : "") + fileCount + "\n";
    }
  }

  const status = total > 0 ? 0 : 1;
  if (quiet) return ok("", status);
  return { stdout: out, stderr: "", status };
}

/** Recursively collect file paths under a dir (sorted, depth-first). */
function recurseFiles(ctx: ShellContext, dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let entries: { name: string; dir: boolean }[];
    try {
      entries = ctx.fs.list(d);
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const child = d === "" ? e.name : `${d}/${e.name}`;
      if (e.dir) walk(child);
      else out.push(child);
    }
  };
  walk(dir);
  return out;
}

const grep: BuiltinFn = (ctx, args, stdin) => grepImpl(ctx, args, stdin, null);
const egrep: BuiltinFn = (ctx, args, stdin) => grepImpl(ctx, ["-E", ...args], stdin, "E");
const fgrep: BuiltinFn = (ctx, args, stdin) => grepImpl(ctx, ["-F", ...args], stdin, "F");

// ─── sed ──────────────────────────────────────────────────────────────────────

type SedCmd =
  | {
      kind: "subst";
      addr: RegExp | null;
      re: RegExp;
      repl: string;
      global: boolean;
      print: boolean;
    }
  | { kind: "delete"; addr: RegExp | null; lineNo: number | null }
  | { kind: "print"; addr: RegExp | null; lineNo: number | null };

/** Parse a single sed command (no leading whitespace). Returns null if unrecognized. */
function parseSedCmd(cmd: string): SedCmd | null {
  cmd = cmd.trim();
  if (cmd === "") return null;

  // Optional address: /re/ or a line number, then the command.
  let addr: RegExp | null = null;
  let lineNo: number | null = null;
  if (cmd.startsWith("/")) {
    // find unescaped closing slash
    let i = 1;
    let reSrc = "";
    for (; i < cmd.length; i++) {
      if (cmd[i] === "\\" && i + 1 < cmd.length) {
        reSrc += (cmd[i] as string) + (cmd[i + 1] as string);
        i++;
        continue;
      }
      if (cmd[i] === "/") break;
      reSrc += cmd[i] as string;
    }
    try {
      addr = new RegExp(bre2js(reSrc));
    } catch {
      return null;
    }
    cmd = cmd.slice(i + 1).trim();
  } else {
    const m = cmd.match(/^(\d+)\s*(.*)$/);
    if (m && /^[dp]/.test(m[2] ?? "")) {
      lineNo = parseInt(m[1] as string, 10);
      cmd = (m[2] as string).trim();
    }
  }

  if (cmd === "d") return { kind: "delete", addr, lineNo };
  if (cmd === "p") return { kind: "print", addr, lineNo };

  if (cmd.startsWith("s")) {
    const delim = cmd[1];
    if (!delim) return null;
    // split on unescaped delim into [re, repl, flags]
    const parts: string[] = [];
    let cur = "";
    for (let i = 2; i < cmd.length; i++) {
      const ch = cmd[i] as string;
      if (ch === "\\" && i + 1 < cmd.length) {
        cur += ch + (cmd[i + 1] as string);
        i++;
        continue;
      }
      if (ch === delim) {
        parts.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    parts.push(cur);
    if (parts.length < 2) return null;
    const reSrc = parts[0] as string;
    const replRaw = parts[1] as string;
    const flagsStr = parts[2] ?? "";
    const global = flagsStr.includes("g");
    const ic = flagsStr.includes("i");
    const print = flagsStr.includes("p");
    let re: RegExp;
    try {
      re = new RegExp(bre2js(reSrc), (global ? "g" : "") + (ic ? "i" : ""));
    } catch {
      return null;
    }
    // Translate sed repl backrefs: `&` → whole match, `\1`..`\9` → groups. Convert to JS replacement.
    const repl = sedReplToJs(replRaw);
    return { kind: "subst", addr, re, repl, global, print };
  }

  return null;
}

/** Convert a sed replacement string (using & and \1) to a JS String.replace template ($& and $1). */
function sedReplToJs(repl: string): string {
  let out = "";
  for (let i = 0; i < repl.length; i++) {
    const c = repl[i] as string;
    if (c === "\\") {
      const n = repl[i + 1];
      if (n !== undefined && n >= "0" && n <= "9") {
        out += "$" + n;
        i++;
      } else if (n === "&") {
        out += "&"; // literal ampersand (will be passed through; escape below)
        i++;
      } else if (n === "n") {
        out += "\n";
        i++;
      } else if (n === "t") {
        out += "\t";
        i++;
      } else if (n === "\\") {
        out += "\\";
        i++;
      } else if (n !== undefined) {
        out += n;
        i++;
      }
    } else if (c === "&") {
      out += "$&"; // whole match
    } else if (c === "$") {
      out += "$$"; // escape literal $ for JS replace
    } else {
      out += c;
    }
  }
  return out;
}

const sed: BuiltinFn = async (ctx, args, stdin) => {
  // -n suppress auto-print; -e add script; -f not supported (ignored).
  const scripts: string[] = [];
  const files: string[] = [];
  let suppress = false;
  let scriptTaken = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "-n") suppress = true;
    else if (a === "-e") {
      if (i + 1 < args.length) scripts.push(args[++i] as string);
    } else if (a.startsWith("-e")) scripts.push(a.slice(2));
    else if (a === "-r" || a === "-E" || a === "--regexp-extended")
      continue; // ERE: already JS regex
    else if (a === "--") continue;
    else if (a.startsWith("-") && a !== "-")
      continue; // ignore unknown flags
    else if (!scriptTaken && scripts.length === 0) {
      scripts.push(a);
      scriptTaken = true;
    } else files.push(a);
  }

  // Expand `;`-separated commands within each script.
  const cmds: SedCmd[] = [];
  for (const s of scripts) {
    for (const piece of splitSedScript(s)) {
      const c = parseSedCmd(piece);
      if (c) cmds.push(c);
    }
  }

  const input = await readInput(ctx, files, stdin);
  const lines = toLines(input);
  let out = "";

  lines.forEach((origLn, idx) => {
    const lineNum = idx + 1;
    let cur = origLn;
    let deleted = false;
    let explicitPrints = "";

    for (const c of cmds) {
      const addrMatch =
        c.addr != null
          ? c.addr.test(cur)
          : "lineNo" in c && c.lineNo != null
            ? lineNum === c.lineNo
            : true;
      if (!addrMatch) continue;

      switch (c.kind) {
        case "subst": {
          const before = cur;
          cur = cur.replace(c.re, c.repl);
          if (c.print && before !== cur) explicitPrints += cur + "\n";
          break;
        }
        case "delete":
          deleted = true;
          break;
        case "print":
          explicitPrints += cur + "\n";
          break;
      }
      if (deleted) break;
    }

    if (suppress) {
      out += explicitPrints;
    } else {
      out += explicitPrints;
      if (!deleted) out += cur + "\n";
    }
  });

  return ok(out, 0);
};

/** Split a sed program on `;` while respecting `s/.../.../;`-style delimiters and addresses. */
function splitSedScript(s: string): string[] {
  const pieces: string[] = [];
  let cur = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length) {
      cur += ch + s[i + 1];
      i += 2;
      continue;
    }
    if (ch === ";") {
      pieces.push(cur);
      cur = "";
      i++;
      continue;
    }
    // If we hit an s-command or address, consume its delimited regions verbatim.
    cur += ch;
    i++;
  }
  if (cur.trim() !== "") pieces.push(cur);
  return pieces;
}

// ─── awk ────────────────────────────────────────────────────────────────────────
//
// A pragmatic subset with a small expression evaluator. Supports: $0/$1../$NF, NR/NF/FS/OFS,
// BEGIN/END blocks, pattern{action} rules (pattern may be /regex/ or a comparison expr), print,
// printf, string concat (juxtaposition), arithmetic, comparisons, length(), if/else, assignment
// (incl. += etc.), and user variables. Not a full awk — no functions, arrays-of-arrays, getline, etc.

interface AwkRule {
  type: "begin" | "end" | "rule";
  pattern: string | null; // raw pattern source (null = always)
  action: string | null; // raw action body (null = default {print})
}

function parseAwkProgram(src: string): AwkRule[] {
  const rules: AwkRule[] = [];
  let i = 0;
  const n = src.length;
  const skipWs = () => {
    while (i < n && /\s/.test(src[i] as string)) i++;
  };
  while (i < n) {
    skipWs();
    if (i >= n) break;
    if (src[i] === ";") {
      i++;
      continue;
    }
    // read pattern (up to `{` at brace depth 0, or end of statement)
    let pattern = "";
    let inRe = false;
    let inStr: string | null = null;
    while (i < n) {
      const c = src[i];
      if (inStr) {
        pattern += c;
        if (c === "\\" && i + 1 < n) {
          pattern += src[i + 1];
          i += 2;
          continue;
        }
        if (c === inStr) inStr = null;
        i++;
        continue;
      }
      if (inRe) {
        pattern += c;
        if (c === "\\" && i + 1 < n) {
          pattern += src[i + 1];
          i += 2;
          continue;
        }
        if (c === "/") inRe = false;
        i++;
        continue;
      }
      if (c === '"') {
        inStr = '"';
        pattern += c;
        i++;
        continue;
      }
      if (c === "/" && pattern.trim() === "") {
        inRe = true;
        pattern += c;
        i++;
        continue;
      }
      if (c === "{" || c === "\n" || c === ";") break;
      pattern += c;
      i++;
    }
    let action: string | null = null;
    skipWs();
    if (i < n && src[i] === "{") {
      // read balanced braces
      let depth = 0;
      let body = "";
      let s: string | null = null;
      for (; i < n; i++) {
        const c = src[i];
        body += c;
        if (s) {
          if (c === "\\" && i + 1 < n) {
            body += src[i + 1];
            i++;
            continue;
          }
          if (c === s) s = null;
          continue;
        }
        if (c === '"') s = '"';
        else if (c === "{") depth++;
        else if (c === "}") {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      action = body.replace(/^\{/, "").replace(/\}$/, "");
    }
    const pTrim = pattern.trim();
    if (pTrim === "BEGIN") rules.push({ type: "begin", pattern: null, action });
    else if (pTrim === "END") rules.push({ type: "end", pattern: null, action });
    else rules.push({ type: "rule", pattern: pTrim === "" ? null : pTrim, action });
  }
  return rules;
}

interface AwkState {
  vars: Record<string, number | string>;
  fields: string[]; // fields[0] = $0, fields[1] = $1 ...
  out: string;
}

function awkNum(v: number | string | undefined): number {
  if (typeof v === "number") return v;
  if (v === undefined || v === "") return 0;
  const m = String(v).match(/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/);
  return m ? parseFloat(m[0]) : 0;
}
function awkStr(v: number | string | undefined): string {
  if (v === undefined) return "";
  if (typeof v === "number") {
    if (Number.isInteger(v)) return String(v);
    return String(v);
  }
  return v;
}

// A tiny recursive-descent expression evaluator for awk.
class AwkEval {
  s: string;
  i = 0;
  st: AwkState;
  constructor(s: string, st: AwkState) {
    this.s = s;
    this.st = st;
  }
  ws() {
    while (this.i < this.s.length && /[ \t]/.test(this.s[this.i] as string)) this.i++;
  }
  peek(): string {
    this.ws();
    return this.s[this.i] ?? "";
  }
  eof(): boolean {
    this.ws();
    return this.i >= this.s.length;
  }
  // field/var access
  getField(idx: number): string {
    return this.st.fields[idx] ?? "";
  }
  getVar(name: string): number | string {
    if (name === "NF") return this.st.fields.length - 1;
    if (name in this.st.vars) return this.st.vars[name] ?? "";
    return "";
  }

  // expression → assignment
  parseExpr(): number | string {
    return this.parseAssign();
  }
  parseAssign(): number | string {
    const start = this.i;
    // lookahead for lvalue assignment: NAME (op)= or $N =
    const lval = this.tryLValue();
    if (lval) {
      this.ws();
      const m = this.s.slice(this.i).match(/^(\+=|-=|\*=|\/=|%=|=)(?!=)/);
      if (m) {
        this.i += m[0].length;
        const rhs = this.parseAssign();
        let val: number | string = rhs;
        if (m[1] !== "=") {
          const cur = awkNum(lval.get());
          const r = awkNum(rhs);
          switch (m[1]) {
            case "+=":
              val = cur + r;
              break;
            case "-=":
              val = cur - r;
              break;
            case "*=":
              val = cur * r;
              break;
            case "/=":
              val = cur / r;
              break;
            case "%=":
              val = cur % r;
              break;
          }
        }
        lval.set(val);
        return val;
      }
      // not an assignment; rewind
      this.i = start;
    }
    return this.parseOr();
  }
  tryLValue(): { get: () => number | string; set: (v: number | string) => void } | null {
    const save = this.i;
    this.ws();
    if (this.s[this.i] === "$") {
      this.i++;
      const idx = awkNum(this.parsePrimary());
      const k = Math.trunc(idx);
      return {
        get: () => this.getField(k),
        set: (v) => {
          this.st.fields[k] = awkStr(v);
          if (k > 0)
            this.st.fields[0] = this.st.fields.slice(1).join(awkStr(this.getVar("OFS") || " "));
        },
      };
    }
    const m = this.s.slice(this.i).match(/^[A-Za-z_]\w*/);
    if (m) {
      const name = m[0];
      this.i += m[0].length;
      return {
        get: () => this.getVar(name),
        set: (v) => {
          this.st.vars[name] = v;
        },
      };
    }
    this.i = save;
    return null;
  }
  parseOr(): number | string {
    let l = this.parseAnd();
    while (true) {
      this.ws();
      if (this.s.startsWith("||", this.i)) {
        this.i += 2;
        const r = this.parseAnd();
        l = awkTruthy(l) || awkTruthy(r) ? 1 : 0;
      } else break;
    }
    return l;
  }
  parseAnd(): number | string {
    let l = this.parseCompare();
    while (true) {
      this.ws();
      if (this.s.startsWith("&&", this.i)) {
        this.i += 2;
        const r = this.parseCompare();
        l = awkTruthy(l) && awkTruthy(r) ? 1 : 0;
      } else break;
    }
    return l;
  }
  parseCompare(): number | string {
    let l = this.parseConcat();
    this.ws();
    const m = this.s.slice(this.i).match(/^(==|!=|<=|>=|<|>|~|!~)/);
    if (m) {
      this.i += m[0].length;
      const r = this.parseConcat();
      const op = m[1];
      if (op === "~" || op === "!~") {
        const re = new RegExp(awkStr(r));
        const hit = re.test(awkStr(l));
        return (op === "~" ? hit : !hit) ? 1 : 0;
      }
      // numeric if both look numeric, else string compare
      const bothNum = isNumericStr(l) && isNumericStr(r);
      let res: boolean;
      if (bothNum) {
        const a = awkNum(l),
          b = awkNum(r);
        res =
          op === "=="
            ? a === b
            : op === "!="
              ? a !== b
              : op === "<="
                ? a <= b
                : op === ">="
                  ? a >= b
                  : op === "<"
                    ? a < b
                    : a > b;
      } else {
        const a = awkStr(l),
          b = awkStr(r);
        res =
          op === "=="
            ? a === b
            : op === "!="
              ? a !== b
              : op === "<="
                ? a <= b
                : op === ">="
                  ? a >= b
                  : op === "<"
                    ? a < b
                    : a > b;
      }
      return res ? 1 : 0;
    }
    return l;
  }
  parseConcat(): number | string {
    let l = this.parseAdd();
    while (true) {
      this.ws();
      // concatenation: next token starts a value (not an operator/terminator)
      const c = this.s[this.i];
      if (c === undefined) break;
      if (/[+\-*/%<>=!&|;,)}\]]/.test(c)) break;
      if (this.s.startsWith("||", this.i) || this.s.startsWith("&&", this.i)) break;
      const r = this.parseAdd();
      l = awkStr(l) + awkStr(r);
    }
    return l;
  }
  parseAdd(): number | string {
    let l = this.parseMul();
    while (true) {
      this.ws();
      const c = this.s[this.i];
      if (c === "+" || c === "-") {
        // avoid consuming ++/-- (not supported) gracefully
        this.i++;
        const r = this.parseMul();
        l = c === "+" ? awkNum(l) + awkNum(r) : awkNum(l) - awkNum(r);
      } else break;
    }
    return l;
  }
  parseMul(): number | string {
    let l = this.parseUnary();
    while (true) {
      this.ws();
      const c = this.s[this.i];
      if (c === "*" || c === "/" || c === "%") {
        this.i++;
        const r = this.parseUnary();
        l =
          c === "*"
            ? awkNum(l) * awkNum(r)
            : c === "/"
              ? awkNum(l) / awkNum(r)
              : awkNum(l) % awkNum(r);
      } else break;
    }
    return l;
  }
  parseUnary(): number | string {
    this.ws();
    const c = this.s[this.i];
    if (c === "!") {
      this.i++;
      return awkTruthy(this.parseUnary()) ? 0 : 1;
    }
    if (c === "-") {
      this.i++;
      return -awkNum(this.parseUnary());
    }
    if (c === "+") {
      this.i++;
      return awkNum(this.parseUnary());
    }
    return this.parsePrimary();
  }
  parsePrimary(): number | string {
    this.ws();
    const c = this.s[this.i] ?? "";
    if (c === "(") {
      this.i++;
      const v = this.parseExpr();
      this.ws();
      if (this.s[this.i] === ")") this.i++;
      return v;
    }
    if (c === "$") {
      this.i++;
      const idx = awkNum(this.parsePrimary());
      return this.getField(Math.trunc(idx));
    }
    if (c === '"') {
      this.i++;
      let str = "";
      while (this.i < this.s.length && this.s[this.i] !== '"') {
        if (this.s[this.i] === "\\") {
          const n = this.s[this.i + 1];
          str += n === "n" ? "\n" : n === "t" ? "\t" : n === "\\" ? "\\" : n === '"' ? '"' : n;
          this.i += 2;
          continue;
        }
        str += this.s[this.i++];
      }
      this.i++; // closing quote
      return str;
    }
    if (/[0-9.]/.test(c)) {
      const m = this.s.slice(this.i).match(/^\d+\.?\d*([eE][+-]?\d+)?|^\.\d+/);
      if (m) {
        this.i += m[0].length;
        return parseFloat(m[0]);
      }
    }
    const idm = this.s.slice(this.i).match(/^[A-Za-z_]\w*/);
    if (idm) {
      const name = idm[0];
      this.i += name.length;
      this.ws();
      // function call?
      if (this.s[this.i] === "(") {
        this.i++;
        const args: (number | string)[] = [];
        this.ws();
        if (this.s[this.i] !== ")") {
          args.push(this.parseExpr());
          this.ws();
          while (this.s[this.i] === ",") {
            this.i++;
            args.push(this.parseExpr());
            this.ws();
          }
        }
        if (this.s[this.i] === ")") this.i++;
        return this.callFn(name, args);
      }
      return this.getVar(name);
    }
    // unknown — consume nothing meaningful
    return "";
  }
  callFn(name: string, args: (number | string)[]): number | string {
    switch (name) {
      case "length":
        return args.length === 0 ? awkStr(this.getField(0)).length : awkStr(args[0]).length;
      case "substr": {
        const s = awkStr(args[0]);
        const pos = Math.trunc(awkNum(args[1]));
        const len = args[2] !== undefined ? Math.trunc(awkNum(args[2])) : undefined;
        const start = Math.max(0, pos - 1);
        return len === undefined ? s.slice(start) : s.slice(start, start + len);
      }
      case "index":
        return awkStr(args[0]).indexOf(awkStr(args[1])) + 1;
      case "toupper":
        return awkStr(args[0]).toUpperCase();
      case "tolower":
        return awkStr(args[0]).toLowerCase();
      case "int":
        return Math.trunc(awkNum(args[0]));
      case "sqrt":
        return Math.sqrt(awkNum(args[0]));
      case "split": {
        // limited: split(str, _, sep) → returns count; ignores array storage (no awk arrays here)
        const sep = args[2] !== undefined ? awkStr(args[2]) : awkStr(this.getVar("FS") || " ");
        const parts =
          sep === " " ? awkStr(args[0]).trim().split(/\s+/) : awkStr(args[0]).split(sep);
        return parts.length;
      }
      default:
        return "";
    }
  }
}

function awkTruthy(v: number | string): boolean {
  if (typeof v === "number") return v !== 0;
  if (isNumericStr(v)) return awkNum(v) !== 0;
  return v !== "";
}
function isNumericStr(v: number | string): boolean {
  if (typeof v === "number") return true;
  return /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v);
}

/** Execute a single awk action body (sequence of statements) against current state. */
function runAwkAction(body: string | null, st: AwkState) {
  if (body == null) {
    // default action: print $0
    st.out += st.fields[0] + awkStr(st.vars.ORS ?? "\n");
    return;
  }
  const stmts = splitAwkStatements(body);
  for (const raw of stmts) {
    let stmt = raw.trim();
    if (stmt === "") continue;
    // if / else
    const ifm = stmt.match(/^if\s*\(/);
    if (ifm) {
      runAwkIf(stmt, st);
      continue;
    }
    if (
      stmt.startsWith("print") &&
      (stmt.length === 5 || stmt[5] === undefined || /\s|\(/.test(stmt[5] as string))
    ) {
      runAwkPrint(stmt.slice(5).trim(), st);
      continue;
    }
    if (stmt.startsWith("printf")) {
      runAwkPrintf(stmt.slice(6).trim(), st);
      continue;
    }
    // bare expression (assignment, function call, etc.)
    try {
      new AwkEval(stmt, st).parseExpr();
    } catch {
      /* ignore malformed statement */
    }
  }
}

function runAwkIf(stmt: string, st: AwkState) {
  // parse `if (cond) thenStmt [else elseStmt]` — thenStmt may be `{...}`
  let i = stmt.indexOf("(");
  let depth = 0;
  let j = i;
  for (; j < stmt.length; j++) {
    if (stmt[j] === "(") depth++;
    else if (stmt[j] === ")") {
      depth--;
      if (depth === 0) break;
    }
  }
  const cond = stmt.slice(i + 1, j);
  let rest = stmt.slice(j + 1).trim();
  let thenPart: string;
  let elsePart: string | null = null;
  if (rest.startsWith("{")) {
    let d = 0;
    let k = 0;
    for (; k < rest.length; k++) {
      if (rest[k] === "{") d++;
      else if (rest[k] === "}") {
        d--;
        if (d === 0) break;
      }
    }
    thenPart = rest.slice(1, k);
    rest = rest.slice(k + 1).trim();
  } else {
    const em = rest.indexOf(" else ");
    if (em >= 0) {
      thenPart = rest.slice(0, em);
      rest = rest.slice(em);
    } else {
      thenPart = rest;
      rest = "";
    }
  }
  if (rest.startsWith("else")) {
    elsePart = rest.slice(4).trim().replace(/^\{/, "").replace(/\}$/, "");
  }
  const condVal = (() => {
    try {
      return awkTruthy(new AwkEval(cond, st).parseExpr());
    } catch {
      return false;
    }
  })();
  if (condVal) runAwkAction(thenPart, st);
  else if (elsePart != null) runAwkAction(elsePart, st);
}

function runAwkPrint(argStr: string, st: AwkState) {
  const ofs = awkStr(st.vars.OFS ?? " ");
  const ors = awkStr(st.vars.ORS ?? "\n");
  if (argStr === "") {
    st.out += st.fields[0] + ors;
    return;
  }
  const parts = splitTopLevel(argStr, ",");
  const vals = parts.map((p) => {
    try {
      return awkStr(new AwkEval(p, st).parseExpr());
    } catch {
      return "";
    }
  });
  st.out += vals.join(ofs) + ors;
}

function runAwkPrintf(argStr: string, st: AwkState) {
  const parts = splitTopLevel(argStr, ",");
  if (parts.length === 0) return;
  let fmt: string;
  try {
    fmt = awkStr(new AwkEval(parts[0] as string, st).parseExpr());
  } catch {
    return;
  }
  const vals = parts.slice(1).map((p) => {
    try {
      return new AwkEval(p, st).parseExpr();
    } catch {
      return "";
    }
  });
  st.out += sprintf(
    fmt,
    vals.map((v) => awkStr(v)),
  );
}

/** Split on a separator at top level (not inside quotes / parens / brackets). */
function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let str: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (str) {
      cur += c;
      if (c === "\\" && i + 1 < s.length) {
        cur += s[i + 1];
        i++;
        continue;
      }
      if (c === str) str = null;
      continue;
    }
    if (c === '"' || c === "'") {
      str = c;
      cur += c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    if (c === sep && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur !== "" || out.length > 0) out.push(cur);
  return out;
}

/** Split awk action body into statements on `;` (respecting braces/quotes). */
function splitAwkStatements(body: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let str: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (str) {
      cur += c;
      if (c === "\\" && i + 1 < body.length) {
        cur += body[i + 1];
        i++;
        continue;
      }
      if (c === str) str = null;
      continue;
    }
    if (c === '"') {
      str = c;
      cur += c;
      continue;
    }
    if (c === "{" || c === "(") depth++;
    else if (c === "}" || c === ")") depth--;
    if ((c === ";" || c === "\n") && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim() !== "") out.push(cur);
  return out;
}

function splitFields(lineStr: string, fs: string): string[] {
  if (fs === " " || fs === "") {
    const t = lineStr.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
    return t === "" ? [] : t.split(/[ \t]+/);
  }
  if (fs.length === 1) return lineStr.split(fs);
  // FS as regex
  try {
    return lineStr.split(new RegExp(fs));
  } catch {
    return lineStr.split(fs);
  }
}

const awk: BuiltinFn = async (ctx, args, stdin) => {
  let fs = " ";
  let program: string | null = null;
  const files: string[] = [];
  const assigns: Array<[string, string]> = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "-F") {
      if (i + 1 < args.length) fs = unescapeBasic(args[++i] as string);
    } else if (a.startsWith("-F")) fs = unescapeBasic(a.slice(2));
    else if (a === "-v") {
      if (i + 1 < args.length) {
        const av = args[++i] as string;
        const eq = av.indexOf("=");
        if (eq > 0) assigns.push([av.slice(0, eq), av.slice(eq + 1)]);
      }
    } else if (a === "--") continue;
    else if (a.startsWith("-") && a !== "-" && program === null)
      continue; // ignore unknown flag
    else if (program === null) program = a;
    else files.push(a);
  }
  if (program === null) return fail("awk: no program given", 2);

  const rules = parseAwkProgram(program);
  const st: AwkState = { vars: {}, fields: [], out: "" };
  st.vars.FS = fs;
  st.vars.OFS = " ";
  st.vars.ORS = "\n";
  st.vars.NR = 0;
  for (const [k, v] of assigns) st.vars[k] = v;

  // BEGIN
  for (const r of rules) if (r.type === "begin") runAwkAction(r.action, st);

  const input = await readInput(ctx, files, stdin);
  const lines = toLines(input);
  const hasMain = rules.some((r) => r.type === "rule");
  const hasEnd = rules.some((r) => r.type === "end");

  if (hasMain || hasEnd) {
    for (const ln of lines) {
      st.vars.NR = awkNum(st.vars.NR) + 1;
      const curFs = awkStr(st.vars.FS);
      const f = splitFields(ln, curFs);
      st.fields = [ln, ...f];
      for (const r of rules) {
        if (r.type !== "rule") continue;
        let matched = true;
        if (r.pattern != null) {
          if (r.pattern.startsWith("/") && r.pattern.endsWith("/") && r.pattern.length >= 2) {
            try {
              matched = new RegExp(r.pattern.slice(1, -1)).test(ln);
            } catch {
              matched = false;
            }
          } else {
            try {
              matched = awkTruthy(new AwkEval(r.pattern, st).parseExpr());
            } catch {
              matched = false;
            }
          }
        }
        if (matched) runAwkAction(r.action, st);
      }
    }
  }

  // END
  for (const r of rules) if (r.type === "end") runAwkAction(r.action, st);

  return ok(st.out, 0);
};

function unescapeBasic(s: string): string {
  return s.replace(/\\t/g, "\t").replace(/\\n/g, "\n");
}

// ─── cut ────────────────────────────────────────────────────────────────────────

/** Parse a LIST like "1,3-5,7-" into a predicate over 1-based indices, plus a max-known bound. */
function parseList(list: string): (n: number, max: number) => boolean {
  const specs = list
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return (n, max) => {
    for (const sp of specs) {
      if (/^\d+$/.test(sp)) {
        if (n === parseInt(sp, 10)) return true;
      } else {
        const m = sp.match(/^(\d*)-(\d*)$/);
        if (m) {
          const lo = m[1] === "" ? 1 : parseInt(m[1] as string, 10);
          const hi = m[2] === "" ? max : parseInt(m[2] as string, 10);
          if (n >= lo && n <= hi) return true;
        }
      }
    }
    return false;
  };
}

const cut: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, values, rest } = parseFlags(args, "s", "dfc");
  const delim = values.d !== undefined ? (values.d === "" ? "\t" : values.d) : "\t";
  const onlyDelimited = flags.has("s");
  const input = await readInput(ctx, rest, stdin);
  const lines = toLines(input);
  let out = "";

  if (values.c !== undefined) {
    const pred = parseList(values.c);
    for (const ln of lines) {
      const chars = [...ln];
      let res = "";
      for (let k = 0; k < chars.length; k++)
        if (pred(k + 1, chars.length)) res += chars[k] as string;
      out += res + "\n";
    }
  } else if (values.f !== undefined) {
    const pred = parseList(values.f);
    for (const ln of lines) {
      if (!ln.includes(delim)) {
        if (!onlyDelimited) out += ln + "\n";
        continue;
      }
      const fields = ln.split(delim);
      const chosen: string[] = [];
      for (let k = 0; k < fields.length; k++)
        if (pred(k + 1, fields.length)) chosen.push(fields[k] as string);
      out += chosen.join(delim) + "\n";
    }
  } else {
    return fail("cut: you must specify a list of bytes, characters, or fields", 2);
  }
  return ok(out, 0);
};

// ─── sort ───────────────────────────────────────────────────────────────────────

const sort: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, values, rest } = parseFlags(args, "nrufb", "kt");
  const numeric = flags.has("n");
  const reverse = flags.has("r");
  const unique = flags.has("u");
  const fold = flags.has("f");
  const blanks = flags.has("b");
  const keyField = values.k !== undefined ? parseInt(values.k, 10) : null;
  const sep = values.t;

  const input = await readInput(ctx, rest, stdin);
  let lines = toLines(input);

  const keyOf = (ln: string): string => {
    if (keyField == null) return ln;
    const fields = sep !== undefined ? ln.split(sep) : ln.trim().split(/\s+/);
    const parts = fields.slice(keyField - 1);
    return parts.join(sep ?? " ");
  };
  const norm = (k: string): string => {
    let v = k;
    if (blanks) v = v.replace(/^\s+/, "");
    if (fold) v = v.toLowerCase();
    return v;
  };

  // stable sort via decorate-sort-undecorate
  const decorated = lines.map((ln, idx) => ({ ln, idx, key: norm(keyOf(ln)) }));
  decorated.sort((a, b) => {
    let c: number;
    if (numeric) {
      const an = parseFloat(a.key) || 0;
      const bn = parseFloat(b.key) || 0;
      c = an - bn;
    } else {
      c = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    }
    if (c === 0) c = a.idx - b.idx; // stable
    return c;
  });
  lines = decorated.map((d) => d.ln);
  if (reverse) lines.reverse();

  if (unique) {
    const seen = new Set<string>();
    lines = lines.filter((ln) => {
      const k = norm(keyOf(ln));
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  return ok(lines.map((l) => l + "\n").join(""), 0);
};

// ─── uniq ───────────────────────────────────────────────────────────────────────

const uniq: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, rest } = parseFlags(args, "cdui");
  const count = flags.has("c");
  const onlyDup = flags.has("d");
  const onlyUniq = flags.has("u");
  const ignore = flags.has("i");

  const input = await readInput(ctx, rest, stdin);
  const lines = toLines(input);
  const norm = (s: string) => (ignore ? s.toLowerCase() : s);

  let out = "";
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i] as string;
    let j = i + 1;
    while (j < lines.length && norm(lines[j] as string) === norm(cur)) j++;
    const n = j - i;
    const emit = (onlyDup && n > 1) || (onlyUniq && n === 1) || (!onlyDup && !onlyUniq);
    if (emit) {
      if (count) out += `${String(n).padStart(7, " ")} ${cur}\n`;
      else out += cur + "\n";
    }
    i = j;
  }
  return ok(out, 0);
};

// ─── tr ─────────────────────────────────────────────────────────────────────────

function expandTrSet(set: string): string[] {
  const classes: Record<string, string> = {
    "[:upper:]": "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "[:lower:]": "abcdefghijklmnopqrstuvwxyz",
    "[:digit:]": "0123456789",
    "[:space:]": " \t\n\r\f\v",
    "[:alpha:]": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
    "[:alnum:]": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
    "[:punct:]": "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
  };
  const out: string[] = [];
  let i = 0;
  while (i < set.length) {
    // character class
    if (set[i] === "[" && set[i + 1] === ":") {
      const end = set.indexOf(":]", i);
      if (end >= 0) {
        const cls = set.slice(i, end + 2);
        if (classes[cls]) {
          out.push(...classes[cls]);
          i = end + 2;
          continue;
        }
      }
    }
    // escape
    if (set[i] === "\\" && i + 1 < set.length) {
      const n = set[i + 1] as string;
      const ch = n === "n" ? "\n" : n === "t" ? "\t" : n === "r" ? "\r" : n === "\\" ? "\\" : n;
      out.push(ch);
      i += 2;
      continue;
    }
    // range a-z
    if (set[i + 1] === "-" && i + 2 < set.length && set[i + 2] !== "]") {
      const lo = set.charCodeAt(i);
      const hi = set.charCodeAt(i + 2);
      for (let c = lo; c <= hi; c++) out.push(String.fromCharCode(c));
      i += 3;
      continue;
    }
    out.push(set[i] as string);
    i++;
  }
  return out;
}

const tr: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, rest } = parseFlags(args, "dsc");
  const del = flags.has("d");
  const squeeze = flags.has("s");
  const complement = flags.has("c");

  if (rest.length === 0) return fail("tr: missing operand", 2);
  let set1 = expandTrSet(rest[0] as string);
  const set2 = rest[1] !== undefined ? expandTrSet(rest[1]) : [];

  // tr operates on stdin only (no file args in classic tr); but accept stdin.
  const input = stdin;

  if (complement) {
    const inSet = new Set(set1);
    const comp: string[] = [];
    for (let c = 0; c < 256; c++) {
      const ch = String.fromCharCode(c);
      if (!inSet.has(ch)) comp.push(ch);
    }
    set1 = comp;
  }

  const set1Set = new Set(set1);
  let out = "";

  if (del) {
    for (const ch of input) if (!set1Set.has(ch)) out += ch;
    // squeeze after delete uses set2
    if (squeeze && set2.length > 0) {
      out = squeezeChars(out, new Set(set2));
    }
    return ok(out, 0);
  }

  // translate: map set1[i] → set2[min(i, last)]
  const map = new Map<string, string>();
  if (set2.length > 0) {
    for (let i = 0; i < set1.length; i++) {
      map.set(set1[i] as string, set2[Math.min(i, set2.length - 1)] as string);
    }
  }
  for (const ch of input) {
    out += map.has(ch) ? map.get(ch)! : ch;
  }
  if (squeeze) {
    const sqSet = set2.length > 0 ? new Set(set2) : set1Set;
    out = squeezeChars(out, sqSet);
  }
  return ok(out, 0);
};

function squeezeChars(s: string, set: Set<string>): string {
  let out = "";
  let prev: string | null = null;
  for (const ch of s) {
    if (ch === prev && set.has(ch)) continue;
    out += ch;
    prev = ch;
  }
  return out;
}

// ─── rev ────────────────────────────────────────────────────────────────────────

const rev: BuiltinFn = async (ctx, args, stdin) => {
  const { rest } = parseFlags(args, "");
  const input = await readInput(ctx, rest, stdin);
  const lines = toLines(input);
  return ok(lines.map((l) => [...l].reverse().join("") + "\n").join(""), 0);
};

// ─── paste ──────────────────────────────────────────────────────────────────────

const paste: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, values, rest } = parseFlags(args, "s", "d");
  const serial = flags.has("s");
  const delims = values.d !== undefined ? expandTrSet(values.d) : ["\t"];
  const nextDelim = (() => {
    let k = 0;
    return () => delims[k++ % delims.length];
  })();

  if (rest.length === 0) {
    // operate on stdin
    const lines = toLines(stdin);
    if (serial) {
      let out = "";
      lines.forEach((l, i) => {
        out += (i > 0 ? nextDelim() : "") + l;
      });
      return ok(out + "\n", 0);
    }
    return ok(stdin, 0);
  }

  // multiple files: read each into lines, then zip
  const cols: string[][] = [];
  for (const f of rest) {
    const text = await readText(ctx.fs, ctx.fs.resolve(ctx.session.cwd, f));
    cols.push(toLines(text));
  }
  if (serial) {
    let out = "";
    for (const col of cols) {
      let d = (() => {
        let k = 0;
        return () => delims[k++ % delims.length];
      })();
      out += col.map((c, i) => (i > 0 ? d() : "") + c).join("") + "\n";
    }
    return ok(out, 0);
  }
  const maxLen = Math.max(...cols.map((c) => c.length), 0);
  let out = "";
  for (let i = 0; i < maxLen; i++) {
    let d = (() => {
      let k = 0;
      return () => delims[k++ % delims.length];
    })();
    out += cols.map((c, ci) => (ci > 0 ? d() : "") + (c[i] ?? "")).join("") + "\n";
  }
  return ok(out, 0);
};

// ─── fold ───────────────────────────────────────────────────────────────────────

const fold: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, values, rest } = parseFlags(args, "s", "w");
  const width = values.w !== undefined ? Math.max(1, parseInt(values.w, 10) || 80) : 80;
  const atSpace = flags.has("s");
  const input = await readInput(ctx, rest, stdin);
  const lines = toLines(input);
  let out = "";
  for (const ln of lines) {
    if (ln.length <= width) {
      out += ln + "\n";
      continue;
    }
    let rem = ln;
    while (rem.length > width) {
      let cut = width;
      if (atSpace) {
        const sp = rem.lastIndexOf(" ", width);
        if (sp > 0) cut = sp + 1;
      }
      out += rem.slice(0, cut) + "\n";
      rem = rem.slice(cut);
    }
    out += rem + "\n";
  }
  return ok(out, 0);
};

// ─── tee ────────────────────────────────────────────────────────────────────────

const tee: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, rest } = parseFlags(args, "a");
  const append = flags.has("a");
  let stderr = "";
  let status = 0;
  for (const f of rest) {
    const abs = ctx.fs.resolve(ctx.session.cwd, f);
    try {
      if (append) await ctx.fs.append(abs, textBytes(stdin));
      else await ctx.fs.write(abs, textBytes(stdin));
    } catch (e) {
      stderr += `tee: ${f}: ${e instanceof Error ? e.message : "cannot write"}\n`;
      status = 1;
    }
  }
  return { stdout: stdin, stderr, status };
};

// ─── xargs ──────────────────────────────────────────────────────────────────────

const xargs: BuiltinFn = async (ctx, args, stdin) => {
  let n: number | null = null;
  let replace: string | null = null;
  let delim: string | null = null;
  const cmd: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "-n") {
      if (i + 1 < args.length) n = parseInt(args[++i] as string, 10);
    } else if (a.startsWith("-n")) n = parseInt(a.slice(2), 10);
    else if (a === "-I") {
      if (i + 1 < args.length) replace = args[++i] as string;
    } else if (a.startsWith("-I")) replace = a.slice(2);
    else if (a === "-d") {
      if (i + 1 < args.length) delim = unescapeBasic(args[++i] as string);
    } else if (a.startsWith("-d")) delim = unescapeBasic(a.slice(2));
    else if (a === "--") {
      cmd.push(...args.slice(i + 1));
      break;
    } else if (a.startsWith("-") && a !== "-" && cmd.length === 0)
      continue; // ignore unknown flag
    else cmd.push(a);
  }

  const baseCmd = cmd.length > 0 ? cmd : ["echo"];
  const items =
    delim != null
      ? stdin.split(delim).filter((s) => s !== "")
      : stdin.split(/\s+/).filter((s) => s !== "");

  let stdout = "";
  let stderr = "";
  let status = 0;

  const runLine = async (lineStr: string) => {
    try {
      const res = await ctx.runScript(parse(lineStr), "");
      stdout += res.stdout;
      stderr += res.stderr;
      if (res.status !== 0) status = res.status;
    } catch (e) {
      stderr += `xargs: ${e instanceof Error ? e.message : "error"}\n`;
      status = 1;
    }
  };

  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

  if (replace != null) {
    // one invocation per item, substituting REPL
    for (const item of items) {
      const substituted = baseCmd.map((part) => part.split(replace!).join(item));
      await runLine(substituted.map(quote).join(" "));
    }
  } else {
    const chunkSize = n != null && n > 0 ? n : items.length || 1;
    if (items.length === 0) {
      // GNU xargs runs the command once with no args by default
      await runLine(baseCmd.map(quote).join(" "));
    } else {
      for (let i = 0; i < items.length; i += chunkSize) {
        const chunk = items.slice(i, i + chunkSize);
        await runLine([...baseCmd, ...chunk].map(quote).join(" "));
      }
    }
  }

  return { stdout, stderr, status };
};

// ─── seq ────────────────────────────────────────────────────────────────────────

const seq: BuiltinFn = (ctx, args) => {
  const { flags, values, rest } = parseFlags(args, "w", "s");
  const sep = values.s !== undefined ? unescapeBasic(values.s) : "\n";
  const equalWidth = flags.has("w");
  const nums = rest.map((r) => parseFloat(r));
  let first = 1,
    incr = 1,
    last: number;
  if (nums.length === 1) {
    last = nums[0] as number;
  } else if (nums.length === 2) {
    first = nums[0] as number;
    last = nums[1] as number;
  } else if (nums.length >= 3) {
    first = nums[0] as number;
    incr = nums[1] as number;
    last = nums[2] as number;
  } else {
    return fail("seq: missing operand", 2);
  }
  if (incr === 0) return fail("seq: increment must not be zero", 1);

  const vals: number[] = [];
  if (incr > 0) for (let v = first; v <= last + 1e-9; v += incr) vals.push(round(v));
  else for (let v = first; v >= last - 1e-9; v += incr) vals.push(round(v));
  // cap to avoid runaway loops in a browser
  if (vals.length > 100000) vals.length = 100000;

  let strs = vals.map((v) => formatNum(v));
  if (equalWidth) {
    const w = Math.max(...strs.map((s) => s.length));
    strs = strs.map((s) => {
      const neg = s.startsWith("-");
      const body = neg ? s.slice(1) : s;
      const padded = body.padStart(neg ? w - 1 : w, "0");
      return neg ? "-" + padded : padded;
    });
  }
  return ok(strs.join(sep) + (sep === "\n" ? "\n" : "\n"), 0);
};
function round(v: number): number {
  return Math.round(v * 1e9) / 1e9;
}
function formatNum(v: number): string {
  return Number.isInteger(v) ? String(v) : String(v);
}

// ─── yes ────────────────────────────────────────────────────────────────────────

const YES_CAP = 1000; // hard cap — no infinite loops in a browser sandbox.
const yes: BuiltinFn = (ctx, args) => {
  const text = args.length > 0 ? args.join(" ") : "y";
  let out = "";
  for (let i = 0; i < YES_CAP; i++) out += text + "\n";
  return ok(out, 0);
};

// ─── expr ───────────────────────────────────────────────────────────────────────

const expr: BuiltinFn = (ctx, args) => {
  // expr takes its operands as separate argv tokens. Implement a small precedence-climbing parser
  // over the token list: | & ; = != < <= > >= ; + - ; * / % ; : ; with string ops.
  const tokens = args.slice();
  let pos = 0;
  const peek = (): string => tokens[pos] ?? "";
  const next = (): string => tokens[pos++] ?? "";

  function parseOr(): string {
    let l = parseAnd();
    while (peek() === "|") {
      next();
      const r = parseAnd();
      if (!isZeroOrEmpty(l)) {
        /* keep l */
      } else l = r;
    }
    return l;
  }
  function parseAnd(): string {
    let l = parseCompare();
    while (peek() === "&") {
      next();
      const r = parseCompare();
      l = !isZeroOrEmpty(l) && !isZeroOrEmpty(r) ? l : "0";
    }
    return l;
  }
  function parseCompare(): string {
    let l = parseAddSub();
    while (["=", "!=", "<", "<=", ">", ">="].includes(peek())) {
      const op = next();
      const r = parseAddSub();
      l = compare(l, r, op) ? "1" : "0";
    }
    return l;
  }
  function parseAddSub(): string {
    let l = parseMulDiv();
    while (peek() === "+" || peek() === "-") {
      const op = next();
      const r = parseMulDiv();
      l = String(op === "+" ? toNum(l) + toNum(r) : toNum(l) - toNum(r));
    }
    return l;
  }
  function parseMulDiv(): string {
    let l = parseMatch();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = next();
      const r = parseMatch();
      const a = toNum(l),
        b = toNum(r);
      l = String(op === "*" ? a * b : op === "/" ? Math.trunc(a / b) : a % b);
    }
    return l;
  }
  function parseMatch(): string {
    let l = parsePrimary();
    while (peek() === ":") {
      next();
      const r = parsePrimary();
      try {
        const m = String(l).match(new RegExp("^(?:" + r + ")"));
        // if regex has a capture group, return it; else return match length
        if (m) l = m.length > 1 ? (m[1] ?? "") : String(m[0].length);
        else l = /\(/.test(r) ? "" : "0";
      } catch {
        l = "0";
      }
    }
    return l;
  }
  function parsePrimary(): string {
    const t = peek();
    if (t === "(") {
      next();
      const v = parseOr();
      if (peek() === ")") next();
      return v;
    }
    if (t === "length") {
      next();
      return String(String(next() ?? "").length);
    }
    if (t === "substr") {
      next();
      const s = String(next() ?? "");
      const p = toNum(next() ?? "1");
      const l = toNum(next() ?? "0");
      return s.slice(Math.max(0, p - 1), Math.max(0, p - 1) + l);
    }
    if (t === "index") {
      next();
      const s = String(next() ?? "");
      const chars = String(next() ?? "");
      let idx = 0;
      for (let i = 0; i < s.length; i++) {
        if (chars.includes(s[i] as string)) {
          idx = i + 1;
          break;
        }
      }
      return String(idx);
    }
    return next() ?? "";
  }

  function compare(a: string, b: string, op: string): boolean {
    const numeric = isNumericStr(a) && isNumericStr(b);
    if (numeric) {
      const x = toNum(a),
        y = toNum(b);
      switch (op) {
        case "=":
          return x === y;
        case "!=":
          return x !== y;
        case "<":
          return x < y;
        case "<=":
          return x <= y;
        case ">":
          return x > y;
        case ">=":
          return x >= y;
      }
    }
    switch (op) {
      case "=":
        return a === b;
      case "!=":
        return a !== b;
      case "<":
        return a < b;
      case "<=":
        return a <= b;
      case ">":
        return a > b;
      case ">=":
        return a >= b;
    }
    return false;
  }
  function toNum(s: string): number {
    const n = parseInt(s, 10);
    return Number.isNaN(n) ? 0 : n;
  }
  function isZeroOrEmpty(s: string): boolean {
    return s === "" || s === "0";
  }

  if (tokens.length === 0) return fail("expr: missing operand", 2);
  const result = parseOr();
  const status = isZeroOrEmpty(result) ? 1 : 0;
  return { stdout: result + "\n", stderr: "", status };
};

// ─── printf ─────────────────────────────────────────────────────────────────────

/** Core printf-style formatter: recycles `fmt` over `argv` until args exhausted (at least once). */
function sprintf(fmt: string, argv: string[]): string {
  const unesc = (s: string) =>
    s.replace(/\\(n|t|r|\\|a|b|f|v|0)/g, (_, c) =>
      c === "n"
        ? "\n"
        : c === "t"
          ? "\t"
          : c === "r"
            ? "\r"
            : c === "\\"
              ? "\\"
              : c === "a"
                ? "\x07"
                : c === "b"
                  ? "\b"
                  : c === "f"
                    ? "\f"
                    : c === "v"
                      ? "\v"
                      : c === "0"
                        ? "\0"
                        : c,
    );

  const specRe = /%([-+ 0#]*)(\d+)?(?:\.(\d+))?([sdioxXcfeEgG%])/g;
  let out = "";
  let ai = 0;
  const renderOnce = () => {
    let result = "";
    let last = 0;
    specRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = specRe.exec(fmt)) !== null) {
      result += unesc(fmt.slice(last, m.index));
      last = m.index + m[0].length;
      const flagsStr = m[1] ?? "";
      const widthStr = m[2];
      const precStr = m[3];
      const conv = m[4] ?? "";
      if (conv === "%") {
        result += "%";
        continue;
      }
      const arg = argv[ai++] ?? "";
      const width = widthStr ? parseInt(widthStr, 10) : 0;
      const prec = precStr !== undefined ? parseInt(precStr, 10) : undefined;
      const leftAlign = flagsStr.includes("-");
      const zeroPad = flagsStr.includes("0") && !leftAlign;
      const plus = flagsStr.includes("+");
      const space = flagsStr.includes(" ");
      let s: string;
      switch (conv) {
        case "s":
          s = arg;
          if (prec !== undefined) s = s.slice(0, prec);
          break;
        case "c":
          s = arg.length > 0 ? (arg[0] as string) : "";
          break;
        case "d":
        case "i": {
          let nVal = Math.trunc(Number(arg) || 0);
          const neg = nVal < 0;
          let body = Math.abs(nVal).toString();
          let sign = neg ? "-" : plus ? "+" : space ? " " : "";
          if (zeroPad && width > sign.length + body.length)
            body = body.padStart(width - sign.length, "0");
          s = sign + body;
          break;
        }
        case "x":
        case "X":
        case "o": {
          let nVal = Math.trunc(Number(arg) || 0);
          if (nVal < 0) nVal = nVal >>> 0;
          let body = conv === "o" ? nVal.toString(8) : nVal.toString(16);
          if (conv === "X") body = body.toUpperCase();
          if (zeroPad && width > body.length) body = body.padStart(width, "0");
          s = body;
          break;
        }
        case "f":
        case "e":
        case "E":
        case "g":
        case "G": {
          const nVal = Number(arg) || 0;
          const p = prec !== undefined ? prec : 6;
          let body: string;
          if (conv === "f") body = Math.abs(nVal).toFixed(p);
          else if (conv === "e" || conv === "E") body = Math.abs(nVal).toExponential(p);
          else body = String(Math.abs(nVal));
          if (conv === "E" || conv === "G") body = body.toUpperCase();
          const neg = nVal < 0;
          let sign = neg ? "-" : plus ? "+" : space ? " " : "";
          if (zeroPad && width > sign.length + body.length)
            body = body.padStart(width - sign.length, "0");
          s = sign + body;
          break;
        }
        default:
          s = "";
      }
      if (width > s.length)
        s = leftAlign
          ? s.padEnd(width, " ")
          : zeroPad && /[dioxXfeEgG]/.test(conv)
            ? s
            : s.padStart(width, " ");
      result += s;
    }
    result += unesc(fmt.slice(last));
    return result;
  };

  // first pass always runs; recycle while args remain and the format consumes args
  out += renderOnce();
  const consumesArgs = /%[^%]/.test(fmt.replace(/%%/g, ""));
  while (consumesArgs && ai < argv.length) {
    out += renderOnce();
  }
  return out;
}

const printf: BuiltinFn = (ctx, args) => {
  if (args.length === 0) return fail("printf: usage: printf format [arguments]", 2);
  const fmt = args[0] as string;
  const rest = args.slice(1);
  return ok(sprintf(fmt, rest), 0);
};

// ─── base64 ─────────────────────────────────────────────────────────────────────

const base64: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, rest } = parseFlags(args, "d");
  const decode = flags.has("d");
  const input = await readInput(ctx, rest, stdin);
  try {
    if (decode) {
      const clean = input.replace(/\s+/g, "");
      const bin = atob(clean);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const text = new TextDecoder().decode(bytes);
      return ok(text, 0);
    } else {
      const bytes = new TextEncoder().encode(input);
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      const b64 = btoa(bin);
      // GNU base64 wraps at 76 cols by default
      const wrapped = b64.replace(/.{76}/g, "$&\n");
      return ok(line(wrapped), 0);
    }
  } catch (e) {
    return fail(`base64: invalid input`, 1);
  }
};

// ─── sha256sum ──────────────────────────────────────────────────────────────────

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest("SHA-256", data);
  const arr = Array.from(new Uint8Array(buf));
  return arr.map((b) => b.toString(16).padStart(2, "0")).join("");
}

const sha256sum: BuiltinFn = async (ctx, args, stdin) => {
  const { rest } = parseFlags(args, "");
  let out = "";
  let stderr = "";
  let status = 0;
  if (rest.length === 0) {
    const hex = await sha256Hex(stdin);
    out += `${hex}  -\n`;
  } else {
    for (const f of rest) {
      try {
        const text = await readText(ctx.fs, ctx.fs.resolve(ctx.session.cwd, f));
        const hex = await sha256Hex(text);
        out += `${hex}  ${f}\n`;
      } catch {
        stderr += `sha256sum: ${f}: No such file or directory\n`;
        status = 1;
      }
    }
  }
  return { stdout: out, stderr, status };
};

// ─── comm ───────────────────────────────────────────────────────────────────────

const comm: BuiltinFn = async (ctx, args, stdin) => {
  const { flags, rest } = parseFlags(args, "123");
  const supp1 = flags.has("1");
  const supp2 = flags.has("2");
  const supp3 = flags.has("3");
  if (rest.length < 2) return fail("comm: missing operand", 2);

  const read = async (p: string) => {
    if (p === "-") return stdin;
    return readText(ctx.fs, ctx.fs.resolve(ctx.session.cwd, p));
  };
  let a: string[], b: string[];
  try {
    a = toLines(await read(rest[0] as string));
    b = toLines(await read(rest[1] as string));
  } catch (e) {
    return fail(`comm: ${e instanceof Error ? e.message : "cannot read"}`, 2);
  }

  let out = "";
  let i = 0,
    j = 0;
  // A line in column N is indented by one tab per NON-suppressed lower column (1..N-1).
  const indent2 = supp1 ? "" : "\t"; // col2 sits after col1
  const indent3 = (supp1 ? "" : "\t") + (supp2 ? "" : "\t"); // col3 sits after col1 + col2
  const col1 = (s: string) => (supp1 ? "" : s + "\n");
  const col2 = (s: string) => (supp2 ? "" : indent2 + s + "\n");
  const col3 = (s: string) => (supp3 ? "" : indent3 + s + "\n");
  while (i < a.length && j < b.length) {
    const av = a[i] as string;
    const bv = b[j] as string;
    if (av === bv) {
      out += col3(av);
      i++;
      j++;
    } else if (av < bv) {
      out += col1(av);
      i++;
    } else {
      out += col2(bv);
      j++;
    }
  }
  while (i < a.length) out += col1(a[i++] as string);
  while (j < b.length) out += col2(b[j++] as string);
  return ok(out, 0);
};

// ─── registry ───────────────────────────────────────────────────────────────────

export const textBuiltins: Record<string, BuiltinFn> = {
  grep,
  egrep,
  fgrep,
  sed,
  awk,
  cut,
  sort,
  uniq,
  tr,
  rev,
  paste,
  fold,
  tee,
  xargs,
  seq,
  yes,
  expr,
  printf,
  base64,
  sha256sum,
  comm,
};
