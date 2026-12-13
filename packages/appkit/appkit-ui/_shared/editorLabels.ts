"use client";

/**
 * REGISTRY LABELS ARE DATA, NOT MARKUP — [.old/docs/product/I18N.md](../../../../.old/docs/product/I18N.md) §6,
 * applied to the editor registry.
 *
 * `@commandagi/document/editors` declares each editor and its modes with a `label` and a `hint`.
 * Those are not JSX, so no JSX-text scanner can see them, and a component that reads `m.label`
 * directly can never be translated — §6's rule is "one resolver per registry, never a `label` field
 * read directly by a component". These are the sheet's two resolvers.
 *
 * ## Why the resolvers live HERE and not in `@commandagi/document`
 *
 * §6 gives two shapes: the resolver takes an injected translator, or "returns the key and lets the web
 * layer resolve it". Neither is available inside `@commandagi/document`, and not for a stylistic reason —
 * `appkit-ui` depends on `@commandagi/document`, so a translator reaching down into it would be an import cycle.
 * The kit is the layer that owns both the catalog and every component that renders these labels, so the
 * resolution belongs here and the registry stays pure data.
 *
 * The registry's English `label`/`hint` are kept as the **source strings**, not deleted: they are what a
 * headless consumer (an agent tool listing, a log line, an eval fixture) reads, and per §1b those must
 * stay English. They are also the fallback if a key is ever missing — see {@link useLocalizedModes}.
 *
 * ## Keys are per (editor, mode), and that is load-bearing
 *
 * Two editors declare a mode called `paint`: Draw's is "Expressive raster + brush ops" and 3D's is
 * "Paint vectors, text & sticker decals onto the model". Keying by mode id alone would silently give
 * one of them the other's tooltip in every locale but English, and the English build would look fine.
 */

import { useMemo } from "react";
import { editorDescriptor, type EditorModeDef } from "@commandagi/document/editors";
import type { CreativeEditorId } from "@commandagi/document/editors";
import { useTranslations } from "../messages";

/**
 * The editor's own name, as the FocusFrame `kind` badge and the mode dock render it — "Sheet", "Hoja",
 * "表格". Falls back to the registry's English label, then the id, so an editor added without a catalog
 * key still shows a word rather than a key path.
 */
export function useEditorLabel(editorId: CreativeEditorId): string {
  const t = useTranslations("editors.kit");
  const fallback = editorDescriptor(editorId)?.label ?? editorId;
  // A TEMPLATE LITERAL with the hole in a whole segment, not `t(editorId)` on a deeper namespace. The
  // difference is not style: `scripts/lib/i18n-source.mjs` resolves `a.${x}.b` as the PATTERN `a.*.b`
  // and reports a bare variable as `unresolvable-key`, so this shape is the one that keeps
  // `check-catalog-freshness` able to see these keys as live instead of orphaned.
  const translated = t(`editorLabel.${editorId}`);
  return translated.endsWith(`editorLabel.${editorId}`) ? fallback : translated;
}

/**
 * The same mode list with `label`/`hint` localized. Identity-stable per (locale, list) so a
 * `ModeSwitcher` does not see new objects on every parent render.
 *
 * A missing key falls back to the registry's English rather than to the key path — the resolver has the
 * source string in hand, which is the one place in this system where §2a's "a missing key renders
 * English" can be honoured exactly rather than approximately.
 */
export function useLocalizedModes(
  editorId: CreativeEditorId,
  modes: readonly EditorModeDef[],
): readonly EditorModeDef[] {
  const t = useTranslations("editors.kit.mode.byEditor");
  return useMemo(
    () =>
      modes.map((m) => {
        // Both holes are whole segments (`*.*.label`), which is what keeps these keys resolvable by
        // `check-catalog-freshness` — see the note in {@link useEditorLabel}.
        const label = t(`${editorId}.${m.id}.label`);
        const hint = m.hint === undefined ? undefined : t(`${editorId}.${m.id}.hint`);
        return {
          ...m,
          label: label.endsWith(`.${m.id}.label`) ? m.label : label,
          ...(hint === undefined ? {} : { hint: hint.endsWith(`.${m.id}.hint`) ? m.hint : hint }),
        };
      }),
    [editorId, modes, t],
  );
}
