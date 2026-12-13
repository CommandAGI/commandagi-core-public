import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { CodeSymbol } from "./codeProject";

type SymbolKind = CodeSymbol["kind"];
type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

export interface ParserCompletionItem {
  label: string;
  type: "variable";
  boost: number;
}

const DECLARATIONS: Readonly<Record<string, { kind: SymbolKind; names: readonly string[] }>> = {
  ClassDeclaration: { kind: "class", names: ["VariableDefinition", "Definition"] },
  ClassDefinition: { kind: "class", names: ["VariableName"] },
  ClassSpecifier: { kind: "class", names: ["TypeIdentifier"] },
  StructItem: { kind: "class", names: ["TypeIdentifier"] },
  EnumItem: { kind: "class", names: ["TypeIdentifier"] },
  TraitItem: { kind: "class", names: ["TypeIdentifier"] },
  TypeDecl: { kind: "class", names: ["DefName"] },
  FunctionDeclaration: { kind: "function", names: ["VariableDefinition"] },
  FunctionDefinition: { kind: "function", names: ["VariableName", "Identifier"] },
  MethodDeclaration: { kind: "function", names: ["PropertyDefinition", "Definition"] },
  FunctionItem: { kind: "function", names: ["BoundIdentifier"] },
  FunctionDecl: { kind: "function", names: ["DefName"] },
  MethodDecl: { kind: "function", names: ["FieldName"] },
  VariableDeclaration: { kind: "variable", names: ["VariableDefinition"] },
  VarDecl: { kind: "variable", names: ["DefName"] },
  ConstItem: { kind: "variable", names: ["BoundIdentifier"] },
  StaticItem: { kind: "variable", names: ["BoundIdentifier"] },
  FieldDeclaration: { kind: "variable", names: ["Definition"] },
};

function firstDescendant(node: SyntaxNode, names: readonly string[], depth = 0): SyntaxNode | null {
  if (depth > 4) return null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (names.includes(child.name)) return child;
    const nested = firstDescendant(child, names, depth + 1);
    if (nested) return nested;
  }
  return null;
}

/** Build an outline from the active CodeMirror grammar tree. This never guesses with source regexes:
 * unsupported grammars simply return no outline instead of inventing partial symbols. */
/**
 * The parse tree for the WHOLE document, not just the part CodeMirror has got round to.
 *
 * `syntaxTree(state)` returns only what the lazy parser has completed — in a view it catches up as you
 * scroll, but for a one-shot pass over a fresh `EditorState` it can stop after the first few nodes.
 * That produced a symbol outline that silently truncated (a file with four declarations listing one),
 * which is worse than an empty outline because it looks complete. `ensureSyntaxTree` finishes the parse
 * within a time budget; on a document large enough to blow that budget it returns null and we take the
 * partial tree, because a slow outline is a worse failure than an incomplete one for a 10 MB file.
 */
function fullTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, PARSE_BUDGET_MS) ?? syntaxTree(state);
}

/** Milliseconds the full-document parse may take before falling back to whatever is already parsed. */
const PARSE_BUDGET_MS = 1_000;

export function parserCodeSymbols(state: EditorState): CodeSymbol[] {
  const symbols: CodeSymbol[] = [];
  const seen = new Set<string>();
  fullTree(state).iterate({
    enter(node) {
      if (symbols.length >= 500) return false;
      if (/^ATXHeading[1-6]$/.test(node.name)) {
        const name = state
          .sliceDoc(node.from, node.to)
          .replace(/^\s*#{1,6}\s*/, "")
          .replace(/\s+#+\s*$/, "")
          .trim();
        if (name) {
          const line = state.doc.lineAt(node.from).number;
          const key = `heading:${line}:${name}`;
          if (!seen.has(key)) {
            seen.add(key);
            symbols.push({ name, kind: "heading", line });
          }
        }
        return;
      }
      const declaration = DECLARATIONS[node.name];
      if (!declaration) return;
      const nameNode = firstDescendant(node.node, declaration.names);
      if (!nameNode) return;
      const name = state.sliceDoc(nameNode.from, nameNode.to).trim();
      if (!name) return;
      const line = state.doc.lineAt(node.from).number;
      const key = `${declaration.kind}:${line}:${name}`;
      if (seen.has(key)) return;
      seen.add(key);
      symbols.push({ name, kind: declaration.kind, line });
    },
  });
  return symbols;
}

/** Grammar-derived names already present in the document. Keywords are intentionally absent: the
 * active language package owns those completions and this source only contributes parsed identifiers. */
export function parserCodeCompletions(state: EditorState, limit = 200): ParserCompletionItem[] {
  const counts = new Map<string, number>();
  fullTree(state).iterate({
    enter(node) {
      if (counts.size >= 5_000 || node.from >= 250_000) return false;
      if (node.node.firstChild) return;
      if (!/(?:Identifier|Name|Definition)$/.test(node.name)) return;
      const label = state.sliceDoc(node.from, node.to);
      if (!/^[A-Za-z_$][\w$]{1,63}$/.test(label)) return;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    },
  });
  return [...counts]
    .sort(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))
    .map(([label, count]) => ({
      label,
      type: "variable" as const,
      boost: Math.min(99, 20 + count),
    }))
    .slice(0, Math.max(0, limit));
}

// Whether the grammar's error at `node` is JSX's empty expression: `{}`, or braces that hold only a comment, among
// an element's children, which is how a comment is written there. The Lezer JavaScript grammar (1.5.4) wants an
// expression in every `{ }`, so it reports one where JSX allows none. An attribute's value (`x={}`) does need its
// expression.
function emptyJsxExpression(state: EditorState, node: SyntaxNode): boolean {
  const escape = node.parent;
  if (node.from !== node.to || escape?.name !== "JSXEscape" || escape.parent?.name === "JSXAttribute") return false;
  for (let child = escape.firstChild; child; child = child.nextSibling)
    if (child.name !== "{" && child.name !== "BlockComment" && child.name !== "LineComment" && !child.type.isError) return false;
  // The grammar ends its escape at the error: the brace that closes it is the next thing in the text.
  return /^\s*\}/.test(state.sliceDoc(node.from, Math.min(state.doc.length, node.from + 200)));
}

/**
 * The places where the active grammar could not read the document, in order, `limit` at most.
 *
 * Read from the whole document's tree. The tree CodeMirror has so far (`syntaxTree`) stops where its lazy parser
 * stopped, and it marks that place as an error: a document longer than the first parse (about 3,000 characters)
 * showed a syntax error at a place that has none. When the whole parse does not fit its time, the place where it
 * stopped is not reported.
 */
export function syntaxErrors(state: EditorState, limit = 100): { from: number; to: number }[] {
  const errors: { from: number; to: number }[] = [];
  const seen = new Set<string>();
  const whole = ensureSyntaxTree(state, state.doc.length, PARSE_BUDGET_MS);
  const tree = whole ?? syntaxTree(state);
  const cursor = tree.cursor();
  do {
    if (!cursor.type.isError) continue;
    const key = `${cursor.from}:${cursor.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!whole && cursor.to >= tree.length) continue;
    if (emptyJsxExpression(state, cursor.node)) continue;
    errors.push({ from: cursor.from, to: cursor.to });
  } while (errors.length < limit && cursor.next());
  return errors;
}
