/**
 * The shell's library in an editor's tab (docs/regions.md § the library): the files of the folders `library.folders`
 * names, filtered to the endings the editor takes. A tile drags its file's address (`LIBRARY_DRAG_TYPE`); the editor's
 * drop target reads it with {@link useLibraryDrop} and writes a ref to the file into the document's code
 * (`refTo(address)`), never a copy.
 */
import { useCallback, useEffect, useRef, type DragEvent } from "react";
import { LIBRARY_DRAG_TYPE } from "../../../domain/world/library.js";
import type { EditorSurfaceProps } from "../contract";

export { LIBRARY_DRAG_TYPE };

/** Draw the library into a div. Shows `unavailable` where the host has no library (`mountLibrary` absent). */
export function ShellLibrary({
  mount,
  accepts,
  onInsert,
  hide,
  unavailable,
  className,
}: {
  mount?: EditorSurfaceProps["mountLibrary"];
  /** The endings the editor takes, with the dot (`.svg`, `.kicad_sym`, `.draw.tsx`). */
  accepts: readonly string[];
  /** Enter or a double click on a file tile. */
  onInsert?: (address: string) => void;
  /** A file the library does not offer (the open document itself). */
  hide?: (address: string) => boolean;
  unavailable?: string;
  className?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  // The callbacks change on each render; the library is mounted once per `mount` and `accepts`.
  const insert = useRef(onInsert);
  insert.current = onInsert;
  const hidden = useRef(hide);
  hidden.current = hide;
  const key = accepts.join(" ");
  useEffect(() => {
    if (!mount || !el.current) return;
    return mount(el.current, {
      accepts: key.split(" ").filter(Boolean),
      onInsert: (address) => insert.current?.(address),
      hide: (address) => hidden.current?.(address) ?? false,
    });
  }, [mount, key]);
  if (!mount) return unavailable ? <div className="muted p-2 text-xs">{unavailable}</div> : null;
  return <div ref={el} className={className ?? "shell-library"} />;
}

/**
 * A drop target for library tiles: `onDragOver` takes a tile (link), `onDrop` gives its address and the drop point
 * to `place`. A drag that carries no tile is left to the target's other handlers.
 */
export function useLibraryDrop(
  place: (address: string, at: { clientX: number; clientY: number }) => void,
  enabled = true,
): { onDragOver: (e: DragEvent) => boolean; onDrop: (e: DragEvent) => boolean } {
  const onDragOver = useCallback(
    (e: DragEvent) => {
      if (!enabled || !e.dataTransfer.types.includes(LIBRARY_DRAG_TYPE)) return false;
      e.preventDefault();
      e.dataTransfer.dropEffect = "link";
      return true;
    },
    [enabled],
  );
  const onDrop = useCallback(
    (e: DragEvent) => {
      if (!enabled) return false;
      const address = e.dataTransfer.getData(LIBRARY_DRAG_TYPE);
      if (!address) return false;
      e.preventDefault();
      e.stopPropagation();
      place(address, { clientX: e.clientX, clientY: e.clientY });
      return true;
    },
    [enabled, place],
  );
  return { onDragOver, onDrop };
}

/** The file name at the end of an address or a ref. */
export const libraryName = (address: string) => address.split("/").pop() ?? address;
