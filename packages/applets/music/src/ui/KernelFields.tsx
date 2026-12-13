"use client";

// The sound kernel's instruments and effects, as the studio offers them. Nothing here lists a kind or a field: the
// kinds, the presets and each kind's fields with their ranges, units and options are read from the kernel
// (`@commandagi/audio-core`: `presets`, `EFFECT_FIELDS`, `INSTRUMENT_FIELDS`), so a kind the kernel gains is offered
// here with no change. This file gives them their names in the reader's language and draws a kind's fields as rows.
//
// A field that is a list or a curve (an equalizer's bands, an fm instrument's operators) is not in the kernel's data:
// it is written in the song's code.

import { SegmentedField, SelectField, SliderRow } from "@commandagi/appkit-ui/studio/creative";
import { EFFECT_FIELDS, INSTRUMENT_FIELDS, presets, resolveInstrument, type Field, type InstrumentSpec, type WrittenInstrument } from "@commandagi/audio-core";
import { useTranslations } from "../messages";

/** The kernel's presets, in the order the kernel declares them (strings, struck bars, winds, keys, synths, drums). */
export const PRESET_NAMES: readonly string[] = Object.keys(presets);
/** The kernel's effect kinds, in the order an editor shows them. */
export const EFFECT_KINDS: readonly string[] = Object.keys(EFFECT_FIELDS);

/** A track's instrument as the kernel plays it: the preset its code names (null: a kind with its own fields), its kind,
 *  the resolved spec and the kind's fields. Null when the code names what the kernel does not have (the transport says
 *  so, by name). */
export function kernelInstrumentOf(spec: WrittenInstrument | null | undefined): { preset: string | null; kind: string; resolved: InstrumentSpec; fields: readonly Field[] } | null {
  if (!spec) return null;
  try {
    const resolved = resolveInstrument(spec);
    return { preset: typeof spec.preset === "string" ? spec.preset : null, kind: resolved.kind, resolved, fields: INSTRUMENT_FIELDS[resolved.kind] ?? [] };
  } catch {
    return null;
  }
}

/** The names of the kernel's kinds, presets, fields and options. */
export function useKernelNames() {
  const t = useTranslations("editors.music.kernelFields");
  return {
    preset: (name: string) => t(`presets.${name}`),
    instrument: (kind: string) => t(`instruments.${kind}`),
    effect: (kind: string) => t(`effects.${kind}`),
    field: (name: string) => t(`fields.${name}`),
    option: (value: string) => t(`options.${value}`),
  };
}

/** A slider's step and digits for a range: about 200 steps over it, on round numbers. */
function stepOf(field: Field): { step: number; precision: number } {
  if (field.whole) return { step: 1, precision: 0 };
  const span = (field.max ?? 1) - (field.min ?? 0);
  if (span <= 0.005) return { step: 0.00001, precision: 5 };
  if (span <= 0.05) return { step: 0.0005, precision: 4 };
  if (span <= 0.5) return { step: 0.005, precision: 3 };
  if (span <= 5) return { step: 0.01, precision: 2 };
  if (span <= 50) return { step: 0.1, precision: 1 };
  if (span <= 2000) return { step: 1, precision: 0 };
  return { step: 10, precision: 0 };
}

/**
 * A kind's fields as rows. `value` answers what the song's code says for a field (undefined: it says nothing, and
 * the kind's default is shown). A field whose default the kind takes from another field (a reverb's size from its
 * preset) is shown once the code sets it. A field that names a part (an effect's `sidechain`) offers `parts`, the
 * song's other tracks and its buses by name; unset, the effect listens to its own input.
 */
export function KernelFields({
  fields,
  value,
  disabled,
  onChange,
  parts = [],
}: {
  fields: readonly Field[];
  value: (name: string) => unknown;
  disabled: boolean;
  onChange: (name: string, value: number | string | boolean | undefined) => void;
  parts?: readonly string[];
}) {
  const t = useTranslations("editors.music.kernelFields");
  const names = useKernelNames();
  return (
    <>
      {fields.map((field) => {
        const set = value(field.name);
        if (field.type === "part") {
          const named = typeof set === "string" ? set : "";
          const options = [{ value: "", label: t("ownInput") }, ...[...new Set([...parts, ...(named ? [named] : [])])].map((name) => ({ value: name, label: name }))];
          return <SelectField key={field.name} className="w-full" label={names.field(field.name)} value={named} options={options} onChange={(v) => !disabled && onChange(field.name, v === "" ? undefined : v)} />;
        }
        const now = set ?? field.default;
        if (now === undefined) return null;
        if (field.type === "number") {
          const { step, precision } = stepOf(field);
          const unit = field.unit === "s" || field.unit === "dB" || field.unit === "Hz" ? field.unit : field.unit ? t(`units.${field.unit}`) : undefined;
          return (
            <SliderRow
              key={field.name}
              label={names.field(field.name)}
              value={typeof now === "number" ? now : Number(field.default ?? field.min)}
              min={field.min!}
              max={field.max!}
              step={step}
              precision={precision}
              {...(unit ? { unit } : {})}
              {...(typeof field.default === "number" ? { defaultValue: field.default } : {})}
              disabled={disabled}
              onChange={(v) => onChange(field.name, v)}
            />
          );
        }
        if (field.type === "flag") {
          return (
            <SegmentedField
              key={field.name}
              label={names.field(field.name)}
              value={now === true ? "on" : "off"}
              options={[
                { value: "on", label: t("on") },
                { value: "off", label: t("off") },
              ]}
              onChange={(v) => !disabled && onChange(field.name, v === "on")}
            />
          );
        }
        const options = (field.options ?? []).map((option) => ({ value: option, label: names.option(option) }));
        return options.length <= 3 ? (
          <SegmentedField key={field.name} label={names.field(field.name)} value={String(now)} options={options} onChange={(v) => !disabled && onChange(field.name, v)} />
        ) : (
          <SelectField key={field.name} className="w-full" label={names.field(field.name)} value={String(now)} options={options} onChange={(v) => !disabled && onChange(field.name, v)} />
        );
      })}
    </>
  );
}
