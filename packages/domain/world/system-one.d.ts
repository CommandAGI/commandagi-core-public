/** The single-task models (docs/system-one.md): types for system-one.js, as far as TypeScript callers read it. */
export type SystemOneTask = "classify" | "decide" | "extract" | "summarize" | "act";
export interface SystemOnePrice {
  readonly inputUsdPerMtok: number;
  readonly outputUsdPerMtok: number;
  readonly source: string;
  readonly checked: string;
  readonly note?: string;
}
export interface SystemOneModel {
  readonly id: string;
  readonly harness: string;
  readonly label: string;
  readonly publisher: string;
  readonly provider: string;
  readonly tasks: readonly SystemOneTask[];
  readonly wire: "decisions" | "extract" | "summarize" | "gui-action";
  readonly routes: readonly { readonly via: string; readonly model: string }[];
  readonly contextTokens: number;
  readonly price: SystemOnePrice;
  readonly homepage: string;
}
/** A door a model is reached through; `decisions` says how it writes the decisions wire. */
export interface SystemOneRoute {
  readonly id: string;
  readonly label: string;
  readonly base: string | null;
  readonly service: string;
  readonly need: string;
  readonly decisions: "systemone" | "openai";
  readonly paths: { readonly decisions: string; readonly chat?: string };
  /** The fields an account the person owns holds, when the door's origin and model name are the person's own. */
  readonly fields?: { readonly base: string; readonly model: string };
  /** Every field an account must fill to serve this door (`<service>.<FIELD>`); absent means `need` alone. */
  readonly needs?: readonly string[];
}
/** A checked question of the decisions wire (`validateInput`). */
export type DecisionQuestion =
  | { type: "noul"; instructions: string; criteria: { true: string; false: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string | null> }
  | { type: "score"; instructions: string; criteria: string[] };
/** A checked answer of the decisions wire. */
export type DecisionAnswer =
  | { type: "noul"; yes: boolean; probability: number; confidence: number }
  | { type: "choice"; choice: string; probability?: number; probabilities: Record<string, number>; confidence: number }
  | { type: "score"; score: number; level: number; of: number; means: string; probabilities: Record<string, number>; confidence: number };
export declare class SystemOneError extends Error {
  constructor(code: string, message: string);
  code: string;
}
export declare const ROUTES: Readonly<Record<"typesafe" | "openrouter" | "openai" | "foundry", SystemOneRoute>>;
export declare function decisionsBody(route: SystemOneRoute, model: string, state: unknown, questions: Record<string, DecisionQuestion>, upstream?: string | null): Record<string, unknown>;
export declare function decisionsAnswers(route: SystemOneRoute, questions: Record<string, DecisionQuestion>, json: unknown): Record<string, DecisionAnswer>;
export declare const SYSTEM_ONE_FAMILY: "system-one";
export declare const TASKS: readonly SystemOneTask[];
export declare const MODELS: readonly SystemOneModel[];
export declare const modelById: (id: string) => SystemOneModel | null;
export declare function routeOf(m: SystemOneModel, has: (service: string, door: SystemOneRoute) => boolean): (SystemOneRoute & { model: string }) | null;
export declare function validateInput(task: SystemOneTask, input: unknown, m: SystemOneModel): Record<string, unknown>;
export declare function requestOf(m: SystemOneModel, task: SystemOneTask, input: Record<string, unknown>, route: SystemOneRoute & { model: string }, base?: string | null): { url: string; body: Record<string, unknown> };
export declare function resultOf(m: SystemOneModel, task: SystemOneTask, input: Record<string, unknown>, json: unknown, route: SystemOneRoute): Record<string, unknown> & { task: SystemOneTask; model: string };
