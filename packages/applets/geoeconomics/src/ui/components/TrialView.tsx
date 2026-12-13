"use client";

/**
 * **One tile** — one trial, in one view mode (docs/product/EXPERIMENT_STUDIOS.md §2).
 *
 * The tile is where the grid's premise is either honoured or lost. Geo used to lose it twice over: every
 * tile rendered the same globe, reading the same store-wide layer stack, in the same store-wide projection,
 * so a grid of eight was eight copies of one picture and the only thing that varied was which caption sat
 * under it. A tile now resolves three things of its own:
 *
 *   - its trial's **data source** (`params.source`, or the project's shared layer stack when it names none)
 *     — shareable, because two trials studying the same territory under different dynamics is the ordinary
 *     case rather than a duplicate to collapse;
 *   - its **view mode** — globe / map / chart / table, per tile (the shell resolves the tile's own view
 *     overrides before handing this the document), so one source can be shown two ways side by side;
 *   - its **territory rendering** — the fill palette, the partition that fill colours by, whether borders
 *     are drawn, and the partition those borders belong to.
 *
 * All three are read from props rather than from the store, so nothing here can quietly become global
 * again. What IS deliberately shared is the camera, the timeline and the selection: comparing two trials
 * from two viewpoints at two dates would not be comparing them.
 *
 * ## Two provenances, one picture
 *
 * A tile draws what its trial READS and what its trial COMPUTES, and it has to be impossible to confuse
 * them. Both arrive here as the same resolved-layer shape (so they go through one renderer, one scale and
 * one legend rather than a second drawing path), and every simulated value carries `quality: "simulated"`
 * on every mark it produces — which is what makes the legend's quality dot and the table's column heading
 * correct without either of them knowing where the number came from.
 *
 * The MAP encodes one simulated quantity — the last executing stage's headline signal — because a
 * choropleth draws one value per polygon, and stacking a stage's four published quantities as four
 * full-world fills shows the last and hides the rest. The chart and the table carry all of them.
 */
import { Suspense, lazy, useEffect, useMemo, useRef, type ComponentProps } from "react";
import { useTranslations } from "../intl";
import { LogoLoader } from "@commandagi/ui";
import type { StudioDocument, StudioEnv, StudioTrial } from "@commandagi/primitives";
import { resolvedSkybox } from "@commandagi/studio";
import { useIsDark } from "@commandagi/appkit-ui/studio/useThemeSkybox";
import { useGeo } from "../lib/store";
import { skyboxGradient } from "@commandagi/app-geoeconomics/skybox";
import {
  geoSeriesLayer,
  simulatedSeries,
  type GeoSeriesCopy,
} from "@commandagi/app-geoeconomics/series";
import { geoTerritoryDisplay, geoViewMode, paramsOf } from "../lib/studio";
import { fmtValue } from "@commandagi/app-geoeconomics/format";
import { countryName, entityLocation } from "@commandagi/app-geoeconomics/world";
import { ChartsDock } from "./ChartsDock";
import { EmptyState } from "./shared";
import { useResolvedLayers, type ResolvedLayer } from "./useResolvedLayers";

// d3-geo and the Natural Earth topojson load on first use, in their own chunk.
const LazyGlobe = lazy(() => import("./Globe").then((m) => ({ default: m.Globe })));
function Globe(props: ComponentProps<typeof LazyGlobe>) {
  return (
    <Suspense
      fallback={
        <div className="grid h-full place-items-center">
          <LogoLoader size={24} className="text-muted" />
        </div>
      }
    >
      <LazyGlobe {...props} />
    </Suspense>
  );
}

/** The whole-world view a fresh project opens at (`NEW_PROJECT_DATA.defaultCamera`). */
const WHOLE_WORLD_CAMERA = { centerLng: 40, centerLat: 25, scale: 320 };

export function TrialView({
  trial,
  doc,
  resetNonce,
  env,
  copy,
}: {
  trial: StudioTrial;
  doc: StudioDocument;
  resetNonce: number;
  env: StudioEnv;
  /**
   * The series' words, resolved once by `GeoStudio` and handed down.
   *
   * A prop rather than a `useTranslations` of its own: the same series reach the readouts and Compare
   * from the studio, and a tile that resolved its own bag could name a quantity one thing in its table
   * heading and another on the caption strip under it.
   */
  copy: GeoSeriesCopy;
}) {
  const setCamera = useGeo((s) => s.setCamera);
  const dark = useIsDark();
  const seen = useRef(resetNonce);

  const source = paramsOf(trial).source;
  // A trial that names no source reads the project's shared layer stack — `undefined`, which the hook
  // resolves from the store. A named source is this tile's own, and memoised so the resolution is stable.
  const sources = useMemo(() => (source ? [source] : undefined), [source]);
  const layers = useResolvedLayers(sources);
  // `doc` is the TILE's document (the shell resolves per-tile view overrides before calling us), so this
  // is this tile's own mode whenever it has one and the experiment's whenever it does not.
  const mode = geoViewMode(doc);
  const territory = useMemo(() => geoTerritoryDisplay(doc), [doc]);

  // What THIS trial's simulation is emitting right now. The frame is per trial, so a tile can never draw
  // a sibling's solver output — the failure the grid already had once, with the shared globe.
  const frame = useGeo((s) => s.simFrames[trial.id]);
  const simulated = useMemo(
    () => (frame ? simulatedSeries(frame, copy).map((s) => geoSeriesLayer(s, copy)) : []),
    [copy, frame],
  );
  /** The one simulated quantity a map encodes: the headline signal of the LAST executing stage. */
  const headlinePath = useMemo(() => {
    const headline = frame?.signals.filter((s) => s.headline).at(-1);
    return headline ? `simulated:${headline.id}` : null;
  }, [frame]);
  const mapLayers = useMemo(
    () => [...layers, ...simulated.filter((l) => l.path === headlinePath)],
    [headlinePath, layers, simulated],
  );
  /** Read views carry everything, simulation first — it is what the trial is FOR. */
  const readLayers = useMemo(() => [...simulated, ...layers], [layers, simulated]);

  /**
   * Reframe resets the SHARED camera rather than one tile's: with one camera across the cohort, a per-tile
   * reframe has nothing of its own to reset, and a button that silently does nothing is worse than one
   * that does the only thing available.
   */
  useEffect(() => {
    if (resetNonce === seen.current) return;
    seen.current = resetNonce;
    setCamera(WHOLE_WORLD_CAMERA);
  }, [resetNonce, setCamera]);

  // The globe is SVG, not a 3D scene, so its "skybox" is the CSS backdrop behind the sphere — the same
  // named presets, resolved to the same gradients, so the choice means the same thing across studios.
  const backdrop = useMemo(() => skyboxGradient(resolvedSkybox(env, dark)), [dark, env]);

  switch (mode) {
    case "globe":
      return (
        <Globe
          layers={mapLayers}
          territory={territory}
          projection="orthographic"
          backdrop={backdrop}
        />
      );
    case "map":
      return (
        <Globe layers={mapLayers} territory={territory} projection="mercator" backdrop={backdrop} />
      );
    case "chart":
      return <ChartsDock layers={readLayers} />;
    case "table":
      return <TableView layers={readLayers} />;
  }
}

/**
 * The same values, as a table. Not a lesser view: a map answers "where", and a table answers "which, and by
 * how much, exactly" — a question no choropleth ramp has ever answered to two decimal places.
 *
 * Rows are the union of the entities the tile's layers carry, so a layer covering half the world does not
 * silently shrink the table to its own coverage; a cell with no value is an em dash, because a missing
 * reading and a zero reading are different facts.
 */
function TableView({ layers }: { layers: ResolvedLayer[] }) {
  const t = useTranslations("app.geo.trial");
  const select = useGeo((s) => s.select);
  const selection = useGeo((s) => s.selection);
  const withValues = layers.filter((l) => l.values.size > 0);

  const rows = useMemo(() => {
    const ids = new Set<string>();
    for (const l of withValues) for (const id of l.values.keys()) ids.add(id);
    const primary = withValues[0];
    return Array.from(ids)
      .map((id) => ({ id, sort: primary?.values.get(id)?.value ?? Number.NEGATIVE_INFINITY }))
      .sort((a, b) => b.sort - a.sort || a.id.localeCompare(b.id));
  }, [withValues]);

  if (withValues.length === 0) {
    return <EmptyState icon="Grid" title={t("emptyState.title")} hint={t("emptyState.hint")} />;
  }

  return (
    <div className="cagi-scroll h-full overflow-auto">
      <table className="w-full border-collapse text-xs">
        <thead className="bg-bg sticky top-0">
          <tr className="border-line border-b">
            <th className="text-muted px-2 py-1 text-left font-semibold">
              {t("table.entityHeader")}
            </th>
            {withValues.map((l) => (
              <th key={l.path} className="text-muted px-2 py-1 text-right font-semibold">
                <span className="block truncate">{l.name}</span>
                {l.units && (
                  <span className="text-muted/70 block font-normal normal-case">{l.units}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const active = selection?.id === r.id;
            return (
              <tr
                key={r.id}
                onClick={() => select({ kind: "country", id: r.id })}
                className={
                  active ? "bg-panel-2/60 cursor-pointer" : "hover:bg-panel-2/30 cursor-pointer"
                }
              >
                <td className="text-text-strong max-w-[12rem] truncate px-2 py-1">
                  {entityLocation(r.id)?.name ?? countryName(r.id)}
                </td>
                {withValues.map((l) => {
                  const v = l.values.get(r.id);
                  return (
                    <td
                      key={l.path}
                      className="text-text-soft px-2 py-1 text-right font-mono tabular-nums"
                    >
                      {v ? fmtValue(v.value) : "—"}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
