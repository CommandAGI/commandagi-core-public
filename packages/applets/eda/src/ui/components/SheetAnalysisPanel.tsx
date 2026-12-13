import React, { useState } from "react";
import type { OpGraph } from "@commandagi/document/graph";
import { InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages";
import type { SheetAnalysisResult } from "../../model/schematic/analysis";

/** What the Analysis operation answered, and the circuit it ran on: a report is stale once the circuit changed. */
export interface SheetAnalysisReport {
  graph: OpGraph;
  result: SheetAnalysisResult;
}
const fmt = (n: number) => n.toPrecision(6);

/**
 * The result of the sheet's last analysis: the DC node voltages, or the probed net's trace and its samples. The
 * analysis and a source's excitation are declared operations (operations.ts `analyze`, `excitation`); their panels
 * open from the tool row.
 */
export function SheetAnalysisPanel({ graph, report }: { graph: OpGraph; report: SheetAnalysisReport | null }) {
  const t = useTranslations("editors.eda.sheetAnalysis");
  const [probe, setProbe] = useState("");
  const [page, setPage] = useState<{ of: SheetAnalysisReport | null; index: number }>({ of: report, index: 0 });
  const samplePage = page.of === report ? page.index : 0;
  const setSamplePage = (next: (index: number) => number) => setPage({ of: report, index: next(samplePage) });
  const pageSize = 500;
  const stale = report && report.graph !== graph;
  const result = report?.result;
  const trace =
    result?.traces.find((v) => v.name === probe) ??
    result?.traces.find((v) => v.values.some((n) => n !== 0)) ??
    result?.traces[0];
  return (
    <section className="eda-sheet-analysis" aria-label={t("title")}>
      <InspectorSection title={t("title")} id="simulation">
      {!report && <InspectorEmpty>{t("hint")}</InspectorEmpty>}
      {stale ? (
        <p role="status">{t("stale")}</p>
      ) : (
        result && (
          <>
            {result.kind === "dc" ? (
              <pre role="status" className="eda-sheet-report">
                {t("dcResult") +
                  "\n" +
                  result.traces.map((v) => `${v.name}: ${fmt(v.values[0]!)} V`).join("\n")}
              </pre>
            ) : (
              trace && (
                <>
                  <label>
                    {t("probe")}
                    <select
                      aria-label={t("probe")}
                      value={trace.name}
                      onChange={(e) => setProbe(e.target.value)}
                    >
                      {result.traces.map((v) => (
                        <option key={v.name} value={v.name}>
                          {v.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <TracePlot
                    axis={result.axis}
                    values={trace.values}
                    logarithmic={result.kind === "ac"}
                    label={result.kind === "ac" ? t("magnitude") : t("voltage")}
                    axisLabel={result.kind === "ac" ? t("frequency") : t("time")}
                  />
                  {trace.phase && (
                    <TracePlot
                      axis={result.axis}
                      values={trace.phase}
                      logarithmic
                      label={t("phase")}
                      axisLabel={t("frequency")}
                    />
                  )}
                  <p role="status">{t("samples", { count: result.axis.length })}</p>
                  <details>
                    <summary>{t("sampleTable")}</summary>
                    <div style={{ maxHeight: 220, overflow: "auto" }}>
                      <table aria-label={t("sampleTable")} className="eda-samples">
                        <thead>
                          <tr>
                            <th>{result.kind === "ac" ? t("frequency") : t("time")}</th>
                            <th>{result.kind === "ac" ? t("magnitude") : t("voltage")}</th>
                            {trace.phase && <th>{t("phase")}</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {result.axis
                            .slice(samplePage * pageSize, (samplePage + 1) * pageSize)
                            .map((x, row) => {
                              const i = samplePage * pageSize + row;
                              return (
                                <tr key={i}>
                                  <td>{fmt(x)}</td>
                                  <td>{fmt(trace.values[i]!)}</td>
                                  {trace.phase && <td>{fmt(trace.phase[i]!)}</td>}
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                    {result.axis.length > pageSize && (
                      <nav aria-label={t("samplePages")}>
                        <button
                          type="button"
                          className="btn sm"
                          disabled={samplePage === 0}
                          onClick={() => setSamplePage((p) => p - 1)}
                        >
                          {t("previous")}
                        </button>
                        <span>
                          {samplePage + 1} / {Math.ceil(result.axis.length / pageSize)}
                        </span>
                        <button
                          type="button"
                          className="btn sm"
                          disabled={(samplePage + 1) * pageSize >= result.axis.length}
                          onClick={() => setSamplePage((p) => p + 1)}
                        >
                          {t("next")}
                        </button>
                      </nav>
                    )}
                  </details>
                </>
              )
            )}
          </>
        )
      )}
      </InspectorSection>
    </section>
  );
}

function TracePlot({
  axis,
  values,
  logarithmic = false,
  label,
  axisLabel,
}: {
  axis: number[];
  values: number[];
  logarithmic?: boolean;
  label: string;
  axisLabel: string;
}) {
  const xs = axis.map((x) => (logarithmic ? Math.log10(x) : x));
  let low = Infinity,
    high = -Infinity;
  for (const y of values) {
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  const padding = Math.max((high - low) * 0.08, Math.abs(high) * 0.02, 1e-6);
  low -= padding;
  high += padding;
  const x0 = xs[0]!,
    dx = xs[xs.length - 1]! - x0 || 1;
  const stride = Math.max(1, Math.ceil(values.length / 1200));
  const points = values
    .flatMap((y, i) =>
      i % stride === 0 || i === values.length - 1
        ? [`${44 + ((xs[i]! - x0) / dx) * 260},${140 - ((y - low) / (high - low)) * 116}`]
        : [],
    )
    .join(" ");
  return (
    <svg
      role="img"
      aria-label={`${label} / ${axisLabel}`}
      viewBox="0 0 320 180"
      style={{ width: "100%", background: "var(--bg-panel, #171b24)", borderRadius: 6 }}
    >
      <title>{label}</title>
      <path d="M44 24V140H304" fill="none" stroke="currentColor" opacity=".5" />
      <polyline points={points} fill="none" stroke="#4bc6df" strokeWidth="1.7" />
      <g fill="currentColor" fontSize="9">
        <text x="4" y="18">
          {label}
        </text>
        <text x="3" y="34">
          {high.toPrecision(3)}
        </text>
        <text x="3" y="140">
          {low.toPrecision(3)}
        </text>
        <text x="44" y="155">
          {axis[0]?.toPrecision(3)}
        </text>
        <text x="304" y="155" textAnchor="end">
          {axis[axis.length - 1]?.toPrecision(3)}
        </text>
        <text x="174" y="174" textAnchor="middle">
          {axisLabel}
        </text>
      </g>
    </svg>
  );
}
