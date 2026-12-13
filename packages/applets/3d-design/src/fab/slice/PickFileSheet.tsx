"use client";
/**
 * CHOOSING A FILE — the mesh that gets sliced, or the design a print is recorded against.
 *
 * One dialog, two roles, because they are the same act over the same Drive with a different filter and
 * a different sentence explaining what the file is FOR. Splitting them into two components would have
 * duplicated the listing, the empty state and the failure state to vary two strings.
 *
 * ## The design role marks a name match; it never picks one
 *
 * Exporting `bracket.stl` from `bracket.3d.tsx` is the normal way a mesh comes to exist, so the matching
 * stem is worth SURFACING — it is almost always the right answer and finding it in a long list is
 * tedious. It is not worth ASSUMING. A run pinned to the wrong design produces a record that opens,
 * renders, and lies about which part it is a recording of, and nothing downstream can tell. So the
 * match is a label on a row somebody still has to press.
 */
import { useEffect, useState } from "react";
import { Icons, Sheet } from "@commandagi/ui";
import type { RefFileMeta, RefScope } from "@commandagi/document/references";
import { isRecordableDesign, isSliceableMesh, stemOf, type SliceDocRef } from "@commandagi/fab/slice/doc";
import { useTranslations } from "./messages";

export type PickRole = "mesh" | "design" | "program";

/** A G-code program a machine can be handed, from the files. */
const isProgram = (name: string) => /\.(gcode|gco|g|nc|ngc|tap)$/i.test(name);

export interface PickFileSheetProps {
  /** The role being filled, or null when the dialog is closed. */
  role: PickRole | null;
  onClose: () => void;
  /** The mesh already chosen — used to mark the design whose name matches it. */
  meshName?: string | null;
  listFiles?: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  onPick: (role: PickRole, ref: SliceDocRef) => void;
}

export function PickFileSheet({ role, onClose, meshName, listFiles, onPick }: PickFileSheetProps) {
  const t = useTranslations("editors.slice.pickFileSheet");
  const [files, setFiles] = useState<RefFileMeta[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!role || !listFiles) return;
    let live = true;
    setFiles(null);
    setError(null);
    const accept = role === "mesh" ? isSliceableMesh : role === "program" ? isProgram : isRecordableDesign;
    // `owner`, not `folder`: a part is exported wherever it was modelled, and a picker that only saw
    // this document's own directory would be empty the first time almost anybody opened it — which
    // reads as "nothing works", not as "look somewhere else".
    listFiles("owner")
      .then((all) => {
        if (live) setFiles(all.filter((f) => accept(f.name)));
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [role, listFiles]);

  const meshStem = meshName ? stemOf(meshName).toLowerCase() : null;

  return (
    <Sheet
      open={role !== null}
      onClose={onClose}
      title={role === "design" ? t("designTitle") : role === "program" ? t("programTitle") : t("meshTitle")}
      closeLabel={t("close")}
      size="md"
    >
      <p className="text-muted text-[13px] leading-5">
        {role === "design" ? t("designIntro") : role === "program" ? t("programIntro") : t("meshIntro")}
      </p>

      {!listFiles && <p className="text-muted mt-4 text-[13px]">{t("noDrive")}</p>}
      {listFiles && error && (
        <p className="text-bad mt-4 text-[13px] leading-5" role="alert">
          {t("listFailed", { error })}
        </p>
      )}
      {listFiles && !error && files === null && (
        <p className="text-muted mt-4 text-[13px]">{t("scanning")}</p>
      )}
      {files?.length === 0 && (
        <p className="text-muted mt-4 text-[13px] leading-5">
          {role === "design" ? t("designEmpty") : role === "program" ? t("programEmpty") : t("meshEmpty")}
        </p>
      )}

      {files && files.length > 0 && (
        <ul className="border-line mt-4 divide-y divide-[var(--line)] rounded-md border">
          {files.map((f) => {
            const matches = role === "design" && meshStem === stemOf(f.name).toLowerCase();
            return (
              <li key={f.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (role) onPick(role, { fileId: f.id, name: f.name });
                    onClose();
                  }}
                  className="hover:bg-panel-2 flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left"
                >
                  <Icons.Box className="text-muted h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="text-text block truncate text-[14px]">{f.name}</span>
                    <span className="text-muted block truncate text-[12px]">
                      {matches ? t("matchesMesh") : f.path}
                    </span>
                  </span>
                  <Icons.ChevronRight className="text-muted h-4 w-4 shrink-0" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}
