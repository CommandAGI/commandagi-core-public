/** Platform-neutral keyboard rule for the SQL editor's Run command. */
export function isRunQueryShortcut(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey">,
): boolean {
  return event.key === "Enter" && (event.ctrlKey || event.metaKey);
}

/** Stable, extension-free base name for exported ad-hoc query results. */
export function queryExportName(fileName: string): string {
  const base = fileName
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]+$/, "")
    .trim();
  return `${base || "data"}-query`;
}

/** Only a successfully executed, tabular statement is safe to offer as the result export source. */
export function exportableQueryStatement(
  executedStatement: string | null,
  columnCount: number,
): string | null {
  const statement = executedStatement?.trim() ?? "";
  return statement && columnCount > 0 ? statement : null;
}
