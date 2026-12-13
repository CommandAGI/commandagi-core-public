/**
 * THE EDITOR REGISTRY AND ITS CATALOG KEYS ARE ONE THING, AND NOTHING ELSE CHECKS THAT.
 *
 * `useEditorLabel` / `useLocalizedModes` build their keys from the registry — `editorLabel.${id}` and
 * `mode.byEditor.${id}.${modeId}.{label,hint}`. Both holes are whole segments, so
 * `check-catalog-freshness` can see the PATTERN (`editorLabel.*`) and calls the entries live; what it
 * cannot see is WHICH ids the registry actually declares. So renaming an editor id leaves the catalog
 * keyed by the old one and every check stays green.
 *
 * That is not hypothetical: `3d` → `3d-design` and `sheet` → `sheets` (plus `doc`/`deck`) went through
 * the registry and not the catalog, and the resolvers' English fallback meant the only symptom was eight
 * console lines per open — invisible in en, and a permanently untranslatable mode strip everywhere else.
 *
 * This asserts the join in both directions: every declared editor + mode has a key, and no key names an
 * editor the registry has forgotten. Only `en` is asserted — a locale missing a key falls back to en by
 * design, and `check-catalog-freshness` already owns locale-vs-en parity.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EDITORS } from "@commandagi/document/editors";
// The import is the registration (i18n.ts `defineMessages`): a component that resolves these labels imports this same
// module, so if a mode's key is not reachable through it the resolver renders the key path and logs "no message".
import { createTranslator } from "../messages";

const catalog = JSON.parse(
  readFileSync(fileURLToPath(new URL("../messages/en/editors.kit.json", import.meta.url)), "utf8"),
) as {
  editorLabel: Record<string, string>;
  mode: { byEditor: Record<string, Record<string, { label: string; hint?: string }>> };
};

describe("editor registry ↔ editors.kit catalog", () => {
  it("every declared editor has an editorLabel key", () => {
    const missing = EDITORS.filter((e) => !catalog.editorLabel[e.id]).map((e) => e.id);
    assert.deepEqual(missing, [], `editorLabel keys missing for: ${missing.join(", ")}`);
  });

  it("every declared mode has a label, and a hint when the registry declares one", () => {
    const missing: string[] = [];
    for (const editor of EDITORS) {
      for (const mode of editor.modes ?? []) {
        const entry = catalog.mode.byEditor[editor.id]?.[mode.id];
        if (!entry?.label) missing.push(`${editor.id}.${mode.id}.label`);
        if (mode.hint !== undefined && !entry?.hint) missing.push(`${editor.id}.${mode.id}.hint`);
      }
    }
    assert.deepEqual(missing, [], `catalog keys missing for: ${missing.join(", ")}`);
  });

  it("every declared mode's label resolves through the kit translator, not to its key path", () => {
    // The JSON can hold a key that the translator never sees (the pack is not registered, or under another namespace):
    // `useLocalizedModes` then falls back to the English label and warns once per mode, every time a pane opens.
    const t = createTranslator("editors.kit.mode.byEditor");
    const unresolved: string[] = [];
    for (const editor of EDITORS)
      for (const mode of editor.modes ?? []) {
        const key = `${editor.id}.${mode.id}.label`;
        if (t(key).endsWith(`.${mode.id}.label`)) unresolved.push(key);
      }
    assert.deepEqual(unresolved, [], `resolved to their key path: ${unresolved.join(", ")}`);
  });

  it("no catalog key names an editor the registry no longer declares", () => {
    const ids = new Set<string>(EDITORS.map((e) => e.id));
    const orphans = [
      ...Object.keys(catalog.editorLabel).filter((id) => !ids.has(id)),
      ...Object.keys(catalog.mode.byEditor).filter((id) => !ids.has(id)),
    ];
    assert.deepEqual(orphans, [], `catalog names unknown editor ids: ${orphans.join(", ")}`);
  });
});
