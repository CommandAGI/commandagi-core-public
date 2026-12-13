/**
 * THE TYPEFACES THE TEXT TOOL OFFERS, and the way a person adds one of their own: the bundled faces (model/sketch/fonts.ts),
 * every font file in the design's folder, and the files the document's texts already name. A face added is a font file
 * written into the design's folder through the host (`writeSibling`: a Drive folder, or the browser-kept design's), after
 * it has parsed as a face, so a text never names a file nothing can draw. One door for every surface that shows the Text
 * tool's options (the workbench's options bar, VibeCAD's sketch panel).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useDocumentStore } from "../store/context";
import { FONT_FILE_ENDINGS, SKETCH_FONTS, isFontFile, parseFontFile } from "../model/sketch/fonts";

export interface FontChoice {
  value: string;
  label: string;
}

/** What a file picker for a font accepts. */
export const FONT_FILE_ACCEPT = FONT_FILE_ENDINGS.join(",");

/** The font files the document's texts name, in order, once each. */
function namedFiles(features: Record<string, { type: string; sketch?: { texts?: Record<string, { font: string }> } }>): string {
  const out = new Set<string>();
  for (const f of Object.values(features)) {
    if (f.type !== "sketch") continue;
    for (const t of Object.values(f.sketch?.texts ?? {})) if (isFontFile(t.font)) out.add(t.font);
  }
  return [...out].join("\n");
}

export function useSketchFonts(): { choices: FontChoice[]; canAdd: boolean; addFont: (file: File) => Promise<string> } {
  const useStore = useDocumentStore();
  // A string, so the list is the same while the texts name the same files.
  const named = useStore((s) => namedFiles(s.doc.features as never));
  const [listed, setListed] = useState<string[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  useEffect(() => {
    const list = useStore.hostBridge.get()?.listFolder;
    if (!list) return;
    let live = true;
    list(".")
      .then((names) => live && setListed((names ?? []).filter(isFontFile).sort()))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [useStore]);
  const choices = useMemo(() => {
    const files = [...new Set([...listed, ...(named ? named.split("\n") : []), ...added])];
    return [...SKETCH_FONTS.map((f) => ({ value: f.id, label: f.name })), ...files.map((f) => ({ value: f, label: f }))];
  }, [listed, named, added]);
  const canAdd = !!useStore.hostBridge.get()?.writeSibling;
  const addFont = useCallback(
    async (file: File): Promise<string> => {
      const write = useStore.hostBridge.get()?.writeSibling;
      if (!write) throw new Error("this design's folder cannot be written here, so no font can be added to it");
      // The file's own name, in the design's folder: a text names it as a ref from there.
      const name = file.name.replace(/[\\/]/g, "_");
      if (!isFontFile(name)) throw new Error(`${name} is not a font file: a typeface is a ${FONT_FILE_ENDINGS.join(", ")} file`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      await parseFontFile(name, bytes);
      await write(name, bytes, "application/octet-stream");
      setAdded((a) => (a.includes(name) ? a : [...a, name]));
      return name;
    },
    [useStore],
  );
  return { choices, canAdd, addFont };
}
