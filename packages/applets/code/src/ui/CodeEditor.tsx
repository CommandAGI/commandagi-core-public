/**
 * **Code** in a workbench pane — the file body of old commandagi's Code IDE (`/app/code/<folder…>`), as an editor.
 *
 * The Code app was an IDE inside the web AppShell: its own tab strip over files, terminals, notebooks, editors and
 * computers, plus Explorer / Search / Source Control / Streams / Agent side panels. The workbench already is that
 * IDE, so each piece becomes the shell's own where that is sensible:
 *
 *   center tab strip      → the shell's tabs and split panes (one file per pane; this editor)
 *   file body             → THIS: the same CodeMirror editor (syntax highlighting, parser diagnostics, symbol
 *                           outline, local completion), saving through the pane (Ctrl/Cmd+S or the header's save;
 *                           a change on disk meanwhile settles itself, editors/save.js); a change on disk while
 *                           open follows the pane's rule (below: shown, or merged with the unsaved edits)
 *   outline / problems    → this editor's left-dock tab and its pane's foot (FocusFrame bottomDock)
 *   explorer / search / scm → the shell's explorer, search and git tabs
 *   editors / viewers     → the shell's editor registry ("open with")
 *   terminals             → the header's terminal icon: a menu of the host's terminal sessions and "new terminal"
 *                           (on a machine of yours), each opened in a pane of its own connected to it
 *                           (packages/appkit/workbench/terminals.js; docs/devices.md § device, session, connection)
 *   notebooks             → the `notebook` editor (NotebookEditor.tsx): cells run on a computer's `kernel` channel
 *                           through the local host under a grant, or on the platform's serverless Python
 *   computers, the agent  → the fleet and the agent dock
 *
 * Code opens a folder in the web app; in the workbench the folder is the project, so there is nothing to open but
 * the files in it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icons } from "@commandagi/ui";
import { FocusFrame } from "@commandagi/appkit-ui/frame";
import { usePublishEditorAnnotations } from "@commandagi/appkit-ui/editorAnnotations";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { track, hasTerminals, openTerminalMenu } from "@commandagi/appkit-ui/host";
import { useTranslations } from "./intl";
import CodeMirrorEditor from "./CodeMirrorEditor";
import type { CodeDiagnostic } from "./lib/codeWorkspace";
import type { CodeSymbol } from "./lib/codeProject";

const decoder = new TextDecoder("utf-8", { fatal: true });
/** Past this a file opens read-only: CodeMirror stays responsive, and nothing is silently truncated. */
const EDIT_LIMIT = 5 * 1048576;

/**
 * `view.line`: the pane opened this file AT a line (a task's refusal notice: "open the code at this line", docs/formats.md
 * § tasks and projects in code). The pane's starting view is the editor's own to read — a dashboard reads its view
 * through the same prop — and a line is honoured once, as the cursor and the first scroll.
 */
export default function CodeEditor(props: EditorSurfaceProps & { untitled?: boolean; view?: { line?: number } }) {
  const t = useTranslations("app.code.app");
  const [text, setText] = useState<string | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<CodeDiagnostic[]>([]);
  const [symbols, setSymbols] = useState<CodeSymbol[]>([]);
  const [revealLine, setRevealLine] = useState<number | undefined>(() => {
    const line = props.view?.line;
    return typeof line === "number" && Number.isFinite(line) ? line : undefined;
  });
  const [readOnly, setReadOnly] = useState(!props.canEdit);
  const selRef = useRef<{ from: number; to: number; text: string }>({ from: 0, to: 0, text: "" });
  const latest = useRef({ text, saved, props });
  latest.current = { text, saved, props };

  usePublishEditorAnnotations({
    id: `code:${props.fileId}`,
    style: "doc",
    captureSelection() {
      const value = latest.current.text ?? "";
      const { from, to, text: selected } = selRef.current;
      const safeFrom = Math.max(0, Math.min(from, value.length));
      const safeTo = Math.max(safeFrom, Math.min(to, value.length));
      const line = value.slice(0, safeFrom).split("\n").length;
      const endLine = value.slice(0, safeTo).split("\n").length;
      const lineText = (value.split("\n")[line - 1] ?? "").trim();
      const quote = (selected.trim() || lineText).slice(0, 400);
      return {
        anchor: {
          kind: "text",
          line,
          ...(endLine > line ? { endLine } : {}),
          startOffset: safeFrom,
          endOffset: safeTo,
          ...(quote ? { quote } : {}),
        },
      };
    },
    jumpTo(item) {
      if (item.anchor?.kind !== "text") return;
      const value = latest.current.text ?? "";
      let targetLine = item.anchor.line;
      if (!targetLine && item.anchor.startOffset !== undefined) {
        targetLine = value.slice(0, item.anchor.startOffset).split("\n").length;
      } else if (!targetLine && item.anchor.quote) {
        const idx = value.indexOf(item.anchor.quote);
        if (idx >= 0) targetLine = value.slice(0, idx).split("\n").length;
      }
      if (targetLine) {
        setRevealLine(undefined);
        requestAnimationFrame(() => setRevealLine(targetLine));
      }
    },
  });

  useEffect(() => {
    let alive = true;
    void props.source
      .read()
      .then((bytes) => {
        // Not text is not opened as text: a binary file shown here and saved back would be destroyed.
        const value = decoder.decode(bytes);
        if (!alive) return;
        setText(value);
        setSaved(value);
        if (bytes.byteLength > EDIT_LIMIT) setReadOnly(true);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof TypeError ? `${props.fileName} is not UTF-8 text` : e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.url]);

  /**
   * Read the file again and show it: the pane's edits give way to the file's text. Read through `readSibling` (the
   * document's own name from its folder), so the pane records the version it now shows and its next save names it.
   */
  const reload = useCallback(async () => {
    const p = latest.current.props;
    const bytes = await p.readSibling(p.fileName);
    if (bytes == null) return;
    const value = decoder.decode(bytes);
    setText(value);
    setSaved(value);
    setSaveError(null);
  }, []);

  // A change to the file on disk while it is open (an agent, a text editor, git). The rule (docs/regions.md § an open
  // file that changes on disk): a pane with no unsaved edits shows the file's text; a pane with unsaved edits merges
  // them with the file's (`mergeOnDisk`), and where both changed one place the edits stand, and their save keeps the
  // file's version in the Trash (editors/save.js). Nobody is asked and nothing is shown.
  const watchFile = props.watchFile;
  useEffect(() => {
    if (!watchFile || props.untitled) return;
    return watchFile(() => {
      const { text: now, saved: was, props: p } = latest.current;
      if (now === null) return;
      if (now === was) return void reload().catch(() => {});
      void p.mergeOnDisk?.(now).then((r) => {
        if (!r || latest.current.text !== now) return;
        setText(r.merged);
        setSaved(r.disk);
      }).catch(() => {});
    });
  }, [watchFile, props.untitled, reload]);

  const dirty = text !== null && text !== saved;
  const save = useCallback(async () => {
    const { text: now, props: p } = latest.current;
    if (now === null || saving || readOnly) return;
    setSaving(true);
    setSaveError(null);
    try {
      await p.onSave(now, "text/plain; charset=utf-8");
      setSaved(now);
      track("code_file_saved", {});
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [saving, readOnly]);

  // Ctrl/Cmd+S saves the focused code pane (the pane holds the keyboard focus while it is being edited).
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        void save();
      }
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [save]);

  const outline = useMemo(
    () => <OutlinePanel symbols={symbols} onSelect={(symbol) => setRevealLine(symbol.line)} />,
    [symbols],
  );
  const problems = useMemo(() => <div className="max-h-40 overflow-auto" data-code-problems=""><ProblemsBody diagnostics={diagnostics} /></div>, [diagnostics]);

  if (error)
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <p className="text-text-soft max-w-sm text-sm">{error}</p>
      </div>
    );

  return (
    <FocusFrame
      kind="code"
      fileName={props.fileName}
      onExit={props.onClose}
      leftPanels={[{ id: "outline", label: t("outline.title"), icon: "list", content: outline }]}
      // The file's problems are the pane's foot, under the code, while it has any (a list a person reads beside the lines).
      bottomDock={diagnostics.length ? problems : undefined}
      onSave={readOnly ? undefined : () => void save()}
      canSave={dirty || !!props.untitled}
      saveState={saving ? "saving" : dirty || props.untitled ? "idle" : "saved"}
      headerActions={
        hasTerminals()
          ? [
              {
                id: "terminals",
                label: t("terminalDock.newTerminalTitle"),
                icon: <Icons.Terminal className="h-4 w-4" />,
                // The press's own button: the menu opens under it.
                onSelect: () => openTerminalMenu(document.activeElement ?? document.body),
              },
            ]
          : undefined
      }
      headerExtra={
        <span className="text-muted flex items-center gap-2 text-xs">
          {readOnly ? <span>read-only</span> : null}
          {saveError ? <span className="text-danger" title={saveError}>not saved: {saveError}</span> : dirty ? <span>● modified</span> : null}
        </span>
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        <div ref={host} className="min-h-0 flex-1">
          {text === null ? (
            <div className="text-muted grid h-full place-items-center text-sm">
              <Icons.Spinner className="h-4 w-4 animate-spin" />
            </div>
          ) : (
            <CodeMirrorEditor
              value={text}
              onChange={setText}
              language={props.fileName}
              readOnly={readOnly}
              onSelectionChange={(s) => { selRef.current = s; }}
              onDiagnostics={setDiagnostics}
              onSymbols={setSymbols}
              revealLine={revealLine}
              className="h-full"
            />
          )}
        </div>
      </div>
    </FocusFrame>
  );
}

// ── copied from the web app's CodeApp.tsx (its Problems body and Outline panel) ────────────────────────────────

function ProblemsBody({ diagnostics }: { diagnostics: CodeDiagnostic[] }) {
  return (
    <div className="cagi-scroll h-full overflow-y-auto py-1 text-xs">
      {diagnostics.map((diagnostic, index) => (
        <div
          key={`${diagnostic.line}:${diagnostic.column}:${index}`}
          className="border-line/60 text-text-soft flex min-h-11 items-start gap-2 border-b px-3 py-2 md:min-h-0"
        >
          <Icons.Info className="text-warn mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{diagnostic.message}</span>
          <span className="text-muted shrink-0">
            {diagnostic.line}:{diagnostic.column}
          </span>
        </div>
      ))}
    </div>
  );
}

function OutlinePanel({
  symbols,
  onSelect,
}: {
  symbols: CodeSymbol[];
  onSelect: (symbol: CodeSymbol) => void;
}) {
  const t = useTranslations("app.code.app");
  return (
    <div className="flex h-full flex-col">
      <div className="cagi-scroll min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-1.5">
        {symbols.map((symbol, index) => (
          <button
            key={`${symbol.kind}:${symbol.name}:${symbol.line}:${index}`}
            type="button"
            onClick={() => {
              onSelect(symbol);
              track("code_symbol_open", { kind: symbol.kind });
            }}
            className="text-text-soft hover:bg-panel-2/60 hover:text-text-strong flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 text-left text-sm transition-colors md:min-h-8"
          >
            <Icons.Code className="text-muted h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{symbol.name}</span>
            <span className="text-muted font-mono text-xs">{symbol.line}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
