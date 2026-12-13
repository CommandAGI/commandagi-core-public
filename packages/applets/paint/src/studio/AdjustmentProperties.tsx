"use client";

/**
 * An adjustment layer's properties (Photoshop's Properties panel): the controls of each adjustment, in the units a
 * person reads (degrees, percent, 0–255), stored in the engine's own (turns, fractions, 0–1). `onChange` while a
 * control moves, `onCommit` once when it lets go: the editors keep one history step per gesture.
 */

import { useState, type ReactNode } from "react";
import { LiveSchemaForm, resolve, type JsonSchema } from "@commandagi/appkit-ui/operations";
import { FieldRow, SegmentedField, SelectField, SliderRow } from "@commandagi/appkit-ui/studio/creative";
import { identityCurve, type Adjustment, type Curve, type Develop } from "../photo/adjust";
import type { Filter } from "../photo/filters";
import { inspectorForm } from "../operations";
import { CurveEditor } from "./CurveEditor";
import { LevelsEditor } from "./LevelsEditor";
import { CHANNEL_COLOR, type HistogramData } from "./Histogram";
import { useTranslations } from "../photo/messages";

export interface AdjustmentEdit<A> {
  value: A;
  onChange: (next: A) => void;
  onCommit: (next: A) => void;
}

/** Turn engine units into shown ones and back: `k` per shown unit. */
function scaled<A>(edit: AdjustmentEdit<A>, read: (a: A) => number, write: (a: A, v: number) => A, k: number) {
  return {
    value: Math.round((read(edit.value) / k) * 100) / 100,
    onChange: (v: number) => edit.onChange(write(edit.value, v * k)),
    onCommit: (v: number) => edit.onCommit(write(edit.value, v * k)),
  };
}

/**
 * The fields of an adjustment or a filter, drawn from the declaration of the operation that adds it (`inspectorForm`):
 * the units, the bounds and the names are that operation's panel's. The picture follows a control while it moves
 * (`onChange`); the change ends as one history step (`onCommit`). A value the schema refuses is not written.
 */
export function DeclaredProperties<A extends Adjustment | Filter>({ edit, disabled }: { edit: AdjustmentEdit<A>; disabled?: boolean }): ReactNode {
  const form = inspectorForm(edit.value.type);
  if (!form) return null;
  const all = edit.value as unknown as Record<string, unknown>;
  const value = Object.fromEntries(Object.keys(form.schema.properties ?? {}).flatMap((k) => (all[k] === undefined ? [] : [[k, all[k]]])));
  const merged = (patch: Record<string, unknown>) => ({ ...edit.value, ...patch }) as A;
  return (
    <LiveSchemaForm
      key={edit.value.type}
      schema={form.schema}
      value={value}
      onPreview={(patch) => edit.onChange(merged(patch))}
      onCommit={(patch) => edit.onCommit(merged(patch))}
      labels={{ ...form.labels, fields: "params" }}
      disabled={disabled}
    />
  );
}

/** A field's schema in an adjustment's declaration: where a drawn editor (levels, colour balance) takes its bounds. */
function declared(type: Adjustment["type"], field: string): JsonSchema {
  const schema = inspectorForm(type)!.schema;
  return resolve(schema.properties![field]!, schema.$defs);
}

export function AdjustmentProperties({ edit, histogram }: { edit: AdjustmentEdit<Adjustment>; histogram: HistogramData | null }): ReactNode {
  const t = useTranslations("editors.photo.studio");
  const a = edit.value;
  switch (a.type) {
    case "levels":
      return (
        <>
          <FieldRow label={t("channel")}>
            <SelectField label={t("channel")} value={a.channel} onChange={(channel) => edit.onCommit({ ...a, channel })} options={channelOptions(t)} />
          </FieldRow>
          <LevelsEditor levels={a} onChange={edit.onChange} onCommit={edit.onCommit} histogram={histogram} bounds={(field) => declared("levels", field)} />
        </>
      );
    case "curves":
      return <CurvesProperties curves={a} edit={edit as AdjustmentEdit<Extract<Adjustment, { type: "curves" }>>} histogram={histogram} />;
    case "colorBalance":
      return <ColorBalanceProperties edit={edit as AdjustmentEdit<Extract<Adjustment, { type: "colorBalance" }>>} />;
    case "invert":
      return null;
    case "develop":
      return <DevelopSliders edit={edit as AdjustmentEdit<Develop>} />;
    default:
      return <DeclaredProperties edit={edit} />;
  }
}

function channelOptions(t: ReturnType<typeof useTranslations>) {
  return [
    { value: "rgb" as const, label: t("rgb") },
    { value: "r" as const, label: t("red") },
    { value: "g" as const, label: t("green") },
    { value: "b" as const, label: t("blue") },
  ];
}

function CurvesProperties({ curves, edit, histogram }: { curves: Extract<Adjustment, { type: "curves" }>; edit: AdjustmentEdit<Extract<Adjustment, { type: "curves" }>>; histogram: HistogramData | null }) {
  const t = useTranslations("editors.photo.studio");
  const [channel, setChannel] = useState<"rgb" | "r" | "g" | "b">("rgb");
  const curve: Curve = (channel === "rgb" ? curves.rgb : curves[channel]) ?? identityCurve();
  const put = (c: Curve) => ({ ...curves, [channel]: c });
  return (
    <>
      <FieldRow label={t("channel")}>
        <SegmentedField label={t("channel")} value={channel} onChange={setChannel} options={channelOptions(t).map((o) => ({ ...o, label: o.value === "rgb" ? o.label : o.label.slice(0, 1) }))} />
      </FieldRow>
      <div className="py-1.5">
        <CurveEditor
          curve={curve}
          onChange={(c) => edit.onChange(put(c))}
          onCommit={(c) => edit.onCommit(put(c))}
          histogram={histogram}
          channel={channel === "rgb" ? undefined : channel}
          stroke={channel === "rgb" ? "currentColor" : CHANNEL_COLOR[channel]}
        />
      </div>
    </>
  );
}

/** A colour balance amount per slider unit (the engine's −0.5…0.5 is shown as −100…100). */
const PER_UNIT = 0.005;

function ColorBalanceProperties({ edit }: { edit: AdjustmentEdit<Extract<Adjustment, { type: "colorBalance" }>> }) {
  const t = useTranslations("editors.photo.studio");
  const [tone, setTone] = useState<"shadows" | "midtones" | "highlights">("midtones");
  const a = edit.value;
  const pair = (c: 0 | 1 | 2) =>
    scaled(edit, (x) => x[tone][c]!, (x, v) => {
      const next = [...x[tone]] as [number, number, number];
      next[c] = v;
      return { ...x, [tone]: next };
    }, PER_UNIT);
  // Each of the three numbers of a tone has the declaration's bounds; a slider shows them as −100…100.
  const item = resolve(declared("colorBalance", tone).items ?? {});
  const [min, max] = [Math.round((item.minimum ?? -0.5) / PER_UNIT), Math.round((item.maximum ?? 0.5) / PER_UNIT)];
  return (
    <>
      <FieldRow label={t("tone")}>
        <SegmentedField label={t("tone")} value={tone} onChange={setTone} options={[{ value: "shadows", label: t("shadows") }, { value: "midtones", label: t("midtones") }, { value: "highlights", label: t("highlights") }]} />
      </FieldRow>
      <SliderRow label={t("cyanRed")} {...pair(0)} min={min} max={max} defaultValue={0} track="linear-gradient(90deg, #22d3ee, #ef4444)" />
      <SliderRow label={t("magentaGreen")} {...pair(1)} min={min} max={max} defaultValue={0} track="linear-gradient(90deg, #d946ef, #22c55e)" />
      <SliderRow label={t("yellowBlue")} {...pair(2)} min={min} max={max} defaultValue={0} track="linear-gradient(90deg, #eab308, #3b82f6)" />
      <label className="text-text-soft flex h-7 items-center gap-2 text-[11.5px]">
        <input type="checkbox" className="accent-accent" checked={a.preserveLuminosity} onChange={(e) => edit.onCommit({ ...a, preserveLuminosity: e.target.checked })} />
        {t("preserveLuminosity")}
      </label>
    </>
  );
}

/** The develop sliders of one group, in Lightroom's units. */
export const DEVELOP_GROUPS = {
  light: [
    ["exposure", -5, 5, 0.01, 2],
    ["contrast", -100, 100, 1, 0],
    ["highlights", -100, 100, 1, 0],
    ["shadows", -100, 100, 1, 0],
    ["whites", -100, 100, 1, 0],
    ["blacks", -100, 100, 1, 0],
  ],
  color: [
    ["temperature", -100, 100, 1, 0],
    ["tint", -100, 100, 1, 0],
    ["vibrance", -100, 100, 1, 0],
    ["saturation", -100, 100, 1, 0],
  ],
  effects: [
    ["texture", -100, 100, 1, 0],
    ["clarity", -100, 100, 1, 0],
    ["dehaze", -100, 100, 1, 0],
    ["vignette", -100, 100, 1, 0],
    ["grain", 0, 100, 1, 0],
  ],
} as const satisfies Record<string, readonly (readonly [keyof Develop, number, number, number, number])[]>;

const TRACKS: Partial<Record<keyof Develop, string>> = {
  temperature: "linear-gradient(90deg, #4f7fd6, #d8d4c8, #e0a43a)",
  tint: "linear-gradient(90deg, #4caf50, #d8d4c8, #c45bc8)",
};

/** One develop group's slider rows (a section's body). */
export function DevelopRows({ group, edit }: { group: keyof typeof DEVELOP_GROUPS; edit: AdjustmentEdit<Develop> }) {
  const t = useTranslations("editors.photo.studio");
  return (
    <>
      {DEVELOP_GROUPS[group].map(([key, min, max, step, precision]) => (
        <SliderRow
          key={key}
          label={t(`${key}`)}
          value={(edit.value[key] as number | undefined) ?? 0}
          onChange={(v) => edit.onChange({ ...edit.value, [key]: v })}
          onCommit={(v) => edit.onCommit({ ...edit.value, [key]: v })}
          min={min}
          max={max}
          step={step}
          precision={precision}
          defaultValue={0}
          {...(TRACKS[key] ? { track: TRACKS[key] } : {})}
        />
      ))}
    </>
  );
}

/** A develop layer's properties: every group, unfolded (the photo's Edit panel has them as sections). */
function DevelopSliders({ edit }: { edit: AdjustmentEdit<Develop> }) {
  return (
    <>
      <DevelopRows group="light" edit={edit} />
      <DevelopRows group="color" edit={edit} />
      <DevelopRows group="effects" edit={edit} />
    </>
  );
}
