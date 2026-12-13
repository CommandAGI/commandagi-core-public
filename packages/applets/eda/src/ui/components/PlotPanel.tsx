"use client";

// PlotPanel — vector SVG plot of the board or of the attached KiCad schematic drawing, generated
// CLIENT-SIDE (pure TS) and saved to the Drive via onExport, with an inline preview. The board's plot is the
// declared Plot operation (operations.ts), its form made from its declaration; the schematic's is one click.

import { useMemo, useState } from "react";
import { useTranslations } from "../../messages";
import type { OpGraph } from "@commandagi/document/graph";
import { OperationPanelBody } from "@commandagi/appkit-ui/operations";
import { projectBoard } from "../../lib/model/board-view";
import { SchDocument } from "../../lib/model/sch-doc";
import { plotSchSvg } from "../../lib/export/plot-sch";
import { edaOperation, type EdaOperationContext } from "../../operations";

const PLOT = edaOperation("plot")!;

type Props = (
  | { kind: "pcb"; /** The circuit document whose board is plotted. */ graph: OpGraph }
  | { kind: "sch"; /** The attached `.kicad_sch` drawing. */ text: string }
) & {
  stem: string;
  onExport: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<void>;
};

export default function PlotPanel(props: Props) {
  const { stem, kind, onExport } = props;
  const t = useTranslations("editors.eda.plotPanel");
  const [svg, setSvg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const graph = props.kind === "pcb" ? props.graph : null;
  // The board's Plot reads this board; its file is shown here and written beside it.
  const ctx = useMemo<EdaOperationContext | null>(
    () =>
      graph && {
        read: (look) => look(projectBoard(graph)),
        edit: () => {
          throw new Error("a plot does not change the board");
        },
        stem,
        save: ([file]) => {
          if (!file) return;
          setSvg(file.content);
          setError(null);
          onExport(file.content, file.name, file.contentType).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
        },
      },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, stem],
  );

  async function plotSchematic(text: string) {
    setLoading(true);
    setError(null);
    try {
      const out = plotSchSvg(SchDocument.parse(text));
      setSvg(out);
      await onExport(out, `${stem}.svg`, "image/svg+xml");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      setSvg(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card">
      <div
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}
      >
        <span className="section-title" style={{ margin: 0 }}>
          {t("title", { kind: kind.toUpperCase() })}
        </span>
        {props.kind === "sch" && (
          <button className="btn" onClick={() => plotSchematic(props.text)} disabled={loading}>
            {loading ? t("plotting") : t("plotButton")}
          </button>
        )}
      </div>
      <div className="muted" style={{ fontSize: "0.8rem", marginTop: 4 }}>
        {t("description")}
      </div>
      {ctx && <OperationPanelBody op={PLOT} ctx={ctx} />}
      {error && (
        <div className="muted" style={{ color: "var(--red)", marginTop: 6 }}>
          {error}
        </div>
      )}
      {svg && (
        <div
          style={{
            marginTop: 8,
            maxHeight: 480,
            overflow: "auto",
            border: "1px solid var(--border)",
            borderRadius: 12,
            background: "#fff",
          }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
    </div>
  );
}
