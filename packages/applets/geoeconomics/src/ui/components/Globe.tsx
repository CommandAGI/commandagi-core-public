"use client";
// The GLOBE — a d3-geo orthographic globe AND a zoomable web-mercator map, both rendering REAL country
// polygons (Natural Earth via world-atlas, loaded client-only — FIRST-PARTY bundled data, no third-party
// tile server). It draws the land basemap + graticule, then whatever marks the active layers' renderers
// emit (choropleths fill real country shapes; symbols/points/arcs project on top). It never branches on a
// specific layer. The mercator map uses crisper 50m polygons (loaded lazily). Camera/selection/hover live
// in the store.
//
// The basemap is drawn from a TERRITORY DISPLAY record rather than from a palette id: which partition of
// the world is coloured, whether borders are drawn at all, and which partition those borders belong to are
// three independent choices (see lib/territoryColors.ts). The polygons themselves carry no stroke — every
// border on the map comes from the outline layer's shared-arc mesh, so a border is drawn once, at its true
// weight, and an intra-territory edge simply is not in the mesh.
//
// `projection` is a PROP, not store state: two tiles in the grid can be a globe and a flat map at the same
// time, and reading one global projection is what made every tile draw the same picture.

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@commandagi/ui";
import { useTrackpadGestures } from "@commandagi/appkit-ui";
import { useGeo } from "../lib/store";
import { entityLocation } from "@commandagi/app-geoeconomics/world";
import {
  buildProjection,
  clamp,
  dragRotate,
  graticulePath,
  pathFor,
  type Projection,
  type Viewport,
} from "@commandagi/app-geoeconomics/projection";
import type { GeoContext } from "@commandagi/app-geoeconomics/layers";
import { borderPathOf, globeMarks, landFeatures } from "../../globeScene";
import { fmtValue } from "@commandagi/app-geoeconomics/format";
import { loadLand, type LandData } from "@commandagi/app-geoeconomics/land";
import { NUM_TO_A2 } from "@commandagi/app-geoeconomics/iso";
import {
  territoryFills,
  type TerritoryFeature,
} from "@commandagi/app-geoeconomics/territoryColors";
import type { GeoTerritoryDisplay } from "../lib/studio";
import type { ResolvedLayer } from "./useResolvedLayers";

/** Past this the globe stops reading as a globe; the mercator map keeps zooming to sub-country detail. */
const GLOBE_MAX_SCALE = 2400;
const MAP_MAX_SCALE = 8e4;

export function Globe({
  layers,
  territory,
  projection,
  backdrop,
}: {
  layers: ResolvedLayer[];
  /** What the land looks like: the palette, the partition it colours, and whether/which borders are drawn. */
  territory: GeoTerritoryDisplay;
  /** This TILE's projection. Sibling tiles may differ. */
  projection: Projection;
  backdrop?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [land, setLand] = useState<LandData | null>(null);
  const [mapLand, setMapLand] = useState<LandData | null>(null);
  const camera = useGeo((s) => s.camera);
  const selection = useGeo((s) => s.selection);
  const setCamera = useGeo((s) => s.setCamera);
  const setSelection = useGeo((s) => s.select);
  const setHover = useGeo((s) => s.setHover);

  useEffect(() => {
    void loadLand("110m")
      .then(setLand)
      .catch(() => {});
  }, []);
  // Crisper 50m polygons for the zoomable mercator map — loaded lazily only when the map is shown.
  useEffect(() => {
    if (projection === "mercator")
      void loadLand("50m")
        .then(setMapLand)
        .catch(() => {});
  }, [projection]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(
      ([e]) => e && setSize({ w: e.contentRect.width, h: e.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const vp: Viewport = useMemo(
    () => ({
      width: size.w,
      height: size.h,
      // The cohort shares ONE camera, but the two projections do not share a zoom RANGE: the mercator map
      // zooms to sub-country detail (8e4) where the globe stops being a globe past ~2400. A map tile zoomed
      // in beside a globe tile would otherwise leave the globe drawn as a single country's coastline filling
      // the frame. The centre is shared, which is the part that makes them comparable.
      scale: projection === "orthographic" ? Math.min(camera.scale, GLOBE_MAX_SCALE) : camera.scale,
      centerLng: camera.centerLng,
      centerLat: camera.centerLat,
      projection,
    }),
    [size, camera, projection],
  );
  const proj = useMemo(() => buildProjection(vp), [vp]);
  const path = useMemo(() => pathFor(proj), [proj]);
  const isMap = projection === "mercator";
  // The mercator map uses the crisper 50m polygons (fall back to 110m until they load); the globe uses 110m.
  const activeLand = isMap ? (mapLand ?? land) : land;
  const geo: GeoContext | undefined = useMemo(
    () => (activeLand ? { byIso: activeLand.byIso, path } : undefined),
    [activeLand, path],
  );

  const spherePath = useMemo(
    () => (projection === "orthographic" ? (path({ type: "Sphere" }) ?? "") : ""),
    [path, projection],
  );
  const grat = useMemo(() => graticulePath(path), [path]);
  // Real country polygons as the basemap in BOTH projections — a first-party vector map, no raster tiles.
  const landPaths = useMemo(
    () =>
      !activeLand ? [] : activeLand.countries.map((f) => ({ id: Number(f.id), d: path(f) ?? "" })),
    [activeLand, path],
  );

  /** The polygons as the territory machinery sees them: a numeric id and the ISO the groupings key on. */
  const features = useMemo<TerritoryFeature[]>(() => (activeLand ? landFeatures(activeLand) : []), [activeLand]);

  /**
   * The BASEMAP colouring: a graph colouring over the TERRITORY adjacency graph of the chosen fill layer,
   * so no two territories that share a border share a tone. Recomputed only when the land, the layer or the
   * palette changes — not on every camera move — because it is a property of the world, not of the view.
   */
  const territoryFill = useMemo(
    () =>
      activeLand
        ? territoryFills(features, activeLand.neighbors, territory.fill, territory.palette)
        : null,
    [activeLand, features, territory.fill, territory.palette],
  );

  /**
   * The borders: the shared arcs between polygons the OUTLINE layer puts in different territories. Derived
   * from the topology (not the polygons) and re-projected as one path, so it costs one path element for the
   * whole world however many countries are on screen.
   */
  const borderPath = useMemo(
    () => (activeLand && territory.borders ? borderPathOf(activeLand, features, path, territory.outline) : ""),
    [activeLand, features, path, territory.borders, territory.outline],
  );

  const marks = useMemo(() => globeMarks(layers, vp, proj, geo), [layers, vp, proj, geo]);

  const selectedFeature = useMemo(() => {
    if (selection?.kind !== "country" || !activeLand) return "";
    const f = activeLand.byIso.get(selection.id);
    return f ? (path(f) ?? "") : "";
  }, [selection, activeLand, path]);

  // ── drag to rotate ──
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) d.moved = true;
    if (d.moved) {
      if (isMap && proj.invert) {
        // Pan: the geographic point now under the viewport center.
        const c = proj.invert([size.w / 2 - dx, size.h / 2 - dy]);
        if (c) setCamera({ centerLng: c[0], centerLat: clamp(c[1], -85, 85) });
      } else {
        setCamera(dragRotate(vp, dx, dy));
      }
      drag.current = { x: e.clientX, y: e.clientY, moved: true };
    }
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  // Mercator zooms to sub-country / regional detail (vector coastlines stay crisp); the globe caps lower.
  useTrackpadGestures(ref, {
    onZoom(factor) {
      setCamera({
        scale: Math.max(
          120,
          Math.min(isMap ? MAP_MAX_SCALE : GLOBE_MAX_SCALE, camera.scale * factor),
        ),
      });
    },
    onPan(dx, dy) {
      if (isMap && proj.invert) {
        const c = proj.invert([size.w / 2 - dx, size.h / 2 - dy]);
        if (c) setCamera({ centerLng: c[0], centerLat: clamp(c[1], -85, 85) });
      } else {
        setCamera(dragRotate(vp, dx, dy));
      }
    },
  });

  const isSel = (kind: string, id: string) => selection?.kind === kind && selection.id === id;

  return (
    <div
      ref={ref}
      className="relative h-full w-full touch-none select-none"
      style={backdrop ? { background: backdrop } : undefined}
    >
      <svg
        width={size.w}
        height={size.h}
        className="block cursor-grab active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
      >
        {/* Ocean background: the globe's sphere disc, or a full-bleed rect for the mercator map. */}
        {spherePath && (
          <path d={spherePath} className="fill-panel-2 stroke-line" strokeWidth={0.75} />
        )}
        {isMap && <rect x={0} y={0} width={size.w} height={size.h} className="fill-panel-2" />}

        {grat && <path d={grat} className="stroke-line/50" fill="none" strokeWidth={0.5} />}

        {/* Land basemap — real country polygons, clickable to select. */}
        <g>
          {landPaths.map((f, i) => {
            const a2 = NUM_TO_A2.get(f.id);
            if (!f.d) return null;
            const fill = territoryFill?.[i];
            return (
              <path
                key={i}
                d={f.d}
                fill={fill}
                // No stroke here: borders are the outline layer's mesh, drawn once, below.
                className={cn(
                  a2 && "cursor-pointer",
                  !fill && (a2 ? "fill-panel-3 hover:fill-panel-2" : "fill-panel-3"),
                )}
                onClick={
                  a2
                    ? (e) => {
                        e.stopPropagation();
                        setSelection({ kind: "country", id: a2 });
                      }
                    : undefined
                }
                onPointerEnter={a2 ? () => setHover({ kind: "country", id: a2 }) : undefined}
              />
            );
          })}
        </g>

        {/* Territory borders — the outline layer's shared arcs, drawn once for the whole world. */}
        {borderPath && (
          <path
            d={borderPath}
            className="stroke-line"
            fill="none"
            strokeWidth={0.4}
            pointerEvents="none"
          />
        )}

        {/* Choropleth fills over country polygons. */}
        <g>
          {marks.regions.map((m, i) => (
            <path
              key={`r${i}`}
              d={m.path}
              fill={m.color}
              fillOpacity={m.opacity}
              className="stroke-bg/30 cursor-pointer"
              strokeWidth={0.4}
              onClick={(e) => {
                e.stopPropagation();
                setSelection({ kind: "country", id: m.entityId });
              }}
              onPointerEnter={() => setHover({ kind: "country", id: m.entityId })}
            />
          ))}
        </g>

        {/* Tectonic boundaries, fault lines, and wind-vector polylines. */}
        <g fill="none">
          {marks.polylines.map((m, i) => (
            <path
              key={`p${i}`}
              d={m.path}
              stroke={m.color}
              strokeWidth={m.width}
              strokeOpacity={m.opacity}
              strokeDasharray={m.dash}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </g>

        {/* Flow arcs. */}
        <g fill="none">
          {marks.arcs.map((m, i) => (
            <path
              key={`a${i}`}
              d={m.path}
              stroke={m.color}
              strokeWidth={m.width}
              strokeOpacity={m.opacity}
              strokeLinecap="round"
            />
          ))}
        </g>

        {/* Value discs (proportional symbols / small-state fallback). */}
        <g>
          {marks.discs.map((m, i) => (
            <circle
              key={`d${i}`}
              cx={m.x}
              cy={m.y}
              r={m.r}
              fill={m.color}
              fillOpacity={m.opacity}
              className={cn(
                "cursor-pointer",
                isSel("country", m.entityId) ? "stroke-accent" : "stroke-bg/40",
              )}
              strokeWidth={isSel("country", m.entityId) ? 2 : 0.75}
              onClick={(e) => {
                e.stopPropagation();
                setSelection({ kind: "country", id: m.entityId });
              }}
              onPointerEnter={() => setHover({ kind: "country", id: m.entityId })}
            />
          ))}
        </g>

        {/* Point markers. */}
        <g>
          {marks.markers.map((m, i) => {
            // The mark's symbol IS the selection kind — `port` / `chokepoint` / `facility` / `mine`
            // are the same four ids on both sides, so restating them as a ternary only created a
            // place for the two lists to drift apart.
            const kind = m.symbol;
            const sel = isSel(kind, m.entityId);
            return (
              <rect
                key={`m${i}`}
                x={m.x - 4}
                y={m.y - 4}
                width={8}
                height={8}
                rx={m.symbol === "chokepoint" ? 4 : 1.5}
                fill={m.color}
                stroke={sel ? "var(--accent, #000)" : "white"}
                strokeWidth={sel ? 2 : 1}
                className="cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelection({ kind, id: m.entityId });
                }}
                onPointerEnter={() => setHover({ kind, id: m.entityId })}
              />
            );
          })}
        </g>

        {/* Selected-country outline (drawn last so it reads on top). */}
        {selectedFeature && (
          <path
            d={selectedFeature}
            className="stroke-accent fill-none"
            strokeWidth={1.75}
            pointerEvents="none"
          />
        )}
      </svg>
      <HoverTag layers={layers} />
    </div>
  );
}

/** A small hover chip (concise identity + value), fed by the store's hover selection and THIS tile's own
 *  layers — a tile has to report the values it is drawing, not the values the tile beside it draws. */
function HoverTag({ layers }: { layers: ResolvedLayer[] }) {
  const hover = useGeo((s) => s.hover);
  if (!hover) return null;
  const name = entityLocation(hover.id)?.name ?? hover.id;
  const lines = layers
    .map((l) => {
      const v = l.values.get(hover.id);
      return v ? `${l.name}: ${fmtValue(v.value, l.units)}` : null;
    })
    .filter(Boolean) as string[];
  return (
    <div className="border-line bg-bg/90 pointer-events-none absolute left-3 top-3 max-w-[14rem] rounded-2xl border px-2.5 py-1.5 text-xs shadow-sm backdrop-blur">
      <div className="text-text-strong font-medium">{name}</div>
      {lines.slice(0, 3).map((l, i) => (
        <div key={i} className="text-muted truncate">
          {l}
        </div>
      ))}
    </div>
  );
}
