// DOCS' SELECTION PALETTE DECLARATION — see `@commandagi/appkit-ui`'s `SelectionPalette.tsx` for the
// primitive itself and `docs/records/decisions/2026-09-09-selection-palette-is-a-declaration-not-a-switch.md`
// for the design. This file is Docs' half of the contract: what a selected IMAGE block affords. A text selection has
// no floating bar: its formatting is the format bar above the page, where a word processor has it.
//
// NOTE: `deps.labels` carries already-RESOLVED strings, not a translator. A helper that takes `t` as a
// parameter breaks `check-catalog-freshness.mjs`'s static usage extraction (it pattern-matches `t(...)`
// only within the function body that declared `useTranslations`) — every `t(...)` call for these keys
// lives in `DocEditor.tsx`, right beside its `useTranslations(...)` call, and this file only consumes
// the result.

import type { SelectionPaletteSource } from "@commandagi/appkit-ui";

export type DocsSelection = { kind: "image"; count: 1; blockId: string };

export interface DocsSelectionPaletteLabels {
  copy: string;
  replaceWith: string;
  replaceUpload: string;
  deleteBlock: string;
}

export interface DocsSelectionPaletteDeps {
  labels: DocsSelectionPaletteLabels;
  onCopyImage: (blockId: string) => void;
  onReplaceImage: (blockId: string) => void;
  onDeleteBlock: (blockId: string) => void;
}

export function createDocsSelectionPalette(deps: DocsSelectionPaletteDeps): SelectionPaletteSource<DocsSelection> {
  const { labels: l, onCopyImage, onReplaceImage, onDeleteBlock } = deps;
  return {
    image: (sel) => [
      { id: "copy", type: "icon", icon: "Copy", label: l.copy, section: "copy", onSelect: () => onCopyImage(sel.blockId) },
      {
        id: "replace",
        type: "dropdown",
        icon: "Image",
        label: l.replaceWith,
        section: "replace",
        items: [{ value: "upload", label: l.replaceUpload, onSelect: () => onReplaceImage(sel.blockId) }],
      },
      { id: "delete", type: "icon", icon: "Trash", label: l.deleteBlock, destructive: true, section: "delete", onSelect: () => onDeleteBlock(sel.blockId) },
    ],
  };
}
