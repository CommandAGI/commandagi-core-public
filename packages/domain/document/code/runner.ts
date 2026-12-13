// THE CODE RUNNER — what runs INSIDE the sandbox: a code file's text in, its declared op graph out.
//
// A `.ts` / `.tsx` / `.js` / `.jsx` file is compiled (sucrase: types stripped, JSX against the SDK's design
// runtime, ES modules to CommonJS) and run as a function whose only way out is `require`, which answers
// the SDK, the importers' modules and the files it imports by relative path (`./imports.ts`), and nothing else:
//
//   commandagi/design            the SDK's compositional primitives (sdk/typescript/src/design)
//   commandagi/jsx-runtime       its JSX runtime (a `.tsx` / `.jsx` file is compiled against it)
//   @jscad/modeling, replicad    the JSCAD and replicad importers (structure, not their kernels)
//   tscircuit                    nothing to import: tscircuit's JSX tags are read by the runtime
//
// Then `declarationOf` (the SDK's) turns the module's exports and the node's inputs into the op graph, and
// the graph is checked (well formed, within the size bounds) before it leaves. A `.tsx` / `.jsx` file is compiled
// with `__source={i}` after each element's tag name (`./jsx-source.ts`): a node an element declared leaves with
// `meta.source` saying where the element is and the span of each attribute, so an editor can write an edit back; what a
// node holds that is not a node (a clip's notes) names its elements in `meta.sources`, by key. The code nodes a file declares
// have their `source` rewritten relative to the document that was opened (`resolveCodePath`), so every
// source in an expanded graph means one file.
//
// A file that declares a document that is not a graph (a workbook, a page, a company, an RFC, a case) leaves
// it as `document` beside an empty graph: `{ format, document, sources }`, each part's element keyed in `sources` as a
// node's are in `meta.sources`. That is the one shape a run returns; each editor reads the half it needs.
//
// This module has no DOM and does no I/O. The ISOLATION is the host's: `./worker.ts` runs it in a Web Worker
// with the network taken away and a time limit (`./client.ts`); the local host in a vm context (`./context.ts`); the
// api worker compiles here and runs `declareCompiled` inside QuickJS (`./quickjs.ts`); tests run it in-process on
// trusted text.

import { transform } from "sucrase";
import { codeLanguage, CODE_LIMITS, type CodeRunInput, type CodeRunOutput } from "./bounds.js";
import { declareCompiled, factorySource, type CodeFactory, type Declared, type ImportedModule } from "./declare.js";
import { applyEdits, jsxSourceEdits, scanJsx } from "./jsx-source.js";
import { elementSource, type SourceElement } from "./source-map.js";
import { callEdits, scanCalls } from "./call-source.js";
import { callEvaluations, isCallMark, type HelperRecord } from "./helper-record.js";
import { helperCalls, helperEdits, helperSource, isHelperMarker, type HelperCall } from "./helper-calls.js";
import { fileNumbers, numberEdits, type FileNumber } from "./file-numbers.js";

export { boundGraph, codeLanguage, CODE_LIMITS } from "./bounds.js";
export type { CodeDocument, CodeRunInput, CodeRunOutput } from "./bounds.js";
export { declareCompiled, factorySource, sandboxModules, type CodeFactory, type Declared, type ImportedModule } from "./declare.js";
export { gatherImports, gatherPythonFiles, importingRun, IMPORT_LIMITS } from "./imports.js";

/**
 * `export const A = 1, B = 2;` as `const A = 1, B = 2;` and `export { A, B };` at the end of the file: sucrase's
 * imports transform exports only the first name of a declaration list (the rest became undeclared globals). The
 * `export` keyword is blanked in place, so every line and column stays where the author wrote it. A destructuring
 * pattern in the list exports each name it binds (`export const { a, b: c } = o, D = 1;` exports a, c and D).
 */
export function exportedLists(source: string): string {
  const head = /(^|[;\n{}])([ \t]*)export([ \t]+)(?:const|let|var)\b/g;
  const names: string[] = [];
  let out = source;
  for (let m = head.exec(source); m; m = head.exec(source)) {
    const start = m.index + m[1]!.length + m[2]!.length;
    const found = declaredNames(source, m.index + m[0].length);
    if (!found || found.length < 2) continue;
    out = out.slice(0, start) + "      " + out.slice(start + 6);
    names.push(...found);
  }
  return names.length ? `${out}\nexport { ${names.join(", ")} };\n` : source;
}

/** Each offset of `text` outside strings, templates and comments, with the depth of brackets open before it. */
function* scanned(text: string): Generator<{ i: number; c: string; depth: number }> {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    yield { i, c, depth };
  }
}

/** The offset just past the bracket that closes the one at `open`, or -1. */
function closing(s: string, open: number): number {
  for (const { i, depth } of scanned(s.slice(open))) if (depth === 0) return open + i + 1;
  return -1;
}

/** The names a destructuring pattern binds: `{ a, b: c, d = 1, ...e }` → a, c, d, e; `[x, , [y]]` → x, y. */
function patternNames(pattern: string): string[] | null {
  const kind = pattern[0];
  const inner = pattern.slice(1, -1);
  const elements: string[] = [];
  let from = 0;
  for (const { i, c, depth } of scanned(inner)) if (depth === 0 && c === ",") (elements.push(inner.slice(from, i)), (from = i + 1));
  elements.push(inner.slice(from));
  const names: string[] = [];
  for (const raw of elements) {
    let e = raw.trim().replace(/^\.\.\./, "");
    if (!e) continue;
    const at = (char: string) => {
      for (const { i, c, depth } of scanned(e)) if (depth === 0 && c === char && (char !== "=" || (e[i + 1] !== ">" && e[i + 1] !== "="))) return i;
      return -1;
    };
    if (kind === "{") {
      const colon = at(":");
      if (colon >= 0) e = e.slice(colon + 1).trim();
    }
    const eq = at("=");
    if (eq >= 0) e = e.slice(0, eq).trim();
    if (e.startsWith("{") || e.startsWith("[")) {
      const nested = patternNames(e);
      if (!nested) return null;
      names.push(...nested);
    } else if (/^[A-Za-z_$][\w$]*$/.test(e)) names.push(e);
    else return null;
  }
  return names;
}

/** The names a declaration list declares from `at` (after its keyword) to its end; null when it cannot be read. */
function declaredNames(s: string, at: number): string[] | null {
  const names: string[] = [];
  const ident = (i: number): number => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (s[i] === "{" || s[i] === "[") {
      const end = closing(s, i);
      const bound = end < 0 ? null : patternNames(s.slice(i, end));
      if (!bound) return -1;
      names.push(...bound);
      return end;
    }
    const m = /^[A-Za-z_$][\w$]*/.exec(s.slice(i, i + 256));
    if (!m) return -1;
    names.push(m[0]);
    return i + m[0].length;
  };
  let i = ident(at);
  if (i < 0) return null;
  const stack: string[] = [];
  let last = "";
  while (i < s.length) {
    const c = s[i]!;
    if (c === "/" && s[i + 1] === "/") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      i = end < 0 ? s.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'" || (c === "`" && stack.at(-1) !== "`")) {
      if (c === "`") {
        stack.push("`");
        i++;
        continue;
      }
      for (i++; i < s.length && s[i] !== c && s[i] !== "\n"; i++) if (s[i] === "\\") i++;
      i++;
      last = c;
      continue;
    }
    if (stack.at(-1) === "`") {
      if (c === "\\") i += 2;
      else if (c === "`") (stack.pop(), i++, (last = c));
      else if (c === "$" && s[i + 1] === "{") (stack.push("${"), (i += 2));
      else i++;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") stack.push(c);
    else if (c === ")" || c === "]" || c === "}") {
      if (!stack.length) return names;
      stack.pop();
    } else if (!stack.length) {
      if (c === ";") return names;
      if (c === ",") {
        i = ident(i + 1);
        if (i < 0) return null;
        last = "x";
        continue;
      }
      // A line break ends the statement unless the expression goes on across it.
      if (c === "\n" && last && !/[,=+\-*/%&|^!?:<>.(~]/.test(last)) {
        let j = i;
        while (j < s.length && /\s/.test(s[j]!)) j++;
        if (!/[,=+\-*/%&|^?:<>.([`]/.test(s[j] ?? "")) return names;
      }
    }
    if (!/\s/.test(c)) last = c;
    i++;
  }
  return names;
}

/** Compile a TS / TSX / JS / JSX file to a CommonJS function body. */
export function compileCode(path: string, source: string): string {
  const lang = codeLanguage(path);
  if (!lang || lang === "py" || lang === "rs") throw new Error(`${path} is not a .ts, .tsx, .js or .jsx file`);
  const transforms: ("typescript" | "jsx" | "imports")[] = ["imports"];
  if (lang === "ts" || lang === "tsx") transforms.unshift("typescript");
  if (lang === "tsx" || lang === "jsx") transforms.unshift("jsx");
  const options = { jsxRuntime: "automatic", jsxImportSource: "commandagi", production: true, disableESTransforms: true, filePath: path } as const;
  const compile = (text: string) => {
    // A declaration list that exports several names is split on the file without its types (a type's own commas,
    // `Map<string, number>`, are not a list's), then made a module (`exportedLists`).
    if (exportedLists(text) !== text) {
      const plain = transform(text, { ...options, transforms: transforms.filter((t) => t !== "imports") }).code;
      return transform(exportedLists(plain), { ...options, transforms: ["imports"] }).code;
    }
    return transform(text, { ...options, transforms }).code;
  };
  try {
    return compile(source);
  } catch (e) {
    throw syntaxError(path, source, compile, e);
  }
}

/** Where sucrase put an error: its offset in the text, when it said one. */
const errorOffset = (e: unknown): number | null => (e && typeof e === "object" && typeof (e as { pos?: unknown }).pos === "number" ? (e as { pos: number }).pos : null);

/**
 * The first closing bracket that does not close the bracket open before it (`[f(x), y)`), outside strings, templates'
 * text, comments and regular expressions → { at, opened } (`opened`: the offset of the bracket left open, or -1), or
 * null. Sucrase backtracks out of every expression it cannot finish, so for this slip it names the start of the
 * enclosing expression, many lines above the bad token.
 */
export function bracketSlip(source: string): { at: number; opened: number } | null {
  return scanBrackets(source).slip;
}

/** The innermost bracket (or template literal) still open at the end of a text with no wrong closing bracket, or -1. */
function unclosedBracket(source: string): number {
  const { slip, open } = scanBrackets(source);
  return slip ? -1 : (open.at(-1) ?? -1);
}

function scanBrackets(source: string): { slip: { at: number; opened: number } | null; open: number[] } {
  const PAIR: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  // Each open bracket's offset; a "`" entry is a template literal, whose `${` pushes a "{".
  const open: number[] = [];
  let last = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const inTemplate = open.length > 0 && source[open[open.length - 1]!] === "`";
    if (inTemplate) {
      if (c === "\\") i++;
      else if (c === "`") open.pop();
      else if (c === "$" && source[i + 1] === "{") open.push(++i);
      continue;
    }
    if (/\s/.test(c)) continue;
    if (c === "/" && source[i + 1] === "/") {
      i = source.indexOf("\n", i);
      if (i < 0) return { slip: null, open };
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      i = source.indexOf("*/", i + 2) + 1;
      if (i <= 0) return { slip: null, open };
      continue;
    }
    if (c === "/" && (last === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(last))) {
      // A regular expression: to its closing "/", outside a character class.
      for (let cls = false, j = i + 1; j < source.length && source[j] !== "\n"; j++) {
        if (source[j] === "\\") j++;
        else if (source[j] === "[") cls = true;
        else if (source[j] === "]") cls = false;
        else if (source[j] === "/" && !cls) {
          i = j;
          break;
        }
      }
      last = "/";
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      i = j;
      last = c;
      continue;
    }
    if (c === "`" || c === "(" || c === "[" || c === "{") open.push(i);
    else if (c in PAIR) {
      const top = open.length ? source[open[open.length - 1]!] : undefined;
      if (top !== PAIR[c]) return { slip: { at: i, opened: open.length ? open[open.length - 1]! : -1 }, open };
      open.pop();
    }
    last = c;
  }
  return { slip: null, open };
}

/**
 * The words that never name a value of their own: a declaration's or a statement's keyword, and the words a type or
 * an operator puts after the value before it (`x as T`, `k in o`, `class X extends Y`). Two of them side by side are
 * never "two values of a list", and one of them at a value's place leaves no value before it.
 */
const NOT_A_VALUE = new Set([
  "abstract", "as", "asserts", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger",
  "declare", "default", "delete", "do", "else", "enum", "export", "extends", "finally", "for", "from", "function",
  "get", "if", "implements", "import", "in", "infer", "instanceof", "interface", "is", "keyof", "let", "module",
  "namespace", "new", "of", "override", "private", "protected", "public", "readonly", "return", "satisfies", "set",
  "static", "super", "switch", "throw", "try", "type", "typeof", "unique", "var", "void", "while", "with", "yield",
]);

const wordAt = (source: string, at: number): string => {
  let j = at;
  while (j + 1 < source.length && /[\w$]/.test(source[j + 1]!)) j++;
  return source.slice(at, j + 1);
};

/** The word that ends at or before `at`, ignoring the space between: `if` for the `(` of `if (a)`. */
const wordEndingAt = (source: string, at: number): string => {
  let e = at;
  while (e >= 0 && /\s/.test(source[e]!)) e--;
  let s = e;
  while (s >= 0 && /[\w$]/.test(source[s]!)) s--;
  return source.slice(s + 1, e + 1);
};

/** A statement's own parens (`if (a) b`): the value they return is not followed by another value of a list. */
const CONTROL = new Set(["if", "for", "while", "switch", "catch", "with"]);

/**
 * Whether `<…>` opens a JSX element (whose children are text) rather than holding type arguments (`Promise<void>`,
 * `Map<K, V>`, `<T extends U>`). An element's name is a tag name and its `</name>` comes later in the file; a
 * fragment (`<>`) has `</>`. A type has no children, so its `<…>` must not start a text of its own.
 */
const jsxElement = (inside: string, source: string, after: number): boolean => {
  const name = inside.trim().split(/[\s={/>]/)[0] ?? "";
  if (name !== "" && !/^[A-Za-z_$][\w$.:-]*$/.test(name)) return false;
  return source.indexOf(`</${name}`, after) >= 0;
};

/**
 * A missing comma between two values of a bracket list (`[4 5]`, `{ a: 1 b: 2 }`, `f(a b)`): the offset of the second
 * value, where the comma belongs, or null. Sucrase backtracks out of the enclosing expression for this slip and stands
 * at its start (the arrow above), so the bracket, attribute and shorthand recoveries do not see it; this scan names
 * the two adjacent values itself. It acts only where a list holds them (a bracket is open, so a `return a` or two
 * statements are not "a list"), and only where a value may begin: a number, string, closed paren or an ordinary
 * identifier (`{ a: b c }`, `[x y]`) ends the first value, while a word that continues an expression (`x as T`,
 * `for (const k in o)`), a tag's own words (`<part name="P">`) and an element's text (`<part>two words</part>`) do not.
 */
export function missingCommaSlip(source: string): number | null {
  const PAIR: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  const stack: number[] = []; // offsets of open `(` `[` `{` and the `<` of a JSX tag (read `source[offset]` for which)
  const list = () => stack.length > 0 && /^[([{]$/.test(source[stack[stack.length - 1]!]!);
  // The stack depths at which an open JSX element's children lie: inside them the text is not an expression, so its
  // words are not values. An element's `{…}` and its child elements stand deeper and hold expressions again.
  const children: number[] = [];
  const inText = () => children.length > 0 && stack.length === children[children.length - 1];
  // `last`: the end of the last value at this level (-1: none); `starts`: a value may begin at the next token;
  // `operandEnded`: the last token ended an expression, so a `/` after it divides rather than starts a regular one.
  let last = -1, starts = true, operandEnded = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const top = stack.length ? source[stack[stack.length - 1]!] : "";
    if (top === "`") {
      if (c === "\\") i++;
      else if (c === "`") { stack.pop(); last = list() && !inText() ? i + 1 : -1; starts = false; operandEnded = true; }
      else if (c === "$" && source[i + 1] === "{") { stack.push(++i); last = -1; starts = true; operandEnded = false; }
      continue;
    }
    if (/\s/.test(c)) continue;
    if (c === "/" && source[i + 1] === "/") { i = source.indexOf("\n", i); if (i < 0) return null; continue; }
    if (c === "/" && source[i + 1] === "*") { i = source.indexOf("*/", i + 2) + 1; if (i <= 0) return null; continue; }
    // An element's text is text: only a child element and a `{…}` expression end it (a `(` or a `/` in prose is prose).
    if (inText() && c !== "<" && c !== "{") continue;
    // A JSX tag `<tag …>` (or the `<` of a generic). Its name and attribute names read as separators, not values, so
    // `<part name="P" opts={…}>` is not "two values"; an attribute's `{…}` value still descends and holds a list.
    if (c === "<" && /[A-Za-z/>]/.test(source[i + 1] ?? "")) { stack.push(i); last = -1; starts = false; operandEnded = false; continue; }
    if (c === ">") {
      if (top === "<") {
        const at = stack.pop()!;
        const closing = source[at + 1] === "/";
        let b = i - 1;
        while (b > at && /\s/.test(source[b]!)) b--;
        const selfClosing = source[b] === "/";
        // An opening element starts its text, which its own closing tag ends; a self-closing one is a value.
        if (closing) {
          if (children.length && children[children.length - 1] === stack.length) children.pop();
        }
        else if (!selfClosing && jsxElement(source.slice(at + 1, b + 1), source, i + 1)) children.push(stack.length);
        last = list() && !inText() ? i + 1 : -1;
        starts = false;
        operandEnded = selfClosing || closing;
      }
      else { last = -1; starts = true; operandEnded = false; } // `>` as an operator (`x >= 0`, `=>`): a value may follow
      continue;
    }
    if (c === "(" || c === "[" || c === "{") { stack.push(i); last = -1; starts = true; operandEnded = false; continue; }
    if (c === ")" || c === "]" || c === "}") {
      if (top === PAIR[c]) {
        const open = stack.pop()!;
        // A control statement's own parens, and any `}`, are followed by a statement, not by a value (`if (a) b()`,
        // `function f() { … } num()`).
        const control = c === ")" ? CONTROL.has(wordEndingAt(source, open - 1)) : c === "}";
        last = !control && list() && !inText() ? i + 1 : -1; // a nested value ends, another may follow at this level
      }
      starts = false;
      operandEnded = true;
      continue;
    }
    // A value where the last one ended without a separator: two values side by side, so a comma is missing. A
    // keyword continues the value (`as`, `in`, `of`), and a backtick after a value tags it (``tag`…` ``): neither is
    // a second value.
    if (last >= 0 && list() && !inText()) {
      if (/[0-9"']/.test(c)) return i;
      if (/[A-Za-z_$]/.test(c) && !NOT_A_VALUE.has(wordAt(source, i))) return i;
    }
    // A regular expression is a value; a `/` after a finished expression is division. Its flags are part of it.
    if (c === "/" && !operandEnded) {
      let closed = false;
      for (let cls = false, j = i + 1; j < source.length && source[j] !== "\n"; j++) {
        if (source[j] === "\\") j++;
        else if (source[j] === "[") cls = true;
        else if (source[j] === "]") cls = false;
        else if (source[j] === "/" && !cls) { i = j; closed = true; break; }
      }
      if (closed) while (i + 1 < source.length && /[a-z]/.test(source[i + 1]!)) i++;
      last = closed && list() && !inText() ? i + 1 : -1;
      starts = false;
      operandEnded = closed;
      continue;
    }
    if (/[,;:=+\-*/%&|^<>!?~.]/.test(c)) {
      // A `!` after a value is a non-null assertion (`a!`): the value still ended there, so a `/` after it divides.
      if (c === "!" && operandEnded) { last = -1; starts = false; continue; }
      last = -1; starts = true; operandEnded = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const w = wordAt(source, i);
      i += w.length - 1;
      // An identifier is a value where one may begin; a keyword is not, and one after it may be (`return a`).
      const value = !NOT_A_VALUE.has(w);
      last = value && starts && list() && !inText() ? i + 1 : -1;
      starts = !value;
      operandEnded = value;
      continue;
    }
    if (/[0-9]/.test(c)) { while (i + 1 < source.length && /[\w.]/.test(source[i + 1]!)) i++; last = starts && list() && !inText() ? i + 1 : -1; starts = false; operandEnded = true; continue; }
    if (c === "`") { stack.push(i); last = -1; starts = false; operandEnded = false; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1; while (j < source.length && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      i = j; last = starts && list() && !inText() ? i + 1 : -1; starts = false; operandEnded = true; continue;
    }
  }
  return null;
}

/** `line:column` (both from 1) of an offset in a text. */
function placeIn(text: string, at: number): string {
  const before = text.slice(0, at);
  return `${before.split("\n").length}:${at - before.lastIndexOf("\n")}`;
}

/** The token that starts at `at` in a text, as an author would quote it ("" at the end of the text). */
export function tokenAt(text: string, at: number): string {
  const m = /^(?:[A-Za-z_$][\w$]*|\d[\w.]*|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`[^`\n]*`?|=>|\.\.\.|[=!]==?|\*\*|&&|\|\||\?\?|\?\.|[+\-*/%&|^<>]=?|\S)/.exec(text.slice(at, at + 200));
  const token = m ? m[0] : "";
  return token.length > 24 ? `${token.slice(0, 23)}…` : token;
}

/** A compiler's words with the token it stopped at: `Unexpected token ";"`, `<message> at "<token>"`, or at the end. */
function withToken(said: string, text: string, at: number): string {
  const token = tokenAt(text, at);
  if (!token) return /^Unexpected token$/.test(said) ? "Unexpected end of the file" : `${said} at the end of the file`;
  return /^Unexpected token\b/.test(said) ? said.replace(/^Unexpected token/, `Unexpected token ${JSON.stringify(token)}`) : `${said} at ${JSON.stringify(token)}`;
}

/**
 * The common plain-code slip `{ size=[1, 2] }` (an object's property written as a JSX attribute or a default value),
 * at or before `at`: the offset of its name and the name and value, or null. JavaScript refuses it after the compiler
 * has passed it, so the engine says where; V8 names the property, QuickJS the "=" and a bisection the closing brace.
 */
function shorthandSlip(source: string, at: number): { at: number; name: string; value: string } | null {
  const SLIP = /([{,]\s*)([A-Za-z_$][\w$]*)\s*=(?![=>])\s*/g;
  let found: { at: number; name: string; value: string } | null = null;
  for (let m = SLIP.exec(source); m && m.index + m[1]!.length <= at; m = SLIP.exec(source)) {
    let end = m.index + m[0].length;
    for (let depth = 0; end < source.length; end++) {
      const c = source[end]!;
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c) && depth-- === 0) break;
      else if ((c === "," && depth === 0) || c === "\n") break;
    }
    const value = source.slice(m.index + m[0].length, end).trim();
    found = { at: m.index + m[1]!.length, name: m[2]!, value: value.length > 24 ? `${value.slice(0, 23)}…` : value };
  }
  return found;
}

/**
 * The column in an author's line that a compiled line's column stands for. The compiler keeps every line but not every
 * column (types are stripped, JSX becomes calls, `export` becomes `exports.`), so the place is where the text on both
 * sides of the column agrees best with the author's line.
 */
function sourceColumn(compiled: string, line: string, col: number): number {
  const right = compiled.slice(col), left = compiled.slice(0, col);
  let best = Math.min(col, line.length), score = 0;
  for (let p = 0; p <= line.length; p++) {
    let r = 0;
    while (r < right.length && p + r < line.length && line[p + r] === right[r]) r++;
    let l = 0;
    while (l < left.length && l < p && line[p - 1 - l] === left[left.length - 1 - l]) l++;
    // The bad token itself must agree: a match of the left side only is another place.
    if (r && (r + l > score || (r + l === score && Math.abs(p - col) < Math.abs(best - col)))) (best = p), (score = r + l);
  }
  return best;
}

/**
 * A syntax error the JavaScript engine found in a compiled file, at the line and column the author wrote it. Sucrase
 * passes some code that JavaScript refuses (`{ size=[1, 2] }`, `let a` twice, `break` outside a loop), so the engine
 * is the one to say; it says where in the compiled factory (`factorySource`), which keeps the author's lines one
 * further down. `line` is from 1 and `column` from 0 in `factory`; `after`: the engine names the token after the bad
 * one (QuickJS), so the place is the token before it.
 */
export function engineSyntaxError(path: string, source: string, factory: string, message: string, line: number, column: number, after = false): Error {
  const lines = factory.split("\n");
  let at = lines.slice(0, Math.max(0, line - 1)).reduce((n, l) => n + l.length + 1, 0) + Math.max(0, column);
  if (after) {
    while (at > 0 && /\s/.test(factory[at - 1]!)) at--;
    const word = /[\w$]/.test(factory[at - 1] ?? "");
    at--;
    while (word && at > 0 && /[\w$]/.test(factory[at - 1]!)) at--;
  }
  const compiledLine = factory.slice(0, at).split("\n").length;
  const lineStart = factory.lastIndexOf("\n", at - 1) + 1;
  const authorLines = source.split("\n");
  const authorLine = Math.min(Math.max(1, compiledLine - 1), authorLines.length);
  const col = sourceColumn(lines[compiledLine - 1] ?? "", authorLines[authorLine - 1] ?? "", at - lineStart);
  let place = authorLines.slice(0, authorLine - 1).reduce((n, l) => n + l.length + 1, 0) + col;
  const said = message.replace(/^SyntaxError: /, "");
  const slip = /shorthand property initializer|expecting '}'/.test(said) ? shorthandSlip(source, place) : null;
  if (slip) {
    place = slip.at;
    return new Error(`${path}:${placeIn(source, place)}: Invalid shorthand property initializer at "${slip.name}": an object's property is name: value (${slip.name}: ${slip.value})`);
  }
  return new Error(`${path}:${placeIn(source, place)}: ${withToken(said, source, place)}`);
}

/**
 * Where a compiled body (`compileCode`'s) holds the syntax error `message`, for an engine that does not say (V8's
 * `new Function`): the shortest start of the body that `parse` refuses with the same words ends at the token the
 * engine stopped at. → { line, column } in `factorySource(body)` (line from 1, column from 0), or null.
 */
export function locateSyntaxError(body: string, message: string, parse: (text: string) => void): { line: number; column: number } | null {
  const refuses = (n: number) => {
    try {
      parse(body.slice(0, n));
      return false;
    } catch (e) {
      return e instanceof Error && e.message === message;
    }
  };
  if (!refuses(body.length)) return null;
  let lo = 0, hi = body.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (refuses(mid)) hi = mid;
    else lo = mid + 1;
  }
  // The token that ends at `lo`.
  let at = lo;
  while (at > 0 && /\s/.test(body[at - 1]!)) at--;
  if (/[\w$]/.test(body[at - 1] ?? "")) while (at > 0 && /[\w$]/.test(body[at - 1]!)) at--;
  else at = Math.max(0, at - 1);
  const before = body.slice(0, at);
  return { line: before.split("\n").length + 1, column: at - before.lastIndexOf("\n") - 1 };
}

/**
 * A compiled body's factory made by `make` (`new Function`), or the syntax error the engine found, at the author's
 * place: what the page's worker and an in-process run use, where the engine does not say where.
 */
function madeOrPlaced(path: string, source: string, body: string, make: (body: string) => CodeFactory): CodeFactory {
  try {
    return make(body);
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    const where = locateSyntaxError(body, e.message, make);
    if (!where) throw new Error(`${path}: ${e.message}`);
    throw engineSyntaxError(path, source, factorySource(body), e.message, where.line, where.column);
  }
}

/**
 * A syntax error at the line and column the author wrote it. Sucrase backtracks out of an arrow function whose body
 * does not parse and reports the error at the arrow (`export default () => (` for any error in the JSX under it). So
 * the arrow whose head stands at the error is blanked (same length, line breaks kept) and the text parsed again,
 * until the error stands somewhere else; its offset is then the author's. An error that stands before an unrelated
 * arrow is the author's as it is.
 */
export function syntaxError(path: string, source: string, compile: (text: string) => string, first: unknown): Error {
  let text = source, err = first, pos = errorOffset(first);
  const initialPos = pos;
  for (let round = 0; pos !== null && round < 16; round++) {
    // The arrow at the error, or the first one after it (an error at a `[` or `(` that holds one).
    const at = text.indexOf("=>", Math.max(0, pos - 3));
    if (at < 0) break;
    let start = at - 1;
    while (start >= 0 && /\s/.test(text[start]!)) start--;
    if (text[start] === ")") {
      for (let depth = 0; start >= 0; start--) {
        if (text[start] === ")") depth++;
        else if (text[start] === "(" && --depth === 0) break;
      }
    } else while (start > 0 && /[\w$]/.test(text[start - 1]!)) start--;
    if (start < 0) break;
    // Only brackets and space between the error and the arrow's head: the error is the arrow's.
    if (start > pos && !/^[\s([{,]*$/.test(text.slice(pos, start))) break;
    const blanked = text.slice(0, start) + text.slice(start, at + 2).replace(/[^\n]/g, " ") + text.slice(at + 2);
    try {
      compile(blanked);
      break;
    } catch (again) {
      const next = errorOffset(again);
      if (next === null || next === pos) break;
      text = blanked;
      err = again;
      pos = next;
    }
  }
  const said = (err instanceof Error ? err.message : String(err)).replace(/^Error transforming [^:]*: /, "").replace(/\s*\(\d+:\d+\)$/, "");
  if (pos === null) return new Error(`${path}: ${said}`);
  // The common JSX slip: an attribute's value with neither quotes nor braces (`radius=46.5`). Sucrase may still stand
  // before it (at an array that holds the element), so the first such attribute at or after the error is the place.
  const BARE = /<[\w.:-]+(?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'|\{[^{}]*\}))?)*\s+([\w:-]+)=(?!["'{<])([^\s/>]+)/g;
  BARE.lastIndex = source.lastIndexOf("<", pos) < 0 ? 0 : source.lastIndexOf("<", pos);
  const bare = BARE.exec(source);
  const place = (at: number) => placeIn(source, at);
  // A bracket that closes the wrong one, at or after where sucrase stopped: that token is the slip (IC1-16). When
  // sucrase stopped inside the bracket left open (`f(a, 2;` … `}`), its own place is the nearer one: there the
  // closing bracket is missing.
  const slip = bracketSlip(source);
  if (slip && slip.at >= pos && (!bare || slip.at < bare.index)) {
    if (slip.opened >= 0 && slip.opened < pos && slip.at > pos)
      return new Error(`${path}:${place(pos)}: ${withToken(said, source, pos)}: the "${source[slip.opened]}" at ${place(slip.opened)} is not closed`);
    const opened = slip.opened >= 0 ? `: it does not close the "${source[slip.opened]}" at ${place(slip.opened)}` : ": nothing is open before it";
    return new Error(`${path}:${place(slip.at)}: Unexpected token "${source[slip.at]}"${opened}`);
  }
  if (bare) {
    const at = bare.index + bare[0].length - bare[2]!.length;
    return new Error(`${path}:${place(at)}: ${said}: an attribute's value is a "string" or an {expression} (${bare[1]}={${bare[2]}})`);
  }
  // An import's names with no "}" before its `from`: sucrase reads on to the next statement and stops there.
  const IMPORT = /^[ \t]*import\b[^;{}\n]*(\{)[^}\n]*?\s(from)\b/gm;
  for (let m = IMPORT.exec(source); m && m.index < pos; m = IMPORT.exec(source)) {
    const from = m.index + m[0].length - 4, brace = m.index + m[0].indexOf("{");
    if (from < pos) return new Error(`${path}:${place(from)}: Unexpected token "from": the "{" at ${place(brace)} is not closed`);
  }
  // At the end of the file: the bracket still open is what is missing.
  const open = pos >= source.trimEnd().length ? unclosedBracket(source) : -1;
  if (open >= 0) return new Error(`${path}:${place(pos)}: ${withToken(said, source, pos)}: the "${source[open]}" at ${place(open)} is not closed`);
  // A missing comma between two values: sucrase backtracks out of the enclosing expression (so its own `pos` is the
  // arrow above, and the re-parse after blanking the arrow leaves a spurious error), so the scan of the original text
  // is the place (IC1-16).
  const missing = initialPos !== null ? missingCommaSlip(source) : null;
  if (missing !== null && initialPos !== null && missing >= initialPos)
    return new Error(`${path}:${place(missing)}: ${withToken('Unexpected token, expected ","', source, missing)}`);
  return new Error(`${path}:${place(pos)}: ${withToken(said, source, pos)}`);
}

/** The JSX elements of a `.tsx` / `.jsx` file (none for other files). */
function jsxOf(path: string, source: string): SourceElement[] {
  const lang = codeLanguage(path);
  return lang === "tsx" || lang === "jsx" ? scanJsx(source, lang === "tsx") : [];
}

/** The calls of a `.tsx` / `.jsx` file to the helpers it imports by relative path (none for other files). */
function helpersOf(path: string, source: string): HelperCall[] {
  const lang = codeLanguage(path);
  return lang === "tsx" || lang === "jsx" ? helperCalls(source, lang === "tsx") : [];
}

/** The calls of a TS, TSX, JS or JSX file to the SDK (`./call-source.ts`). */
function sdkCallsOf(path: string, source: string): SourceElement[] {
  const lang = codeLanguage(path);
  return lang && lang !== "py" && lang !== "rs" ? scanCalls(source) : [];
}

/** The number literals of a `.tsx` / `.jsx` file a traced run moves (none for other files). */
export function numbersOf(path: string, source: string): FileNumber[] {
  const lang = codeLanguage(path);
  return lang === "tsx" || lang === "jsx" ? fileNumbers(source, lang === "tsx") : [];
}

/**
 * Compile a file after checking its size; a JSX file's elements say where they were written, and its calls of the
 * helpers it imports are traced (`./helper-calls.ts`). `trace`: its numbers are read from a table a run may move
 * (`./file-numbers.ts`); a file that does not compile so compiles without it.
 */
export function compileChecked(path: string, source: string, trace: unknown = false): string {
  if (source.length > CODE_LIMITS.maxSourceBytes) throw new Error(`${path} is larger than ${CODE_LIMITS.maxSourceBytes} bytes`);
  const calls = helpersOf(path, source);
  const edits = [...jsxSourceEdits(jsxOf(path, source)), ...helperEdits(calls), ...callEdits(sdkCallsOf(path, source))];
  if (trace && calls.length) {
    try {
      return compileCode(path, applyEdits(source, [...edits, ...numberEdits(numbersOf(path, source))]));
    } catch {
      // A number where the table cannot stand (a class member named by a number): the file runs untraced.
    }
  }
  return compileCode(path, edits.length ? applyEdits(source, edits) : source);
}

/**
 * Compile a file with its numbers read from a table a run may move (`./file-numbers.ts` numberEdits), whether or not it
 * calls a helper: what a file held open for its edits' value traces runs (`./declare.ts` elementSession). → the compiled
 * text and the numbers in the table; a file that does not compile so throws as `compileChecked` does.
 */
export function compileNumbered(path: string, source: string): { js: string; numbers: FileNumber[] } {
  if (source.length > CODE_LIMITS.maxSourceBytes) throw new Error(`${path} is larger than ${CODE_LIMITS.maxSourceBytes} bytes`);
  const calls = helpersOf(path, source);
  const numbers = numbersOf(path, source);
  const edits = [...jsxSourceEdits(jsxOf(path, source)), ...helperEdits(calls), ...callEdits(sdkCallsOf(path, source)), ...numberEdits(numbers)];
  return { js: compileCode(path, edits.length ? applyEdits(source, edits) : source), numbers };
}

/**
 * The write-back's record of an element a shared helper made (`meta.helper`, a `meta.helperSources` entry), as a run
 * places it (`placeSources`): from the run's helper record and the file's text, for the element at index `n` of the record.
 */
export function placedHelpers(path: string, source: string, record: HelperRecord): (n: number) => unknown {
  const calls = helpersOf(path, source), numbers = record.numbers ? numbersOf(path, source) : [];
  return (n) => helperSource(calls, record, n, numbers);
}

/**
 * Compile a file a run imports by a relative path (`CodeRunInput.files`): a code file to a CommonJS function body, a
 * JSON file to its value. Its elements are not placed in the importing file's text, so it is not instrumented.
 */
export function compileImport(path: string, source: string): { js: string } | { json: unknown } {
  if (source.length > CODE_LIMITS.maxSourceBytes) throw new Error(`${path} is larger than ${CODE_LIMITS.maxSourceBytes} bytes`);
  if (/\.json$/i.test(path)) {
    try {
      return { json: JSON.parse(source) };
    } catch (e) {
      throw new Error(`${path} is not JSON (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return { js: compileCode(path, source) };
}

/**
 * A run's relative imports as the source of one expression, `({ "<path>": <factory> | { json: <value> } })`: what a
 * sandbox that compiles from text (QuickJS, the local host's vm context) evaluates to hand them to `declareCompiled`.
 */
export function importTableSource(files: Record<string, string> = {}): string {
  return importTable(files).text;
}

/** The import table's text and, for each code file in it, its factory and the table's line its factory starts on. */
function importTable(files: Record<string, string>): { text: string; parts: { path: string; source: string; factory: string; line: number }[] } {
  const parts: { path: string; source: string; factory: string; line: number }[] = [];
  let text = "({";
  Object.entries(files).forEach(([p, source], i) => {
    const c = compileImport(p, source);
    if (i) text += ",\n";
    const head = `${JSON.stringify(p)}: `;
    if ("js" in c) parts.push({ path: p, source, factory: factorySource(c.js), line: text.split("\n").length });
    text += head + ("js" in c ? factorySource(c.js) : `{ json: ${JSON.stringify(c.json)} }`);
  });
  return { text: `${text}})`, parts };
}

/**
 * A syntax error the engine found in the import table (`importTableSource`), at the line and column the author wrote it
 * in the imported file. `line` is from 1 and `column` from 0 in the table; `after` as for `engineSyntaxError`.
 */
export function importsSyntaxError(files: Record<string, string>, message: string, line: number, column: number, after = false): Error {
  const part = importTable(files).parts.filter((p) => p.line <= line).pop();
  if (!part) return new Error(message);
  return engineSyntaxError(part.path, part.source, part.factory, message, line - part.line + 1, column, after);
}

/** Run a TS / TSX / JS / JSX code file (in-process: the caller provides the isolation). */
export function runCodeSource(input: CodeRunInput, logs: string[] = []): CodeRunOutput {
  const js = compileChecked(input.path, input.source, input.trace);
  const factory = (body: string) => new Function("require", "module", "exports", "console", body) as CodeFactory;
  const made = madeOrPlaced(input.path, input.source, js, factory);
  const imports = Object.fromEntries(Object.entries(input.files ?? {}).map(([p, text]) => {
    const c = compileImport(p, text);
    return [p, "js" in c ? madeOrPlaced(p, text, c.js, factory) : c];
  }));
  return runCompiled(input, made, logs, imports);
}

/**
 * Run a compiled file's factory and read its declaration. The factory is made by whoever holds the isolation:
 * `new Function` inside a Web Worker (`./worker.ts`), or a `vm.Script` compiled in a context of its own on the
 * local host (`packages/runtime/local-host/code-child.mjs`, where code generation from strings is off). The cloud's
 * QuickJS context runs `declareCompiled` alone and places the sources outside it (`./quickjs.ts`). `imports` are the
 * file's relative imports, compiled the same way (`compileImport`).
 */
export function runCompiled(input: CodeRunInput, factory: CodeFactory, logs: string[] = [], imports: Record<string, ImportedModule> = {}): CodeRunOutput {
  return placeSources(input, declareCompiled(input, factory, logs, imports));
}

/** Say where each declared node and part was written: a JSX file's elements, by the index the run counted them under. */
export function placeSources(input: Pick<CodeRunInput, "path" | "source">, declared: Declared): CodeRunOutput {
  const { graph, params, logs, document, documents, evaluations, helpers, trace } = declared;
  const elements = jsxOf(input.path, input.source);
  const sdkCalls = Object.values(graph.nodes).some((n) => isCallMark(n.meta?.source)) ? sdkCallsOf(input.path, input.source) : [];
  const sourceOf = (at: unknown) => {
    if (isCallMark(at)) {
      const call = sdkCalls[at.call];
      return call ? elementSource(call, evaluations[callEvaluations(at.call)] ?? 0, true) : undefined;
    }
    const el = typeof at === "number" ? elements[at] : undefined;
    return el ? elementSource(el, evaluations[el.index] ?? 0) : undefined;
  };
  // An element a helper made is no element of the file: it says the call that made it instead (`meta.helper`).
  const calls = helpers ? helpersOf(input.path, input.source) : [];
  const numbers = helpers?.numbers ? numbersOf(input.path, input.source) : [];
  const helperOf = (at: unknown) => (helpers && isHelperMarker(at) ? helperSource(calls, helpers, at.helper, numbers) : undefined);
  for (const node of Object.values(graph.nodes)) {
    const at = node.meta?.source;
    const source = sourceOf(at);
    if (source) node.meta = { ...node.meta, source };
    else if (isHelperMarker(at)) {
      const { source: _s, ...meta } = node.meta!;
      const helper = helperOf(at);
      node.meta = { ...meta, ...(helper ? { helper } : {}) };
    }
    // What a node holds that is not a node (a clip's notes, a sketch's entities) names its elements by key.
    const held = node.meta?.sources;
    if (held && typeof held === "object" && !Array.isArray(held)) {
      const sources: Record<string, unknown> = {};
      const helperSources: Record<string, unknown> = {};
      for (const [key, at] of Object.entries(held as Record<string, unknown>)) {
        if (isHelperMarker(at)) {
          const helper = helperOf(at);
          if (helper) helperSources[key] = helper;
        } else sources[key] = sourceOf(at) ?? at;
      }
      node.meta = { ...node.meta, sources, ...(Object.keys(helperSources).length ? { helperSources } : {}) };
    }
  }
  // A document that is not a graph names each part's element by key, as a node's `meta.sources` does.
  if (document)
    for (const [key, at] of Object.entries(document.sources)) {
      const source = sourceOf(at);
      if (source) document.sources[key] = source;
      else delete document.sources[key];
    }
  if (documents)
    for (const doc of documents)
      for (const [key, at] of Object.entries(doc.sources)) {
        const source = sourceOf(at);
        if (source) doc.sources[key] = source;
        else delete doc.sources[key];
      }
  return { graph, params, logs, ...(document ? { document } : {}), ...(documents?.length ? { documents } : {}), ...(trace ? { trace } : {}) };
}
