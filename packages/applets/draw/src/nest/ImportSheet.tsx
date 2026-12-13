"use client";
/**
 * IMPORTING PARTS — one path, two doors.
 *
 * The path is `../svg`: an SVG document becomes closed outlines in millimetres, with holes, with arcs,
 * and with an explicit statement of what unit it had to assume. The two doors are the DRIVE (files this
 * account already has, which is where a part exported from Draw or from a CAD tool lands) and the
 * DEVICE (a file picker, for the SVG that is on the machine in front of you). They are two ways of
 * getting the same bytes to the same parser — not two importers, which is what "one properly rather
 * than three badly" means in practice.
 *
 * What is deliberately NOT here: a raster trace, a 3D face picker, and a DXF reader. Each is a real
 * feature and none of them is this one, and a half-working version of any of them would be a button
 * that produces wrong geometry on a Tuesday.
 *
 * The report after an import is not decoration. `importSvgParts` returns what it SKIPPED and what unit
 * it assumed, and both change what comes off the machine — a dropped open path is a part you do not
 * have, and a wrong unit is every part at 26% size. So both are shown, and the unit assumption stays
 * attached to the part in the rail afterwards.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Icons, Sheet } from "@commandagi/ui";
import type { RefFileMeta, RefScope } from "@commandagi/document/references";
import { importSvgParts, type SvgPart } from "@commandagi/fab/nest/svg";
import { useTranslations } from "./messages.js";

/** What one import produced, ready for the editor to turn into document parts. */
export interface ImportedParts {
  file: string;
  parts: SvgPart[];
  assumedUnit: "mm" | "px96";
  skipped: { what: string; count: number }[];
}

export interface ImportSheetProps {
  open: boolean;
  onClose: () => void;
  /** Drive listing, from `EditorSurfaceProps.listFiles`. Absent outside a Drive-backed host. */
  listFiles?: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  readFileById?: (id: string) => Promise<ArrayBuffer | null>;
  onImported: (result: ImportedParts) => void;
}

const isSvg = (name: string) => name.toLowerCase().endsWith(".svg");

export function ImportSheet({
  open,
  onClose,
  listFiles,
  readFileById,
  onImported,
}: ImportSheetProps) {
  const t = useTranslations("editors.nest.importSheet");
  const [files, setFiles] = useState<RefFileMeta[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !listFiles) return;
    let live = true;
    setFiles(null);
    setListError(null);
    // `owner` rather than `folder`: parts are drawn wherever they were drawn, and a picker that only
    // saw the nest file's own directory would be empty for almost everyone the first time they opened
    // it — which reads as "importing is broken", not as "look somewhere else".
    listFiles("owner")
      .then((all) => {
        if (live) setFiles(all.filter((f) => isSvg(f.name)));
      })
      .catch((err: unknown) => {
        if (live) setListError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [open, listFiles]);

  const ingest = useCallback(
    (name: string, text: string) => {
      const result = importSvgParts(text);
      if (!result.parts.length) {
        setError(t("noParts", { file: name }));
        return;
      }
      onImported({
        file: name,
        parts: result.parts,
        assumedUnit: result.assumedUnit,
        skipped: result.skipped,
      });
      onClose();
    },
    [onClose, onImported, t],
  );

  const fromDrive = useCallback(
    async (meta: RefFileMeta) => {
      if (!readFileById) return;
      setBusy(true);
      setError(null);
      try {
        const bytes = await readFileById(meta.id);
        if (!bytes) throw new Error(t("readFailed", { file: meta.name }));
        ingest(meta.name, new TextDecoder().decode(bytes));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [ingest, readFileById, t],
  );

  const fromDevice = useCallback(
    async (file: File) => {
      setBusy(true);
      setError(null);
      try {
        ingest(file.name, await file.text());
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [ingest],
  );

  return (
    <Sheet open={open} onClose={onClose} title={t("title")} closeLabel={t("close")} size="md">
      <p className="text-muted text-[13px] leading-5">{t("intro")}</p>

      <div className="mt-4">
        <Button
          size="md"
          variant="secondary"
          className="w-full"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Icons.Download className="h-4 w-4" />
          {t("fromDevice")}
        </Button>
        <input
          ref={input}
          type="file"
          accept=".svg,image/svg+xml"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Reset first: picking the SAME file twice must fire again, and it will not if the input
            // still holds it.
            e.target.value = "";
            if (file) void fromDevice(file);
          }}
        />
      </div>

      <h3 className="text-text mt-6 text-[13px] font-semibold uppercase tracking-wide">
        {t("fromDrive")}
      </h3>

      {!listFiles && <p className="text-muted mt-2 text-[13px]">{t("noDrive")}</p>}
      {listFiles && listError && <p className="text-bad mt-2 text-[13px]">{listError}</p>}
      {listFiles && !listError && files === null && (
        <p className="text-muted mt-2 text-[13px]">{t("scanning")}</p>
      )}
      {listFiles && files?.length === 0 && (
        <p className="text-muted mt-2 text-[13px] leading-5">{t("driveEmpty")}</p>
      )}
      {files && files.length > 0 && (
        <ul className="border-line mt-2 divide-y divide-[var(--line)] rounded-md border">
          {files.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                disabled={busy || !readFileById}
                onClick={() => void fromDrive(f)}
                className="hover:bg-panel-2 flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left disabled:opacity-50"
              >
                <Icons.FileText className="text-muted h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="text-text block truncate text-[14px]">{f.name}</span>
                  <span className="text-muted block truncate text-[12px]">{f.path}</span>
                </span>
                <Icons.ChevronRight className="text-muted h-4 w-4 shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p className="text-bad mt-4 text-[13px] leading-5" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}
