/**
 * **Notebook** in a workbench pane — old commandagi's notebook (the Code app's `NotebookBody`,
 * web-app-worker routes/app/code/bodies.tsx) as the editor of a `.ipynb` file, copied with its cells, toolbar and
 * outputs. What changes is where it reads, writes and runs:
 *
 *   the file        the pane's plain file (`source` / `onSave`; the workbench's changed-on-disk check guards a save,
 *                   as the ETag and the three-way merge did — a notebook changed elsewhere asks before it is replaced)
 *   where it runs   `kernels` (the workbench's app.js): a computer's `kernel` channel through the local host — a
 *                   Python kernel on this computer that keeps its namespace between cells, run under the person's
 *                   standing grant, every cell recorded with its principal in a run of its world (docs/devices.md
 *                   § kernel) — or the platform's serverless Python (`/repl`, the replayed session carried between
 *                   cells) when an account is signed in. The web app's two targets were a computer embodiment of a
 *                   thread and serverless; a computer here is a unit of the project's worlds.
 *
 * Drafts were the web app's IndexedDB recovery; a pane keeps its document while it is open (the editor stays mounted),
 * and nothing is kept in the browser beyond it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Icons, IconButton, LogoLoader, cn } from "@commandagi/ui";
import { FocusFrame } from "@commandagi/appkit-ui/frame";
import type { EditorSurfaceProps, NotebookKernelTarget } from "@commandagi/appkit-ui/contract";
import { useTranslations } from "./intl";
import CodeMirrorEditor from "./CodeMirrorEditor";
import {
  kernelReplyOutputs,
  nextNotebookCellId,
  parseCodeNotebook,
  serializeCodeNotebook,
  type CodeNotebookCell as NbCellBase,
  type CodeNotebookDocument as NbDocument,
  type CodeNotebookOutput as NbOutput,
} from "./lib/codeNotebook";

type NbCell = NbCellBase & { running?: boolean };

export default function NotebookEditor(props: EditorSurfaceProps & { untitled?: boolean }) {
  const t = useTranslations("app.code.bodies");
  const [notebook, setNotebook] = useState<NbDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [targets, setTargets] = useState<NotebookKernelTarget[]>([]);
  const [target, setTarget] = useState<string>("");
  const [runningAll, setRunningAll] = useState(false);
  const [needsGrant, setNeedsGrant] = useState<string | null>(null);
  const sessionRef = useRef<unknown>(undefined);
  const executionSeqRef = useRef(0);
  const latest = useRef(props);
  latest.current = props;
  const kernels = props.kernels;
  const cells = notebook?.cells as NbCell[] | undefined;

  useEffect(() => {
    let alive = true;
    void props.source
      .read()
      .then((bytes) => {
        const text = new TextDecoder().decode(bytes);
        const parsed = parseCodeNotebook(text.trim() ? text : '{"cells":[],"metadata":{},"nbformat":4,"nbformat_minor":5}', t("notebook.outputNoDisplayableData"));
        if (!alive) return;
        executionSeqRef.current = Math.max(0, ...parsed.cells.map((cell) => cell.executionCount ?? 0));
        setNotebook(parsed);
      })
      .catch((e: unknown) => alive && setLoadError(e instanceof Error ? e.message : t("notebook.loadError")));
    return () => {
      alive = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.url]);

  // Where cells can run: a local kernel first (this computer), then the cloud; the first available one is picked.
  const refreshTargets = useCallback(async () => {
    const list = (await kernels?.list().catch(() => [])) ?? [];
    setTargets(list);
    setTarget((current) => (list.some((k) => k.id === current) ? current : (list.find((k) => k.available)?.id ?? list[0]?.id ?? "")));
  }, [kernels]);
  useEffect(() => {
    void refreshTargets();
  }, [refreshTargets]);
  const chosen = targets.find((k) => k.id === target);
  const canRun = !!chosen?.available;

  const mutate = useCallback((fn: (prev: NbCell[]) => NbCell[]) => {
    setNotebook((prev) => (prev ? { ...prev, cells: fn(prev.cells as NbCell[]) } : prev));
    setDirty(true);
  }, []);

  const save = useCallback(async () => {
    if (!notebook || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await latest.current.onSave(serializeCodeNotebook(notebook), "application/x-ipynb+json");
      setDirty(false);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : t("notebook.saveErrorGeneric"));
    } finally {
      setSaving(false);
    }
  }, [notebook, saving, t]);

  const runCell = useCallback(
    async (id: string) => {
      const cell = (notebook?.cells as NbCell[] | undefined)?.find((c) => c.id === id);
      if (!cell || cell.type !== "code" || !kernels || !target) return;
      mutate((prev) => prev.map((c) => (c.id === id ? { ...c, running: true, outputs: [] } : c)));
      let outputs: NbOutput[] = [];
      let ran = false;
      try {
        const reply = await kernels.execute(target, cell.source, { cell: id.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80) || undefined, session: sessionRef.current });
        if (reply.session !== undefined) sessionRef.current = reply.session;
        outputs = kernelReplyOutputs(reply.outputs);
        ran = true;
        setNeedsGrant(null);
      } catch (e) {
        const message = e instanceof Error ? e.message : t("notebook.executionFailed");
        // No standing grant on the local kernel: the person may make one here (their explicit act), then run again.
        if (/holds no grant|no grant/i.test(message) && kernels.grant && target.startsWith("local:")) setNeedsGrant(target);
        outputs = [{ kind: "error", value: t("notebook.cellRunError", { reason: message }) }];
      }
      mutate((prev) =>
        prev.map((c) =>
          c.id === id
            ? { ...c, running: false, outputs, executionCount: ran ? ++executionSeqRef.current : c.executionCount }
            : c,
        ),
      );
    },
    [kernels, mutate, notebook, t, target],
  );

  const runAll = useCallback(async () => {
    if (!cells || runningAll) return;
    setRunningAll(true);
    try {
      for (const cell of cells) if (cell.type === "code") await runCell(cell.id);
    } finally {
      setRunningAll(false);
    }
  }, [cells, runCell, runningAll]);

  const resetExecution = useCallback(async () => {
    if (kernels && target) await kernels.restart(target).catch(() => {});
    sessionRef.current = undefined;
    executionSeqRef.current = 0;
    mutate((prev) => prev.map((cell) => ({ ...cell, running: false, outputs: [], executionCount: null })));
    void refreshTargets();
  }, [kernels, mutate, refreshTargets, target]);

  const addCell = useCallback(
    (type: NbCell["type"], afterId?: string) =>
      mutate((prev) => {
        const cell: NbCell = { id: nextNotebookCellId(), type, source: "", outputs: [] };
        if (!afterId) return [...prev, cell];
        const i = prev.findIndex((c) => c.id === afterId);
        return [...prev.slice(0, i + 1), cell, ...prev.slice(i + 1)];
      }),
    [mutate],
  );

  // Ctrl/Cmd+S saves; Shift+Enter in a cell runs it (the notebook's own keys).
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

  const running = useMemo(() => !!cells?.some((c) => c.running), [cells]);

  if (loadError) return <div className="text-text-soft grid h-full place-items-center p-6 text-sm">{loadError}</div>;
  if (!cells)
    return (
      <div className="grid h-full place-items-center">
        <LogoLoader size={26} className="text-muted" />
      </div>
    );

  return (
    <FocusFrame
      kind="notebook"
      fileName={props.fileName}
      onExit={props.onClose}
      onSave={props.canEdit === false ? undefined : () => void save()}
      canSave={dirty || !!props.untitled}
      saveState={saving ? "saving" : dirty || props.untitled ? "idle" : "saved"}
      headerExtra={
        <span className="text-muted flex items-center gap-2 text-xs">
          {saveError ? <span className="text-danger" title={saveError}>{t("notebook.statusSaveFailed")}: {saveError}</span> : dirty ? <span>● {t("notebook.statusUnsaved")}</span> : null}
        </span>
      }
    >
      <div ref={host} className="bg-panel-2/30 flex h-full flex-col">
        <div className="border-line bg-panel flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b px-3 text-xs md:min-h-9">
          <Icons.Grid className="text-muted h-3.5 w-3.5" />
          <span className="text-text-soft font-medium">{t("notebook.title")}</span>
          <label className="sr-only" htmlFor={`notebook-target-${props.fileId}`}>
            {t("notebook.executionTargetLabel")}
          </label>
          <select
            id={`notebook-target-${props.fileId}`}
            value={target}
            onChange={(event) => {
              setTarget(event.target.value);
              sessionRef.current = undefined;
              setNeedsGrant(null);
            }}
            className="rounded-pill border-line bg-panel text-text-soft h-8 min-w-0 max-w-64 border px-2 text-xs"
            title={t("notebook.executionTargetTitle")}
          >
            {targets.length === 0 && <option value="">no kernel here</option>}
            {targets.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
                {k.available ? "" : ` · ${t("notebook.unavailable")}`}
              </option>
            ))}
          </select>
          {!canRun && (
            <span className="text-warn" title={chosen?.reason}>
              {chosen?.reason ?? (kernels ? "no kernel to run cells on: place a computer in a physical world, or sign in" : "cells run in the desktop app or `commandagi daemon`")}
            </span>
          )}
          <Button size="sm" variant="ghost" disabled={runningAll || !canRun} onClick={() => void runAll()}>
            <Icons.Play className="mr-1 h-3.5 w-3.5" />
            {t("notebook.runAll")}
          </Button>
          <IconButton
            size="sm"
            onClick={() => void (running && kernels && target ? kernels.interrupt(target) : undefined)}
            disabled={!running}
            aria-label="interrupt"
            title="interrupt the running cell (stop: always allowed)"
          >
            <Icons.Square className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton
            size="sm"
            onClick={() => void resetExecution()}
            aria-label={t("notebook.restartSessionLabel")}
            title={t("notebook.restartSessionLabel")}
          >
            <Icons.Refresh className="h-3.5 w-3.5" />
          </IconButton>
        </div>
        {needsGrant && kernels?.grant && (
          <div className="border-line bg-warn/5 text-text-soft flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
            <span className="min-w-0 flex-1">
              Running cells on this computer takes a standing grant on its kernel. With one, cells run at once, each recorded with who ran it; stop is always allowed.
            </span>
            <Button
              size="sm"
              onClick={() =>
                void kernels.grant!(needsGrant, 8).then(
                  () => setNeedsGrant(null),
                  (e: unknown) => setSaveError(e instanceof Error ? e.message : String(e)),
                )
              }
            >
              grant me this kernel for 8 hours
            </Button>
          </div>
        )}
        <div className="cagi-scroll min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto max-w-3xl space-y-3">
            {cells.length === 0 && <p className="text-muted py-8 text-center text-xs">{t("notebook.empty")}</p>}
            {cells.map((cell, index) => (
              <NotebookCell
                key={cell.id}
                cell={cell}
                canRun={canRun}
                onRun={() => void runCell(cell.id)}
                onChange={(src) => mutate((prev) => prev.map((c) => (c.id === cell.id ? { ...c, source: src } : c)))}
                onToggleType={() =>
                  mutate((prev) =>
                    prev.map((c) =>
                      c.id === cell.id
                        ? { ...c, type: c.type === "code" ? "markdown" : c.type === "markdown" ? "raw" : "code" }
                        : c,
                    ),
                  )
                }
                onDelete={() => mutate((prev) => prev.filter((c) => c.id !== cell.id))}
                onAddBelow={() => addCell("code", cell.id)}
                onMoveUp={
                  index > 0
                    ? () =>
                        mutate((prev) => {
                          const next = [...prev];
                          [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                          return next;
                        })
                    : undefined
                }
                onMoveDown={
                  index < cells.length - 1
                    ? () =>
                        mutate((prev) => {
                          const next = [...prev];
                          [next[index], next[index + 1]] = [next[index + 1]!, next[index]!];
                          return next;
                        })
                    : undefined
                }
              />
            ))}
            <div className="flex justify-center gap-2 pt-2">
              <Button variant="secondary" size="sm" onClick={() => addCell("code")}>
                <Icons.Plus className="mr-1 h-3.5 w-3.5" /> {t("notebook.addCode")}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => addCell("markdown")}>
                <Icons.Plus className="mr-1 h-3.5 w-3.5" /> {t("notebook.addMarkdown")}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => addCell("raw")}>
                <Icons.Plus className="mr-1 h-3.5 w-3.5" /> {t("notebook.addRaw")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </FocusFrame>
  );
}

// ── copied from the web app's code/bodies.tsx (NotebookCell) ────────────────────────────────────────────────────

function NotebookCell({
  cell,
  canRun,
  onRun,
  onChange,
  onToggleType,
  onDelete,
  onAddBelow,
  onMoveUp,
  onMoveDown,
}: {
  cell: NbCell;
  canRun: boolean;
  onRun: () => void;
  onChange: (src: string) => void;
  onToggleType: () => void;
  onDelete: () => void;
  onAddBelow: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}) {
  const t = useTranslations("app.code.bodies");
  const isCode = cell.type === "code";
  return (
    <section
      className="border-line bg-panel group border-t first:border-t-0"
      data-notebook-cell={cell.id}
      onKeyDown={(e) => {
        if (isCode && e.shiftKey && e.key === "Enter" && canRun && !cell.running) {
          e.preventDefault();
          onRun();
        }
      }}
    >
      <div className="flex items-center gap-1 px-2 py-1">
        <span className="text-muted text-xs font-semibold uppercase tracking-wide">
          {isCode
            ? cell.executionCount
              ? t("notebookCell.typeCodeExecuted", { n: cell.executionCount })
              : t("notebookCell.typeCode")
            : cell.type === "raw"
              ? t("notebookCell.typeRaw")
              : t("notebookCell.typeMarkdown")}
        </span>
        <div className="ml-auto flex items-center gap-0.5 opacity-100 transition md:opacity-0 md:focus-within:opacity-100 md:group-hover:opacity-100">
          {isCode && (
            <IconButton
              className="h-11 w-11 md:h-8 md:w-8"
              size="sm"
              onClick={onRun}
              disabled={!canRun || cell.running}
              aria-label={t("notebookCell.runCell")}
              title={t("notebookCell.runCell")}
            >
              {cell.running ? <LogoLoader size={14} /> : <Icons.Play className="h-3.5 w-3.5" />}
            </IconButton>
          )}
          <IconButton className="h-11 w-11 md:h-8 md:w-8" size="sm" onClick={onToggleType} aria-label={t("notebookCell.changeCellType")} title={t("notebookCell.changeCellType")}>
            <Icons.Type className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton className="h-11 w-11 md:h-8 md:w-8" size="sm" onClick={onAddBelow} aria-label={t("notebookCell.addCellBelow")} title={t("notebookCell.addCellBelow")}>
            <Icons.Plus className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton className="h-11 w-11 md:h-8 md:w-8" size="sm" onClick={onMoveUp} disabled={!onMoveUp} aria-label={t("notebookCell.moveCellUp")} title={t("notebookCell.moveCellUp")}>
            <Icons.ChevronRight className="h-3.5 w-3.5 -rotate-90" />
          </IconButton>
          <IconButton className="h-11 w-11 md:h-8 md:w-8" size="sm" onClick={onMoveDown} disabled={!onMoveDown} aria-label={t("notebookCell.moveCellDown")} title={t("notebookCell.moveCellDown")}>
            <Icons.ChevronRight className="h-3.5 w-3.5 rotate-90" />
          </IconButton>
          <IconButton className="h-11 w-11 md:h-8 md:w-8" size="sm" onClick={onDelete} aria-label={t("notebookCell.deleteCell")} title={t("notebookCell.deleteCell")}>
            <Icons.Trash className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </div>
      <div className="min-h-[2.5rem]">
        <CodeMirrorEditor
          value={cell.source}
          onChange={onChange}
          language={isCode ? "cell.py" : cell.type === "markdown" ? "cell.md" : "cell.txt"}
          className="w-full"
        />
      </div>
      {isCode && cell.outputs.length > 0 && (
        <div className="border-line bg-evidence/60 border-t p-3" data-notebook-output>
          {cell.outputs.map((o, i) =>
            o.kind === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={i} src={`data:${o.mime || "image/png"};base64,${o.value}`} alt={t("notebookCell.outputAlt")} className="max-w-full" />
            ) : (
              <div key={i} className="space-y-1">
                {o.kind === "rich" && o.mime && (
                  <p className="text-muted font-mono text-xs uppercase tracking-wide">{o.mime}</p>
                )}
                <pre
                  className={cn(
                    "cagi-scroll overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs",
                    o.kind === "error" ? "text-text-strong" : "text-text-soft",
                  )}
                >
                  {o.value}
                </pre>
              </div>
            ),
          )}
        </div>
      )}
    </section>
  );
}
