// 3D DESIGN'S SELECTION PALETTE DECLARATION — the same relation as Docs'/Decks' `selectionPalette.ts`
// (`@commandagi/appkit-ui`'s `SelectionPalette.tsx` is the primitive; see
// `docs/records/decisions/2026-09-09-selection-palette-is-a-declaration-not-a-switch.md`). Two DECLARED
// kinds, matching Jacob's own examples exactly:
//
//   • `sketchConstraint` — a sketch-mode entity selection (`SketchToolbar.tsx`). The action list is
//     EXACTLY the ribbon's own `CONSTRAINT_DEFS` filtered to the constraints whose `operands()` accept
//     the current selection (`classifySelection`, `../model/sketch/constraint-defs.ts`) — the palette
//     adds no second notion of "which constraints apply", it reuses the ribbon's.
//   • `face` — an object-mode face selection (`Toolbar.tsx`, `selFaces`). Its actions depend on
//     CARDINALITY: one face offers "New sketch" (`startSketch({type:"face",ref})`) and a fillet; two
//     faces offer the face-PAIR ops (`mirrorBodyAboutFace`, `mateFlushFaces`) that need exactly two.
//     This is the cardinality rule the decision note documents: for a `face` selection, action
//     availability is a function of `count`, decided inside this one resolver — never a second kind
//     per count.
//
// Split into TWO factories rather than one, because `SketchToolbar.tsx` only ever produces a
// `sketchConstraint` selection and `Toolbar.tsx` only ever produces a `face` one — each site declares
// exactly the entry it needs (`SelectionPaletteSource`'s keys are all optional), instead of one
// factory whose signature demands dependencies half its callers have nothing to give.
//
// `deps.labels` carries already-RESOLVED strings — see app-docs' `selectionPalette.ts` for why a
// helper must never take a live translator as a parameter.

import type { SelectionPaletteAction, SelectionPaletteSource } from "@commandagi/appkit-ui";
import type { ConstraintKind } from "@commandagi/3d-core/sketch/types";

export interface ThreeDValidConstraint {
  kind: ConstraintKind;
  label: string;
  hint: string;
  value?: "mm" | "deg" | "ratio";
}

export type ThreeDSelection =
  | { kind: "sketchConstraint"; count: number; valid: ThreeDValidConstraint[] }
  | { kind: "face"; count: number };

export function createSketchConstraintPalette(deps: {
  labels: { deleteEntities: string };
  onApplyConstraint: (kind: ConstraintKind, unit?: "mm" | "deg" | "ratio") => void;
  onDeleteEntities: () => void;
}): SelectionPaletteSource<ThreeDSelection> {
  return {
    sketchConstraint: (sel) => {
      const actions: SelectionPaletteAction[] = sel.valid.map((c) => ({
        id: c.kind,
        type: "icon",
        glyph: c.label + (c.value ? "…" : ""),
        label: c.hint ? `${c.label} — ${c.hint}` : c.label,
        section: "constraints",
        onSelect: () => deps.onApplyConstraint(c.kind, c.value),
      }));
      actions.push({
        id: "delete",
        type: "icon",
        icon: "Trash",
        label: deps.labels.deleteEntities,
        destructive: true,
        section: "delete",
        onSelect: deps.onDeleteEntities,
      });
      return actions;
    },
  };
}

export function createFacePalette(deps: {
  labels: {
    newSketch: string;
    fillet: string;
    mirror: string;
    mateFlush: string;
    deleteFaces: string;
  };
  onNewSketchFromFace: () => void;
  onFilletFace: () => void;
  onMirrorAboutFace: () => void;
  onMateFlushFaces: () => void;
  onDeleteFaces: () => void;
}): SelectionPaletteSource<ThreeDSelection> {
  const { labels: l } = deps;
  return {
    face: (sel) => {
      const actions: SelectionPaletteAction[] = [];
      if (sel.count === 1) {
        actions.push(
          {
            id: "newSketch",
            type: "icon",
            icon: "Pencil",
            label: l.newSketch,
            section: "ops",
            onSelect: deps.onNewSketchFromFace,
          },
          {
            id: "fillet",
            type: "icon",
            glyph: "⌒",
            label: l.fillet,
            section: "ops",
            onSelect: deps.onFilletFace,
          },
        );
      } else if (sel.count === 2) {
        actions.push(
          {
            id: "mirror",
            type: "icon",
            glyph: "⇋",
            label: l.mirror,
            section: "ops",
            onSelect: deps.onMirrorAboutFace,
          },
          {
            id: "mateFlush",
            type: "icon",
            glyph: "⊨",
            label: l.mateFlush,
            section: "ops",
            onSelect: deps.onMateFlushFaces,
          },
        );
      }
      actions.push({
        id: "delete",
        type: "icon",
        icon: "Trash",
        label: l.deleteFaces,
        destructive: true,
        section: "delete",
        onSelect: deps.onDeleteFaces,
      });
      return actions;
    },
  };
}
