"use client";

import { SheetAnalysisPanel, type SheetAnalysisReport } from "./SheetAnalysisPanel";
import { SheetPinsPanel, type SheetPinsReport } from "./SheetPinsPanel";
import { PartVerified } from "./PartVerified";
import { setPartVerified, verifiedText } from "../../model/schematic/part-verification";
import type { PinMap } from "../../model/pin-map";
import { useSheetOperations } from "./SheetOperationPanel";
import { removeSheetComponent } from "../../model/schematic/remove-component";
import SheetLibraryPanel from "./SheetLibraryPanel";
import { addCodePart } from "../../model/code-parts";
import { addLibraryPart, readSymbolLibrary } from "../../model/schematic/library-authoring";
import { asText, isAddressRef, symbolFileStem, symbolLibraryName } from "../lib/library-files";
import { libraryName, useLibraryDrop } from "@commandagi/appkit-ui";
import { editorSetting } from "@commandagi/appkit-ui/host";
import { useBoardPlacement } from "./SheetBoardPlacement";
import { useEffect, useMemo, useRef, useState } from "react";
import { peerColor, usePeerSelections } from "@commandagi/appkit-ui/editorPeers";
import { useEdaViewDeixis } from "../deixis";
import { sheetPartOutlines, sheetPeerOutlines } from "../lib/peer-outlines";
import type { CircuitLinked } from "../lib/circuit-linked";
import { sheetChangeOutlines } from "../lib/change-outlines";
import type { CircuitMarks } from "@commandagi/world/design-diff.js";
import { createPortal } from "react-dom";
import { AddIcon } from "@commandagi/ui";
import { IconAction, InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import {
  CircuitBoard,
  Check,
  Component,
  Cpu,
  FileCode2,
  FlipHorizontal2,
  FlipVertical2,
  GitCommitHorizontal,
  Hand,
  Maximize2,
  MousePointer2,
  Redo2,
  RotateCw,
  Save,
  Spline,
  Tag,
  Trash2,
  Undo2,
} from "lucide-react";
import { Ribbon, RibbonButton, RibbonGroup } from "@commandagi/appkit-ui";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { ToolOptionsBar, useToolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import { SHEET_TOOLS, type SheetOperationContext } from "../../operations";
import { sheetSources, type SheetAnalysisResult } from "../../model/schematic/analysis";
import type { OpGraph } from "@commandagi/document/graph";
import type { SchematicGesture, SheetPoint } from "@commandagi/app-draw/schematic";
import { point, View2D } from "@commandagi/2d-core/2d/view";
import {
  addIdealPart,
  IDEAL_PARTS,
  editPartValue,
  moveSheetSymbol,
  type IdealPart,
} from "../../model/schematic/authoring";
import { ercReport } from "../../model/schematic/erc";
import { circuitLogistics } from "../../model/logistics";
import { wireOf } from "@commandagi/document/graph";
import { isPlacementType, placementParams } from "../../model/schematic/sheet";
import { readParts, setPartField } from "../../model/circuit";
import { guardedByAssembly } from "../../model/assembly-rules";
import { assemblyRules, type AssemblyHouseSetting } from "@commandagi/world/assembly-house.js";
import { fieldsOf } from "../../lib/model/kicad-forms";
import { PartIdentity } from "./PartIdentity";
import PartSuppliers, { supplierFields, supplierForms } from "./PartSuppliers";
import type { SheetView as SheetViewModel } from "../lib/sheet-view";
import { createSheetEditor, sheetHit } from "../lib/sheet-editor";
import { useTranslations } from "../../messages";
import { sheetInTheme } from "../../lib/render/sch-theme";
import { useSheetPalette } from "../lib/use-sheet-palette";

import { literals } from "@commandagi/document/graph";
/** What changed, painted: added green, changed (or renamed) teal, moved blue, the colours of the 3D editor's faces. */
const CHANGE_COLORS: Record<string, string> = { added: "#2fa84f", changed: "#14a3a3", renamed: "#14a3a3", rewired: "#3b82f6", moved: "#3b82f6" };
/** The sheet's tools, declared once (operations.ts `SHEET_TOOLS`). */
type Tool = keyof typeof SHEET_TOOLS;
const TOOL_ICONS: Record<Tool, typeof MousePointer2> = {
  select: MousePointer2,
  wire: Spline,
  junction: GitCommitHorizontal,
  symbol: Component,
  netlabel: Tag,
  pan: Hand,
};
export interface SheetViewProps {
  view: SheetViewModel;
  graph: OpGraph;
  editor: ReturnType<typeof createSheetEditor>;
  canEdit: boolean;
  chooseSymbol(symbol: { part: string; unit?: number } | null): void;
  toolbarTarget: HTMLElement | null;
  onReady(api: { save(): Promise<void> }): void;
  /** Reads a file by its path from the circuit's file (a symbol library in the drive). */
  readSibling?: (path: string) => Promise<ArrayBuffer | Uint8Array | string | null | undefined>;
  /** Writes a file beside the circuit (a footprint chosen on this computer goes into `<stem>.pretty/`). */
  writeSibling?: (name: string, data: Blob | Uint8Array | string, mime?: string) => Promise<unknown>;
  /** The document is code: a library chosen on this computer is written beside it, so the file can name it. */
  code?: boolean;
  /** The circuit's name without `.sch.*` / `.pcb.*`: what its own `.pretty` folder is called. */
  stem: string;
  /** What changed since the file's last commit, painted while the Changes tab shows (`ChangesPanel.tsx`). */
  changes?: CircuitMarks | null;
  /**
   * The right dock's slot (hosted in the shell): the sheet's inspector is drawn there, as the board's is. `null`: the
   * slot is not mounted (the dock is shut), so the inspector waits for it; absent: not hosted, drawn beside the sheet.
   */
  rightTarget?: HTMLElement | null;
  /** The ref this circuit holds for a file at an address (EditorSurfaceProps.refTo). */
  refTo?: (address: string) => string;
  /** Set to this sheet's insert while it is the focused view: the library tab's Enter and double click. */
  libraryInsert?: { current: ((address: string) => void) | null };
  /** The tab's linked selection (docs/regions.md § linked selection): the part picked or pointed at, and the parts it names. */
  linked?: CircuitLinked;
}

/** The inspector into the dock's slot when hosted, beside the sheet when not (PcbEditor `portal`). */
const portal = (target: HTMLElement | null | undefined, node: React.ReactNode) =>
  target ? createPortal(node, target) : target === undefined ? node : null;

/** The rules settings.json `eda.assemblyHouse` states, merged over the levels; none when it is unset or does not fit. */
function assemblyRulesOfSettings() {
  try {
    return assemblyRules(editorSetting<AssemblyHouseSetting | null>("eda.assemblyHouse", null));
  } catch {
    return null;
  }
}

export default function SheetView({
  view,
  graph,
  editor,
  canEdit,
  chooseSymbol,
  toolbarTarget,
  onReady,
  readSibling,
  writeSibling,
  code = false,
  stem,
  changes = null,
  rightTarget,
  refTo,
  libraryInsert,
  linked,
}: SheetViewProps) {
  const t = useTranslations("editors.eda.sheetView");
  const tf = useFullKeys("");
  const libraryText = useTranslations("editors.eda.sheetLibrary");
  const canvas = useRef<HTMLDivElement>(null);
  const artwork = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(() => View2D.of(1, 1));
  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelected] = useState<string | null>(null);
  const [codePath, setCodePath] = useState("");
  const [codeError, setCodeError] = useState("");
  const [wireStart, setWireStart] = useState<SheetPoint | null>(null);
  const [pointer, setPointer] = useState<SheetPoint | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The tools' options (operations.ts SHEET_TOOLS): the part, its unit and the net label's name are this sheet's.
  const toolState = {
    select: useToolOptions(SHEET_TOOLS.select),
    wire: useToolOptions(SHEET_TOOLS.wire),
    junction: useToolOptions(SHEET_TOOLS.junction),
    symbol: useToolOptions(SHEET_TOOLS.symbol),
    netlabel: useToolOptions(SHEET_TOOLS.netlabel),
    pan: useToolOptions(SHEET_TOOLS.pan),
  } as Record<Tool, [Record<string, any>, (option: string, value: unknown) => void]>;
  const [symbolOptions, setSymbolOption] = toolState.symbol;
  const part: string = symbolOptions.part;
  const unit: number = symbolOptions.unit;
  /** Choose the part the symbol tool places, from its first unit. */
  const setPart = (id: string) => {
    setSymbolOption("part", id);
    setSymbolOption("unit", 1);
  };
  const netName: string = toolState.netlabel[0].name;
  const [placingBoard, setPlacingBoard] = useState(false);
  const [catalog, setCatalog] = useState<IdealPart>("R");
  const [value, setValue] = useState("");
  const [report, setReport] = useState<{ graph: OpGraph; text: string } | null>(null);
  const [analysis, setAnalysis] = useState<SheetAnalysisReport | null>(null);
  const [pins, setPins] = useState<SheetPinsReport | null>(null);
  const drag = useRef<{ id: string; at: SheetPoint; clientX: number; clientY: number } | null>(
    null,
  );
  const pan = useRef<{ id: number; x: number; y: number } | null>(null);
  const boundsRef = useRef(view.scene.bounds);
  boundsRef.current = view.scene.bounds;
  const palette = useSheetPalette();
  const state = editor.state();
  const parts = readParts(graph).filter((p) => p.params.pins.some((pin) => pin.sym));
  const selectedNode = selected ? graph.nodes[selected] : undefined;
  const selectedPartId =
    selectedNode && isPlacementType(selectedNode.type)
      ? wireOf(selectedNode, "part")?.node
      : selected;
  const selectedPart = parts.find((p) => p.node.id === selectedPartId);
  // A part picked here is said on the tab's linked selection, from the first pick on: opening the sheet clears nothing.
  const pickedRef = selectedPart?.params.ref ?? null;
  const saidRef = useRef(pickedRef);
  useEffect(() => {
    if (saidRef.current === pickedRef) return;
    saidRef.current = pickedRef;
    linked?.pick(pickedRef);
  }, [pickedRef, linked]);
  /** The reference of the part under a sheet point, or null. */
  const refAt = (p: SheetPoint) => {
    const id = sheetHit(view.scene, p);
    const node = id ? graph.nodes[id] : undefined;
    const partId = node && isPlacementType(node.type) ? wireOf(node, "part")?.node : id;
    return parts.find((q) => q.node.id === partId)?.params.ref ?? null;
  };
  useEffect(() => {
    setValue(selectedPart?.params.value ?? "");
  }, [selectedPart?.node.id, selectedPart?.params.value]);
  const attempt = (fn: () => void) => {
    try {
      fn();
      setMessage(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  // The circuit's checks run after each edit (docs/formats.md § design checks): its <check> severity and <accept>s
  // applied, an accepted finding listed with the accept. No button.
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const erc = ercReport(graph);
        // The logistics checks the circuit declares, and its roll-up (docs/formats.md § logistics).
        const logistics = circuitLogistics(graph);
        const rollup = logistics.checks.length
          ? [
              ...logistics.logistics.quantities.map((q) => t("logisticsCost", { quantity: q.quantity, total: q.currency ? `${q.total} ${q.currency}` : Object.entries(q.byCurrency ?? {}).map(([c, v]) => `${v} ${c}`).join(" + "), unpriced: q.unpriced.length })),
              logistics.logistics.criticalPath.leadTimeDays === null ? t("logisticsLeadUnknown") : t("logisticsLead", { days: logistics.logistics.criticalPath.leadTimeDays, line: logistics.logistics.criticalPath.line ?? "" }),
            ]
          : [];
        const lines = [
          ...erc.violations.map((c) => (c.suppressedBy ? t("accepted", { id: c.suppressedBy, message: c.message }) : `${c.severity}: ${c.message}`)),
          ...erc.skipped.map((s) => t("skipped", { id: s.id, reason: s.reason })),
          ...erc.accepts.filter((a) => a.status === "refused").map((a) => t("refused", { id: a.id, reason: a.reason ?? "" })),
          ...logistics.findings.map((f) => (f.suppressedBy ? t("accepted", { id: f.suppressedBy, message: f.message }) : `${f.severity}: ${f.message}`)),
          ...rollup,
        ];
        const clean = erc.errors + erc.warnings + logistics.errors + logistics.warnings === 0 && !erc.skipped.length;
        setReport({ graph, text: clean ? [t("ercPass"), ...lines].join("\n") : lines.join("\n") });
      } catch (error) {
        setReport({ graph, text: error instanceof Error ? error.message : String(error) });
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [graph]);
  const chosen = parts.find((p) => p.node.id === part);
  useEffect(() => {
    chooseSymbol(chosen ? { part: chosen.node.id, unit } : null);
  }, [chosen?.node.id, unit, chooseSymbol]);
  useEffect(() => {
    onReady(editor);
  }, [editor, onReady]);
  useEffect(() => {
    if (!canEdit) {
      setWireStart(null);
      setTool("select");
    }
  }, [canEdit]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let fitted = false;
    const observer = new ResizeObserver(() => {
      const { width, height } = element.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      const first = !fitted;
      setViewport((old) => {
        const next = new View2D({ ...old.state, width, height });
        return first ? next.fit(boundsRef.current, 24) : next;
      });
      fitted = true;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      setViewport((v) =>
        v.zoomAt(
          point("client", event.clientX - rect.left, event.clientY - rect.top),
          Math.exp(-event.deltaY * 0.001),
        ),
      );
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  const visible = viewport.visibleDocumentRect();
  const viewBox = `${visible.x} ${visible.y} ${visible.width} ${visible.height}`;
  // React can replace the SVG on any render. Keep the camera in the rendered markup so drawing
  // and hit testing cannot diverge after a selection or property-panel update.
  const visibleSvg = sheetInTheme(
    view.svg.replace(/viewBox="[^"]*"/, `viewBox="${viewBox}"`),
    palette,
  );
  const at = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.current!.getBoundingClientRect();
    return viewport.toDocument(
      point("client", event.clientX - rect.left, event.clientY - rect.top),
    );
  };
  const outcome = (result: SchematicGesture) => {
    if (result.kind === "refused") setMessage(result.detail);
    else {
      setMessage(null);
      setSelected(result.node);
    }
  };
  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await editor.save();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  const remove = () => {
    if (selected) {
      outcome(editor.host.remove(selected));
      setSelected(null);
    }
  };
  const choose = (id: Tool) => {
    setTool(id);
    setWireStart(null);
    setMessage(null);
  };
  const fit = () => setViewport(viewport.fit(view.scene.bounds, 24));
  // DEIXIS: what is under a tap, by the same hit test a click selects with (else the selection), named by its graph
  // id and its reference. Another person's view finds it by them (../lib/peer-outlines.ts).
  useEdaViewDeixis("sheet", (region) => {
    const p = region.clientPoint, rect = canvas.current?.getBoundingClientRect();
    const hit =
      p && rect && p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom
        ? sheetHit(view.scene, viewport.toDocument(point("client", p.x - rect.left, p.y - rect.top)))
        : null;
    const id = hit ?? selected;
    const node = id ? graph.nodes[id] : undefined;
    if (!id || !node) return [];
    const partId = isPlacementType(node.type) ? wireOf(node, "part")?.node : id;
    const ref = parts.find((q) => q.node.id === partId)?.params.ref;
    return [{ node: id, label: ref ?? id, kind: isPlacementType(node.type) ? "symbol" : node.type }];
  });
  // The others' selections in this circuit, outlined in their colours over the sheet.
  const peers = usePeerSelections();
  const peerBoxes = useMemo(() => sheetPeerOutlines(peers, view.scene, graph), [peers, view.scene, graph]);
  // The parts the tab's linked selection names (a line chosen in the BOM tab, a part picked here or on the board).
  const linkedBoxes = useMemo(
    () => [
      ...sheetPartOutlines(linked?.picked ?? [], view.scene, graph).map((o) => ({ ...o, how: "picked" })),
      ...sheetPartOutlines([...(linked?.pointed ?? [])].filter((r) => !linked?.picked.has(r)), view.scene, graph).map((o) => ({ ...o, how: "pointed" })),
    ],
    [linked?.picked, linked?.pointed, view.scene, graph],
  );
  const changeBoxes = useMemo(() => (changes ? sheetChangeOutlines(changes, view, graph) : []), [changes, view, graph]);
  // What the sheet's operations run on (operations.ts SHEET_OPERATIONS): this circuit, each edit one step of its history.
  const sources = sheetSources(graph);
  // The assembly house's rules (settings.json `eda.assemblyHouse`): the picker refuses a part outside them.
  const assembly = assemblyRulesOfSettings();
  const operationContext: SheetOperationContext = {
    graph: () => graph,
    edit: (change) => void editor.edit(change),
    source: sources.find((s) => s.node.id === selectedPartId)?.node.id,
    assembly,
  };
  const operationPicks: PickContext = {
    source: {
      value: () => operationContext.source ?? sources[0]?.node.id,
      options: () => sources.map((s) => ({ value: s.node.id, label: s.params.ref })),
    },
  };
  const partPicks: PickContext = {
    part: {
      value: () => selectedPartId ?? parts[0]?.node.id,
      options: () => parts.map((p) => ({ value: p.node.id, label: p.params.ref })),
    },
  };
  const sheetOperations = useSheetOperations(
    [
      { id: "pins", pick: partPicks, onResult: (result) => setPins({ graph, result: result as unknown as PinMap }) },
      { id: "analyze", onResult: (result) => setAnalysis({ graph, result: result as unknown as SheetAnalysisResult }) },
      { id: "excitation", pick: operationPicks },
    ],
    operationContext,
    canEdit,
    !placingBoard,
  );
  const placement = useBoardPlacement({ graph, editor, canEdit, readSibling, writeSibling, stem, shown: placingBoard });
  const addGlyph = (Glyph: typeof Cpu) => <AddIcon glyph={({ size }) => <Glyph size={size} strokeWidth={1.75} />} size={16} />;
  /**
   * A file dropped from the library (docs/regions.md § the library), named by its ref: a symbol library adds the part
   * (`<part symbol="Lib:Name" library="ref">`) and places its first unit at `client` (the view's centre when absent); a
   * sheet in code is a code part.
   */
  const placeFromLibrary = async (address: string, client?: { clientX: number; clientY: number }) => {
    if (!canEdit) return;
    const ref = refTo ? refTo(address) : address;
    const name = libraryName(address);
    try {
      if (/\.kicad_sym$/i.test(name)) {
        const raw = await readSibling?.(ref);
        if (raw == null) throw new Error(libraryText("notFound", { path: ref }));
        const symbols = readSymbolLibrary(asText(raw));
        const definition = symbols.get(symbolFileStem(address)) ?? symbols.values().next().value;
        if (!definition) throw new Error(t("libraryNoSymbol", { name }));
        let id = "";
        editor.edit((g) => {
          const added = addLibraryPart(g, definition, symbolLibraryName(address), 1, ref);
          id = added.part;
          return added.graph;
        });
        setPart(id);
        setTool("symbol");
        setWireStart(null);
        chooseSymbol({ part: id, unit: 1 });
        const rect = canvas.current!.getBoundingClientRect();
        outcome(editor.host.placeSymbol(at(client ?? { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 })));
      } else if (/\.sch\.(tsx|jsx|py|rs)$/i.test(name)) {
        // A code part is run from a path beside the circuit; a sheet on another drive is not one.
        if (isAddressRef(ref)) throw new Error(t("libraryCodeElsewhere", { ref }));
        editor.edit((g) => addCodePart(g, ref).graph);
        setMessage(null);
      } else throw new Error(t("libraryNotTaken", { name }));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };
  const libraryDrop = useLibraryDrop((address, client) => void placeFromLibrary(address, client), canEdit);
  if (libraryInsert) libraryInsert.current = (address) => void placeFromLibrary(address);
  const addCode = () => {
    const source = codePath.trim();
    if (!source || !canEdit) return;
    try {
      editor.edit((g) => addCodePart(g, source).graph);
      setCodePath("");
      setCodeError("");
    } catch (e) {
      setCodeError(e instanceof Error ? e.message : String(e));
    }
  };
  // The selected part's actions, in its section's head (docs/regions.md § property rows).
  const partActions = () => (
<>
              {selectedNode && isPlacementType(selectedNode.type) && (
                <>
                  <IconAction
                    label={t("rotate")}
                    disabled={!canEdit}
                    onClick={() =>
                      attempt(() =>
                        editor.edit((g) => {
                          const p = placementParams(g.nodes[selected!]!);
                          return moveSheetSymbol(g, selected!, p.at, (p.rot + 90) % 360);
                        }),
                      )
                    }
                  >
                    <RotateCw size={14} />
                  </IconAction>
                  <IconAction
                    label={t("mirrorX")}
                    disabled={!canEdit}
                    onClick={() =>
                      attempt(() =>
                        editor.edit((g) => {
                          const p = placementParams(g.nodes[selected!]!);
                          return moveSheetSymbol(g, selected!, p.at, p.rot, p.mirror === "x" ? "" : "x");
                        }),
                      )
                    }
                  >
                    <FlipHorizontal2 size={14} />
                  </IconAction>
                  <IconAction
                    label={t("mirrorY")}
                    disabled={!canEdit}
                    onClick={() =>
                      attempt(() =>
                        editor.edit((g) => {
                          const p = placementParams(g.nodes[selected!]!);
                          return moveSheetSymbol(g, selected!, p.at, p.rot, p.mirror === "y" ? "" : "y");
                        }),
                      )
                    }
                  >
                    <FlipVertical2 size={14} />
                  </IconAction>
                </>
              )}
              <IconAction
                label={libraryText("deleteComponent")}
                disabled={!canEdit}
                tone="danger"
                onClick={() =>
                  attempt(() => {
                    editor.edit((g) => removeSheetComponent(g, selectedPart!.node.id));
                    setSelected(null);
                  })
                }
              >
                <Trash2 size={14} />
              </IconAction>
            </>
  );
  const toolbar = (
    <Ribbon tone="dense" overflow="menu">
      <RibbonGroup label={t("groups.board")}>
        <RibbonButton
          icon={<CircuitBoard size={16} />}
          label={t(placingBoard ? "backToSheet" : "boardPlacement")}
          active={placingBoard}
          onClick={() => setPlacingBoard(!placingBoard)}
        />
      </RibbonGroup>
      {placingBoard && placement.ribbon}
      {!placingBoard && (
        <RibbonGroup label={tf("editors.eda.operations.groups.simulation")}>
          {sheetOperations.button("analyze")}
          {sheetOperations.button("excitation")}
        </RibbonGroup>
      )}
      {!placingBoard && (
        <RibbonGroup label={tf("editors.eda.operations.groups.checks")}>{sheetOperations.button("pins")}</RibbonGroup>
      )}
      {!placingBoard && (
        <RibbonGroup label={t("groups.tools")}>
          {(Object.keys(SHEET_TOOLS) as Tool[]).map((id) => {
            const Icon = TOOL_ICONS[id];
            return (
              <RibbonButton
                key={id}
                icon={<Icon size={16} />}
                label={tf(SHEET_TOOLS[id].label)}
                shortcut={SHEET_TOOLS[id].shortcut}
                active={tool === id}
                disabled={!canEdit && id !== "select" && id !== "pan"}
                onClick={() => choose(id)}
              />
            );
          })}
        </RibbonGroup>
      )}
      <RibbonGroup label={t("groups.edit")}>
        <RibbonButton icon={<Maximize2 size={16} />} label={t("fit")} shortcut="Home" onClick={fit} />
        <RibbonButton
          icon={<Undo2 size={16} />}
          label={t("undo")}
          shortcut="Ctrl+Z"
          disabled={!state.canUndo}
          onClick={() => {
            editor.undo();
            setSelected(null);
          }}
        />
        <RibbonButton
          icon={<Redo2 size={16} />}
          label={t("redo")}
          shortcut="Ctrl+Shift+Z"
          disabled={!state.canRedo}
          onClick={() => {
            editor.redo();
            setSelected(null);
          }}
        />
        <RibbonButton
          icon={<Trash2 size={16} />}
          label={t("remove")}
          shortcut="Del"
          disabled={!canEdit || !selected}
          onClick={remove}
        />
        <RibbonButton
          icon={<Save size={16} />}
          label={t(saving ? "saving" : "save")}
          hint={t(state.dirty ? "unsaved" : "saved")}
          shortcut="Ctrl+S"
          disabled={!canEdit || saving}
          onClick={save}
        />
      </RibbonGroup>
    </Ribbon>
  );
  // The active tool's options: its declaration's options bar, the line of the tool row under the ribbon. Each option
  // applies to the next click on the sheet. The line is there for every tool (empty for one with no options), so the
  // sheet under the tool row does not move when the tool changes.
  const [toolOptions, setToolOption] = toolState[tool];
  const options = (
    <ToolOptionsBar
      tool={SHEET_TOOLS[tool]}
      value={toolOptions}
      onChange={setToolOption}
      className="min-w-[36px]"
      choices={{
        part: [
          { value: "", label: t("choosePart") },
          ...parts.map((p) => ({ value: p.node.id, label: `${p.params.ref} — ${p.params.value}` })),
        ],
      }}
    />
  );
  if (placingBoard)
    return (
      <>
        {/* The panels come before the tool row: the view's own copy of each is the one that draws it. */}
        {placement.panels}
        {toolbarTarget ? createPortal(toolbar, toolbarTarget) : toolbar}
        {toolbarTarget ? createPortal(placement.options, toolbarTarget) : placement.options}
        {placement.stage}
        {portal(rightTarget, placement.side)}
      </>
    );
  return (
    <div className="eda-sheet-stage cagi-stage-inset">
      {sheetOperations.panels}
      {toolbarTarget && createPortal(toolbar, toolbarTarget)}
      {toolbarTarget && createPortal(options, toolbarTarget)}
      <div
        className="eda-sheet-canvas"
        style={{ background: palette.background }}
        ref={canvas}
        role="application"
        tabIndex={0}
        aria-label={t("aria", { nets: view.nets.length })}
        onDragOver={libraryDrop.onDragOver}
        onDrop={libraryDrop.onDrop}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setWireStart(null);
            setSelected(null);
            setTool("select");
          }
          if (event.key === "Home") fit();
          if (canEdit && !event.ctrlKey && !event.metaKey && !event.altKey) {
            const key = (Object.keys(SHEET_TOOLS) as Tool[]).find((id) => SHEET_TOOLS[id].shortcut?.length === 1 && SHEET_TOOLS[id].shortcut!.toLowerCase() === event.key);
            if (key) choose(key);
          }
          if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            remove();
          }
          if (event.ctrlKey || event.metaKey) {
            if (event.key.toLowerCase() === "s") {
              event.preventDefault();
              event.stopPropagation();
              void save();
            }
            if (event.key.toLowerCase() === "z") {
              event.preventDefault();
              event.stopPropagation();
              event.shiftKey ? editor.redo() : editor.undo();
            }
          }
        }}
        onPointerDown={(event) => {
          event.currentTarget.focus();
          if (event.button === 1 || (event.button === 0 && tool === "pan")) {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
            return;
          }
          if (event.button !== 0) return;
          const p = at(event);
          if (tool === "select") {
            const id = sheetHit(view.scene, p);
            setSelected(id);
            if (canEdit && id && isPlacementType(graph.nodes[id]?.type ?? "")) {
              drag.current = { id, at: p, clientX: event.clientX, clientY: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
            }
            return;
          }
          if (!canEdit) return;
          if (tool === "wire") {
            if (!wireStart) {
              setWireStart(p);
              setPointer(p);
            } else {
              outcome(editor.host.connect(wireStart, p));
              setWireStart(null);
            }
          } else if (tool === "junction") outcome(editor.host.placeVertex(p));
          else if (tool === "symbol") {
            // The part and unit as the bar holds them now (a unit typed and not yet committed is committed first).
            chooseSymbol(chosen ? { part: chosen.node.id, unit } : null);
            outcome(editor.host.placeSymbol(p));
          }
          else if (tool === "netlabel") outcome(editor.host.nameNet(p, netName));
        }}
        onPointerMove={(event) => {
          const dragging = pan.current;
          if (dragging?.id === event.pointerId) {
            setViewport((v) => v.panBy(event.clientX - dragging.x, event.clientY - dragging.y));
            pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          } else if (wireStart) setPointer(at(event));
          else if (tool === "select" && !drag.current) linked?.point(refAt(at(event)));
        }}
        onPointerLeave={() => linked?.point(null)}
        onPointerUp={(event) => {
          const moved = drag.current;
          drag.current = null;
          if (
            moved &&
            Math.hypot(event.clientX - moved.clientX, event.clientY - moved.clientY) > 3
          ) {
            const end = at(event),
              start = placementParams(graph.nodes[moved.id]!).at;
            attempt(() =>
              editor.edit((g) =>
                moveSheetSymbol(g, moved.id, {
                  x: start.x + end.x - moved.at.x,
                  y: start.y + end.y - moved.at.y,
                }),
              ),
            );
          }
          pan.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
          pan.current = null;
          setWireStart(null);
        }}
      >
        <div
          ref={artwork}
          className="eda-sheet-artwork"
          dangerouslySetInnerHTML={{ __html: visibleSvg }}
        />
        {changeBoxes.length > 0 && (
          <svg className="eda-sheet-overlay eda-sheet-changes" viewBox={viewBox} aria-hidden="true">
            {changeBoxes.map((o) => (
              <rect
                key={`${o.kind} ${o.node}`}
                data-change={o.change}
                data-change-kind={o.kind}
                data-change-name={o.name}
                x={o.rect.x - 0.8}
                y={o.rect.y - 0.8}
                width={o.rect.width + 1.6}
                height={o.rect.height + 1.6}
                rx={0.5}
                fill="none"
                stroke={CHANGE_COLORS[o.change] ?? CHANGE_COLORS.changed}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
        )}
        {linkedBoxes.length > 0 && (
          <svg
            className="eda-sheet-overlay eda-sheet-linked"
            viewBox={viewBox}
            aria-hidden="true"
            data-linked-parts={linkedBoxes.map((o) => `${o.ref}:${o.how}`).join(" ")}
          >
            {linkedBoxes.map((o) => (
              <rect
                key={`${o.how} ${o.node}`}
                data-linked={o.how}
                x={o.rect.x - 0.8}
                y={o.rect.y - 0.8}
                width={o.rect.width + 1.6}
                height={o.rect.height + 1.6}
                rx={0.5}
                fill={o.how === "picked" ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "none"}
                stroke="var(--accent)"
                strokeWidth={o.how === "picked" ? 2.5 : 1.2}
                strokeDasharray={o.how === "picked" ? undefined : "3 2"}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
        )}
        {peerBoxes.length > 0 && (
          <svg className="eda-sheet-overlay eda-sheet-peers" viewBox={viewBox} aria-hidden="true">
            {peerBoxes.map((o) => (
              <rect
                key={`${o.user}\n${o.node}`}
                data-peer-user={o.user}
                data-peer-node={o.node}
                x={o.rect.x - 0.6}
                y={o.rect.y - 0.6}
                width={o.rect.width + 1.2}
                height={o.rect.height + 1.2}
                rx={0.5}
                fill={peerColor(o.hue, 0.08)}
                stroke={peerColor(o.hue)}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              >
                <title>{o.name}</title>
              </rect>
            ))}
          </svg>
        )}
        {wireStart && pointer && (
          <svg className="eda-sheet-overlay" viewBox={viewBox} aria-hidden="true">
            <line
              x1={wireStart.x}
              y1={wireStart.y}
              x2={pointer.x}
              y2={pointer.y}
              stroke={palette.wire}
              strokeWidth="0.2"
              strokeDasharray="0.8 0.4"
            />
          </svg>
        )}
      </div>
      {!toolbarTarget && toolbar}
      {!toolbarTarget && options}
      {portal(rightTarget, <div className="eda-sheet-side cagi-inspector eda-inspector">
        {!canEdit && <InspectorEmpty>{t("readOnly")}</InspectorEmpty>}
        <InspectorSection title={t("parts")} id="parts">
        <label>
            {t("component")}
            <span className="eda-value-act">
            <select
              aria-label={t("component")}
              title={t("idealHint")}
              value={catalog}
              onChange={(e) => setCatalog(e.target.value as IdealPart)}
            >
              {IDEAL_PARTS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`ideal.${kind}`)}
                </option>
              ))}
            </select>
          <IconAction
            label={t("addComponent")}
            disabled={!canEdit}
            onClick={() =>
              attempt(() => {
                let id = "";
                editor.edit((g) => {
                  const added = addIdealPart(g, catalog);
                  id = added.part;
                  return added.graph;
                });
                setPart(id);
                setTool("symbol");
                setWireStart(null);
              })
            }
          >
            {addGlyph(Cpu)}
          </IconAction>
          </span>
        </label>
        <SheetLibraryPanel
          editor={editor}
          canEdit={canEdit}
          readSibling={readSibling}
          writeSibling={writeSibling}
          code={code}
          onChoose={(id) => {
            setPart(id);
            setTool("symbol");
            setWireStart(null);
          }}
        />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            addCode();
          }}
        >
          <label title={t("codePartTitle")}>
            {t("codePartShort")}
            <span className="eda-value-act">
            <input
              type="text"
              aria-label={t("codePart")}
              placeholder="blinker.circuit.ts"
              value={codePath}
              disabled={!canEdit}
              onChange={(event) => setCodePath(event.target.value)}
            />
          <IconAction label={t("addCodePart")} disabled={!canEdit || !codePath.trim()} onClick={addCode}>
            {addGlyph(FileCode2)}
          </IconAction>
            </span>
          </label>
        </form>
        {codeError && <p role="alert">{codeError}</p>}
        {tool === "wire" && <div className="muted">{t(wireStart ? "wireEnd" : "wireStart")}</div>}

        {selected && graph.nodes[selected] && !selectedPart && (
          <div className="muted">{t("selected", { node: selected })}</div>
        )}
        </InspectorSection>
        {selectedPart && (
          <InspectorSection title={selectedPart.params.ref} id="part" actions={partActions()}>
          <fieldset disabled={!canEdit}>
            <legend className="sr-only">{selectedPart.params.ref}</legend>
              <label>
                {t("value")}
                <span className="eda-value-act">
                <input
                  aria-label={t("value")}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !selectedPart.params.powerSymbol)
                      attempt(() =>
                        editor.edit((g) => editPartValue(g, selectedPart.node.id, value)),
                      );
                  }}
                  disabled={selectedPart.params.powerSymbol}
                />
              <IconAction
                label={t("applyValue")}
                disabled={selectedPart.params.powerSymbol}
                onClick={() =>
                  attempt(() => editor.edit((g) => editPartValue(g, selectedPart.node.id, value)))
                }
              >
                <Check size={14} />
              </IconAction>
                </span>
              </label>
            {!selectedPart.params.powerSymbol && (
              <PartVerified
                values={{
                  pinoutVerified: verifiedText(graph, selectedPart.params.ref, "pinoutVerified"),
                  footprintVerified: verifiedText(graph, selectedPart.params.ref, "footprintVerified"),
                }}
                onSet={(field, text) => attempt(() => editor.edit((g) => setPartVerified(g, selectedPart.params.ref, field, text)))}
              />
            )}
            {/* The part's BOM identity and free attributes: one field set, written as that one attribute of its element. */}
            {!selectedPart.params.powerSymbol && (
              <PartIdentity
                part={selectedPart.params.ref}
                fields={fieldsOf(selectedPart.params.foreign)}
                onRefuse={setMessage}
                onSet={(name, text) =>
                  attempt(() => {
                    const ref = selectedPart.params.ref;
                    const value = text.trim();
                    if (value === (fieldsOf(selectedPart.params.foreign).get(name) ?? "")) return;
                    editor.edit((g) => guardedByAssembly(g, assembly, ref, (h) => setPartField(h, ref, name, value)));
                  })
                }
              />
            )}
            {/* The part's suppliers, as its KiCad fields hold them (`<name> Part`, `<name> Terms`): one edit of the
                sheet, written into the circuit's code (docs/formats.md § logistics). A power symbol is not bought. */}
            {!selectedPart.params.powerSymbol && (
              <PartSuppliers
                fields={[...fieldsOf(selectedPart.params.foreign)].map(([name, value]) => ({ name, value }))}
                onOffers={(offers, alternates, need) =>
                  attempt(() => {
                    const ref = selectedPart.params.ref;
                    const now = fieldsOf(selectedPart.params.foreign);
                    const was = supplierFields([...now.keys()].map((name) => ({ name })));
                    const next = supplierForms(offers, alternates, need);
                    const same = was.length === next.length && next.every(([name, value]) => now.get(name) === value);
                    if (same) return;
                    editor.edit((g) =>
                      guardedByAssembly(g, assembly, ref, (h) => {
                        let out = h;
                        for (const name of was) out = setPartField(out, ref, name, "");
                        for (const [name, value] of next) out = setPartField(out, ref, name, value);
                        return out;
                      }),
                    );
                  })
                }
              />
            )}
          </fieldset>
          </InspectorSection>
        )}

        <InspectorSection title={t("check")} id="check">
        {report && report.graph === graph && (
          <pre role="status" className="eda-sheet-report">
            {report.text}
          </pre>
        )}
        {message && (
          <p role="alert" className="eda-sheet-problems is-bad">
            {message}
          </p>
        )}
        </InspectorSection>
        <SheetAnalysisPanel graph={graph} report={analysis} />
        <SheetPinsPanel graph={graph} report={pins} />
        <InspectorSection title={t("nets", { count: view.nets.length })} id="nets">
        {view.placeholderParts.length > 0 && <div className="muted">{t("placeholder")}</div>}
        <ul className="eda-sheet-nets">
          {view.nets.map((net) => (
            <li key={net.name}>
              <span className="eda-sheet-net-name">{net.name}</span>
              <span className="eda-sheet-net-pins">
                {net.pins.map((pin) => `${pin.ref}.${pin.number}`).join(" ")}
              </span>
            </li>
          ))}
        </ul>
        {/* THE TWO THINGS THE PICTURE CANNOT SHOW. A dangling end is drawn as NOTHING — a line to a
            guessed coordinate is the "looks connected" picture this mode exists to make impossible —
            and an off-grid pin binds perfectly here and cannot be wired on the pitch anywhere else. */}
        {view.dangling.length > 0 && (
          <ul className="eda-sheet-problems" aria-live="polite">
            {view.dangling.map((end) => (
              <li key={end.node} className="is-bad">
                {t("dangling", { node: end.node })} {end.reason}
              </li>
            ))}
          </ul>
        )}
        {view.offGrid.length > 0 && (
          <ul className="eda-sheet-problems" aria-live="polite">
            {view.offGrid.map((detail) => (
              <li key={detail} className="is-warn">
                {detail}
              </li>
            ))}
          </ul>
        )}
        </InspectorSection>
      </div>)}
    </div>
  );
}
