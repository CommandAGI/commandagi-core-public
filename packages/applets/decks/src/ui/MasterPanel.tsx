"use client";

/**
 * THE MASTER PANEL — the right dock in master view (PowerPoint's Slide Master, InDesign's parent pages): on the master,
 * its background and the text style of each role (Title, Subtitle, Body), which every slide's placeholder of that role
 * takes unless its layout says otherwise; on a layout, its placeholders, and the selected one's box and type. Every
 * change is one edit of the deck, written into its `<master>`; the slides follow at once.
 */

import { cn } from "@commandagi/ui";
import { ColorField, FieldRow, IconAction, Inspector as KitInspector, InspectorSection, NumberField, SegmentedField } from "@commandagi/appkit-ui/studio/creative";
import { literals } from "@commandagi/document/graph";
import { resolveThemeColor } from "../document";
import { PLACEHOLDER_ID, STYLE_ROLES } from "../master";
import type { DeckBox, DeckLayoutParams, DeckMasterParams, PlaceholderDef, PlaceholderRole, ResolvedTheme, TextAlign, TextStyleDef, VerticalAlign } from "../types";
import type { GraphNode } from "@commandagi/document/graph/types";
import { useTranslations } from "../messages";
import { DeckGlyph } from "./glyphs";

export interface MasterPanelProps {
  master: GraphNode;
  /** The layout shown, or null for the master. */
  layout: GraphNode | null;
  theme: ResolvedTheme;
  selectedIds: readonly string[];
  editable: boolean;
  onSelect: (ids: string[]) => void;
  onBackground: (background: string) => void;
  onStyle: (role: PlaceholderRole, patch: Partial<TextStyleDef>) => void;
  onPlaceholder: (name: string, patch: Partial<Omit<PlaceholderDef, "box">> & { box?: Partial<DeckBox> }) => void;
}

function hexOf(value: string | undefined, theme: ResolvedTheme): string {
  const v = (resolveThemeColor(value, theme) ?? "").trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join("")}`.toLowerCase();
  return "#000000";
}

export function MasterPanel({ master, layout, theme, selectedIds, editable, onSelect, onBackground, onStyle, onPlaceholder }: MasterPanelProps) {
  const t = useTranslations("editors.decks.inspector");
  const roleLabel: Record<PlaceholderRole, string> = {
    title: t("roles.title"),
    subtitle: t("roles.subtitle"),
    body: t("roles.body"),
    image: t("roles.image"),
    caption: t("roles.caption"),
    footer: t("roles.footer"),
    slideNumber: t("roles.slideNumber"),
  };
  const styleTitle: Record<string, string> = { title: t("roleStyle.title"), subtitle: t("roleStyle.subtitle"), body: t("roleStyle.body") };
  const mp = literals(master) as unknown as DeckMasterParams;

  if (!layout) {
    return (
      <KitInspector label={t("sections.master")}>
        <InspectorSection title={t("sections.master")} id="master">
          <FieldRow label={t("rows.background")}>
            <ColorField label={t("rows.background")} value={hexOf(mp.background ?? theme.background, theme)} onChange={(c) => editable && onBackground(c)} />
          </FieldRow>
        </InspectorSection>
        {STYLE_ROLES.map((role) => {
          const style = mp.textStyles?.[role] ?? {};
          const heading = role === "title" || role === "subtitle";
          return (
            <InspectorSection key={role} title={styleTitle[role]!} id={`style-${role}`} defaultOpen={role === "title"}>
              <TypeRows
                values={{ fontSizePx: style.fontSizePx ?? (heading ? theme.titleSizePx : theme.bodySizePx), color: style.color ?? (role === "title" ? theme.text : `theme:${role === "subtitle" ? "muted" : "body"}`), bold: style.bold ?? false, italic: style.italic ?? false, align: style.align ?? "left" }}
                theme={theme}
                editable={editable}
                onChange={(patch) => onStyle(role, patch)}
              />
            </InspectorSection>
          );
        })}
      </KitInspector>
    );
  }

  const lp = literals(layout) as unknown as DeckLayoutParams;
  const selected = lp.placeholders.find((ph) => selectedIds.includes(PLACEHOLDER_ID + ph.name));
  const style = selected ? (mp.textStyles?.[selected.role] ?? {}) : {};
  const boxLabel = { x: t("rows.x"), y: t("rows.y"), w: t("rows.w"), h: t("rows.h") };
  return (
    <KitInspector label={t("sections.layout")}>
      <InspectorSection title={lp.name} id="layout">
        <div role="listbox" aria-label={t("rows.placeholders")} className="flex flex-col py-0.5">
          {lp.placeholders.map((ph) => {
            const on = ph === selected;
            return (
              <button
                key={ph.name}
                type="button"
                role="option"
                aria-selected={on}
                data-placeholder={ph.name}
                onClick={() => onSelect([PLACEHOLDER_ID + ph.name])}
                className={cn("flex h-7 items-center justify-between rounded-sm px-1.5 text-left text-[12px]", on ? "bg-accent-soft text-text-strong" : "text-text-soft hover:bg-panel-3")}
              >
                <span className="truncate">{ph.name}</span>
                <span className="text-muted text-[10.5px]">{roleLabel[ph.role]}</span>
              </button>
            );
          })}
        </div>
      </InspectorSection>
      {selected && (
        <InspectorSection title={t("sections.placeholder")} id="placeholder">
          {([["position", ["x", "y"]], ["size", ["w", "h"]]] as const).map(([row, keys]) => (
            <FieldRow key={row} label={t(`rows.${row}`)}>
              {keys.map((k) => (
                <NumberField key={k} label={boxLabel[k]} aria-label={boxLabel[k]} value={selected.box[k]} min={k === "w" || k === "h" ? 1 : undefined} disabled={!editable} onChange={(v) => onPlaceholder(selected.name, { box: { [k]: Math.round(v) } })} />
              ))}
            </FieldRow>
          ))}
          <TypeRows
            values={{
              fontSizePx: selected.fontSizePx ?? style.fontSizePx ?? (selected.role === "title" || selected.role === "subtitle" ? theme.titleSizePx : theme.bodySizePx),
              color: selected.color ?? style.color ?? theme.text,
              bold: selected.bold ?? style.bold ?? false,
              italic: selected.italic ?? style.italic ?? false,
              align: selected.align ?? style.align ?? "left",
              valign: selected.valign ?? "top",
            }}
            theme={theme}
            editable={editable}
            onChange={(patch) => onPlaceholder(selected.name, patch)}
          />
        </InspectorSection>
      )}
    </KitInspector>
  );
}

/** Size, colour, bold and italic, alignment (and vertical alignment, for a placeholder). */
function TypeRows({
  values,
  theme,
  editable,
  onChange,
}: {
  values: { fontSizePx: number; color: string; bold: boolean; italic: boolean; align: TextAlign; valign?: VerticalAlign };
  theme: ResolvedTheme;
  editable: boolean;
  onChange: (patch: Partial<TextStyleDef> & { valign?: VerticalAlign }) => void;
}) {
  const t = useTranslations("editors.decks.inspector");
  const set = (patch: Partial<TextStyleDef> & { valign?: VerticalAlign }) => editable && onChange(patch);
  const alignLabel: Record<TextAlign, string> = { left: t("align.left"), center: t("align.center"), right: t("align.right"), justify: t("align.justify") };
  const valignLabel: Record<VerticalAlign, string> = { top: t("valign.top"), middle: t("valign.middle"), bottom: t("valign.bottom") };
  const marks = { bold: t("bold"), italic: t("italic") };
  return (
    <>
      <FieldRow label={t("rows.fontSize")}>
        <NumberField aria-label={t("rows.fontSize")} value={values.fontSizePx} min={4} max={400} unit="px" disabled={!editable} onChange={(v) => set({ fontSizePx: Math.round(v) })} />
      </FieldRow>
      <FieldRow label={t("rows.color")}>
        <ColorField label={t("rows.color")} value={hexOf(values.color, theme)} onChange={(color) => set({ color })} />
      </FieldRow>
      <FieldRow label={t("rows.style")}>
        <span className="inline-flex gap-0.5">
          {(
            [
              ["bold", values.bold, <DeckGlyph.Bold key="b" />],
              ["italic", values.italic, <DeckGlyph.Italic key="i" />],
            ] as const
          ).map(([k, on, glyph]) => (
            <IconAction key={k} label={marks[k]} pressed={on} disabled={!editable} onClick={() => set({ [k]: !on })}>
              {glyph}
            </IconAction>
          ))}
        </span>
      </FieldRow>
      <FieldRow label={t("rows.align")}>
        <SegmentedField<TextAlign>
          label={t("rows.align")}
          value={values.align}
          options={(["left", "center", "right", "justify"] as const).map((a) => ({ value: a, label: alignLabel[a], icon: { left: <DeckGlyph.TextLeft />, center: <DeckGlyph.TextCenter />, right: <DeckGlyph.TextRight />, justify: <DeckGlyph.TextJustify /> }[a] }))}
          onChange={(align) => set({ align })}
        />
      </FieldRow>
      {values.valign && (
        <FieldRow label={t("rows.vertical")}>
          <SegmentedField<VerticalAlign> label={t("rows.vertical")} value={values.valign} options={(["top", "middle", "bottom"] as const).map((a) => ({ value: a, label: valignLabel[a] }))} onChange={(valign) => set({ valign })} />
        </FieldRow>
      )}
    </>
  );
}
