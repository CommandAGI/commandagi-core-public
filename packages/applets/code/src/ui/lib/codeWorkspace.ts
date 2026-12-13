export interface CodeSelectionContext {
  from: number;
  to: number;
  text: string;
}

export interface CodeFocusContext {
  root: string;
  activePath?: string;
  openPaths: string[];
  dirtyPaths: string[];
  selection?: CodeSelectionContext;
}

/** Translated strings for code workspace context formatting. */
export interface CodeWorkspaceLabels {
  openFiles: string;
  unsavedFiles: string;
}

export interface CodeDiagnostic {
  line: number;
  column: number;
  message: string;
  severity: "error" | "warning";
}

const MAX_SELECTION = 4_000;
const MAX_PATHS = 20;

/** Attach bounded, current IDE context to an agent request. This is deliberately paths + selection,
 * not whole open buffers: it grounds tool use without leaking unrelated documents or exploding the
 * first turn. The prefix is visible so the user can audit exactly what context was sent. */
export function buildGroundedCodeMessage(
  request: string,
  context: CodeFocusContext,
  labels: CodeWorkspaceLabels,
): string {
  const lines = [
    "[Code workspace context]",
    `Root: ${context.root || "/"}`,
    `Active file: ${context.activePath || "none"}`,
  ];
  if (context.openPaths.length)
    lines.push(`${labels.openFiles}: ${context.openPaths.slice(0, MAX_PATHS).join(", ")}`);
  if (context.dirtyPaths.length)
    lines.push(`${labels.unsavedFiles}: ${context.dirtyPaths.slice(0, MAX_PATHS).join(", ")}`);
  if (context.selection?.text) {
    const text = context.selection.text.slice(0, MAX_SELECTION);
    lines.push(
      `Selection (${context.selection.from}-${context.selection.to}${context.selection.text.length > text.length ? ", truncated" : ""}):`,
      "```",
      text,
      "```",
    );
  }
  lines.push("[/Code workspace context]", "", request.trim());
  return lines.join("\n");
}
