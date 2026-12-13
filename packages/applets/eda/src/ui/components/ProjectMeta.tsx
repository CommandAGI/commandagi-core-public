"use client";

// ProjectMetaView — the Overview: what this CIRCUIT is.
//
// It used to be a `.kicad_pro` reader and nothing else: no attached project file, no page. That made
// Overview unavailable for the documents most native to this editor (a circuit authored here has no
// KiCad project in it), which is part of why a "Raw" tab existed to be the fallback. The document is an
// op-graph, so the summary is read from the GRAPH — parts, nets, what is placed, what rode along — and
// the KiCad design rules are an extra section shown when a project file is attached, not the premise.

import { useMemo } from "react";
import { readNets, readParts, readSources, circuitMeta } from "@commandagi/app-eda/model/circuit";
import type { EdaDocument } from "@commandagi/app-eda/model/package";
import { parsePro } from "../../lib/kicad-pro";
import { readConstraints, type NetClass } from "../../lib/layout/constraints";
import { useTranslations } from "../../messages";

import { literals } from "@commandagi/document/graph";
export default function ProjectMetaView({
  doc,
  proText,
  name,
}: {
  /** The live document — the op-graph the file IS. */
  doc: EdaDocument;
  /** The attached `.kicad_pro` text, or null when the circuit carries none. */
  proText: string | null;
  name: string;
}) {
  const t = useTranslations("editors.eda.projectMeta");
  const meta = useMemo(() => (proText != null ? parsePro(proText, name) : null), [proText, name]);

  const parts = useMemo(() => readParts(doc), [doc]);
  const nets = useMemo(() => readNets(doc), [doc]);
  const sources = useMemo(() => readSources(doc), [doc]);
  const placed = parts.filter((p) => p.params.placement).length;
  const libraries = sources.filter((s) => s.params.role === "library");
  const title = circuitMeta(doc).name || meta?.name || name;

  const dr = meta?.designRules || {};
  // The net classes are the board's `<netclass>` elements (a project's were read into them at its import).
  const classes = useMemo(() => readConstraints(doc).filter((c): c is NetClass => c.constraint === "netclass"), [doc]);
  return (
    <div className="container">
      <h2 style={{ marginTop: 0 }}>{title}</h2>

      <div className="section-title">{t("circuit")}</div>
      <table className="meta">
        <tbody>
          <Row k={t("parts")} v={String(parts.length)} />
          {/* Placement is the fact that decides whether a BOARD can be written at all, so it is stated
              rather than left to be discovered by an export that refuses. */}
          <Row k={t("placed")} v={t("placedOf", { placed, total: parts.length })} />
          <Row k={t("nets")} v={String(nets.length)} />
          {libraries.length > 0 && (
            <Row k={t("libraries")} v={libraries.map((l) => l.params.name).join(", ")} />
          )}
        </tbody>
      </table>

      <div className="section-title">{t("designRules")}</div>
      {meta ? (
        <table className="meta">
          <tbody>
            <Row k={t("minClearance")} v={fmtMm(dr.minClearance)} />
            <Row k={t("minTrackWidth")} v={fmtMm(dr.minTrackWidth)} />
            <Row k={t("minViaDiameter")} v={fmtMm(dr.minViaDiameter)} />
            <Row k={t("minThroughHole")} v={fmtMm(dr.minThroughHole)} />
          </tbody>
        </table>
      ) : (
        <p className="muted">{t("noMetadata")}</p>
      )}

      {classes.length > 0 && (
        <>
          <div className="section-title">{t("netClasses", { count: classes.length })}</div>
          <table className="meta">
            <thead>
              <tr>
                <th>{t("colName")}</th>
                <th>{t("colClearance")}</th>
                <th>{t("colTrack")}</th>
                <th>{t("colViaDiameter")}</th>
                <th>{t("colViaDrill")}</th>
                <th>{t("colNets")}</th>
              </tr>
            </thead>
            <tbody>
              {classes.map((nc) => (
                <tr key={nc.name}>
                  <td className="mono">{nc.name}</td>
                  <td className="mono">{fmtMm(nc.clearance)}</td>
                  <td className="mono">{fmtMm(nc.width)}</td>
                  <td className="mono">{fmtMm(nc.viaDiameter)}</td>
                  <td className="mono">{fmtMm(nc.viaDrill)}</td>
                  <td className="mono">{nc.nets.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {meta && Object.keys(meta.textVars).length > 0 && (
        <>
          <div className="section-title">{t("textVariables")}</div>
          <table className="meta">
            <tbody>
              {Object.entries(meta.textVars).map(([k, v]) => (
                <tr key={k}>
                  <td className="mono">{k}</td>
                  <td className="mono">{String(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <tr>
      <td>{k}</td>
      <td className="mono">{v}</td>
    </tr>
  );
}

function fmtMm(n?: number) {
  if (n == null) return "—";
  return `${n} mm`;
}
