/** What a task shows when it is set done: types for task-evidence.js. */
export type DoneRefusal =
    | { code: 'accept-not-shown'; accept: string }
    | { code: 'not-measured' | 'not-run'; marker: string };
export declare const evidenceWords: (text: unknown) => string[];
export declare const acceptLines: (text: unknown) => string[];
export declare const acceptedLines: (text: unknown) => string[];
export declare const shown: (accept: string, lines?: readonly string[]) => boolean;
export declare function doneRefusal(text: unknown): DoneRefusal | null;
