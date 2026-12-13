export function splitSqlStatements(text: string): string[];
export function d1Statements(text: string): { statements: string[]; dropped: string[] };
export function sqlParts(statements: string[], limits?: { maxBytes?: number; maxCount?: number }): string[][];
