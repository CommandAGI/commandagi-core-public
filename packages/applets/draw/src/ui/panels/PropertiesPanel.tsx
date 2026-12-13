"use client";
// THE PROPERTIES PANEL (the right dock's first tab), laid out as Illustrator's: what is selected, then Transform,
// Appearance, the kind's own section (Character, Connector), Align, Pathfinder when two or more shapes are selected,
// and Quick actions; a selected link adds its file and parameters. With nothing selected it shows the document: the
// artboard.
// Presentational: every change is a callback that edits the graph, and so the code file.
import type { ReactNode } from "react";
import { cn } from "@commandagi/ui";
import {
  ColorField,
  FieldRow,
  IconAction,
  Inspector,
  InspectorSection,
  KitIcon,
  NumberField,
  QuickActions,
  SegmentedField,
  SelectField,
  SliderRow,
  type QuickAction,
} from "@commandagi/appkit-ui/studio/creative";
import { LiveSchemaForm, toolMessages } from "@commandagi/appkit-ui/operations";
import { literals } from "@commandagi/document/graph";
import type { GraphNode, Bounds } from "../graphdoc.js";
import { COMPOUND_OP, type PathfinderOp } from "../pathops.js";
import type { DrawAlignEdge } from "../selectionPalette.js";
import { useTranslations } from "../../messages.js";
import { POLYGON_TOOL } from "../../operations.js";
import { ALIGN_GLYPHS, PATHFINDER_GLYPHS } from "./glyphs.js";

/** The kinds Properties names, by node type: "Rectangle", "Path". */
export const KIND_KEYS: Record<string, string> = {
  rect: "rect",
  ellipse: "ellipse",
  polygon: "polygon",
  path: "path",
  text: "text",
  group: "group",
  image: "image",
  connector: "connector",
  "draw.instance": "instance",
  "raster-layer": "raster",
  compound: "compound",
  clip: "clipGroup",
};

const PAINTED = new Set(["rect", "ellipse", "polygon", "path", "compound"]);
const ROTATES = new Set(["rect", "ellipse", "polygon", "path", "text", "image"]);
const FONTS = ["Inter, system-ui, sans-serif", "Georgia, serif", "ui-monospace, monospace", "system-ui, sans-serif"];

export function PropertiesPanel({
  nodes,
  bounds,
  doc,
  onDoc,
  selectionExtra,
  onPatch,
  onCommitPatch,
  onBox,
  onRotate,
  onAlign,
  onDistribute,
  onAlignTo,
  onPathfinder,
  onExpand,
  quickActions,
}: {
  /** The selected nodes (empty: the document). */
  nodes: GraphNode[];
  /** The selection's box in page px. */
  bounds: Bounds | null;
  doc: { w: number; h: number; background: string | null };
  onDoc: (patch: { w?: number; h?: number; background?: string | null }) => void;
  /** More sections for the one selected node (a link's file and parameters). */
  selectionExtra?: ReactNode;
  /** Set inputs on every selected node while a control moves (coalesced into one undo step). */
  onPatch: (patch: Record<string, unknown>) => void;
  /** Set inputs once (a typed value, a click). */
  onCommitPatch: (patch: Record<string, unknown>) => void;
  /** Move or resize the selection's box. */
  onBox: (box: Partial<Bounds>) => void;
  onRotate: (degrees: number) => void;
  onAlign: (edge: DrawAlignEdge) => void;
  onDistribute: (axis: "h" | "v") => void;
  /** Open the Align operation's panel (which edge, and to the selection or the artboard). */
  onAlignTo: () => void;
  /** With two or more shapes, make them a compound; with one compound, change its operation. */
  onPathfinder: (op: PathfinderOp) => void;
  /** Make the selected compound one path. */
  onExpand: () => void;
  quickActions: QuickAction[];
}) {
  const t = useTranslations("editors.draw.properties");
  if (!nodes.length) {
    return (
      <Inspector label={t("label")}>
        <div className="text-muted px-[var(--rdock-inset,14px)] pb-1 pt-2.5 text-[11px]">{t("document")}</div>
        <InspectorSection title={t("sections.artboard")} id="artboard">
          {/* Two or three numbers share the value column: their unit (px, the document's) is left to the single ones. */}
          <FieldRow label={t("fields.size")}>
            <NumberField label={t("fields.w")} value={doc.w} min={1} onChange={(w) => onDoc({ w: Math.max(1, Math.round(w)) })} onCommit={(w) => onDoc({ w: Math.max(1, Math.round(w)) })} />
            <NumberField label={t("fields.h")} value={doc.h} min={1} onChange={(h) => onDoc({ h: Math.max(1, Math.round(h)) })} onCommit={(h) => onDoc({ h: Math.max(1, Math.round(h)) })} />
          </FieldRow>
          <FieldRow label={t("fields.background")}>
            <Paint value={doc.background} onChange={(v) => onDoc({ background: v })} label={t("fields.background")} />
          </FieldRow>
        </InspectorSection>
        <QuickActions title={t("sections.quickActions")} actions={quickActions} />
      </Inspector>
    );
  }

  const node = nodes[0]!;
  const p = literals(node);
  const num = (k: string, d = 0) => (typeof p[k] === "number" ? (p[k] as number) : d);
  const str = (k: string, d = "") => (typeof p[k] === "string" ? (p[k] as string) : d);
  const same = (type: string) => nodes.every((n) => n.type === type);
  const painted = nodes.every((n) => PAINTED.has(n.type));
  const rotates = nodes.length === 1 && ROTATES.has(node.type);
  const kind = KIND_KEYS[node.type] ?? "object";
  const title = nodes.length > 1 ? t("objects", { count: nodes.length }) : t(`kinds.${kind}`);
  const fill = paintOf(p.fill);
  const stroke = typeof p.strokeColor === "string" && p.strokeColor ? (p.strokeColor as string) : null;
  const deg = Math.round(((num("rotation") * 180) / Math.PI) * 10) / 10;

  return (
    <Inspector label={t("label")}>
      <div className="text-text-soft px-[var(--rdock-inset,14px)] pb-1 pt-2.5 text-[11px]" data-selection-kind={nodes.length > 1 ? "objects" : kind}>
        {title}
      </div>
      {bounds && node.type !== "connector" && (
        <InspectorSection title={t("sections.transform")} id="transform">
          <FieldRow label={t("fields.position")}>
            <NumberField label="X" value={round(bounds.x)} onChange={(x) => onBox({ x })} onCommit={(x) => onBox({ x })} />
            <NumberField label="Y" value={round(bounds.y)} onChange={(y) => onBox({ y })} onCommit={(y) => onBox({ y })} />
          </FieldRow>
          <FieldRow label={t("fields.size")}>
            <NumberField label="W" value={round(bounds.w)} min={1} onChange={(w) => onBox({ w: Math.max(1, w) })} onCommit={(w) => onBox({ w: Math.max(1, w) })} />
            <NumberField label="H" value={round(bounds.h)} min={1} onChange={(h) => onBox({ h: Math.max(1, h) })} onCommit={(h) => onBox({ h: Math.max(1, h) })} />
          </FieldRow>
          {rotates && (
            <FieldRow label={t("fields.rotate")}>
              <NumberField label="∠" value={deg} unit="°" precision={1} onChange={onRotate} onCommit={onRotate} />
            </FieldRow>
          )}
          {same("rect") && (
            <FieldRow label={t("fields.cornerRadius")}>
              <NumberField value={num("rx")} min={0} unit="px" onChange={(v) => onPatch({ rx: Math.max(0, v) })} onCommit={(v) => onCommitPatch({ rx: Math.max(0, v) })} />
            </FieldRow>
          )}
          {/* A polygon's sides: the Polygon tool's declared option, with its name and its bounds. */}
          {same("polygon") && (
            <LiveSchemaForm
              schema={POLYGON_TOOL.options}
              value={{ sides: num("sides", 5) }}
              onPreview={onPatch}
              onCommit={onCommitPatch}
              labels={{ ...toolMessages(POLYGON_TOOL), fields: "options" }}
            />
          )}
        </InspectorSection>
      )}

      {selectionExtra}

      {(painted || same("text")) && (
        <InspectorSection title={t("sections.appearance")} id="appearance">
          <FieldRow label={t("fields.fill")}>
            {fill.kind === "pattern" ? (
              <span className="text-text-soft text-[11px]">{t("pattern")}</span>
            ) : (
              <Paint value={fill.kind === "solid" ? fill.color : null} onChange={(v) => onCommitPatch({ fill: v ?? "none" })} label={t("fields.fill")} />
            )}
          </FieldRow>
          {painted && (
            <FieldRow label={t("fields.stroke")}>
              <Paint
                value={stroke}
                onChange={(v) => onCommitPatch(v ? { strokeColor: v, strokeWidth: num("strokeWidth") || 1 } : { strokeColor: undefined, strokeWidth: undefined })}
                label={t("fields.stroke")}
              />
            </FieldRow>
          )}
          {painted && stroke && (
            <FieldRow label={t("fields.weight")}>
              <NumberField
                aria-label={t("fields.weight")}
                value={num("strokeWidth", 1)}
                min={0}
                step={0.5}
                precision={1}
                unit="px"
                onChange={(v) => onPatch({ strokeWidth: Math.max(0, v) })}
                onCommit={(v) => onCommitPatch({ strokeWidth: Math.max(0, v) })}
              />
            </FieldRow>
          )}
          <SliderRow
            label={t("fields.opacity")}
            value={Math.round(num("opacity", 1) * 100)}
            min={0}
            max={100}
            unit="%"
            defaultValue={100}
            onChange={(v) => onPatch({ opacity: v / 100 })}
            onCommit={(v) => onCommitPatch({ opacity: v / 100 })}
          />
        </InspectorSection>
      )}

      {same("text") && (
        <InspectorSection title={t("sections.character")} id="character">
          <FieldRow label={t("fields.font")}>
            <SelectField
              label={t("fields.font")}
              value={str("family", FONTS[0])}
              options={[...new Set([str("family", FONTS[0]), ...FONTS])].map((f) => ({ value: f, label: f.split(",")[0]!.replace(/^ui-/, "") }))}
              onChange={(family) => onCommitPatch({ family })}
            />
          </FieldRow>
          <FieldRow label={t("fields.fontSize")}>
            <NumberField value={num("size", 48)} min={1} unit="px" onChange={(v) => onPatch({ size: Math.max(1, v) })} onCommit={(v) => onCommitPatch({ size: Math.max(1, v) })} />
          </FieldRow>
          <FieldRow label={t("fields.leading")}>
            {/* Auto is 120% of the size, shown in parentheses as Illustrator does; a typed value sets it. */}
            <button
              type="button"
              aria-pressed={typeof p.leading !== "number"}
              onClick={() => onCommitPatch({ leading: typeof p.leading === "number" ? undefined : Math.round(num("size", 48) * 1.2 * 10) / 10 })}
              className={cn("h-6 rounded-sm px-1.5 text-[11px]", typeof p.leading !== "number" ? "bg-accent-soft text-text" : "text-text-soft hover:bg-panel-3")}
            >
              {t("fields.auto")}
            </button>
            <NumberField
              aria-label={t("fields.leading")}
              value={typeof p.leading === "number" ? (p.leading as number) : Math.round(num("size", 48) * 1.2 * 10) / 10}
              min={0}
              step={1}
              precision={1}
              unit="px"
              onChange={(v) => onPatch({ leading: Math.max(0, v) })}
              onCommit={(v) => onCommitPatch({ leading: Math.max(0, v) })}
            />
          </FieldRow>
          <FieldRow label={t("fields.tracking")}>
            <NumberField aria-label={t("fields.tracking")} value={num("tracking", 0)} step={10} unit="‰" onChange={(v) => onPatch({ tracking: Math.round(v) || undefined })} onCommit={(v) => onCommitPatch({ tracking: Math.round(v) || undefined })} />
          </FieldRow>
          <FieldRow label={t("fields.kerning")}>
            <SelectField
              label={t("fields.kerning")}
              value={str("kerning", "auto")}
              options={[
                { value: "auto", label: t("kerning.auto") },
                { value: "none", label: t("kerning.none") },
              ]}
              onChange={(k) => onCommitPatch({ kerning: k === "auto" ? undefined : k })}
            />
          </FieldRow>
        </InspectorSection>
      )}

      {same("text") && (
        <InspectorSection title={t("sections.paragraph")} id="paragraph">
          <FieldRow label={t("fields.align")}>
            <SegmentedField
              label={t("fields.align")}
              value={str("align", "left") as "left" | "center" | "right"}
              options={[
                { value: "left", label: t("align.left"), icon: ALIGN_GLYPHS.left },
                { value: "center", label: t("align.center"), icon: ALIGN_GLYPHS.centerH },
                { value: "right", label: t("align.right"), icon: ALIGN_GLYPHS.right },
              ]}
              onChange={(align) => onCommitPatch({ align })}
            />
          </FieldRow>
          <FieldRow label={t("fields.indents")}>
            {(["indentLeft", "indentRight", "indentFirst"] as const).map((k) => (
              <NumberField key={k} label={PARAGRAPH_GLYPHS[k]} aria-label={t(`fields.${k}`)} value={num(k, 0)} width={44} onChange={(v) => onPatch({ [k]: v || undefined })} onCommit={(v) => onCommitPatch({ [k]: v || undefined })} />
            ))}
          </FieldRow>
          <FieldRow label={t("fields.spacing")}>
            {(["spaceBefore", "spaceAfter"] as const).map((k) => (
              <NumberField key={k} label={PARAGRAPH_GLYPHS[k]} aria-label={t(`fields.${k}`)} value={num(k, 0)} min={0} width={44} onChange={(v) => onPatch({ [k]: Math.max(0, v) || undefined })} onCommit={(v) => onCommitPatch({ [k]: Math.max(0, v) || undefined })} />
            ))}
          </FieldRow>
        </InspectorSection>
      )}

      {same("connector") && nodes.length === 1 && (
        <InspectorSection title={t("sections.connector")} id="connector">
          <FieldRow label={t("fields.routing")}>
            <SelectField
              label={t("fields.routing")}
              value={str("routing", "straight") as "straight" | "orthogonal" | "curved"}
              options={(["straight", "orthogonal", "curved"] as const).map((v) => ({ value: v, label: t(`routing.${v}`) }))}
              onChange={(routing) => onCommitPatch({ routing })}
            />
          </FieldRow>
          {(["startCap", "endCap"] as const).map((k) => (
            <FieldRow key={k} label={t(`fields.${k}`)}>
              <SelectField
                label={t(`fields.${k}`)}
                value={str(k, k === "endCap" ? "arrow" : "none") as "none" | "arrow" | "dot"}
                options={(["none", "arrow", "dot"] as const).map((v) => ({ value: v, label: t(`cap.${v}`) }))}
                onChange={(v) => onCommitPatch({ [k]: v })}
              />
            </FieldRow>
          ))}
        </InspectorSection>
      )}

      {bounds && node.type !== "connector" && (
        <InspectorSection title={t("sections.align")} id="align">
          <div className="flex items-center justify-between gap-1">
            <IconRow
              items={(["left", "centerH", "right", "top", "middleV", "bottom"] as const).map((e) => ({ id: e, label: t(`alignEdge.${e}`), icon: ALIGN_GLYPHS[e], run: () => onAlign(e) }))}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <IconRow
              items={[
                { id: "distributeH", label: t("distributeH"), icon: ALIGN_GLYPHS.distributeH, run: () => onDistribute("h"), disabled: nodes.length < 3 },
                { id: "distributeV", label: t("distributeV"), icon: ALIGN_GLYPHS.distributeV, run: () => onDistribute("v"), disabled: nodes.length < 3 },
              ]}
            />
            <IconAction label={t("alignTo")} onClick={onAlignTo} data-align-to="">
              <KitIcon.AlignTo />
            </IconAction>
          </div>
        </InspectorSection>
      )}

      {((nodes.length > 1 && nodes.every((n) => PAINTED.has(n.type) || n.type === "group")) || (nodes.length === 1 && node.type === "compound")) && (
        <InspectorSection title={t("sections.pathfinder")} id="pathfinder">
          <div className="flex items-center justify-between gap-1">
            <IconRow
              items={(["unite", "minusFront", "intersect", "exclude"] as const).map((op) => ({
                id: op,
                label: t(`pathfinder.${op}`),
                icon: PATHFINDER_GLYPHS[op],
                run: () => onPathfinder(op),
                ...(node.type === "compound" && nodes.length === 1 ? { pressed: str("op", "unite") === COMPOUND_OP[op] } : {}),
              }))}
            />
            {node.type === "compound" && nodes.length === 1 && <IconRow items={[{ id: "expand", label: t("pathfinder.expand"), icon: PATHFINDER_GLYPHS.expand, run: onExpand }]} />}
          </div>
        </InspectorSection>
      )}

      <QuickActions title={t("sections.quickActions")} actions={quickActions} />
    </Inspector>
  );
}

const round = (v: number) => Math.round(v * 100) / 100;

/** A node's fill as a kind: a colour, none, or a pattern (an image from a file). */
export function paintOf(v: unknown): { kind: "solid"; color: string } | { kind: "none" } | { kind: "pattern" } {
  if (v && typeof v === "object" && (v as { kind?: string }).kind === "pattern") return { kind: "pattern" };
  if (typeof v === "string" && v && v !== "none") return { kind: "solid", color: v };
  return { kind: "none" };
}

/** A colour or none: the kit's colour field, and the none chip that turns it off or on. */
function Paint({ value, onChange, label }: { value: string | null; onChange: (v: string | null) => void; label: string }) {
  const t = useTranslations("editors.draw.properties");
  return (
    // One field of the value column (tokens.css § property rows): the colour fills it, the none switch at its end.
    <span data-field-box="" className="flex min-w-0 items-center gap-1">
      {value ? (
        <ColorField value={value} onChange={onChange} label={label} className="min-w-0 flex-1" />
      ) : (
        <button
          type="button"
          onClick={() => onChange("#000000")}
          className="border-line text-muted hover:text-text h-6 min-w-0 flex-1 rounded-sm border px-2 text-left text-[11px]"
          aria-label={t("addPaint", { name: label })}
          title={t("addPaint", { name: label })}
        >
          {t("none")}
        </button>
      )}
      {value && (
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-label={t("removePaint", { name: label })}
          title={t("removePaint", { name: label })}
          className="border-line hover:border-line-strong grid h-6 w-6 place-items-center rounded-sm border"
        >
          <span
            aria-hidden
            className="block h-3 w-3 border border-[var(--line-strong)]"
            style={{ background: "linear-gradient(to top right, transparent calc(50% - 1px), #e5484d calc(50% - 1px), #e5484d calc(50% + 1px), transparent calc(50% + 1px))" }}
          />
        </button>
      )}
    </span>
  );
}

/** A row of small icon buttons (Illustrator's align and pathfinder rows), each named by its tooltip. */
function IconRow({ items }: { items: { id: string; label: string; icon: ReactNode; run: () => void; disabled?: boolean; pressed?: boolean }[] }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          data-action={it.id}
          aria-label={it.label}
          title={it.label}
          disabled={it.disabled}
          aria-pressed={it.pressed}
          onClick={it.run}
          className={cn("text-text-soft hover:bg-panel-3 hover:text-text grid h-7 w-7 place-items-center rounded-sm disabled:opacity-35", it.pressed && "bg-panel-3 text-text")}
        >
          {it.icon}
        </button>
      ))}
    </span>
  );
}

/** The paragraph fields' marks (Illustrator's Paragraph panel draws each as a small picture of lines). */
const pg = (d: string) => (
  <svg viewBox="0 0 12 12" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" aria-hidden>
    <path d={d} />
  </svg>
);
const PARAGRAPH_GLYPHS = {
  indentLeft: pg("M1 1v10M4 3h7M4 6h7M4 9h7"),
  indentRight: pg("M11 1v10M1 3h7M1 6h7M1 9h7"),
  indentFirst: pg("M5 3h6M1 6h10M1 9h10"),
  spaceBefore: pg("M1 1h10M1 5h10M1 8h10M3 3v-1.5"),
  spaceAfter: pg("M1 3h10M1 6h10M1 11h10M3 8v1.5"),
} as const;
