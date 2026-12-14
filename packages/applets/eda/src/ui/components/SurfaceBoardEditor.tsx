import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BoxSelect, Cpu, Redo2, Route, Undo2 } from "lucide-react";
import { Ribbon, RibbonButton, RibbonGroup, useTrackpadGestures } from "@commandagi/appkit-ui";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { ToolOptionsBar, useToolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import type { OpGraph } from "@commandagi/document/graph";
import type { MeshBodyFeature, ThreeDDocument } from "@commandagi/3d-core/types";
import { liftPoint, paramToDomain, type UnwrapChart } from "@commandagi/3d-core/unwrap";
import { ThreeDScene, type ThreeDSceneProps } from "@commandagi/app-3d-design/ui/ThreeDScene";
import type { PlanarTrim } from "@commandagi/3d-core/unwrap/trim";
import { validatePlanarFaceCharts } from "@commandagi/app-3d-design/ui/model/planar-face";
import { runThreeD } from "@commandagi/app-3d-design/ui/model/run-threed";
import { observedAnswer } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { readParts, readConductors } from "../../model/circuit";
import {
  readSurfaceStack,
  clearSurfaceMount,
  planarSurfaceAtlas,
  placeSurfacePart,
  readSurfaceMount,
  routeSurfaceTrace,
  setSurfaceMount,
  removeSurfacePart,
  removeSurfaceTrace,
  surfacePads,
  type SurfaceViolation,
} from "../../model/surface-authoring";
import { SURFACE_TOOLS, type SheetOperationContext } from "../../operations";
import { useTranslations } from "../../messages";
import { useSheetOperations } from "./SheetOperationPanel";

/** The Surfaces view's tools, declared once (operations.ts `SURFACE_TOOLS`). */
type Tool = keyof typeof SURFACE_TOOLS;
const TOOL_ICONS: Record<Tool, typeof Cpu> = { faces: BoxSelect, place: Cpu, route: Route };

type Props = {
  graph: OpGraph;
  onChange: (graph: OpGraph) => void;
  canEdit: boolean;
  readSibling?: (name: string) => Promise<ArrayBuffer | null>;
  observeThreeD?: ThreeDSceneProps["observe"];
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  /** The shell's tool row, when the editor is hosted: the tools and the operations go there. */
  toolbarTarget?: HTMLElement | null;
  /** The shell's right dock, when hosted: the surface inspector goes there instead of beside the canvas. */
  rightTarget?: HTMLElement | null;
};
type Endpoint = { part: string; pin: string };
export default function SurfaceBoardEditor({
  graph,
  onChange,
  canEdit,
  readSibling,
  observeThreeD,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  toolbarTarget = null,
  rightTarget,
}: Props) {
  const t = useTranslations("editors.eda.surfaceBoard");
  const tf = useFullKeys("");
  const mount = readSurfaceMount(graph);
  const stack = readSurfaceStack(graph);
  const [cadRef, setCadRef] = useState(mount?.cadRef ?? "");
  const [loadedRef, setLoadedRef] = useState("");
  const [document, setDocument] = useState<ThreeDDocument | null>(null);
  const [sourceError, setSourceError] = useState("");
  const [sourceValid, setSourceValid] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<Tool>("faces");
  // The tools' options (operations.ts SURFACE_TOOLS): the part and its rotation are this circuit's, the width a setting.
  const toolState = {
    faces: useToolOptions(SURFACE_TOOLS.faces),
    place: useToolOptions(SURFACE_TOOLS.place),
    route: useToolOptions(SURFACE_TOOLS.route),
  } as Record<Tool, [Record<string, any>, (option: string, value: unknown) => void]>;
  const part: string = toolState.place[0].part;
  const rotation: number = toolState.place[0].rotation;
  const width: number = toolState.route[0].width;
  const [start, setStart] = useState<Endpoint | null>(null);
  const [points, setPoints] = useState<{ x: number; y: number }[]>([]);
  const [checks, setChecks] = useState<SurfaceViolation[] | null>(null);
  const atlasRef = useRef<SVGSVGElement | null>(null);
  const [atlasView, setAtlasView] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const parts = readParts(graph).filter((p) => !p.params.powerSymbol);
  const pads = surfacePads(graph);
  const charts = mount?.domain.charts ?? [];
  const observe = useCallback<NonNullable<ThreeDSceneProps["observe"]>>(
    async (text, digest, signal) => {
      if (!observeThreeD) return null;
      const result = await observedAnswer(await observeThreeD(text, digest, signal), digest);
      if (result && !signal?.aborted) {
        const issues = validatePlanarFaceCharts(
          result.observation,
          mount?.domain.charts ?? [],
          mount?.trims,
          mount?.curvedTrims,
        );
        setSourceError(issues.join(" "));
        setSourceValid(issues.length === 0);
      }
      return result;
    },
    [observeThreeD, graph],
  );
  const act = (f: () => void) => {
    try {
      f();
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const edit = (f: () => OpGraph) => {
    if (canEdit && sourceValid)
      act(() => {
        onChange(f());
        setChecks(null);
      });
  };
  useEffect(() => {
    setChecks(null);
    setStart(null);
    setPoints([]);
  }, [graph]);
  async function loadCad() {
    if (!readSibling || !cadRef.trim()) return;
    setLoading(true);
    setSourceValid(false);
    try {
      const bytes = await readSibling(cadRef.trim());
      if (!bytes) throw new Error(t("missingCad"));
      const folder = cadRef.slice(0, cadRef.lastIndexOf("/") + 1);
      setDocument(
        await runThreeD(new TextDecoder().decode(bytes), cadRef.trim(), async (ref) => {
          const data = await readSibling(folder + ref);
          return data ? new Uint8Array(data) : null;
        }),
      );
      setLoadedRef(cadRef.trim());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }
  const preview = useMemo(() => {
    if (!document || !mount || !stack) return { document, error: "" };
    const positions: number[] = [],
      indices: number[] = [];
    const quad = (points: [number, number][]) => {
      const base = positions.length / 3;
      const lifted = points.map((point) => liftPoint(mount.domain, point));
      const vertices = [0, stack.copperThicknessMm].flatMap((height) =>
        lifted.map((point) => {
          const chart = mount.domain.charts.find((c) => c.id === point.chart)!;
          return point.position.map((value, axis) => value + chart.surface.axis[axis]! * height);
        }),
      );
      positions.push(...vertices.flat());
      const faces = [
        [0, 2, 1],
        [0, 3, 2],
        [4, 5, 6],
        [4, 6, 7],
        [0, 1, 5],
        [0, 5, 4],
        [1, 2, 6],
        [1, 6, 5],
        [2, 3, 7],
        [2, 7, 6],
        [3, 0, 4],
        [3, 4, 7],
      ];
      indices.push(...faces.flat().map((index) => base + index));
    };
    try {
      for (const pad of surfacePads(graph)) {
        const angle = (pad.rotation * Math.PI) / 180,
          c = Math.cos(angle),
          s = Math.sin(angle);
        quad(
          [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ].map(([x, y]) => [
            pad.x + ((x! * pad.width) / 2) * c - ((y! * pad.height) / 2) * s,
            pad.y + ((x! * pad.width) / 2) * s + ((y! * pad.height) / 2) * c,
          ]),
        );
      }
      for (const { params } of readConductors(graph)) {
        if (params.kind !== "run" || !params.mount) continue;
        for (let i = 1; i < params.points.length; i++) {
          const a = params.points[i - 1]!,
            b = params.points[i]!;
          const length = Math.hypot(b.x - a.x, b.y - a.y);
          if (!length) continue;
          const dx = ((-(b.y - a.y) / length) * params.widthMm) / 2,
            dy = (((b.x - a.x) / length) * params.widthMm) / 2;
          const count = Math.max(1, Math.ceil(length / 0.25));
          for (let step = 0; step < count; step++) {
            const p = {
              x: a.x + ((b.x - a.x) * step) / count,
              y: a.y + ((b.y - a.y) * step) / count,
            };
            const q = {
              x: a.x + ((b.x - a.x) * (step + 1)) / count,
              y: a.y + ((b.y - a.y) * (step + 1)) / count,
            };
            quad([
              [p.x + dx, p.y + dy],
              [q.x + dx, q.y + dy],
              [q.x - dx, q.y - dy],
              [p.x - dx, p.y - dy],
            ]);
          }
        }
      }
    } catch (e) {
      return { document, error: e instanceof Error ? e.message : String(e) };
    }
    if (!positions.length) return { document, error: "" };
    const id = "__eda_surface_preview";
    const feature: MeshBodyFeature = {
      id,
      name: "Surface copper",
      type: "meshBody",
      positions,
      indices,
    };
    return {
      document: {
        ...document,
        features: { ...document.features, [id]: feature },
        bodyMeta: {
          ...document.bodyMeta,
          [`mesh_${id}`]: {
            material: {
              preset: "copper" as const,
              color: "#c87f4f",
              metalness: 0.92,
              roughness: 0.32,
              envIntensity: 1,
            },
          },
        },
      },
      error: "",
    };
  }, [document, graph]);
  const corners = (chart: UnwrapChart) => {
    const r = chart.rect;
    return [
      [r.uMin, r.vMin],
      [r.uMax, r.vMin],
      [r.uMax, r.vMax],
      [r.uMin, r.vMax],
    ].map(([u, v]) => paramToDomain(chart, u!, v!));
  };
  const allPoints = charts.flatMap(corners);
  const minX = allPoints.length ? Math.min(...allPoints.map((p) => p[0])) : 0;
  const minY = allPoints.length ? Math.min(...allPoints.map((p) => p[1])) : 0;
  const spanX = allPoints.length ? Math.max(...allPoints.map((p) => p[0])) - minX : 40;
  const spanY = allPoints.length ? Math.max(...allPoints.map((p) => p[1])) - minY : 30;
  const baseAtlasView = { x: minX - 4, y: minY - 4, w: spanX + 8, h: spanY + 8 };
  useTrackpadGestures(atlasRef, {
    onZoom(factor, cursor) {
      const svg = atlasRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      const fracX = (cursor.clientX - rect.left) / rect.width;
      const fracY = (cursor.clientY - rect.top) / rect.height;
      setAtlasView((cur) => {
        const v = cur ?? baseAtlasView;
        const scale = 1 / factor;
        const nw = Math.max(2, Math.min(baseAtlasView.w * 10, v.w * scale));
        const nh = Math.max(2, Math.min(baseAtlasView.h * 10, v.h * scale));
        return {
          x: v.x + (v.w - nw) * fracX,
          y: v.y + (v.h - nh) * fracY,
          w: nw,
          h: nh,
        };
      });
    },
    onPan(dx, dy) {
      const svg = atlasRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      setAtlasView((cur) => {
        const v = cur ?? baseAtlasView;
        const pxPerUnit = Math.min(rect.width / v.w, rect.height / v.h) || 1;
        return { ...v, x: v.x - dx / pxPerUnit, y: v.y - dy / pxPerUnit };
      });
    },
  });
  const first = start && pads.find((p) => p.part === start.part && p.pin === start.pin);
  /** The CAD part is loaded and its faces still fit the circuit: the tools and the operations can edit. */
  const ready = canEdit && sourceValid;
  // What the view's operations run on (operations.ts SHEET_OPERATIONS): this circuit, each edit one step of its history.
  const operationContext: SheetOperationContext = {
    graph: () => graph,
    edit: (change) => {
      onChange(change(graph));
      setChecks(null);
    },
    part: part || undefined,
  };
  const partChoices = parts.map((p) => ({ value: p.node.id, label: `${p.params.ref} · ${p.params.value}` }));
  const picks: PickContext = { part: { value: () => part || undefined, options: () => partChoices } };
  const choose = (id: Tool) => {
    setMode(id);
    setStart(null);
    setPoints([]);
  };
  const [toolOptions, setToolOption] = toolState[mode];
  const operations = useSheetOperations(
    [
      { id: "surfaceStack", disabled: !sourceValid },
      { id: "assignFootprint", pick: picks, disabled: !sourceValid },
      { id: "surfaceCheck", disabled: !mount || !sourceValid, onResult: (result) => setChecks(result.violations as SurfaceViolation[]) },
    ],
    operationContext,
    canEdit,
  );
  const toolbar = (
    <>
      <Ribbon tone="dense" overflow="menu">
        <RibbonGroup label={t("groups.tools")}>
          {(Object.keys(SURFACE_TOOLS) as Tool[]).map((id) => {
            const Icon = TOOL_ICONS[id];
            return (
              <RibbonButton
                key={id}
                icon={<Icon size={16} />}
                label={tf(SURFACE_TOOLS[id].label)}
                active={mode === id}
                disabled={!ready}
                onClick={() => choose(id)}
              />
            );
          })}
        </RibbonGroup>
        <RibbonGroup label={tf("editors.eda.operations.groups.surface")}>
          {operations.button("surfaceStack")}
          {operations.button("assignFootprint")}
          {operations.button("surfaceCheck")}
        </RibbonGroup>
        <RibbonGroup label={t("groups.edit")}>
          <RibbonButton icon={<Undo2 size={16} />} label={t("undo")} disabled={!canEdit || !canUndo || !onUndo} onClick={() => onUndo?.()} />
          <RibbonButton icon={<Redo2 size={16} />} label={t("redo")} disabled={!canEdit || !canRedo || !onRedo} onClick={() => onRedo?.()} />
        </RibbonGroup>
      </Ribbon>
      <ToolOptionsBar
        tool={SURFACE_TOOLS[mode]}
        value={toolOptions}
        onChange={setToolOption}
        className="min-w-[36px]"
        choices={{ part: [{ value: "", label: "—" }, ...partChoices] }}
      />
    </>
  );
  return (
    <div className="eda-surface-editor" style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 420 }}>
      {operations.panels}
      {toolbarTarget ? createPortal(toolbar, toolbarTarget) : toolbar}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
      <div
        style={{
          flex: 1,
          minWidth: 0,
          display: "grid",
          gridTemplateRows: "minmax(220px, 1fr) minmax(220px, 1fr)",
        }}
      >
        <div style={{ position: "relative", minHeight: 220 }}>
          {document ? (
            <ThreeDScene
              document={preview.document!}
              observe={observe}
              showEdges
              onError={(e) => setError(e.message)}
              onPlanarFaceRefusal={setError}
              onPlanarFaceSelect={
                mode === "faces" && canEdit && sourceValid
                  ? (pick) => {
                      if (!pick) return;
                      edit(() => {
                        const selected = charts.some((chart) => chart.id === pick.chart.id)
                          ? charts.filter((chart) => chart.id !== pick.chart.id)
                          : [...charts, pick.chart];
                        if (!selected.length) return clearSurfaceMount(graph);
                        const trims = { ...mount?.trims };
                        if (selected.some((chart) => chart.id === pick.chart.id) && pick.trimLoops)
                          trims[pick.chart.id] = pick.trimLoops;
                        else delete trims[pick.chart.id];
                        const curvedTrims = { ...mount?.curvedTrims };
                        if (selected.some((chart) => chart.id === pick.chart.id) && pick.curvedTrim)
                          curvedTrims[pick.chart.id] = pick.curvedTrim;
                        else delete curvedTrims[pick.chart.id];
                        return setSurfaceMount(graph, {
                          ...planarSurfaceAtlas(loadedRef, selected),
                          trims,
                          curvedTrims,
                        });
                      });
                    }
                  : undefined
              }
            />
          ) : (
            <p style={{ padding: 24 }}>{t("loadHint")}</p>
          )}
        </div>
        <svg
          ref={atlasRef}
          role="application"
          aria-label={t("atlas")}
          viewBox={
            atlasView
              ? `${atlasView.x} ${atlasView.y} ${atlasView.w} ${atlasView.h}`
              : `${minX - 4} ${minY - 4} ${spanX + 8} ${spanY + 8}`
          }
          style={{ width: "100%", height: "100%", background: "#13242b", touchAction: "none" }}
          onPointerDown={(event) => {
            if (!canEdit || !sourceValid) return;
            const matrix = event.currentTarget.getScreenCTM();
            if (!matrix) return;
            const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
            if (mode === "route" && start) setPoints([...points, { x: p.x, y: p.y }]);
          }}
        >
          {charts.map((chart) => (
            <path
              key={chart.id}
              data-chart-id={chart.id}
              d={
                mount?.curvedTrims?.[chart.id]
                  ? curvedPath(chart, mount.curvedTrims[chart.id]!)
                  : (
                      mount?.trims?.[chart.id]?.map((loop) =>
                        loop.map(([u, v]) => paramToDomain(chart, u, v)),
                      ) ?? [corners(chart)]
                    )
                      .map((loop) => `M ${loop.map((p) => p.join(",")).join(" L ")} Z`)
                      .join(" ")
              }
              fillRule="evenodd"
              fill="#214f45"
              stroke="#95cbbd"
              strokeWidth="0.15"
              onPointerDown={(event) => {
                if (mode !== "place" || !part) return;
                event.stopPropagation();
                const matrix = event.currentTarget.ownerSVGElement?.getScreenCTM();
                if (!matrix) return;
                const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(
                  matrix.inverse(),
                );
                edit(() =>
                  placeSurfacePart(
                    graph,
                    part,
                    chart.id,
                    Math.round(p.x * 4) / 4,
                    Math.round(p.y * 4) / 4,
                    rotation,
                  ),
                );
              }}
            />
          ))}
          {readConductors(graph)
            .filter((c) => c.params.kind === "run" && c.params.mount)
            .map(
              (c) =>
                c.params.kind === "run" && (
                  <polyline
                    key={c.node.id}
                    points={c.params.points.map((p) => `${p.x},${p.y}`).join(" ")}
                    fill="none"
                    stroke="#e9a363"
                    strokeWidth={c.params.widthMm}
                    pointerEvents="none"
                  />
                ),
            )}
          {pads.map((pad) => (
            <g
              key={`${pad.part}:${pad.pin}`}
              onPointerDown={(event) => {
                event.stopPropagation();
                if (!canEdit || !sourceValid || mode !== "route") return;
                if (!start) {
                  setStart({ part: pad.part, pin: pad.pin });
                  setPoints([]);
                } else
                  edit(() =>
                    routeSurfaceTrace(
                      graph,
                      start,
                      { part: pad.part, pin: pad.pin },
                      points,
                      width,
                    ),
                  );
              }}
            >
              <rect
                transform={`rotate(${pad.rotation} ${pad.x} ${pad.y})`}
                x={pad.x - pad.width / 2}
                y={pad.y - pad.height / 2}
                width={pad.width}
                height={pad.height}
                fill={start?.part === pad.part && start.pin === pad.pin ? "#ffd66b" : "#dad9c2"}
                stroke="#111"
                strokeWidth="0.1"
              />
              <title>
                {pad.ref}.{pad.number}: {pad.net}
              </title>
              <text
                x={pad.x}
                y={pad.y - pad.height / 2 - 0.5}
                textAnchor="middle"
                fill="#fff"
                fontSize="0.9"
                pointerEvents="none"
              >
                {pad.ref}.{pad.number}
              </text>
            </g>
          ))}
          {first && (
            <polyline
              points={[first, ...points].map((p) => `${p.x},${p.y}`).join(" ")}
              fill="none"
              stroke="#ffd66b"
              strokeWidth={width}
              strokeDasharray="0.6 0.4"
              pointerEvents="none"
            />
          )}
        </svg>
      </div>
      {(() => {
        const side = (
          <aside
            className="eda-sheet-side"
            style={rightTarget === undefined ? { width: 260, overflow: "auto", padding: 12 } : { padding: 12 }}
          >
            <label>
              {t("cadRef")}
              <input
                aria-label={t("cadRef")}
                value={cadRef}
                onChange={(e) => setCadRef(e.target.value)}
              />
            </label>
            <button
              className="btn sm"
              disabled={loading || !readSibling || !cadRef.trim()}
              onClick={loadCad}
            >
              {t("load")}
            </button>
            <fieldset disabled={!ready}>
              <legend>{tf(SURFACE_TOOLS[mode].label)}</legend>
              <p>{t(mode === "faces" ? "faceHint" : mode === "place" ? "placeHint" : "routeHint")}</p>
              {!stack && mount && <p>{t("stackHint")}</p>}
              <ol>
                {charts.map((c) => (
                  <li key={c.id}>{c.id}</li>
                ))}
              </ol>
              {mode === "place" && (
                <button
                  className="btn sm"
                  disabled={!part}
                  onClick={() => edit(() => removeSurfacePart(graph, part))}
                >
                  {t("removePart")}
                </button>
              )}
              {mode === "route" && (
                <button
                  className="btn sm"
                  disabled={!start}
                  onClick={() => {
                    setStart(null);
                    setPoints([]);
                  }}
                >
                  {t("cancelRoute")}
                </button>
              )}
            </fieldset>
            {readConductors(graph)
              .filter((c) => "mount" in c.params && c.params.mount)
              .map((c) => (
                <button
                  key={c.node.id}
                  className="btn sm"
                  disabled={!canEdit}
                  onClick={() => edit(() => removeSurfaceTrace(graph, c.node.id))}
                >
                  {t("removeTrace")} · {c.node.id}
                </button>
              ))}
            {checks && (
              <div role="status">
                {checks.length ? (
                  <ul>
                    {checks.map((issue, i) => (
                      <li key={i}>{issue.message}</li>
                    ))}
                  </ul>
                ) : (
                  t("clear")
                )}
              </div>
            )}
            {(error || sourceError || preview.error) && (
              <p role="alert" style={{ color: "#f0a293" }}>
                {error || sourceError || preview.error}
              </p>
            )}
          </aside>
        );
        if (rightTarget === undefined) return side;
        return rightTarget ? createPortal(side, rightTarget) : null;
      })()}
      </div>
    </div>
  );
}

function curvedPath(chart: UnwrapChart, trim: PlanarTrim): string {
  const xy = (p: [number, number]) => paramToDomain(chart, p[0], p[1]).join(",");
  return trim.loops
    .map((loop) => {
      let path = "";
      for (const segment of loop) {
        if (segment.kind === "line") {
          if (!path) path = `M ${xy(segment.from)}`;
          path += ` L ${xy(segment.to)}`;
        } else {
          const at = (angle: number): [number, number] => [
            segment.center[0] + segment.radius * Math.cos(angle),
            segment.center[1] + segment.radius * Math.sin(angle),
          ];
          if (!path) path = `M ${xy(at(segment.startAngle))}`;
          const count = Math.max(1, Math.ceil(Math.abs(segment.sweep) / Math.PI));
          const clockwise = segment.sweep > 0 !== Boolean(chart.placement?.mirror);
          for (let i = 1; i <= count; i++)
            path += ` A ${segment.radius} ${segment.radius} 0 0 ${clockwise ? 1 : 0} ${xy(at(segment.startAngle + (segment.sweep * i) / count))}`;
        }
      }
      return path + " Z";
    })
    .join(" ");
}
