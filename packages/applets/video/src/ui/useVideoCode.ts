// A VIDEO IN CODE, IN THE EDITOR (docs/formats.md § code as the source of truth): the `.vid.tsx` runs in the sandbox,
// its graph is the editor's document, and every edit is written back into the file (`../code-source.ts`) when the
// gesture ends (a timeline drag commits at pointer up; a typed value after a short pause). The loop is the one every
// editor runs (`useCodeSession`): the file runs again after each write, and the view changes only when the file
// declares something other than what it shows. An edit the file cannot say is refused where it is made: the store
// goes back to what it held, and the reason is shown. Undo and redo are the store's, and each one is written back as
// any edit is. A change to the file from elsewhere (an agent, a text editor) is read and drawn the same way, and
// clears the history.
//
// The media a file names are read beside it and probed as an imported file is; they stay files, named by path. So are
// the LUTs (`<effect type="lut" src="looks/teal.cube">`): each is read and parsed, and the effect carries its table.
import { useCallback, useEffect, useRef, useState } from "react";
import { useCodeSession, useCodeWatch } from "@commandagi/appkit-ui/codeSession";
import { runInWorker } from "@commandagi/document/code";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import type { OpGraph } from "@commandagi/document/graph";
import type { ReadRelative } from "@commandagi/document/package";
import { adoptVideoIds, emptyVideo, videoMeaning, videoText, writeBackVideo } from "../code-source";
import type { MediaAsset } from "../types";
import { hydrateMedia, type LutCache } from "./core/hydrate";
import { CODE_VIDEO } from "./core/projectFiles";
import type { EditorStore } from "./state/store";

export { CODE_VIDEO };

/** What a run of the file declares: its graph, with the media it names probed, and the media files that are missing. */
interface Declared {
  graph: OpGraph;
  assets: Record<string, MediaAsset>;
  missing: string[];
}

export interface VideoCode {
  /** Read the file, run it and load what it declares into the store. */
  open(): Promise<void>;
  /** Write what is pending and wait for every write; a new video is named now (its first save). */
  save(): Promise<void>;
  busy: boolean;
  problem: string | null;
  blocked: string | null;
  dismissProblem(): void;
  dismissBlocked(): void;
}

export function useVideoCode(opts: {
  store: EditorStore;
  active: boolean;
  fileName: string;
  readSibling: ReadRelative;
  writeSibling?: (name: string, data: string, contentType?: string) => Promise<void>;
  watchFile?: (onChange: () => void) => () => void;
  /** A new video, not a file yet: its first save names it (`useCodeSession`'s `untitled`). */
  untitled?: boolean;
  saveNew?: (text: string) => Promise<void>;
  nameNew?: () => Promise<string | null>;
  missingMedia: (files: string) => string;
}): VideoCode {
  const { store, active, fileName, readSibling, writeSibling, watchFile, untitled, saveNew, nameNew, missingMedia } = opts;
  const name = fileName.replace(CODE_VIDEO, "") || "Video";
  const applying = useRef(false);
  /** Writes queued and not yet run again. */
  const pending = useRef(0);
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  /** The LUTs read so far, by path and bytes (a file that did not parse is null; a changed `.cube` is read again). */
  const luts = useRef<LutCache>(new Map());

  /**
   * Read each media file `graph` names that `known` does not hold, and probe it as an imported file. → the graph with
   * the probed facts on its source nodes, the assets by id, and the files that are missing.
   */
  const hydrate = useCallback(
    (graph: OpGraph, known: Record<string, MediaAsset>) => hydrateMedia(graph, known, { read: readSibling, luts: luts.current }),
    [readSibling],
  );

  /** Show `graph` (and any media it names that the store does not hold) without an edit of its own. */
  const adopt = useCallback(
    (graph: OpGraph, assets: Record<string, MediaAsset>, clear = false) => {
      applying.current = true;
      try {
        const s = store.getState();
        const fresh = Object.values(assets).filter((a) => !s.assets[a.id]);
        if (fresh.length) s.addAssets(fresh);
        s.adoptGraph(graph, { clear });
      } finally {
        applying.current = false;
      }
    },
    [store],
  );

  const code = useCodeSession<OpGraph, Declared>({
    enabled: active,
    fileName,
    untitled,
    saveNew,
    nameNew,
    read: readSibling,
    ...(writeSibling ? { write: writeSibling } : {}),
    ...(watchFile ? { watchFile } : {}),
    run: async (text) => {
      const declared = text.trim() ? (await runInWorker({ path: fileName, source: text, inputs: {} })).graph : emptyVideo(name);
      const out = await hydrate(declared, store.getState().assets);
      setMissing(out.missing.length ? missingMedia(out.missing.join(", ")) : null);
      return out;
    },
    view: (x) => x.graph,
    writeBack: (text, before, after) => writeBackVideo(text, before.graph, after, name, { language: sourceLanguage(fileName) ?? undefined, self: fileName }),
    adopt: (x, shown) => ({ ...x, graph: adoptVideoIds(x.graph, shown) }),
    same: (a, b) => videoMeaning(a) === videoMeaning(b),
    shown: () => store.getState().graph,
    // A refused edit goes back to what the file declares; another author's change starts the history again.
    show: (graph, x, why) => adopt(graph, why === "refused" ? {} : x.assets, why === "outside"),
  });
  useCodeWatch(code.session, opened);

  const open = useCallback(async () => {
    await code.open();
    const declared = code.session?.current()?.declared;
    if (!declared) return;
    applying.current = true;
    try {
      store.getState().loadGraphWithAssets(declared.graph, declared.assets);
    } finally {
      applying.current = false;
    }
    setOpened(true);
  }, [code, store]);

  const write = useCallback(
    (next: OpGraph) => {
      pending.current++;
      setBusy(true);
      code.edited(next);
      void code.settled().then(() => {
        if (--pending.current === 0) setBusy(false);
      });
    },
    [code],
  );

  // A gesture ends at pointer up; a typed value after a short pause.
  const pressed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unwritten = useRef(false);
  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!unwritten.current) return;
    unwritten.current = false;
    write(store.getState().graph);
  }, [write, store]);

  const refusal = useRef(code.refusal);
  refusal.current = code.refusal;
  useEffect(() => {
    if (!active) return;
    const down = () => void (pressed.current = true);
    const up = () => {
      pressed.current = false;
      // The timeline commits its drag in its own pointer-up handler, after this one: write after it.
      setTimeout(flush, 0);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    const unsubscribe = store.subscribe((s, prev) => {
      if (applying.current || s.graph === prev.graph || !opened) return;
      // What the code cannot say is refused before the edit is taken (a queued write checks it against its text).
      if (refusal.current(s.graph)) {
        applying.current = true;
        try {
          store.setState({ graph: prev.graph, project: prev.project, past: prev.past, future: prev.future, _coalesce: prev._coalesce, dirty: prev.dirty });
        } finally {
          applying.current = false;
        }
        return;
      }
      unwritten.current = true;
      if (timer.current) clearTimeout(timer.current);
      if (!pressed.current) timer.current = setTimeout(flush, 150);
    });
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      unsubscribe();
      flush();
    };
  }, [active, opened, store, flush]);

  const save = useCallback(async () => {
    flush();
    // A new video saved before its first edit: the save writes the video it shows, not an empty file.
    const session = code.session;
    if (untitled && session) {
      await code.settled();
      if (!session.current()?.text.trim())
        await session.rebase(videoText(store.getState().graph, name, { language: sourceLanguage(fileName) ?? undefined, self: fileName }));
    }
    await code.save();
  }, [flush, code, untitled, store, name, fileName]);

  return {
    open,
    save,
    busy,
    problem: code.problem ?? missing,
    blocked: code.blocked,
    dismissProblem: () => {
      code.dismissProblem();
      setMissing(null);
    },
    dismissBlocked: code.dismissBlocked,
  };
}
