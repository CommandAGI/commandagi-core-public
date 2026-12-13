/**
 * The Node Graph document surface — one node graph in code (`<name>.opgraph.tsx`, docs/formats.md § the ontology's
 * files) open in a workbench pane.
 *
 * Node Graph is an applet: it owns its surface. The pane hands the editor contract (`EditorSurfaceProps`):
 * `readSibling`/`writeSibling` to read and write the file, `watchFile` for changes from elsewhere, `readFileById` for
 * files the graph names by path. The header chrome goes through `PageFrame` (FocusFrame onto the shell's pane header).
 *
 * The file runs in the sandbox through the shared layer's one session loop (`useCodeSession`) and its adapter
 * (`@commandagi/document/code/documents`): its `<opgraph>` is the graph, and each edit is written back into the file
 * as the smallest text edit, then the file runs again. An empty file is an empty graph; its first edit writes the
 * whole file. An edit the code cannot say (a computed value, a node made in a loop) is refused with the reason and
 * taken back. A change to the file from elsewhere (an agent, a text editor) is read and drawn. There is no Save: the
 * file is written as you edit.
 *
 * Generative model nodes run through the pane's `runGenModel` (the local host's backend → the platform's `/generate`
 * as the signed-in account). The output is written beside the graph as a project file and the node bakes its path; a
 * viewer shows it from the file's bytes. Where generation is not available (no account on this computer, the static
 * site) the run fails with the reason said plainly — never a silent no-op.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "./intl";
import { useNodeGraphLabels } from "./useNodeGraphLabels";
import { GEN_MODELS } from "@commandagi/primitives";
import type { OpGraph } from "@commandagi/document/graph";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { CodeSourceBanners, LoadingScreen } from "@commandagi/appkit-ui";
import { useCodeSession, useCodeWatch } from "@commandagi/appkit-ui/codeSession";
import { NodeGraphEditor, createNodeGraphBinding } from "@commandagi/app-node-graph/ui";
import { PageFrame, useHeaderActions } from "@commandagi/appkit-ui/webFrame";
import { runInWorker, workerCodeRun } from "@commandagi/document/code";
import { codeStem, runCodeDocument, sameDocument, writeBackDocument, type GraphDeclared } from "@commandagi/document/code/documents";
import { sourceLanguage } from "@commandagi/document/code/source-map";

const SURFACE_H = "h-full";
/** A node graph is code: `<name>.opgraph.tsx` (or `.jsx`, `.py`, `.rs`). */
const CODE_GRAPH = /\.opgraph\.(tsx|jsx|py|rs)$/i;

type Surface = EditorSurfaceProps & { untitled?: boolean };

/** The workbench editor: one `<name>.opgraph.tsx` in a pane (apps.json → bundled `node-graph`). */
export default function NodeGraphDocument(props: Surface) {
  return (
    <PageFrame kind="node-graph" fileName={props.fileName} onExit={props.onClose}>
      <NodeGraphSurface key={props.url} surface={props} />
    </PageFrame>
  );
}

type Loaded = { graph: OpGraph; canEdit: boolean };

function NodeGraphSurface({ surface }: { surface: Surface }) {
  const t = useTranslations("app.nodegraph.document");
  const graphLabels = useNodeGraphLabels();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latestGraph = useRef<OpGraph | null>(null);
  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const codeFile = CODE_GRAPH.test(surface.fileName);
  // The shared session loop opens, refuses, writes, runs again and watches the file.
  const handle = useRef<{ replace?: (graph: OpGraph) => void }>({});
  /** The graph the code said last (what a refused edit goes back to). */
  const codeGraph = useRef<OpGraph | null>(null);
  const [codeWriting, setCodeWriting] = useState(0);
  /** Show `graph` (what the code declares now) without making it an edit. */
  const showCode = useCallback((graph: OpGraph) => {
    latestGraph.current = graph;
    codeGraph.current = graph;
    handle.current.replace?.(graph);
  }, []);
  const code = useCodeSession<OpGraph, GraphDeclared>({
    enabled: codeFile,
    fileName: surface.fileName,
    // Through the sibling door, so a write replaces the version read here.
    read: async (name) => (await surfaceRef.current.readSibling(name).catch(() => null)) ?? (await surfaceRef.current.source.read()),
    write: surface.writeSibling,
    watchFile: surface.watchFile,
    run: (text) => runCodeDocument<OpGraph>(surfaceRef.current.fileName, text, runInWorker),
    view: (x) => x.doc!,
    writeBack: (text, before, after) =>
      writeBackDocument("opgraph", text, before, after, codeStem(surfaceRef.current.fileName), before?.language ?? sourceLanguage(surfaceRef.current.fileName) ?? "tsx"),
    same: (a, b) => sameDocument("opgraph", a, b),
    shown: () => latestGraph.current,
    show: (graph) => showCode(graph),
  });
  const codeRef = useRef(code);
  codeRef.current = code;
  useCodeWatch(code.session, codeFile && !!loaded);

  useEffect(() => {
    let active = true;
    setOpenError(null);
    setLoaded(null);
    const open = codeFile ? codeRef.current.open() : Promise.reject(new Error(`${surface.fileName} is not a node graph: a node graph is code (<name>.opgraph.tsx, .opgraph.py or .opgraph.rs)`));
    void open
      .then((graph) => {
        if (!active) return;
        latestGraph.current = graph;
        codeGraph.current = graph;
        setLoaded({ graph, canEdit: surface.canEdit !== false && !!surface.writeSibling });
      })
      .catch((error) => {
        if (active) setOpenError(error instanceof Error ? error.message : t("openFailed"));
      });
    return () => {
      active = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surface.url, attempt]);

  // A gesture's frames (a node dragged) are many edits: only the last state is written, once the gesture pauses.
  const pendingTimer = useRef<number | null>(null);
  const flushCode = useRef<() => void>(() => {});

  /** Write the edited graph into the code once the gesture pauses; an edit the code cannot say is taken back at once. */
  const writeCode = useCallback(
    (edited: OpGraph) => {
      if (codeRef.current.refusal(edited)) {
        if (codeGraph.current) showCode(codeGraph.current);
        return;
      }
      if (pendingTimer.current !== null) window.clearTimeout(pendingTimer.current);
      else setCodeWriting((n) => n + 1);
      flushCode.current = () => {
        pendingTimer.current = null;
        flushCode.current = () => {};
        const graph = latestGraph.current;
        if (graph) {
          codeGraph.current = graph;
          codeRef.current.edited(graph);
        }
        void codeRef.current.settled().finally(() => setCodeWriting((n) => n - 1));
      };
      pendingTimer.current = window.setTimeout(() => flushCode.current(), 250);
    },
    [showCode],
  );
  // Closing the pane writes what is still waiting for its gesture to pause.
  useEffect(
    () => () => {
      if (pendingTimer.current !== null) {
        window.clearTimeout(pendingTimer.current);
        flushCode.current();
      }
    },
    [],
  );

  const onGraphChange = useCallback(
    (graph: OpGraph) => {
      latestGraph.current = graph;
      writeCode(graph);
    },
    [writeCode],
  );

  const canEdit = loaded?.canEdit ?? false;

  // Generated files by path → an object URL of their bytes (a project path is not a URL a viewer can load).
  const generated = useRef(new Map<string, string>());
  useEffect(() => () => {
    for (const url of generated.current.values()) URL.revokeObjectURL(url);
    generated.current.clear();
  }, []);
  const generate = async (modelId: string, inputs: Record<string, unknown>): Promise<string | null> => {
    const run = surfaceRef.current.runGenModel;
    if (!run) throw new Error("Generative models need the desktop app or `commandagi daemon` signed in to CommandAGI; the node was not run.");
    const out = await run({ modelId, inputs: inputs as Record<string, string | number | boolean | undefined> });
    // Null: the host said why (it is shown); the node keeps its previous output.
    if (!out) throw new Error("Generation is not available here; the node was not run.");
    const bytes = await surfaceRef.current.readFileById?.(out.file.id).catch(() => null);
    if (bytes) generated.current.set(out.file.id, URL.createObjectURL(new Blob([bytes], { type: out.file.contentType })));
    return out.file.id;
  };
  const readFileBytes = async (path: string) => (await surfaceRef.current.readFileById?.(path).catch(() => null)) ?? null;

  const binding = useMemo(
    () =>
      loaded
        ? createNodeGraphBinding({
            labels: graphLabels,
            id: `nodegraph:${surface.fileId}`,
            title: surface.fileName.replace(/\.[^.]+$/, ""),
            // The graph as last edited: a rebuild (the words changed) must not drop edits.
            initialGraph: latestGraph.current ?? loaded.graph,
            readOnly: !loaded.canEdit,
            onChange: onGraphChange,
            genModels: GEN_MODELS,
            generate,
            readFileBytes,
            // A generated output is a project path: shown from its bytes once read (generated, or baked earlier).
            fileUrl: (path: string) => generated.current.get(path) ?? path,
            isFile: (value: string) => generated.current.has(value),
            // Code nodes run their file in the sandbox, read beside this graph.
            runCode: workerCodeRun((name) => surfaceRef.current.readSibling(name)),
            handle: handle.current,
          })
        : null,
    // The binding is the mount's (`url`): a new name does not build it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loaded, surface.url, onGraphChange, graphLabels],
  );

  const saveLabel = codeWriting > 0 ? t("statusSaving") : canEdit ? t("statusSaved") : t("statusReadOnly");
  useHeaderActions(
    loaded
      ? [
          ...(selected
            ? [
                {
                  kind: "readout" as const,
                  id: "selection",
                  label: t("selectionLabel"),
                  text: selected,
                  priority: 3,
                },
              ]
            : []),
          {
            kind: "readout" as const,
            id: "save-state",
            label: t("saveStateLabel"),
            text: saveLabel,
            tone: "default" as const,
            priority: 1,
          },
        ]
      : null,
    [loaded, selected, saveLabel, t],
  );

  if (openError) {
    return (
      <div className={`grid ${SURFACE_H} place-items-center p-6 text-center`}>
        <div className="max-w-sm">
          <p className="text-text-strong text-sm font-medium">{t("openErrorTitle")}</p>
          <p className="text-muted mt-1 text-sm">{openError}</p>
          <button
            type="button"
            className="rounded-pill border-line text-text hover:bg-panel-2 mt-4 min-h-11 border px-4 py-2 text-sm"
            onClick={() => setAttempt((n) => n + 1)}
          >
            {t("tryAgain")}
          </button>
        </div>
      </div>
    );
  }

  if (!binding) {
    return <LoadingScreen label={t("opening")} className={SURFACE_H} />;
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <CodeSourceBanners
        file={surface.fileName}
        problem={code.problem}
        problemKind={code.problemKind}
        blocked={code.blocked}
        onOpen={surface.onOpenPart ? () => surface.onOpenPart!(surface.fileId, "code") : undefined}
        onDismissProblem={code.dismissProblem}
        onDismissBlocked={code.dismissBlocked}
      />
      <div className="min-h-0 flex-1">
        <NodeGraphEditor binding={binding} onSelectNode={setSelected} className="h-full w-full" />
      </div>
    </div>
  );
}
