import { useState, type ReactNode } from "react";
import type { OpGraph } from "@commandagi/document/graph";
import { RibbonGroup } from "@commandagi/appkit-ui";
import { FileField, InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { ToolOptionsBar, useToolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import { boardParams, readParts } from "../../model/circuit";
import { placeBoardPart } from "../../model/schematic/board-authoring";
import { assignLibraryFootprint, writtenFootprint } from "../../model/schematic/library-authoring";
import { PLACEMENT_TOOLS, type SheetOperationContext } from "../../operations";
import { createSheetEditor } from "../lib/sheet-editor";
import { useTranslations } from "../../messages";
import { useSheetOperations } from "./SheetOperationPanel";

/**
 * The schematic's board placement: the board, and each part put on it by a click. Its operations (a new board, a
 * part's footprint) and its place tool are declared in operations.ts; `ribbon` and `options` go in the tool row,
 * `panels` and `stage` in the pane.
 */
export function useBoardPlacement({
  graph,
  editor,
  canEdit,
  readSibling,
  writeSibling,
  stem,
  shown,
}: {
  graph: OpGraph;
  editor: ReturnType<typeof createSheetEditor>;
  canEdit: boolean;
  readSibling?: (path: string) => Promise<ArrayBuffer | Uint8Array | string | null | undefined>;
  /** Writes a file beside the circuit (a footprint chosen on this computer). */
  writeSibling?: (name: string, data: Blob | Uint8Array | string, mime?: string) => Promise<unknown>;
  /** The circuit's name without `.sch.*` / `.pcb.*`: what its own `.pretty` folder is called. */
  stem: string;
  /** Whether the placement is the view now. */
  shown: boolean;
}): { ribbon: ReactNode; options: ReactNode; panels: ReactNode; stage: ReactNode; side: ReactNode } {
  const t = useTranslations("editors.eda.sheetView");
  const tf = useFullKeys("");
  const libraryText = useTranslations("editors.eda.sheetLibrary");
  const [toolOptions, setToolOption] = useToolOptions(PLACEMENT_TOOLS.place);
  const { part, rotation, side } = toolOptions as { part: string; rotation: number; side: "top" | "bottom" };
  const [error, setError] = useState("");
  const parts = readParts(graph).filter((p) => !p.params.powerSymbol),
    board = boardParams(graph);
  const chosen = parts.find((p) => p.node.id === part);
  const outline = board?.boardArtwork?.graphics.find((g) => g.layer === "Edge.Cuts" && g.kind === "rect");
  const w = outline ? Math.abs(outline.points[1]!.x - outline.points[0]!.x) : 40;
  const h = outline ? Math.abs(outline.points[1]!.y - outline.points[0]!.y) : 30;
  const act = (fn: () => void) => {
    try {
      fn();
      setError("");
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    }
  };
  const context: SheetOperationContext = {
    graph: () => graph,
    edit: (change) => void editor.edit(change),
    part: chosen?.node.id,
    readText: readSibling
      ? async (path) => {
          const raw = await readSibling(path);
          return raw == null ? null : typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        }
      : undefined,
  };
  const partChoices = parts.map((p) => ({
    value: p.node.id,
    label: `${p.params.ref} — ${p.params.value}${p.params.placement ? " ✓" : ""}`,
  }));
  const picks: PickContext = { part: { value: () => chosen?.node.id, options: () => partChoices } };
  const operations = useSheetOperations(
    [...(board ? [] : [{ id: "createBoard" }]), { id: "assignFootprint", pick: picks }, { id: "libraryFootprint", pick: picks }],
    context,
    canEdit,
    shown,
  );
  const ribbon = (
    <RibbonGroup label={tf("editors.eda.operations.groups.board")}>
      {operations.button("createBoard")}
      {operations.button("assignFootprint")}
      {operations.button("libraryFootprint")}
    </RibbonGroup>
  );
  const options = (
    <ToolOptionsBar
      tool={PLACEMENT_TOOLS.place}
      value={toolOptions}
      onChange={setToolOption}
      className="min-w-[36px]"
      choices={{ part: [{ value: "", label: t("choosePart") }, ...partChoices] }}
    />
  );
  const stage = (
    <div className="eda-sheet-stage cagi-stage-inset">
      <svg
        className="eda-board-placement"
        role="application"
        aria-label={t("boardPlacement")}
        viewBox={`-5 -5 ${w + 10} ${h + 10}`}
        onPointerDown={(event) => {
          if (!canEdit || !board || !chosen) return;
          const matrix = event.currentTarget.getScreenCTM();
          if (!matrix) return;
          const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
          act(() =>
            editor.edit((g) =>
              placeBoardPart(g, chosen.node.id, Math.round(p.x * 4) / 4, Math.round(p.y * 4) / 4, rotation, side),
            ),
          );
        }}
      >
        {board && <rect x="0" y="0" width={w} height={h} fill="#184638" stroke="#b9c9b6" strokeWidth=".15" />}
        {parts
          .filter((p) => p.params.placement)
          .map((p) => {
            const at = p.params.placement!;
            return (
              <g
                key={p.node.id}
                transform={`translate(${at.x} ${at.y}) rotate(${at.rot})`}
                opacity={at.side === side ? 1 : 0.35}
              >
                {p.params.pins.map((pin) => {
                  const pad = pin.pad!;
                  return (
                    <rect
                      key={pin.id}
                      x={pad.at.x - pad.size.w / 2}
                      y={pad.at.y - pad.size.h / 2}
                      width={pad.size.w}
                      height={pad.size.h}
                      fill={p.node.id === part ? "#ffdf68" : "#ddd"}
                      stroke="#111"
                      strokeWidth=".1"
                    />
                  );
                })}
                <text x="0" y="-1.8" textAnchor="middle" fill="white" fontSize="1.2">
                  {p.params.ref}
                </text>
              </g>
            );
          })}
      </svg>
    </div>
  );
  // The placement's inspector: SheetView draws it in the right dock, as the sheet's own.
  const inspector = (
      <div className="eda-sheet-side cagi-inspector eda-inspector">
        <InspectorSection title={t("place")} id="place">
        <InspectorEmpty>
          <span title={t("placementHint")}>{t(board ? "placementHintShort" : "createBoardHint")}</span>
        </InspectorEmpty>
        {chosen && (
          <fieldset disabled={!canEdit}>
            <legend className="eda-inspector-name">{chosen.params.ref}</legend>
            <div className="muted" title={t("footprintHint")}>
              {chosen.params.footprint || t("noFootprint")}
            </div>
            {/* A footprint from the person's own computer: the system's file chooser, so it is not an operation's field. */}
            <label>
              {libraryText("footprintFileShort")}
              <FileField
                accept=".kicad_mod"
                label={libraryText("footprintFile")}
                onFile={async (file) => {
                  try {
                    const text = await file.text();
                    if (!writeSibling) {
                      // A circuit that is not code holds the footprint's pads itself: nothing is written beside it.
                      act(() => editor.edit((g) => assignLibraryFootprint(g, chosen.node.id, text)));
                    } else {
                      // Beside the circuit as `<stem>.pretty/<name>.kicad_mod`, so the code names it by ref.
                      const named = writtenFootprint(stem, file.name);
                      const there = await context.readText?.(named.path);
                      if (there != null && there !== text) throw new Error(libraryText("footprintExists", { path: named.path }));
                      if (there == null) await writeSibling(named.path, text, "text/plain");
                      act(() => editor.edit((g) => assignLibraryFootprint(g, chosen.node.id, text, named)));
                    }
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              />
            </label>
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        </InspectorSection>
      </div>
  );
  return { ribbon, options, panels: operations.panels, stage, side: inspector };
}
