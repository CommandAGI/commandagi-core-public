"use client";
/**
 * THE 3D APP'S SLICING MODE — a slicing setup in code, `<name>.slice.tsx` (this mesh, this profile, these numbers) on
 * the machine's build plate
 * (docs/wave-g.md, owner decision 2: there is no separate fabrication editor).
 *
 * The mesh stands on the plate in the centre; the program sliced from it is drawn over it and previewed layer by
 * layer on the digital twin (`../twin/TwinView`), simulated at its commanded feeds, sent to a unit that runs
 * programs, and followed live from that unit's streams — the line it is on, nozzle and bed temperatures, progress
 * and alarms annotated beside the machine.
 *
 * ## Slicing is EXPLICIT
 *
 * It uploads the mesh to the slicer service (PrusaSlicer, `/fab/slice` on the platform), so the Slice control is
 * a deliberate act, and the workspace tracks whether the parameters have MOVED since the toolpath on screen was
 * produced — shown as a plain sentence. Without the service (signed out, or not configured) nothing is sliced
 * here, and it says so; a program already in the files can still be shown, previewed and run ("Show a G-code
 * file"), labelled as not sliced from these numbers.
 *
 * ## The printer
 *
 * A setup names its printer by its device definition (`<slice device>`): the definition's `process.print` (build
 * volume, nozzle, slicer bundles) is read here and sent with the mesh, and an answer for another printer is refused.
 * A setup with no device is sliced for the definition its unit (`<machine unit>`) places, read from the unit's world;
 * a setup with neither, for the slicer's default printer, and the answer says which.
 *
 * ## What a failure looks like here
 *
 * Everything that can go wrong is named, and none of it is swallowed: the file is not a slicing setup in code or does
 * not run (the editor REFUSES to open), the parameters are wrong (per field, locally and again from the service), the
 * mesh could not be read, the slicer is not reachable or failed, the export could not be written.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DropMenuItem } from "@commandagi/ui";
import { Icons } from "@commandagi/ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { CodeSourceBanners, FocusFrame, LoadingScreen } from "@commandagi/appkit-ui";
import { useCodeSession, useCodeWatch } from "@commandagi/appkit-ui/codeSession";
import { runInWorker } from "@commandagi/document/code";
import type { Declared } from "@commandagi/document/code/documents";
import type { PanelControl } from "@commandagi/appkit-ui/regions/panelActions";
import {
  emptySliceDoc,
  parseSliceDoc,
  stemOf,
  type SliceDoc,
  type SliceDocRef,
} from "@commandagi/fab/slice/doc";
import { filamentIdForProfile } from "@commandagi/fab/slice/estimate";
import { parseGcode, type ParsedGcode } from "@commandagi/fab/slice/gcode";
import {
  slicePrinterOf,
  sliceProblemsFrom,
  sliceRequestPath,
  validateSliceParams,
  type SliceParams,
  type SlicePrinter,
  type SliceProblem,
} from "@commandagi/fab/slice/slice-params";
import { readDefinition, refFrom, unitDefinitionRef } from "../../ui/model/search-path";
import { DesignPanel } from "./DesignPanel";
import { ParamsPanel } from "./ParamsPanel";
import { PickFileSheet, type PickRole } from "./PickFileSheet";
import { CODE_SLICE, fabCode } from "../code";
import { TwinView, type TwinWorkpiece } from "../twin/TwinView";
import type { TwinService, TwinTarget } from "../twin/service";
import { useTranslations } from "./messages";

type LoadState =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; doc: SliceDoc };

/** The toolpath currently on screen, and the exact inputs that produced it. */
interface Sliced {
  gcode: string;
  parsed: ParsedGcode;
  /** A snapshot of what was sent ("" for a program from the files: it answers no question of this setup). */
  from: string;
  file: { id: string; name: string } | null;
  fromFile: boolean;
}

/** The identity of a slice request: everything the slicer is given. */
function requestKey(doc: SliceDoc): string {
  return JSON.stringify([doc.source?.fileId ?? null, doc.profile, doc.params, doc.device ?? null, doc.device ? null : (doc.machine?.unit ?? null)]);
}

/**
 * The printer a setup slices for, as the command line's `sliceJob` reads it: its `<slice device>`, else the definition
 * its `<machine unit>` places. A device and a unit of another device name two printers, and are refused. `unit` is
 * set when the printer is the unit's.
 */
async function printerOfSetup(
  { device, unit }: { device: string | null; unit: string | null },
  readSibling: (name: string) => Promise<ArrayBuffer | null>,
  twoPrinters: (v: { device: string; unit: string; placed: string }) => string,
): Promise<{ ref: string; unit?: string; printer: SlicePrinter }> {
  const placed = unit ? await unitDefinitionRef(unit, readSibling, runInWorker).catch((e: unknown) => (device ? null : Promise.reject(e))) : null;
  if (device && placed && refFrom("_", device) !== placed)
    throw new Error(twoPrinters({ device, unit: unit!, placed }));
  const ref = device ?? placed!;
  return { ref, ...(device ? {} : { unit: unit! }), printer: slicePrinterOf(await readDefinition(ref, readSibling, runInWorker), ref) };
}

/** A binary or ASCII STL's triangles, as positions (mm). Null when it is neither. */
async function stlTriangles(bytes: ArrayBuffer): Promise<Float32Array | null> {
  try {
    const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
    const geom = new STLLoader().parse(bytes);
    const pos = geom.getAttribute("position");
    return pos ? new Float32Array(pos.array as ArrayLike<number>) : null;
  } catch {
    return null;
  }
}

/** Extra props the workbench hands this mode (react/host.jsx): the twin's door. */
type SliceProps = EditorSurfaceProps & {
  twin?: TwinService;
  /** The pane's starting view (a dashboard pane's `view`): `unit` and `channel` the twin follows until the
   *  document names its own machine. */
  view?: { unit?: string; channel?: string };
};

export default function SliceEditor({
  url,
  fileName,
  canEdit: canEditFile,
  onRename,
  onExport,
  onExportFile,
  readFileById,
  listFiles,
  onClose,
  onReady,
  fileId,
  readSibling,
  writeSibling,
  pickFile: pickPath,
  watchFile,
  onOpenPart,
  twin,
  view,
}: SliceProps) {
  const t = useTranslations("editors.slice.sliceEditor");
  const kind = t("kind");

  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [sliced, setSliced] = useState<Sliced | null>(null);
  const [slicing, setSlicing] = useState(false);
  const [serverProblems, setServerProblems] = useState<SliceProblem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [picking, setPicking] = useState<PickRole | null>(null);
  const [mesh, setMesh] = useState<Float32Array | null>(null);
  const readySignalled = useRef(false);

  const doc = state.phase === "ready" ? state.doc : null;
  /** The setup shown now (an edit is computed from it, and a code file is asked about it first). */
  const docRef = useRef<SliceDoc | null>(null);
  docRef.current = doc;

  // ─── The setup is code (`<name>.slice.tsx`): the one session loop opens, refuses, writes, runs again, watches ─────
  const codeFile = CODE_SLICE.test(fileName);
  // A setup is edited by writing its file: with no door to write it, it is read only.
  const canEdit = canEditFile && codeFile && !!writeSibling;
  const fab = useMemo(() => fabCode("slice", fileName, parseSliceDoc, emptySliceDoc, runInWorker), [fileName]);
  const code = useCodeSession<SliceDoc, Declared>({
    enabled: codeFile,
    fileName,
    read: async (name) => (await readSibling(name).catch(() => null)) ?? (await fetch(url).then((r) => r.text())),
    write: writeSibling,
    watchFile,
    run: fab.run,
    view: fab.view,
    writeBack: fab.writeBack,
    same: fab.same,
    shown: () => docRef.current,
    show: (next) => {
      docRef.current = next;
      setState({ phase: "ready", doc: next });
    },
  });
  const codeRef = useRef(code);
  codeRef.current = code;
  useCodeWatch(code.session, codeFile && state.phase === "ready");

  // ─── Load ───────────────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    let live = true;
    setState({ phase: "loading" });
    // A slicing setup is only code: any other file is not one (an empty `.slice.tsx` is a setup just made).
    const opened: Promise<SliceDoc> = codeFile ? codeRef.current.open() : Promise.reject(new Error(t("notASetup")));
    opened
      .then((parsed) => {
        if (live) setState({ phase: "ready", doc: parsed });
      })
      .catch((err: unknown) => {
        if (live) setState({ phase: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, t, codeFile]);

  useEffect(() => {
    if (state.phase === "loading" || readySignalled.current) return;
    readySignalled.current = true;
    onReady?.();
  }, [state.phase, onReady]);

  // The mesh stands on the plate: read it when it is chosen.
  const meshId = doc?.source?.fileId ?? null;
  useEffect(() => {
    let live = true;
    setMesh(null);
    if (!meshId || !readFileById) return;
    void readFileById(meshId).then(async (bytes) => {
      const tri = bytes ? await stlTriangles(bytes) : null;
      if (live) setMesh(tri);
    });
    return () => {
      live = false;
    };
  }, [meshId, readFileById]);

  // The printer the setup names (its device, else its unit's), read from its definition: shown beside the setup, and
  // what a slice is made for.
  const deviceRef = doc?.device ?? null;
  const unitRef = doc?.machine?.unit ?? null;
  const [printer, setPrinter] = useState<{ ref: string; unit?: string; printer?: SlicePrinter; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    setPrinter(deviceRef ? { ref: deviceRef } : unitRef ? { ref: unitRef, unit: unitRef } : null);
    if (!deviceRef && !unitRef) return;
    printerOfSetup({ device: deviceRef, unit: unitRef }, readSibling, (v) => t("twoPrinters", v)).then(
      (p) => live && setPrinter(p),
      (e: unknown) => live && setPrinter({ ref: deviceRef ?? unitRef ?? "", ...(deviceRef ? {} : { unit: unitRef! }), error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [deviceRef, unitRef, readSibling, t]);

  // ─── Edits ──────────────────────────────────────────────────────────────────────────────────────
  /** Take an edit. The code is asked first: an edit it cannot say is never taken, and a taken one is written into the
   *  file. */
  const patch = useCallback(
    (update: (d: SliceDoc) => SliceDoc) => {
      const current = docRef.current;
      if (!current) return;
      const next = update(current);
      if (codeRef.current.refusal(next)) return;
      docRef.current = next;
      setState({ phase: "ready", doc: next });
      codeRef.current.edited(next);
    },
    [],
  );

  const changeParams = useCallback(
    (p: SliceParams) =>
      patch((d) => {
        const params = { ...d.params, ...p };
        // An explicit `undefined` means "back to the profile's value", and it has to LEAVE the object.
        for (const [k, v] of Object.entries(p)) if (v === undefined) delete params[k as keyof SliceParams];
        return { ...d, params };
      }),
    [patch],
  );

  const changeProfile = useCallback(
    (profile: string) =>
      patch((d) => ({
        ...d,
        profile,
        spool: { ...d.spool, materialId: filamentIdForProfile(profile) ?? d.spool.materialId },
      })),
    [patch],
  );

  const pickFile = useCallback(
    async (role: PickRole, ref: SliceDocRef) => {
      if (role === "program") {
        const bytes = readFileById ? await readFileById(ref.fileId) : null;
        if (!bytes) {
          setFailure(t("meshUnreadable", { name: ref.name }));
          return;
        }
        const gcode = new TextDecoder().decode(bytes);
        setSliced({ gcode, parsed: parseGcode(gcode), from: "", file: { id: ref.fileId, name: ref.name }, fromFile: true });
        setNotice(t("programFileLoaded", { name: ref.name }));
        return;
      }
      patch((d) => (role === "mesh" ? { ...d, source: ref } : { ...d, design: ref }));
    },
    [patch, readFileById, t],
  );

  // ─── Slice ──────────────────────────────────────────────────────────────────────────────────────
  const localProblems = useMemo(() => (doc ? validateSliceParams(doc.params) : []), [doc]);
  const problems = useMemo(() => [...localProblems, ...serverProblems], [localProblems, serverProblems]);

  const slice = useCallback(async () => {
    if (!doc) return;
    if (!doc.source) {
      setFailure(t("noMesh"));
      return;
    }
    if (!readFileById) return;
    setSlicing(true);
    setFailure(null);
    setServerProblems([]);
    try {
      const bytes = await readFileById(doc.source.fileId);
      if (!bytes) throw new Error(t("meshUnreadable", { name: doc.source.name }));
      // The printer named is the printer sliced for: one whose definition cannot be read is not replaced by the default.
      let asked: SlicePrinter | null = null;
      const named = doc.device ?? doc.machine?.unit;
      if (named) {
        try {
          asked = (await printerOfSetup({ device: doc.device ?? null, unit: doc.machine?.unit ?? null }, readSibling, (v) => t("twoPrinters", v))).printer ?? null;
        } catch (e) {
          throw new Error(t("printerUnreadable", { ref: named, reason: e instanceof Error ? e.message : String(e) }));
        }
      }
      const path = sliceRequestPath(doc.profile, doc.params, asked);
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "model/stl" },
        body: bytes,
      }).catch(() => null);
      const body = (res ? await res.json().catch(() => null) : null) as
        | { status: "ok"; gcode: string; lines: number; unvalidated?: boolean; machineProfile?: string; printer?: string }
        | { status: "unconfigured"; detail?: string }
        | { status: "failed"; reason: string }
        | { error?: string; problems?: unknown }
        | null;

      const fieldProblems = sliceProblemsFrom(body);
      if (fieldProblems) {
        setServerProblems(fieldProblems);
        setFailure(t("paramsRejected"));
        return;
      }
      if (body && "status" in body && body.status === "unconfigured") {
        // The host says why (no slicer installed here, not signed in): its own sentence after ours.
        setFailure(body.detail ? `${t("sliceUnconfigured")} ${body.detail}` : t("sliceUnconfigured"));
        return;
      }
      if (!res || !res.ok || !body || !("status" in body) || body.status !== "ok") {
        const detail =
          body && "status" in body && body.status === "failed"
            ? body.reason
            : ((body as { error?: string } | null)?.error ?? (res ? `HTTP ${res.status}` : t("sliceUnreachable")));
        setFailure(t("sliceFailed", { detail }));
        return;
      }
      // A slicer that took no printer (the platform's route) slices for its default: never shown as the one asked.
      if (asked && body.printer !== asked.name) {
        setFailure(t("wrongPrinter", { asked: asked.name, got: body.printer ?? body.machineProfile ?? "?" }));
        return;
      }
      setSliced({ gcode: body.gcode, parsed: parseGcode(body.gcode), from: requestKey(doc), file: null, fromFile: false });
      const forPrinter = body.printer ? ` ${t("forPrinter", { printer: body.printer })}` : "";
      setNotice(
        body.unvalidated
          ? `${t("sliced", { lines: body.lines })}${forPrinter} ${body.machineProfile ?? ""} ${t("unvalidated")}`
          : `${t("sliced", { lines: body.lines })}${forPrinter}`,
      );
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setSlicing(false);
    }
  }, [doc, readFileById, readSibling, t]);

  /** Has anything the slicer was given changed since the toolpath on screen was produced? */
  const stale = !!doc && !!sliced && !sliced.fromFile && sliced.from !== requestKey(doc);


  const saveGcode = useCallback(async () => {
    if (!sliced || sliced.fromFile) return;
    const name = `${stemOf(fileName)}.gcode`;
    try {
      if (onExportFile) {
        const file = await onExportFile(sliced.gcode, name, "text/plain");
        if (!file) {
          setFailure(t("saveGcodeFailed"));
          return;
        }
        setSliced((s) => (s ? { ...s, file } : s));
        setNotice(t("savedGcodeTo", { name: file.name }));
        return;
      }
      await onExport(sliced.gcode, name, "text/plain");
      setNotice(t("savedGcodeTo", { name }));
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    }
  }, [sliced, fileName, onExport, onExportFile, t]);

  // ─── Chrome ─────────────────────────────────────────────────────────────────────────────────────
  const headerActions: PanelControl[] = useMemo(
    () =>
      canEdit
        ? [
            {
              id: "slice",
              label: slicing ? t("slicing") : t("slice"),
              hint: t("sliceHint"),
              icon: <Icons.Layers className="h-4 w-4" />,
              emphasis: "primary",
              disabled: slicing || !doc?.source || localProblems.length > 0,
              onSelect: () => void slice(),
            },
          ]
        : [],
    [canEdit, slicing, doc?.source, localProblems.length, slice, t],
  );

  const menu: DropMenuItem[] = useMemo(
    () => [
      {
        label: t("saveGcode"),
        icon: <Icons.Download className="h-4 w-4" />,
        disabled: !sliced || sliced.fromFile,
        onSelect: () => void saveGcode(),
      },
      {
        label: t("openProgram"),
        icon: <Icons.FileText className="h-4 w-4" />,
        onSelect: () => setPicking("program"),
      },
    ],
    [sliced, saveGcode, t],
  );

  const programs = useMemo(
    () => (sliced ? [{ id: "sliced", label: sliced.file?.name.replace(/\.[^.]+$/, "") ?? stemOf(fileName), text: sliced.gcode }] : []),
    [sliced, fileName],
  );
  const workpiece: TwinWorkpiece = useMemo(
    () => ({ stock: null, part: null, fixtures: [], plateZ: 0, mesh }),
    [mesh],
  );
  const viewUnit = typeof view?.unit === "string" ? view.unit : null;
  const viewChannel = typeof view?.channel === "string" ? view.channel : "";
  const target: TwinTarget | null = useMemo(
    () => doc?.machine ?? (viewUnit ? { unit: viewUnit, channel: viewChannel, name: "" } : null),
    [doc?.machine, viewUnit, viewChannel],
  );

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

  return (
    <>
      <FocusFrame
        fileName={fileName}
        kind={kind}
        onExit={onClose}
        onRename={canEdit ? onRename : undefined}
        headerActions={headerActions}
        left={
          <DesignPanel
            doc={state.doc}
            canEdit={canEdit}
            onPick={setPicking}
            onClearDesign={() => patch((d) => ({ ...d, design: null }))}
            printer={printer}
            onChoosePrinter={
              pickPath
                ? () =>
                    void pickPath({
                      title: t("choosePrinterTitle"),
                      body: t("choosePrinterBody"),
                      accept: (name) => /(^|\/)definition\.(?:[jt]sx|py|rs)$/i.test(name),
                      initialValue: doc?.device ?? "",
                    }).then((ref) => {
                      const device = ref?.trim();
                      if (device) patch((d) => ({ ...d, device }));
                    })
                : undefined
            }
            onClearPrinter={() =>
              patch((d) => {
                const { device: _device, ...rest } = d;
                return rest;
              })
            }
            onChangeSpool={(p) => patch((d) => ({ ...d, spool: { ...d.spool, ...p } }))}
          />
        }
        leftLabel={t("designRail")}
        leftIcon="printer"
        right={
          <ParamsPanel
            doc={state.doc}
            canEdit={canEdit}
            problems={problems}
            parsed={sliced?.parsed ?? null}
            onChangeProfile={changeProfile}
            onChangeParams={changeParams}
          />
        }
        menu={menu}
      >
        <div className="flex h-full min-h-0 flex-col" data-mode="slice">
          <CodeSourceBanners
            file={fileName}
            problem={code.problem}
            problemKind={code.problemKind}
            blocked={code.blocked}
            onOpen={onOpenPart ? () => onOpenPart(fileId, "code") : undefined}
            onDismissProblem={code.dismissProblem}
            onDismissBlocked={code.dismissBlocked}
          />
          {failure && (
            <div role="alert" className="border-line bg-bad-soft/40 text-bad flex shrink-0 items-start gap-2 border-b px-3 py-2 text-[13px] leading-5">
              <Icons.Alert className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1">{failure}</span>
              <button type="button" onClick={() => setFailure(null)} className="text-bad/70 hover:text-bad shrink-0" aria-label={t("dismiss")}>
                <Icons.X className="h-4 w-4" />
              </button>
            </div>
          )}
          {stale && (
            <div role="status" className="border-line bg-warn-soft/50 text-warn shrink-0 border-b px-3 py-2 text-[13px] leading-5">
              {t("stale")}
            </div>
          )}
          {notice && (
            <div className="border-line bg-panel-2 text-text-soft flex shrink-0 items-center gap-2 border-b px-3 py-2 text-[13px]">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} className="text-muted hover:text-text shrink-0" aria-label={t("dismiss")}>
                <Icons.X className="h-4 w-4" />
              </button>
            </div>
          )}
          {!sliced && (
            <div className="border-line text-muted shrink-0 border-b px-3 py-2 text-[12.5px] leading-5">
              {slicing ? t("slicing") : state.doc.source ? t("emptyDetail") : t("emptyNoMeshDetail")}
            </div>
          )}
          <div className="min-h-0 flex-1">
            <TwinView
              programs={programs}
              activeId="sliced"
              workpiece={workpiece}
              twin={twin}
              target={target}
              onTarget={(tt) => patch((d) => ({ ...d, machine: tt }))}
              layers
            />
          </div>
        </div>
      </FocusFrame>

      <PickFileSheet
        role={picking}
        onClose={() => setPicking(null)}
        meshName={state.doc.source?.name ?? null}
        listFiles={listFiles}
        onPick={(role, ref) => void pickFile(role, ref)}
      />
    </>
  );
}
