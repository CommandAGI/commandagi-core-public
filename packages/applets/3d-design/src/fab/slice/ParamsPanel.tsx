"use client";
/**
 * THE PARAMETERS — and, beside each one, what it does.
 *
 * This rail is the middle term of the workspace: the mesh on the left is the question, the toolpath in
 * the centre is the answer, and everything here is what turns one into the other. So the design rule is
 * that no field appears without its consequence. "Perimeters: 2" is a number; "vertical walls around
 * the part — this, not infill, is what makes it stiff" is the reason somebody would change it, and a
 * slicer whose fields are bare numbers is a slicer only the person who already knows can use.
 *
 * ## Empty is not zero
 *
 * Every field starts EMPTY, and empty means *whatever the profile says*. That is not a UI nicety — the
 * profiles are machine bundles validated against real hardware, and pre-filling a field with the
 * bundle's current value silently converts it into an override that will keep overriding after somebody
 * re-measures the machine. So a set field shows a "use the profile's" control that clears it back, and
 * clearing is a distinct act from typing a number that happens to match.
 *
 * The same distinction runs all the way to the wire: `bedTemp=0` is an unheated bed and `supports=0` is
 * supports switched off, and both are STATED — see `sliceRequestPath`.
 *
 * ## The relation is shown before the round trip
 *
 * Layer height against nozzle diameter is the one place a slicer is quietly dangerous: PrusaSlicer will
 * emit a program for a 0.8 mm layer through a 0.4 mm nozzle, the printer will run it, and the part
 * delaminates hours later. `deployments/platform/cloudflare/api-worker/src/slice-params.ts` refuses that, and it is right to — but the
 * refusal costs a multi-megabyte upload. So the same rule runs here at the keystroke, and the layer
 * height field carries a live "N% of the nozzle" readout so the number is legible as a RATIO and not
 * only as a millimetre.
 */
import type { ReactNode } from "react";
import { Chip, Icons, Input, Select } from "@commandagi/ui";
import {
  MAX_LAYER_OF_NOZZLE,
  SLICE_BOUNDS,
  problemsFor,
  type SliceNumberField,
  type SliceParams,
  type SliceProblem,
} from "@commandagi/fab/slice/slice-params";
import { estimateFilament, estimatePrintTime, filamentById, splitDuration } from "@commandagi/fab/slice/estimate";
import type { ParsedGcode } from "@commandagi/fab/slice/gcode";
import type { SliceDoc } from "@commandagi/fab/slice/doc";
import { useTranslations } from "./messages";

/**
 * The profiles `POST /fab/slice` knows, by id.
 *
 * The SAME three ids the 3D editor's fabrication panel offers (`FAB_OPERATIONS`'s `print` operation in
 * `@commandagi/app-3d-design`) — reused rather than re-spelled, because a fourth id invented here would
 * be a profile the Lambda's config bundle has never heard of, and the failure would arrive as a slicing
 * error rather than as a missing entry.
 */
export const SLICE_PROFILE_IDS: readonly string[] = [
  "fdm_pla_0.20_draft",
  "fdm_pla_0.12_fine",
  "fdm_petg_0.20",
];

type T = ReturnType<typeof useTranslations>;

/**
 * A profile's display name.
 *
 * A switch over STATIC catalog keys rather than `t(`profileName.${id}`)`, and the reason is mechanical:
 * a profile id contains dots (`fdm_pla_0.20_draft`), a catalog key path is dot-separated, and
 * `check-catalog-freshness`'s template-pattern matcher resolves `*` to a single segment. Keying the
 * catalog by the raw id therefore produces a key nothing can ever look up — which the guard reports as
 * a dead pattern plus three orphans, correctly. The ids stay the wire's; the labels get their own.
 */
function profileLabel(t: T, id: string): string {
  switch (id) {
    case "fdm_pla_0.20_draft":
      return t("profileName.plaDraft");
    case "fdm_pla_0.12_fine":
      return t("profileName.plaFine");
    case "fdm_petg_0.20":
      return t("profileName.petg");
    default:
      // An id the catalog has no name for is shown AS the id. It came from a saved document, so it is
      // real, and inventing a friendly name for a profile we do not recognise would be worse.
      return id;
  }
}

/** One problem, rendered in the reader's language when we derived it and in the server's words when the
 *  server derived it. */
function problemText(t: T, p: SliceProblem): string {
  switch (p.code) {
    case "not-a-number":
      return t("problem.not-a-number");
    case "out-of-range":
      return t("problem.out-of-range", { min: p.min, max: p.max });
    case "not-an-integer":
      return t("problem.not-an-integer");
    case "layer-too-thick":
      return t("problem.layer-too-thick", {
        layer: p.layerMm,
        nozzle: p.nozzleMm,
        fraction: p.fraction,
      });
    case "layer-too-thin":
      return t("problem.layer-too-thin", {
        layer: p.layerMm,
        nozzle: p.nozzleMm,
        fraction: p.fraction,
      });
    case "from-server":
      // Verbatim. The Worker is the authority and holds no locale; paraphrasing it is how two systems
      // come to disagree in public.
      return p.detail;
  }
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-line border-b px-3 py-4 last:border-b-0">
      <h3 className="text-text mb-3 text-[13px] font-semibold uppercase tracking-wide">{title}</h3>
      <div className="space-y-4">{children}</div>
    </section>
  );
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
  derived,
  onChange,
}: {
  t: T;
  label: string;
  hint?: string;
  unit: string;
  field: SliceNumberField;
  value: number | undefined;
  step: number;
  problems: readonly SliceProblem[];
  disabled: boolean;
  /** An extra line UNDER the field derived from the value itself (layer height as a % of the nozzle). */
  derived?: ReactNode;
  onChange: (v: number | undefined) => void;
}) {
  const mine = problemsFor(problems, field);
  const [min, max] = SLICE_BOUNDS[field];
  const set = value !== undefined;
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
            // Cleared BY HAND is the same act as the button: back to the profile's value. Anything else
            // goes through as typed — including a half-finished number, which becomes NaN and is
            // reported rather than dropped, so the field never silently disagrees with what you see.
            onChange(raw === "" ? undefined : Number(raw));
          }}
          className="h-11 flex-1"
        />
        <span className="text-muted w-14 shrink-0 text-[12px]">{unit}</span>
      </span>
      {derived && <span className="text-muted mt-1 block text-[11px] tabular-nums">{derived}</span>}
      {mine.map((p, i) => (
        <span key={i} className="text-bad mt-1 block text-[12px] leading-4" role="alert">
          {problemText(t, p)}
        </span>
      ))}
    </label>
  );
}

/**
 * A boolean parameter, as an inked pill rather than a switch.
 *
 * `Chip` and not `Toggle`, for one reason: the switch primitive is 28 px tall and this workspace is used
 * one-handed beside a machine, where the design language's 44 px floor is not a formality. A chip is a
 * real primitive built for exactly this (`aria-pressed`, inked when on), it takes the height, and its
 * label is part of the target — so the whole control is tappable instead of a small pill beside a word.
 */
function SwitchField({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div>
      <Chip
        selected={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="h-11 w-full justify-start disabled:opacity-50"
      >
        {checked ? <Icons.Check className="h-4 w-4" /> : <Icons.Minus className="h-4 w-4" />}
        {label}
      </Chip>
      <span className="text-muted mt-1 block text-[11px] leading-4">{hint}</span>
    </div>
  );
}

export interface ParamsPanelProps {
  doc: SliceDoc;
  canEdit: boolean;
  /** Everything wrong with the parameters right now — derived locally, plus whatever the slicer said. */
  problems: readonly SliceProblem[];
  /** The parse of the toolpath currently on screen, or null before anything has been sliced. */
  parsed: ParsedGcode | null;
  onChangeProfile: (profile: string) => void;
  onChangeParams: (patch: SliceParams) => void;
}

export function ParamsPanel({
  doc,
  canEdit,
  problems,
  parsed,
  onChangeProfile,
  onChangeParams,
}: ParamsPanelProps) {
  const t = useTranslations("editors.slice.paramsPanel");
  // The MATERIAL NAMES live in the design rail's catalog, because that rail is where a material is
  // chosen. Binding a second translator here is cheaper and more honest than a duplicate key set: the
  // spool is one fact and it should have one spelling.
  const tSpool = useTranslations("editors.slice.designPanel");
  const disabled = !canEdit;
  const p = doc.params;

  const num = (field: SliceNumberField) => (v: number | undefined) =>
    onChangeParams({ [field]: v } as SliceParams);

  // The layer height as a FRACTION of the nozzle — the ratio the physical limit is actually about. Only
  // shown when both are stated, because a percentage of an unstated nozzle is a made-up number.
  const ratio =
    p.layerHeightMm !== undefined &&
    p.nozzleDiameterMm !== undefined &&
    Number.isFinite(p.layerHeightMm) &&
    Number.isFinite(p.nozzleDiameterMm) &&
    p.nozzleDiameterMm > 0
      ? p.layerHeightMm / p.nozzleDiameterMm
      : null;

  const spool = filamentById(doc.spool.materialId);
  const time = parsed ? estimatePrintTime(parsed) : null;
  const filament =
    parsed && spool
      ? estimateFilament(parsed, {
          diameterMm: doc.spool.diameterMm,
          densityGPerCm3: spool.densityGPerCm3,
        })
      : null;

  return (
    <div className="h-full overflow-y-auto">
      <Group title={t("estimateGroup")}>
        {!parsed ? (
          <p className="text-muted text-[13px] leading-5">{t("estimateEmpty")}</p>
        ) : (
          <>
            <div>
              <span className="text-text-soft block text-[13px]">{t("time")}</span>
              {time?.ok ? (
                <>
                  <span className="text-text mt-0.5 block text-[20px] font-medium tabular-nums">
                    {t("timeValue", splitDuration(time.value.seconds))}
                  </span>
                  {/* Said every time the number is, not once in a tooltip: the estimate is a LOWER
                      BOUND, and a person planning around it needs to know which direction it is wrong
                      in. Padding it with a fudge factor would hide that behind a made-up coefficient. */}
                  <span className="text-muted mt-1 block text-[11px] leading-4">
                    {t("timeCaveat")}
                  </span>
                </>
              ) : (
                <span className="text-muted mt-1 block text-[12px] leading-4">
                  {t(`timeBlocked.${time?.ok === false ? time.reason : "no-motion"}`)}
                </span>
              )}
            </div>

            <div>
              <span className="text-text-soft block text-[13px]">{t("material")}</span>
              {filament?.ok ? (
                <>
                  <span className="text-text mt-0.5 block text-[20px] font-medium tabular-nums">
                    {t("materialValue", { grams: filament.value.grams })}
                  </span>
                  <span className="text-muted mt-1 block text-[11px] tabular-nums">
                    {t("materialLength", {
                      metres: filament.value.lengthMm / 1000,
                      material: tSpool(`materialName.${doc.spool.materialId}`),
                    })}
                  </span>
                </>
              ) : (
                <span className="text-muted mt-1 block text-[12px] leading-4">
                  {t(
                    `materialBlocked.${filament?.ok === false ? filament.reason : "no-extrusion"}`,
                  )}
                </span>
              )}
            </div>

            <p className="text-muted text-[12px] tabular-nums">
              {t("layers", { count: parsed.layerCount })} ·{" "}
              {t("size", {
                x: parsed.max[0] - parsed.min[0],
                y: parsed.max[1] - parsed.min[1],
                z: parsed.max[2] - parsed.min[2],
              })}
            </p>
          </>
        )}
      </Group>

      <Group title={t("profile")}>
        <label className="block">
          <span className="text-muted block text-[11px] leading-4">{t("profileHint")}</span>
          <Select
            className="mt-1.5 h-11 w-full"
            value={doc.profile}
            // Never empty in practice — a document always names a profile — but the primitive requires
            // the string it would show if one ever were, and the profile's own name is the honest one.
            placeholder={t("profile")}
            disabled={disabled}
            aria-label={t("profile")}
            options={SLICE_PROFILE_IDS.map((id) => ({ value: id, label: profileLabel(t, id) }))}
            onChange={onChangeProfile}
          />
        </label>
      </Group>

      <Group title={t("machineGroup")}>
        <NumberField
          t={t}
          label={t("nozzleDiameter")}
          hint={t("nozzleDiameterHint")}
          unit={t("unitMm")}
          field="nozzleDiameterMm"
          value={p.nozzleDiameterMm}
          step={0.05}
          problems={problems}
          disabled={disabled}
          onChange={num("nozzleDiameterMm")}
        />
      </Group>

      <Group title={t("layersGroup")}>
        <NumberField
          t={t}
          label={t("layerHeight")}
          hint={t("layerHeightHint")}
          unit={t("unitMm")}
          field="layerHeightMm"
          value={p.layerHeightMm}
          step={0.02}
          problems={problems}
          disabled={disabled}
          derived={
            ratio === null ? undefined : (
              <span className={ratio > MAX_LAYER_OF_NOZZLE ? "text-warn" : undefined}>
                {t("layerOfNozzle", { fraction: ratio })}
              </span>
            )
          }
          onChange={num("layerHeightMm")}
        />
        <NumberField
          t={t}
          label={t("solidLayers")}
          hint={t("solidLayersHint")}
          unit={t("unitLayers")}
          field="solidLayers"
          value={p.solidLayers}
          step={1}
          problems={problems}
          disabled={disabled}
          onChange={num("solidLayers")}
        />
      </Group>

      <Group title={t("shellGroup")}>
        <NumberField
          t={t}
          label={t("perimeters")}
          hint={t("perimetersHint")}
          unit={t("unitShells")}
          field="perimeters"
          value={p.perimeters}
          step={1}
          problems={problems}
          disabled={disabled}
          onChange={num("perimeters")}
        />
        <NumberField
          t={t}
          label={t("infill")}
          hint={t("infillHint")}
          unit={t("unitPercent")}
          field="infillPct"
          value={p.infillPct}
          step={5}
          problems={problems}
          disabled={disabled}
          onChange={num("infillPct")}
        />
        <SwitchField
          label={t("supports")}
          hint={t("supportsHint")}
          checked={p.supports === true}
          disabled={disabled}
          onChange={(v) => onChangeParams({ supports: v })}
        />
        <SwitchField
          label={t("brim")}
          hint={t("brimHint")}
          checked={p.brim === true}
          disabled={disabled}
          onChange={(v) => onChangeParams({ brim: v })}
        />
      </Group>

      <Group title={t("heatGroup")}>
        <NumberField
          t={t}
          label={t("nozzleTemp")}
          unit={t("unitCelsius")}
          field="nozzleTempC"
          value={p.nozzleTempC}
          step={5}
          problems={problems}
          disabled={disabled}
          onChange={num("nozzleTempC")}
        />
        <NumberField
          t={t}
          label={t("bedTemp")}
          hint={t("bedTempHint")}
          unit={t("unitCelsius")}
          field="bedTempC"
          value={p.bedTempC}
          step={5}
          problems={problems}
          disabled={disabled}
          onChange={num("bedTempC")}
        />
        <NumberField
          t={t}
          label={t("speed")}
          unit={t("unitMmPerSec")}
          field="speedMmPerSec"
          value={p.speedMmPerSec}
          step={5}
          problems={problems}
          disabled={disabled}
          onChange={num("speedMmPerSec")}
        />
      </Group>
    </div>
  );
}
