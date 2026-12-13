"use client";
/**
 * THE OPEN DOCUMENT, FOR THE APP'S SCREENS: one hook over both forms a PDF takes here.
 *
 *   .pdf        an open standard, edited in place. `apply(label, op)` runs an engine operation on the current version
 *               (`PdfSession`: undo and redo are exact) and writes the new version into the file; a protected file
 *               asks for its password (`unlock`), which is held in memory only.
 *   .pdf.tsx    a PDF in code (and .pdf.py, .pdf.rs). It runs in the sandbox and is built with the engine; `editCode(next)`
 *               writes an edited declaration back into the code (the shared code layer's write-back: the smallest
 *               change, refused by name when the code computes what the edit changes), and the file runs and builds
 *               again. Undo is the code session's: the editor shows what the file declares.
 *
 * Both give `pdf`, the version the screens draw (`Pdf`, ../document.ts).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { useCodeSession, useCodeWatch } from "@commandagi/appkit-ui/codeSession";
import { runInWorker } from "@commandagi/document/code";
import { declaredOf, sameDocument, writeBackDocument, type Declared } from "@commandagi/document/code/documents";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import { openPdf, PasswordError, Pdf } from "../document.ts";
import { PdfSession } from "../session.ts";
import { buildPdf, type Built, type PdfDoc } from "../code.ts";

export const PDF_CODE = /\.pdf\.(tsx|jsx|py|rs)$/i;
const stem = (name: string) => (name.split("/").pop() ?? name).replace(PDF_CODE, "");

export type PdfStatus = "opening" | "building" | "password" | "ready" | "failed";

export interface PdfDocumentState {
  /** The version shown (null until opened; a `.pdf.tsx` with no pages has none). */
  pdf: Pdf | null;
  status: PdfStatus;
  /** Why it did not open or build; why the last write failed. */
  problem: string | null;
  /** A wrong password was given. */
  wrongPassword: boolean;
  unlock(password: string): Promise<void>;
  /** A `.pdf.tsx` (or .py, .rs). */
  isCode: boolean;
  /** `.pdf`: the version history. */
  session: PdfSession | null;
  /** `.pdf`: run an engine operation on the current version, show it, and write it into the file. */
  apply<R extends Pdf | { pdf: Pdf }>(label: string, op: (pdf: Pdf) => Promise<R>): Promise<R | null>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  /** `.pdf.tsx`: the declaration shown. */
  codeDoc: PdfDoc | null;
  /** `.pdf.tsx`: write an edited declaration into the code (false: refused, `blocked` says why). */
  editCode(next: PdfDoc): Promise<boolean>;
  /** Why the last code edit was not written (the code computes it), or null. */
  blocked: string | null;
  /** Read a file beside this one (a ref the code names). */
  read(ref: string): Promise<Uint8Array>;
  /** Undo and redo apply now (a `.pdf`'s versions, or a `.pdf.tsx`'s earlier declarations). */
  canUndo: boolean;
  canRedo: boolean;
  /** A write into the file is running. */
  saving: boolean;
  /** `.pdf.tsx`: the annotation each declared mark became in the built PDF ("12R" → page and mark index, 0-based). */
  markOf(annotation: string): { page: number; index: number } | null;
  /** `.pdf.tsx`: forget the refusal shown. */
  dismissBlocked(): void;
  /** `.pdf.tsx` not yet a file: name it and write it (the shell's save). */
  saveCode(): Promise<void>;
  /** A `.pdf.tsx` that is not a file yet. */
  untitled: boolean;
}

export function usePdfDocument(props: EditorSurfaceProps): PdfDocumentState {
  const isCode = PDF_CODE.test(props.fileName);
  const [pdf, setPdf] = useState<Pdf | null>(null);
  const [status, setStatus] = useState<PdfStatus>(isCode ? "building" : "opening");
  const [problem, setProblem] = useState<string | null>(null);
  const [wrongPassword, setWrong] = useState(false);
  const live = useRef(props);
  live.current = props;
  const session = useRef<PdfSession | null>(null);
  const writing = useRef<Promise<void>>(Promise.resolve());
  const [saving, setSaving] = useState(0);
  // Re-render when the session's history moves (undo and redo availability).
  const [, setTick] = useState(0);

  const read = useCallback(async (ref: string) => {
    const b = await live.current.readSibling(ref);
    if (!b) throw new Error(`${ref} was not found beside ${live.current.fileName}`);
    return new Uint8Array(b);
  }, []);

  const failed = (e: unknown) => {
    setProblem(e instanceof Error ? e.message : String(e));
    setStatus("failed");
  };

  const open = useCallback(async (password?: string) => {
    try {
      const next = await openPdf(await read(live.current.fileName), password !== undefined ? { password } : {});
      const s = new PdfSession(next);
      s.subscribe(() => {
        setPdf(s.current);
        setTick((n) => n + 1);
      });
      session.current = s;
      setPdf(next);
      setStatus("ready");
    } catch (e) {
      if (e instanceof PasswordError) {
        setWrong(e.reason === "incorrect");
        setStatus("password");
      } else failed(e);
    }
  }, [read]);

  /** Write the current version into the file, one write after another. */
  const persist = useCallback(() => {
    const s = session.current;
    if (!s) return Promise.resolve();
    const bytes = s.current.bytes;
    setSaving((n) => n + 1);
    writing.current = writing.current
      .then(() => live.current.onSave(bytes, "application/pdf"))
      .then(() => {
        if (s.current.bytes === bytes) s.markSaved();
      })
      .catch((e) => setProblem(e instanceof Error ? e.message : String(e)))
      .finally(() => setSaving((n) => n - 1));
    return writing.current;
  }, []);

  const apply = useCallback(async <R extends Pdf | { pdf: Pdf }>(label: string, op: (pdf: Pdf) => Promise<R>): Promise<R | null> => {
    const s = session.current;
    if (!s) return null;
    const r = await s.apply(label, op);
    await persist();
    return r;
  }, [persist]);

  // A `.pdf.tsx`.
  const shown = useRef<PdfDoc | null>(null);
  const [codeDoc, setCodeDoc] = useState<PdfDoc | null>(null);
  const [built, setBuilt] = useState<Built | null>(null);
  // The code's own undo: the declarations shown before each gesture (an edit from elsewhere starts it again).
  const past = useRef<PdfDoc[]>([]);
  const future = useRef<PdfDoc[]>([]);
  const [codeOpened, setCodeOpened] = useState(false);
  const language = sourceLanguage(props.fileName) ?? "tsx";
  const build = useCallback(async (doc: PdfDoc) => {
    shown.current = doc;
    setCodeDoc(doc);
    if (!doc.pages.length) {
      setPdf(null);
      setBuilt(null);
      setStatus("ready");
      return;
    }
    setStatus("building");
    try {
      const b = await buildPdf(doc, { read, file: (props.fileName.split("/").pop() ?? "").replace(/\.pdf\.(tsx|jsx|py|rs)$/i, ".pdf") });
      // A later build may have finished first: show the declaration that is current.
      if (shown.current !== doc) return;
      setBuilt(b);
      setPdf(b.pdf);
      setStatus("ready");
    } catch (e) {
      failed(e);
    }
  }, [read, props.fileName]);
  const code = useCodeSession<PdfDoc, Declared<PdfDoc>>({
    enabled: isCode,
    fileName: props.fileName,
    ...(props.untitled ? { untitled: true } : {}),
    read: (p) => live.current.readSibling(p),
    write: (_p, text) => live.current.onSave(text, "text/plain"),
    saveNew: (text) => live.current.onSave(text, "text/plain"),
    ...(props.nameDocument ? { nameNew: () => live.current.nameDocument!() } : {}),
    ...(props.watchFile ? { watchFile: props.watchFile } : {}),
    run: async (text) => declaredOf<PdfDoc>(live.current.fileName, text, text.trim() ? await runInWorker({ path: live.current.fileName, source: text, inputs: {} }) : null),
    view: (d) => d.doc ?? { pages: [] },
    writeBack: (text, before, after) => writeBackDocument("pdf", text, before, after, stem(live.current.fileName), language),
    same: (a, b) => sameDocument("pdf", a, b),
    shown: () => shown.current,
    show: (doc, _declared, why) => {
      if (why === "outside") (past.current = []), (future.current = []);
      void build(doc);
    },
  });
  useCodeWatch(code.session, codeOpened);

  const write = useCallback(async (next: PdfDoc) => {
    if (code.refusal(next)) return false;
    shown.current = next;
    setCodeDoc(next);
    code.edited(next);
    await code.settled();
    await build(next);
    return true;
  }, [code, build]);
  const editCode = useCallback(async (next: PdfDoc) => {
    const before = shown.current;
    if (!(await write(next))) return false;
    if (before) past.current.push(before);
    future.current = [];
    setTick((n) => n + 1);
    return true;
  }, [write]);
  const stepCode = useCallback(async (from: MutableRefObject<PdfDoc[]>, to: MutableRefObject<PdfDoc[]>) => {
    const target = from.current.pop();
    const now = shown.current;
    if (!target || !now) return;
    if (await write(target)) to.current.push(now);
    else from.current.push(target);
    setTick((n) => n + 1);
  }, [write]);
  const markIndex = useMemo(() => {
    const m = new Map<string, { page: number; index: number }>();
    for (const [key, id] of Object.entries(built?.annotations ?? {})) {
      const [page, index] = key.split(":").map(Number) as [number, number];
      m.set(id, { page, index });
    }
    return m;
  }, [built]);

  useEffect(() => {
    if (!isCode) {
      void open();
      return;
    }
    code.open().then((doc) => {
      setCodeOpened(true);
      return build(doc);
    }, failed);
    // A pane opens its document once (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.url]);

  return {
    pdf,
    status,
    problem,
    wrongPassword,
    unlock: (password) => open(password),
    isCode,
    session: session.current,
    apply,
    undo: async () => {
      if (isCode) await stepCode(past, future);
      else if (session.current?.undo()) await persist();
    },
    redo: async () => {
      if (isCode) await stepCode(future, past);
      else if (session.current?.redo()) await persist();
    },
    codeDoc,
    editCode,
    blocked: code.blocked,
    read,
    canUndo: isCode ? past.current.length > 0 : !!session.current?.canUndo,
    canRedo: isCode ? future.current.length > 0 : !!session.current?.canRedo,
    saving: saving > 0,
    markOf: (id) => markIndex.get(id) ?? null,
    dismissBlocked: code.dismissBlocked,
    saveCode: () => code.save(),
    untitled: isCode && code.file === null,
  };
}

export { Pdf };
