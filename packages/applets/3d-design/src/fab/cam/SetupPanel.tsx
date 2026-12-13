"use client";
/**
 * THE SOLID, THE STOCK AND THE MACHINE — what is being cut, what it is being cut out of, and what is
 * doing the cutting.
 *
 * The left rail is the question the toolpath in the centre answers. Five facts, and each one is here
 * rather than on an operation because it does not change when the operation does:
 *
 *   - **the solid** — a `.step`. `POST /fab/cam` reads raw STEP bytes, so this is literally the file the
 *     engine receives, and saying so is the difference between a picker and a mystery.
 *   - **the design** — the `.3d.tsx` that STEP came from. Not needed to machine; needed to RECORD, because
 *     a job is captured as a run over a design pinned by digest. Absent is a legitimate state and
 *     the consequence is spelled out here rather than discovered in the job's response.
 *   - **the stock** — one billet is one alloy. The material is what makes a feeds recommendation
 *     possible at all, so it sits at the top of the rail and not in a preference.
 *   - **the part's footprint** — see `CamPart`. Stated, because the STEP is opaque bytes on their way to
 *     a Lambda and reading a b-rep in the browser is a 63 MB dependency this surface has no other use
 *     for. It is what the tab planner and the adaptive engine are measured against.
 *   - **the machine** — its controller, and its three ceilings. The controller decides what DIALECT
 *     comes out; the ceilings decide whether a recommendation is one this shop can actually run.
 *
 * Nothing in this rail is auto-filled from a name match or a "most recent" heuristic. Two of the five are
 * pins that make a run reproducible, and a pin somebody did not place is not a pin.
 */
import type { ReactNode } from "react";
import { Button, Chip, Icons, Input, Select } from "@commandagi/ui";
import { CAM_POSTS, problemsFor, type CamProblem } from "@commandagi/fab/cam/cam-params";
import { STOCK_MATERIALS } from "@commandagi/fab/cam/feeds";
import type { CamDoc, CamMachine, CamMachineLimits, CamPart, CamStock } from "@commandagi/fab/cam/doc";
import { ProblemText } from "./ProblemText";
import { useTranslations } from "./messages";
import type { PickRole } from "./PickFileSheet";

type T = ReturnType<typeof useTranslations>;

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="border-line border-b px-3 py-4 last:border-b-0">
      <h3 className="text-text text-[13px] font-semibold uppercase tracking-wide">{title}</h3>
      {hint && <p className="text-muted mt-1 text-[11px] leading-4">{hint}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

/** A read-only figure: a ceiling the machine declares. */
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted text-[12px] leading-4">{label}</span>
      <span className="text-text shrink-0 text-[13px] tabular-nums">{value}</span>
    </div>
  );
}

/** A chosen file, or the absence of one, plus the control that changes it. */
function FileRow({
  name,
  emptyLabel,
  chooseLabel,
  changeLabel,
  disabled,
  onChoose,
  onClear,
  clearLabel,
}: {
  name: string | null;
  emptyLabel: string;
  chooseLabel: string;
  changeLabel: string;
  disabled: boolean;
  onChoose: () => void;
  onClear?: () => void;
  clearLabel?: string;
}) {
  return (
    <div className="space-y-2">
      <p
        className={`truncate text-[14px] ${name ? "text-text" : "text-muted"}`}
        title={name ?? undefined}
      >
        {name ?? emptyLabel}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="md"
          variant={name ? "secondary" : "primary"}
          disabled={disabled}
          onClick={onChoose}
        >
          {name ? changeLabel : chooseLabel}
        </Button>
        {name && onClear && clearLabel && (
          <Button size="md" variant="ghost" disabled={disabled} onClick={onClear}>
            {clearLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * A number that may legitimately be EMPTY — a machine ceiling nobody stated, a thickness nobody
 * measured. Empty is not zero and it is not a default: an unstated ceiling is not enforced, and is not
 * quietly assumed either, exactly as `MachineLimits` says.
 */
function NullableNumber({
  t,
  label,
  hint,
  unit,
  field,
  value,
  step,
  min,
  problems,
  disabled,
  onChange,
}: {
  t: T;
  label: string;
  hint?: string;
  unit: string;
  field: string;
  value: number | null;
  step: number;
  min: number;
  problems: readonly CamProblem[];
  disabled: boolean;
  onChange: (v: number | null) => void;
}) {
  const mine = problemsFor(problems, field);
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-text-soft text-[13px]">{label}</span>
        {value === null && <span className="text-muted shrink-0 text-[11px]">{t("unstated")}</span>}
      </span>
      {hint && <span className="text-muted mt-0.5 block text-[11px] leading-4">{hint}</span>}
      <span className="mt-1.5 flex items-center gap-2">
        <Input
          type="number"
          inputMode="decimal"
          value={value === null ? "" : String(value)}
          min={min}
          step={step}
          disabled={disabled}
          aria-invalid={mine.length > 0}
          onChange={(e) => {
            const raw = e.target.value;
            // Cleared BY HAND means "unstated" again. Anything else goes through as typed — including a
            // half-finished number, which becomes NaN and is reported rather than dropped, so the field
            // never silently disagrees with what you see.
            onChange(raw === "" ? null : Number(raw));
          }}
          className="h-11 flex-1"
        />
        <span className="text-muted w-16 shrink-0 text-[12px]">{unit}</span>
      </span>
      {mine.map((p, i) => (
        <ProblemText key={i} problem={p} />
      ))}
    </label>
  );
}

export interface SetupPanelProps {
  doc: CamDoc;
  canEdit: boolean;
  /** Problems about the MACHINE's own fields, plus anything the Worker said about `post`. */
  problems: readonly CamProblem[];
  /** The unit the setup runs on and the machine its device definition declares (`camMachineOf`), or why that
   *  definition could not be read. Null when the setup names no unit. */
  machineFrom?: { unit: string; ref: string; limits?: CamMachineLimits; error?: string } | null;
  onPick: (role: PickRole) => void;
  onClearDesign: () => void;
  onChangeStock: (patch: Partial<CamStock>) => void;
  onChangePart: (part: CamPart | null) => void;
  onChangeMachine: (patch: Partial<CamMachine>) => void;
}

export function SetupPanel({
  doc,
  canEdit,
  problems,
  machineFrom,
  onPick,
  onClearDesign,
  onChangeStock,
  onChangePart,
  onChangeMachine,
}: SetupPanelProps) {
  const t = useTranslations("editors.cam.setupPanel");
  const disabled = !canEdit;
  const postProblems = problemsFor(problems, "post");

  /** Editing one axis of a footprint that may not exist yet. The other axis defaults to the same
   *  number rather than to zero: a square is a far likelier intent than a part with no width. */
  const setFootprint = (axis: "footprintXMm" | "footprintYMm", v: number | null) => {
    if (v === null) {
      onChangePart(null);
      return;
    }
    const base = doc.part ?? { footprintXMm: v, footprintYMm: v, atXMm: 0, atYMm: 0 };
    onChangePart({ ...base, [axis]: v });
  };
  /** Where the footprint sits on the stock (work frame). Only meaningful once a footprint is stated. */
  const setAt = (axis: "atXMm" | "atYMm", v: number | null) => {
    if (!doc.part) return;
    onChangePart({ ...doc.part, [axis]: v ?? 0 });
  };

  return (
    <>
      <Group title={t("sourceTitle")} hint={t("sourceHint")}>
        <FileRow
          name={doc.source?.name ?? null}
          emptyLabel={t("noSource")}
          chooseLabel={t("chooseSource")}
          changeLabel={t("change")}
          disabled={disabled}
          onChoose={() => onPick("source")}
        />
      </Group>

      <Group title={t("designTitle")} hint={t("designHint")}>
        <FileRow
          name={doc.design?.name ?? null}
          emptyLabel={t("noDesign")}
          chooseLabel={t("chooseDesign")}
          changeLabel={t("change")}
          clearLabel={t("clearDesign")}
          disabled={disabled}
          onChoose={() => onPick("design")}
          onClear={onClearDesign}
        />
        {!doc.design && (
          // `warn`, not `bad`: nothing here is broken and the job will run. What is lost is the
          // recording, and it is lost silently and permanently — exactly the shape of thing that has to
          // be said BEFORE the job rather than in its response.
          <p className="text-warn text-[12px] leading-4">{t("noDesignConsequence")}</p>
        )}
      </Group>

      <Group title={t("stockTitle")} hint={t("stockHint")}>
        <div>
          <span className="text-text-soft block text-[13px]">{t("material")}</span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {STOCK_MATERIALS.map((m) => (
              <Chip
                key={m.id}
                selected={doc.stock.materialId === m.id}
                disabled={disabled}
                onClick={() => onChangeStock({ materialId: m.id })}
                className="h-11 disabled:opacity-50"
              >
                {t(`materialName.${m.id}`)}
              </Chip>
            ))}
          </div>
        </div>
        <NullableNumber
          t={t}
          label={t("thickness")}
          hint={t("thicknessHint")}
          unit={t("unitMm")}
          field="stockThicknessMm"
          value={doc.stock.thicknessMm}
          step={0.5}
          min={0}
          problems={problems}
          disabled={disabled}
          onChange={(v) => onChangeStock({ thicknessMm: v })}
        />
        <NullableNumber
          t={t}
          label={t("stockX")}
          hint={t("stockSizeHint")}
          unit={t("unitMm")}
          field="stockXMm"
          value={doc.stock.xMm}
          step={1}
          min={0}
          problems={problems}
          disabled={disabled}
          onChange={(v) => onChangeStock({ xMm: v })}
        />
        <NullableNumber
          t={t}
          label={t("stockY")}
          unit={t("unitMm")}
          field="stockYMm"
          value={doc.stock.yMm}
          step={1}
          min={0}
          problems={problems}
          disabled={disabled}
          onChange={(v) => onChangeStock({ yMm: v })}
        />
      </Group>

      <Group title={t("partTitle")} hint={t("partHint")}>
        <NullableNumber
          t={t}
          label={t("footprintX")}
          unit={t("unitMm")}
          field="footprintXMm"
          value={doc.part?.footprintXMm ?? null}
          step={1}
          min={0}
          problems={problems}
          disabled={disabled}
          onChange={(v) => setFootprint("footprintXMm", v)}
        />
        <NullableNumber
          t={t}
          label={t("footprintY")}
          unit={t("unitMm")}
          field="footprintYMm"
          value={doc.part?.footprintYMm ?? null}
          step={1}
          min={0}
          problems={problems}
          disabled={disabled}
          onChange={(v) => setFootprint("footprintYMm", v)}
        />
        {doc.part && (
          <>
            <NullableNumber
              t={t}
              label={t("footprintAtX")}
              hint={t("footprintAtHint")}
              unit={t("unitMm")}
              field="atXMm"
              value={doc.part.atXMm}
              min={-10000}
              step={1}
              problems={problems}
              disabled={disabled}
              onChange={(v) => setAt("atXMm", v)}
            />
            <NullableNumber
              t={t}
              label={t("footprintAtY")}
              unit={t("unitMm")}
              field="atYMm"
              value={doc.part.atYMm}
              min={-10000}
              step={1}
              problems={problems}
              disabled={disabled}
              onChange={(v) => setAt("atYMm", v)}
            />
          </>
        )}
        {doc.part && <p className="text-muted text-[11px] leading-4">{t("partApproximate")}</p>}
      </Group>

      <Group title={t("machineTitle")} hint={t("machineHint")}>
        <label className="block">
          <span className="text-text-soft block text-[13px]">{t("post")}</span>
          <span className="text-muted mt-0.5 block text-[11px] leading-4">{t("postHint")}</span>
          <Select
            className="mt-1.5 h-11 w-full"
            value={doc.machine.post}
            placeholder={t("post")}
            disabled={disabled}
            aria-label={t("post")}
            /* The labels are controller and product names and stay English — see ui/messages.ts. */
            options={CAM_POSTS.map((p) => ({ value: p.id, label: p.label }))}
            onChange={(v) => onChangeMachine({ post: v })}
          />
          {postProblems.map((p, i) => (
            <ProblemText key={i} problem={p} />
          ))}
        </label>
        {problemsFor(problems, "travelMm").map((p, i) => (
          <ProblemText key={`travel-${i}`} problem={p} />
        ))}

        <NullableNumber
          t={t}
          label={t("maxRpm")}
          hint={t("maxRpmHint")}
          unit={t("unitRpm")}
          field="maxSpindleRpm"
          value={doc.machine.maxSpindleRpm}
          step={500}
          min={100}
          problems={problems}
          disabled={disabled}
          onChange={(v) => onChangeMachine({ maxSpindleRpm: v })}
        />
        <NullableNumber
          t={t}
          label={t("maxFeed")}
          unit={t("unitMmPerMin")}
          field="maxFeedMmPerMin"
          value={doc.machine.maxFeedMmPerMin}
          step={100}
          min={1}
          problems={problems}
          disabled={disabled}
          onChange={(v) => onChangeMachine({ maxFeedMmPerMin: v })}
        />
        <NullableNumber
          t={t}
          label={t("spindlePower")}
          hint={t("spindlePowerHint")}
          unit={t("unitKw")}
          field="spindlePowerKw"
          value={doc.machine.spindlePowerKw}
          step={0.1}
          min={0.05}
          problems={problems}
          disabled={disabled}
          onChange={(v) => onChangeMachine({ spindlePowerKw: v })}
        />

        {/* The ceilings the machine itself declares. Empty fields above are filled by these: a stated number always
            wins, and an empty one means "whatever this machine is" rather than zero (docs/devices.md). */}
        {machineFrom && (
          <div
            className="border-line bg-panel-2 space-y-2 rounded-md border p-2.5"
            data-cam-machine-of={machineFrom.ref}
          >
            <p className="text-muted text-[11px] leading-4" title={machineFrom.unit}>
              {t("machineFrom")}
            </p>
            {machineFrom.error ? (
              <p className="text-bad text-[12px] leading-4" role="alert">
                {t("machineUnreadable", { reason: machineFrom.error })}
              </p>
            ) : (
              machineFrom.limits && (
                <>
                  {machineFrom.limits.maxSpindleRpm !== null && (
                    <Row label={t("maxRpm")} value={`${machineFrom.limits.maxSpindleRpm} ${t("unitRpm")}`} />
                  )}
                  {machineFrom.limits.maxFeedMmPerMin !== null && (
                    <Row label={t("maxFeed")} value={`${machineFrom.limits.maxFeedMmPerMin} ${t("unitMmPerMin")}`} />
                  )}
                  {machineFrom.limits.spindlePowerKw !== null && (
                    <Row label={t("spindlePower")} value={`${machineFrom.limits.spindlePowerKw} ${t("unitKw")}`} />
                  )}
                  {machineFrom.limits.travelMm !== null && (
                    <Row label={t("travel")} value={`${machineFrom.limits.travelMm.join(" × ")} mm`} />
                  )}
                  <p className="text-muted text-[11px] leading-4">{t("machineStatedWins")}</p>
                </>
              )
            )}
          </div>
        )}
      </Group>

      <Group title={t("targetTitle")} hint={t("targetHint")}>
        <p
          className={`truncate text-[14px] ${doc.runsOn ? "text-text" : "text-muted"}`}
          title={doc.runsOn ? `${doc.runsOn.unit} · ${doc.runsOn.channel}` : undefined}
        >
          {doc.runsOn ? `${doc.runsOn.name} · ${doc.runsOn.channel}` : t("noTarget")}
        </p>
      </Group>
    </>
  );
}
