// parser.ts — a POSIX-ish shell lexer + recursive-descent parser.
//
// Pipeline stage 1+2: raw string → token stream → AST (the types in ./types). It does NOT evaluate
// anything — every expansion ($VAR, $(...), $((...)), ${...}, globs) is emitted as a structured
// WordPart for the expander to resolve later. Keeping evaluation out of the parser is what makes the
// grammar portable: this file touches no platform at all, only strings, so it is identically correct
// in a browser, in node, and inside a Cloudflare Worker.
//
// The lexer is intentionally inline (a handful of small functions) and pure TS. The whole thing is
// reentrant: command substitutions recursively call `parse(inner)` during tokenization, before the
// parser proper touches any of its (local) state.
//
// Ported unchanged from the deleted `deployments/platform/cloudflare/web-app-worker/src/editors/ide/terminal/shell/parser.ts`.

import type {
  Script,
  Word,
  WordPart,
  Redirect,
  ParamOp,
  Command,
  SimpleCommand,
  Pipeline,
  AndOr,
  Subshell,
  Group,
  IfClause,
  ForClause,
  WhileClause,
  CaseClause,
  FunctionDef,
} from "./types";

export class ShellParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShellParseError";
  }
}

function err(msg: string): never {
  throw new ShellParseError(msg);
}

// ─── Tokens ─────────────────────────────────────────────────────────────────────

type Tok =
  | { kind: "word"; parts: WordPart[]; raw: string; reserved: string | null }
  | { kind: "op"; value: string; here?: string; strip?: boolean }
  | { kind: "io"; n: number }
  | { kind: "newline" };

const REDIR_OPS = new Set([">", ">>", "<", "<<", "<<<", ">&", "<&", "&>"]);
const META = "|&;<>()";

function isMeta(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || META.indexOf(c) >= 0;
}

// ─── Word reader ────────────────────────────────────────────────────────────────
// Parses a run of source into WordPart[]. With stopAtMeta=true it stops at the first unquoted
// shell metacharacter (used by the tokenizer); with stopAtMeta=false it consumes the whole string
// (used for ${…} arguments and assignment values, where spaces are literal).

function pushLit(parts: WordPart[], v: string, quoted: boolean): void {
  const last = parts[parts.length - 1];
  if (last && last.t === "lit" && Boolean(last.quoted) === quoted) {
    last.v += v;
    return;
  }
  parts.push(quoted ? { t: "lit", v, quoted: true } : { t: "lit", v });
}

function readParts(
  src: string,
  start: number,
  stopAtMeta: boolean,
): { parts: WordPart[]; end: number } {
  const parts: WordPart[] = [];
  let i = start;
  while (i < src.length) {
    const c = src[i]!;
    if (stopAtMeta && isMeta(c)) break;
    if (c === "'") {
      const close = src.indexOf("'", i + 1);
      if (close < 0) err("unterminated single quote");
      pushLit(parts, src.slice(i + 1, close), true);
      i = close + 1;
    } else if (c === '"') {
      i = readDoubleQuoted(src, i + 1, parts);
    } else if (c === "\\") {
      const n = src[i + 1];
      if (n === undefined) {
        pushLit(parts, "\\", true);
        i++;
      } else if (n === "\n") {
        i += 2; // line continuation — disappears
      } else {
        pushLit(parts, n, true);
        i += 2;
      }
    } else if (c === "$") {
      i = readDollar(src, i, parts, false);
    } else if (c === "`") {
      const r = readBacktick(src, i);
      parts.push({ t: "cmd", script: parse(r.inner) });
      i = r.end;
    } else {
      pushLit(parts, c!, false);
      i++;
    }
  }
  return { parts, end: i };
}

// i is the index just after the opening `"`. Returns index just after the closing `"`.
function readDoubleQuoted(src: string, i: number, parts: WordPart[]): number {
  while (i < src.length) {
    const c = src[i]!;
    if (c === '"') return i + 1;
    if (c === "\\") {
      const n = src[i + 1];
      if (n === undefined) {
        pushLit(parts, "\\", true);
        i++;
      } else if (n === '"' || n === "\\" || n === "$" || n === "`") {
        pushLit(parts, n, true);
        i += 2;
      } else if (n === "\n") {
        i += 2; // line continuation
      } else {
        pushLit(parts, "\\", true); // backslash is literal before other chars in dquotes
        i++;
      }
    } else if (c === "$") {
      i = readDollar(src, i, parts, true);
    } else if (c === "`") {
      const r = readBacktick(src, i);
      parts.push({ t: "cmd", script: parse(r.inner), quoted: true });
      i = r.end;
    } else {
      pushLit(parts, c, true);
      i++;
    }
  }
  err("unterminated double quote");
}

// i is at the `$`. Appends one part (or a literal `$`) and returns the new index. `quotedCtx` is true
// inside double quotes, where the resulting expansion must not be word-split/glob-expanded later.
function readDollar(src: string, i: number, parts: WordPart[], quotedCtx: boolean): number {
  const q = quotedCtx ? { quoted: true as const } : {};
  const n = src[i + 1];
  if (n === "{") {
    const r = readBrace(src, i + 2);
    parts.push({ ...parseParam(r.content), ...q });
    return r.end;
  }
  if (n === "(") {
    if (src[i + 2] === "(") {
      const r = readArith(src, i + 3);
      parts.push({ t: "arith", src: r.src, ...q });
      return r.end;
    }
    const r = scanParens(src, i + 2);
    parts.push({ t: "cmd", script: parse(r.inner), ...q });
    return r.end;
  }
  if (n !== undefined && "?@*#$!-".indexOf(n) >= 0) {
    parts.push({ t: "param", name: n, ...q });
    return i + 2;
  }
  if (n !== undefined && n >= "0" && n <= "9") {
    parts.push({ t: "param", name: n, ...q }); // single digit positional ($12 → $1 then "2")
    return i + 2;
  }
  if (n !== undefined && /[A-Za-z_]/.test(n)) {
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i + 1));
    const name = m ? m[0] : "";
    parts.push({ t: "param", name, ...q });
    return i + 1 + name.length;
  }
  // A lone `$`.
  pushLit(parts, "$", quotedCtx);
  return i + 1;
}

// i is just after the opening `` ` ``. Returns the unescaped inner program + index after closing.
function readBacktick(src: string, i: number): { inner: string; end: number } {
  let j = i + 1;
  let out = "";
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      const nx = src[j + 1];
      if (nx === "`" || nx === "\\" || nx === "$") {
        out += nx;
        j += 2;
      } else {
        out += c;
        j++;
      }
    } else if (c === "`") {
      return { inner: out, end: j + 1 };
    } else {
      out += c;
      j++;
    }
  }
  err("unterminated backtick command substitution");
}

// i is just after `$(`. Returns the raw inner text + index after the matching `)`.
function scanParens(src: string, i: number): { inner: string; end: number } {
  let depth = 1;
  let j = i;
  const start = i;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "'") {
      const k = src.indexOf("'", j + 1);
      if (k < 0) err("unterminated single quote");
      j = k + 1;
      continue;
    }
    if (c === '"') {
      j = skipDouble(src, j + 1);
      continue;
    }
    if (c === "`") {
      j = findBacktickEnd(src, j + 1);
      continue;
    }
    if (c === "(") {
      depth++;
      j++;
      continue;
    }
    if (c === ")") {
      depth--;
      if (depth === 0) return { inner: src.slice(start, j), end: j + 1 };
      j++;
      continue;
    }
    j++;
  }
  err("unterminated command substitution");
}

// i is just after `$((`. Returns the raw arithmetic source + index after the closing `))`.
function readArith(src: string, i: number): { src: string; end: number } {
  let depth = 0;
  let out = "";
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === "(") {
      depth++;
      out += c;
      j++;
    } else if (c === ")") {
      if (depth > 0) {
        depth--;
        out += c;
        j++;
      } else if (src[j + 1] === ")") {
        return { src: out, end: j + 2 };
      } else {
        out += c;
        j++;
      }
    } else {
      out += c;
      j++;
    }
  }
  err("unterminated arithmetic expansion");
}

// i is just after `${`. Returns the raw inner content + index after the matching `}`.
function readBrace(src: string, i: number): { content: string; end: number } {
  let depth = 1;
  let out = "";
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      out += c + (src[j + 1] ?? "");
      j += 2;
      continue;
    }
    if (c === "'") {
      const k = src.indexOf("'", j + 1);
      if (k < 0) err("unterminated single quote");
      out += src.slice(j, k + 1);
      j = k + 1;
      continue;
    }
    if (c === '"') {
      const k = skipDouble(src, j + 1);
      out += src.slice(j, k);
      j = k;
      continue;
    }
    if (c === "`") {
      const k = findBacktickEnd(src, j + 1);
      out += src.slice(j, k);
      j = k;
      continue;
    }
    if (c === "$" && src[j + 1] === "(") {
      const r = scanParens(src, j + 2);
      out += src.slice(j, r.end);
      j = r.end;
      continue;
    }
    if (c === "{") {
      depth++;
      out += c;
      j++;
      continue;
    }
    if (c === "}") {
      depth--;
      if (depth === 0) return { content: out, end: j + 1 };
      out += c;
      j++;
      continue;
    }
    out += c;
    j++;
  }
  err("unterminated ${ expansion");
}

// i is just after an opening `"`. Returns index after the closing `"` (respecting backslash escapes).
function skipDouble(src: string, i: number): number {
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === '"') return j + 1;
    j++;
  }
  err("unterminated double quote");
}

// i is just after an opening `` ` ``. Returns index after the closing backtick.
function findBacktickEnd(src: string, i: number): number {
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") return j + 1;
    j++;
  }
  err("unterminated backtick command substitution");
}

// ─── Parameter expansion ────────────────────────────────────────────────────────

function parseParam(content: string): WordPart {
  if (content === "") err("bad substitution: ${}");
  // ${#NAME} — length
  if (content[0] === "#" && content.length > 1) {
    return { t: "param", name: content.slice(1), op: "len" };
  }
  // Read the parameter name (alnum name, all-digit positional, or a single special char).
  let name: string;
  let rest: string;
  const alnum = /^[A-Za-z_][A-Za-z0-9_]*/.exec(content);
  if (alnum) {
    name = alnum[0];
    rest = content.slice(alnum[0].length);
  } else {
    const digits = /^[0-9]+/.exec(content);
    if (digits) {
      name = digits[0];
      rest = content.slice(digits[0].length);
    } else {
      name = content[0]!;
      rest = content.slice(1);
    }
  }
  if (rest === "") return { t: "param", name };

  const c0 = rest[0];
  if (c0 === ":") {
    const c1 = rest[1];
    if (c1 === "-" || c1 === "=" || c1 === "+" || c1 === "?") {
      return {
        t: "param",
        name,
        op: (":" + c1) as ParamOp,
        arg: parseWordFromString(rest.slice(2)),
      };
    }
    // ${NAME:offset:length} / ${NAME:offset} — arg holds the literal "offset:length" text.
    return { t: "param", name, op: "sub", arg: [{ t: "lit", v: rest.slice(1) }] };
  }
  if (c0 === "-" || c0 === "=" || c0 === "+" || c0 === "?") {
    return { t: "param", name, op: c0 as ParamOp, arg: parseWordFromString(rest.slice(1)) };
  }
  if (c0 === "#") {
    if (rest[1] === "#")
      return { t: "param", name, op: "##", arg: parseWordFromString(rest.slice(2)) };
    return { t: "param", name, op: "#", arg: parseWordFromString(rest.slice(1)) };
  }
  if (c0 === "%") {
    if (rest[1] === "%")
      return { t: "param", name, op: "%%", arg: parseWordFromString(rest.slice(2)) };
    return { t: "param", name, op: "%", arg: parseWordFromString(rest.slice(1)) };
  }
  err("bad substitution: ${" + content + "}");
}

function parseWordFromString(s: string): Word {
  return readParts(s, 0, false).parts;
}

// ─── Tokenizer ──────────────────────────────────────────────────────────────────

function computeReserved(parts: WordPart[]): string | null {
  // A token can be a reserved word / name / assignment-keyword only if it is a single unquoted literal.
  const only = parts[0];
  if (parts.length === 1 && only && only.t === "lit" && !only.quoted) return only.v;
  return null;
}

function readHeredocDelim(src: string, i: number): { delim: string; end: number } {
  let j = i;
  let delim = "";
  while (j < src.length) {
    const c = src[j]!;
    if (c === " " || c === "\t" || c === "\n" || META.indexOf(c) >= 0) break;
    if (c === "'") {
      const k = src.indexOf("'", j + 1);
      if (k < 0) err("unterminated single quote");
      delim += src.slice(j + 1, k);
      j = k + 1;
    } else if (c === '"') {
      let k = j + 1;
      while (k < src.length && src[k] !== '"') {
        if (
          src[k] === "\\" &&
          (src[k + 1] === '"' || src[k + 1] === "\\" || src[k + 1] === "$" || src[k + 1] === "`")
        ) {
          delim += src[k + 1];
          k += 2;
        } else {
          delim += src[k];
          k++;
        }
      }
      if (k >= src.length) err("unterminated double quote");
      j = k + 1;
    } else if (c === "\\") {
      delim += src[j + 1] ?? "";
      j += 2;
    } else {
      delim += c;
      j++;
    }
  }
  return { delim, end: j };
}

function lexHeredocOp(
  src: string,
  i: number,
  strip: boolean,
  toks: Tok[],
  pending: { tok: Tok; delim: string; strip: boolean }[],
): number {
  let j = i + (strip ? 3 : 2);
  while (src[j] === " " || src[j] === "\t") j++;
  const { delim, end } = readHeredocDelim(src, j);
  if (delim === "") err("expected here-document delimiter");
  const tok: Tok = { kind: "op", value: "<<", strip };
  toks.push(tok);
  pending.push({ tok, delim, strip });
  return end;
}

function collectHeredocs(
  src: string,
  pos: number,
  pending: { tok: Tok; delim: string; strip: boolean }[],
): number {
  for (const h of pending) {
    let body = "";
    while (pos < src.length) {
      let eol = src.indexOf("\n", pos);
      if (eol < 0) eol = src.length;
      const lineText = src.slice(pos, eol);
      const cmp = h.strip ? lineText.replace(/^\t+/, "") : lineText;
      if (cmp === h.delim) {
        pos = eol + 1;
        break;
      }
      body += cmp + "\n";
      pos = eol + 1;
      if (eol >= src.length) break;
    }
    (h.tok as { here?: string }).here = body;
  }
  pending.length = 0;
  return pos;
}

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  const pending: { tok: Tok; delim: string; strip: boolean }[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\\" && src[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === "\n") {
      toks.push({ kind: "newline" });
      i++;
      if (pending.length) i = collectHeredocs(src, i, pending);
      continue;
    }
    if (c === "#") {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl;
      continue;
    }

    const three = src.slice(i, i + 3);
    const two = src.slice(i, i + 2);
    if (three === "<<<") {
      toks.push({ kind: "op", value: "<<<" });
      i += 3;
      continue;
    }
    if (three === "<<-") {
      i = lexHeredocOp(src, i, true, toks, pending);
      continue;
    }
    if (two === "<<") {
      i = lexHeredocOp(src, i, false, toks, pending);
      continue;
    }
    if (
      two === "&&" ||
      two === "||" ||
      two === ";;" ||
      two === ">>" ||
      two === ">&" ||
      two === "<&" ||
      two === "&>"
    ) {
      toks.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (c === ";" || c === "&" || c === "|" || c === "<" || c === ">" || c === "(" || c === ")") {
      toks.push({ kind: "op", value: c });
      i++;
      continue;
    }

    // An IO number is digits immediately followed by a redirection operator (no space).
    if (c >= "0" && c <= "9") {
      let k = i;
      while (k < src.length && src[k]! >= "0" && src[k]! <= "9") k++;
      if (src[k] === "<" || src[k] === ">") {
        toks.push({ kind: "io", n: parseInt(src.slice(i, k), 10) });
        i = k;
        continue;
      }
    }

    const { parts, end } = readParts(src, i, true);
    if (end === i) err("unexpected character: " + JSON.stringify(c));
    toks.push({ kind: "word", parts, raw: src.slice(i, end), reserved: computeReserved(parts) });
    i = end;
  }
  return toks;
}

// ─── Parser ─────────────────────────────────────────────────────────────────────

const KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "for",
  "in",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "function",
  "{",
  "}",
  "!",
]);

function isNameStr(s: string | null): s is string {
  return !!s && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
}

export function parse(raw: string): Script {
  const toks = tokenize(raw);
  let p = 0;

  const peek = (off = 0): Tok | undefined => toks[p + off];

  const tokDesc = (t: Tok | undefined): string => {
    if (!t) return "end of input";
    if (t.kind === "word") return "`" + t.raw + "`";
    if (t.kind === "op") return "`" + t.value + "`";
    if (t.kind === "io") return "io-number " + t.n;
    return "newline";
  };

  // Label used for terminator matching: the reserved word for words, the op value, "" otherwise.
  const label = (t: Tok | undefined): string => {
    if (!t) return "EOF";
    if (t.kind === "word") return t.reserved ?? "";
    if (t.kind === "op") return t.value;
    if (t.kind === "newline") return "\n";
    return "";
  };

  const skipNewlines = (): void => {
    while (peek()?.kind === "newline") p++;
  };

  const expectOp = (v: string): void => {
    const t = peek();
    if (t && t.kind === "op" && t.value === v) {
      p++;
      return;
    }
    err("expected `" + v + "` but found " + tokDesc(t));
  };

  const expectWord = (reserved: string): void => {
    const t = peek();
    if (t && t.kind === "word" && t.reserved === reserved) {
      p++;
      return;
    }
    err("expected `" + reserved + "` but found " + tokDesc(t));
  };

  const isRedirStart = (t: Tok | undefined): boolean =>
    !!t && (t.kind === "io" || (t.kind === "op" && REDIR_OPS.has(t.value)));

  function parseRedirect(): Redirect {
    let fd: number | undefined;
    const t = peek();
    if (t && t.kind === "io") {
      fd = t.n;
      p++;
    }
    const o = peek();
    if (!o || o.kind !== "op" || !REDIR_OPS.has(o.value)) err("expected a redirection operator");
    const op = (o as { kind: "op"; value: string; here?: string }).value;
    const here = (o as { here?: string }).here;
    p++;
    if (op === "<<") {
      return { fd, op: "<<", here: here ?? "" };
    }
    const w = peek();
    if (!w || w.kind !== "word") err("expected a redirection target but found " + tokDesc(w));
    p++;
    return { fd, op: op as Redirect["op"], target: w.parts };
  }

  function finishRedirs<T extends { redirs: Redirect[] }>(node: T): T {
    while (isRedirStart(peek())) node.redirs.push(parseRedirect());
    return node;
  }

  function isAssign(t: Tok): boolean {
    return t.kind === "word" && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t.raw);
  }

  function parseSimple(): SimpleCommand {
    const assigns: { name: string; value: Word }[] = [];
    const words: Word[] = [];
    const redirs: Redirect[] = [];
    for (;;) {
      const t = peek();
      if (!t) break;
      if (isRedirStart(t)) {
        redirs.push(parseRedirect());
        continue;
      }
      if (t.kind === "word") {
        if (words.length === 0 && isAssign(t)) {
          const eq = t.raw.indexOf("=");
          assigns.push({
            name: t.raw.slice(0, eq),
            value: parseWordFromString(t.raw.slice(eq + 1)),
          });
          p++;
          continue;
        }
        words.push(t.parts);
        p++;
        continue;
      }
      break;
    }
    return { type: "simple", assigns, words, redirs };
  }

  function parseList(stops: Set<string>): Script {
    const items: { andor: AndOr; background: boolean }[] = [];
    for (;;) {
      skipNewlines();
      const t = peek();
      if (!t) break;
      const lab = label(t);
      if (lab !== "" && stops.has(lab)) break;

      const andor = parseAndOr();
      let background = false;
      const sep = peek();
      if (sep && sep.kind === "op" && sep.value === "&") {
        background = true;
        p++;
      } else if (sep && sep.kind === "op" && sep.value === ";") {
        p++;
      } else if (sep && sep.kind === "newline") {
        p++;
      } else if (sep) {
        const l2 = label(sep);
        if (!stops.has(l2)) err("unexpected token " + tokDesc(sep));
      }
      items.push({ andor, background });
    }
    return { type: "script", items };
  }

  function parseAndOr(): AndOr {
    const first = parsePipeline();
    const rest: { op: "&&" | "||"; pipeline: Pipeline }[] = [];
    for (;;) {
      const t = peek();
      if (t && t.kind === "op" && (t.value === "&&" || t.value === "||")) {
        const op = t.value;
        p++;
        skipNewlines();
        rest.push({ op, pipeline: parsePipeline() });
      } else break;
    }
    return { type: "andor", first, rest };
  }

  function parsePipeline(): Pipeline {
    let negate = false;
    const t = peek();
    if (t && t.kind === "word" && t.reserved === "!") {
      negate = true;
      p++;
      skipNewlines();
    }
    const commands: Command[] = [parseCommand()];
    for (;;) {
      const o = peek();
      if (o && o.kind === "op" && o.value === "|") {
        p++;
        skipNewlines();
        commands.push(parseCommand());
      } else break;
    }
    return { type: "pipeline", commands, negate };
  }

  function parseCommand(): Command {
    const t = peek();
    if (!t) err("unexpected end of input");
    if (t.kind === "op" && t.value === "(") return finishRedirs(parseSubshell());
    if (t.kind === "word" && t.reserved) {
      switch (t.reserved) {
        case "if":
          return finishRedirs(parseIf());
        case "for":
          return finishRedirs(parseFor());
        case "while":
          return finishRedirs(parseWhile(false));
        case "until":
          return finishRedirs(parseWhile(true));
        case "case":
          return finishRedirs(parseCase());
        case "{":
          return finishRedirs(parseGroup());
        case "function":
          return parseFunctionKw();
      }
    }
    // Function definition short form: NAME ( )
    if (t.kind === "word" && isNameStr(t.reserved) && !KEYWORDS.has(t.reserved)) {
      const t1 = peek(1);
      const t2 = peek(2);
      if (
        t1 &&
        t1.kind === "op" &&
        t1.value === "(" &&
        t2 &&
        t2.kind === "op" &&
        t2.value === ")"
      ) {
        return parseFunctionShort();
      }
    }
    return parseSimple();
  }

  function parseSubshell(): Subshell {
    p++; // (
    const body = parseList(new Set([")"]));
    expectOp(")");
    return { type: "subshell", body, redirs: [] };
  }

  function parseGroup(): Group {
    p++; // { (a reserved word token)
    const body = parseList(new Set(["}"]));
    expectWord("}");
    return { type: "group", body, redirs: [] };
  }

  function parseDoGroup(): Script {
    expectWord("do");
    const body = parseList(new Set(["done"]));
    expectWord("done");
    return body;
  }

  function parseIf(): IfClause {
    p++; // if
    const cond = parseList(new Set(["then"]));
    expectWord("then");
    const thenBody = parseList(new Set(["elif", "else", "fi"]));
    const elifs: { cond: Script; then: Script }[] = [];
    while (peek()?.kind === "word" && (peek() as { reserved?: string }).reserved === "elif") {
      p++;
      const c = parseList(new Set(["then"]));
      expectWord("then");
      const b = parseList(new Set(["elif", "else", "fi"]));
      elifs.push({ cond: c, then: b });
    }
    let elseBody: Script | undefined;
    if (peek()?.kind === "word" && (peek() as { reserved?: string }).reserved === "else") {
      p++;
      elseBody = parseList(new Set(["fi"]));
    }
    expectWord("fi");
    return { type: "if", cond, then: thenBody, elifs, else: elseBody, redirs: [] };
  }

  function parseWhile(until: boolean): WhileClause {
    p++; // while / until
    const cond = parseList(new Set(["do"]));
    const body = parseDoGroup();
    return { type: "while", until, cond, body, redirs: [] };
  }

  function parseFor(): ForClause {
    p++; // for
    const nt = peek();
    if (!nt || nt.kind !== "word" || !isNameStr(nt.reserved)) err("expected a name after `for`");
    const varName = (nt as { reserved: string }).reserved;
    p++;
    let hasIn = false;
    const items: Word[] = [];
    skipNewlines();
    const t = peek();
    if (t && t.kind === "word" && t.reserved === "in") {
      hasIn = true;
      p++;
      for (;;) {
        const w = peek();
        if (!w || w.kind !== "word") break;
        if (w.reserved === "do" || w.reserved === "in") break;
        items.push(w.parts);
        p++;
      }
    }
    while (peek()?.kind === "op" && (peek() as { value?: string }).value === ";") p++;
    skipNewlines();
    const body = parseDoGroup();
    return { type: "for", var: varName, items, hasIn, body, redirs: [] };
  }

  function parseCase(): CaseClause {
    p++; // case
    const wt = peek();
    if (!wt || wt.kind !== "word") err("expected a word after `case`");
    const word = wt.parts;
    p++;
    skipNewlines();
    expectWord("in");
    skipNewlines();
    const cases: { patterns: Word[]; body: Script }[] = [];
    for (;;) {
      const t = peek();
      if (!t) err("expected `esac`");
      if (t.kind === "word" && t.reserved === "esac") break;
      if (peek()?.kind === "op" && (peek() as { value?: string }).value === "(") p++;
      const patterns: Word[] = [];
      for (;;) {
        const pw = peek();
        if (!pw || pw.kind !== "word") err("expected a case pattern but found " + tokDesc(pw));
        patterns.push(pw.parts);
        p++;
        if (peek()?.kind === "op" && (peek() as { value?: string }).value === "|") {
          p++;
          continue;
        }
        break;
      }
      expectOp(")");
      const body = parseList(new Set([";;", "esac"]));
      if (peek()?.kind === "op" && (peek() as { value?: string }).value === ";;") p++;
      skipNewlines();
      cases.push({ patterns, body });
    }
    expectWord("esac");
    return { type: "case", word, cases, redirs: [] };
  }

  function parseFunctionKw(): FunctionDef {
    p++; // function
    const nt = peek();
    if (!nt || nt.kind !== "word" || nt.reserved === null) err("expected a function name");
    const name = (nt as { reserved: string }).reserved;
    p++;
    if (peek()?.kind === "op" && (peek() as { value?: string }).value === "(") {
      expectOp("(");
      expectOp(")");
    }
    skipNewlines();
    const body = parseCommand();
    return { type: "func", name, body };
  }

  function parseFunctionShort(): FunctionDef {
    const nt = peek();
    const name = (nt as { reserved: string }).reserved;
    p++; // name
    expectOp("(");
    expectOp(")");
    skipNewlines();
    const body = parseCommand();
    return { type: "func", name, body };
  }

  return parseList(new Set<string>());
}
