// Formula tokenizer — turns a formula string (without the leading "=") into a flat token stream.
// First-party, dependency-free (no HyperFormula/GPL). Pure + framework-free so it's trivially
// unit-testable. Knows numbers, strings, booleans, A1 cell/range refs (incl. `Sheet!A1` and
// quoted `'My Sheet'!A1`), function names, operators, and parentheses/commas.

export type TokenType =
  | "number"
  | "string"
  | "bool"
  | "ref" // A1 / Sheet!A1
  | "range" // A1:B3 / Sheet!A1:B3
  | "func" // identifier immediately followed by "("
  | "op"
  | "lparen"
  | "rparen"
  | "comma";

export interface Token {
  type: TokenType;
  value: string;
}

const OPERATORS = ["<=", ">=", "<>", "+", "-", "*", "/", "^", "&", "=", "<", ">", "%"];

// A single A1 cell with an optional sheet qualifier: `A1`, `$A$1`, `Sheet2!A1`, `'My Sheet'!A1`.
const SHEET_Q = "(?:(?:'[^']+'|[A-Za-z_][A-Za-z0-9_]*)!)?";
const CELL = "\\$?[A-Za-z]{1,3}\\$?[0-9]{1,7}";
const RANGE_RE = new RegExp(`^${SHEET_Q}${CELL}:${CELL}`);
const REF_RE = new RegExp(`^${SHEET_Q}${CELL}`);
const FUNC_RE = /^[A-Za-z_][A-Za-z0-9_.]*/;
const NUM_RE = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = src;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen", value: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen", value: ")" });
      i++;
      continue;
    }
    if (ch === "," || ch === ";") {
      tokens.push({ type: "comma", value: "," });
      i++;
      continue;
    }
    // string literal
    if (ch === '"') {
      let j = i + 1;
      let str = "";
      while (j < s.length) {
        if (s[j] === '"') {
          if (s[j + 1] === '"') {
            str += '"';
            j += 2;
            continue;
          }
          break;
        }
        str += s[j];
        j++;
      }
      tokens.push({ type: "string", value: str });
      i = j + 1;
      continue;
    }
    const rest = s.slice(i);
    // operator (multi-char first)
    const op = OPERATORS.find((o) => rest.startsWith(o));
    // ranges & refs must be tried before bare numbers/identifiers
    const rangeM = RANGE_RE.exec(rest);
    if (rangeM && !isFuncCall(rest, rangeM[0].length)) {
      tokens.push({ type: "range", value: rangeM[0] });
      i += rangeM[0].length;
      continue;
    }
    const refM = REF_RE.exec(rest);
    if (refM && !isFuncCall(rest, refM[0].length)) {
      tokens.push({ type: "ref", value: refM[0] });
      i += refM[0].length;
      continue;
    }
    const numM = NUM_RE.exec(rest);
    if (numM && /[\d.]/.test(ch)) {
      tokens.push({ type: "number", value: numM[0] });
      i += numM[0].length;
      continue;
    }
    const funcM = FUNC_RE.exec(rest);
    if (funcM) {
      const word = funcM[0];
      const upper = word.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") {
        tokens.push({ type: "bool", value: upper });
        i += word.length;
        continue;
      }
      // A bare identifier — `func` when followed by "(", otherwise still tagged `func` and the parser
      // resolves it to a named constant / #NAME? error.
      tokens.push({ type: "func", value: word });
      i += word.length;
      continue;
    }
    if (op) {
      tokens.push({ type: "op", value: op });
      i += op.length;
      continue;
    }
    // unknown char — skip to avoid an infinite loop
    i++;
  }
  return tokens;
}

function isFuncCall(rest: string, afterLen: number): boolean {
  let k = afterLen;
  while (k < rest.length && (rest[k] === " " || rest[k] === "\t")) k++;
  return rest[k] === "(";
}
