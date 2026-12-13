/** Types for read-retry.js (a read that a dropped request does not end). */
export declare const READ_RETRY_DELAYS: number[];
export declare function readRetrying<F extends (url: string | URL, init?: RequestInit) => Promise<Response>>(fetchImpl: F, opts?: { delays?: number[]; wait?: (ms: number) => Promise<void> }): F;
export declare function againOnDrop<T>(read: () => Promise<T>, opts?: { delays?: number[]; wait?: (ms: number) => Promise<void> }): Promise<T>;
