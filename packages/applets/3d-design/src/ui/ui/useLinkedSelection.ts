"use client";
import { useEffect } from "react";
import { useDocumentStore } from "../store/context";
import { bodyKeys, renderedMeta, type RenderedBody } from "../model/linked-parts";

type Store = ReturnType<typeof useDocumentStore>;

/** This editor's name on the tab's linked selection: its pane's, or `3d` outside the workbench. */
export const linkedName = (useStore: Store): string => useStore.hostBridge.get()?.linkedFrom ?? "3d";

/**
 * SAY WHAT THIS EDITOR PICKS OR POINTS AT (docs/regions.md § linked selection): on the tab's channel when the shell
 * gives one (its subscription, ThreeDEditor.tsx, brings it back into the store), else straight into the store, so the
 * BOM tab still lights the bodies of a line. `part` is `view` (the viewport) or a tab of the editor (`bom`).
 */
export function sayLinked(useStore: Store, kind: "select" | "hover", part: string, keys: readonly string[] | null): void {
  const host = useStore.hostBridge.get();
  const me = linkedName(useStore);
  const from = part === "view" ? me : `${me}#${part}`;
  if (host?.linked) {
    if (kind === "select") host.linked.select(from, keys ?? []);
    else host.linked.hover(from, keys);
    return;
  }
  const set = useStore.getState().setLinked;
  if (kind === "select") set({ selected: keys ?? [], selectedFrom: from });
  else if (keys?.length) set({ hovered: keys, hoveredFrom: from });
  else if (useStore.getState().linked.hoveredFrom === from) set({ hovered: [], hoveredFrom: null });
}

/** The bodies of a rebuild, as linked-parts.ts reads them. */
export function renderedBodies(result: { bodies?: { id: string; featureIds?: readonly string[] }[]; meshBodies?: { id: string; featureId: string }[] } | null): RenderedBody[] {
  return [...(result?.bodies ?? []).map((b) => ({ id: b.id, featureIds: b.featureIds })), ...(result?.meshBodies ?? []).map((b) => ({ id: b.id, featureIds: [b.featureId] }))];
}

/** A body picked in the viewport is said on the tab's channel by its part keys; a cleared pick clears it. */
export function useLinkedSelection(): void {
  const useStore = useDocumentStore();
  const selectedBody = useStore((s) => s.selectedBody);
  useEffect(() => {
    const s = useStore.getState();
    if (!selectedBody) {
      // Only a pick this view made is cleared by it: a line chosen in the BOM tab stands.
      if (s.linked.selectedFrom === linkedName(useStore)) sayLinked(useStore, "select", "view", []);
      return;
    }
    const body = renderedBodies(s.rebuildResult).find((b) => b.id === selectedBody) ?? { id: selectedBody };
    sayLinked(useStore, "select", "view", bodyKeys(body, renderedMeta(s.doc, s.rebuildResult?.linked)));
  }, [selectedBody, useStore]);
}
