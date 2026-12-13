/** The review's operations (docs/operations-and-tools.md § the shell): types for review-operations.js. */
type Declaration = { id: string; label: string; params: any; run(params: any, ctx: any): any };
export declare const REVIEW_ROOT: string;
export declare const REVIEW_MESSAGES: { operations: Record<string, any>; errors: Record<string, string> };
export declare const pinOperation: Declaration;
export declare const replyOperation: Declaration;
export declare const REVIEW_OPERATIONS: Declaration[];
export declare const REVIEW: { root: string; messages: any; operations: Declaration[]; agents: never[] };
