/** Types for harnesses.js, the harness index written from the harness files (docs/agents.md § harness). */
export type HarnessKind = "cli" | "api" | "program";
export type HarnessRuntime = "host" | "vm" | "worker";
/** What a single-task model does in one turn (the SDK's `HARNESS_TASKS`). */
export type HarnessTask = "classify" | "decide" | "extract" | "summarize" | "act";
/** What a realtime harness's model takes and gives live (the SDK's `RealtimeDoc`). */
export interface HarnessRealtime {
  in: readonly ("audio" | "video" | "text")[];
  out: readonly ("audio" | "text" | "tools")[];
  audio?: { in?: readonly string[]; out?: readonly string[] };
  fps?: number;
  hz?: number;
  minutes?: number;
  videoMinutes?: number;
}
export interface Harness {
  /** Its folder's name: `cloud://home/user-commandagi/global/agents/harnesses/<id>/harness.tsx`. */
  id: string;
  kind: HarnessKind;
  label: string;
  /** api: the model catalog's provider id (a single-task harness: its publisher); cli and program: who makes it. */
  provider?: string;
  /** cli: the program started. */
  cli?: string;
  /** Where it runs today; empty: declared only. */
  runs: readonly HarnessRuntime[];
  /** api: the tasks its model does, one in a turn; such a harness has exactly one base instance. */
  tasks?: readonly HarnessTask[];
  /** api, not with tasks: what its model does live (docs/realtime-agents.md § the harness declares it; checked by
   *  `realtimeOf` in realtime.js). Such a harness has one base per realtime mind of its provider. */
  realtime?: HarnessRealtime;
  /** The family it is a variant of (`system-one`). */
  family?: string;
  experimental?: boolean;
  homepage?: string;
  about?: string;
}
export declare const HARNESSES: readonly Harness[];
export declare const harnessOf: (id: string) => Harness | null;
/** A base instance of a harness: its folder `global/agents/<id>/agent.tsx`, its name and its catalog model. */
export interface HarnessBase {
  id: string;
  harness: string;
  name: string;
  model: string;
}
export declare const REALTIME_BASES: readonly HarnessBase[];
/** The one base instance of each single-task harness (a harness that says its `tasks`): its folder, name and model. */
export declare const TASK_BASES: readonly HarnessBase[];
/** A base instance whose file names instructions: the text a fork of it starts with (docs/agents.md § fork). */
export interface HarnessBaseInstructions {
  id: string;
  instructions: string;
}
/** The bases whose files name instructions; a base not listed gives its fork an empty prompt. */
export declare const BASE_INSTRUCTIONS: readonly HarnessBaseInstructions[];
/** The instructions a base's file names, or null. */
export declare const baseInstructionsOf: (id: string) => string | null;
/** The CLI bases whose files name a model. */
export declare const BASE_MODELS: readonly { id: string; model: string }[];
/** The model a CLI base's file names, or null. */
export declare const baseModelOf: (id: string) => string | null;
