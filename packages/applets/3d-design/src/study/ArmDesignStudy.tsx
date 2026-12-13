"use client";
/**
 * AN ARM-DESIGN STUDY IN THE STUDY MODE (docs/formats.md § an arm-design study): a sweep over a device definition's link
 * lengths, offsets and tool, each variant scored on a workspace. The left rail is the study as a tree (the definition
 * it varies, each `<vary>` and its values, the workspace, the payload, the obstacles, the criteria, the objectives), each field one
 * attribute of one element of the `.study.tsx` (or `.py`, `.rs`), written into the code at once (StudyEditor `patch`).
 * The middle is the newest sweep's ranking: each variant's values and scores, the definition as written marked. The
 * right rail is what the study lacks, then the verdict and every check.
 *
 * **Run** sweeps in a worker (./arm-design-sweep.ts: adapters/arm-design-run.js, the best variant stepped in Rapier),
 * so the page answers while it scores; each link that names its part is built by the page's 3D kernel (`threeDOp`
 * observe, page first by `kernels.3d.place`) with the materials along the study's search path, as `commandagi study
 * run` builds it, and the sweep is written beside the study. **Adopt** writes the chosen variant (the best, or the row
 * picked) into the definition's code, the same edit as `commandagi study run --adopt` (./arm-design.ts `adoptVariant`).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icons } from "@commandagi/ui";
import { FocusFrame } from "@commandagi/appkit-ui";
import type { PanelControl } from "@commandagi/appkit-ui/regions/panelActions";
import { runCodeDocument } from "@commandagi/document/code/documents";
import { runInWorker } from "@commandagi/document/code";
import { robotModel, type RobotModel } from "@commandagi/world/sim-robots.js";
import { ARM_QUANTITIES, MAX_POINTS, VARY_FIELDS, armChannel, armMachineText, cadLinks, workspacePoints, type ArmRankedVariant } from "@commandagi/world/arm-design.js";
import { studyProblems, type CheckRecord } from "@commandagi/world/studies.js";
import { kernelFile } from "@commandagi/world/kernels.js";
import { materialsAlong } from "@commandagi/world/materials.js";
import { pageLinkReader, sweepInWorker, type FromWorker, type SweepPort, type ToWorker } from "./arm-design-sweep";
import { type Study, type Vary } from "./model";
import { AXES, QUANTITIES, START_PAYLOAD, START_WORKSPACE, addCriterion, addObjective, addObstacle, addVary, adoptVariant, parseValues, setObstacle, setPayload, setVary, setWorkspace, valuesWritten } from "./arm-design";
import { DeleteButton, Group, NumberField, fieldClass } from "./StudyPanel";
import { StudyResults, type SweepEvidence } from "./StudyResults";
import { useTranslations } from "./messages";
import { studySink } from "./sink";

type Patch = (update: (s: Study) => Study) => void;
type T = ReturnType<typeof useTranslations>;
const iconButton = "text-text-soft hover:bg-panel-2 hover:text-text inline-flex items-center rounded p-1 disabled:cursor-not-allowed disabled:opacity-40";
const decode = (b: ArrayBuffer | null) => (b ? new TextDecoder().decode(b) : null);

/** What an arm-design sweep wrote beyond the contract: every variant ranked, and the values the definition held. */
export interface ArmEvidence extends SweepEvidence {
  best?: string;
  written?: Record<string, number>;
  variants?: ArmRankedVariant[];
}
type MachineState = { phase: "none" } | { phase: "reading" } | { phase: "error"; message: string } | { phase: "ready"; definition: unknown; model: RobotModel };

/** The sweep's worker: dist-apps/sim/arm-design.js (scripts/workbench/bundle.mjs), null when the page has no app bundle. */
function sweepWorker(): (SweepPort<FromWorker, ToWorker> & { terminate(): void }) | null {
  const base = (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;
  if (!base || typeof Worker === "undefined") return null;
  return new Worker(`${base}/sim/arm-design.js`, { type: "module", name: "arm-design sweep" }) as unknown as SweepPort<FromWorker, ToWorker> & { terminate(): void };
}

export interface ArmDesignStudyProps {
  study: Study;
  fileName: string;
  canEdit: boolean;
  patch: Patch;
  onClose: () => void;
  onRename?: (name: string) => void;
  readSibling: (name: string) => Promise<ArrayBuffer | null>;
  writeSibling?: (path: string, bytes: Uint8Array, contentType?: string) => Promise<void>;
  appendSibling?: (path: string, bytes: Uint8Array, options: { expectSize?: number }) => Promise<{ size: number }>;
  studies?: { principal(): string; replica: string };
  /** The 3D kernel's door (EditorSurfaceProps `threeDOp`): `observe` builds a link's part, on the page's kernel first. */
  threeDOp?: (op: "observe", body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
  /** The materials tables along the study's search path, nearest first (StudyEditor's): a link's mass is read from them. */
  materialTables?: { address: string; text: string }[];
  code: { settled(): Promise<unknown>; text(): string };
  banners: ReactNode;
  sweep: { sweep: SweepEvidence; id: string } | null;
  loadSweep(): Promise<void>;
  /** The kind chooser of a blank study (StudyEditor's), above the tree. */
  kindChooser?: ReactNode;
}

export function ArmDesignStudy(props: ArmDesignStudyProps) {
  const { study, fileName, canEdit, patch, readSibling, writeSibling, appendSibling, studies, code, sweep, loadSweep } = props;
  const t = useTranslations("editors.study.armDesign");
  const ts = useTranslations("editors.study.studyEditor");
  const [machine, setMachine] = useState<MachineState>({ phase: "none" });
  const [read, setRead] = useState(0);
  const [running, setRunning] = useState<{ done: number; of: number; last?: { id: string; coverage: number } } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [adopted, setAdopted] = useState<{ variant: string; file: string; changed: boolean } | null>(null);

  // ─── The definition the study varies, read again after Adopt writes it ─────────────────────────────────────────
  useEffect(() => {
    let live = true;
    if (!study.part) return setMachine({ phase: "none" });
    setMachine({ phase: "reading" });
    // A typed ref settles before it is read.
    const timer = setTimeout(() => {
      void (async () => {
        const text = decode(await readSibling(study.part).catch(() => null));
        if (text === null) throw new Error(t("notFound", { ref: study.part }));
        const declared = await runCodeDocument(study.part.split("/").pop() ?? study.part, text, runInWorker);
        if (!declared.doc) throw new Error(t("declaresNothing", { ref: study.part }));
        if (!armChannel(declared.doc)) throw new Error(t("noChain", { ref: study.part }));
        return { definition: declared.doc, model: robotModel(declared.doc, study.part) };
      })().then(
        (m) => live && setMachine({ phase: "ready", ...m }),
        (e: unknown) => live && setMachine({ phase: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [study.part, readSibling, read, t]);
  const definition = machine.phase === "ready" ? machine.definition : null;

  const problems: CheckRecord[] = useMemo(() => {
    const list = studyProblems(study, []);
    if (machine.phase === "error") list.push({ id: "machine", status: "fail", detail: machine.message });
    return list;
  }, [study, machine]);
  const blocking = problems.some((p) => p.status === "fail") || machine.phase !== "ready";

  const evidence = (sweep?.sweep as ArmEvidence | undefined) ?? null;
  const ranked = useMemo(() => evidence?.variants ?? [], [evidence]);
  const chosen = ranked.find((v) => v.id === picked) ?? ranked[0] ?? null;

  // The sweep's worker while it runs: a pane that closes stops it.
  const worker = useRef<{ terminate(): void } | null>(null);
  useEffect(() => () => worker.current?.terminate(), []);

  const run = useCallback(async () => {
    if (machine.phase !== "ready") return;
    if (!studies || !writeSibling) return setFailure(t("runUnavailable"));
    const readsLinks = cadLinks(machine.definition).length > 0;
    if (readsLinks && !props.threeDOp) return setFailure(t("noKernel", { ref: study.part }));
    const port = sweepWorker();
    if (!port) return setFailure(t("noWorker"));
    worker.current = port;
    setFailure(null);
    setAdopted(null);
    try {
      await code.settled();
      const name = fileName.split("/").pop() ?? fileName;
      const readText = async (p: string) => decode(await readSibling(p).catch(() => null));
      const partText = (await readText(study.part)) ?? "";
      // The machine's content id as the command line keeps it: the definition's text and its links' parts'.
      const machineText = await armMachineText(study.part, partText, machine.definition, async (p) => (await readText(p)) ?? "");
      const inputs = { study: { ref: name, id: (await kernelFile(code.text())).id }, part: { ref: study.part, id: (await kernelFile(machineText)).id } };
      const of = (study.vary ?? []).reduce((n, v) => n * v.values.length, 1);
      setRunning({ done: 0, of });
      const sink = studySink({ writeSibling, ...(appendSibling ? { appendSibling } : {}) });
      const threeDOp = props.threeDOp;
      const readLink =
        readsLinks && threeDOp
          ? pageLinkReader({
              file: study.part,
              read: readText,
              materials: materialsAlong(props.materialTables ?? []),
              run: runInWorker,
              observe: async (docText, params) => (await threeDOp("observe", { docText, ...params })) as never,
            })
          : undefined;
      const failed = new Promise<never>((_, reject) => {
        (port as unknown as Worker).onerror = (e) => {
          e.preventDefault?.();
          reject(new Error(t("workerFailed", { reason: e.message ?? "" })));
        };
      });
      await Promise.race([
        sweepInWorker(
          port,
          { study, studyRef: `../../${name}`, name, definition: machine.definition, principal: studies.principal(), replica: studies.replica, inputs, readsLinks, appends: !!sink.append },
          {
            write: (path, bytes) => sink.write(path, bytes),
            ...(sink.append ? { append: sink.append } : {}),
            ...(readLink ? { readLink } : {}),
            onVariant: (entry, done) => setRunning({ done, of, last: { id: entry.id, coverage: entry.scores.coverage } }),
          },
        ),
        failed,
      ]);
      setPicked(null);
      await loadSweep();
    } catch (e) {
      setFailure(ts("runFailed", { reason: e instanceof Error ? e.message : String(e) }));
    } finally {
      port.terminate();
      if (worker.current === port) worker.current = null;
      setRunning(null);
    }
  }, [machine, studies, writeSibling, appendSibling, code, fileName, readSibling, study, loadSweep, props.threeDOp, props.materialTables, t, ts]);

  const adopt = useCallback(async () => {
    if (!chosen || !writeSibling) return;
    setFailure(null);
    try {
      await code.settled();
      const edit = await adoptVariant({
        study,
        values: chosen.values,
        sweep: sweep?.id ?? null,
        read: async (p) => decode(await readSibling(p).catch(() => null)),
        write: (p, text) => writeSibling(p, new TextEncoder().encode(text), "text/plain"),
      });
      setAdopted({ variant: chosen.id, file: edit.file, changed: edit.changed });
      setRead((n) => n + 1);
    } catch (e) {
      setFailure(t("adoptFailed", { reason: e instanceof Error ? e.message : String(e) }));
    }
  }, [chosen, writeSibling, code, study, sweep, readSibling, t]);

  const headerActions: PanelControl[] = useMemo(
    () =>
      canEdit
        ? [
            {
              id: "adopt",
              label: t("adopt"),
              hint: chosen ? t("adoptHint", { variant: chosen.id, file: study.part }) : t("adoptNothing"),
              icon: <Icons.CheckCircle className="h-4 w-4" />,
              disabled: !chosen || !!running || !writeSibling,
              onSelect: () => void adopt(),
            },
            { id: "run", label: running ? ts("running") : ts("run"), hint: t("runHint"), icon: <Icons.Play className="h-4 w-4" />, emphasis: "primary", disabled: !!running || blocking, onSelect: () => void run() },
          ]
        : [],
    [canEdit, chosen, running, blocking, writeSibling, adopt, run, study.part, t, ts],
  );

  return (
    <FocusFrame
      fileName={fileName}
      kind={ts("kind")}
      onExit={props.onClose}
      onRename={canEdit ? props.onRename : undefined}
      headerActions={headerActions}
      left={
        <div className="flex h-full min-h-0 flex-col">
          {props.kindChooser}
          <div className="min-h-0 flex-1">
            <ArmDesignPanel study={study} canEdit={canEdit} patch={patch} machine={machine} t={t} />
          </div>
        </div>
      }
      leftLabel={ts("studyRail")}
      leftIcon="flask"
      right={<StudyResults problems={problems} progress={[]} running={!!running} sweep={sweep?.sweep ?? null} sweepId={sweep?.id ?? null} />}
    >
      <div className="flex h-full min-h-0 flex-col" data-mode="study" data-study-kind="arm-design">
        {props.banners}
        {failure && (
          <div role="alert" className="border-line bg-bad-soft/40 text-bad flex shrink-0 items-start gap-2 border-b px-3 py-2 text-[13px] leading-5">
            <Icons.Alert className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1" data-run-failure="">{failure}</span>
            <button type="button" onClick={() => setFailure(null)} className="text-bad/70 hover:text-bad shrink-0" aria-label={ts("dismiss")} title={ts("dismiss")}>
              <Icons.X className="h-4 w-4" />
            </button>
          </div>
        )}
        {running && (
          <p className="border-line text-text-soft m-0 shrink-0 border-b px-3 py-2 text-[13px]" data-arm-progress={`${running.done}/${running.of}`}>
            {t("scoring", { done: running.done, of: running.of })}
            {running.last && <span className="text-muted ml-2" data-arm-last={running.last.id}>{t("lastScored", { variant: running.last.id, coverage: running.last.coverage })}</span>}
          </p>
        )}
        {adopted && (
          <div className="border-line bg-panel-2/60 text-text-soft flex shrink-0 items-start gap-2 border-b px-3 py-2 text-[13px] leading-5" data-adopted={adopted.variant}>
            <Icons.CheckCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">{adopted.changed ? t("adopted", { variant: adopted.variant, file: adopted.file }) : t("alreadyWritten", { variant: adopted.variant, file: adopted.file })}</span>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <Ranking t={t} study={study} ranked={ranked} chosen={chosen?.id ?? null} onPick={setPicked} written={definition ? valuesWritten(definition, study) : (evidence?.written ?? null)} />
        </div>
      </div>
    </FocusFrame>
  );
}

/** Each quantity's name and unit, and each field's name, in the person's words. */
const quantityLabel = (t: T, q: string) =>
  ({ coverage: t("quantityCoverage"), "manipulability.min": t("quantityManipulability"), "torque.ratio": t("quantityTorqueStatic"), "torque.dynamic": t("quantityTorqueDynamic") })[q] ?? q;
const quantityUnit = (t: T, q: string) =>
  ({ coverage: t("unitCoverage"), "manipulability.min": t("unitManipulability"), "torque.ratio": t("unitTorque"), "torque.dynamic": t("unitTorque") })[q] ?? "";
const fieldLabel = (t: T, f: string) => ({ origin_mm: t("fieldOrigin"), offset_mm: t("fieldOffset"), tip_mm: t("fieldTip") })[f] ?? f;
const fmt = (x: number | null | undefined, d = 3) => (typeof x === "number" ? String(+x.toFixed(d)) : "—");

/** The newest sweep's variants in rank order, each one's values and scores; the picked row's criteria below. */
function Ranking({ t, study, ranked, chosen, onPick, written }: { t: T; study: Study; ranked: ArmRankedVariant[]; chosen: string | null; onPick(id: string): void; written: Record<string, number | undefined> | null }) {
  if (!ranked.length) return <p className="text-muted text-[13px]" data-arm-ranking="0">{t("noRanking")}</p>;
  const keys = Object.keys(ranked[0]!.values);
  const isWritten = (v: ArmRankedVariant) => !!written && keys.every((k) => written[k] === v.values[k]);
  const row = ranked.find((v) => v.id === chosen) ?? ranked[0]!;
  const head = "text-muted px-2 py-1 text-left text-[11px] font-semibold whitespace-nowrap";
  const cell = "px-2 py-1 text-[12.5px] whitespace-nowrap tabular-nums";
  return (
    <div className="flex flex-col gap-3" data-arm-ranking={ranked.length}>
      <table className="border-line w-full border-collapse border text-left" aria-label={t("ranking")}>
        <thead className="bg-panel-2/60">
          <tr>
            <th className={head}>{t("rank")}</th>
            <th className={head}>{t("variant")}</th>
            {keys.map((k) => {
              const v = (study.vary ?? []).find((x) => x.id === k);
              return (
                <th key={k} className={head} title={v ? t("varyTitle", { place: placeOf(t, v) }) : undefined}>
                  {t("varyColumn", { id: k })}
                </th>
              );
            })}
            {QUANTITIES.map((q) => (
              <th key={q} className={head} title={quantityUnit(t, q)}>{quantityLabel(t, q)}</th>
            ))}
            <th className={head}>{t("passed")}</th>
          </tr>
        </thead>
        <tbody>
          {ranked.map((v) => {
            const passed = v.criteria.filter((c) => c.status === "pass").length;
            const selected = v.id === row.id;
            return (
              <tr
                key={v.id}
                className={`border-line cursor-pointer border-t ${selected ? "bg-accent/10" : "hover:bg-panel-2/60"}`}
                data-variant={v.id}
                data-rank={v.rank}
                data-selected={selected ? "" : undefined}
                aria-selected={selected}
                onClick={() => onPick(v.id)}
              >
                <td className={cell}>{v.rank}</td>
                <td className={cell}>
                  {v.id}
                  {isWritten(v) && (
                    <span className="text-muted ml-1.5 text-[11px]" data-written="">{t("asWritten")}</span>
                  )}
                </td>
                {keys.map((k) => (
                  <td key={k} className={cell}>{fmt(v.values[k], 4)}</td>
                ))}
                <td className={cell} data-score="coverage">{fmt(v.scores.coverage)}</td>
                <td className={cell} data-score="manipulability.min">{fmt(v.scores.manipulability.min, 1)}</td>
                <td className={cell} data-score="torque.ratio">{fmt(v.scores.torque.ratio)}</td>
                <td className={cell} data-score="torque.dynamic">{fmt(v.scores.dynamic?.needed.ratio)}</td>
                <td className={`${cell} ${passed === v.criteria.length ? "text-good" : "text-text-soft"}`}>{t("passedOf", { passed, of: v.criteria.length })}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <section className="flex flex-col gap-1" aria-label={t("variantScores", { variant: row.id })} data-variant-scores={row.id}>
        <h3 className="text-text m-0 text-[13px] font-semibold">{t("variantScores", { variant: row.id })}</h3>
        <p className="text-text-soft m-0 text-[12.5px]">{t("reached", { reached: row.scores.reached, sampled: row.scores.sampled, collided: row.scores.collided })}</p>
        {Object.keys(row.scores.met ?? {}).length > 0 && (
          <p className="text-text-soft m-0 text-[12.5px]" data-met={Object.entries(row.scores.met!).map(([k, n]) => `${k}:${n}`).join(",")}>
            {t("met", { list: Object.entries(row.scores.met!).map(([k, n]) => `${metLabel(t, k)} ${n}`).join(", ") })}
          </p>
        )}
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12.5px]">
          {row.criteria.map((c) => (
            <li key={c.id} className={c.status === "pass" ? "text-good" : c.status === "fail" ? "text-bad" : "text-warn"} data-criterion={`${row.id}:${c.id}`} data-status={c.status}>
              {c.id}: {c.detail}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** What a colliding pose met, in the person's words: an obstacle keeps its id. */
const metLabel = (t: T, k: string) => ({ table: t("metTable"), base: t("metBase"), self: t("metSelf") })[k] ?? k;

const placeOf = (t: T, v: Vary) => ((v.field ?? "origin_mm") === "tip_mm" ? t("placeTip", { axis: v.axis }) : t(v.field === "offset_mm" ? "placeOffset" : "placeOrigin", { joint: v.joint ?? "", axis: v.axis }));

/** The values of one `<vary>` as a person types them: a list that reads as different numbers is taken, else it waits. */
function ValuesField({ label, values, disabled, onCommit }: { label: string; values: number[]; disabled: boolean; onCommit(v: number[]): void }) {
  const [draft, setDraft] = useState(values.join(", "));
  useEffect(() => {
    setDraft((d) => (parseValues(d)?.join(",") === values.join(",") ? d : values.join(", ")));
  }, [values]);
  return (
    <label className="flex flex-col gap-0.5 text-[11.5px]">
      <span className="text-muted">{label}</span>
      <input
        aria-label={label}
        className={fieldClass}
        value={draft}
        disabled={disabled}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = parseValues(e.target.value);
          if (v && new Set(v).size === v.length) onCommit(v);
        }}
      />
    </label>
  );
}

function ArmDesignPanel({ study, canEdit, patch, machine, t }: { study: Study; canEdit: boolean; patch: Patch; machine: MachineState; t: T }) {
  const tp = useTranslations("editors.study.panel");
  const definition = machine.phase === "ready" ? machine.definition : null;
  const joints = machine.phase === "ready" ? machine.model.joints.slice(0, machine.model.chain).map((j) => j.name) : [];
  const vary = study.vary ?? [], criteria = study.criteria ?? [], objectives = study.objectives ?? [], obstacles = study.obstacles ?? [];
  const w = study.workspace, p = study.payload;
  const points = w?.min && w.max && w.step && w.step > 0 ? workspacePoints({ min: w.min, max: w.max, step: w.step }).length : 0;
  const variants = vary.reduce((n, v) => n * v.values.length, vary.length ? 1 : 0);
  const written = definition ? valuesWritten(definition, study) : {};
  const setCriterion = (id: string, change: Record<string, unknown>) => patch((s) => ({ ...s, criteria: (s.criteria ?? []).map((x) => (x.id === id ? { ...x, ...change } : x)) }));
  const setObjective = (i: number, change: Record<string, unknown>) => patch((s) => ({ ...s, objectives: (s.objectives ?? []).map((x, k) => (k === i ? { ...x, ...change } : x)) }));
  const add = (label: string, action: string, onClick: () => void, disabled = false) =>
    canEdit && (
      <button type="button" className={iconButton} title={label} aria-label={label} data-action={action} disabled={disabled} onClick={onClick}>
        <Icons.Plus className="h-3.5 w-3.5" />
      </button>
    );
  const select = (label: string, value: string, options: [string, string][], onChange: (v: string) => void) => (
    <label className="flex min-w-0 flex-1 flex-col gap-0.5 text-[11.5px]">
      <span className="text-muted">{label}</span>
      <select aria-label={label} className={fieldClass} value={value} disabled={!canEdit} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="text-text flex h-full min-h-0 flex-col overflow-y-auto" data-study-panel="arm-design">
      <Group title={t("definition")}>
        <label className="flex flex-col gap-0.5 text-[11.5px]">
          <span className="text-muted">{t("part")}</span>
          <input aria-label={t("part")} className={fieldClass} placeholder={t("partHint")} value={study.part ?? ""} disabled={!canEdit} onChange={(e) => patch((s) => ({ ...s, part: e.target.value }))} />
        </label>
        <p className="text-muted m-0 text-[11.5px]" data-machine={machine.phase}>
          {machine.phase === "ready" ? t("machineIs", { name: machine.model.name, joints: joints.join(", ") }) : machine.phase === "reading" ? t("reading") : machine.phase === "error" ? machine.message : t("noMachine")}
        </p>
      </Group>

      <Group title={t("vary")} action={add(t("addVary"), "add-vary", () => patch((s) => addVary(s, definition)), !definition)}>
        {!vary.length && <p className="text-muted text-[12px]">{t("noVary")}</p>}
        {vary.map((v) => {
          const field = v.field ?? "origin_mm";
          return (
            <div key={v.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`vary#${v.id}`}>
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 text-[12.5px] font-medium">{v.id}</span>
                {canEdit && <DeleteButton t={tp} what={v.id} onDelete={() => patch((s) => ({ ...s, vary: (s.vary ?? []).filter((x) => x.id !== v.id) }))} />}
              </div>
              {select(t("fieldOf", { id: v.id }), field, VARY_FIELDS.map((f) => [f, fieldLabel(t, f)]), (f) => patch((s) => setVary(s, v.id, { field: f }, definition)))}
              <div className="flex gap-2">
                {field !== "tip_mm" && select(t("jointOf", { id: v.id }), v.joint ?? "", [...new Set([v.joint ?? "", ...joints])].filter(Boolean).map((j) => [j, j]), (j) => patch((s) => setVary(s, v.id, { joint: j }, definition)))}
                {select(t("axisOf", { id: v.id }), v.axis, AXES.map((a) => [a, a]), (a) => patch((s) => setVary(s, v.id, { axis: a }, definition)))}
              </div>
              <ValuesField label={t("valuesOf", { id: v.id })} values={v.values} disabled={!canEdit} onCommit={(values) => patch((s) => setVary(s, v.id, { values }, definition))} />
              {typeof written[v.id] === "number" && <p className="text-muted m-0 text-[11px]" data-written-value={written[v.id]}>{t("nowWritten", { place: placeOf(t, v), value: written[v.id]! })}</p>}
            </div>
          );
        })}
        {vary.length > 0 && <p className="text-muted m-0 text-[11px]" data-variants={variants}>{t("variants", { count: variants })}</p>}
      </Group>

      <Group title={t("workspace")} action={!w && add(t("addWorkspace"), "add-workspace", () => patch((s) => ({ ...s, workspace: { ...START_WORKSPACE } })))}>
        {!w ? (
          <p className="text-muted text-[12px]">{t("noWorkspace")}</p>
        ) : (
          <>
            {(["min", "max"] as const).map((f) => (
              <div key={f} className="flex gap-2">
                {AXES.map((a, i) => (
                  <NumberField key={a} label={t(f === "min" ? "minOf" : "maxOf", { axis: a })} unit="mm" value={w[f]?.[i]} disabled={!canEdit} onCommit={(n) => patch((s) => setWorkspace(s, f, n, i))} />
                ))}
              </div>
            ))}
            <NumberField label={t("step")} unit="mm" value={w.step} disabled={!canEdit} onCommit={(n) => n > 0 && patch((s) => setWorkspace(s, "step", n))} />
            <label className="flex items-center gap-1.5 text-[12px]">
              <input type="checkbox" checked={!!w.down} disabled={!canEdit} aria-label={t("down")} onChange={(e) => patch((s) => ({ ...s, workspace: { ...s.workspace, down: e.target.checked || undefined } }))} />
              <span>{t("down")}</span>
            </label>
            <p className={`m-0 text-[11px] ${points > MAX_POINTS ? "text-bad" : "text-muted"}`} data-points={points}>{t("points", { count: points })}</p>
          </>
        )}
      </Group>

      <Group title={t("payload")} action={!p && add(t("addPayload"), "add-payload", () => patch((s) => ({ ...s, payload: { ...START_PAYLOAD, gravity: [...START_PAYLOAD.gravity] } })))}>
        {!p ? (
          <p className="text-muted text-[12px]">{t("noPayload")}</p>
        ) : (
          <>
            <NumberField label={t("mass")} unit="kg" value={p.mass} disabled={!canEdit} onCommit={(n) => n >= 0 && patch((s) => setPayload(s, "mass", n))} />
            <div className="flex gap-2">
              {AXES.map((a, i) => (
                <NumberField key={a} label={t("gravityOf", { axis: a })} unit="m/s²" value={p.gravity?.[i]} disabled={!canEdit} onCommit={(n) => patch((s) => setPayload(s, "gravity", n, i))} />
              ))}
            </div>
          </>
        )}
      </Group>

      <Group title={t("obstacles")} action={add(t("addObstacle"), "add-obstacle", () => patch(addObstacle))}>
        {!obstacles.length && <p className="text-muted text-[12px]">{t("noObstacles")}</p>}
        {obstacles.map((o) => (
          <div key={o.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`obstacle#${o.id}`}>
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 text-[12.5px] font-medium">{o.id}</span>
              {canEdit && <DeleteButton t={tp} what={o.id} onDelete={() => patch((s) => ({ ...s, obstacles: (s.obstacles ?? []).filter((x) => x.id !== o.id) }))} />}
            </div>
            {(["min", "max"] as const).map((f) => (
              <div key={f} className="flex gap-2">
                {AXES.map((a, i) => (
                  <NumberField key={a} label={t(f === "min" ? "obstacleMinOf" : "obstacleMaxOf", { id: o.id, axis: a })} unit="mm" value={o[f]?.[i]} disabled={!canEdit} onCommit={(n) => patch((s) => setObstacle(s, o.id, f, n, i))} />
                ))}
              </div>
            ))}
            <label className="flex items-center gap-1.5 text-[12px]">
              <input type="checkbox" checked={typeof o.wall === "number"} disabled={!canEdit} aria-label={t("binOf", { id: o.id })} onChange={(e) => patch((s) => setObstacle(s, o.id, "wall", e.target.checked ? 4 : null))} />
              <span>{t("binOf", { id: o.id })}</span>
            </label>
            {typeof o.wall === "number" && <NumberField label={t("wallOf", { id: o.id })} unit="mm" value={o.wall} disabled={!canEdit} onCommit={(n) => n > 0 && patch((s) => setObstacle(s, o.id, "wall", n))} />}
          </div>
        ))}
      </Group>

      <Group title={tp("criteria")} action={add(tp("addCriterion"), "add-criterion", () => patch(addCriterion))}>
        {!criteria.length && <p className="text-muted text-[12px]">{tp("noCriteria")}</p>}
        {criteria.map((c) => (
          <div key={c.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`criterion#${c.id}`}>
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 text-[12.5px] font-medium">{c.id}</span>
              {canEdit && <DeleteButton t={tp} what={c.id} onDelete={() => patch((x) => ({ ...x, criteria: (x.criteria ?? []).filter((y) => y.id !== c.id) }))} />}
            </div>
            {select(t("quantityOf", { id: c.id }), c.quantity, QUANTITIES.map((q) => [q, quantityLabel(t, q)]), (q) => setCriterion(c.id, { quantity: q }))}
            <NumberField label={tp("limitOf", { id: c.id })} value={typeof c.limit === "number" ? c.limit : undefined} disabled={!canEdit} onCommit={(n) => n >= 0 && setCriterion(c.id, { limit: n })} />
            <p className="text-muted m-0 text-[11px]">{t(ARM_QUANTITIES[c.quantity as keyof typeof ARM_QUANTITIES]?.passes === "most" ? "atMost" : "atLeast", { unit: quantityUnit(t, c.quantity) })}</p>
          </div>
        ))}
      </Group>

      <Group title={t("objectives")} action={add(t("addObjective"), "add-objective", () => patch(addObjective), objectives.length >= QUANTITIES.length)}>
        {!objectives.length && <p className="text-muted text-[12px]">{t("noObjectives")}</p>}
        {objectives.map((o, i) => (
          <div key={`${o.quantity}-${i}`} className="bg-panel-2/60 flex items-end gap-1.5 rounded p-2" data-record={`objective#${o.quantity}`}>
            {select(t("objectiveQuantity", { n: i + 1 }), o.quantity, QUANTITIES.map((q) => [q, quantityLabel(t, q)]), (q) => setObjective(i, { quantity: q }))}
            {select(t("objectiveGoal", { n: i + 1 }), o.goal, [["max", t("goalMax")], ["min", t("goalMin")]], (g) => setObjective(i, { goal: g }))}
            {canEdit && <DeleteButton t={tp} what={o.quantity} onDelete={() => patch((x) => ({ ...x, objectives: (x.objectives ?? []).filter((_, k) => k !== i) }))} />}
          </div>
        ))}
        <p className="text-muted m-0 text-[11px]">{t("objectivesHint")}</p>
      </Group>
    </div>
  );
}
