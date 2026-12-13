import { LayerStackRefusal } from "../../model/layer-planes";
import { datumElevations, UNIT_MM, type LayerStack } from "../../model/layer-stack";
import type { PadView } from "./types";

/**
 * Millimetre-scale layer positions used by both the renderer and its tests.
 *
 * A declared cross-section determines the actual outer foil and mask positions. Without one, the
 * preview is nominal geometry; it is not a measurement of a manufactured board.
 */
export interface BoardLayerStack {
  thickness: number;
  copperThickness: number;
  maskThickness: number;
  topCopperThickness: number;
  bottomCopperThickness: number;
  topMaskThickness: number;
  bottomMaskThickness: number;
  bottomCopperZ: number;
  bottomMaskZ: number;
  topCopperZ: number;
  topMaskZ: number;
}

export function deriveBoardLayerStack(
  boardThickness: number,
  declared?: LayerStack,
): BoardLayerStack {
  if (declared) {
    const elevations = datumElevations(declared);
    const mm = UNIT_MM[declared.units];
    const layer = (name: string) => {
      const index = declared.layers.findIndex((candidate) => candidate.name === name);
      const source = declared.layers[index];
      const z = elevations[index]?.offsetMm;
      if (!source || z == null || source.thickness == null) return null;
      return { bottom: z, thickness: source.thickness * mm };
    };
    const top = layer("F.Cu");
    const bottom = layer("B.Cu");
    if (!top || !bottom)
      throw new LayerStackRefusal(
        "The PCB cross-section must locate and state the thickness of both outer copper layers (F.Cu and B.Cu).",
        declared.id,
        ["F.Cu", "B.Cu"],
      );
    // Keep the substrate's bottom at zero; the datum plane is the bottom foil's bottom face.
    const datum = -bottom.bottom - bottom.thickness;
    const topMask = layer("F.Mask");
    const bottomMask = layer("B.Mask");
    return {
      thickness: top.bottom + datum,
      copperThickness: bottom.thickness,
      maskThickness: bottomMask?.thickness ?? 0,
      topCopperThickness: top.thickness,
      bottomCopperThickness: bottom.thickness,
      topMaskThickness: topMask?.thickness ?? 0,
      bottomMaskThickness: bottomMask?.thickness ?? 0,
      bottomCopperZ: bottom.bottom + datum + bottom.thickness / 2,
      topCopperZ: top.bottom + datum + top.thickness / 2,
      bottomMaskZ: bottomMask
        ? bottomMask.bottom + datum + bottomMask.thickness / 2
        : bottom.bottom + datum,
      topMaskZ: topMask
        ? topMask.bottom + datum + topMask.thickness / 2
        : top.bottom + datum + top.thickness,
    };
  }
  const thickness = boardThickness > 0 ? boardThickness : 1.6;
  const copperThickness = 0.035;
  const maskThickness = 0.018;
  return {
    thickness,
    copperThickness,
    maskThickness,
    topCopperThickness: copperThickness,
    bottomCopperThickness: copperThickness,
    topMaskThickness: maskThickness,
    bottomMaskThickness: maskThickness,
    bottomCopperZ: -copperThickness / 2,
    bottomMaskZ: -copperThickness - maskThickness / 2,
    topCopperZ: thickness + copperThickness / 2,
    topMaskZ: thickness + copperThickness + maskThickness / 2,
  };
}

export type PadSurfaceShape = "circle" | "oval" | "roundrect" | "rect";

export interface PadRenderProfile {
  cx: number;
  cy: number;
  rotation: number;
  width: number;
  height: number;
  shape: PadSurfaceShape;
  cornerRadius: number;
  top: boolean;
  bottom: boolean;
  plated: boolean;
  drillWidth: number;
  drillHeight: number;
}

export function derivePadRenderProfile(pad: PadView): PadRenderProfile {
  const width = Math.max(pad.size.w, 0.05);
  const height = Math.max(pad.size.h, 0.05);
  const shape: PadSurfaceShape =
    pad.shape === "circle"
      ? "circle"
      : pad.shape === "oval"
        ? "oval"
        : pad.shape === "roundrect"
          ? "roundrect"
          : "rect";
  const maxCorner = Math.min(width, height) / 2;
  const cornerRadius =
    shape === "circle" || shape === "oval"
      ? maxCorner
      : shape === "roundrect"
        ? Math.max(0.03, Math.min(maxCorner, maxCorner * (pad.roundrectRatio ?? 0.25)))
        : Math.min(0.025, maxCorner);
  const top = pad.layers.some((layer) => layer === "F.Cu" || layer === "*.Cu");
  const bottom = pad.layers.some((layer) => layer === "B.Cu" || layer === "*.Cu");
  return {
    cx: pad.at.x,
    cy: -pad.at.y,
    rotation: (-pad.rot * Math.PI) / 180,
    width,
    height,
    shape,
    cornerRadius,
    top,
    bottom,
    plated: pad.padType !== "np_thru_hole",
    drillWidth: Math.max(0, pad.drill?.w ?? 0),
    drillHeight: Math.max(0, pad.drill?.h ?? pad.drill?.w ?? 0),
  };
}

export interface Bounds3D {
  centerX: number;
  centerY: number;
  spanX: number;
  spanY: number;
  span: number;
}

/** Normalize a document bbox for stable camera and floor framing. */
export function deriveBoardBounds(bbox: {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}): Bounds3D {
  const spanX = Math.max(1, bbox.maxX - bbox.minX);
  const spanY = Math.max(1, bbox.maxY - bbox.minY);
  return {
    centerX: (bbox.minX + bbox.maxX) / 2,
    centerY: -(bbox.minY + bbox.maxY) / 2,
    spanX,
    spanY,
    span: Math.max(10, spanX, spanY),
  };
}
