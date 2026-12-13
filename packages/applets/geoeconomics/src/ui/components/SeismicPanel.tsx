"use client";
// SEISMIC EVENT LIST & MOMENT TENSOR ("BEACHBALL") FOCAL-MECHANISM INSPECTOR
//
// Companion panel for Geoeconomics seismic & tectonic overlays: lists M4.5+ earthquakes (USGS / EMSC)
// colored by hypocenter depth and inspects any event's focal mechanism with an exact lower-hemisphere
// stereographic beachball SVG, conjugate nodal planes (Strike / Dip / Rake), P/T principal axes,
// double-couple percentage, and scalar moment Mww.

import { useMemo } from "react";
import {
  depthColor,
  renderBeachballSvg,
  type MomentTensorSolution,
  type SeismicEvent,
} from "../../seismic";

export interface SeismicPanelProps {
  events: readonly SeismicEvent[];
  selectedId?: string | null;
  onSelect?: (event: SeismicEvent) => void;
  /** Optional override focal mechanism to inspect even if the selected event lacks one. */
  activeTensor?: MomentTensorSolution | null;
}

export function SeismicPanel({
  events,
  selectedId,
  onSelect,
  activeTensor,
}: SeismicPanelProps) {
  const selected = useMemo(
    () => events.find((e) => e.id === selectedId) ?? events[0] ?? null,
    [events, selectedId],
  );
  const tensor = selected?.momentTensor ?? activeTensor ?? null;

  const beachballMarkup = useMemo(
    () =>
      tensor
        ? renderBeachballSvg(tensor, {
            size: 164,
            projection: "stereographic",
            compressionalColor: "#dc2626",
            dilatationalColor: "#f8fafc",
            strokeColor: "#0f172a",
            showAxes: true,
            showNodalPlanes: true,
          })
        : null,
    [tensor],
  );

  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden text-xs">
      {tensor && beachballMarkup && (
        <div className="border-line bg-panel-2 rounded-xl border p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-text-strong font-medium">
              Moment Tensor · {tensor.mechanism}
            </span>
            <span className="text-muted font-mono">
              Mww {tensor.mw.toFixed(1)} · DC {tensor.doubleCouplePct.toFixed(0)}%
            </span>
          </div>
          <div className="flex items-center gap-3">
            <div
              className="shrink-0"
              dangerouslySetInnerHTML={{ __html: beachballMarkup }}
            />
            <div className="grid flex-1 gap-1.5 font-mono text-[11px]">
              <div>
                <div className="text-muted">Nodal Plane 1 (S / D / R)</div>
                <div className="text-text-strong">
                  {tensor.nodalPlane1.strikeDeg.toFixed(0)}° /{" "}
                  {tensor.nodalPlane1.dipDeg.toFixed(0)}° /{" "}
                  {tensor.nodalPlane1.rakeDeg.toFixed(0)}°
                </div>
              </div>
              <div>
                <div className="text-muted">Nodal Plane 2 (S / D / R)</div>
                <div className="text-text-strong">
                  {tensor.nodalPlane2.strikeDeg.toFixed(0)}° /{" "}
                  {tensor.nodalPlane2.dipDeg.toFixed(0)}° /{" "}
                  {tensor.nodalPlane2.rakeDeg.toFixed(0)}°
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1 pt-1">
                <div>
                  <span className="text-muted">P:</span>{" "}
                  {tensor.pAxis.trendDeg.toFixed(0)}°/{tensor.pAxis.plungeDeg.toFixed(0)}°
                </div>
                <div>
                  <span className="text-muted">T:</span>{" "}
                  {tensor.tAxis.trendDeg.toFixed(0)}°/{tensor.tAxis.plungeDeg.toFixed(0)}°
                </div>
              </div>
              <div className="text-muted">
                M₀ {tensor.scalarMomentNm.toExponential(2)} N·m · {tensor.centroidDepthKm.toFixed(1)} km
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between px-1">
        <span className="text-text-strong font-medium">
          M4.5+ Seismic Events ({events.length})
        </span>
        <span className="text-muted font-mono">USGS / EMSC</span>
      </div>

      <div className="flex-1 divide-y divide-line/60 overflow-y-auto rounded-xl border border-line bg-panel-2">
        {events.map((ev) => {
          const isSelected = selected?.id === ev.id;
          return (
            <button
              key={ev.id}
              type="button"
              onClick={() => onSelect?.(ev)}
              className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                isSelected ? "bg-panel-3" : "hover:bg-panel-3/60"
              }`}
            >
              <span
                className="flex h-7 w-9 shrink-0 items-center justify-center rounded-md font-mono font-semibold text-white"
                style={{ backgroundColor: depthColor(ev.depthKm) }}
              >
                {ev.magnitude.toFixed(1)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-text-strong truncate font-medium">{ev.place}</div>
                <div className="text-muted flex items-center gap-2 font-mono text-[10px]">
                  <span>{ev.depthKm.toFixed(1)} km</span>
                  <span>·</span>
                  <span>
                    {ev.lat.toFixed(2)}°, {ev.lng.toFixed(2)}°
                  </span>
                  <span>·</span>
                  <span>{ev.timeUtc.slice(0, 16).replace("T", " ")}Z</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
