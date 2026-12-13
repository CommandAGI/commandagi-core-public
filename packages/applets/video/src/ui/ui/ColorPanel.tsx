"use client";
/**
 * Colour (Premiere's Lumetri Color, lightcraft's develop panel): the selected clip's basic correction as slider rows
 * (label, value, track; double-click goes back to zero), then the colour effects as sections with an on/off at the
 * right of the header. A section of an effect the clip does not have yet is off; turning it on, or moving one of its
 * sliders, adds the effect. The scopes read the program monitor.
 */
import React from "react";
import { Inspector, InspectorEmpty, InspectorSection, InspectorSubhead, SliderRow, FieldRow, ColorField } from "@commandagi/appkit-ui/studio/creative";
import { useEditor } from "../state/store";
import { DEFAULT_COLOR, type Clip, type ColorAdjust, type EffectType } from "../../types";
import { findClip } from "../../project";
import { EFFECTS, createEffect } from "../engine/effects";
import { ScopesTab } from "./Scopes";
import { LookPicker } from "./LutPicker";
import { useTranslations } from "../../messages";
import { clipBounds } from "../../operations";

const TEMPERATURE = "linear-gradient(90deg, #3d7bd9, #b9b9b9 50%, #e0973a)";
const HUE = "linear-gradient(90deg, #f33, #ff3, #3f3, #3ff, #33f, #f3f, #f33)";
/** The colour effects that get a section of their own, in Lumetri's order. */
const SECTIONS: EffectType[] = ["colorWheels", "duotone", "vignette"];

export function ColorPanel(): React.ReactElement {
  const t = useTranslations("editors.video.color");
  const selectedIds = useEditor((s) => s.selectedClipIds);
  const project = useEditor((s) => s.project);
  const clip = selectedIds[0] ? findClip(project, selectedIds[0])?.clip : undefined;
  const gradable = clip && clip.kind !== "audio" && clip.kind !== "midi";
  return (
    <Inspector label={t("title")} className="h-full">
      {gradable ? (
        <>
          <div className="border-line text-text-soft truncate border-b px-[var(--rdock-inset,14px)] py-2 text-[12px]" data-clip-header="">
            {clip.name}
          </div>
          <BasicCorrection clip={clip} />
          <Creative clip={clip} />
          {SECTIONS.map((type) => (
            <EffectSection key={type} clip={clip} type={type} />
          ))}
        </>
      ) : (
        <InspectorEmpty>{t("empty")}</InspectorEmpty>
      )}
      <InspectorSection title={t("scopes")} id="scopes" defaultOpen={false}>
        <ScopesTab />
      </InspectorSection>
    </Inspector>
  );
}

function BasicCorrection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.color");
  const s = useEditor.getState();
  const set = (patch: Partial<ColorAdjust>) => s.setClipColor(clip.id, patch);
  // Each slider's range is the declaration's (clipBounds), shown in percent.
  const pct = (k: keyof ColorAdjust, label: string, track?: string) => {
    const { min = -1, max = 1 } = clipBounds(`color.${k}`);
    return <SliderRow key={k} label={label} value={Math.round(clip.color[k] * 1000) / 10} min={min * 100} max={max * 100} step={1} precision={1} defaultValue={0} track={track} onChange={(v) => set({ [k]: v / 100 })} />;
  };
  const hue = clipBounds("color.hue");
  return (
    <InspectorSection title={t("basic")} id="basic" onReset={() => s.setClipColor(clip.id, { ...DEFAULT_COLOR })}>
      <InspectorSubhead>{t("color")}</InspectorSubhead>
      {pct("temperature", t("temperature"), TEMPERATURE)}
      <SliderRow label={t("hue")} value={clip.color.hue} min={hue.min ?? -180} max={hue.max ?? 180} step={1} unit="°" defaultValue={0} track={HUE} onChange={(v) => set({ hue: v })} />
      {pct("saturation", t("saturation"))}
      <InspectorSubhead>{t("light")}</InspectorSubhead>
      {pct("exposure", t("exposure"))}
      {pct("contrast", t("contrast"))}
      {pct("brightness", t("brightness"))}
    </InspectorSection>
  );
}

/** Lumetri's Creative: the Look (a `.cube` file of the folder) and its intensity. */
function Creative({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.color");
  const s = useEditor.getState();
  const fx = clip.effects.find((e) => e.type === "lut");
  return (
    <InspectorSection
      title={t("creative")}
      id="creative"
      defaultOpen={!!fx}
      {...(fx ? { enabled: fx.enabled, onEnabledChange: (on: boolean) => s.editClip(clip.id, (c) => void (c.effects.find((e) => e.id === fx.id)!.enabled = on)) } : {})}
    >
      <LookPicker clip={clip} />
      {fx && (
        <SliderRow
          label={t("intensity")}
          value={Math.round((fx.params.amount ?? 1) * 100)}
          min={0}
          max={100}
          step={1}
          unit="%"
          defaultValue={100}
          onChange={(v) => s.editClip(clip.id, (c) => void (c.effects.find((e) => e.id === fx.id)!.params.amount = v / 100))}
        />
      )}
    </InspectorSection>
  );
}

function EffectSection({ clip, type }: { clip: Clip; type: EffectType }): React.ReactElement {
  const tLib = useTranslations("editors.video.library");
  const s = useEditor.getState();
  const def = EFFECTS[type];
  const fx = clip.effects.find((e) => e.type === type);
  /** The clip's effect of this type, added (on) when it has none. */
  const ensure = (recipe: (e: NonNullable<typeof fx>) => void) =>
    s.editClip(clip.id, (c) => {
      let e = c.effects.find((x) => x.type === type);
      if (!e) {
        e = createEffect(type);
        c.effects.push(e);
      }
      recipe(e);
    });
  return (
    <InspectorSection
      title={tLib(`effects.names.${type}`)}
      id={`color-${type}`}
      defaultOpen={!!fx}
      enabled={!!fx?.enabled}
      onEnabledChange={(on) => ensure((e) => void (e.enabled = on))}
      onReset={fx ? () => ensure((e) => def.params.forEach((p) => (e.params[p.key] = p.default))) : undefined}
    >
      {def.params.map((p) => (
        <SliderRow
          key={p.key}
          label={p.label}
          value={fx?.params[p.key] ?? p.default}
          min={p.min}
          max={p.max}
          step={p.step}
          defaultValue={p.default}
          onChange={(v) => ensure((e) => void (e.params[p.key] = v))}
        />
      ))}
      {def.colors.map((col) => (
        <FieldRow key={col.key} label={col.label}>
          <ColorField label={col.label} value={fx?.colors?.[col.key] ?? col.default} onChange={(v) => ensure((e) => void (e.colors = { ...e.colors, [col.key]: v }))} />
        </FieldRow>
      ))}
    </InspectorSection>
  );
}
