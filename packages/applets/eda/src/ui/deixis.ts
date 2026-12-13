/**
 * EDA's per-view deixis delegation (docs/architecture/platform/SERVERLESS_OS.md §2g).
 *
 * The EDA editor is seven views over one container, and the thing a human means ("this footprint", "that
 * net") lives inside the ACTIVE view — PcbEditor / SchEditor own their own selection + hit-testing over a
 * canvas, which the shell can't see. But the deixis picker channel holds ONE active handle, and React runs
 * a child's effects BEFORE its parent's, so if both the shell and the view published, the shell would
 * always overwrite the view.
 *
 * So the shell publishes exactly one picker and DELEGATES here: the active view registers its own
 * resolver on mount and clears it on unmount, and the shell consults it first, falling back to naming the
 * view itself when no view has registered (fab / files / 3d).
 */
import { useEffect } from "react";
import type { InteractionTarget, DeixisRegion } from "@commandagi/appkit-ui/editorDeixis";

type ViewPicker = (region: DeixisRegion) => InteractionTarget[];

let active: { id: string; pick: ViewPicker } | null = null;

/** Register the active view's resolver for as long as it's mounted. */
export function useEdaViewDeixis(id: string, pick: ViewPicker): void {
  useEffect(() => {
    active = { id, pick };
    return () => {
      if (active?.id === id) active = null;
    };
    // `pick` is intentionally not a dep — it closes over live view state and would re-register every
    // render; the registration is a stable slot, read on demand by the shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // Keep the slot's closure fresh without re-running the effect.
  if (active?.id === id) active.pick = pick;
}

/** The shell's delegation call — never throws; an empty result means "nothing to say, use the fallback". */
export function pickFromActiveEdaView(region: DeixisRegion): InteractionTarget[] {
  try {
    return active?.pick(region) ?? [];
  } catch {
    return [];
  }
}
