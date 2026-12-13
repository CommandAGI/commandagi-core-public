"use client";
/**
 * A STEP-RESPONSE STUDY IN THE STUDY MODE (docs/formats.md § a step-response study): the tuning of a joint's servo on
 * the machine a device definition declares. The left rail is the study as a tree (the machine it names, each step, the
 * gains to try, the window, the criteria), each field one attribute of one element of the `.study.tsx`, written into
 * the code at once (StudyEditor `patch`). The middle is each step's response from the newest sweep, against its target
 * and settling band. The right rail is what the study lacks, then the verdict, every criterion and check.
 *
 * **Run** steps the machine in the page (adapters/step-response-run.js: the servo model of the definition's dynamics,
 * no kernel) and writes the runs beside the study: one per step, whose stream is the unit's channel, and the sweep.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Icons } from "@commandagi/ui";
import { FocusFrame } from "@commandagi/appkit-ui";
import type { PanelControl } from "@commandagi/appkit-ui/regions/panelActions";
import { runCodeDocument } from "@commandagi/document/code/documents";
import { runInWorker } from "@commandagi/document/code";
import { robotModel, type RobotModel } from "@commandagi/world/sim-robots.js";
import { addTuneBounds, setTuneBound, studyProblems, tuneStep, type CheckRecord } from "@commandagi/world/studies.js";
import { kernelFile } from "@commandagi/world/kernels.js";
import { runStepResponseSweep, stepMachine, type StepMachine } from "@commandagi/adapters/step-response-run.js";
import { nextId, studyIds, STEP_QUANTITY_UNITS, type Study } from "./model";
import { DeleteButton, Group, NumberField, fieldClass } from "./StudyPanel";
import { StudyResults, type SweepEvidence } from "./StudyResults";
import { useTranslations } from "./messages";
import { studySink } from "./sink";

type Patch = (update: (s: Study) => Study) => void;
type T = ReturnType<typeof useTranslations>;
const smallButton = "text-text-soft hover:bg-panel-2 hover:text-text inline-flex items-center gap-1 rounded px-2 py-1 text-[12px] disabled:cursor-not-allowed disabled:opacity-40";
const QUANTITIES = Object.keys(STEP_QUANTITY_UNITS);

/** What a step-response sweep wrote beyond the contract: each step's measures and its response, thinned for the plot. */
export interface StepEvidence extends SweepEvidence {
  steps?: { id: string; joint: string; from: number; to: number; start: number; run: string; response: [number, number][] }[];
  window?: { duration: number; dt: number; band: number };
}
type MachineState = { phase: "none" } | { phase: "reading" } | { phase: "error"; message: string } | { phase: "ready"; machine: StepMachine; model: RobotModel };

const decode = (b: ArrayBuffer | null) => (b ? new TextDecoder().decode(b) : null);

export interface StepResponseStudyProps {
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
  /** The study's code: settled before a run, its text's content id kept in the sweep. */
  code: { settled(): Promise<unknown>; text(): string };
  /** The code's banners (a problem running it, an edit it cannot say), as the study mode shows them. */
  banners: ReactNode;
  sweep: { sweep: SweepEvidence; id: string } | null;
  loadSweep(): Promise<void>;
}

export function StepResponseStudy(props: StepResponseStudyProps) {
  const { study, fileName, canEdit, patch, readSibling, writeSibling, appendSibling, studies, code, sweep, loadSweep } = props;
  const t = useTranslations("editors.study.stepResponse");
  const ts = useTranslations("editors.study.studyEditor");
  const [machine, setMachine] = useState<MachineState>({ phase: "none" });
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  // ─── The machine the study names: a definition, or a unit of a world (with its calibration) ───────────────────
  const read = useCallback(
    async (ref: string) => {
      const text = decode(await readSibling(ref).catch(() => null));
      if (text === null) throw new Error(t("notFound", { ref }));
      const declared = await runCodeDocument(ref.split("/").pop() ?? ref, text, runInWorker);
      if (!declared.doc) throw new Error(t("declaresNothing", { ref }));
      return declared.doc;
    },
    [readSibling, t],
  );
  useEffect(() => {
    let live = true;
    if (!study.part) return setMachine({ phase: "none" });
    setMachine({ phase: "reading" });
    // A typed ref settles before it is read.
    const timer = setTimeout(() => {
      void stepMachine(study.part, read).then(
        (m) => {
          if (!live) return;
          try {
            setMachine({ phase: "ready", machine: m, model: robotModel(m.definition, m.deviceRef) });
          } catch (e) {
            setMachine({ phase: "error", message: e instanceof Error ? e.message : String(e) });
          }
        },
        (e: unknown) => live && setMachine({ phase: "error", message: e instanceof Error ? e.message : String(e) }),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [study.part, read]);
  const model = machine.phase === "ready" ? machine.model : null;
  const joints = useMemo(() => (model ? model.joints.map((j) => j.name) : []), [model]);

  const problems: CheckRecord[] = useMemo(() => {
    const list = studyProblems(study, [], { machine: model ?? undefined });
    if (machine.phase === "error") list.push({ id: "machine", status: "fail", detail: machine.message });
    return list;
  }, [study, model, machine]);
  const blocking = problems.some((p) => p.status === "fail") || machine.phase !== "ready";

  const run = useCallback(async () => {
    if (machine.phase !== "ready") return;
    if (!studies || !writeSibling) {
      setFailure(t("runUnavailable"));
      return;
    }
    setRunning(true);
    setFailure(null);
    try {
      await code.settled();
      const name = fileName.split("/").pop() ?? fileName;
      const deviceText = decode(await readSibling(machine.machine.deviceRef).catch(() => null)) ?? "";
      const inputs = { study: { ref: name, id: (await kernelFile(code.text())).id }, part: { ref: study.part, id: (await kernelFile(deviceText)).id } };
      await runStepResponseSweep(studySink({ writeSibling, ...(appendSibling ? { appendSibling } : {}) }), {
        study,
        studyRef: `../../${name}`,
        name,
        machine: machine.machine,
        principal: studies.principal(),
        replica: studies.replica,
        inputs,
      });
      await loadSweep();
    } catch (e) {
      setFailure(ts("runFailed", { reason: e instanceof Error ? e.message : String(e) }));
    } finally {
      setRunning(false);
    }
  }, [machine, studies, writeSibling, appendSibling, code, fileName, readSibling, study, loadSweep, t, ts]);

  const headerActions: PanelControl[] = useMemo(
    () =>
      canEdit
        ? [{ id: "run", label: running ? ts("running") : ts("run"), hint: t("runHint"), icon: <Icons.Play className="h-4 w-4" />, emphasis: "primary", disabled: running || blocking, onSelect: () => void run() }]
        : [],
    [canEdit, running, blocking, run, t, ts],
  );

  return (
    <FocusFrame
      fileName={fileName}
      kind={ts("kind")}
      onExit={props.onClose}
      onRename={canEdit ? props.onRename : undefined}
      headerActions={headerActions}
      left={<StepResponsePanel study={study} canEdit={canEdit} patch={patch} machine={machine} joints={joints} t={t} />}
      leftLabel={ts("studyRail")}
      leftIcon="chart"
      right={<StudyResults problems={problems} progress={[]} running={running} sweep={sweep?.sweep ?? null} sweepId={sweep?.id ?? null} />}
    >
      <div className="flex h-full min-h-0 flex-col" data-mode="study" data-study-kind="step-response">
        {props.banners}
        {failure && (
          <div role="alert" className="border-line bg-bad-soft/40 text-bad flex shrink-0 items-start gap-2 border-b px-3 py-2 text-[13px] leading-5">
            <Icons.Alert className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1" data-run-failure="">{failure}</span>
            <button type="button" onClick={() => setFailure(null)} className="text-bad/70 hover:text-bad shrink-0" aria-label={ts("dismiss")}>
              <Icons.X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <ResponsePlots t={t} evidence={(sweep?.sweep as StepEvidence | undefined) ?? null} />
        </div>
      </div>
    </FocusFrame>
  );
}

function StepResponsePanel({ study, canEdit, patch, machine, joints, t }: { study: Study; canEdit: boolean; patch: Patch; machine: MachineState; joints: string[]; t: T }) {
  const tp = useTranslations("editors.study.panel");
  const steps = study.steps ?? [], gains = study.gains ?? [], tune = study.tune ?? [], criteria = study.criteria ?? [];
  const model = machine.phase === "ready" ? machine.model : null;
  const jointOf = (name: string) => model?.joints.find((j) => j.name === name);
  const setStep = (id: string, change: Record<string, unknown>) => patch((s) => ({ ...s, steps: (s.steps ?? []).map((x) => (x.id === id ? { ...x, ...change } : x)) }));
  const setGains = (joint: string, change: Record<string, unknown>) => patch((s) => ({ ...s, gains: (s.gains ?? []).map((x) => (x.joint === joint ? { ...x, ...change } : x)) }));
  // A bound that would not be valid ([low, high], kp above 0, kv at least 0) is not taken: the code is never written one.
  const setBound = (joint: string, field: "kp" | "kv", index: 0 | 1, n: number) => patch((s) => { const next = setTuneBound(s.tune, joint, field, index, n); return next ? { ...s, tune: next } : s; });
  const untuned = (s: Study) => [...new Set((s.steps ?? []).map((x) => x.joint))].find((j) => !(s.tune ?? []).some((x) => x.joint === j)) ?? firstJoint;
  const setCriterion = (id: string, change: Record<string, unknown>) => patch((s) => ({ ...s, criteria: (s.criteria ?? []).map((x) => (x.id === id ? { ...x, ...change } : x)) }));
  const ids = (s: Study) => [...studyIds(s), ...(s.steps ?? []).map((x) => x.id)];
  const firstJoint = joints[0] ?? "";
  const ungained = (s: Study) => [...new Set((s.steps ?? []).map((x) => x.joint))].find((j) => !(s.gains ?? []).some((g) => g.joint === j)) ?? firstJoint;
  return (
    <div className="text-text flex h-full min-h-0 flex-col overflow-y-auto" data-study-panel="step-response">
      <Group title={t("machine")}>
        <label className="flex flex-col gap-0.5 text-[11.5px]">
          <span className="text-muted">{t("part")}</span>
          <input aria-label={t("part")} className={fieldClass} placeholder={t("partHint")} value={study.part ?? ""} disabled={!canEdit} onChange={(e) => patch((s) => ({ ...s, part: e.target.value }))} />
        </label>
        <p className="text-muted m-0 text-[11.5px]" data-machine={machine.phase}>
          {machine.phase === "ready"
            ? t("machineIs", { name: machine.model.name, joints: joints.join(", ") })
            : machine.phase === "reading"
              ? t("reading")
              : machine.phase === "error"
                ? machine.message
                : t("noMachine")}
        </p>
        {machine.phase === "ready" && machine.machine.calibrationRef && <p className="text-muted m-0 text-[11.5px]" data-calibration={machine.machine.calibrationRef}>{t("calibratedBy", { file: machine.machine.calibrationRef })}</p>}
      </Group>

      <Group
        title={t("steps")}
        action={
          canEdit && (
            <button
              type="button"
              className={smallButton}
              disabled={!firstJoint}
              onClick={() => {
                const j = jointOf(firstJoint);
                const from = j ? +Math.min(j.hi, Math.max(j.lo, 0)).toFixed(3) : 0;
                const to = j ? +Math.min(j.hi, from + 0.2).toFixed(3) : 0.2;
                patch((s) => ({ ...s, steps: [...(s.steps ?? []), { id: nextId("step", ids(s)), joint: firstJoint, from, to }] }));
              }}
            >
              <Icons.Plus className="h-3.5 w-3.5" /> {t("addStep")}
            </button>
          )
        }
      >
        {!steps.length && <p className="text-muted text-[12px]">{t("noSteps")}</p>}
        {steps.map((s) => {
          const j = jointOf(s.joint);
          return (
            <div key={s.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`step#${s.id}`}>
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 text-[12.5px] font-medium">{s.id}</span>
                {canEdit && <DeleteButton t={tp} what={s.id} onDelete={() => patch((x) => ({ ...x, steps: (x.steps ?? []).filter((y) => y.id !== s.id) }))} />}
              </div>
              <label className="flex flex-col gap-0.5 text-[11.5px]">
                <span className="text-muted">{t("jointOf", { id: s.id })}</span>
                <select aria-label={t("jointOf", { id: s.id })} className={fieldClass} value={s.joint} disabled={!canEdit} onChange={(e) => setStep(s.id, { joint: e.target.value })}>
                  {[...new Set([s.joint, ...joints])].map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </label>
              <div className="flex gap-2">
                <NumberField label={t("fromOf", { id: s.id })} unit="rad" value={s.from} disabled={!canEdit} onCommit={(n) => setStep(s.id, { from: n })} />
                <NumberField label={t("toOf", { id: s.id })} unit="rad" value={s.to} disabled={!canEdit} onCommit={(n) => setStep(s.id, { to: n })} />
              </div>
              {j && <p className="text-muted m-0 text-[11px]">{t("rangeIs", { lo: j.lo.toFixed(3), hi: j.hi.toFixed(3), kp: j.kp, kv: j.kv })}</p>}
            </div>
          );
        })}
      </Group>

      <Group
        title={t("gains")}
        action={
          canEdit && (
            <button type="button" className={smallButton} disabled={!firstJoint} onClick={() => patch((s) => { const joint = ungained(s), j = jointOf(joint); return (s.gains ?? []).some((g) => g.joint === joint) ? s : { ...s, gains: [...(s.gains ?? []), { joint, kp: j?.kp ?? 1, kv: j?.kv ?? 0 }] }; })}>
              <Icons.Plus className="h-3.5 w-3.5" /> {t("addGains")}
            </button>
          )
        }
      >
        {!gains.length && <p className="text-muted text-[12px]">{t("noGains")}</p>}
        {gains.map((g) => (
          <div key={g.joint} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`gains#${g.joint}`}>
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 text-[12.5px] font-medium">{g.joint}</span>
              {canEdit && <DeleteButton t={tp} what={g.joint} onDelete={() => patch((x) => ({ ...x, gains: (x.gains ?? []).filter((y) => y.joint !== g.joint) }))} />}
            </div>
            <div className="flex gap-2">
              <NumberField label={t("kpOf", { joint: g.joint })} unit="N·m/rad" value={g.kp} disabled={!canEdit} onCommit={(n) => n > 0 && setGains(g.joint, { kp: n })} />
              <NumberField label={t("kvOf", { joint: g.joint })} unit="N·m·s/rad" value={g.kv} disabled={!canEdit} onCommit={(n) => n >= 0 && setGains(g.joint, { kv: n })} />
            </div>
          </div>
        ))}
      </Group>

      <Group
        title={t("tune")}
        action={
          canEdit && (
            <button
              type="button"
              className={smallButton}
              disabled={!firstJoint}
              title={t("addTune")}
              aria-label={t("addTune")}
              data-action="add-tune"
              onClick={() => patch((s) => { const joint = untuned(s), g = (s.gains ?? []).find((x) => x.joint === joint), j = jointOf(joint); return { ...s, tune: addTuneBounds(s.tune, joint, { kp: g?.kp ?? j?.kp, kv: g?.kv ?? j?.kv }) }; })}
            >
              <Icons.Plus className="h-3.5 w-3.5" />
            </button>
          )
        }
      >
        {!tune.length && <p className="text-muted text-[12px]">{t("noTune")}</p>}
        {tune.map((x) => (
          <div key={x.joint} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`tune#${x.joint}`}>
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 text-[12.5px] font-medium">{x.joint}</span>
              {canEdit && <DeleteButton t={tp} what={x.joint} onDelete={() => patch((y) => ({ ...y, tune: (y.tune ?? []).filter((z) => z.joint !== x.joint) }))} />}
            </div>
            {(["kp", "kv"] as const).map((f) => {
              const range = x[f];
              if (!range) return null;
              const step = tuneStep(range, f);
              return (
                <div key={f} className="flex flex-col gap-0.5" data-tune-gain={`${x.joint}.${f}`}>
                  <div className="flex gap-2">
                    <NumberField label={t("lowOf", { joint: x.joint, gain: f })} unit={f === "kp" ? "N·m/rad" : "N·m·s/rad"} value={range[0]} disabled={!canEdit} onCommit={(n) => setBound(x.joint, f, 0, n)} />
                    <NumberField label={t("highOf", { joint: x.joint, gain: f })} unit={f === "kp" ? "N·m/rad" : "N·m·s/rad"} value={range[1]} disabled={!canEdit} onCommit={(n) => setBound(x.joint, f, 1, n)} />
                  </div>
                  <p className="text-muted m-0 text-[11px]" data-tune-step="">
                    {step === null ? t("tuneInvalid") : f === "kp" ? t("stepRatio", { step }) : t("stepDifference", { step })}
                  </p>
                </div>
              );
            })}
          </div>
        ))}
        <p className="text-muted m-0 text-[11px]">{t("tuneHint")}</p>
      </Group>

      <Group title={t("response")}>
        <div className="flex gap-2">
          <NumberField label={t("duration")} unit="s" value={study.response?.duration} disabled={!canEdit} onCommit={(n) => n > 0 && patch((s) => ({ ...s, response: { ...s.response, duration: n } }))} />
          <NumberField label={t("dt")} unit="s" value={study.response?.dt} disabled={!canEdit} onCommit={(n) => n > 0 && patch((s) => ({ ...s, response: { ...s.response, dt: n } }))} />
        </div>
        <NumberField label={t("band")} value={study.response?.band} disabled={!canEdit} onCommit={(n) => n > 0 && patch((s) => ({ ...s, response: { ...s.response, band: n } }))} />
        <p className="text-muted m-0 text-[11px]">{t("responseHint")}</p>
      </Group>

      <Group
        title={tp("criteria")}
        action={
          canEdit && (
            <button type="button" className={smallButton} onClick={() => patch((s) => ({ ...s, criteria: [...(s.criteria ?? []), { id: nextId("criterion", ids(s)), quantity: "overshoot", limit: 10 }] }))}>
              <Icons.Plus className="h-3.5 w-3.5" /> {tp("addCriterion")}
            </button>
          )
        }
      >
        {!criteria.length && <p className="text-muted text-[12px]">{tp("noCriteria")}</p>}
        {criteria.map((c) => (
          <div key={c.id} className="bg-panel-2/60 flex flex-col gap-1.5 rounded p-2" data-record={`criterion#${c.id}`}>
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 text-[12.5px] font-medium">{c.id}</span>
              {canEdit && <DeleteButton t={tp} what={c.id} onDelete={() => patch((x) => ({ ...x, criteria: (x.criteria ?? []).filter((y) => y.id !== c.id) }))} />}
            </div>
            <label className="flex flex-col gap-0.5 text-[11.5px]">
              <span className="text-muted">{t("quantityOf", { id: c.id })}</span>
              <select aria-label={t("quantityOf", { id: c.id })} className={fieldClass} value={c.quantity} disabled={!canEdit} onChange={(e) => setCriterion(c.id, { quantity: e.target.value })}>
                {QUANTITIES.map((q) => (
                  <option key={q} value={q}>{t(`${q}`)}</option>
                ))}
              </select>
            </label>
            <NumberField label={tp("limitOf", { id: c.id })} unit={STEP_QUANTITY_UNITS[c.quantity]} value={typeof c.limit === "number" ? c.limit : undefined} disabled={!canEdit} onCommit={(n) => n >= 0 && setCriterion(c.id, { limit: n })} />
            <label className="flex flex-col gap-0.5 text-[11.5px]">
              <span className="text-muted">{t("stepOf", { id: c.id })}</span>
              <select aria-label={t("stepOf", { id: c.id })} className={fieldClass} value={c.step ?? ""} disabled={!canEdit} onChange={(e) => setCriterion(c.id, { step: e.target.value || undefined })}>
                <option value="">{t("everyStep")}</option>
                {steps.map((s) => (
                  <option key={s.id} value={s.id}>{s.id}</option>
                ))}
              </select>
            </label>
          </div>
        ))}
      </Group>
    </div>
  );
}

/** Each step's response from the newest sweep: the angle against time, its target and the settling band around it. */
function ResponsePlots({ t, evidence }: { t: T; evidence: StepEvidence | null }) {
  const steps = evidence?.steps ?? [];
  if (!steps.length) return <p className="text-muted text-[13px]" data-step-plots="0">{t("noResponse")}</p>;
  const W = 520, H = 220, pad = { l: 56, r: 12, t: 12, b: 28 };
  const band = evidence?.window?.band ?? 0.02;
  return (
    <div className="flex flex-col gap-4" data-step-plots={steps.length}>
      {steps.map((s) => {
        const pts = s.response;
        const tol = band * Math.abs(s.to - s.start);
        const qs = pts.map((p) => p[1]);
        let lo = Math.min(...qs, s.start, s.to - tol), hi = Math.max(...qs, s.to + tol);
        const span = hi - lo || 1;
        lo -= span * 0.08;
        hi += span * 0.08;
        const tEnd = pts.at(-1)?.[0] ?? 1;
        const x = (v: number) => pad.l + (v / tEnd) * (W - pad.l - pad.r);
        const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
        const line = pts.map((p) => `${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
        const criteria = (evidence?.criteria ?? []).filter((c) => c.step === s.id);
        return (
          <figure key={s.id} className="m-0" data-step-plot={s.id}>
            <figcaption className="text-text-soft mb-1 text-[12.5px]">{t("plotCaption", { id: s.id, joint: s.joint, from: s.from, to: s.to })}</figcaption>
            <svg viewBox={`0 0 ${W} ${H}`} className="bg-panel border-line w-full max-w-[640px] rounded border" role="img" aria-label={t("plotLabel", { id: s.id })}>
              <rect x={pad.l} y={y(s.to + tol)} width={W - pad.l - pad.r} height={Math.max(1, y(s.to - tol) - y(s.to + tol))} className="fill-good/15" />
              <line x1={pad.l} x2={W - pad.r} y1={y(s.to)} y2={y(s.to)} className="stroke-good" strokeDasharray="4 3" />
              <polyline points={line} fill="none" className="stroke-accent" strokeWidth={1.6} />
              <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} className="stroke-line" />
              <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="stroke-line" />
              <text x={pad.l - 4} y={y(hi - (hi - lo) * 0.08) + 4} textAnchor="end" className="fill-muted text-[10px]">{(hi - (hi - lo) * 0.08).toFixed(3)}</text>
              <text x={pad.l - 4} y={y(lo + (hi - lo) * 0.08) + 4} textAnchor="end" className="fill-muted text-[10px]">{(lo + (hi - lo) * 0.08).toFixed(3)}</text>
              <text x={pad.l} y={H - 8} className="fill-muted text-[10px]">0</text>
              <text x={W - pad.r} y={H - 8} textAnchor="end" className="fill-muted text-[10px]">{t("seconds", { s: tEnd })}</text>
            </svg>
            {criteria.length > 0 && (
              <ul className="m-0 mt-1 flex list-none flex-wrap gap-x-3 p-0 text-[12px]">
                {criteria.map((c) => (
                  <li key={c.id} className={c.status === "pass" ? "text-good" : c.status === "fail" ? "text-bad" : "text-warn"} data-step-criterion={`${s.id}:${c.id}`} data-status={c.status}>
                    {c.id}: {c.detail}
                  </li>
                ))}
              </ul>
            )}
          </figure>
        );
      })}
    </div>
  );
}
