"use client";
/**
 * THE NUMBERS FOR ONE CUT — and, beside each one, what the engines say about it.
 *
 * This rail is the middle term of the workspace: the solid and the program on the left are the question,
 * the toolpath in the centre is the answer, and everything here is what turns one into the other. So the
 * design rule is the slicing workspace's rule: no field appears without its consequence. "Stepover: 0.1"
 * is a number; "how much of the cutter's width is buried in stock — the whole point of an adaptive path
 * is that this stays constant" is the reason somebody would change it.
 *
 * ## Empty is not zero
 *
 * Every field starts EMPTY, and empty means *whatever the profile says*. The profiles are machine
 * bundles validated on the service, and pre-filling a field with a bundle's current value silently
 * converts it into an override that keeps overriding after somebody re-measures the machine. So a set
 * field shows a control that clears it back, and clearing is a distinct act from typing a number that
 * happens to match. The same distinction runs all the way to the wire — see `camRequestPath`.
 *
 * ## The three engines are surfaced where they are ABOUT something
 *
 * This is the whole reason the rail is arranged the way it is.
 *
 *   - **`evaluateCut`** sits at the top of the CUTTING group, immediately above the spindle speed and
 *     the feed, because those are the two fields it is an opinion about. Its warnings are the machinist's
 *     sentences — a chip too thin to cut, a depth past 1×D, a slot with nowhere for chips to go, a cut
 *     the spindle has no power for — and they are shown verbatim beside the numbers rather than summarised.
 *     Where a STATED number and the recommendation part company, the disagreement lands under the field
 *     that was stated, because that is the field somebody would change.
 *   - **`planTabs`** appears on a CONTOUR and nowhere else, because a tab is a span of stock left uncut on
 *     a profile that would otherwise go all the way through — there is nothing for one to hold on a
 *     pocket. It reports the perimeter, how much of it is left holding the part, and every warning the
 *     planner raises: a tab too short to be a bridge, one too tall to snap by hand, and the case where
 *     there were not enough long straight segments so the tabs had to be spaced evenly and some of them
 *     landed on a curve.
 *   - **`clearRegion`** appears on an ADAPTIVE operation, because constant radial engagement is the entire
 *     claim that strategy makes and it is the one thing a picture of the path cannot tell you. The report
 *     is the engine's own measurement — target, mean, 95th percentile, peak, how many moves went over —
 *     plus the two areas it could not clear, plus its warnings, including the one that matters most: a
 *     channel too narrow for the cutter to curl in.
 *
 * The engagement preview is an EXPLICIT act, for the same reason slicing is: it rasterises the region and
 * walks a controller over it, which is not something to do on a keystroke.
 */
import { useMemo, useState } from "react";
import { Button, Chip, Icons, Input, Select } from "@commandagi/ui";
import {
  CAM_BOUNDS,
  adviseCut,
  problemsFor,
  type CamDisagreement,
  type CamNumberField,
  type CamParams,
  type CamProblem,
} from "@commandagi/fab/cam/cam-params";
import { clearRegion, type AdaptiveResult } from "@commandagi/fab/cam/adaptive";
import { planTabs, tabbedLengthMm, type TabPlan, type TabSpec } from "@commandagi/fab/cam/tabs";
import { profilesFor, type CamDoc, type CamMachine, type CamOperation } from "@commandagi/fab/cam/doc";
import { ProblemText } from "./ProblemText";
import { useTranslations } from "./messages";
import type { OpResult } from "./OpsList";

type T = ReturnType<typeof useTranslations>;

/** What the tab planner said, or why it refused. Null before there is anything to ask it. */
type TabReport = null | { ok: true; plan: TabPlan; uncutMm: number } | { ok: false; error: string };

/** The rectangle the tab planner and the adaptive engine are measured against. See `CamPart`. */
function footprintLoop(x: number, y: number): readonly (readonly [number, number])[] {
  return [
    [0, 0],
    [x, 0],
    [x, y],
    [0, y],
  ];
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-line border-b px-3 py-4 last:border-b-0">
      <h3 className="text-text mb-3 text-[13px] font-semibold uppercase tracking-wide">{title}</h3>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/** A read-only figure. The workspace is mostly numbers, and a number with no label is a mystery. */
function Stat({ label, value, tone }: { label: string; value: string; tone?: "warn" | "bad" }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted min-w-0 text-[12px] leading-4">{label}</span>
      <span
        className={`shrink-0 text-[13px] tabular-nums ${tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-text"}`}
      >
        {value}
      </span>
    </div>
  );
}

function disagreementText(t: T, d: CamDisagreement): string {
  switch (d.code) {
    case "rpm-differs":
      return t("disagree.rpm-differs", { stated: d.stated, recommended: d.recommended });
    case "feed-too-fast":
      return t("disagree.feed-too-fast", { stated: d.stated, recommended: d.recommended });
    case "feed-too-slow":
      return t("disagree.feed-too-slow", { stated: d.stated, recommended: d.recommended });
  }
}

function NumberField({
  t,
  label,
  hint,
  unit,
  field,
  value,
  step,
  problems,
  disabled,
  disagreements,
  onChange,
}: {
  t: T;
  label: string;
  hint?: string;
  unit: string;
  field: CamNumberField;
  value: number | undefined;
  step: number;
  problems: readonly CamProblem[];
  disabled: boolean;
  disagreements?: readonly CamDisagreement[];
  onChange: (v: number | undefined) => void;
}) {
  const mine = problemsFor(problems, field);
  const [min, max] = CAM_BOUNDS[field];
  const set = value !== undefined;
  const mineDisagree = (disagreements ?? []).filter((d) => d.field === field);
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-text-soft text-[13px]">{label}</span>
        {set ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(undefined)}
            className="text-muted hover:text-text -my-2 shrink-0 py-2 text-[11px] underline underline-offset-2 disabled:opacity-50"
          >
            {t("clear")}
          </button>
        ) : (
          <span className="text-muted shrink-0 text-[11px]">{t("fromProfile")}</span>
        )}
      </span>
      {hint && <span className="text-muted mt-0.5 block text-[11px] leading-4">{hint}</span>}
      <span className="mt-1.5 flex items-center gap-2">
        <Input
          type="number"
          inputMode="decimal"
          value={set ? String(value) : ""}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-invalid={mine.length > 0}
          onChange={(e) => {
            const raw = e.target.value;
            onChange(raw === "" ? undefined : Number(raw));
          }}
          className="h-11 flex-1"
        />
        <span className="text-muted w-16 shrink-0 text-[12px]">{unit}</span>
      </span>
      {mine.map((p, i) => (
        <ProblemText key={i} problem={p} />
      ))}
      {mineDisagree.map((d, i) => (
        // `warn`, not `bad`: a shop that dialled in a number for its own machine knows more than a table
        // does, and this is never refused. It is said out loud because the alternative is a program that
        // looks fine and a spindle that stalls in the first pass.
        <span key={i} className="text-warn mt-1 block text-[12px] leading-4" role="status">
          {disagreementText(t, d)}
        </span>
      ))}
    </label>
  );
}

export interface MachiningPanelProps {
  doc: CamDoc;
  /** The machine these numbers are judged against: the document's ceilings, and its unit definition's for the rest
   *  (doc.ts `machineFor`). `doc.machine` alone would judge a cut against ceilings nobody stated. */
  machine: CamMachine;
  operation: CamOperation | null;
  canEdit: boolean;
  /** Everything wrong with THIS operation's parameters — derived locally, plus whatever the Worker said. */
  problems: readonly CamProblem[];
  /** What the last generate produced for this operation. */
  result: OpResult | undefined;
  /** Cutting time and length read off the generated program, when there is one. */
  program: { lines: number; cutLengthMm: number; cutSeconds: number } | null;
  /** `notes` from the Worker's own `adviseCam` for this operation — its words, not ours. */
  notes: readonly string[];
  onChangeProfile: (profile: string) => void;
  onChangeParams: (patch: CamParams) => void;
  onChangeTabs: (tabs: TabSpec | null) => void;
}

/** A fresh tab plan: four tabs, 4 mm long, 0.8 mm of stock left under each. Conservative starting
 *  numbers a person then argues with — the planner refuses anything under 1.5 mm as a nub. */
const DEFAULT_TABS: TabSpec = { count: 4, lengthMm: 4, heightMm: 0.8 };

export function MachiningPanel({
  doc,
  machine,
  operation,
  canEdit,
  problems,
  result,
  program,
  notes,
  onChangeProfile,
  onChangeParams,
  onChangeTabs,
}: MachiningPanelProps) {
  const t = useTranslations("editors.cam.machiningPanel");
  // The PROFILE NAMES live in the program rail's catalog and the MATERIAL NAMES in the setup rail's,
  // because those rails are where each one is chosen. Binding two more translators here is cheaper and
  // more honest than duplicate key sets: a profile is one fact and it should have one spelling.
  const tOps = useTranslations("editors.cam.opsList");
  const tSetup = useTranslations("editors.cam.setupPanel");
  const disabled = !canEdit;
  const [engagement, setEngagement] = useState<
    | { status: "running" }
    | { status: "ok"; result: AdaptiveResult }
    | { status: "failed"; detail: string }
    | null
  >(null);

  const p: CamParams = operation?.params ?? {};
  const advice = useMemo(
    () => (operation ? adviseCut(p, doc.stock, machine) : null),
    [operation, p, doc.stock, machine],
  );

  const tabReport = useMemo((): TabReport => {
    if (!operation?.tabs || !doc.part) return null;
    try {
      const plan = planTabs(
        footprintLoop(doc.part.footprintXMm, doc.part.footprintYMm),
        operation.tabs,
      );
      return { ok: true, plan, uncutMm: tabbedLengthMm(plan) };
    } catch (err) {
      // The planner REFUSES a spec that cannot hold — a tab shorter than a bridge, a count that does not
      // fit the perimeter. Its refusal names the number to change, so it is shown rather than swallowed.
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [operation?.tabs, doc.part]);

  const num = (field: CamNumberField) => (v: number | undefined) => {
    const patch: CamParams = { ...p };
    if (v === undefined) delete patch[field];
    else patch[field] = v;
    onChangeParams(patch);
  };

  const runEngagement = () => {
    if (!operation || !doc.part || p.toolDiameterMm === undefined) return;
    setEngagement({ status: "running" });
    // Yield a frame first: the solve rasterises the region and walks a controller across it, which is
    // exactly the kind of work that must not happen inside the click handler that started it.
    setTimeout(() => {
      try {
        const stepdown = p.stepdownMm ?? p.toolDiameterMm!;
        setEngagement({
          status: "ok",
          result: clearRegion({
            region: { boundary: footprintLoop(doc.part!.footprintXMm, doc.part!.footprintYMm) },
            toolDiameterMm: p.toolDiameterMm!,
            engagementFrac: p.stepoverFrac!,
            // ONE LEVEL. Radial engagement is an XY quantity and does not change with depth, so solving
            // every level would cost N times as much to report the same number.
            depthMm: stepdown,
            stepdownMm: stepdown,
          }),
        });
      } catch (err) {
        // The engine refuses inputs that describe no clearing pass, and its refusal names the input to
        // change. That is information, not a reason to guess.
        setEngagement({
          status: "failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }, 0);
  };

  if (!operation) {
    return (
      <div className="h-full overflow-y-auto">
        <Group title={t("noOpTitle")}>
          <p className="text-muted text-[13px] leading-5">
            {doc.operations.length === 0 ? t("noOpEmptyProgram") : t("noOpDetail")}
          </p>
        </Group>
      </div>
    );
  }

  const isContour = operation.op === "mill_contour";
  const isAdaptive = operation.op === "mill_adaptive";
  const isDrill = operation.op === "drill";
  const rec = advice?.recommendation ?? null;

  return (
    <div className="h-full overflow-y-auto">
      <Group title={t("programGroup")}>
        {!program ? (
          <p className="text-muted text-[13px] leading-5">
            {result?.status === "failed" ? t("programFailed") : t("programEmpty")}
          </p>
        ) : (
          <>
            <div>
              <span className="text-text-soft block text-[13px]">{t("cutTime")}</span>
              <span className="text-text mt-0.5 block text-[20px] font-medium tabular-nums">
                {t("cutTimeValue", {
                  hours: Math.floor(program.cutSeconds / 3600),
                  minutes: Math.floor((program.cutSeconds % 3600) / 60),
                })}
              </span>
              {/* Said every time the number is: it is a LOWER BOUND at the commanded feed rates, with
                  no acceleration and no tool change in it. Padding it with a fudge factor would hide
                  which direction it is wrong in behind a made-up coefficient. */}
              <span className="text-muted mt-1 block text-[11px] leading-4">
                {t("cutTimeCaveat")}
              </span>
            </div>
            <Stat label={t("cutLength")} value={t("mmValue", { value: program.cutLengthMm })} />
            <Stat label={t("lines")} value={t("countValue", { value: program.lines })} />
          </>
        )}
        {notes.length > 0 && (
          <div className="space-y-1.5">
            <span className="text-text-soft block text-[13px]">{t("serverNotes")}</span>
            {notes.map((n, i) => (
              // The Worker's own `adviseCam` sentences, verbatim: it is the authority on what it filled
              // in and where it disagreed, and it holds no locale.
              <p key={i} className="text-warn text-[12px] leading-4">
                {n}
              </p>
            ))}
          </div>
        )}
      </Group>

      <Group title={t("profileGroup")}>
        <label className="block">
          <span className="text-muted block text-[11px] leading-4">{t("profileHint")}</span>
          <Select
            className="mt-1.5 h-11 w-full"
            value={operation.profile}
            placeholder={t("profileGroup")}
            disabled={disabled}
            aria-label={t("profileGroup")}
            options={profilesFor(operation.op).map((id) => ({
              value: id,
              label: tOps(`profileName.${id}`),
            }))}
            onChange={onChangeProfile}
          />
        </label>
      </Group>

      <Group title={t("toolGroup")}>
        <NumberField
          t={t}
          label={t("toolDiameter")}
          hint={t("toolDiameterHint")}
          unit={t("unitMm")}
          field="toolDiameterMm"
          value={p.toolDiameterMm}
          step={0.5}
          problems={problems}
          disabled={disabled}
          onChange={num("toolDiameterMm")}
        />
        <NumberField
          t={t}
          label={t("flutes")}
          hint={t("flutesHint")}
          unit={t("unitFlutes")}
          field="flutes"
          value={p.flutes}
          step={1}
          problems={problems}
          disabled={disabled}
          onChange={num("flutes")}
        />
      </Group>

      <Group title={t("cuttingGroup")}>
        {/* THE FEEDS ENGINE, pinned directly above the two fields it is an opinion about. */}
        {rec ? (
          <div className="border-line bg-panel-2 space-y-2 rounded-md border p-2.5">
            <span className="text-text-soft block text-[12px] font-medium">
              {t("recommendation", { material: tSetup(`materialName.${doc.stock.materialId}`) })}
            </span>
            <Stat label={t("recRpm")} value={t("rpmValue", { value: rec.spindleRpm })} />
            <Stat label={t("recFeed")} value={t("feedValue", { value: rec.feedMmPerMin })} />
            <Stat label={t("chipLoad")} value={t("chipLoadValue", { value: rec.chipLoadMm })} />
            <Stat
              label={t("removalRate")}
              value={t("removalRateValue", { value: rec.removalRateCm3PerMin })}
            />
            <Stat
              label={t("cuttingPower")}
              value={t("powerValue", { value: rec.cuttingPowerKw })}
              tone={
                machine.spindlePowerKw !== null && rec.cuttingPowerKw > machine.spindlePowerKw
                  ? "warn"
                  : undefined
              }
            />
            {rec.limits.length > 0 && (
              <p className="text-warn text-[12px] leading-4">
                {/* A clamp is the one result a caller must not ignore: the feed below was recomputed
                    from the speed this machine will actually run, which is what preserves chip load. */}
                {rec.limits.map((l) => t(`limit.${l}`)).join(" · ")}
              </p>
            )}
            {rec.warnings.map((w, i) => (
              // The engine's own machinist sentences. It is a portable engine with no locale and it is
              // the SAME function the Worker runs — see ui/messages.ts on why these stay English.
              <p key={i} className="text-warn text-[12px] leading-4">
                {w}
              </p>
            ))}
            {canEdit && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                <Button
                  size="md"
                  variant="ghost"
                  onClick={() =>
                    onChangeParams({
                      ...p,
                      spindleRpm: rec.spindleRpm,
                      feedMmPerMin: rec.feedMmPerMin,
                    })
                  }
                >
                  {t("useRecommendation")}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <p className="text-muted text-[12px] leading-4">
            {t(`recBlocked.${advice?.blocked ?? "no-tool-diameter"}`)}
            {advice?.refusal ? ` ${advice.refusal}` : ""}
          </p>
        )}

        <NumberField
          t={t}
          label={t("spindleRpm")}
          hint={t("spindleRpmHint")}
          unit={t("unitRpm")}
          field="spindleRpm"
          value={p.spindleRpm}
          step={500}
          problems={problems}
          disabled={disabled}
          disagreements={advice?.disagreements}
          onChange={num("spindleRpm")}
        />
        <NumberField
          t={t}
          label={t("feed")}
          hint={t("feedHint")}
          unit={t("unitMmPerMin")}
          field="feedMmPerMin"
          value={p.feedMmPerMin}
          step={50}
          problems={problems}
          disabled={disabled}
          disagreements={advice?.disagreements}
          onChange={num("feedMmPerMin")}
        />
        <NumberField
          t={t}
          label={t("plunge")}
          hint={t("plungeHint")}
          unit={t("unitMmPerMin")}
          field="plungeMmPerMin"
          value={p.plungeMmPerMin}
          step={25}
          problems={problems}
          disabled={disabled}
          onChange={num("plungeMmPerMin")}
        />
      </Group>

      <Group title={t("depthGroup")}>
        <NumberField
          t={t}
          label={t("stepdown")}
          hint={t("stepdownHint")}
          unit={t("unitMm")}
          field="stepdownMm"
          value={p.stepdownMm}
          step={0.1}
          problems={problems}
          disabled={disabled}
          onChange={num("stepdownMm")}
        />
        <NumberField
          t={t}
          label={t("stepover")}
          hint={t("stepoverHint")}
          unit={t("unitFraction")}
          field="stepoverFrac"
          value={p.stepoverFrac}
          step={0.05}
          problems={problems}
          disabled={disabled}
          onChange={num("stepoverFrac")}
        />
        <NumberField
          t={t}
          label={t("safeZ")}
          hint={t("safeZHint")}
          unit={t("unitMm")}
          field="safeZMm"
          value={p.safeZMm}
          step={1}
          problems={problems}
          disabled={disabled}
          onChange={num("safeZMm")}
        />
        {isDrill && (
          <NumberField
            t={t}
            label={t("peck")}
            hint={t("peckHint")}
            unit={t("unitMm")}
            field="peckMm"
            value={p.peckMm}
            step={0.5}
            problems={problems}
            disabled={disabled}
            onChange={num("peckMm")}
          />
        )}
      </Group>

      {isContour && (
        <Group title={t("tabsGroup")}>
          <p className="text-muted text-[11px] leading-4">{t("tabsHint")}</p>
          <Chip
            selected={!!operation.tabs}
            disabled={disabled}
            onClick={() => onChangeTabs(operation.tabs ? null : DEFAULT_TABS)}
            className="h-11 w-full justify-start disabled:opacity-50"
          >
            {operation.tabs ? (
              <Icons.Check className="h-4 w-4" />
            ) : (
              <Icons.Minus className="h-4 w-4" />
            )}
            {operation.tabs ? t("tabsOn") : t("tabsOff")}
          </Chip>
          {!operation.tabs && (
            <p className="text-warn text-[12px] leading-4">{t("tabsOffWarning")}</p>
          )}

          {operation.tabs && (
            <>
              <label className="block">
                <span className="text-text-soft text-[13px]">{t("tabCount")}</span>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  value={String(operation.tabs.count)}
                  disabled={disabled}
                  className="mt-1.5 h-11 w-full"
                  onChange={(e) =>
                    onChangeTabs({ ...operation.tabs!, count: Number(e.target.value) })
                  }
                />
              </label>
              <label className="block">
                <span className="text-text-soft text-[13px]">{t("tabLength")}</span>
                <span className="text-muted mt-0.5 block text-[11px] leading-4">
                  {t("tabLengthHint")}
                </span>
                <span className="mt-1.5 flex items-center gap-2">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={0.5}
                    value={String(operation.tabs.lengthMm)}
                    disabled={disabled}
                    className="h-11 flex-1"
                    onChange={(e) =>
                      onChangeTabs({ ...operation.tabs!, lengthMm: Number(e.target.value) })
                    }
                  />
                  <span className="text-muted w-16 shrink-0 text-[12px]">{t("unitMm")}</span>
                </span>
              </label>
              <label className="block">
                <span className="text-text-soft text-[13px]">{t("tabHeight")}</span>
                <span className="text-muted mt-0.5 block text-[11px] leading-4">
                  {t("tabHeightHint")}
                </span>
                <span className="mt-1.5 flex items-center gap-2">
                  <Input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={0.1}
                    value={String(operation.tabs.heightMm)}
                    disabled={disabled}
                    className="h-11 flex-1"
                    onChange={(e) =>
                      onChangeTabs({ ...operation.tabs!, heightMm: Number(e.target.value) })
                    }
                  />
                  <span className="text-muted w-16 shrink-0 text-[12px]">{t("unitMm")}</span>
                </span>
              </label>

              {!doc.part && <p className="text-muted text-[12px] leading-4">{t("tabsNeedPart")}</p>}
              {tabReport && !tabReport.ok && (
                <p className="text-bad text-[12px] leading-4" role="alert">
                  {tabReport.error}
                </p>
              )}
              {tabReport?.ok && (
                <div className="border-line bg-panel-2 space-y-2 rounded-md border p-2.5">
                  <Stat
                    label={t("perimeter")}
                    value={t("mmValue", { value: tabReport.plan.perimeterMm })}
                  />
                  <Stat label={t("holding")} value={t("mmValue", { value: tabReport.uncutMm })} />
                  <Stat
                    label={t("holdingFraction")}
                    value={t("percentValue", {
                      value: tabReport.plan.perimeterMm
                        ? tabReport.uncutMm / tabReport.plan.perimeterMm
                        : 0,
                    })}
                  />
                  <Stat
                    label={t("tabsOnStraights")}
                    value={t("ofValue", {
                      part: tabReport.plan.tabs.filter((x) => x.onStraight).length,
                      total: tabReport.plan.tabs.length,
                    })}
                    tone={tabReport.plan.tabs.some((x) => !x.onStraight) ? "warn" : undefined}
                  />
                  {tabReport.plan.warnings.map((w, i) => (
                    <p key={i} className="text-warn text-[12px] leading-4">
                      {w}
                    </p>
                  ))}
                  <p className="text-muted text-[11px] leading-4">{t("tabsPlacementCaveat")}</p>
                </div>
              )}
            </>
          )}
        </Group>
      )}

      {isAdaptive && (
        <Group title={t("engagementGroup")}>
          <p className="text-muted text-[11px] leading-4">{t("engagementHint")}</p>
          {!doc.part || p.toolDiameterMm === undefined || p.stepoverFrac === undefined ? (
            <p className="text-muted text-[12px] leading-4">{t("engagementNeeds")}</p>
          ) : (
            <Button
              size="md"
              variant="secondary"
              disabled={engagement?.status === "running"}
              onClick={runEngagement}
              className="w-full"
            >
              <Icons.Crosshair className="h-4 w-4" />
              {engagement?.status === "running" ? t("engagementRunning") : t("engagementRun")}
            </Button>
          )}
          {engagement?.status === "failed" && (
            <p className="text-bad text-[12px] leading-4" role="alert">
              {engagement.detail}
            </p>
          )}
          {engagement?.status === "ok" && (
            <div className="border-line bg-panel-2 space-y-2 rounded-md border p-2.5">
              <Stat
                label={t("engTarget")}
                value={t("mmValue", { value: engagement.result.engagement.targetMm })}
              />
              <Stat
                label={t("engMean")}
                value={t("mmValue", { value: engagement.result.engagement.meanMm })}
              />
              <Stat
                label={t("engP95")}
                value={t("mmValue", { value: engagement.result.engagement.p95Mm })}
              />
              <Stat
                label={t("engMax")}
                value={t("mmValue", { value: engagement.result.engagement.maxMm })}
                tone={
                  engagement.result.engagement.maxMm > engagement.result.engagement.targetMm * 1.5
                    ? "warn"
                    : undefined
                }
              />
              <Stat
                label={t("engOver")}
                value={t("ofValue", {
                  part: engagement.result.engagement.overTargetMoves,
                  total: engagement.result.engagement.cutMoves,
                })}
              />
              <Stat
                label={t("engArcRadius")}
                value={t("mmValue", { value: engagement.result.minArcRadiusMm })}
              />
              <Stat
                label={t("engUnreachable")}
                value={t("mm2Value", { value: engagement.result.unreachableAreaMm2 })}
              />
              <Stat
                label={t("engUncut")}
                value={t("mm2Value", { value: engagement.result.uncutAreaMm2 })}
                tone={engagement.result.uncutAreaMm2 > 1 ? "warn" : undefined}
              />
              {engagement.result.warnings.map((w, i) => (
                <p key={i} className="text-warn text-[12px] leading-4">
                  {w}
                </p>
              ))}
              <p className="text-muted text-[11px] leading-4">{t("engagementCaveat")}</p>
            </div>
          )}
        </Group>
      )}
    </div>
  );
}
