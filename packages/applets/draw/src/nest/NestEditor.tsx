"use client";
/**
 * THE SHEET-NESTING WORKSPACE — the laser's design surface, mounted through {@link EditorSurfaceProps}.
 *
 * A nest is a QUESTION (these outlines, this stock, this beam) and the layout is its ANSWER. So the
 * document holds only the question, and the answer is recomputed here on every edit — see
 * `../doc.ts` for why storing it would be a file that cuts parts the wrong size and looks right on
 * screen. Every control on this surface is an input to that one call.
 *
 * ## The one asynchronous thing, and why it is not a worker
 *
 * `nest()` rasterizes and scans, so on a 1220 mm sheet at a fine resolution it takes long enough to
 * notice. It runs on a short timer after an edit rather than in the render pass, which keeps typing in
 * a number field smooth and collapses a burst of keystrokes into one solve. It is deliberately NOT in a
 * Web Worker: the engine is a pure function of the document, a worker would add a serialization
 * boundary and a second lifecycle to get wrong, and the resolution control is right there for anyone
 * who wants the answer faster. If that stops being true the move is a worker around the SAME function,
 * with nothing else changing.
 *
 * ## What a failure looks like here
 *
 * Three things can go wrong and all three are shown, never swallowed: the code does not run or does not
 * declare a nest (the editor refuses to open rather than showing an empty sheet you could edit and write
 * over the original), the parameters make no sense to the nester (a margin that leaves no sheet), and
 * an export could not be written. An empty `.nest.tsx` is not a failure: it opens as the empty document,
 * and its first edit writes the whole nest.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DropMenuItem } from "@commandagi/ui";
import { Icons } from "@commandagi/ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { CodeSourceBanners, FocusFrame, LoadingScreen } from "@commandagi/appkit-ui";
import { Banner, StatusBar } from "@commandagi/appkit-ui/studio/creative";
import type { OpGraph } from "@commandagi/document/graph";
import { runInWorker } from "@commandagi/document/code";
import { codeSession } from "@commandagi/document/code/session";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import { declaredNest, nestDocOf, nestGraph, nestMeaning, writeBackNest } from "./code-source.js";
import type { PanelControl } from "@commandagi/appkit-ui/regions/panelActions";
import {
  emptyNestDoc,
  planEngrave,
  runNest,
  uniquePartId,
  type NestDoc,
  type NestDocEngrave,
  type NestDocPart,
} from "@commandagi/fab/nest/doc";
import type { NestResult } from "@commandagi/fab/nest/nest";
import { cutLengthMm, placedOnSheet, sheetGcode, sheetSvg } from "@commandagi/fab/nest/emit";
import { grayOfImageFile } from "@commandagi/fab/nest/image";
import { ditherTone, rasterSection, type GrayImage } from "@commandagi/fab/nest/raster";
import { SheetCanvas, type EngraveShown } from "./SheetCanvas.js";
import { PartsPanel } from "./PartsPanel.js";
import { SetupPanel } from "./SetupPanel.js";
import { EngravePanel, type EngraveState } from "./EngravePanel.js";
import { ImportSheet, type ImportedParts } from "./ImportSheet.js";
import { useTranslations } from "./messages.js";

/** How long an edit sits before the nester runs. Long enough to swallow a keystroke burst, short
 *  enough that a slider still feels attached to the drawing. */
const SOLVE_DEBOUNCE_MS = 120;

type LoadState =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; doc: NestDoc };

/** A nest whose source of truth is code, in TSX, JSX, Python or Rust. */
const CODE_NEST = /\.nest\.(tsx|jsx|py|rs)$/i;
/** How long an edit settles before it is written into its code (a number field sends a change per keystroke). */
const CODE_SETTLE_MS = 300;

/** `foo.nest.tsx` → `foo` — the stem every export name is built from. */
function stemOf(fileName: string): string {
  return fileName.replace(CODE_NEST, "") || fileName;
}

/** The image files an engrave can name: what 2d-core's portable decoders read. */
const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

/** An image read for an engrave, or why it could not be. */
type EngraveSource = { image: GrayImage } | { error: string };

/**
 * What an engrave burns, as a picture for the sheet: the theme's ink where the beam burns, as strong as it burns
 * (a dot is all or nothing; a ramp is its darkness), and the stock showing through where it does not.
 */
function previewUrl(plan: ReturnType<typeof planEngrave>): string | undefined {
  if (typeof document === "undefined") return undefined;
  const { image, params } = plan;
  const tone = ditherTone(image.gray, image.widthPx, image.heightPx, params.dither ?? "none");
  const canvas = document.createElement("canvas");
  canvas.width = image.widthPx;
  canvas.height = image.heightPx;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  // The page's own text colour, resolved (a theme token may be bare HSL numbers, which a canvas cannot read).
  ctx.fillStyle = getComputedStyle(document.body).color || "#000";
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  const data = ctx.createImageData(image.widthPx, image.heightPx);
  for (let i = 0; i < tone.length; i++) {
    data.data[i * 4] = r!;
    data.data[i * 4 + 1] = g!;
    data.data[i * 4 + 2] = b!;
    data.data[i * 4 + 3] = tone[i]! >= (params.blankThreshold ?? 255) ? 0 : 255 - tone[i]!;
  }
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL("image/png");
}

/**
 * Whether a result was solved from the document as it is now. Between an edit and the nester's next answer the
 * last result is still on screen; one that places a part the document no longer has is another document's answer:
 * it is neither drawn nor exported, and the editor says so by waiting for the solve.
 */
function solvedFor(doc: NestDoc, result: NestResult): boolean {
  const ids = new Set(doc.parts.map((p) => p.id));
  return result.placements.every((p) => ids.has(p.partId));
}

export default function NestEditor({
  fileId,
  url,
  fileName,
  canEdit: canEditProp,
  onRename,
  onExport,
  onExportFile,
  listFiles,
  readFileById,
  readSibling,
  listFolder,
  writeSibling,
  watchFile,
  onOpenPart,
  onClose,
  onReady,
}: EditorSurfaceProps) {
  const t = useTranslations("editors.nest.nestEditor");
  const kind = t("kind");

  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [sheetIndex, setSheetIndex] = useState(0);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<NestResult | null>(null);
  const [solveError, setSolveError] = useState<string | null>(null);
  const [solving, setSolving] = useState(false);
  const [rightTab, setRightTab] = useState<"setup" | "parts" | "engrave">("setup");
  const [selectedEngraveId, setSelectedEngraveId] = useState<string | null>(null);
  // Each engrave's image, read once by its src; a src that changes is read again.
  const [sources, setSources] = useState<Record<string, EngraveSource>>({});
  const [folderImages, setFolderImages] = useState<string[] | null>(null);
  const readySignalled = useRef(false);

  const doc = state.phase === "ready" ? state.doc : null;
  const docRef = useRef<NestDoc | null>(null);
  docRef.current = doc;

  // A NEST IS CODE (`<name>.nest.tsx`, docs/formats.md § code as the source of truth): the file runs in the sandbox,
  // the nest document's reader reads what it declares (`./code-source.ts`), and each edit is written back into the
  // file once it settles. A change to the file from elsewhere is read and nested the same way.
  const codeFile = CODE_NEST.test(fileName);
  const codeStem = fileName.replace(CODE_NEST, "") || "Nest";
  // The file's name now (a first save and a rename change it): the session reads and writes there, and stays.
  const named = useRef({ fileName, codeStem });
  named.current = { fileName, codeStem };
  const canEdit = canEditProp && (!codeFile || !!writeSibling);
  const codeShown = useRef<NestDoc | null>(null);
  const [codeBlocked, setCodeBlocked] = useState<string | null>(null);
  const [codeProblem, setCodeProblem] = useState<string | null>(null);
  const session = useMemo(() => {
    if (!codeFile) return null;
    const decoder = new TextDecoder();
    const show = (g: OpGraph) => {
      const next = nestDocOf(g);
      codeShown.current = next;
      setState({ phase: "ready", doc: next });
    };
    const s = codeSession({
      read: async () => {
        const raw = await readSibling(named.current.fileName);
        return raw ? decoder.decode(raw) : null;
      },
      // Edits are taken only when the file can be written (`canEdit`).
      write: (text) => writeSibling!(named.current.fileName, text, "text/plain"),
      run: async (text) =>
        text.trim()
          ? declaredNest((await runInWorker({ path: named.current.fileName, source: text, inputs: {} })).graph).graph
          : nestGraph(emptyNestDoc()),
      writeBack: (text, before, after) =>
        writeBackNest(text, before, after, named.current.codeStem, { language: sourceLanguage(named.current.fileName) ?? "tsx" }),
      // A nest's ids are the code's own (parts by their id).
      adopt: (evaluated) => evaluated,
      same: (a, b) => nestMeaning(a) === nestMeaning(b),
      shown: () => nestGraph(docRef.current ?? emptyNestDoc()),
      onDiffer: (g) => show(g),
      onOutside: (g) => {
        show(g);
        setCodeBlocked(null);
      },
      // The panels admit an edit before they show it (`edit` below); one refused only when it is written (a write that
      // was queued behind a change from elsewhere) is taken back here, with the reason.
      onRefused: (reason, _edited, declared) => {
        setCodeBlocked(reason);
        if (declared) show(declared);
      },
      onProblem: setCodeProblem,
      ...(watchFile ? { watchFile } : {}),
    });
    return s;
    // The session lives as long as the document is open here, whatever its file is named.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeFile]);

  // ─── Load ───────────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    let live = true;
    setState({ phase: "loading" });
    if (session) {
      // Read through the sibling door, so the first write-back replaces the version read here.
      session
        .open()
        .then((g) => {
          if (!live) return;
          const opened = nestDocOf(g);
          codeShown.current = opened;
          setState({ phase: "ready", doc: opened });
        })
        .catch((err: unknown) => {
          if (live) setState({ phase: "error", message: err instanceof Error ? err.message : String(err) });
        });
      return () => {
        live = false;
      };
    }
    setState({ phase: "error", message: t("notCode", { name: fileName }) });
    return () => {
      live = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, t, session]);

  // Each edit is written into the code once it settles; the file's own run of it is not written again.
  useEffect(() => {
    if (!session || !doc || doc === codeShown.current) return;
    const timer = setTimeout(() => {
      session.write(nestGraph(doc));
      void session.settled().then(() => setDirty(false));
    }, CODE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [doc, session]);
  // Watched in the error state too: a fix to the code from elsewhere opens it.
  useEffect(() => (session && state.phase !== "loading" ? session.watch() : undefined), [session, state.phase === "loading"]);

  useEffect(() => {
    if (state.phase === "loading" || readySignalled.current) return;
    readySignalled.current = true;
    onReady?.();
  }, [state.phase, onReady]);

  // ─── Solve ──────────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!doc) return;
    setSolving(true);
    const timer = setTimeout(() => {
      try {
        setResult(runNest(doc));
        setSolveError(null);
      } catch (err) {
        // The nester throws on inputs that cannot mean anything — a margin wider than the sheet, a
        // resolution of zero. The LAST GOOD RESULT is deliberately left on screen behind the message,
        // because clearing the drawing on a half-typed number is how a person loses their place.
        setSolveError(err instanceof Error ? err.message : String(err));
      } finally {
        setSolving(false);
      }
    }, SOLVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [doc]);

  // ─── Engraves ───────────────────────────────────────────────────────────────────────────────────
  const engraveSrcs = (doc?.engraves ?? []).map((e) => e.src).join("\n");
  const readSource = useCallback(
    async (src: string): Promise<EngraveSource> => {
      try {
        const raw = await readSibling(src);
        if (!raw) return { error: t("engraveMissing", { src }) };
        return { image: grayOfImageFile(new Uint8Array(raw), src) };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },
    [readSibling, t],
  );
  useEffect(() => {
    let live = true;
    for (const src of new Set(engraveSrcs ? engraveSrcs.split("\n") : [])) {
      if (sources[src]) continue;
      void readSource(src).then((s) => live && setSources((all) => ({ ...all, [src]: s })));
    }
    return () => {
      live = false;
    };
    // `sources` is what this fills: reading again when it changes would read each image twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engraveSrcs, readSource]);
  useEffect(() => {
    if (rightTab !== "engrave" || !listFolder) return;
    let live = true;
    listFolder(".")
      .then((names) => live && setFolderImages(names ? names.filter((n) => IMAGE_FILE.test(n)).sort() : null))
      .catch(() => live && setFolderImages(null));
    return () => {
      live = false;
    };
  }, [rightTab, listFolder]);

  const engraveStates = useMemo(() => {
    const states: Record<string, EngraveState> = {};
    const shown: EngraveShown[] = [];
    for (const e of doc?.engraves ?? []) {
      const source = sources[e.src];
      if (!source) states[e.id] = { phase: "reading" };
      else if ("error" in source) states[e.id] = { phase: "failed", message: source.error };
      else {
        try {
          const plan = planEngrave(doc!, e, source.image);
          const gcode = rasterSection(plan.image, plan.params, `engrave ${e.id} (${e.src})`);
          states[e.id] = { phase: "planned", plan, gcode, sourceSize: [source.image.widthPx, source.image.heightPx] };
          shown.push({ engrave: e, preview: previewUrl(plan) });
          continue;
        } catch (err) {
          states[e.id] = { phase: "failed", message: err instanceof Error ? err.message : String(err) };
        }
      }
      shown.push({ engrave: e });
    }
    return { states, shown };
  }, [doc, sources]);
  const engraveImages = useMemo(
    () => new Map(Object.entries(sources).flatMap(([src, s]) => ("image" in s ? [[src, s.image] as const] : []))),
    [sources],
  );

  // The last answer, only while it is this document's: between an edit and the nester's next answer a result that
  // places a part the document no longer has is another document's, and nothing may draw or export it.
  const fresh = doc && result && solvedFor(doc, result) ? result : null;
  const sheets = Math.max(1, fresh?.sheets ?? 1);
  const activeSheet = Math.min(sheetIndex, sheets - 1);
  const placed = useMemo(
    () => (doc && fresh ? placedOnSheet(doc, fresh, activeSheet) : []),
    [doc, fresh, activeSheet],
  );

  // ─── Edits ──────────────────────────────────────────────────────────────────────────────────────
  /**
   * Take an edit of the document. A nest in code admits it BEFORE it is shown: an edit the file cannot hold
   * (`session.refusal` — a value the element computes, an attribute no signature names) is refused here with its
   * reason, so the sheet never draws a layout the file cannot say and the rail keeps the code's own value
   * (`docs/formats.md` § machine jobs).
   */
  const edit = useCallback(
    (make: (d: NestDoc) => NestDoc): boolean => {
      const now = docRef.current;
      if (!now) return false;
      const next = make(now);
      const reason = session?.refusal(nestGraph(next));
      if (reason) {
        setCodeBlocked(reason);
        return false;
      }
      setState({ phase: "ready", doc: next });
      setDirty(true);
      setSaveState("idle");
      return true;
    },
    [session],
  );

  const patchDoc = useCallback((patch: Partial<NestDoc>) => void edit((d) => ({ ...d, ...patch })), [edit]);

  const changePart = useCallback(
    (partId: string, patch: Partial<NestDocPart>) =>
      void edit((d) => ({ ...d, parts: d.parts.map((p) => (p.id === partId ? { ...p, ...patch } : p)) })),
    [edit],
  );

  const removePart = useCallback(
    (partId: string) => {
      if (edit((d) => ({ ...d, parts: d.parts.filter((p) => p.id !== partId) })))
        setSelectedPartId((id) => (id === partId ? null : id));
    },
    [edit],
  );

  const changeEngrave = useCallback(
    (id: string, patch: Partial<NestDocEngrave>) =>
      void edit((d) => ({ ...d, engraves: (d.engraves ?? []).map((e) => (e.id === id ? { ...e, ...patch } : e)) })),
    [edit],
  );

  const removeEngrave = useCallback(
    (id: string) => {
      if (edit((d) => ({ ...d, engraves: (d.engraves ?? []).filter((e) => e.id !== id) })))
        setSelectedEngraveId((x) => (x === id ? null : x));
    },
    [edit],
  );

  const addEngrave = useCallback(
    async (src: string) => {
      const source = sources[src] ?? (await readSource(src));
      setSources((all) => ({ ...all, [src]: source }));
      if ("error" in source) {
        setNotice(source.error);
        return;
      }
      const d = docRef.current;
      if (!d) return;
      // One namespace for the nest's nodes: an engrave's id is unique among the parts and the engraves.
      const taken = new Set([...d.parts.map((p) => p.id), ...(d.engraves ?? []).map((e) => e.id)]);
      const base = uniquePartId({ ...d, parts: [] }, src.replace(IMAGE_FILE, "")) || "engrave";
      let id = base;
      for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
      // Placed in the lower-left of the usable sheet, a third of its width, in the image's own proportions.
      const m = d.sheet.marginMm;
      const widthMm = Math.max(1, Math.round((d.sheet.widthMm - 2 * m) / 3));
      const heightMm = Math.round(((widthMm * source.image.heightPx) / source.image.widthPx) * 10) / 10;
      const engrave: NestDocEngrave = { id, src, xMm: m, yMm: m, widthMm, heightMm, dpi: 254, dither: "none" };
      if (edit((now) => ({ ...now, engraves: [...(now.engraves ?? []), engrave] }))) setSelectedEngraveId(id);
    },
    [sources, readSource, edit],
  );

  const addImported = useCallback(
    (imported: ImportedParts) => {
      const stem = stemOf(imported.file);
      if (
        !edit((d) => {
          let next = d;
          for (const [i, part] of imported.parts.entries()) {
            const id = uniquePartId(next, imported.parts.length > 1 ? `${stem}-${i + 1}` : stem);
            next = {
              ...next,
              parts: [
                ...next.parts,
                {
                  id,
                  label: id,
                  outline: part.outline,
                  ...(part.holes.length ? { holes: part.holes } : {}),
                  quantity: 1,
                  source: {
                    file: imported.file,
                    // Carried onto the PART, not just reported once in the dialog: "this shape's size was
                    // assumed" is a fact about the part, and it has to still be visible in the rail an
                    // hour later when the layout looks fine and the size is wrong.
                    ...(imported.assumedUnit === "px96" ? { assumedUnit: "px96" as const } : {}),
                  },
                },
              ],
            };
          }
          return next;
        })
      )
        return;
      const skipped = imported.skipped.reduce((n, s) => n + s.count, 0);
      setNotice(
        t("imported", {
          count: imported.parts.length,
          file: imported.file,
          skipped,
        }),
      );
    },
    [t, edit],
  );

  // ─── Save + export ──────────────────────────────────────────────────────────────────────────────
  const save = useCallback(async () => {
    if (!doc) return;
    setSaveState("saving");
    try {
      // A nest is written as each edit is made: saving waits for those writes.
      if (session) await session.settled();
      setDirty(false);
      setSaveState("saved");
    } catch (err) {
      setSaveState("idle");
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }, [doc, session]);

  const writeExport = useCallback(
    async (data: string, name: string, contentType: string) => {
      try {
        // `onExportFile` resolves to the file it created, so the confirmation can NAME it — which is the
        // difference between "exported" and "exported, and here is where it went". Hosts that mount this
        // outside a Drive-backed surface provide only `onExport`, and then the confirmation says less.
        if (onExportFile) {
          const file = await onExportFile(data, name, contentType);
          setNotice(file ? t("exportedTo", { name: file.name }) : t("exportFailed"));
          return;
        }
        await onExport(data, name, contentType);
        setNotice(t("exported"));
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
      }
    },
    [onExport, onExportFile, t],
  );

  const exportGcode = useCallback(() => {
    if (!doc || !fresh) return;
    let gcode: string;
    try {
      // An engrave whose image was not read, or whose stock is refused, refuses the program: it says why here.
      gcode = sheetGcode(doc, fresh, activeSheet, fileName, engraveImages);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
      return;
    }
    void writeExport(gcode, `${stemOf(fileName)}-sheet-${activeSheet + 1}.gcode`, "text/plain");
  }, [doc, fresh, activeSheet, fileName, writeExport, engraveImages]);

  const exportSvg = useCallback(() => {
    if (!doc || !fresh) return;
    void writeExport(
      sheetSvg(doc, fresh, activeSheet),
      `${stemOf(fileName)}-sheet-${activeSheet + 1}.svg`,
      "image/svg+xml",
    );
  }, [doc, fresh, activeSheet, fileName, writeExport]);

  // ─── Chrome ─────────────────────────────────────────────────────────────────────────────────────
  const headerActions: PanelControl[] = useMemo(
    () =>
      canEdit
        ? [
            {
              id: "import",
              label: t("import"),
              hint: t("importHint"),
              icon: <Icons.Plus className="h-4 w-4" />,
              emphasis: "primary",
              onSelect: () => setImporting(true),
            },
          ]
        : [],
    [canEdit, t],
  );

  const menu: DropMenuItem[] = useMemo(() => {
    const hasLayout = !!fresh && (fresh.placements.length > 0 || (doc?.engraves?.length ?? 0) > 0);
    return [
      {
        label: t("exportGcode"),
        icon: <Icons.Wrench className="h-4 w-4" />,
        disabled: !hasLayout,
        onSelect: exportGcode,
      },
      {
        label: t("exportSvg"),
        icon: <Icons.Image className="h-4 w-4" />,
        disabled: !hasLayout,
        onSelect: exportSvg,
      },
    ];
  }, [fresh, doc, exportGcode, exportSvg, t]);

  // The foot: the sheet navigator, what the layout uses and cuts, and whether it is being nested now.
  const status = doc ? (
    <StatusBar
      navigator={{ index: activeSheet + 1, count: sheets, onChange: (i) => setSheetIndex(i - 1), label: t("sheet") }}
      hints={[]}
      facts={[
        ...(solving ? [t("solving")] : []),
        t("utilization", { fraction: fresh?.utilization[activeSheet] ?? 0 }),
        t("cutLength", { mm: fresh ? cutLengthMm(doc, fresh, activeSheet) : 0 }),
        `${doc.sheet.widthMm} × ${doc.sheet.heightMm} mm`,
      ]}
    />
  ) : null;

  if (state.phase === "loading") return <LoadingScreen label={t("loading")} />;

  if (state.phase === "error") {
    return (
      <FocusFrame fileName={fileName} kind={kind} onExit={onClose}>
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <Icons.Alert className="text-bad h-8 w-8" />
          <p className="text-text text-[15px] font-medium">{t("loadFailedTitle")}</p>
          <p className="text-muted max-w-[42ch] text-[13px] leading-5">{state.message}</p>
          <p className="text-muted max-w-[42ch] text-[13px] leading-5">{t("loadFailedDetail")}</p>
        </div>
      </FocusFrame>
    );
  }

  const unplacedTotal = (fresh?.unplaced ?? []).reduce((n, u) => n + u.quantity, 0);

  return (
    <>
      <FocusFrame
        fileName={fileName}
        kind={kind}
        onExit={onClose}
        onRename={canEdit ? onRename : undefined}
        onSave={canEdit ? () => void save() : undefined}
        saveState={dirty ? saveState : "saved"}
        canSave={canEdit && dirty}
        headerActions={headerActions}
        status={status}
        rightTabs={[
          { id: "setup", label: t("setup"), icon: "sliders" },
          { id: "parts", label: t("partsRail"), icon: "layers", dot: unplacedTotal > 0 && rightTab !== "parts" },
          { id: "engrave", label: t("engraveRail"), icon: "image" },
        ]}
        rightActiveTab={rightTab}
        onRightTabChange={(id) => setRightTab(id as "setup" | "parts" | "engrave")}
        right={
          rightTab === "engrave" ? (
            <EngravePanel
              doc={state.doc}
              canEdit={canEdit}
              states={engraveStates.states}
              images={listFolder ? folderImages : null}
              selectedId={selectedEngraveId}
              onSelect={setSelectedEngraveId}
              onAdd={(src) => void addEngrave(src)}
              onChange={changeEngrave}
              onRemove={removeEngrave}
            />
          ) : rightTab === "parts" ? (
            <PartsPanel
              doc={state.doc}
              result={fresh}
              canEdit={canEdit}
              selectedPartId={selectedPartId}
              onSelectPart={setSelectedPartId}
              onChangePart={changePart}
              onRemovePart={removePart}
            />
          ) : (
            <SetupPanel doc={state.doc} canEdit={canEdit} onChange={patchDoc} />
          )
        }
        menu={menu}
      >
        <div className="flex h-full min-h-0 flex-col">
          {codeFile && (
            <CodeSourceBanners
              file={fileName}
              problem={codeProblem}
              blocked={codeBlocked}
              {...(onOpenPart ? { onOpen: () => onOpenPart(fileId, "code") } : {})}
              onDismissProblem={() => setCodeProblem(null)}
              onDismissBlocked={() => setCodeBlocked(null)}
            />
          )}
          {solveError && (
            <div className="border-line bg-bad-soft/40 text-bad shrink-0 border-b px-3 py-2 text-[13px]">
              {solveError}
            </div>
          )}
          {unplacedTotal > 0 && (
            <Banner icon={<Icons.Alert className="text-warn h-4 w-4" />} action={rightTab === "parts" ? undefined : { label: t("showParts"), run: () => setRightTab("parts") }}>
              <span className="text-warn">{t("unplacedBanner", { count: unplacedTotal })}</span>
            </Banner>
          )}
          {notice && (
            <div className="border-line bg-panel-2 text-text-soft flex shrink-0 items-center gap-2 border-b px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1">{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-muted hover:text-text shrink-0"
                aria-label={t("dismiss")}
              >
                <Icons.X className="h-4 w-4" />
              </button>
            </div>
          )}
          {state.doc.parts.length === 0 && !(state.doc.engraves ?? []).length ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <Icons.Crosshair className="text-muted h-10 w-10" />
              <p className="text-text text-[15px] font-medium">{t("emptyTitle")}</p>
              <p className="text-muted max-w-[40ch] text-[13px] leading-5">{t("emptyDetail")}</p>
            </div>
          ) : (
            <div className="min-h-0 flex-1">
              <SheetCanvas
                doc={state.doc}
                placed={placed}
                engraves={engraveStates.shown}
                highlightPartId={selectedPartId}
                onSelectPart={setSelectedPartId}
                highlightEngraveId={selectedEngraveId}
                onSelectEngrave={(id) => {
                  setSelectedEngraveId(id);
                  setRightTab("engrave");
                }}
              />
            </div>
          )}
        </div>
      </FocusFrame>

      <ImportSheet
        open={importing}
        onClose={() => setImporting(false)}
        listFiles={listFiles}
        readFileById={readFileById}
        onImported={addImported}
      />
    </>
  );
}
