"use client";

// useEditorModes — the ONE shared mode mechanism every mode-bearing editor uses.
//
// A mode = a named toolset/panels view over the SAME document (never forks it). The vocabulary is
// declared once in the registry (`editorDescriptor(id).modes`, packages/domain/document). This hook owns
// the seed + state machinery so Draw / Sheet / EDA seed identically from `props.mode` and stay in
// sync with the registry; whether they RENDER as a ModeSwitcher (toolbar) or FocusFrame `tabs`
// (header, EDA) is the editor's choice — both are fed by the same `modes`/`available` list.
//
// Video is the deliberate exception: its `toolMode` lives in the zustand store (the engine reads it),
// so it uses only `resolveSeedMode` and keeps its own state. See docs/architecture/platform/EDITORS.md.

import { useCallback, useEffect, useMemo, useState } from "react";
import { editorDescriptor, type EditorModeDef } from "@commandagi/document/editors";
import type { CreativeEditorId } from "@commandagi/document/editors";
import { useLocalizedModes } from "./editorLabels";

/**
 * Resolve a valid declared mode id for an editor. Pure. Prefers `seed` (the `props.mode` hint or a
 * computed default) when it's a declared mode id, else `fallback` when declared, else the first
 * declared mode, else `undefined` (the editor declares no modes → single unsurfaced default).
 */
export function resolveSeedMode<T extends string = string>(
  editorId: CreativeEditorId,
  seed: string | null | undefined,
  fallback?: string | null,
): T | undefined {
  const modes = editorDescriptor(editorId)?.modes ?? [];
  if (!modes.length) return undefined;
  const has = (id: string | null | undefined): id is string =>
    !!id && modes.some((m) => m.id === id);
  if (has(seed)) return seed as T;
  if (has(fallback)) return fallback as T;
  return modes[0]!.id as T;
}

export interface UseEditorModes<T extends string> {
  /** The active mode id (always a declared, currently-available mode). */
  mode: T;
  /** Switch the active mode. */
  setMode: (id: T) => void;
  /** The editor's full declared mode list (registry order). */
  modes: readonly EditorModeDef[];
  /** `modes` filtered by the optional runtime `isAvailable` predicate (e.g. EDA's content-gated tabs). */
  available: readonly EditorModeDef[];
}

/**
 * The shared mode hook. State is seeded once via {@link resolveSeedMode} from `seed`/`fallback`, and
 * an effect snaps it back to a still-available mode if the current one becomes unavailable (EDA's
 * tabs appear as siblings load) — guarded so it never loops.
 */
export function useEditorModes<T extends string = string>(
  editorId: CreativeEditorId,
  opts: { seed?: string | null; fallback?: string | null; isAvailable?: (id: T) => boolean } = {},
): UseEditorModes<T> {
  const { seed, fallback, isAvailable } = opts;
  const declared = useMemo(() => editorDescriptor(editorId)?.modes ?? [], [editorId]);
  // LOCALIZED HERE, once, rather than at each render site. Every consumer — the `ModeSwitcher` pill, EDA's
  // FocusFrame header tabs — reads `modes`/`available` off this hook, so translating at the source means
  // no component ever has to know that a registry label needs resolving (.old/docs/product/I18N.md §6). Mode
  // IDS are untouched: `mode` and `setMode` still speak the registry's ids, which is what `props.mode`,
  // the URL and the agent all carry.
  const modes = useLocalizedModes(editorId, declared);

  const [mode, setModeState] = useState<T>(
    () => resolveSeedMode<T>(editorId, seed, fallback) ?? ("" as T),
  );

  const available = useMemo(
    () => (isAvailable ? modes.filter((m) => isAvailable(m.id as T)) : modes),
    [modes, isAvailable],
  );

  // If the active mode stops being available (e.g. a sibling file hasn't resolved yet), snap to the
  // first available mode. Only acts when the current mode is genuinely gone — never on every render.
  useEffect(() => {
    if (!isAvailable) return;
    if (mode && isAvailable(mode)) return;
    const next = available[0]?.id as T | undefined;
    if (next && next !== mode) setModeState(next);
  }, [isAvailable, available, mode]);

  const setMode = useCallback((id: T) => setModeState(id), []);

  return { mode, setMode, modes, available };
}
