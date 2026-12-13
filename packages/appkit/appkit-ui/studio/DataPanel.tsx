"use client";

/**
 * The **Data** tab of every experiment studio: the shell's library (docs/regions.md § the library), showing the files
 * of the folders `library.folders` names that this studio reads (`definition.data.exts`), above the datasets the
 * experiment names. A tile inserted here (Enter, a double click) or dropped on the studio is named by its ref in the
 * experiment's code; the file is read where it is, never copied.
 */
import { useTranslations } from "../messages";
import { ShellLibrary, libraryName } from "../_shared/ShellLibrary";
import type { EditorSurfaceProps } from "../contract";

export { useLibraryDrop } from "../_shared/ShellLibrary";

/** What a studio's host gives its Data tab: the library, and the datasets its document names by ref. */
export interface StudioLibrary {
  mount?: EditorSurfaceProps["mountLibrary"];
  /** The refs the experiment names as its datasets (paths from the document's folder, or addresses). */
  refs: readonly string[];
  /** Name the file at `address` in the experiment's code. Absent where the experiment is read-only. */
  add?: (address: string) => void;
  /** A ref's bytes, read where the file is; null when it cannot be read. */
  read: (ref: string) => Promise<ArrayBuffer | null>;
}

export function DataPanel({ library, exts }: { library?: StudioLibrary; exts: readonly string[] }) {
  const t = useTranslations("editors.kit.studio.dataPanel");
  const refs = library?.refs ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      {refs.length > 0 && (
        <section aria-label={t("named")} className="studio-datasets">
          <h3 className="text-muted text-[11px] font-semibold uppercase tracking-wider">{t("named")}</h3>
          <ul className="mt-1 flex flex-col gap-0.5 text-xs">
            {refs.map((ref) => (
              <li key={ref} className="text-text-strong truncate" title={ref}>
                {libraryName(ref)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <ShellLibrary
        mount={library?.mount}
        accepts={exts.map((e) => `.${e.replace(/^\./, "")}`)}
        onInsert={library?.add}
        unavailable={t("unavailable")}
        className="min-h-0 flex-1"
      />
    </div>
  );
}
