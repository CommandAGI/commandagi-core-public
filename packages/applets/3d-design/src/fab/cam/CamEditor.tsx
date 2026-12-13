"use client";
/**
 * THE 3D APP'S CAM MODE — a machining setup in code, `<name>.cam.tsx` (a solid, stock, fixtures and the ORDERED LIST of
 * cuts taken out of it) on
 * the machine's workplate (docs/wave-g.md, owner decision 2: there is no separate fabrication editor).
 *
 * A machining setup is a QUESTION — this solid, this stock, this machine, and this list of cuts — and the toolpaths are
 * its ANSWER. The document holds only the question (`@commandagi/fab/cam/doc`); the answer is drawn in the
 * centre on the digital twin (`../twin/TwinView`), where it can be simulated at its commanded feeds, sent to a
 * unit that runs G-code, and followed live from that unit's streams, with the line, feed, spindle, alarms and
 * deviations annotated beside the machine.
 *
 * ## Two engines, chosen by the document, never substituted
 *
 * `@commandagi/fab/cam/local` decides per operation: a pocket whose region is STATED, or a contour around the
 * stated footprint, is cut by the in-browser engine (`./job`: constant-engagement clearing, tabbed profiles —
 * milliseconds, no network); everything that needs the solid goes to the CAM service (`/fab/cam`, FreeCAD on
 * the platform), which needs the STEP file and a signed-in account. A service that is not reachable says so; it
 * is never replaced by a 2D clear of the model's shadow.
 *
 * ## Generating is EXPLICIT, and a stale picture says it is stale
 *
 * The workspace tracks whether anything an engine was GIVEN has moved since the toolpaths on screen were
 * produced — shown as a plain sentence, because a picture that silently belongs to yesterday's numbers is the
 * one failure a CAM surface must not have.
 *
 * ## One operation is one program
 *
 * Each program carries its own preamble and its own end, and they are kept as separate programs (a three-axis
 * machine with a manual tool change runs them one at a time). The twin draws the selected one lit.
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
import { parseGcode, type ParsedGcode } from "@commandagi/fab/slice/gcode";
import {
  addOperation,
  camMachineOf,
  emptyCamDoc,
  machineFor,
  moveOperation,
  orderProblems,
  parseCamDoc,
  removeOperation,
  sortToCuttingOrder,
  stemOf,
  updateOperation,
  type CamDoc,
  type CamDocRef,
  type CamMachineLimits,
  type CamOpId,
  type CamOperation,
} from "@commandagi/fab/cam/doc";
import {
  camProblemsFrom,
  camRequestPath,
  isUnvalidated,
  validateCamMachine,
  validateCamParams,
  type CamOk,
  type CamParams,
  type CamProblem,
} from "@commandagi/fab/cam/cam-params";
import { engineFor } from "@commandagi/fab/cam/local";
import { planJob } from "@commandagi/fab/cam/job";
import type { TabSpec } from "@commandagi/fab/cam/tabs";
import { readDefinition, unitDefinitionRef } from "../../ui/model/search-path";
import { MachiningPanel } from "./MachiningPanel";
import { OpsList, type OpResult } from "./OpsList";
import { PickFileSheet, type PickRole } from "./PickFileSheet";
import { SetupPanel } from "./SetupPanel";
import { CODE_CAM, fabCode } from "../code";
import { TwinView, type TwinWorkpiece } from "../twin/TwinView";
import type { TwinService, TwinTarget } from "../twin/service";
import { useTranslations } from "./messages";

type LoadState =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; doc: CamDoc };

/** One operation's program, and the exact inputs that produced it. */
interface Program {
  operationId: string;
  gcode: string;
  parsed: ParsedGcode;
  lines: number;
  engine: "local" | "service" | "file";
  unvalidated: boolean;
  notes: string[];
  /** A snapshot of what was sent, so "have the numbers moved since?" is answerable exactly. */
  from: string;
  /** Where it was written, once it has been. */
  file: { id: string; name: string } | null;
}

/** A unit key: a world's address and a uid (docs/addresses.md). Anything else names no definition to read. */
const UNIT_KEY = /^[a-z]+:\/\/.+#[a-z0-9][a-z0-9-]*$/;

/** The identity of one operation's request: everything the engine is given for it. */
function requestKey(doc: CamDoc, op: CamOperation): string {
  return JSON.stringify([
    doc.source?.fileId ?? null,
    op.op,
    op.profile,
    op.params,
    op.tabs,
    op.region,
    doc.stock,
    doc.part,
    doc.machine,
  ]);
}

/** Extra props the workbench hands this mode (react/host.jsx): the twin's door. */
type CamProps = EditorSurfaceProps & {
  twin?: TwinService;
  /** The pane's starting view (a dashboard pane's `view`): `unit` (`<world>/<uid>`) and `channel` the twin follows
   *  until the document names its own target. */
  view?: { unit?: string; channel?: string };
};

export default function CamEditor({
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
  watchFile,
  onOpenPart,
  twin,
  view,
}: CamProps) {
  const t = useTranslations("editors.cam.camEditor");
  const tOps = useTranslations("editors.cam.opsList");
  const kind = t("kind");

  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addKind, setAddKind] = useState<CamOpId>("mill_pocket");
  const [programs, setPrograms] = useState<Program[]>([]);
  const [generating, setGenerating] = useState(false);
  const [serverProblems, setServerProblems] = useState<Record<string, CamProblem[]>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [picking, setPicking] = useState<PickRole | null>(null);
  const readySignalled = useRef(false);

  const doc = state.phase === "ready" ? state.doc : null;
  /** The setup shown now (an edit is computed from it, and a code file is asked about it first). */
  const docRef = useRef<CamDoc | null>(null);
  docRef.current = doc;

  // ─── The setup is code (`<name>.cam.tsx`): the one session loop opens, refuses, writes, runs again, watches ──────
  const codeFile = CODE_CAM.test(fileName);
  // A setup is edited by writing its file: with no door to write it, it is read only.
  const canEdit = canEditFile && codeFile && !!writeSibling;
  const fab = useMemo(() => fabCode("cam", fileName, parseCamDoc, emptyCamDoc, runInWorker), [fileName]);
  const code = useCodeSession<CamDoc, Declared>({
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
    // A machining setup is only code: any other file is not one (an empty `.cam.tsx` is a setup just made).
    const opened: Promise<CamDoc> = codeFile ? codeRef.current.open() : Promise.reject(new Error(t("notASetup")));
    opened
      .then((parsed) => {
        if (!live) return;
        setState({ phase: "ready", doc: parsed });
        setSelectedId(parsed.operations[0]?.id ?? null);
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

  // ─── The machine the setup runs on ───────────────────────────────────────────────────────────────
  // Its unit's device definition states what the machine can do (`process.mill`): the spindle's rating, its fastest
  // feed, its top speed. Those ceilings are read from the one file the product is (the slicing mode reads its
  // printer the same way), so a number a person would otherwise type here — and could type wrong, or never update —
  // comes from the machine instead. A number the document DOES state is never replaced: the definition fills the
  // empties (doc.ts `machineFor`).
  const viewUnit = typeof view?.unit === "string" ? view.unit : null;
  const viewChannel = typeof view?.channel === "string" ? view.channel : "";
  const target: TwinTarget | null = useMemo(
    () => doc?.runsOn ?? (viewUnit ? { unit: viewUnit, channel: viewChannel, name: "" } : null),
    [doc?.runsOn, viewUnit, viewChannel],
  );
  const unitRef = target && UNIT_KEY.test(target.unit) ? target.unit : null;
  /** The unit's definition as it was read: its machine limits, or why it could not be read. */
  const [machineFrom, setMachineFrom] = useState<{ unit: string; ref: string; limits?: CamMachineLimits; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    if (!unitRef) {
      setMachineFrom(null);
      return;
    }
    unitDefinitionRef(unitRef, readSibling, runInWorker)
      .then((ref) => readDefinition(ref, readSibling, runInWorker).then((definition) => ({ unit: unitRef, ref, limits: camMachineOf(definition, ref) })))
      .then(
        (found) => live && setMachineFrom(found),
        (e: unknown) => live && setMachineFrom({ unit: unitRef, ref: unitRef, error: e instanceof Error ? e.message : String(e) }),
      );
    return () => {
      live = false;
    };
  }, [unitRef, readSibling]);

  /** The machine every engine is given: the document's own ceilings, and its unit's where the document states none.
   *  A read of a PREVIOUS unit's definition never fills the empties: until this unit's read lands, the document is
   *  judged by what it states. */
  const machine = useMemo(
    () => (doc ? machineFor(doc.machine, machineFrom?.unit === unitRef ? (machineFrom.limits ?? null) : null) : null),
    [doc, machineFrom, unitRef],
  );
  /** The document as the engines see it — its machine made whole by the definition. */
  const aimed = useMemo(() => (doc && machine ? { ...doc, machine } : doc), [doc, machine]);

  // ─── Edits ──────────────────────────────────────────────────────────────────────────────────────
  /** Take an edit. The code is asked first: an edit it cannot say is never taken, and a taken one is written into the
   *  file. Returns the setup the edit made, or null. */
  const patch = useCallback(
    (update: (d: CamDoc) => CamDoc): CamDoc | null => {
      const current = docRef.current;
      if (!current) return null;
      const next = update(current);
      if (codeRef.current.refusal(next)) return null;
      docRef.current = next;
      setState({ phase: "ready", doc: next });
      codeRef.current.edited(next);
      setServerProblems({});
      return next;
    },
    [],
  );

  const selected = doc?.operations.find((o) => o.id === selectedId) ?? null;

  const changeParams = useCallback(
    (params: CamParams) => {
      if (!selectedId) return;
      patch((d) => updateOperation(d, selectedId, { params }));
    },
    [patch, selectedId],
  );

  const changeTabs = useCallback(
    (tabs: TabSpec | null) => {
      if (!selectedId) return;
      patch((d) => updateOperation(d, selectedId, { tabs }));
    },
    [patch, selectedId],
  );

  const addOp = useCallback(() => {
    const next = patch((d) => addOperation(d, addKind));
    if (next) setSelectedId(next.operations[next.operations.length - 1]!.id);
  }, [addKind, patch]);

  const removeOp = useCallback(
    (id: string) => {
      patch((d) => removeOperation(d, id));
      // The programs a removed operation produced go with it.
      setPrograms((ps) => ps.filter((p) => p.operationId !== id));
      setSelectedId((cur) => (cur === id ? null : cur));
    },
    [patch],
  );

  const pickFile = useCallback(
    async (role: PickRole, ref: CamDocRef) => {
      if (role === "program") {
        // A program from the files: shown on the twin and runnable, but it answers no question of this
        // document, and the notice says so.
        const bytes = readFileById ? await readFileById(ref.fileId) : null;
        if (!bytes) {
          setFailure(t("sourceUnreadable", { name: ref.name }));
          return;
        }
        const gcode = new TextDecoder().decode(bytes);
        const parsed = parseGcode(gcode);
        setPrograms([
          { operationId: `file:${ref.fileId}`, gcode, parsed, lines: gcode.split("\n").length, engine: "file", unvalidated: true, notes: [], from: "", file: ref && { id: ref.fileId, name: ref.name } },
        ]);
        setSelectedId(`file:${ref.fileId}`);
        setNotice(t("programFileLoaded", { name: ref.name }));
        return;
      }
      patch((d) => (role === "source" ? { ...d, source: ref } : { ...d, design: ref }));
    },
    [patch, readFileById, t],
  );

  // ─── Problems ───────────────────────────────────────────────────────────────────────────────────
  const localProblems = useMemo(() => (selected ? validateCamParams(selected.params) : []), [selected]);
  const machineProblems = useMemo(() => (doc ? validateCamMachine(doc.machine) : []), [doc]);
  const opProblems = useMemo(
    () => [...localProblems, ...(selectedId ? (serverProblems[selectedId] ?? []) : [])],
    [localProblems, serverProblems, selectedId],
  );
  const setupProblems = useMemo(
    () => [...machineProblems, ...Object.values(serverProblems).flat().filter((p) => p.field === "post" || p.field === "travelMm")],
    [machineProblems, serverProblems],
  );
  const orderIssues = useMemo(() => (doc ? orderProblems(doc) : []), [doc]);
  const blockingOps = useMemo(
    () => (doc ? doc.operations.filter((o) => o.enabled && validateCamParams(o.params).length > 0) : []),
    [doc],
  );

  // ─── Generate ───────────────────────────────────────────────────────────────────────────────────
  const generate = useCallback(async () => {
    if (!doc) return;
    // The document as the engines see it: every ceiling stated, plus the unit definition's for the rest.
    const aim = aimed ?? doc;
    const enabled = doc.operations.filter((o) => o.enabled);
    if (enabled.length === 0) {
      setFailure(t("noOperations"));
      return;
    }
    setGenerating(true);
    setFailure(null);
    setServerProblems({});
    try {
      const made: Program[] = [];
      const refused: Record<string, CamProblem[]> = {};
      const failures: string[] = [];
      let bytes: ArrayBuffer | null = null;
      // IN LIST ORDER, one at a time: the order is the program.
      for (const op of enabled) {
        const name = tOps(`opName.${op.op}`);
        const choice = engineFor(aim, op);
        if (choice.engine === "local") {
          try {
            const out = planJob(choice.job);
            made.push({
              operationId: op.id,
              gcode: out.gcode,
              parsed: parseGcode(out.gcode),
              lines: out.gcode.split("\n").length,
              engine: "local",
              unvalidated: true,
              notes: out.warnings,
              from: requestKey(aim, op),
              file: null,
            });
          } catch (err) {
            failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
          }
          continue;
        }
        // The CAM service: it cuts the solid, so it needs the STEP file.
        if (!doc.source) {
          failures.push(t("needsService", { operation: name, reason: t(`localReason.${choice.reason}`) }));
          continue;
        }
        if (!bytes) {
          bytes = readFileById ? await readFileById(doc.source.fileId) : null;
          if (!bytes) throw new Error(t("sourceUnreadable", { name: doc.source.name }));
        }
        const res = await fetch(
          camRequestPath({ op: op.op, profile: op.profile, params: op.params, stock: doc.stock, machine: aim.machine }),
          { method: "POST", headers: { "content-type": "model/step" }, body: bytes },
        ).catch(() => null);
        const body = (res ? await res.json().catch(() => null) : null) as
          | CamOk
          | { status: "unconfigured"; detail?: string }
          | { status: "failed"; reason: string }
          | { error?: string; problems?: unknown }
          | null;
        const fields = camProblemsFrom(body);
        if (fields) {
          refused[op.id] = fields;
          continue;
        }
        if (!res || !res.ok || !body || !("status" in body) || body.status !== "ok") {
          const unconfigured = !!body && "status" in body && body.status === "unconfigured";
          const detail = unconfigured
            ? t("camUnconfigured")
            : body && "status" in body && body.status === "failed"
              ? body.reason
              : ((body as { error?: string } | null)?.error ?? (res ? `HTTP ${res.status}` : t("serviceUnreachable")));
          failures.push(`${name}: ${detail}`);
          continue;
        }
        made.push({
          operationId: op.id,
          gcode: body.gcode,
          parsed: parseGcode(body.gcode),
          lines: body.lines,
          engine: "service",
          unvalidated: isUnvalidated(body),
          notes: body.notes ?? [],
          from: requestKey(aim, op),
          file: null,
        });
      }
      setPrograms(made);
      if (Object.keys(refused).length) {
        setServerProblems(refused);
        setFailure(t("paramsRejected"));
      } else if (failures.length) {
        setFailure(failures.join(" · "));
      }
      if (made.length) {
        setNotice(`${t("generated", { count: made.length })} ${t("unvalidated")}`);
        setSelectedId((cur) => (made.some((m) => m.operationId === cur) ? cur : made[0]!.operationId));
      }
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  }, [doc, aimed, readFileById, t, tOps]);

  /** Has anything an engine was given changed since these toolpaths were produced? */
  const stale = useMemo(() => {
    if (!doc || programs.length === 0) return false;
    return programs.some((p) => {
      if (p.engine === "file") return false;
      const op = doc.operations.find((o) => o.id === p.operationId);
      return !op || !op.enabled || requestKey(aimed ?? doc, op) !== p.from;
    });
  }, [doc, aimed, programs]);

  const savePrograms = useCallback(async () => {
    if (!doc || programs.length === 0) return;
    const stem = stemOf(fileName);
    try {
      const written: Program[] = [];
      for (let i = 0; i < programs.length; i++) {
        const p = programs[i]!;
        if (p.engine === "file") {
          written.push(p);
          continue;
        }
        const op = doc.operations.find((o) => o.id === p.operationId);
        const name = `${stem}.${i + 1}-${op?.op ?? "op"}.gcode`;
        if (onExportFile) {
          const file = await onExportFile(p.gcode, name, "text/plain");
          if (!file) {
            setFailure(t("saveFailed"));
            return;
          }
          written.push({ ...p, file });
        } else {
          await onExport(p.gcode, name, "text/plain");
          written.push(p);
        }
      }
      setPrograms(written);
      setNotice(`${t("savedPrograms", { count: written.length })} ${t("unvalidated")}`);
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    }
  }, [doc, programs, fileName, onExport, onExportFile, t]);

  // ─── Chrome ─────────────────────────────────────────────────────────────────────────────────────
  const headerActions: PanelControl[] = useMemo(
    () =>
      canEdit
        ? [
            {
              id: "generate",
              label: generating ? t("generating") : t("generate"),
              hint: t("generateHint"),
              icon: <Icons.Wrench className="h-4 w-4" />,
              emphasis: "primary",
              disabled:
                generating ||
                !doc?.operations.some((o) => o.enabled) ||
                blockingOps.length > 0 ||
                machineProblems.length > 0,
              onSelect: () => void generate(),
            },
          ]
        : [],
    [canEdit, generating, doc, blockingOps.length, machineProblems.length, generate, t],
  );

  const menu: DropMenuItem[] = useMemo(
    () => [
      {
        label: t("savePrograms"),
        icon: <Icons.Download className="h-4 w-4" />,
        disabled: programs.length === 0,
        onSelect: () => void savePrograms(),
      },
      {
        label: t("openProgram"),
        icon: <Icons.FileText className="h-4 w-4" />,
        onSelect: () => setPicking("program"),
      },
    ],
    [programs.length, savePrograms, t],
  );

  const results: Record<string, OpResult> = useMemo(() => {
    const out: Record<string, OpResult> = {};
    if (!doc) return out;
    for (const op of doc.operations) {
      const made = programs.find((p) => p.operationId === op.id);
      if (made) out[op.id] = { status: "ok", lines: made.lines };
      else if (serverProblems[op.id]?.length) out[op.id] = { status: "failed", detail: t("paramsRejectedShort") };
      else out[op.id] = { status: "skipped" };
    }
    return out;
  }, [doc, programs, serverProblems, t]);

  const activeProgram = programs.find((p) => p.operationId === selectedId) ?? programs[0] ?? null;

  const twinPrograms = useMemo(
    () =>
      programs.map((p) => ({
        id: p.operationId,
        label: p.engine === "file" ? (p.file?.name ?? "program") : `${stemOf(fileName)}-${doc?.operations.find((o) => o.id === p.operationId)?.op ?? "op"}`,
        text: p.gcode,
      })),
    [programs, fileName, doc],
  );

  const workpiece: TwinWorkpiece = useMemo(() => {
    const thickness = doc?.stock.thicknessMm ?? null;
    const stock = doc && thickness && doc.stock.xMm && doc.stock.yMm ? { x: doc.stock.xMm, y: doc.stock.yMm, z: thickness } : null;
    const plateZ = thickness ? -thickness : 0;
    return {
      stock,
      part: doc?.part ? { x: doc.part.footprintXMm, y: doc.part.footprintYMm, atX: doc.part.atXMm, atY: doc.part.atYMm, z: thickness ?? 1 } : null,
      fixtures: (doc?.fixtures ?? []).map((f) => ({ name: f.name, x: f.xMm, y: f.yMm, w: f.wMm, d: f.dMm, z: f.zMm })),
      plateZ,
      mesh: null,
      toolDiameterMm: (activeProgram && doc?.operations.find((o) => o.id === activeProgram.operationId)?.params.toolDiameterMm) || 6,
    };
  }, [doc, activeProgram]);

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
          <div className="h-full overflow-y-auto">
            <OpsList
              doc={state.doc}
              canEdit={canEdit}
              selectedId={selectedId}
              orderIssues={orderIssues}
              results={results}
              addKind={addKind}
              onChangeAddKind={setAddKind}
              onSelect={setSelectedId}
              onAdd={addOp}
              onRemove={removeOp}
              onMove={(id, d) => patch((doc2) => moveOperation(doc2, id, d))}
              onToggle={(id, enabled) => patch((doc2) => updateOperation(doc2, id, { enabled }))}
              onSortToCuttingOrder={() => patch(sortToCuttingOrder)}
            />
            <SetupPanel
              doc={state.doc}
              canEdit={canEdit}
              problems={setupProblems}
              machineFrom={machineFrom?.unit === unitRef ? machineFrom : null}
              onPick={setPicking}
              onClearDesign={() => patch((d) => ({ ...d, design: null }))}
              onChangeStock={(p) => patch((d) => ({ ...d, stock: { ...d.stock, ...p } }))}
              onChangePart={(part) => patch((d) => ({ ...d, part }))}
              onChangeMachine={(p) => patch((d) => ({ ...d, machine: { ...d.machine, ...p } }))}
            />
          </div>
        }
        leftLabel={t("programRail")}
        leftIcon="code"
        right={
          <MachiningPanel
            doc={state.doc}
            machine={machine ?? state.doc.machine}
            operation={selected}
            canEdit={canEdit}
            problems={opProblems}
            result={selectedId ? results[selectedId] : undefined}
            program={
              activeProgram
                ? { lines: activeProgram.lines, cutLengthMm: activeProgram.parsed.extrudeLen, cutSeconds: activeProgram.parsed.motionSeconds }
                : null
            }
            notes={activeProgram?.notes ?? []}
            onChangeProfile={(profile) => selectedId && patch((d) => updateOperation(d, selectedId, { profile }))}
            onChangeParams={changeParams}
            onChangeTabs={changeTabs}
          />
        }
        menu={menu}
      >
        <div className="flex h-full min-h-0 flex-col" data-mode="cam">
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
          {programs.length === 0 && (
            <div className="border-line text-muted shrink-0 border-b px-3 py-2 text-[12.5px] leading-5">
              {generating
                ? t("generating")
                : state.doc.operations.length === 0
                  ? t("emptyNoOpsDetail")
                  : t("emptyDetail")}
            </div>
          )}
          <div className="min-h-0 flex-1">
            <TwinView
              programs={twinPrograms}
              activeId={activeProgram?.operationId ?? null}
              workpiece={workpiece}
              twin={twin}
              target={target}
              onTarget={(tt) => patch((d) => ({ ...d, runsOn: tt }))}
            />
          </div>
        </div>
      </FocusFrame>

      <PickFileSheet
        role={picking}
        onClose={() => setPicking(null)}
        sourceName={state.doc.source?.name ?? null}
        listFiles={listFiles}
        onPick={(role, ref) => void pickFile(role, ref)}
      />
    </>
  );
}
