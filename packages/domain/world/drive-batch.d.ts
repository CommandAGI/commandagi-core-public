/** What one Drive batch request takes: types for drive-batch.js. */
export declare const DRIVE_BATCH_WRITE: Readonly<{ files: number; scripts: number; fileBytes: number; body: number }>;
export declare const DRIVE_BATCH_VISIBILITY: Readonly<{ files: number; scripts: number }>;
export declare function batchWriteRefusal(path: string): string | null;
