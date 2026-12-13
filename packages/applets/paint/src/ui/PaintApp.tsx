"use client";
/**
 * THE ONE BITMAP 2D APP'S ENTRY (docs/wave-g.md §4 and owner decision 4: photo folds into paint). The file decides
 * the mode it opens in:
 *
 *   `.paint.tsx`            paint   the brush-stroke layer stack (`./PaintEditor`)
 *   `.img.tsx`, an image    photo   adjustment layers, photographic filters, masks (`../photo/ui/PhotoEditor`);
 *                                   an ordinary image opens as an import, so its first save is an `.img.tsx` beside it
 *
 * The shell's `mode` (apps.json `opens` rows) names it when the host passes one; the extension decides otherwise.
 */
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import PaintEditor from "./PaintEditor";
import PhotoEditor from "../photo/ui/PhotoEditor";

/** The mode a bitmap file opens in (pure): `photo` | `paint`. */
export function bitmapModeOf(fileName: string | undefined, mode?: string): "photo" | "paint" {
  if (mode === "photo" || mode === "paint") return mode;
  return /\.paint\.(tsx|jsx|py|rs)$/i.test(fileName ?? "") ? "paint" : "photo";
}

export default function PaintApp(props: EditorSurfaceProps) {
  return bitmapModeOf(props.fileName, props.mode) === "photo" ? <PhotoEditor {...props} /> : <PaintEditor {...props} />;
}
