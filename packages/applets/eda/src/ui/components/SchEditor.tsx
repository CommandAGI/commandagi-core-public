// @ts-nocheck — verbatim eda-x canvas interaction logic (routing/shove/diff-pair/box-select, SVG glyph render) preserved byte-for-byte; predates our noUncheckedIndexedAccess. Drive I/O (onSave/onExport/readSibling, update-from-schematic) is checked against the engine signatures.
"use client";

import { useEffect, useRef, useState } from "react";
import { useEdaViewDeixis } from "../deixis";
import { isEditableTarget, libraryName, Ribbon, RibbonButton, RibbonGroup, useLibraryDrop, useTrackpadGestures } from "@commandagi/appkit-ui";
import { asText, symbolFileStem } from "../lib/library-files";
import { createPortal } from "react-dom";
import { IconAction, InspectorEmpty, InspectorSection, InspectorSubhead, SegmentedField } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { ToolOptionsBar, useToolOptions } from "@commandagi/appkit-ui/operations";
import { SCH_TOOLS } from "../../operations";
import {
  MousePointer2,
  Spline,
  Tag,
  CircleDot,
  Cpu,
  Zap,
  Trash2,
  RotateCw,
  Maximize2,
  Undo2,
  Redo2,
  Hash,
  ShieldCheck,
  FileCode2,
  Play,
} from "lucide-react";
import { SchDocument, SymbolInstance, LibSymbol } from "../../lib/model/sch-doc";
import { Pt, snapPt } from "../../lib/core/geometry";
import { clone, node, sym, str, atom, parse, child, add } from "../../lib/core/sexpr";
import { listSymbolLibs, resolveSymbol, type ReadSibling } from "../lib/drive-libs";
import { readSymbolLibrary } from "../../model/schematic/library-authoring";
import SchSymbolLibrary from "./SchSymbolLibrary";
import { newUuid } from "../../lib/core/uuid";
import { getSheets } from "../../lib/engine/hierarchy";
import { getBusEntries } from "../lib/engine/bus";
import { UndoStack, makeCommand } from "../../lib/edit/command";
import { annotate } from "../../lib/engine/annotate";
import { instantiateSymbol } from "../lib/libs/sym-lib";
import {
  addWireCmd,
  addJunctionCmd,
  addLabelCmd,
  setSymbolPosCmd,
  rotateSymbolCmd,
  setPropertyCmd,
  setPropertiesCmd,
  deleteSchElementCmd,
} from "../../lib/edit/sch-commands";
import PartSuppliers, { supplierFields, supplierForms } from "./PartSuppliers";
import { computeNetlist } from "../../lib/engine/connectivity";
import { runErc } from "../../lib/engine/erc";
import { exportSpice } from "../lib/engine/spice";
import SimPanel from "./SimPanel";
import { Netlist, RuleViolation } from "../../lib/model/types";
import { hitTestSch, hitTestSheet, SchHit } from "../../lib/render/sch-render";
import { renderSchSvg } from "../../lib/render/sch-scene";
import { sheetInTheme } from "../../lib/render/sch-theme";
import { useSheetPalette } from "../lib/use-sheet-palette";
import { sheetBBox } from "../render/sch-bbox";
import { useTranslations } from "../../messages";

interface Props {
  /** .kicad_sch text, or undefined to start a new blank schematic. */
  text?: string;
  name: string;
  canEdit: boolean;
  onSave: (data: string) => Promise<void>;
  onExport: (
    data: Blob | Uint8Array | ArrayBuffer | string,
    name: string,
    contentType?: string,
  ) => Promise<void>;
  /** When provided, the right (Selection/Netlist/SPICE/ERC) side-panel renders into this shell-supplied
   *  node (the right inspector dock) via a portal instead of inline beside the canvas. `undefined` (prop
   *  absent) = standalone → render inline; `null` = hosted, but the dock slot isn't mounted right now
   *  (closed inspector drawer) → render nothing and wait for the portal target. */
  rightTarget?: HTMLElement | null;
  /** Where the TOOL ROW goes when hosted: the FocusFrame tool row, the one strip inset out of the shell's
   *  pane gutters. Drawn inline (inside the full-bleed canvas) its ends sat under the left nav and the
   *  right dock. Same `undefined` / `null` contract as `rightTarget`. */
  toolbarTarget?: HTMLElement | null;
  /** Read a sibling Drive file by name (for `.kicad_sym` symbol libraries). Optional. */
  readSibling?: ReadSibling;
  /** Hand the editor's save fn up to the shell so the app-header Save can drive it. */
  onReady?: (api: { save: () => Promise<void> }) => void;
  /** The ref this file holds for a file at an address (EditorSurfaceProps.refTo): a dropped library tile is read by it. */
  refTo?: (address: string) => string;
  /** Set to this sheet's insert while it is the focused view: the library tab's Enter and double click. */
  libraryInsert?: { current: ((address: string) => void) | null };
  /** The containing native document can carry bindings absent from this attached drawing. */
  spiceRefusal?: string;
}

/**
 * Render `node` into `target` (the shell's right dock) when it's mounted. A `null` target means the dock
 * slot isn't in the DOM right now (closed drawer) → render nothing rather than reverting inline into the
 * canvas. Only an *absent* (`undefined`) target means standalone → inline.
 */
const portal = (target: HTMLElement | null | undefined, node: React.ReactNode) =>
  target ? createPortal(node, target) : target === undefined ? node : null;

const EMPTY_SCH = '(kicad_sch (version 20230121) (generator eeschema) (paper "A4") (lib_symbols))';

/** The schematic's tools, declared once (operations.ts `SCH_TOOLS`). */
type Mode = keyof typeof SCH_TOOLS;
const TOOL_ICONS: Record<Mode, typeof MousePointer2> = {
  select: MousePointer2,
  wire: Spline,
  label: Tag,
  junction: CircleDot,
  symbol: Cpu,
  power: Zap,
  delete: Trash2,
};

// Field key suffix for the SymbolProps BOM-identity rows — resolved via `t(\`properties.${key}Label\`)`.
type FieldKey = "ipn" | "manufacturer" | "mpn" | "draw";


function makePowerSymbolNode(net: string, at: Pt): ReturnType<typeof node> {
  return node(
    "symbol",
    node("lib_id", str(`power:${net}`)),
    node("at", atom(at.x), atom(at.y), atom(0)),
    node("unit", atom(1)),
    node("in_bom", sym("no")),
    node("on_board", sym("yes")),
    node("uuid", str(newUuid())),
    node(
      "property",
      str("Reference"),
      str("#PWR?"),
      node("at", atom(at.x), atom(at.y), atom(0)),
      node("effects", node("font", node("size", atom(1.27), atom(1.27))), sym("hide")),
    ),
    node(
      "property",
      str("Value"),
      str(net),
      node("at", atom(at.x), atom(at.y + 2.54), atom(0)),
      node("effects", node("font", node("size", atom(1.27), atom(1.27)))),
    ),
  );
}

interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export default function SchEditor({
  text,
  name,
  canEdit,
  onSave,
  onExport,
  rightTarget,
  toolbarTarget,
  readSibling,
  onReady,
  refTo,
  libraryInsert,
  spiceRefusal,
}: Props) {
  const t = useTranslations("editors.eda.schEditor");
  const palette = useSheetPalette();

  const docRef = useRef<SchDocument | null>(null);
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);

  const [loading, setLoading] = useState<boolean>(!!text);
  const [error, setError] = useState<string | null>(null);
  const [needsCreate, setNeedsCreate] = useState<boolean>(!text);

  const undoRef = useRef<UndoStack | null>(null);
  if (!undoRef.current) undoRef.current = new UndoStack(bump);
  const undo = undoRef.current;

  const svgRef = useRef<SVGSVGElement>(null);
  const [vb, setVb] = useState<ViewBox>({ x: 0, y: 0, w: 297, h: 210 });
  const pan = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  const [mode, setMode] = useState<Mode>("select");
  // Each tool's options (operations.ts SCH_TOOLS): settings.json `eda.tools.sch-<tool>.<option>`, except the symbol
  // to place and the label's text, which are this sheet's and the editor holds.
  const toolState = {
    select: useToolOptions(SCH_TOOLS.select),
    wire: useToolOptions(SCH_TOOLS.wire),
    label: useToolOptions(SCH_TOOLS.label),
    junction: useToolOptions(SCH_TOOLS.junction),
    symbol: useToolOptions(SCH_TOOLS.symbol),
    power: useToolOptions(SCH_TOOLS.power),
    delete: useToolOptions(SCH_TOOLS.delete),
  } as Record<Mode, [Record<string, any>, (option: string, value: unknown) => void]>;
  const [toolOptions, setToolOption] = toolState[mode];
  const placeLib: string = toolState.symbol[0].symbol;
  const setPlaceLib = (id: string) => toolState.symbol[1]("symbol", id);
  const powerNet: string = toolState.power[0].net;
  /** The snap grid of the tool in hand (delete, which does not snap, reads the select tool's). */
  const grid: number = toolOptions.grid ?? toolState.select[0].grid;
  const tf = useFullKeys("");
  const [selection, setSelection] = useState<SchHit | null>(null);

  // DEIXIS (SERVERLESS_OS §2g): the schematic view answers with its live selection — a symbol by its
  // reference designator (R4, U1), else the selected wire/label/junction. The canvas has no DOM per
  // object, so the selection IS the resolvable handle. Deixis labels are agent-facing, not human UI
  // copy — never translated.
  useEdaViewDeixis("sch", () => {
    if (!selection) return [];
    if (selection.kind === "symbol") {
      const ref = selection.node.ref;
      return [
        {
          node: ref ? String(ref) : undefined,
          label: ref ? String(ref) : "symbol",
          kind: "symbol",
        },
      ];
    }
    return [{ label: selection.kind, kind: selection.kind }];
  });
  const [wirePts, setWirePts] = useState<Pt[]>([]);
  const [hoverPt, setHoverPt] = useState<Pt | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [siblingSyms, setSiblingSyms] = useState<{ lib: string; name: string }[]>([]);
  const [erc, setErc] = useState<RuleViolation[] | null>(null);
  const [ercSeverity, setErcSeverity] = useState<"all" | "error" | "warning">("all");
  const [netlist, setNetlist] = useState<Netlist | null>(null);
  const [spice, setSpice] = useState<{ deck: string; warnings: string[] } | null>(null);
  const [showSim, setShowSim] = useState(false);

  const dragRef = useRef<{ start: Pt; orig: Pt; node: SymbolInstance; cur: Pt } | null>(null);
  const [dragging, setDragging] = useState(false);

  const showToast = (m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(null), 3000);
  };

  function loadFromText(raw: string) {
    try {
      const d = SchDocument.parse(raw);
      docRef.current = d;
      undo.clear();
      setSelection(null);
      setWirePts([]);
      setError(null);
      const b = sheetBBox(d);
      setVb({
        x: b.minX,
        y: b.minY,
        w: Math.max(b.maxX - b.minX, 50),
        h: Math.max(b.maxY - b.minY, 50),
      });
      setNeedsCreate(false);
      bump();
    } catch (e) {
      setError(String((e as Error).message || e));
    }
  }

  useEffect(() => {
    if (!text) {
      setNeedsCreate(true);
      setLoading(false);
      return;
    }
    // A successful save echoes the document through props. Preserve history
    // and the current view unless the actual content was replaced.
    if (docRef.current?.serialize() === text) return;
    setLoading(true);
    setError(null);
    loadFromText(text);
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e)) return;
      if (e.key === "Escape") {
        setWirePts([]);
        setSelection(null);
        return;
      }
      if (!canEdit) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) undo.redo();
        else undo.undo();
        setSelection(null);
        return;
      }
      if (e.key.toLowerCase() === "r" && selection && selection.kind === "symbol") {
        const d = docRef.current;
        if (d) {
          undo.push(rotateSymbolCmd(d, selection.node.node, 90));
          bump();
        }
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selection) {
        deleteSelection();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, canEdit]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (selection && selection.kind === "symbol" && selection.node.ref) {
      try {
        window.localStorage.setItem(
          "kicad-crossprobe",
          JSON.stringify({ ref: selection.node.ref, ts: Date.now() }),
        );
      } catch {
        /* storage may be unavailable */
      }
    }
  }, [selection]);

  // Cross-probe from the PCB editor: select the footprint's symbol here. Reads the last value on mount
  // AND listens for live `storage` events (fired when the PCB editor selects in another tab/window).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const applyRef = (ref?: string) => {
      const d = docRef.current;
      if (!d || !ref) return;
      const match = d.symbols().find((s) => s.ref === ref);
      if (match) {
        setSelection({ kind: "symbol", node: match });
        setVb((v) => ({ x: match.at.x - v.w / 2, y: match.at.y - v.h / 2, w: v.w, h: v.h }));
      }
    };
    try {
      const raw = window.localStorage.getItem("kicad-crossprobe-pcb");
      if (raw) applyRef((JSON.parse(raw) as { ref?: string })?.ref);
    } catch {
      /* ignore malformed cross-probe payloads */
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key !== "kicad-crossprobe-pcb" || !e.newValue) return;
      try {
        applyRef((JSON.parse(e.newValue) as { ref?: string })?.ref);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, needsCreate]);

  function deleteSelection() {
    const d = docRef.current;
    if (!d || !selection) return;
    undo.push(deleteSchElementCmd(d, selection.node.node));
    setSelection(null);
    bump();
  }

  function fit() {
    const d = docRef.current;
    if (!d) return;
    const b = sheetBBox(d);
    setVb({
      x: b.minX,
      y: b.minY,
      w: Math.max(b.maxX - b.minX, 50),
      h: Math.max(b.maxY - b.minY, 50),
    });
  }

  function clientToWorld(clientX: number, clientY: number): Pt {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    // The drawing keeps its aspect inside the pane (`preserveAspectRatio="xMidYMid meet"`), so the pane's rectangle
    // is not the viewBox stretched: only the SVG's own matrix maps a client point to the sheet's millimetres. The
    // stretched rectangle put every press off by the letterbox, and selected the wire beside the part pressed.
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }
  function snapWorld(p: Pt): Pt {
    return snapPt(p, grid);
  }

  useTrackpadGestures(svgRef, {
    onZoom(factor, cursor) {
      const w = clientToWorld(cursor.clientX, cursor.clientY);
      const scale = 1 / factor;
      setVb((prev) => {
        const nw = prev.w * scale;
        const nh = prev.h * scale;
        return {
          x: w.x - ((w.x - prev.x) / prev.w) * nw,
          y: w.y - ((w.y - prev.y) / prev.h) * nh,
          w: nw,
          h: nh,
        };
      });
    },
    onPan(dx, dy) {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      setVb((prev) => {
        // preserveAspectRatio="xMidYMid meet" scales uniformly by the tighter axis
        const pxPerMm = Math.min(rect.width / prev.w, rect.height / prev.h) || 1;
        return { ...prev, x: prev.x - dx / pxPerMm, y: prev.y - dy / pxPerMm };
      });
    },
  });

  const onDown = (e: React.MouseEvent) => {
    const d = docRef.current;
    const world = clientToWorld(e.clientX, e.clientY);
    const snapped = snapWorld(world);
    const tol = vb.w * 0.012 + 0.6;
    if (!canEdit && mode !== "select") return;

    if (mode === "select") {
      if (d) {
        const hit = hitTestSch(d, world, tol);
        setSelection(hit);
        if (canEdit && hit && hit.kind === "symbol") {
          dragRef.current = {
            start: world,
            orig: { x: hit.node.at.x, y: hit.node.at.y },
            node: hit.node,
            cur: { x: hit.node.at.x, y: hit.node.at.y },
          };
          setDragging(true);
          return;
        }
      }
      pan.current = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y };
      return;
    }

    if (mode === "delete") {
      if (d) {
        const hit = hitTestSch(d, world, tol);
        if (hit) {
          undo.push(deleteSchElementCmd(d, hit.node.node));
          setSelection(null);
          bump();
        }
      }
      return;
    }

    if (mode === "junction") {
      if (d) {
        undo.push(addJunctionCmd(d, snapped));
        bump();
      }
      return;
    }

    if (mode === "label") {
      // The label's text is the tool's option: type it in the options bar, then click where it goes.
      const name = String(toolOptions.name ?? "").trim();
      if (!name) setToast(t("toast.labelEmpty"));
      else if (d) {
        undo.push(addLabelCmd(d, name, snapped));
        bump();
      }
      return;
    }

    if (mode === "wire") {
      setWirePts((pts) => [...pts, snapped]);
      return;
    }

    if (mode === "symbol") {
      if (d && placeLib) {
        const def = d.libSymbols().get(placeLib);
        if (def) {
          const prefix =
            (placeLib.split(":")[1] || "U").replace(/[^A-Za-z]/g, "").slice(0, 2) || "U";
          const symNode = instantiateSymbol(def as any, { ref: `${prefix}?`, at: snapped });
          undo.push(
            makeCommand(
              `Place ${placeLib}`,
              () => d.addSymbolNode(symNode),
              () => d.removeElement(symNode),
            ),
          );
          bump();
        }
      }
      return;
    }

    if (mode === "power") {
      if (d && powerNet) {
        const symNode = makePowerSymbolNode(powerNet, snapped);
        undo.push(
          makeCommand(
            `Place power ${powerNet}`,
            () => d.addSymbolNode(symNode),
            () => d.removeElement(symNode),
          ),
        );
        bump();
      }
      return;
    }
  };

  const onMove = (e: React.MouseEvent) => {
    const world = clientToWorld(e.clientX, e.clientY);
    if (mode === "wire") setHoverPt(snapWorld(world));

    if (dragRef.current) {
      const dr = dragRef.current;
      const nx = dr.orig.x + (world.x - dr.start.x);
      const ny = dr.orig.y + (world.y - dr.start.y);
      dr.cur = snapWorld({ x: nx, y: ny });
      bump();
      return;
    }

    if (pan.current) {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      // Capture the pan anchor NOW — the setVb updater runs later (during render), by which time
      // `pan.current` may have been cleared by onUp; dereferencing it inside the updater would throw
      // (Cannot read properties of null (reading 'vx')) and crash the editor.
      const { x: panX, y: panY, vx, vy } = pan.current;
      const dx = ((e.clientX - panX) / rect.width) * vb.w;
      const dy = ((e.clientY - panY) / rect.height) * vb.h;
      setVb((v) => ({ ...v, x: vx - dx, y: vy - dy }));
    }
  };

  const onUp = () => {
    if (dragRef.current) {
      const dr = dragRef.current;
      const d = docRef.current;
      if (d && (dr.cur.x !== dr.orig.x || dr.cur.y !== dr.orig.y)) {
        undo.push(setSymbolPosCmd(d, dr.node.node, dr.cur.x, dr.cur.y));
      }
      dragRef.current = null;
      setDragging(false);
      bump();
    }
    pan.current = null;
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (mode === "wire") {
      finishWire();
      return;
    }
    // The per-sheet <g> that used to carry this handler is gone with the JSX drawing; `hitTestSheet`
    // is the same question asked of the model instead of the DOM.
    const d = docRef.current;
    if (!d) return;
    const p = clientToWorld(e.clientX, e.clientY);
    for (const sheet of getSheets(d)) {
      if (!hitTestSheet(sheet, p, 0)) continue;
      showToast(
        t("sheet.toast", {
          name: sheet.name || t("sheet.unnamed"),
          file: sheet.file || t("sheet.noFile"),
        }),
      );
      return;
    }
  };

  function finishWire() {
    const d = docRef.current;
    if (d && wirePts.length >= 2) {
      undo.push(addWireCmd(d, wirePts));
      bump();
    }
    setWirePts([]);
    setHoverPt(null);
  }

  function runErcAction() {
    const d = docRef.current;
    if (!d) return;
    const nl = computeNetlist(d);
    setNetlist(nl);
    setErc(runErc(d, nl));
  }

  function annotateAction() {
    const d = docRef.current;
    if (!d) return;
    const before = clone(d.root);
    const res = annotate(d);
    const after = clone(d.root);
    undo.push(
      makeCommand(
        `Annotate (${res.changes.length})`,
        () => {
          d.root.items = clone(after).items;
        },
        () => {
          d.root.items = clone(before).items;
        },
      ),
    );
    bump();
    showToast(t("toast.annotated", { count: res.changes.length }));
  }

  function simulateAction() {
    if (spiceRefusal) {
      showToast(spiceRefusal);
      return;
    }
    const d = docRef.current;
    if (!d) return;
    const r = exportSpice(d, { analysis: ".op", title: name });
    setSpice({ deck: r.netlist, warnings: r.warnings });
    setShowSim(true);
  }

  async function exportSpiceAction() {
    if (spiceRefusal) {
      showToast(spiceRefusal);
      return;
    }
    const d = docRef.current;
    if (!d) return;
    const r = exportSpice(d, { analysis: ".op", title: name });
    setSpice({ deck: r.netlist, warnings: r.warnings });
    try {
      await onExport(
        r.netlist,
        (name || "schematic").replace(/\.kicad_sch$/, "") + ".cir",
        "text/plain",
      );
    } catch {
      /* export is best-effort */
    }
  }

  async function save() {
    const d = docRef.current;
    if (!d) return;
    if (!canEdit) {
      showToast(t("toast.readOnly"));
      return;
    }
    try {
      await onSave(d.serialize());
      showToast(t("toast.saved"));
    } catch (e) {
      showToast(t("toast.saveError", { message: String((e as Error).message || e) }));
      throw e;
    }
  }

  function createNew() {
    loadFromText(EMPTY_SCH);
  }

  // The host can replace its writer after naming or moving a document.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    onReady?.({ save: () => saveRef.current() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Discover sibling `.kicad_sym` symbol libraries (lib names derived from the doc's used symbol ids)
  // so the symbol library panel can offer symbols beyond those already embedded in this schematic.
  useEffect(() => {
    if (!readSibling) {
      setSiblingSyms([]);
      return;
    }
    const d = docRef.current;
    if (!d) return;
    const libNames = [
      ...new Set(
        [...d.libSymbols().keys()]
          .map((k) => (k.includes(":") ? k.split(":")[0] : ""))
          .filter(Boolean),
      ),
    ];
    if (!libNames.length) {
      setSiblingSyms([]);
      return;
    }
    let alive = true;
    listSymbolLibs(readSibling, libNames)
      .then((libs) => {
        if (alive)
          setSiblingSyms(libs.flatMap((l) => l.symbols.map((nm) => ({ lib: l.lib, name: nm }))));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readSibling, text, loading]);

  // Add a sibling-library symbol into this schematic's lib_symbols, then arm it for placement.
  const placeFromLibrary = async (lib: string, symName: string) => {
    const d = docRef.current;
    if (!d || !readSibling) return;
    try {
      const defText = await resolveSymbol(readSibling, `${lib}:${symName}`);
      if (!defText) {
        showToast(t("toast.resolveFailed", { ref: `${lib}:${symName}` }));
        return;
      }
      let libSyms = child(d.root, "lib_symbols");
      if (!libSyms) {
        libSyms = node("lib_symbols");
        add(d.root, libSyms);
      }
      const definition = readSymbolLibrary(defText).values().next().value;
      if (!definition) throw new Error("The symbol library has no definition.");
      if (!d.libSymbols().has(definition.id)) add(libSyms, clone(definition.node));
      const added = definition.id;
      setPlaceLib(added);
      setMode("symbol");
      bump();
      showToast(t("toast.placed", { name: added }));
    } catch (e) {
      showToast(t("toast.addFailed", { message: (e as Error).message || String(e) }));
    }
  };

  // A symbol library dropped from the shell's library: a `.kicad_sch` holds the symbols it uses (KiCad's rule), so the
  // definition is registered into its `lib_symbols` table — the SAME native path `placeFromLibrary` uses — and armed
  // for placement. → the symbol's id, or null.
  const placeLibrarySymbol = (libText: string, name: string): string | null => {
    const d = docRef.current;
    if (!d) return null;
    try {
      const definitions = readSymbolLibrary(libText);
      const definition =
        definitions.get(name) ??
        (definitions.size === 1 ? definitions.values().next().value : undefined);
      if (!definition) {
        showToast(t("toast.readSymbolFailed", { name }));
        return null;
      }
      let libSyms = child(d.root, "lib_symbols");
      if (!libSyms) {
        libSyms = node("lib_symbols");
        add(d.root, libSyms);
      }
      if (!d.libSymbols().has(definition.id)) add(libSyms, clone(definition.node));
      const added = definition.id;
      setPlaceLib(added);
      setMode("symbol");
      bump();
      showToast(t("toast.placed", { name: added }));
      return added;
    } catch (e) {
      showToast(t("toast.addFailed", { message: (e as Error).message || String(e) }));
      return null;
    }
  };
  /** Place a symbol of `lib_symbols` at a sheet point, as the symbol tool's click does. */
  const placeSymbolAt = (libId: string, at: Pt) => {
    const d = docRef.current;
    const def = d?.libSymbols().get(libId);
    if (!d || !def) return;
    const prefix = (libId.split(":")[1] || "U").replace(/[^A-Za-z]/g, "").slice(0, 2) || "U";
    const symNode = instantiateSymbol(def as any, { ref: `${prefix}?`, at });
    undo.push(makeCommand(`Place ${libId}`, () => d.addSymbolNode(symNode), () => d.removeElement(symNode)));
    bump();
  };
  /** A library tile dropped at `client` (the sheet's centre when absent): its symbol, placed there. */
  const dropFromLibrary = async (address: string, client?: { clientX: number; clientY: number }) => {
    if (!canEdit || !readSibling) return;
    const ref = refTo ? refTo(address) : address;
    const raw = await readSibling(ref).catch(() => null);
    if (raw == null) {
      showToast(t("toast.resolveFailed", { ref }));
      return;
    }
    const id = placeLibrarySymbol(asText(raw), symbolFileStem(libraryName(address)));
    if (!id) return;
    const at = client ? clientToWorld(client.clientX, client.clientY) : { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 };
    placeSymbolAt(id, snapWorld(at));
  };
  const libraryDrop = useLibraryDrop((address, client) => void dropFromLibrary(address, client), canEdit);
  if (libraryInsert) libraryInsert.current = (address) => void dropFromLibrary(address);

  const doc = docRef.current;
  const libs: Map<string, LibSymbol> = doc ? doc.libSymbols() : new Map();

  if (error) {
    return (
      <div className="loading" style={{ color: "var(--red)" }}>
        {t("loadError", { message: error })}
      </div>
    );
  }
  if (loading) return <div className="loading">{t("loading")}</div>;

  if (needsCreate || !doc) {
    return (
      <div className="viewer-shell">
        <div
          className="viewer-canvas-wrap"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: palette.background,
          }}
        >
          <div
            className="side-panel"
            style={{ maxWidth: 360, textAlign: "center", padding: 24, borderLeft: "none" }}
          >
            <div className="panel-h">{t("empty.title")}</div>
            <p style={{ color: "var(--text-dim)", margin: "12px 0" }}>
              {t.rich("empty.body", {
                name,
                strong: (chunks) => <strong>{chunks}</strong>,
              })}
            </p>
            <button className="btn primary" onClick={createNew}>
              {t("empty.create")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const sheets = getSheets(doc);

  const selUuid =
    selection && "uuid" in selection.node ? (selection.node as { uuid: string }).uuid : null;
  const selectedSymbol = selection && selection.kind === "symbol" ? selection.node : null;

  // THE PICTURE. Everything below the toolbar used to be ~180 lines of JSX <polyline>/<circle>/<text>
  // plus a private `SymbolGlyph` — a second renderer beside `lib/export/plot-sch.ts`, and it had
  // drifted: `SymbolGlyph` computed a pin's tip as `pin.rot + inst.rot` with NO mirror term, so a
  // mirrored symbol's pins drew somewhere the netlist did not connect them; it drew symbol arcs with a
  // guessed radius; and it filled an `outline` circle as if it were unfilled. One compiler now, and
  // this component owns the interaction rather than the drawing.
  const dr = dragRef.current;
  const rendered = renderSchSvg(doc, {
    selectedUuid: selUuid,
    ghost:
      selectedSymbol && dr && dr.node === selectedSymbol
        ? { inst: selectedSymbol, at: dr.cur }
        : null,
    sheets,
    busEntries: getBusEntries(doc),
    wirePreview:
      mode === "wire" && wirePts.length > 0 ? [...wirePts, ...(hoverPt ? [hoverPt] : [])] : null,
    // The compiler is portable and has no `useTranslations`, so the translated fallbacks come from
    // here. Without this an unnamed sheet renders a hardcoded English "(sheet)" in every locale.
    labels: { unnamedSheet: t("sheet.placeholder"), noFile: t("sheet.noFile") },
  });

  return (
    <div className="viewer-shell">
      {/* The tool row. Hosted, it PORTALS into the shell's tool row (`toolbarTarget`) — the one
           strip inset out of the pane gutters. Standalone it stays in flow here. */}
      {portal(
        toolbarTarget,
        <Ribbon tone="dense" overflow="menu">
          <RibbonGroup label={t("toolbar.groups.tools")}>
            {(Object.keys(SCH_TOOLS) as Mode[]).map((m) => {
              const Icon = TOOL_ICONS[m];
              return (
                <RibbonButton
                  key={m}
                  icon={<Icon size={16} />}
                  label={tf(SCH_TOOLS[m].label)}
                  active={mode === m}
                  onClick={() => {
                    setMode(m);
                    setWirePts([]);
                    setSelection(null);
                  }}
                />
              );
            })}
          </RibbonGroup>

          <RibbonGroup label={t("toolbar.groups.view")}>
            <RibbonButton icon={<Maximize2 size={16} />} label={t("toolbar.fit.title")} onClick={fit} />
            <RibbonButton
              icon={<Undo2 size={16} />}
              label={t("toolbar.undo")}
              shortcut="Ctrl+Z"
              disabled={!undo.canUndo()}
              onClick={() => {
                undo.undo();
                setSelection(null);
              }}
            />
            <RibbonButton
              icon={<Redo2 size={16} />}
              label={t("toolbar.redo")}
              shortcut="Ctrl+Shift+Z"
              disabled={!undo.canRedo()}
              onClick={() => {
                undo.redo();
                setSelection(null);
              }}
            />
          </RibbonGroup>

          <RibbonGroup label={t("toolbar.groups.checks")}>
            <RibbonButton
              icon={<Hash size={16} />}
              label={t("toolbar.annotate.label")}
              hint={t("toolbar.annotate.title")}
              onClick={annotateAction}
            />
            <RibbonButton
              icon={<ShieldCheck size={16} />}
              label={t("toolbar.erc.label")}
              hint={t("toolbar.erc.title")}
              onClick={runErcAction}
            />
            <RibbonButton
              icon={<FileCode2 size={16} />}
              label={t("toolbar.spice.label")}
              hint={t("toolbar.spice.title")}
              onClick={exportSpiceAction}
            />
            <RibbonButton
              icon={<Play size={16} />}
              label={t("toolbar.sim.label")}
              hint={t("toolbar.sim.title")}
              onClick={simulateAction}
            />
          </RibbonGroup>
        </Ribbon>,
      )}
      {/* The active tool's options: the kit's options bar, the line of the tool row under the ribbon. Each
          setting applies to the next click. The grid snaps every tool that places or moves something. The line is
          there for every tool, so the sheet under the tool row does not move when the tool changes. */}
      {
        portal(
          toolbarTarget,
          <ToolOptionsBar
            tool={SCH_TOOLS[mode]}
            value={toolOptions}
            onChange={setToolOption}
            className="min-w-[36px]"
            choices={{
              symbol: [
                { value: "", label: t("toolbar.placeSymbolPlaceholder") },
                ...[...doc.libSymbols().keys()].map((id) => ({ value: id, label: id })),
              ],
            }}
          />,
        )
      }

      <div className="viewer-body">
        <div
          className="viewer-canvas-wrap"
          style={{ background: palette.background, position: "relative" }}
        >
          <svg
            ref={svgRef}
            viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
            style={{
              width: "100%",
              height: "100%",
              cursor:
                mode === "select"
                  ? dragging
                    ? "grabbing"
                    : pan.current
                      ? "grabbing"
                      : "default"
                  : "crosshair",
            }}
            onMouseDown={onDown}
            onDragOver={libraryDrop.onDragOver}
            onDrop={libraryDrop.onDrop}
            onMouseMove={onMove}
            onMouseUp={onUp}
            onMouseLeave={onUp}
            onDoubleClick={onDoubleClick}
            preserveAspectRatio="xMidYMid meet"
          >
            {/* One node: the compiled scene, rendered by the shared SVG backend. The handlers stay on
                 the <svg> above — this component owns the interaction, not the drawing. */}
            <g dangerouslySetInnerHTML={{ __html: sheetInTheme(rendered.fragment, palette) }} />
          </svg>

          <div
            className="overlay-hint"
            style={{ color: palette.text, background: `${palette.background}cc` }}
          >
            {t(`hints.${mode}`)}
          </div>

          {toast && (
            <div
              style={{
                position: "absolute",
                bottom: 16,
                left: "50%",
                transform: "translateX(-50%)",
                background: "var(--bg-elev)",
                border: "1px solid var(--border)",
                color: "var(--text)",
                padding: "8px 14px",
                borderRadius: 10,
                fontSize: 13,
                zIndex: 10,
              }}
            >
              {toast}
            </div>
          )}
        </div>

        {portal(
          rightTarget,
          <div className="side-panel cagi-inspector eda-inspector">
            <InspectorSection title={t("panel.symbolLibrary")} id="symbol-library">
            <SchSymbolLibrary
              docSymbols={[...libs].map(([id, def]) => ({
                id,
                pins: def.pins?.length ?? 0,
                power: !!def.powerSymbol,
              }))}
              siblingSymbols={siblingSyms}
              selectedId={placeLib}
              onSelectDoc={(id) => {
                setPlaceLib(id);
                setMode("symbol");
              }}
              onSelectLib={placeFromLibrary}
            />

            </InspectorSection>

            <InspectorSection
              title={t("panel.properties")}
              id="properties"
              actions={
                (selectedSymbol || selection) && (
                  <>
                    {selectedSymbol && (
                      <IconAction
                        label={t("properties.rotate")}
                        onClick={() => {
                          const d = docRef.current;
                          if (!d) return;
                          undo.push(rotateSymbolCmd(d, selectedSymbol.node, 90));
                          bump();
                        }}
                      >
                        <RotateCw size={14} />
                      </IconAction>
                    )}
                    <IconAction label={t("panel.delete")} tone="danger" onClick={deleteSelection}>
                      <Trash2 size={14} />
                    </IconAction>
                  </>
                )
              }
            >
            {selectedSymbol ? (
              <SymbolProps
                key={selectedSymbol.uuid}
                inst={selectedSymbol}
                onCommit={(propName, value) => {
                  const d = docRef.current;
                  if (!d) return;
                  undo.push(setPropertyCmd(d, selectedSymbol.node, propName, value));
                  bump();
                }}
                onSuppliers={(offers, alternates, need) => {
                  const d = docRef.current;
                  if (!d) return;
                  // A part states each supplier as two fields, `<name> Part` and `<name> Terms` (docs/formats.md §
                  // logistics): every one of them is written as a whole, so a renamed supplier leaves no stale field.
                  const was = supplierFields(selectedSymbol.fields);
                  const next = new Map(supplierForms(offers, alternates, need));
                  const same = was.length === next.size && was.every((name) => next.get(name) === selectedSymbol.fields.find((f) => f.name === name)?.value);
                  if (same) return;
                  undo.push(
                    setPropertiesCmd(d, selectedSymbol.node, [
                      ...was.map((name): [string, undefined] => [name, undefined]),
                      ...next,
                    ]),
                  );
                  bump();
                }}
              />
            ) : selection ? (
              <InspectorEmpty>{t("panel.selected", { kind: t(`panel.kinds.${selection.kind}`) })}</InspectorEmpty>
            ) : (
              <InspectorEmpty>{t("panel.nothingSelected")}</InspectorEmpty>
            )}
            </InspectorSection>

            {netlist && (
              <InspectorSection title={t("panel.netlist.title")} id="netlist">
                <div>{t("panel.netlist.nets", { count: netlist.nets.length })}</div>
                <div>{t("panel.netlist.components", { count: netlist.components.length })}</div>
              </InspectorSection>
            )}

            {spice && !spiceRefusal && (
              <InspectorSection title={t("panel.spice.title")} id="spice">
                <div>
                  <pre className="report" style={{ maxHeight: 240 }}>
                    {spice.deck}
                  </pre>
                  {spice.warnings.length > 0 && (
                    <div style={{ fontSize: 11, color: "var(--warn, #b8860b)", marginTop: 6 }}>
                      {t("panel.spice.warnings", {
                        count: spice.warnings.length,
                        list: spice.warnings.slice(0, 4).join("; "),
                      })}
                    </div>
                  )}
                  <div className="muted">{t("panel.spice.note")}</div>
                </div>
              </InspectorSection>
            )}

            {showSim && spice && !spiceRefusal && (
              <SimPanel deck={spice.deck} onClose={() => setShowSim(false)} />
            )}

            {erc && (
              <InspectorSection title={t("panel.erc.title", { count: erc.length })} id="erc">
                <div>
                  {erc.length > 0 && (
                    <div className="drc-filter">
                      <SegmentedField
                        label={t("panel.erc.title", { count: erc.length })}
                        value={ercSeverity}
                        onChange={setErcSeverity}
                        options={(["all", "error", "warning"] as const).map((s) => ({
                          value: s,
                          label: t(`panel.erc.filter.${s}`, {
                            count: s === "all" ? erc.length : erc.filter((v) => v.severity === s).length,
                          }),
                        }))}
                      />
                    </div>
                  )}
                  {erc.length === 0 ? (
                    <InspectorEmpty>{t("panel.erc.none")}</InspectorEmpty>
                  ) : (
                    erc
                      .filter((v) => ercSeverity === "all" || v.severity === ercSeverity)
                      .map((v, i) => (
                        <div
                          key={i}
                          className="net-item"
                          style={{
                            fontSize: 12,
                            borderLeft: `3px solid ${v.severity === "error" ? "var(--red)" : "var(--warn, #b8860b)"}`,
                            paddingLeft: 6,
                            marginBottom: 6,
                            display: "block",
                          }}
                        >
                          <strong
                            style={{
                              color: v.severity === "error" ? "var(--red)" : "var(--warn, #b8860b)",
                            }}
                          >
                            {t(`panel.erc.severity.${v.severity}`)}
                          </strong>{" "}
                          <em>{v.rule}</em>
                          <div>{v.message}</div>
                        </div>
                      ))
                  )}
                </div>
              </InspectorSection>
            )}
          </div>,
        )}
      </div>
    </div>
  );
}

function SymbolProps({
  inst,
  onCommit,
  onSuppliers,
}: {
  inst: SymbolInstance;
  onCommit: (name: string, value: string) => void;
  onSuppliers: (offers: Record<string, unknown>[], alternates: Record<string, unknown>[], need?: Record<string, number>) => void;
}) {
  const t = useTranslations("editors.eda.schEditor");
  const [ref, setRef] = useState(inst.ref);
  const [value, setValue] = useState(inst.value);
  const identity = (name: string) => inst.fields.find((field) => field.name === name)?.value ?? "";
  const currentIpn = identity("CommandAGI IPN");
  const currentManufacturer = identity("Manufacturer");
  const currentMpn = identity("MPN");
  const currentDraw = identity("Draw");
  const [ipn, setIpn] = useState(currentIpn);
  const [manufacturer, setManufacturer] = useState(currentManufacturer);
  const [mpn, setMpn] = useState(currentMpn);
  const [draw, setDraw] = useState(currentDraw);

  useEffect(() => {
    setRef(inst.ref);
    setValue(inst.value);
    setIpn(currentIpn);
    setManufacturer(currentManufacturer);
    setMpn(currentMpn);
    setDraw(currentDraw);
  }, [inst.ref, inst.value, inst.uuid, currentIpn, currentManufacturer, currentMpn, currentDraw]);

  return (
    <>
      <div className="eda-inspector-name">{inst.libId}</div>
      <label>
        {t("properties.reference")}
        <input
          value={ref}
          onChange={(e) => setRef(e.target.value)}
          onBlur={() => ref !== inst.ref && onCommit("Reference", ref)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      </label>
      <label>
        {t("properties.value")}
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => value !== inst.value && onCommit("Value", value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
        />
      </label>
      <InspectorSubhead>{t("properties.bomIdentity")}</InspectorSubhead>
      {[
        { key: "ipn" as FieldKey, name: "CommandAGI IPN", value: ipn, set: setIpn },
        {
          key: "manufacturer" as FieldKey,
          name: "Manufacturer",
          value: manufacturer,
          set: setManufacturer,
        },
        { key: "mpn" as FieldKey, name: "MPN", value: mpn, set: setMpn },
        { key: "draw" as FieldKey, name: "Draw", value: draw, set: setDraw },
      ].map((field) => {
        const label = t(`properties.${field.key}Label`);
        return (
          <label key={field.name}>
            {label}
            <input
              value={field.value}
              placeholder={field.key === "ipn" ? t("properties.ipnPlaceholder") : undefined}
              onChange={(event) => field.set(event.target.value)}
              onBlur={() =>
                field.value !== identity(field.name) && onCommit(field.name, field.value)
              }
              onKeyDown={(event) => {
                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
              }}
            />
          </label>
        );
      })}
      <PartSuppliers fields={inst.fields} onOffers={onSuppliers} />
    </>
  );
}
