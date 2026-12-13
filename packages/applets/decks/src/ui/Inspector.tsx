"use client";

/**
 * PROPERTIES — the right dock's body for what is selected (designcraft's Properties): Transform, Appearance, Text,
 * Image, Align and Quick actions for elements; with nothing selected, the slide (its layout, background, whether it
 * is shown) and the deck (its style, one of a few). Built from the creative kit's inspector parts, so it reads like
 * every other creative app's.
 *
 * An element bound to a layout placeholder says so in one quiet row; a value set here overrides only that value.
 */

import { cn } from "@commandagi/ui";
import {
  ColorField,
  FieldRow,
  IconAction,
  Inspector as KitInspector,
  InspectorSection,
  NumberField,
  QuickActions,
  SegmentedField,
  SelectField,
  SliderRow,
  type QuickAction,
} from "@commandagi/appkit-ui/studio/creative";
import { DECK_STYLES, resolveThemeColor } from "../document";
import {
  DECK_NODE,
  DECK_STYLE_NAMES,
  DEFAULT_GUTTER,
  type DeckBox,
  type DeckElementParams,
  type DeckImageParams,
  type DeckShapeParams,
  type DeckSlideParams,
  type DeckStyle,
  type DeckTextParams,
  type ResolvedElement,
  type ResolvedSlide,
  type ResolvedTheme,
  type TextAlign,
  type VerticalAlign,
} from "../types";
import { LiveSchemaForm, type PickContext } from "@commandagi/appkit-ui/operations";
import { useTranslations } from "../messages";
import { imageInspector } from "../operations";
import { DeckGlyph } from "./glyphs";
import type { AlignEdge, DistributeAxis } from "./selectionPalette";

export interface InspectorProps {
  slide: ResolvedSlide;
  theme: ResolvedTheme;
  selected: ResolvedElement[];
  editable: boolean;
  /** The layout names this deck offers, and the one the current slide is on. */
  layouts: string[];
  currentLayout: string | null;
  /** The deck's style, or null when its theme is one of its own. */
  style: DeckStyle | null;
  quickActions: QuickAction[];
  onPatchElement: (id: string, patch: Partial<DeckElementParams>) => void;
  onPatchBox: (id: string, patch: Partial<DeckBox>) => void;
  onPatchSlide: (patch: Partial<DeckSlideParams>) => void;
  onSetLayout: (name: string) => void;
  onSetStyle: (style: DeckStyle) => void;
  onAlign: (edge: AlignEdge) => void;
  /** The editor's pick sources: a picture's source is chosen as Insert image's is. */
  pick?: PickContext;
  /** The selection's units (an element, or a group), and how they are spaced: evenly, or by `spacing`. */
  distribute: { units: number; spacing: number | null; onSpacing: (spacing: number | null) => void; onDistribute: (axis: DistributeAxis) => void };
}

/** A colour as the kit's hex field shows it: a theme role resolved, a short hex made long, anything else black. */
function hexOf(value: string | undefined, theme: ResolvedTheme): string {
  const v = (resolveThemeColor(value, theme) ?? "").trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join("")}`.toLowerCase();
  return "#000000";
}

export function Inspector(props: InspectorProps) {
  const { slide, theme, selected, editable, layouts, currentLayout, style, quickActions, onPatchSlide, onSetLayout, onSetStyle } = props;
  const t = useTranslations("editors.decks.inspector");
  const styleLabel: Record<DeckStyle, string> = { plain: t("styles.plain"), ink: t("styles.ink"), editorial: t("styles.editorial"), signal: t("styles.signal") };
  const edgeLabel: Record<AlignEdge, string> = {
    left: t("alignEdges.left"),
    hcenter: t("alignEdges.hcenter"),
    right: t("alignEdges.right"),
    top: t("alignEdges.top"),
    vmiddle: t("alignEdges.vmiddle"),
    bottom: t("alignEdges.bottom"),
  };

  if (!selected.length) {
    return (
      <KitInspector label={t("title")}>
        <InspectorSection title={t("sections.slide")} id="slide">
          <FieldRow label={t("rows.layout")}>
            <SelectField label={t("rows.layout")} value={currentLayout ?? ""} options={layouts.map((name) => ({ value: name, label: name }))} onChange={(name) => editable && onSetLayout(name)} className="w-full" />
          </FieldRow>
          <FieldRow label={t("rows.background")}>
            <ColorField label={t("rows.background")} value={hexOf(slide.background, theme)} onChange={(background) => editable && onPatchSlide({ background })} />
          </FieldRow>
          <FieldRow label={t("rows.present")}>
            <SegmentedField
              label={t("rows.present")}
              value={slide.hidden ? "skip" : "show"}
              options={[
                { value: "show", label: t("present.show") },
                { value: "skip", label: t("present.skip") },
              ]}
              onChange={(v) => editable && onPatchSlide({ hidden: v === "skip" || undefined })}
            />
          </FieldRow>
        </InspectorSection>
        <InspectorSection title={t("sections.style")} id="style">
          <div role="radiogroup" aria-label={t("sections.style")} className="grid grid-cols-2 gap-2 pt-0.5">
            {DECK_STYLE_NAMES.map((name) => {
              const s = DECK_STYLES[name];
              return (
                <button
                  key={name}
                  type="button"
                  role="radio"
                  aria-checked={style === name}
                  aria-label={styleLabel[name]}
                  data-style={name}
                  disabled={!editable}
                  onClick={() => onSetStyle(name)}
                  className={cn("flex flex-col gap-1 rounded-sm p-0.5 text-left", style === name ? "shadow-[0_0_0_2px_var(--accent)]" : "hover:shadow-[0_0_0_1px_var(--line-strong)]")}
                >
                  <span className="flex h-12 flex-col justify-center gap-1 rounded-[2px] px-2 shadow-[0_0_0_1px_rgba(0,0,0,.1)]" style={{ background: s.background }}>
                    <span className="truncate text-[12px] font-bold leading-none" style={{ color: s.text, fontFamily: s.headingFamily ?? s.fontFamily }}>
                      Aa
                    </span>
                    <span className="h-1 w-8 rounded-full" style={{ background: s.accent }} />
                  </span>
                  <span className="text-text-soft px-0.5 text-[11px]">{styleLabel[name]}</span>
                </button>
              );
            })}
          </div>
        </InspectorSection>
      </KitInspector>
    );
  }

  return (
    <KitInspector label={t("title")}>
      {selected.length === 1 ? <ElementSections {...props} el={selected[0]!} /> : null}
      <InspectorSection title={selected.length > 1 ? t("sections.alignSelection") : t("sections.alignSlide")} id="align">
        <div className="flex flex-wrap gap-0.5">
          {(
            [
              ["left", <DeckGlyph.AlignLeft key="l" />],
              ["hcenter", <DeckGlyph.AlignHCenter key="hc" />],
              ["right", <DeckGlyph.AlignRight key="r" />],
              ["top", <DeckGlyph.AlignTop key="t" />],
              ["vmiddle", <DeckGlyph.AlignVMiddle key="vm" />],
              ["bottom", <DeckGlyph.AlignBottom key="b" />],
            ] as const
          ).map(([edge, glyph]) => (
            <IconAction key={edge} label={edgeLabel[edge]} disabled={!editable} data-align={edge} onClick={() => props.onAlign(edge)}>
              {glyph}
            </IconAction>
          ))}
        </div>
        {props.distribute.units >= 2 && <DistributeRow {...props.distribute} editable={editable} />}
      </InspectorSection>
      <QuickActions actions={quickActions} />
    </KitInspector>
  );
}

function ElementSections({ el, theme, editable, currentLayout, onPatchElement, onPatchBox, pick }: InspectorProps & { el: ResolvedElement }) {
  const t = useTranslations("editors.decks.inspector");
  const patch = (p: Partial<DeckElementParams>) => editable && onPatchElement(el.id, p);
  const box = (p: Partial<DeckBox>) => editable && onPatchBox(el.id, p);
  const text = el.params as DeckTextParams;
  const image = el.params as DeckImageParams;
  const shape = el.params as DeckShapeParams;
  const ph = el.placeholder;
  const locked = !!(el.params as { locked?: boolean }).locked;
  const markLabel = { bold: t("bold"), italic: t("italic"), underline: t("underline") };
  const alignLabel: Record<TextAlign, string> = { left: t("align.left"), center: t("align.center"), right: t("align.right"), justify: t("align.justify") };
  const valignLabel: Record<VerticalAlign, string> = { top: t("valign.top"), middle: t("valign.middle"), bottom: t("valign.bottom") };
  const num = (label: string, value: number, set: (v: number) => void, extra: { min?: number; unit?: string } = {}) => (
    <NumberField label={label} aria-label={label} value={value} onChange={set} disabled={!editable || locked} {...extra} />
  );

  return (
    <>
      <InspectorSection title={t("sections.transform")} id="transform">
        {ph && (
          <FieldRow label={t("rows.placeholder")}>
            <span className="text-muted truncate font-mono text-[10.5px]">{t("placeholderOf", { name: ph.name, layout: currentLayout ?? "" })}</span>
          </FieldRow>
        )}
        <FieldRow label={t("rows.position")}>
          {num(t("rows.x"), el.box.x, (x) => box({ x: Math.round(x) }))}
          {num(t("rows.y"), el.box.y, (y) => box({ y: Math.round(y) }))}
        </FieldRow>
        <FieldRow label={t("rows.size")}>
          {num(t("rows.w"), el.box.w, (w) => box({ w: Math.round(w) }), { min: 1 })}
          {num(t("rows.h"), el.box.h, (h) => box({ h: Math.round(h) }), { min: 1 })}
        </FieldRow>
        <FieldRow label={t("rows.rotation")}>
          <NumberField aria-label={t("rows.rotation")} value={el.box.rotation ?? 0} unit="°" min={-360} max={360} disabled={!editable || locked} onChange={(rotation) => box({ rotation: Math.round(rotation) })} />
        </FieldRow>
      </InspectorSection>

      <InspectorSection title={t("sections.appearance")} id="appearance">
        {el.type === DECK_NODE.shape && shape.shape !== "line" && (
          <FieldRow label={t("rows.fill")}>
            <ColorField label={t("rows.fill")} value={hexOf(shape.fill ?? "theme:accent", theme)} onChange={(fill) => patch({ fill } as Partial<DeckShapeParams>)} />
          </FieldRow>
        )}
        {el.type === DECK_NODE.shape && (
          <FieldRow label={t("rows.stroke")}>
            <ColorField label={t("rows.stroke")} value={hexOf(shape.stroke ?? theme.text, theme)} onChange={(stroke) => patch({ stroke, ...(shape.strokeWidth ? {} : { strokeWidth: 2 }) } as Partial<DeckShapeParams>)} />
            <NumberField aria-label={t("rows.strokeWidth")} value={shape.strokeWidth ?? 0} min={0} max={64} unit="px" disabled={!editable} onChange={(strokeWidth) => patch({ strokeWidth } as Partial<DeckShapeParams>)} />
          </FieldRow>
        )}
        {el.type === DECK_NODE.shape && shape.shape === "rect" && (
          <FieldRow label={t("rows.corners")}>
            <NumberField aria-label={t("rows.corners")} value={shape.cornerRadius ?? 0} min={0} max={360} unit="px" disabled={!editable} onChange={(cornerRadius) => patch({ cornerRadius: Math.round(cornerRadius) || undefined } as Partial<DeckShapeParams>)} />
          </FieldRow>
        )}
        <SliderRow label={t("rows.opacity")} value={Math.round((el.opacity ?? 1) * 100)} min={0} max={100} unit="%" defaultValue={100} disabled={!editable} onChange={(v) => patch({ opacity: v >= 100 ? undefined : v / 100 })} />
      </InspectorSection>

      {el.type === DECK_NODE.text && (
        <InspectorSection title={t("sections.text")} id="text">
          <FieldRow label={t("rows.fontSize")}>
            <NumberField aria-label={t("rows.fontSize")} value={text.fontSizePx ?? ph?.fontSizePx ?? theme.bodySizePx} min={4} max={400} unit="px" disabled={!editable} onChange={(fontSizePx) => patch({ fontSizePx: Math.round(fontSizePx) } as Partial<DeckTextParams>)} />
          </FieldRow>
          <FieldRow label={t("rows.color")}>
            <ColorField label={t("rows.color")} value={hexOf(text.color ?? ph?.color ?? theme.text, theme)} onChange={(color) => patch({ color } as Partial<DeckTextParams>)} />
          </FieldRow>
          <FieldRow label={t("rows.style")}>
            <span className="inline-flex gap-0.5">
              {(
                [
                  ["bold", text.bold ?? ph?.bold ?? false, <DeckGlyph.Bold key="b" />],
                  ["italic", text.italic ?? ph?.italic ?? false, <DeckGlyph.Italic key="i" />],
                  ["underline", text.underline ?? false, <DeckGlyph.Underline key="u" />],
                ] as const
              ).map(([k, on, glyph]) => (
                <IconAction key={k} label={markLabel[k]} pressed={on} disabled={!editable} onClick={() => patch({ [k]: !on } as Partial<DeckTextParams>)}>
                  {glyph}
                </IconAction>
              ))}
            </span>
          </FieldRow>
          <FieldRow label={t("rows.align")}>
            <SegmentedField<TextAlign>
              label={t("rows.align")}
              value={text.align ?? ph?.align ?? "left"}
              options={(["left", "center", "right", "justify"] as const).map((a) => ({ value: a, label: alignLabel[a], icon: { left: <DeckGlyph.TextLeft />, center: <DeckGlyph.TextCenter />, right: <DeckGlyph.TextRight />, justify: <DeckGlyph.TextJustify /> }[a] }))}
              onChange={(align) => patch({ align } as Partial<DeckTextParams>)}
            />
          </FieldRow>
          <FieldRow label={t("rows.vertical")}>
            <SegmentedField<VerticalAlign>
              label={t("rows.vertical")}
              value={text.valign ?? ph?.valign ?? "top"}
              options={(["top", "middle", "bottom"] as const).map((a) => ({ value: a, label: valignLabel[a] }))}
              onChange={(valign) => patch({ valign } as Partial<DeckTextParams>)}
            />
          </FieldRow>
        </InspectorSection>
      )}

      {el.type === DECK_NODE.text && (
        <InspectorSection title={t("sections.textFrame")} id="text-frame" defaultOpen={(text.columns ?? 1) > 1 || !!text.inset}>
          <FieldRow label={t("rows.columns")}>
            <NumberField aria-label={t("rows.columns")} value={text.columns ?? 1} min={1} max={6} disabled={!editable} onChange={(c) => patch({ columns: Math.round(c) > 1 ? Math.round(c) : undefined } as Partial<DeckTextParams>)} />
          </FieldRow>
          {(text.columns ?? 1) > 1 && (
            <FieldRow label={t("rows.gutter")}>
              <NumberField aria-label={t("rows.gutter")} value={text.gutter ?? DEFAULT_GUTTER} min={0} max={400} unit="px" disabled={!editable} onChange={(g) => patch({ gutter: Math.round(g) } as Partial<DeckTextParams>)} />
            </FieldRow>
          )}
          <FieldRow label={t("rows.inset")}>
            <NumberField aria-label={t("rows.inset")} value={text.inset ?? 0} min={0} max={200} unit="px" disabled={!editable} onChange={(i) => patch({ inset: Math.round(i) || undefined } as Partial<DeckTextParams>)} />
          </FieldRow>
        </InspectorSection>
      )}

      {el.type === DECK_NODE.image && (
        <InspectorSection title={t("sections.image")} id="image">
          <ImageFields image={image} editable={editable} pick={pick} onPatch={(p) => patch(p as Partial<DeckImageParams>)} />
        </InspectorSection>
      )}
    </>
  );
}

/**
 * Distribute (Illustrator's Distribute Spacing): the units spaced evenly between the outer two (three or more), or
 * by the spacing typed (two or more), along one axis.
 */
function DistributeRow({ units, spacing, onSpacing, onDistribute, editable }: InspectorProps["distribute"] & { editable: boolean }) {
  const t = useTranslations("editors.decks.inspector");
  const can = editable && (spacing !== null || units >= 3);
  const label: Record<DistributeAxis, string> = { horizontal: t("distribute.horizontal"), vertical: t("distribute.vertical") };
  return (
    <FieldRow label={t("rows.distribute")}>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-0.5">
        {(
          [
            ["horizontal", <DeckGlyph.DistributeH key="h" />],
            ["vertical", <DeckGlyph.DistributeV key="v" />],
          ] as const
        ).map(([axis, glyph]) => (
          <IconAction key={axis} label={label[axis]} disabled={!can} data-distribute={axis} onClick={() => onDistribute(axis)}>
            {glyph}
          </IconAction>
        ))}
        <input
          aria-label={t("rows.spacing")}
          title={t("rows.spacing")}
          inputMode="numeric"
          disabled={!editable}
          placeholder={t("spacingAuto")}
          defaultValue={spacing ?? ""}
          key={spacing ?? "auto"}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          onBlur={(e) => {
            const v = e.currentTarget.value.trim();
            const n = Number(v);
            onSpacing(v === "" || !Number.isFinite(n) ? null : Math.max(0, Math.round(n)));
          }}
          className="border-line hover:border-line-strong focus:border-accent text-text placeholder:text-muted ml-1 h-6 min-w-0 flex-1 rounded-sm border bg-transparent px-1.5 text-right font-mono text-[11px] tabular-nums outline-none"
        />
      </span>
    </FieldRow>
  );
}

/**
 * A picture's source, fit and alt text: Insert image's declaration (`imageInspector`), so the panel that put it on the
 * slide and this section name, check and choose them alike. Each field is written when its change is complete; an
 * empty source is refused at its field and not written.
 */
function ImageFields({ image, editable, pick, onPatch }: { image: DeckImageParams; editable: boolean; pick?: PickContext; onPatch: (patch: Record<string, unknown>) => void }) {
  const { schema, labels } = imageInspector();
  const value = Object.fromEntries((["src", "fit", "alt"] as const).flatMap((k) => (image[k] === undefined ? [] : [[k, image[k]]])));
  return <LiveSchemaForm schema={schema} value={value} pick={pick} labels={{ ...labels, fields: "params" }} onCommit={onPatch} disabled={!editable} />;
}
