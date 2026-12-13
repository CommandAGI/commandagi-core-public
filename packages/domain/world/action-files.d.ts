/** Types for action-files.js (the files an agent writes only through their action routes). */
export function actionFileOf(path: unknown): 'market' | 'outreach' | null;
export function isActionFile(path: unknown): boolean;
export function actionFileRefusal(path: string, opts?: { cloud?: boolean }): string | null;
