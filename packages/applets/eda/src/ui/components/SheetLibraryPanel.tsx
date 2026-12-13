import { useState } from "react";
import type { LibSymbol } from "../../lib/model/sch-doc";
import { addLibraryPart, libraryBeside, readSymbolLibrary } from "../../model/schematic/library-authoring";
import type { createSheetEditor } from "../lib/sheet-editor";
import { FolderOpen, Library } from "lucide-react";
import { AddIcon } from "@commandagi/ui";
import { FileField, IconAction } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages";

/**
 * A library is chosen from this computer, or opened from the drive by its path from the circuit's file. A part added
 * from a library in the drive names that file (`library`), so a circuit in code can name the symbol by its ref. In a
 * circuit in code a library chosen on this computer is written beside the circuit under its own name, so it is named
 * the same way.
 */
export default function SheetLibraryPanel({
  editor,
  canEdit,
  onChoose,
  readSibling,
  writeSibling,
  code = false,
}: {
  editor: ReturnType<typeof createSheetEditor>;
  canEdit: boolean;
  onChoose(part: string): void;
  readSibling?: (path: string) => Promise<ArrayBuffer | Uint8Array | string | null | undefined>;
  writeSibling?: (name: string, data: Blob | Uint8Array | string, mime?: string) => Promise<unknown>;
  code?: boolean;
}) {
  const t = useTranslations("editors.eda.sheetLibrary");
  const [library, setLibrary] = useState(new Map<string, LibSymbol>());
  const [name, setName] = useState("");
  /** The library's path from the circuit's file, when it was opened from the drive. */
  const [libraryPath, setLibraryPath] = useState<string | undefined>(undefined);
  const [drivePath, setDrivePath] = useState("");
  const opened = (text: string, file: string, path: string | undefined) => {
    const symbols = readSymbolLibrary(text);
    setLibrary(symbols);
    setName(file.split("/").pop()!.replace(/\.kicad_sym$/i, ""));
    setLibraryPath(path);
    setSymbol(symbols.keys().next().value ?? "");
    setStyle(1);
    setError("");
  };
  const [symbol, setSymbol] = useState("");
  const [style, setStyle] = useState(1);
  const [error, setError] = useState("");
  const selected = library.get(symbol);
  const openPath = async () => {
    const path = drivePath.trim();
    if (!path || !readSibling) return;
    try {
      const raw = await readSibling(path);
      if (raw == null) throw new Error(t("notFound", { path }));
      opened(typeof raw === "string" ? raw : new TextDecoder().decode(raw), path, path);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const styles = [
    ...new Set(
      [...(selected?.pins ?? []), ...(selected?.graphics ?? [])]
        .map((p) => p.style)
        .filter((s) => s > 0),
    ),
  ].sort();
  return (
    <fieldset disabled={!canEdit}>
      <label title={t("title")}>
        {t("fileShort")}
        <FileField
          accept=".kicad_sym"
          label={t("file")}
          name={name ? `${name}.kicad_sym` : undefined}
          onFile={async (file) => {
            try {
              const text = await file.text();
              if (!code || !writeSibling) {
                // A document that is not code holds the symbol's copy itself: nothing is written beside it.
                opened(text, file.name, undefined);
              } else {
                // Beside the circuit under its own name, so the code names the library by a path, as it names one in
                // the drive.
                const placed = await libraryBeside({
                  fileName: file.name,
                  text,
                  read: (path) => readSibling?.(path) ?? Promise.resolve(null),
                  write: writeSibling,
                });
                if (placed.exists) throw new Error(t("footprintExists", { path: placed.path }));
                opened(text, placed.library, placed.path);
              }
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      </label>
      {readSibling && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void openPath();
          }}
        >
          <label title={t("driveTitle")}>
            {t("driveShort")}
            <span className="eda-value-act">
            <input
              type="text"
              aria-label={t("drive")}
              placeholder="Device.kicad_sym"
              value={drivePath}
              onChange={(event) => setDrivePath(event.target.value)}
            />
            <IconAction label={t("open")} disabled={!drivePath.trim()} onClick={() => void openPath()}>
              <FolderOpen size={14} />
            </IconAction>
            </span>
          </label>
        </form>
      )}
      {library.size > 0 && (
        <>
          <label>
            {t("symbol")}
            <span className="eda-value-act">
            <select
              aria-label={t("symbol")}
              value={symbol}
              onChange={(event) => {
                setSymbol(event.target.value);
                setStyle(1);
              }}
            >
              {[...library.keys()].map((key) => (
                <option key={key}>{key}</option>
              ))}
            </select>
            <IconAction label={t("add")} disabled={!selected} onClick={() => {
              if (!selected) return;
              try {
                let id = "";
                editor.edit((graph) => {
                  const added = addLibraryPart(graph, selected, name, style, libraryPath);
                  id = added.part;
                  return added.graph;
                });
                onChoose(id);
                setError("");
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            }}>
              <AddIcon glyph={({ size }) => <Library size={size} strokeWidth={1.75} />} size={16} />
            </IconAction>
            </span>
          </label>
          {styles.length > 1 && (
            <label>
              {t("style")}
              <select
                aria-label={t("style")}
                value={style}
                onChange={(event) => setStyle(Number(event.target.value))}
              >
                {styles.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
