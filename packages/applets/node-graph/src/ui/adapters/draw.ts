"use client";

// Draw adapter — wires the generic `makeOpGraphBinding` to the Draw op-graph: the draw registry, draw
// evaluation, and a value→image preview. The preview goes through Draw's ONE scene compiler
// (`@commandagi/app-draw/ui/preview`), so a socket thumbnail and the editor viewport cannot disagree about
// what a node produces. Draw treats BOTH `vector2d` and `raster2d` port values as renderable images.

import { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "../intl";
import { drawRegistry, evaluateDrawGraph } from "@commandagi/app-draw/graph";
import { rasterPreviewDataUrl } from "@commandagi/app-draw/ui/preview";
import type { OpGraph } from "@commandagi/document/graph/types";
import type { NodeGraphBinding } from "../types";
import { makeOpGraphBinding, type OpGraphStore } from "./opgraph";

/**
 * A {@link NodeGraphBinding} over a Draw document store. The store owns undo/redo; this only projects it.
 * The binding identity is stable across renders (keyed to `store.mutate`, which is a stable callback), while
 * a `graph` ref + an effect bridge feed live reads + change notifications.
 */
export function useDrawBinding(store: OpGraphStore): NodeGraphBinding {
  const t = useTranslations("app.nodegraph.adapters");
  const graphRef = useRef<OpGraph>(store.graph);
  graphRef.current = store.graph;
  const listeners = useRef(new Set<() => void>());

  useEffect(() => {
    for (const cb of listeners.current) cb();
  }, [store.graph]);

  return useMemo<NodeGraphBinding>(
    () =>
      makeOpGraphBinding({
        id: store.graph.id,
        title: (store.graph.meta?.name as string | undefined) ?? t("drawFallbackTitle"),
        getGraph: () => graphRef.current,
        registry: drawRegistry,
        mutate: (fn) => store.mutate(fn),
        subscribe: (cb) => {
          listeners.current.add(cb);
          return () => listeners.current.delete(cb);
        },
        evaluate: (g) => evaluateDrawGraph(g).outputs,
        rasterPreview: rasterPreviewDataUrl,
        imageTypes: ["vector2d"], // both raster2d + vector2d preview as rendered images
      }),
    // `store.mutate` is a stable useCallback; the graph is read through `graphRef`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.mutate],
  );
}
