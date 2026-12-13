"use client";
/**
 * THE VECTOR 2D APP'S ENTRY (docs/wave-g.md §4 and owner decision 2). The file decides the mode it opens in:
 *
 *   `.nest.tsx`   nest    flat parts nested on sheets for a beam or a router, emitted as G-code or SVG
 *                         (`../nest/NestEditor`, engines in `@commandagi/fab/nest/*`)
 *   otherwise     draw    the drawing (`./DrawEditor`: vector and diagram modes over one graph; an image opened
 *                         here is imported)
 *
 * There is no fabrication editor: nesting of flat parts is this app's mode; CAM and slicing are the 3D app's.
 */
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import DrawEditor from "./DrawEditor.js";
import NestEditor from "../nest/NestEditor.js";

/** The mode a vector file opens in (pure): `nest` | `draw`. */
export function vectorModeOf(fileName: string | undefined, mode?: string): "nest" | "draw" {
  if (mode === "nest") return "nest";
  return /\.nest\.(tsx|jsx|py|rs)$/i.test(fileName ?? "") ? "nest" : "draw";
}

export default function DrawApp(props: EditorSurfaceProps) {
  return vectorModeOf(props.fileName, props.mode) === "nest" ? <NestEditor {...props} /> : <DrawEditor {...props} />;
}
