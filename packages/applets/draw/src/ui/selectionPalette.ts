// Draw's context bar: the actions that fit the selection, under it on the canvas (vectorcraft's floating bar). The
// first few show with their names ("Offset Path", "Simplify", "Duplicate"), the fill chip and the lock as icons, and
// the rest are behind "…". The bar is a declaration (`SelectionPaletteSource`); `@commandagi/appkit-ui` draws it.

import type { ReactNode } from "react";
import type { SelectionPaletteAction, SelectionPaletteSource } from "@commandagi/appkit-ui";
import type { PathfinderOp } from "./pathops.js";

export type DrawAlignEdge = "left" | "centerH" | "right" | "top" | "middleV" | "bottom";

export type DrawSelection = ShapeSelection | AnchorSelection;

/** Anchors picked on one path with direct selection: what Illustrator's anchor bar offers. */
export type AnchorSelection = {
  kind: "anchors";
  count: number;
  /** Every picked anchor is smooth: Convert makes them corners; otherwise it makes them smooth. */
  smooth: boolean;
  /** One picked anchor, not an end of an open path: the path can be cut there. */
  cut: boolean;
  /** Two picked ends of open paths, or one open path: Join applies. */
  join: boolean;
};

export type ShapeSelection = {
  kind: "shape";
  count: number;
  /** One path: Simplify applies. */
  path: boolean;
  /** Closed, filled shapes only: Offset Path and Pathfinder apply. */
  shapes: boolean;
  /** One group: Ungroup applies. */
  group: boolean;
  /** One compound shape: Expand applies. */
  compound: boolean;
  /** Every selected node has a fill. */
  fillable: boolean;
  /** The fill they share, for the chip; undefined when they differ or have none. */
  fill?: string;
  locked: boolean;
  /** Two or more objects in one parent: the top one can clip the rest. */
  clip: boolean;
  /** One clip group: Release applies. */
  clipGroup: boolean;
  /** Two open paths, or one: Join applies. */
  join: boolean;
};

export interface DrawSelectionPaletteLabels {
  offsetPath: string;
  simplify: string;
  duplicate: string;
  fill: string;
  lock: string;
  unlock: string;
  group: string;
  ungroup: string;
  arrange: string;
  toFront: string;
  forward: string;
  backward: string;
  toBack: string;
  align: string;
  alignLeft: string;
  alignCenterH: string;
  alignRight: string;
  alignTop: string;
  alignMiddleV: string;
  alignBottom: string;
  unite: string;
  minusFront: string;
  intersect: string;
  exclude: string;
  delete: string;
  makeClip: string;
  releaseClip: string;
  expand: string;
  join: string;
  average: string;
  toCorner: string;
  toSmooth: string;
  cutAtAnchor: string;
  deleteAnchor: string;
}

export interface DrawSelectionPaletteDeps {
  labels: DrawSelectionPaletteLabels;
  glyphs: { offsetPath: ReactNode; simplify: ReactNode; unite: ReactNode; minusFront: ReactNode; expand: ReactNode; lock: ReactNode; fill: (hex?: string) => ReactNode; convert: ReactNode; cut: ReactNode; average: ReactNode };
  onOffsetPath: () => void;
  onSimplify: () => void;
  onDuplicate: () => void;
  onFill: () => void;
  onLock: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  onZ: (dir: "front" | "back" | "up" | "down") => void;
  onAlign: (edge: DrawAlignEdge) => void;
  onPathfinder: (op: PathfinderOp) => void;
  onDelete: () => void;
  onMakeClip: () => void;
  onReleaseClip: () => void;
  onExpand: () => void;
  onJoin: () => void;
  onAverage: () => void;
  onConvertAnchors: () => void;
  onCutAtAnchor: () => void;
  onDeleteAnchors: () => void;
}

export function createDrawSelectionPalette(d: DrawSelectionPaletteDeps): SelectionPaletteSource<DrawSelection> {
  const l = d.labels;
  return {
    anchors: (sel) => {
      const a: SelectionPaletteAction[] = [];
      a.push({ id: "convert", type: "icon", glyph: d.glyphs.convert, label: sel.smooth ? l.toCorner : l.toSmooth, section: "main", onSelect: d.onConvertAnchors });
      if (sel.cut) a.push({ id: "cut", type: "icon", glyph: d.glyphs.cut, label: l.cutAtAnchor, section: "main", onSelect: d.onCutAtAnchor });
      if (sel.count >= 2) a.push({ id: "average", type: "icon", glyph: d.glyphs.average, label: l.average, section: "main", onSelect: d.onAverage });
      if (sel.join) a.push({ id: "join", type: "icon", icon: "Link", label: l.join, section: "main", onSelect: d.onJoin });
      a.push({ id: "deleteAnchor", type: "icon", icon: "Trash", label: l.deleteAnchor, destructive: true, onSelect: d.onDeleteAnchors });
      return a;
    },
    shape: (sel) => {
      const a: SelectionPaletteAction[] = [];
      if (sel.count >= 2) {
        a.push({ id: "group", type: "icon", icon: "Folder", label: l.group, section: "main", onSelect: d.onGroup });
        if (sel.shapes) {
          a.push({ id: "unite", type: "icon", glyph: d.glyphs.unite, label: l.unite, section: "main", onSelect: () => d.onPathfinder("unite") });
          a.push({ id: "minusFront", type: "icon", glyph: d.glyphs.minusFront, label: l.minusFront, section: "main", onSelect: () => d.onPathfinder("minusFront") });
        }
      } else {
        if (sel.shapes) a.push({ id: "offsetPath", type: "icon", glyph: d.glyphs.offsetPath, label: l.offsetPath, section: "main", onSelect: d.onOffsetPath });
        if (sel.path) a.push({ id: "simplify", type: "icon", glyph: d.glyphs.simplify, label: l.simplify, section: "main", onSelect: d.onSimplify });
        if (sel.group) a.push({ id: "ungroup", type: "icon", icon: "Folder", label: l.ungroup, section: "main", onSelect: d.onUngroup });
        if (sel.clipGroup) a.push({ id: "releaseClip", type: "icon", label: l.releaseClip, section: "main", onSelect: d.onReleaseClip });
        if (sel.compound) a.push({ id: "expand", type: "icon", iconOnly: true, glyph: d.glyphs.expand, label: l.expand, section: "main", onSelect: d.onExpand });
      }
      a.push({ id: "duplicate", type: "icon", icon: "Copy", label: l.duplicate, section: "main", onSelect: d.onDuplicate });
      if (sel.fillable)
        a.push({ id: "fill", type: "icon", iconOnly: true, glyph: d.glyphs.fill(sel.fill), label: l.fill, section: "paint", onSelect: d.onFill });
      a.push({ id: "lock", type: "icon", iconOnly: true, glyph: d.glyphs.lock, label: sel.locked ? l.unlock : l.lock, section: "paint", onSelect: d.onLock });
      // Behind "…".
      if (sel.clip) a.push({ id: "makeClip", type: "icon", label: l.makeClip, onSelect: d.onMakeClip });
      if (sel.join) a.push({ id: "join", type: "icon", label: l.join, onSelect: d.onJoin });
      if (sel.count >= 2 && sel.shapes) {
        a.push({ id: "intersect", type: "icon", label: l.intersect, onSelect: () => d.onPathfinder("intersect") });
        a.push({ id: "exclude", type: "icon", label: l.exclude, onSelect: () => d.onPathfinder("exclude") });
      }
      if (sel.count >= 2)
        a.push({
          id: "align",
          type: "dropdown",
          label: l.align,
          items: (
            [
              ["left", l.alignLeft],
              ["centerH", l.alignCenterH],
              ["right", l.alignRight],
              ["top", l.alignTop],
              ["middleV", l.alignMiddleV],
              ["bottom", l.alignBottom],
            ] as const
          ).map(([v, label]) => ({ value: v, label, onSelect: () => d.onAlign(v) })),
        });
      a.push({
        id: "arrange",
        type: "dropdown",
        label: l.arrange,
        items: [
          { value: "front", label: l.toFront, onSelect: () => d.onZ("front") },
          { value: "forward", label: l.forward, onSelect: () => d.onZ("up") },
          { value: "backward", label: l.backward, onSelect: () => d.onZ("down") },
          { value: "back", label: l.toBack, onSelect: () => d.onZ("back") },
        ],
      });
      a.push({ id: "delete", type: "icon", icon: "Trash", label: l.delete, destructive: true, onSelect: d.onDelete });
      return a;
    },
  };
}

/** How many of a selection's actions show before "…": the named ones, the fill chip, the lock. */
export function paletteMax(sel: DrawSelection | null): number {
  if (!sel) return 0;
  if (sel.kind === "anchors") return 6;
  const named = sel.count >= 2 ? 1 + (sel.shapes ? 2 : 0) : (sel.shapes ? 1 : 0) + (sel.path ? 1 : 0) + (sel.group ? 1 : 0) + (sel.clipGroup ? 1 : 0);
  return named + 1 + (sel.fillable ? 1 : 0) + 1 + 1;
}
