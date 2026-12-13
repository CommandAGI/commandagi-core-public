"use client";
/**
 * THE SETUP RAIL — every number that changes the answer, on screen.
 *
 * Each of these is an INPUT to `nest()` or to the G-code emitter, and each of them changes the layout
 * or the cut. None of them belongs in a config file, a preference or a hardcoded default: the sheet you
 * happen to have, the beam your tube actually cuts with, and how much edge your clamps eat are facts
 * about THIS job, and a nester that assumed them would be right for one person.
 *
 * Grouped by what the number is about, because that is what makes kerf and spacing distinguishable:
 *
 *   - **Stock** — the material. Width, height, and the border the clamps and the frame take.
 *   - **Nesting** — how the layout is searched. Kerf (what the beam eats), spacing (the gap you want on
 *     top of it), resolution (the quantization), rotations, sheet budget.
 *   - **Beam** — what the machine does once the layout is settled. Feed, passes, power, safe Z.
 *
 * Kerf and spacing sit next to each other on purpose, with the difference spelled out: conflating them
 * is the mistake that cuts every part undersized, and it is invisible until the parts come off the bed.
 */
import { SHEET_PRESETS, docKerfMm, type NestDoc } from "@commandagi/fab/nest/doc";
import { LASER_MATERIALS, OPERATION_ORDER, beamFor } from "@commandagi/fab/nest/materials";
import { FieldRow, Inspector, InspectorSection, NumberField, SelectField } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "./messages.js";

/** The document-level rotation vocabularies, as ids the catalog spells out. */
const SHEET_ROTATIONS: readonly { id: string; degrees: readonly number[] }[] = [
  { id: "fixed", degrees: [0] },
  { id: "flip", degrees: [0, 180] },
  { id: "quarter", degrees: [0, 90, 180, 270] },
  { id: "eighth", degrees: [0, 45, 90, 135, 180, 225, 270, 315] },
];

/**
 * One number of the job: its name (the hint is the name's tooltip, not a paragraph under it), the field and its
 * unit. A value that is not a number yet (a field mid-edit) never reaches the document: the nester would throw on it.
 */
export function Num({
  label,
  hint,
  unit,
  value,
  min,
  step,
  precision,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  unit: string;
  value: number;
  min: number;
  step: number;
  precision?: number;
  disabled: boolean;
  onChange: (n: number) => void;
}) {
  const set = (n: number) => Number.isFinite(n) && n >= min && onChange(n);
  return (
    <FieldRow label={<span title={hint}>{label}</span>}>
      <NumberField aria-label={label} value={value} min={min} step={step} precision={precision} unit={unit} disabled={disabled} width={76} onChange={set} onCommit={set} />
    </FieldRow>
  );
}

/**
 * What the material model says each operation will do on this stock and this machine.
 *
 * Shown because these are the numbers that reach the machine, and a person who cannot see them cannot
 * tell a recommendation they disagree with from one they have not looked at. The warnings are the more
 * important half — "split into 3 passes to keep the head above 300 mm/min" is a sentence that changes
 * what somebody does, where a feed rate alone is not.
 *
 * A hazardous material throws rather than returning; this renders the refusal instead of the table,
 * which is the only correct thing to put on screen for it.
 */
function DerivedBeams({
  doc,
  labels,
}: {
  doc: NestDoc;
  labels: Record<"cut" | "score" | "engrave" | "refused", string>;
}) {
  let rows: { op: string; text: string }[];
  let refusal: string | null = null;
  const notes = new Set<string>();
  try {
    rows = OPERATION_ORDER.map((op) => {
      const advice = beamFor(doc.stock.materialId, doc.stock.thicknessMm, op, doc.stock.machine);
      for (const n of advice.notes) notes.add(n);
      const s = advice.settings;
      return {
        op: labels[op],
        text: `${s.feedMmMin} mm/min · ${s.powerPct}%${s.passes > 1 ? ` · ${s.passes}×` : ""}`,
      };
    });
  } catch (err) {
    rows = [];
    refusal = err instanceof Error ? err.message : String(err);
  }

  if (refusal) {
    return (
      <div className="border-bad/40 bg-bad/10 rounded-sm border p-2">
        {/* The HEADING is translated; the detail is the hazard's own sentence from `../materials`,
            which is prose rather than a key. Somebody reading a locale they do not share still learns
            from the heading that this material is refused, which is the part that has to land. */}
        <p className="text-bad text-[11.5px] font-medium">{labels.refused}</p>
        <p className="text-bad/90 mt-1 text-[11px]">{refusal}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      {rows.map((r) => (
        <FieldRow key={r.op} label={r.op}>
          <span className="text-text font-mono text-[11px] tabular-nums">{r.text}</span>
        </FieldRow>
      ))}
      {[...notes].map((n) => (
        <p key={n} className="text-warn mt-1 text-[11px]">
          {n}
        </p>
      ))}
    </div>
  );
}

export interface SetupPanelProps {
  doc: NestDoc;
  canEdit: boolean;
  onChange: (patch: Partial<NestDoc>) => void;
}

export function SetupPanel({ doc, canEdit, onChange }: SetupPanelProps) {
  const t = useTranslations("editors.nest.setupPanel");
  const mm = t("unitMm");
  const disabled = !canEdit;

  const presetId =
    SHEET_PRESETS.find((p) => p.widthMm === doc.sheet.widthMm && p.heightMm === doc.sheet.heightMm)
      ?.id ?? "custom";

  const rotationId =
    SHEET_ROTATIONS.find(
      (r) => r.degrees.join(",") === [...doc.options.rotations].sort((a, b) => a - b).join(","),
    )?.id ?? "quarter";

  return (
    <Inspector label={t("label")}>
      <InspectorSection title={t("stock")} id="stock">
        <FieldRow label={t("preset")}>
          <SelectField
            label={t("preset")}
            value={presetId}
            options={[
              { value: "custom", label: t("presetCustom") },
              // The size is part of the NAME, not decoration: "A3" and "600 × 400" are the same stock to some
              // people and not to others, and the picker must not make you guess.
              ...SHEET_PRESETS.map((p) => ({ value: p.id, label: t("presetLabel", { name: t(`presetName.${p.id}`), width: p.widthMm, height: p.heightMm }) })),
            ]}
            onChange={(id) => {
              const preset = SHEET_PRESETS.find((p) => p.id === id);
              if (preset && !disabled) onChange({ sheet: { ...doc.sheet, widthMm: preset.widthMm, heightMm: preset.heightMm } });
            }}
            className="min-w-0 flex-1 [&>select]:truncate"
          />
        </FieldRow>
        <Num label={t("width")} unit={mm} value={doc.sheet.widthMm} min={1} step={1} disabled={disabled} onChange={(n) => onChange({ sheet: { ...doc.sheet, widthMm: n } })} />
        <Num label={t("height")} unit={mm} value={doc.sheet.heightMm} min={1} step={1} disabled={disabled} onChange={(n) => onChange({ sheet: { ...doc.sheet, heightMm: n } })} />
        <Num label={t("margin")} hint={t("marginHint")} unit={mm} value={doc.sheet.marginMm} min={0} step={1} disabled={disabled} onChange={(n) => onChange({ sheet: { ...doc.sheet, marginMm: n } })} />
      </InspectorSection>

      <InspectorSection title={t("nesting")} id="nesting">
        {/* Kerf is DERIVED from the material and the beam: a typed kerf that disagrees with the material cuts every
            part the wrong size, so it is a readout unless the person has measured their own machine's slot. Kerf
            and spacing sit together, each named, because conflating them cuts every part undersized. */}
        <FieldRow label={<span title={t("kerfDerived")}>{t("kerf")}</span>}>
          <output className="text-text font-mono text-[11px] tabular-nums">{`${docKerfMm(doc).toFixed(2)} ${mm}`}</output>
        </FieldRow>
        <Num
          label={t("kerfOverride")}
          hint={t("kerfOverrideHint")}
          unit={mm}
          value={doc.options.kerfOverrideMm ?? 0}
          min={0}
          step={0.05}
          precision={2}
          disabled={disabled}
          // Zero means "no override", never "a beam that removes no width": clearing it returns to the material's.
          onChange={(n) => onChange({ options: { ...doc.options, ...(n > 0 ? { kerfOverrideMm: n } : { kerfOverrideMm: undefined }) } })}
        />
        <Num label={t("spacing")} hint={t("spacingHint")} unit={mm} value={doc.options.spacingMm} min={0} step={0.5} precision={1} disabled={disabled} onChange={(n) => onChange({ options: { ...doc.options, spacingMm: n } })} />
        <Num label={t("resolution")} hint={t("resolutionHint")} unit={mm} value={doc.options.resolutionMm} min={0.1} step={0.1} precision={1} disabled={disabled} onChange={(n) => onChange({ options: { ...doc.options, resolutionMm: n } })} />
        <FieldRow label={<span title={t("rotationsHint")}>{t("rotations")}</span>}>
          <SelectField
            label={t("rotations")}
            value={rotationId}
            options={SHEET_ROTATIONS.map((r) => ({ value: r.id, label: t(`rotation.${r.id}`) }))}
            onChange={(id) => {
              const r = SHEET_ROTATIONS.find((x) => x.id === id);
              if (r && !disabled) onChange({ options: { ...doc.options, rotations: [...r.degrees] } });
            }}
            className="min-w-0 flex-1 [&>select]:truncate"
          />
        </FieldRow>
        <Num label={t("maxSheets")} hint={t("maxSheetsHint")} unit={t("unitSheets")} value={doc.options.maxSheets} min={1} step={1} disabled={disabled} onChange={(n) => onChange({ options: { ...doc.options, maxSheets: Math.round(n) } })} />
      </InspectorSection>

      <InspectorSection title={t("material")} id="material">
        <FieldRow label={<span title={t("materialHint")}>{t("material")}</span>}>
          <SelectField
            label={t("material")}
            value={doc.stock.materialId}
            // The hazardous rows are filtered OUT of the picker but stay in the vocabulary, so a file that names one
            // still opens and still refuses on the way to the machine. Offering them here would be offering them.
            options={LASER_MATERIALS.filter((m) => !m.hazard).map((m) => ({ value: m.id, label: m.label }))}
            onChange={(value) => !disabled && onChange({ stock: { ...doc.stock, materialId: value } })}
            className="min-w-0 flex-1 [&>select]:truncate"
          />
        </FieldRow>
        <Num label={t("thickness")} unit={mm} value={doc.stock.thicknessMm} min={0.1} step={0.5} precision={1} disabled={disabled} onChange={(n) => onChange({ stock: { ...doc.stock, thicknessMm: n } })} />
      </InspectorSection>

      {/* The machine is apart from the stock because they change on different clocks: the material every job, the
          tube's wattage and spot when you buy a machine. */}
      <InspectorSection title={t("machine")} id="machine">
        <Num label={t("watts")} hint={t("wattsHint")} unit="W" value={doc.stock.machine.powerW} min={1} step={5} disabled={disabled} onChange={(n) => onChange({ stock: { ...doc.stock, machine: { ...doc.stock.machine, powerW: n } } })} />
        <Num label={t("spot")} hint={t("spotHint")} unit={mm} value={doc.stock.machine.spotMm ?? 0.1} min={0.01} step={0.01} precision={2} disabled={disabled} onChange={(n) => onChange({ stock: { ...doc.stock, machine: { ...doc.stock.machine, spotMm: n } } })} />
        <Num label={t("safeZ")} hint={t("safeZHint")} unit={mm} value={doc.safeZMm} min={0} step={1} disabled={disabled} onChange={(n) => onChange({ safeZMm: n })} />
      </InspectorSection>

      <InspectorSection title={t("derived")} id="beam">
        <div title={t("derivedHint")}>
          <DerivedBeams doc={doc} labels={{ cut: t("opCut"), score: t("opScore"), engrave: t("opEngrave"), refused: t("refused") }} />
        </div>
      </InspectorSection>
    </Inspector>
  );
}
