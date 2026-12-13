// Formula engine barrel — the first-party, dependency-free spreadsheet recalc core shared by the
// browser Sheet editor and the headless sheets-eval service. Parse → evaluate over a dependency graph
// with cycle detection; Excel-compatible error propagation.
export type { Node } from "./ast";
export { parse, ParseError } from "./parser";
export { tokenize } from "./tokenizer";
export type { Token, TokenType } from "./tokenizer";
export { FUNCTIONS } from "./functions";
export type { EvalContext } from "./functions";
export { compareScalars, err, flatten, isErr, isMatrix, toBool, toNum, toStr } from "./values";
export type { ErrorValue, FErr, FormulaValue, Matrix, Scalar } from "./values";
export { computeWorkbook, evaluateFormula, cellKey, displayValue } from "./engine";
export type { ComputedCell, ComputedMap, ComputeOptions } from "./engine";
