// DECKS' SELECTION PALETTE DECLARATION — the floating context bar under a selection on the slide
// (docs/creative-apps.md: the two to five actions that fit the selection, the rest behind "…"). A slide holds
// free-floating TEXT/IMAGE/SHAPE elements, so "Format" moves a text box toward a Title / Heading / Body size, a shape's
// "Shape" swaps its kind, and a selection of several elements offers to align and to group them. See
// `docs/records/decisions/2026-09-09-selection-palette-is-a-declaration-not-a-switch.md`.
//
// `deps.labels` carries already-RESOLVED strings — see the header comment in app-docs'
// selectionPalette.ts for why a helper must never take a live translator as a parameter
// (`check-catalog-freshness.mjs`'s static extraction can't trace it).

import type { SelectionPaletteAction, SelectionPaletteSource } from "@commandagi/appkit-ui";
import type { DeckShapeKind } from "@commandagi/app-decks/types";

export type AlignEdge = "left" | "hcenter" | "right" | "top" | "vmiddle" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

export type DecksSelection =
  | { kind: "text"; count: 1; id: string; format: "h1" | "h2" | "body"; bold: boolean; italic: boolean; underline: boolean }
  | { kind: "image"; count: 1; id: string }
  | { kind: "shape"; count: 1; id: string; shape: DeckShapeKind }
  /** Several elements, or one group: `group` is the group's name when the selection is exactly one group. */
  | { kind: "several"; count: number; group: string | null; distribute: boolean };

export interface DecksSelectionPaletteLabels {
  format: string;
  heading1: string;
  heading2: string;
  body: string;
  bold: string;
  italic: string;
  underline: string;
  replaceWith: string;
  replaceUrl: string;
  shape: string;
  shapeRect: string;
  shapeEllipse: string;
  shapeTriangle: string;
  shapeLine: string;
  align: string;
  alignEdges: Record<AlignEdge, string>;
  distribute: Record<DistributeAxis, string>;
  group: string;
  ungroup: string;
  duplicate: string;
  delete: string;
}

export interface DecksSelectionPaletteDeps {
  labels: DecksSelectionPaletteLabels;
  onFormat: (id: string, format: "h1" | "h2" | "body") => void;
  onToggleBold: (id: string) => void;
  onToggleItalic: (id: string) => void;
  onToggleUnderline: (id: string) => void;
  onReplaceImage: (id: string) => void;
  onSetShapeKind: (id: string, shape: DeckShapeKind) => void;
  onAlign: (edge: AlignEdge) => void;
  onDistribute: (axis: DistributeAxis) => void;
  onGroup: () => void;
  onUngroup: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export function createDecksSelectionPalette(deps: DecksSelectionPaletteDeps): SelectionPaletteSource<DecksSelection> {
  const { labels: l } = deps;
  const tail: SelectionPaletteAction[] = [
    { id: "duplicate", type: "icon", icon: "Copy", label: l.duplicate, section: "edit", onSelect: deps.onDuplicate },
    { id: "delete", type: "icon", icon: "Trash", label: l.delete, destructive: true, section: "edit", onSelect: deps.onDelete },
  ];
  return {
    text: (sel) => [
      {
        id: "format",
        type: "dropdown",
        label: sel.format === "h1" ? l.heading1 : sel.format === "h2" ? l.heading2 : l.body,
        hint: l.format,
        section: "format",
        items: (["h1", "h2", "body"] as const).map((f) => ({
          value: f,
          label: f === "h1" ? l.heading1 : f === "h2" ? l.heading2 : l.body,
          checked: sel.format === f,
          onSelect: () => deps.onFormat(sel.id, f),
        })),
      },
      { id: "bold", type: "toggle", glyph: "B", label: l.bold, section: "inline", active: sel.bold, onSelect: () => deps.onToggleBold(sel.id) },
      { id: "italic", type: "toggle", glyph: "I", label: l.italic, section: "inline", active: sel.italic, onSelect: () => deps.onToggleItalic(sel.id) },
      { id: "underline", type: "toggle", glyph: "U", label: l.underline, section: "inline", active: sel.underline, onSelect: () => deps.onToggleUnderline(sel.id) },
      ...tail,
    ],
    image: (sel) => [
      {
        id: "replace",
        type: "dropdown",
        icon: "Image",
        label: l.replaceWith,
        section: "replace",
        items: [{ value: "url", label: l.replaceUrl, onSelect: () => deps.onReplaceImage(sel.id) }],
      },
      ...tail,
    ],
    shape: (sel) => [
      {
        id: "shape",
        type: "dropdown",
        label: { rect: l.shapeRect, ellipse: l.shapeEllipse, triangle: l.shapeTriangle, line: l.shapeLine }[sel.shape],
        hint: l.shape,
        section: "shape",
        items: (["rect", "ellipse", "triangle", "line"] as const).map((k) => ({
          value: k,
          label: { rect: l.shapeRect, ellipse: l.shapeEllipse, triangle: l.shapeTriangle, line: l.shapeLine }[k],
          checked: sel.shape === k,
          onSelect: () => deps.onSetShapeKind(sel.id, k),
        })),
      },
      ...tail,
    ],
    several: (sel) => [
      {
        id: "align",
        type: "dropdown",
        label: l.align,
        section: "arrange",
        items: [
          ...(Object.keys(l.alignEdges) as AlignEdge[]).map((edge) => ({ value: edge, label: l.alignEdges[edge], onSelect: () => deps.onAlign(edge) })),
          // Three units or more space evenly between the outer two.
          ...(sel.distribute ? (Object.keys(l.distribute) as DistributeAxis[]).map((axis) => ({ value: `distribute-${axis}`, label: l.distribute[axis], onSelect: () => deps.onDistribute(axis) })) : []),
        ],
      },
      sel.group
        ? { id: "ungroup", type: "icon", icon: "Grid", label: l.ungroup, section: "arrange", onSelect: deps.onUngroup }
        : { id: "group", type: "icon", icon: "Layers", label: l.group, section: "arrange", onSelect: deps.onGroup },
      ...tail,
    ],
  };
}
