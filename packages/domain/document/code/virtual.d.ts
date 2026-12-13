// The Python SDK's design package as text, keyed by path under sdk/python (`commandagi/design/ir.py`, …).
// Provided by scripts/workbench/bundle.mjs when it bundles the Python code worker.
declare module "virtual:commandagi-python-sdk" {
  const files: Record<string, string>;
  export default files;
}

// Sucrase's own parser (the one that compiles a code file), for the JSX source map (`./jsx-source.ts`). Its typings
// live under dist/types, which a deep import does not find.
declare module "sucrase/dist/parser/index.js" {
  export function parse(
    input: string,
    isJSXEnabled: boolean,
    isTypeScriptEnabled: boolean,
    isFlowEnabled: boolean,
  ): {
    tokens: { type: number; start: number; end: number; isType?: boolean }[];
    scopes: { startTokenIndex: number; endTokenIndex: number; isFunctionScope: boolean }[];
  };
}
declare module "sucrase/dist/parser/tokenizer/types.js" {
  export const TokenType: Record<
    | "minus" | "bigint" | "decimal" | "_this" | "_super" | "_true" | "_false" | "_null" | "incDec"
    | "braceL" | "braceR" | "braceBarL" | "braceBarR" | "dollarBraceL"
    | "jsxTagStart" | "jsxTagEnd" | "jsxName" | "jsxText" | "slash" | "dot" | "colon" | "eq" | "string"
    | "_export" | "_default" | "_function" | "_const" | "_let" | "_var" | "name" | "parenL" | "parenR" | "bracketL" | "bracketR" | "comma" | "ellipsis" | "questionDot" | "_new"
    | "num" | "question" | "bitwiseOR" | "bitwiseXOR" | "bitwiseAND" | "bitShiftL" | "bitShiftR" | "modulo" | "lessThan" | "greaterThan"
    | "_import" | "semi" | "eof" | "star" | "backQuote" | "template",
    number
  >;
}
