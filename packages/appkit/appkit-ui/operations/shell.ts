/**
 * The React-free half of the layer as the shell and the local host load it: bundled into the code sandbox as
 * `code/operations.js` (scripts/workbench/bundle.mjs bundleCodeWorkers): the declarations' reads (./define), the
 * form's model (./form) and the panel's controller (./panel). The shell is plain JavaScript served as it is
 * and the local host is plain Node, so neither imports this TypeScript; both import the bundle (workbench/apps.js
 * `operationsLayer`, local-host/mcp.mjs). One validator (the SDK's schema.ts, through ./define), one declaration per
 * operation (docs/operations-and-tools.md § the shell).
 */
import { defineOperation, type AgentSurface, type MessageTreeLike, type Operation } from "./define";
import { SHELL_DECLARED as MODULES } from "../../../domain/world/declared.js";

export * from "./define";
// The form's model and the panel's controller: the shell's op panel (workbench/op-panel.js) draws from the same two
// modules as the kit's React components (docs/operations-and-tools.md § one panel, one form).
export * from "./form";
export * from "./panel";

type Op = Operation<any, any, any>;
/** One surface of the shell's declarations (domain/world/declared.js). */
export interface ShellModule {
  root: string;
  messages: MessageTreeLike;
  operations: readonly Op[];
  /**
   * The operations an agent reaches. `host` names the local host's handler; absent, the tool is the platform's, named
   * `tool` when its name there is not the surface's own.
   */
  agents: readonly { op: Op; agent: AgentSurface; host?: string; tool?: string }[];
}

/** Every declaration of the shell, each through `defineOperation`. */
export const SHELL_DECLARED: readonly ShellModule[] = (MODULES as ShellModule[]).map((m) => {
  const operations = m.operations.map((op) => defineOperation(op));
  return { ...m, operations, agents: m.agents.map((a) => ({ ...a, op: operations[m.operations.indexOf(a.op)]! })) };
});
