import type { CodeRunInput, CodeRunOutput } from "../../../../domain/document/code/runner";
/** A task's or a project's code, read by running it and written back as the smallest edit (task-code.js). `run`: the sandbox. */
export declare function taskCode(options?: { run?: (input: CodeRunInput) => Promise<CodeRunOutput> }): { read(path: string, text: string): Promise<unknown>; write(path: string, text: string, declared: unknown, doc: unknown): unknown };
