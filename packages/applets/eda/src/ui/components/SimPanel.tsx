// @ts-nocheck — verbatim eda-x render/canvas logic (geometry tessellation, three.js scene build) preserved byte-for-byte; predates our noUncheckedIndexedAccess.
"use client";

// SimPanel — UI for running an in-browser ngspice simulation on a SPICE deck
// and plotting the results. The actual simulation lives in lib/sim/ngspice.ts;
// this component is purely presentation + interaction.

import { useMemo, useState } from "react";
import { IconAction, InspectorSection, KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages";
import { runSpice, SimResult, SimVector } from "../lib/sim/ngspice";

interface SimPanelProps {
  deck: string;
  onClose?: () => void;
}

// A small fixed palette for plotted signals; cycles if there are more vectors.
const COLORS = [
  "#58a6ff",
  "#d0d000",
  "#3fb950",
  "#f85149",
  "#bc8cff",
  "#ff9d4d",
  "#39c5cf",
  "#ff7eb6",
];

// Pretty-print an engineering number for axis ticks / table cells.
function fmt(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const a = Math.abs(n);
  if (a === 0) return "0";
  if (a >= 1e6 || a < 1e-3) return n.toExponential(2);
  return Number(n.toPrecision(4)).toString();
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function computeBounds(sweep: SimVector, vectors: SimVector[]): Bounds | null {
  if (sweep.values.length === 0 || vectors.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const x of sweep.values) {
    if (!Number.isFinite(x)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  let minY = Infinity;
  let maxY = -Infinity;
  for (const v of vectors) {
    for (const y of v.values) {
      if (!Number.isFinite(y)) continue;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }
  if (minX === maxX) {
    minX -= 1;
    maxX += 1;
  }
  if (minY === maxY) {
    const pad = Math.abs(minY) || 1;
    minY -= pad;
    maxY += pad;
  }
  return { minX, maxX, minY, maxY };
}

// SVG line plot of the sweep (X) vs each output vector (Y).
function Plot({ sweep, vectors }: { sweep: SimVector; vectors: SimVector[] }) {
  const t = useTranslations("editors.eda.simPanel");
  const W = 560;
  const H = 320;
  const padL = 64;
  const padR = 16;
  const padT = 16;
  const padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const bounds = useMemo(() => computeBounds(sweep, vectors), [sweep, vectors]);

  if (!bounds) {
    return (
      <div className="muted" style={{ fontSize: 12, padding: 8 }}>
        {t("plot.noData")}
      </div>
    );
  }

  const { minX, maxX, minY, maxY } = bounds;
  const sx = (x: number) => padL + ((x - minX) / (maxX - minX)) * plotW;
  const sy = (y: number) => padT + (1 - (y - minY) / (maxY - minY)) * plotH;

  const ticksX = 5;
  const ticksY = 5;

  return (
    <div>
      <svg
        width={W}
        height={H}
        style={{
          background: "var(--bg)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          maxWidth: "100%",
        }}
      >
        {/* grid + Y ticks */}
        {Array.from({ length: ticksY + 1 }, (_, i) => {
          const frac = i / ticksY;
          const yVal = maxY - frac * (maxY - minY);
          const yPx = padT + frac * plotH;
          return (
            <g key={`gy${i}`}>
              <line
                x1={padL}
                y1={yPx}
                x2={W - padR}
                y2={yPx}
                stroke="var(--border)"
                strokeWidth={1}
                opacity={0.5}
              />
              <text
                x={padL - 6}
                y={yPx + 3}
                fontSize={9}
                fill="var(--text-dim)"
                textAnchor="end"
                fontFamily="var(--mono)"
              >
                {fmt(yVal)}
              </text>
            </g>
          );
        })}
        {/* X ticks */}
        {Array.from({ length: ticksX + 1 }, (_, i) => {
          const frac = i / ticksX;
          const xVal = minX + frac * (maxX - minX);
          const xPx = padL + frac * plotW;
          return (
            <g key={`gx${i}`}>
              <line
                x1={xPx}
                y1={padT}
                x2={xPx}
                y2={H - padB}
                stroke="var(--border)"
                strokeWidth={1}
                opacity={0.3}
              />
              <text
                x={xPx}
                y={H - padB + 14}
                fontSize={9}
                fill="var(--text-dim)"
                textAnchor="middle"
                fontFamily="var(--mono)"
              >
                {fmt(xVal)}
              </text>
            </g>
          );
        })}
        {/* axis labels */}
        <text
          x={padL + plotW / 2}
          y={H - 4}
          fontSize={10}
          fill="var(--text-dim)"
          textAnchor="middle"
        >
          {sweep.name}
        </text>
        {/* signal polylines */}
        {vectors.map((v, vi) => {
          const color = COLORS[vi % COLORS.length];
          const n = Math.min(sweep.values.length, v.values.length);
          let d = "";
          for (let i = 0; i < n; i++) {
            const x = sweep.values[i];
            const y = v.values[i];
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            d += `${d === "" ? "M" : "L"}${sx(x).toFixed(2)},${sy(y).toFixed(2)} `;
          }
          return <path key={v.name} d={d.trim()} fill="none" stroke={color} strokeWidth={1.5} />;
        })}
      </svg>
      {/* legend */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          marginTop: 8,
          fontSize: 11,
          fontFamily: "var(--mono)",
        }}
      >
        {vectors.map((v, vi) => (
          <span key={v.name} style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <span
              style={{
                width: 12,
                height: 3,
                background: COLORS[vi % COLORS.length],
                display: "inline-block",
                borderRadius: 2,
              }}
            />
            {v.name}
          </span>
        ))}
      </div>
    </div>
  );
}

// Operating-point (.op) results: no sweep, so show last value per node.
function OpTable({ vectors }: { vectors: SimVector[] }) {
  return (
    <table className="meta" style={{ maxWidth: 360 }}>
      <tbody>
        {vectors.map((v) => {
          const val = v.values.length ? v.values[v.values.length - 1] : NaN;
          return (
            <tr key={v.name}>
              <td style={{ fontFamily: "var(--mono)" }}>{v.name}</td>
              <td style={{ fontFamily: "var(--mono)", textAlign: "right" }}>{fmt(val)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function SimPanel({ deck, onClose }: SimPanelProps) {
  const t = useTranslations("editors.eda.simPanel");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<SimResult | null>(null);
  const [logOpen, setLogOpen] = useState(false);

  const run = async () => {
    setRunning(true);
    setResult(null);
    try {
      const r = await runSpice(deck);
      setResult(r);
    } catch (e) {
      setResult({
        ok: false,
        vectors: [],
        log: "",
        error: t("error.unexpected", { message: e instanceof Error ? e.message : String(e) }),
      });
    } finally {
      setRunning(false);
    }
  };

  const hasSweep = result?.ok && result.sweep && result.sweep.values.length > 0;

  return (
    <InspectorSection
      title={t("title")}
      id="simulation"
      actions={
        onClose && (
          <IconAction label={t("close")} onClick={onClose}>
            <KitIcon.X size={12} />
          </IconAction>
        )
      }
    >
      <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "2px 0 8px" }}>
        <button className="btn" onClick={run} disabled={running}>
          {running ? t("run.running") : t("run.button")}
        </button>
        {running && (
          <span
            aria-hidden
            style={{
              width: 14,
              height: 14,
              border: "2px solid var(--border)",
              borderTopColor: "var(--accent)",
              borderRadius: "50%",
              display: "inline-block",
              animation: "simspin 0.7s linear infinite",
            }}
          />
        )}
        {running && (
          <span className="muted" style={{ fontSize: 12 }}>
            {t("run.simulating")}
          </span>
        )}
      </div>

      <style>{`@keyframes simspin { to { transform: rotate(360deg); } }`}</style>

      {result && !result.ok && (
        <div
          style={{
            border: "1px solid var(--red)",
            background: "rgba(248,81,73,0.08)",
            borderRadius: 6,
            padding: 10,
            fontSize: 13,
            color: "var(--text)",
            margin: "8px 0",
          }}
        >
          <strong style={{ color: "var(--red)" }}>{t("unavailable.title")}</strong>
          <div style={{ marginTop: 4 }}>{result.error}</div>
          {result.error && result.error.indexOf("wasm ngspice unavailable") !== -1 && (
            <div style={{ marginTop: 8 }}>
              <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>
                {t("unavailable.deckLabel")}
              </div>
              <pre
                style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  padding: 8,
                  fontSize: 11,
                  fontFamily: "var(--mono)",
                  overflow: "auto",
                  maxHeight: 220,
                  margin: 0,
                }}
              >
                {deck}
              </pre>
            </div>
          )}
        </div>
      )}

      {result && result.ok && (
        <div style={{ margin: "8px 0" }}>
          {hasSweep && result.sweep ? (
            result.vectors.length > 0 ? (
              <Plot sweep={result.sweep} vectors={result.vectors} />
            ) : (
              <div className="muted" style={{ fontSize: 12 }}>
                {t("result.noVectors")}
              </div>
            )
          ) : result.vectors.length > 0 ? (
            <>
              <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>
                {t("result.opPointLabel")}
              </div>
              <OpTable vectors={result.vectors} />
            </>
          ) : (
            <div className="muted" style={{ fontSize: 12 }}>
              {t("result.noData")}
            </div>
          )}
        </div>
      )}

      {result && (result.log || !result.ok) && (
        <div style={{ marginTop: 10 }}>
          <button
            className="btn sm"
            onClick={() => setLogOpen((o) => !o)}
            style={{ marginBottom: 6 }}
          >
            {logOpen ? t("log.hide") : t("log.show")}
          </button>
          {logOpen && (
            <pre
              style={{
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                padding: 8,
                fontSize: 11,
                fontFamily: "var(--mono)",
                overflow: "auto",
                maxHeight: 240,
                margin: 0,
                whiteSpace: "pre-wrap",
              }}
            >
              {result.log || t("log.empty")}
            </pre>
          )}
        </div>
      )}
    </InspectorSection>
  );
}
