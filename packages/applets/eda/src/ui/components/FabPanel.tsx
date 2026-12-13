"use client";

// FabPanel — fabrication / 3D / validation outputs, every engine run CLIENT-SIDE (pure TS) and each artifact
// written to the Drive via the contract's onExport. The fabrication files (Gerber, drill, BOM, pick and place,
// Gerber job, drill map, IPC-2581, ODB++) are the declared Fabricate operation (operations.ts), its form made from
// its declaration; PDF, OBJ, STEP and the output check are one click each.

import { useMemo, useState } from "react";
import type { OpGraph } from "@commandagi/document/graph";
import { OperationPanelBody } from "@commandagi/appkit-ui/operations";
import { projectBoard, type DocumentBoard } from "../../lib/model/board-view";
import { fillZones } from "../../lib/engine/zone-fill";
import { boardStep, exportObj } from "../../lib/export/model3d";
import type { OutputFile } from "../../lib/model/board-operations";
import { edaOperation, type EdaOperationContext } from "../../operations";
import { plotPcbSvg } from "../../lib/export/plot-pcb";
import { validateOutputs } from "../../lib/export/validate";
import { useTranslations } from "../../messages";

interface GenFile {
  name: string;
  content: string;
}
type Model3dKind = "obj" | "step";
type AnyBusy = "pdf" | Model3dKind | "validate";
const FABRICATE = edaOperation("fabricate")!;

interface Props {
  /** The circuit document whose board is fabricated. */
  graph: OpGraph;
  /** Base name without extension, e.g. "board". */
  stem: string;
  /** Write a derived artifact to the Drive. */
  onExport: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<void>;
}

function humanSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default function FabPanel({ graph, stem, onExport }: Props) {
  const t = useTranslations("editors.eda.fabPanel");
  const [busy, setBusy] = useState<AnyBusy | null>(null);
  const [files, setFiles] = useState<GenFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [validation, setValidation] = useState<{
    issues: { severity: string; file: string; message: string }[];
    summary: { gerbers: number; drills: number; errors: number; warnings: number };
  } | null>(null);

  // Fabrication outputs carry realised copper, so every zone is filled first; the document stores no fill.
  const parse = (): DocumentBoard => {
    const board = projectBoard(graph);
    fillZones(board);
    return board;
  };

  // Save every generated file to the Drive, then surface the list.
  const emit = async (out: (GenFile & { contentType?: string })[]) => {
    setFiles(out);
    for (const f of out) await onExport(f.content, f.name, f.contentType);
  };
  // Fabricate reads this board and hands its files here to be written.
  const ctx = useMemo<EdaOperationContext>(
    () => ({
      read: (look) => look(projectBoard(graph)),
      edit: () => {
        throw new Error("fabrication does not change the board");
      },
      stem,
      save: (out: OutputFile[]) => {
        setError(null);
        emit(out).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, stem],
  );

  const runModel3d = async (kind: Model3dKind) => {
    setBusy(kind);
    setError(null);
    try {
      const doc = parse();
      const out: GenFile[] =
        kind === "obj"
          ? [{ name: `${stem}.obj`, content: exportObj(doc) }]
          : [{ name: `${stem}.step`, content: boardStep(doc, { name: stem }).text }];
      await emit(out);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      setFiles([]);
    } finally {
      setBusy(null);
    }
  };

  const runPdf = async () => {
    setBusy("pdf");
    setError(null);
    try {
      const svg = plotPcbSvg(parse());
      const { svgToPdf } = await import("../lib/export/pdf");
      const bytes = await svgToPdf(svg, { title: stem });
      await onExport(bytes, `${stem}.pdf`, "application/pdf");
      setFiles([{ name: `${stem}.pdf`, content: "" }]);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const runValidate = async () => {
    setBusy("validate");
    setError(null);
    setValidation(null);
    try {
      const result = validateOutputs(parse());
      setValidation({ issues: result.issues || [], summary: result.summary });
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="container">
      <div className="section-title">{t("title")}</div>
      <div className="card">
        <div className="muted" style={{ marginBottom: 8 }}>
          {t.rich("source", {
            stem,
            code: (chunks) => <span className="mono">{chunks}</span>,
          })}
        </div>
        <OperationPanelBody op={FABRICATE} ctx={ctx} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
          <button className="btn" disabled={busy !== null} onClick={runPdf}>
            {busy === "pdf" ? t("generating") : t("formats.pdf")}
          </button>
          <button className="btn" disabled={busy !== null} onClick={() => runModel3d("obj")}>
            {busy === "obj" ? t("generating") : t("formats.obj")}
          </button>
          <button className="btn" disabled={busy !== null} onClick={() => runModel3d("step")}>
            {busy === "step" ? t("generating") : t("formats.step")}
          </button>
          <button className="btn" disabled={busy !== null} onClick={runValidate}>
            {busy === "validate" ? t("validating") : t("formats.validate")}
          </button>
        </div>
        {validation && (
          <div style={{ marginTop: 12 }}>
            <div className="muted" style={{ marginBottom: 6 }}>
              {t("validation.label")}{" "}
              {t("validation.gerbersCount", { count: validation.summary.gerbers })},{" "}
              {t("validation.drillsCount", { count: validation.summary.drills })} ·{" "}
              <span style={{ color: validation.summary.errors ? "var(--red)" : "var(--green)" }}>
                {t("validation.errorsCount", { count: validation.summary.errors })}
              </span>
              , {t("validation.warningsCount", { count: validation.summary.warnings })}
            </div>
            {validation.issues.length > 0 && (
              <div style={{ maxHeight: 200, overflowY: "auto", fontSize: 12 }}>
                {validation.issues.map((iss, i) => (
                  <div key={i} style={{ padding: "2px 0" }}>
                    <span
                      style={{
                        color: iss.severity === "error" ? "var(--red)" : "var(--warn, #b8860b)",
                      }}
                    >
                      [{t(`validation.severity.${iss.severity}`)}]
                    </span>{" "}
                    <code className="mono">{iss.file}</code> — {iss.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        {error && (
          <div className="muted" style={{ marginTop: 10, color: "var(--red)" }}>
            {t("error.prefix", { message: error })}
          </div>
        )}
        {files.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="muted" style={{ marginBottom: 6 }}>
              {t("saved.summary", { count: files.length })}
            </div>
            <table className="meta">
              <thead>
                <tr>
                  <th>{t("table.file")}</th>
                  <th>{t("table.size")}</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.name}>
                    <td className="mono">{f.name}</td>
                    <td className="mono">
                      {f.content ? humanSize(new Blob([f.content]).size) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
