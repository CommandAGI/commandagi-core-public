"use client";

/**
 * THE INSPECTOR SECTIONS A PAINTING'S LAYER GROWS when it has them, under its Properties: Character (a type layer's
 * face, style, size, colour, alignment), one section per layer style (its eye is the section's switch; its values are
 * the style's), Layer style (the styles to add, shown when asked for), and the Layer Mask (invert, turn off, apply,
 * delete). Plus the Channels panel (R, G, B and alpha of what the canvas shows; view only). Every edit is one
 * `onChange` with a key, so one drag is one history step.
 */

import type { ReactNode } from "react";
import { Icons } from "@commandagi/ui";
import {
  ColorField,
  FieldRow,
  InspectorSection,
  IconAction,
  NumberField,
  SegmentedField,
  SelectField,
  SliderRow,
} from "@commandagi/appkit-ui/studio/creative";
import { BLEND_MODES, type BlendMode } from "@commandagi/2d-core/color";
import { hexToRgb, rgbToHex } from "../ui/color";
import { useTranslations as usePhotoWords } from "../photo/messages";
import { typeFamilies, typeWeights } from "../type/fonts";
import type { TypeLayerParams } from "../type/text";
import { defaultStyle, STYLE_TYPES, type LayerStyle, type LayerStyleType } from "../fx/styles";
import { useTranslations } from "../layer-messages";

const hex = (c: readonly number[]) => rgbToHex([c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]);
const rgb = (h: string): [number, number, number] => {
  const c = hexToRgb(h);
  return c ? [c[0], c[1], c[2]] : [0, 0, 0];
};

/** A type layer's Character: face, style, size, colour and alignment (and its box, when it is a paragraph). */
export function CharacterSection({ params, onChange, canEdit }: { params: TypeLayerParams; onChange: (patch: Partial<TypeLayerParams>, key: string) => void; canEdit: boolean }) {
  const t = useTranslations("editors.paintLayer");
  return (
    <InspectorSection title={t("character")} id="character">
      <CharacterFields value={params} onChange={(patch) => canEdit && onChange(patch, "character")} />
      {typeof params.width === "number" && (
        <FieldRow label={t("box")}>
          <NumberField label="W" aria-label={t("box")} value={params.width} min={1} unit="px" width={56} disabled={!canEdit} onChange={(width) => onChange({ width: Math.round(width) }, "box")} />
          <NumberField label="H" aria-label={t("box")} value={params.height ?? 0} min={1} unit="px" width={56} disabled={!canEdit} onChange={(height) => onChange({ height: Math.round(height) }, "box")} />
        </FieldRow>
      )}
    </InspectorSection>
  );
}

/** Face, style, size, colour, alignment: the Character fields, for the inspector and for the options bar. */
export function CharacterFields({ value, onChange, inline }: { value: Pick<TypeLayerParams, "font" | "weight" | "size" | "color" | "align" | "tracking" | "leading">; onChange: (patch: Partial<TypeLayerParams>) => void; inline?: (label: string, field: ReactNode) => ReactNode }) {
  const t = useTranslations("editors.paintLayer");
  const row = inline ?? ((label: string, field: ReactNode) => <FieldRow key={label} label={label}>{field}</FieldRow>);
  const weights = typeWeights(value.font);
  return (
    <>
      {row(t("font"), <SelectField label={t("font")} value={value.font} onChange={(font) => onChange({ font })} options={typeFamilies().map((f) => ({ value: f, label: f }))} />)}
      {row(t("style"), <SelectField label={t("style")} value={String(value.weight)} onChange={(w) => onChange({ weight: Number(w) })} options={(weights.length ? weights : [value.weight]).map((w) => ({ value: String(w), label: t(`weight.${w}`) }))} />)}
      {row(t("size"), <NumberField aria-label={t("size")} value={value.size} min={1} max={2000} unit="px" width={60} onChange={(size) => onChange({ size: Math.round(size * 10) / 10 })} />)}
      {row(t("tracking"), <NumberField aria-label={t("tracking")} value={value.tracking ?? 0} min={-500} max={1000} step={0.5} unit="px" width={60} onChange={(tracking) => onChange({ tracking: Math.round(tracking * 10) / 10 || undefined })} />)}
      {/* 0 is the face's own leading: no attribute in the code. */}
      {row(t("leading"), <NumberField aria-label={t("leading")} value={value.leading ?? 0} min={0} max={4000} unit="px" width={60} onChange={(leading) => onChange({ leading: Math.round(leading) || undefined })} />)}
      {row(t("color"), <ColorField label={t("color")} value={hex(value.color)} onChange={(h) => onChange({ color: [...rgb(h), value.color[3] ?? 1] })} />)}
      {row(
        t("align"),
        <SegmentedField
          label={t("align")}
          value={value.align}
          onChange={(align) => onChange({ align })}
          options={[
            { value: "left", label: t("alignLeft") },
            { value: "center", label: t("alignCenter") },
            { value: "right", label: t("alignRight") },
          ]}
        />,
      )}
    </>
  );
}

/** One section per layer style: the switch is its eye, the rows its values, the X removes it. Two of one kind are two sections. */
export function StyleSections({ fx, onChange, canEdit }: { fx: LayerStyle[]; onChange: (fx: LayerStyle[], key: string) => void; canEdit: boolean }) {
  const t = useTranslations("editors.paintLayer");
  const tb = usePhotoWords("editors.photo.layers");
  const counts = fx.reduce<Record<string, number>>((n, s) => ({ ...n, [s.type]: (n[s.type] ?? 0) + 1 }), {});
  return (
    <>
      {fx.map((s, i) => {
        const set = (patch: Partial<LayerStyle>, done = false) => canEdit && onChange(fx.map((x, j) => (j === i ? ({ ...x, ...patch } as LayerStyle) : x)), done ? `fx-${i}-${Date.now()}` : `fx-${i}`);
        // Two styles of one kind are numbered in the panel ("Drop Shadow 1", "Drop Shadow 2"): they are two parts.
        const nth = fx.slice(0, i).filter((x) => x.type === s.type).length;
        const name = counts[s.type]! > 1 ? `${t(`styles.${s.type}`)} ${nth + 1}` : t(`styles.${s.type}`);
        const pct = (key: "opacity" | "spread" | "choke") => (
          <SliderRow key={key} label={t(`${key}`)} value={Math.round(((s as unknown as Record<string, number>)[key] ?? 0) * 100)} min={0} max={100} unit="%" onChange={(v) => set({ [key]: v / 100 } as Partial<LayerStyle>)} />
        );
        const px = (key: "distance" | "size" | "soften", max: number) => (
          <SliderRow key={key} label={key === "size" ? t("styleSize") : t(`${key}`)} value={(s as unknown as Record<string, number>)[key] ?? 0} min={0} max={max} unit="px" onChange={(v) => set({ [key]: v } as Partial<LayerStyle>)} />
        );
        const color = (key: "color" | "from" | "to" | "highlight" | "shadow", label: string) => (
          <FieldRow key={key} label={label}>
            <ColorField label={`${name} ${label}`} value={hex((s as unknown as Record<string, number[]>)[key] ?? [0, 0, 0])} onChange={(h) => set({ [key]: rgb(h) } as Partial<LayerStyle>, true)} />
          </FieldRow>
        );
        const angle = <SliderRow key="angle" label={t("angle")} value={(s as { angle: number }).angle} min={-180} max={180} unit="°" onChange={(angle) => set({ angle } as Partial<LayerStyle>)} />;
        // Every style's own blend mode: its part mixes with what is under it inside the layer, not with the layers below.
        const blend = (
          <FieldRow key="blend" label={t("blend")}>
            <SelectField label={t("blend")} value={s.blend ?? "normal"} onChange={(v) => set({ blend: v === "normal" ? undefined : (v as BlendMode) }, true)} options={BLEND_MODES.map((m) => ({ value: m, label: tb(`blend.${m}`) }))} />
          </FieldRow>
        );
        const align =
          s.type === "gradientOverlay" ? (
            <FieldRow key="align" label={t("gradientAlign")}>
              <SegmentedField
                label={t("gradientAlign")}
                value={s.align ?? "canvas"}
                onChange={(v) => set({ align: v } as Partial<LayerStyle>, true)}
                options={[
                  { value: "canvas", label: t("alignCanvas") },
                  { value: "layer", label: t("alignWithLayer") },
                ]}
              />
            </FieldRow>
          ) : null;
        return (
          <InspectorSection
            key={`${s.type}-${i}`}
            id={`fx-${s.type}${nth ? `-${nth + 1}` : ""}`}
            title={name}
            enabled={s.visible !== false}
            {...(canEdit ? { onEnabledChange: (on: boolean) => set({ visible: on ? undefined : false } as Partial<LayerStyle>, true) } : {})}
            actions={
              canEdit ? (
                <IconAction label={t("removeStyle", { name })} tone="danger" onClick={() => onChange(fx.filter((_, j) => j !== i), `fx-remove-${Date.now()}`)}>
                  <Icons.Trash className="h-3.5 w-3.5" />
                </IconAction>
              ) : undefined
            }
          >
            {s.type !== "bevelEmboss" && blend}
            {s.type === "gradientOverlay" ? [color("from", t("from")), color("to", t("to")), pct("opacity"), angle, align] : s.type === "bevelEmboss" ? null : [color("color", t("color")), pct("opacity")]}
            {(s.type === "dropShadow" || s.type === "innerShadow") && [angle, px("distance", 200), s.type === "dropShadow" ? pct("spread") : pct("choke"), px("size", 200)]}
            {s.type === "satin" && [
              angle,
              px("distance", 200),
              px("size", 200),
              <FieldRow key="invert" label={t("invert")}>
                <SegmentedField
                  label={t("invert")}
                  value={s.invert ? "on" : "off"}
                  onChange={(v) => set({ invert: v === "on" ? true : undefined } as Partial<LayerStyle>, true)}
                  options={[
                    { value: "off", label: t("off") },
                    { value: "on", label: t("on") },
                  ]}
                />
              </FieldRow>,
            ]}
            {s.type === "outerGlow" && [pct("spread"), px("size", 200)]}
            {s.type === "innerGlow" && [
              pct("choke"),
              px("size", 200),
              <FieldRow key="source" label={t("source")}>
                <SegmentedField
                  label={t("source")}
                  value={s.source ?? "edge"}
                  onChange={(source) => set({ source: source === "edge" ? undefined : source } as Partial<LayerStyle>, true)}
                  options={[
                    { value: "edge", label: t("sources.edge") },
                    { value: "center", label: t("sources.center") },
                  ]}
                />
              </FieldRow>,
            ]}
            {s.type === "patternOverlay" && [
              <FieldRow key="pattern" label={t("pattern")}>
                <SelectField label={t("pattern")} value={s.pattern} onChange={(pattern) => set({ pattern } as Partial<LayerStyle>, true)} options={(["checks", "stripes", "dots", "grid"] as const).map((c) => ({ value: c, label: t(`patterns.${c}`) }))} />
              </FieldRow>,
              px("size", 200),
              angle,
            ]}
            {s.type === "bevelEmboss" && [
              <FieldRow key="bevelStyle" label={t("bevelStyle")}>
                <SegmentedField label={t("bevelStyle")} value={s.kind} onChange={(kind) => set({ kind } as Partial<LayerStyle>, true)} options={(["inner", "outer", "emboss"] as const).map((v) => ({ value: v, label: t(`bevelStyles.${v}`) }))} />
              </FieldRow>,
              <SliderRow key="depth" label={t("depth")} value={Math.round(s.depth * 100)} min={1} max={1000} unit="%" onChange={(v) => set({ depth: v / 100 } as Partial<LayerStyle>)} />,
              <FieldRow key="direction" label={t("direction")}>
                <SegmentedField label={t("direction")} value={s.direction} onChange={(direction) => set({ direction } as Partial<LayerStyle>, true)} options={(["up", "down"] as const).map((v) => ({ value: v, label: t(`directions.${v}`) }))} />
              </FieldRow>,
              px("size", 200),
              px("soften", 100),
              angle,
              <SliderRow key="altitude" label={t("altitude")} value={s.altitude} min={0} max={90} unit="°" onChange={(altitude) => set({ altitude } as Partial<LayerStyle>)} />,
              color("highlight", t("highlight")),
              <FieldRow key="highlightBlend" label={t("highlightBlend")}>
                <SelectField label={t("highlightBlend")} value={s.highlightBlend ?? "screen"} onChange={(v) => set({ highlightBlend: v === "screen" ? undefined : (v as BlendMode) }, true)} options={BLEND_MODES.map((m) => ({ value: m, label: tb(`blend.${m}`) }))} />
              </FieldRow>,
              color("shadow", t("shadow")),
              <FieldRow key="shadowBlend" label={t("shadowBlend")}>
                <SelectField label={t("shadowBlend")} value={s.shadowBlend ?? "multiply"} onChange={(v) => set({ shadowBlend: v === "multiply" ? undefined : (v as BlendMode) }, true)} options={BLEND_MODES.map((m) => ({ value: m, label: tb(`blend.${m}`) }))} />
              </FieldRow>,
              pct("opacity"),
            ]}
            {s.type === "stroke" && [
              px("size", 100),
              <FieldRow key="position" label={t("position")}>
                <SegmentedField label={t("position")} value={s.position} onChange={(position) => set({ position } as Partial<LayerStyle>, true)} options={(["outside", "inside", "center"] as const).map((p) => ({ value: p, label: t(`positions.${p}`) }))} />
              </FieldRow>,
            ]}
          </InspectorSection>
        );
      })}
    </>
  );
}

/** A new style of `type` added to a layer's styles: a layer may hold two of one kind, and each is its own part. */
export function withStyle(fx: LayerStyle[], type: LayerStyleType): LayerStyle[] {
  // The list stays grouped by kind, in the order the parts are stacked.
  return [...fx, defaultStyle(type)].sort((a, b) => STYLE_TYPES.indexOf(a.type) - STYLE_TYPES.indexOf(b.type));
}

/** A painting layer's brush mask: invert, turn off or on, apply into the pixels, delete. */
export function MaskSection({ enabled, onInvert, onEnabled, onApply, onDelete }: { enabled: boolean; onInvert: () => void; onEnabled: (on: boolean) => void; onApply?: () => void; onDelete: () => void }) {
  const t = useTranslations("editors.paintLayer");
  return (
    <InspectorSection title={t("mask")} id="mask" enabled={enabled} onEnabledChange={onEnabled}>
      <div className="flex justify-end gap-0.5" data-mask-actions="">
        <IconAction label={t("invertMask")} onClick={onInvert}>
          <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" />
          </svg>
        </IconAction>
        {onApply && (
          <IconAction label={t("applyMask")} onClick={onApply}>
            <Icons.Check className="h-3.5 w-3.5" />
          </IconAction>
        )}
        <IconAction label={t("deleteMask")} tone="danger" onClick={onDelete}>
          <Icons.Trash className="h-3.5 w-3.5" />
        </IconAction>
      </div>
    </InspectorSection>
  );
}
