"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "./intl";
import CodeMirror, { type Extension, type ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { oneDark } from "@codemirror/theme-one-dark";
import { linter, type Diagnostic } from "@codemirror/lint";
import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { cn } from "@commandagi/ui";
import { loadLanguage } from "./codemirrorLang";
import { type CodeDiagnostic } from "./lib/codeWorkspace";
import { parserCodeCompletions, parserCodeSymbols, syntaxErrors } from "./lib/codeSyntax";
import type { CodeSymbol } from "./lib/codeProject";

/**
 * Client-only CodeMirror 6 editor for the Drive code/text surface — a real syntax-highlighting
 * editor (replacing the plain `<textarea>`). Language support is chosen by file extension and
 * lazy-loaded so only the grammars actually opened ship to the client; everything else falls back
 * to no language (still a perfectly good plain-text editor).
 *
 * Dynamic-import this via `next/dynamic({ ssr: false })` at the call site so none of CodeMirror's
 * code enters the server (Worker) bundle.
 */
export interface CodeMirrorEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** File extension (no dot) or full filename — drives language detection. */
  language?: string;
  readOnly?: boolean;
  onSelectionChange?: (selection: { from: number; to: number; text: string }) => void;
  onDiagnostics?: (diagnostics: CodeDiagnostic[]) => void;
  onSymbols?: (symbols: CodeSymbol[]) => void;
  /** One-based source line to reveal and focus (Search, Outline, Problems, go-to-line). */
  revealLine?: number;
  className?: string;
}

/** True when the app is in dark mode (data-theme on <html> set pre-paint by ThemeScript). */
function useIsDark(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setDark(el.getAttribute("data-theme") === "dark");
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

export default function CodeMirrorEditor({
  value,
  onChange,
  language,
  readOnly = false,
  onSelectionChange,
  onDiagnostics,
  onSymbols,
  revealLine,
  className,
}: CodeMirrorEditorProps) {
  const t = useTranslations("app.code.editor");
  const dark = useIsDark();
  const [langExt, setLangExt] = useState<Extension | null>(null);
  const diagnosticsRef = useRef(onDiagnostics);
  const symbolsRef = useRef(onSymbols);
  const editorRef = useRef<ReactCodeMirrorRef>(null);
  diagnosticsRef.current = onDiagnostics;
  symbolsRef.current = onSymbols;

  useEffect(() => {
    let alive = true;
    if (!language) {
      setLangExt(null);
      return;
    }
    loadLanguage(language)
      .then((ext) => alive && setLangExt(ext))
      .catch(() => alive && setLangExt(null));
    return () => {
      alive = false;
    };
  }, [language]);

  const extensions = useMemo<Extension[]>(() => {
    const diagnosticExtension = linter(
      (view): Diagnostic[] => {
        const diagnostics: CodeDiagnostic[] = [];
        const editorDiagnostics: Diagnostic[] = [];
        for (const error of syntaxErrors(view.state)) {
          const line = view.state.doc.lineAt(error.from);
          const diagnostic: CodeDiagnostic = {
            line: line.number,
            column: error.from - line.from + 1,
            message: t("syntaxError"),
            severity: "error",
          };
          diagnostics.push(diagnostic);
          editorDiagnostics.push({
            from: error.from,
            to: Math.min(view.state.doc.length, Math.max(error.from + 1, error.to)),
            message: diagnostic.message,
            severity: diagnostic.severity,
          });
        }
        diagnosticsRef.current?.(diagnostics);
        symbolsRef.current?.(parserCodeSymbols(view.state));
        return editorDiagnostics;
      },
      { delay: 250 },
    );
    const localCompletion = (context: CompletionContext) => {
      const word = context.matchBefore(/[A-Za-z_$][\w$]*/);
      if (!word && !context.explicit) return null;
      if (word && word.from === word.to && !context.explicit) return null;
      return {
        from: word?.from ?? context.pos,
        options: parserCodeCompletions(context.state),
        validFor: /^[\w$]*$/,
      };
    };
    const completionExtension = autocompletion({
      activateOnTyping: true,
      maxRenderedOptions: 100,
    });
    const completionData = EditorState.languageData.of(() => [{ autocomplete: localCompletion }]);
    const gutterSpacing = EditorView.theme({
      ".cm-gutters": {
        paddingLeft: "6px",
        paddingRight: "4px",
        borderRight: "1px solid transparent",
        transition: "border-color 120ms ease, box-shadow 120ms ease",
      },
      "&.cm-scrolled-x .cm-gutters": {
        borderRight: "1px solid var(--line-strong, hsl(var(--border-2, 0 0% 35%)))",
        boxShadow: "4px 0 10px -4px rgba(0, 0, 0, 0.22)",
      },
      ".cm-foldGutter": { marginLeft: "4px", marginRight: "8px", minWidth: "20px" },
      ".cm-foldGutter .cm-gutterElement": { padding: "0 4px" },
    });
    // Establish a crisp right boundary on the sticky gutter whenever horizontal scroll is non-zero.
    const horizontalScrollBoundary = ViewPlugin.fromClass(
      class {
        scroller: HTMLElement;
        dom: HTMLElement;
        onScroll: () => void;
        constructor(view: EditorView) {
          this.scroller = view.scrollDOM;
          this.dom = view.dom;
          this.onScroll = () => {
            this.dom.classList.toggle("cm-scrolled-x", this.scroller.scrollLeft > 0);
          };
          this.scroller.addEventListener("scroll", this.onScroll, { passive: true });
          this.onScroll();
        }
        update() {
          this.onScroll();
        }
        destroy() {
          this.scroller.removeEventListener("scroll", this.onScroll);
          this.dom.classList.remove("cm-scrolled-x");
        }
      },
    );
    return [
      gutterSpacing,
      horizontalScrollBoundary,
      ...(langExt ? [langExt] : []),
      diagnosticExtension,
      completionData,
      completionExtension,
    ];
  }, [langExt, t]);

  /** Put the cursor on a one-based line and bring it into view; a line past the end is the last one. */
  const reveal = (view: EditorView | null | undefined, at: number) => {
    if (!view) return;
    const line = view.state.doc.line(Math.min(Math.max(1, at), view.state.doc.lines));
    view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
    view.focus();
  };

  // A line to reveal may be asked for before the editor has a box on the page: a pane mounts its editor into a node and
  // attaches that node afterwards, and a scroll computed while the editor is off the page (or zero-tall) moves nothing.
  // So the reveal waits for a connected, sized editor — the jump this exists for (a refusal's line, an outline row)
  // must land wherever the editor is mounted.
  useEffect(() => {
    if (!revealLine) return;
    let raf = 0, tries = 0;
    const go = () => {
      const view = editorRef.current?.view;
      if (view && view.dom.isConnected && view.dom.clientHeight > 0) return reveal(view, revealLine);
      if (tries++ < 180) raf = requestAnimationFrame(go);
    };
    go();
    return () => cancelAnimationFrame(raf);
  }, [revealLine]);

  return (
    <CodeMirror
      ref={editorRef}
      value={value}
      onChange={onChange}
      onUpdate={(update) => {
        if (!update.selectionSet || !onSelectionChange) return;
        const { from, to } = update.state.selection.main;
        onSelectionChange({ from, to, text: update.state.sliceDoc(from, to) });
      }}
      readOnly={readOnly}
      editable={!readOnly}
      theme={dark ? oneDark : "light"}
      extensions={extensions}
      // The editor fills its box and SCROLLS ITSELF. Without this the editor is as tall as its text, the pane's box
      // scrolls instead, and CodeMirror's own scrollIntoView (a revealed line, the outline, a diagnostic) moves nothing.
      height="100%"
      basicSetup={{
        lineNumbers: true,
        foldGutter: true,
        autocompletion: false,
        highlightActiveLine: !readOnly,
        highlightActiveLineGutter: !readOnly,
      }}
      className={cn("bg-panel-2/40 h-full w-full overflow-auto text-sm", className)}
      style={{ height: "100%" }}
    />
  );
}
