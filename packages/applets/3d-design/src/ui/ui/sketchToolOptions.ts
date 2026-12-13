/**
 * A sketch tool's options handed to the store the canvas reads while it draws: its way to draw (`mode`), a polygon's
 * sides, the corner tools' distances, and every other number as `<tool>.<option>` (a conic's rho, a divide's pieces, a
 * chamfer's angle). One door for every surface that shows a tool's options (the workbench's options bar, VibeCAD's
 * sketch panel), so a tool reads the same values whichever surface set them.
 */
import type { SketchTool } from "../store/document";

interface ToolOptionsStore {
  setSketchToolMode: (tool: SketchTool, mode: string) => void;
  setSketchPolygonSides: (n: number) => void;
  setSketchCorner: (patch: Partial<{ radius: number; cut: number; cut2: number }>) => void;
  setSketchToolValue: (key: string, value: number) => void;
  setSketchToolString: (key: string, value: string) => void;
}

export function applySketchToolOptions(store: ToolOptionsStore, tool: string, options: Record<string, unknown>): void {
  const t = tool as SketchTool;
  if (typeof options.mode === "string") store.setSketchToolMode(t, options.mode);
  if (t === "polygon" && typeof options.sides === "number") store.setSketchPolygonSides(options.sides);
  if (t === "fillet" && typeof options.radius === "number") store.setSketchCorner({ radius: options.radius });
  if (t === "chamfer") {
    const d = typeof options.distance === "number" ? options.distance : undefined;
    // An equal-distance chamfer cuts both lines by the one distance.
    const d2 = options.mode === "equal" ? d : typeof options.distance2 === "number" ? options.distance2 : undefined;
    store.setSketchCorner({ ...(d !== undefined ? { cut: d } : {}), ...(d2 !== undefined ? { cut2: d2 } : {}) });
  }
  for (const [key, v] of Object.entries(options)) {
    if (typeof v === "number") store.setSketchToolValue(`${t}.${key}`, v);
    else if (typeof v === "string" && key !== "mode") store.setSketchToolString(`${t}.${key}`, v);
  }
}
