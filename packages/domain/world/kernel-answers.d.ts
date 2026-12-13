/** A kernel's answers kept by what was asked (docs/formats.md § logistics, pricing a plan): types for kernel-answers.js. */
/** `ask` runs `run` only for a request (by the SHA-256 of the op and the request) that is not kept. */
export declare function kernelAnswers(opts?: { max?: number; maxChars?: number }): {
  readonly size: number;
  ask<T>(op: string, request: unknown, run: () => Promise<T>): Promise<T>;
};
