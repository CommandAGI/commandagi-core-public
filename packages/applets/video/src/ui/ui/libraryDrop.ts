"use client";
// A project media item dragged from the Project panel onto the timeline or the program monitor. The drag carries the
// item's id in the project (`MEDIA_DRAG_TYPE`); a drop adds a clip of it.
import type { DragEvent } from "react";

export const MEDIA_DRAG_TYPE = "application/x-commandagi-video-media";

export function setMediaDragData(e: DragEvent, assetId: string): void {
  e.dataTransfer.setData(MEDIA_DRAG_TYPE, assetId);
  e.dataTransfer.effectAllowed = "copy";
}

/** The project media id a drag carries, or null. */
export function readMediaDragData(dt: DataTransfer | null): string | null {
  return dt?.getData(MEDIA_DRAG_TYPE) || null;
}
