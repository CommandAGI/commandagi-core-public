// Recursive-descent Pratt-ish parser: token stream → AST. Precedence-climbing for binary operators,
// prefix unary +/-, function calls, parenthesized groups. Pure + dependency-free.

import type { Node } from "./ast";
import { tokenize, type Token } from "./tokenizer";

// Binary operator precedence (higher binds tighter). `&` (concat) and comparisons sit low.
const PREC: Record<string, number> = {
  "<": 1,
  ">": 1,
  "<=": 1,
  ">=": 1,
  "=": 1,
  "<>": 1,
  "&": 2,
  "+": 3,
  "-": 3,
  "*": 4,
  "/": 4,
  "^": 5,
};

export class ParseError extends Error {}

export function parse(src: string): Node {
  const tokens = tokenize(src);
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const next = (): Token | undefined => tokens[pos++];

  function parseExpr(minPrec = 0): Node {
    let left = parseUnary();
    while (true) {
      const t = peek();
      if (!t || t.type !== "op") break;
      const prec = PREC[t.value];
      if (prec === undefined || prec < minPrec) break;
      next();
      // `^` is right-associative; everything else left-associative.
      const nextMin = t.value === "^" ? prec : prec + 1;
      const right = parseExpr(nextMin);
      left = { type: "binary", op: t.value, left, right };
    }
    return left;
  }

  function parseUnary(): Node {
    const t = peek();
    if (t && t.type === "op" && (t.value === "-" || t.value === "+")) {
      next();
      return { type: "unary", op: t.value, operand: parseUnary() };
    }
    return parsePostfix();
  }

  function parsePostfix(): Node {
    let node = parsePrimary();
    // percent suffix: `50%`
    const t = peek();
    if (t && t.type === "op" && t.value === "%") {
      next();
      node = { type: "unary", op: "%", operand: node };
    }
    return node;
  }

  function parsePrimary(): Node {
    const t = next();
    if (!t) throw new ParseError("Unexpected end of formula");
    switch (t.type) {
      case "number":
        return { type: "num", value: Number(t.value) };
      case "string":
        return { type: "str", value: t.value };
      case "bool":
        return { type: "bool", value: t.value === "TRUE" };
      case "ref":
        return { type: "ref", ref: t.value };
      case "range":
        return { type: "range", range: t.value };
      case "lparen": {
        const inner = parseExpr(0);
        const close = next();
        if (!close || close.type !== "rparen") throw new ParseError("Expected )");
        return inner;
      }
      case "func": {
        const nx = peek();
        if (nx && nx.type === "lparen") {
          next(); // consume (
          const args: Node[] = [];
          if (peek() && peek()!.type !== "rparen") {
            args.push(parseExpr(0));
            while (peek() && peek()!.type === "comma") {
              next();
              // allow empty arg (e.g. trailing) → treat as missing → empty string node
              if (peek() && peek()!.type === "rparen") break;
              args.push(parseExpr(0));
            }
          }
          const close = next();
          if (!close || close.type !== "rparen") throw new ParseError("Expected ) after arguments");
          return { type: "call", name: t.value.toUpperCase(), args };
        }
        return { type: "name", name: t.value };
      }
      default:
        throw new ParseError(`Unexpected token "${t.value}"`);
    }
  }

  const node = parseExpr(0);
  if (pos < tokens.length) throw new ParseError(`Unexpected token "${tokens[pos]!.value}"`);
  return node;
}
