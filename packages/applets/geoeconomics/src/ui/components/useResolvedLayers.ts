"use client";
// Bridges FILE state → RENDER state. Reads the enabled `.geolayer.tsx` files + their source `.dataset` files
// from the store cache, evaluates each to per-entity values at the current timeline date, and resolves a
// color scale + legend. Kept out of the Globe so the same resolved layers feed the legend, the inspector,
// and the analysis panels — all reacting to the same file + time + selection state. The resolution itself is
// pure (`../../resolvedLayers.ts`): the headless preview resolves the same files the same way.

import { useEffect, useMemo } from "react";
import { useTranslations } from "../intl";
import { useGeo } from "../lib/store";
import { layerDependencies, resolveLayers, type ResolvedLayer } from "../../resolvedLayers";

export type { ResolvedLayer };

/**
 * Resolve layers (bottom→top draw order) to renderable data at the current time.
 *
 * `sources` is a TRIAL's own data source list. Omitting it resolves the project's shared layer stack —
 * the one the Layers tab switches on — which is what a trial that names no source of its own reads, and
 * what every non-tile consumer (the hover chip, the inspector) reads. Passing an explicit list is how one
 * tile can draw a different source from the tile beside it; without it every tile in the grid resolved the
 * same global stack and the cohort was eight copies of one picture.
 *
 * Pass a MEMOISED array: the resolved layers are memoised on it by identity, as React requires.
 */
export function useResolvedLayers(sources?: readonly string[]): ResolvedLayer[] {
  const t = useTranslations("app.geo.resolvedLayers");
  const enabledLayers = useGeo((s) => s.enabledLayers);
  const paths = sources ?? enabledLayers;
  const overrides = useGeo((s) => s.layerOverrides);
  const current = useGeo((s) => s.timeline.current);
  const cache = useGeo((s) => s.cache);
  const loadFile = useGeo((s) => s.loadFile);

  // Ensure every resolved layer + its source dataset/formula (and formula inputs) is loaded.
  useEffect(() => {
    for (const path of layerDependencies(paths, cache)) void loadFile(path);
  }, [paths, cache, loadFile]);

  // Read at the RENDER SITE and handed to the resolver as a plain string: the builder needs a word, not a
  // translator, and a `t` crossing a function boundary hides every key it touches from the freshness gate.
  const impactName = t("impactLayerName");

  return useMemo(() => resolveLayers(paths, cache, current, overrides, impactName), [paths, overrides, current, cache, impactName]);
}
