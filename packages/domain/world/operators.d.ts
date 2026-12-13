/** Types for operators.js, the operators catalog (docs/records.md § 6). */
export interface OperatorInput {
  port: string;
  record: {
    key: string;
    class: string;
    at: string;
    about?: string;
    title?: string;
    data?: unknown;
    quality?: Record<string, unknown>;
    terms?: string[];
    provenance?: { inputs?: { thread: string; seq: number; key: string }[] } & Record<string, unknown>;
  };
  ref: { thread: string; seq: number };
}
/** An operator's output record; the runtime moves `inputs` into its provenance. */
export interface OperatorOutput {
  key: string;
  class: string;
  at: string;
  about?: string;
  title: string;
  data: unknown;
  quality?: Record<string, unknown>;
  terms: string[];
  inputs: { thread: string; seq: number; key: string }[];
  inputsOmitted?: number;
}
export type ParamType = string | readonly (string | null)[];
export interface Operator {
  id: string;
  describe: string;
  inputs: Record<string, string>;
  params: Record<string, ParamType>;
  output: string[];
  propagation: "exact" | "first-order" | "monte-carlo" | "bounds" | "probability";
  lateness?: string;
  init(params: Record<string, unknown>, opts: { ports: string[] }): unknown;
  step(state: unknown, input: OperatorInput, params: Record<string, unknown>): { state: unknown; out: OperatorOutput[] };
  /** Problems only the operator can read in its params. */
  check?(params: Record<string, unknown>): string[];
}
export declare const OPERATORS: Readonly<Record<string, Operator>>;
export declare function operatorById(id: string): Operator | null;
export declare function portsOf(op: Operator | null, named?: readonly string[]): { name: string; glob: string; optional: boolean }[];
export declare function anyPorts(op: Operator | null): boolean;
export declare function classMatches(glob: string, cls: string): boolean;
export declare function checkDerive(op: Operator | null, input?: { params?: Record<string, unknown>; ports?: string[] }): string[];
export declare function initState(op: Operator, params: Record<string, unknown> | undefined, ports: readonly string[]): unknown;
export declare function stepDerive(op: Operator, state: unknown, input: OperatorInput, params: Record<string, unknown> | undefined): { state: unknown; out: OperatorOutput[] };
export declare function replay(op: Operator, params: Record<string, unknown>, ports: readonly string[], inputs: OperatorInput[]): { state: unknown; out: OperatorOutput[] };
export declare function whenParam(port: string): string;
export declare function paramsOf(op: Operator | null, ports?: readonly string[]): Record<string, ParamType>;
