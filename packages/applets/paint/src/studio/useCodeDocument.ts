"use client";

/**
 * A PAINTING OR A PHOTO WHOSE SOURCE OF TRUTH IS CODE (`.paint.tsx`, `.img.tsx`; docs/formats.md § code as the source
 * of truth), as both editors hold it: the file runs in the sandbox and its graph is the document; an edit the code
 * cannot say is refused before it is taken; the rest is written into the file once its gesture settles; another
 * author's change is shown as it lands. A layer's pixels are the image file its code names, decoded once per file.
 *
 * An ordinary image (`capability: "import"`) opens as one raster layer naming that file; nothing is written until
 * the editor saves a photo in code beside it.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { OpGraph } from "@commandagi/document/graph/types";
import { literals } from "@commandagi/document/graph";
import { runInWorker } from "@commandagi/document/code";
import { codeSession } from "@commandagi/document/code/session";
import { saveUntitled } from "@commandagi/appkit-ui/codeSession";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import type { Surface2D } from "@commandagi/2d-core/image";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { adoptStackIds, emptyStack, stackMeaning, writeBackStack, type StackKind } from "../code-source";
import { usePaintStore } from "../ui/store";
import { decodeImageBytes } from "../ui/loader";

const CODE = { paint: /\.paint\.(tsx|jsx|py|rs)$/i, photo: /\.img\.(tsx|jsx|py|rs)$/i } as const;
/** How long an edit settles before it is written into its code (a slider sends a change per step). */
const SETTLE_MS = 150;

export function useCodeDocument(
  kind: StackKind,
  props: EditorSurfaceProps,
  messages: { missingPixels: (file: string) => string; notCode: (name: string) => string },
  /** Open a file that is not code (a photo opens an image as a raster layer): the graph and its pixels. */
  openOther?: () => Promise<{ graph: OpGraph; rasters: Record<string, Surface2D>; files: Record<string, string> }>,
) {
  const { fileName, url, readSibling, writeSibling, watchFile, onReady } = props;
  const codeFile = CODE[kind].test(fileName);
  const codeStem = fileName.replace(CODE[kind], "") || (kind === "paint" ? "Painting" : "Photo");
  // The file's name now (a first save and a rename change it): the session reads and writes there, and stays.
  const named = useRef({ fileName, codeStem });
  named.current = { fileName, codeStem };
  // A new document is not a file yet: its edits are held in the session until its first save names it.
  const unnamed = useRef(!!props.untitled);
  if (!props.untitled) unnamed.current = false;
  const canEdit = props.canEdit && (!codeFile || !!writeSibling);
  const admit = useRef<((next: OpGraph) => string | null) | null>(null);
  const shown = useRef<OpGraph | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const store = usePaintStore(useMemo(() => emptyStack(kind, codeStem), []), { admit }); // eslint-disable-line react-hooks/exhaustive-deps
  /** The pixels, outside React state (a 24-megapixel float buffer in state is a copy per change). */
  const rasters = useRef<Record<string, Surface2D>>({});
  /** Which file each layer's pixels came from. */
  const pixelsFrom = useRef<Record<string, string>>({});
  const [rasterTick, setRasterTick] = useState(0);

  const loadPixels = async (g: OpGraph) => {
    let changed = false;
    for (const node of Object.values(g.nodes)) {
      const asset = literals(node).__asset as { kind?: string; $file?: string } | undefined;
      if (asset?.kind !== "file" || !asset.$file || pixelsFrom.current[node.id] === asset.$file) continue;
      const raw = await readSibling(asset.$file);
      if (!raw) throw new Error(messages.missingPixels(asset.$file));
      rasters.current[node.id] = (await decodeImageBytes(new Uint8Array(raw))).buffer;
      pixelsFrom.current[node.id] = asset.$file;
      changed = true;
    }
    if (changed) setRasterTick((n) => n + 1);
  };
  /** The layers whose pixels the editor holds and no file does (a placed picture not written yet). */
  const unfiledIn = (g: OpGraph) => new Set(Object.keys(rasters.current).filter((id) => g.nodes[id] && !literals(g.nodes[id]).__asset));

  const session = useMemo(() => {
    if (!codeFile) return null;
    const decoder = new TextDecoder();
    const show = (g: OpGraph, clear = false) => {
      shown.current = g;
      if (clear) store.reset(g);
      else store.adopt(g);
      void loadPixels(g).catch((e) => setProblem(e instanceof Error ? e.message : String(e)));
    };
    return codeSession({
      read: async () => {
        if (unnamed.current) return "";
        const raw = await readSibling(named.current.fileName);
        return raw ? decoder.decode(raw) : null;
      },
      write: async (text) => {
        if (!unnamed.current) await writeSibling!(named.current.fileName, text, "text/plain");
      },
      run: async (text) => (text.trim() ? (await runInWorker({ path: named.current.fileName, source: text, inputs: {} })).graph : emptyStack(kind, named.current.codeStem)),
      writeBack: (text, before, after) =>
        writeBackStack(text, kind, before, after, named.current.codeStem, unfiledIn(after), { language: sourceLanguage(named.current.fileName) ?? "tsx" }),
      adopt: (evaluated, edited) => adoptStackIds(evaluated, edited, kind),
      same: (a, b) => stackMeaning(a, kind) === stackMeaning(b, kind),
      shown: () => store.ref.current,
      onDiffer: (g, edited) => {
        if (store.ref.current === edited) show(g);
      },
      // Another author's change: the history starts again (an undo would also take that change back).
      onOutside: (g) => {
        show(g, true);
        setBlocked(null);
      },
      onRefused: (reason, edited, declared) => {
        setBlocked(reason);
        if (declared && store.ref.current === edited) show(declared);
      },
      onProblem: setProblem,
      ...(watchFile ? { watchFile } : {}),
    });
    // The session lives as long as the document is open here, whatever its file is named.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeFile]);
  admit.current = session
    ? (next) => {
        const reason = session.refusal(next);
        if (reason) setBlocked(reason);
        return reason;
      }
    : null;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (session) {
          // Read through the sibling door, so the first write-back replaces the version read here.
          const g = await session.open();
          if (cancelled) return;
          await loadPixels(g);
          shown.current = g;
          store.reset(g);
        } else if (openOther) {
          const o = await openOther();
          if (cancelled) return;
          Object.assign(rasters.current, o.rasters);
          Object.assign(pixelsFrom.current, o.files);
          setRasterTick((n) => n + 1);
          store.reset(o.graph);
        } else throw new Error(messages.notCode(fileName));
        setLoaded(true);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setLoaded(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  useEffect(() => {
    if (loaded) onReady?.();
  }, [loaded, onReady]);

  // Each edit is written into the file once its gesture settles.
  const graph = store.graph;
  useEffect(() => {
    if (!session || !loaded || graph === shown.current) return;
    const timer = setTimeout(() => {
      session.write(store.ref.current);
      void session.settled().then(() => store.markSaved());
    }, SETTLE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, loaded, session]);
  useEffect(() => (session && loaded ? session.watch() : undefined), [session, loaded]);

  /** The explicit save of a document in code: wait for its writes; a new one is named and written now. */
  const saveCode = async () => {
    if (!session) return;
    await session.settled();
    if (unnamed.current) {
      const given = await saveUntitled(session, { fileName, saveNew: (text) => props.onSave(text, "text/plain"), nameNew: props.nameDocument });
      if (!given) return;
      unnamed.current = false;
      named.current = { fileName: given, codeStem: given.replace(CODE[kind], "") || codeStem };
    }
    store.markSaved();
  };

  return {
    store,
    session,
    saveCode,
    codeFile,
    codeStem,
    canEdit,
    loaded,
    error,
    blocked,
    setBlocked,
    problem,
    setProblem,
    rasters,
    pixelsFrom,
    rasterTick,
    bumpRasters: () => setRasterTick((n) => n + 1),
  };
}
