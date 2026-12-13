"use client";

// Generic, registry-driven "Import…" sheet for the EDA editor.
//
// It lists the user's Drive files, lets them pick one, then offers EVERY importer that can turn that
// file's kind into an EDA schematic (`importersFor(kind, "eda")` from the app-eda importer
// registry). Picking an importer runs its `convert` (in-browser — e.g. the tscircuit compiler) and
// hands the resulting `.kicad_sch` text back to the editor to write + open. It is deliberately NOT
// hardcoded to tscircuit: any future `registerImporter({ to: "eda" })` (a drawing → symbol, etc.) shows up
// here automatically.

import { useEffect, useMemo, useState } from "react";
import { Sheet, Button } from "@commandagi/ui";
import {
  importersFor,
  type ImporterDef,
  type RefFileMeta,
  type RefScope,
} from "@commandagi/document/references";
import { useTranslations } from "../../messages";

interface Props {
  open: boolean;
  onClose: () => void;
  /** List Drive files (the host's `props.listFiles`). */
  listFiles: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  /** Read a Drive file's bytes by id (the host's `props.readFileById`). */
  readFileById: (id: string) => Promise<ArrayBuffer | null>;
  /** Called with the converted `.kicad_sch` text + a suggested name once an import succeeds. */
  onImported: (schText: string, suggestedName: string) => Promise<void> | void;
}

type Phase = "pick" | "running" | "error";

/**
 * Importer registry ids → catalog key suffix under `importer.*`, for `ImporterDef.label` (data
 * authored in `ui/importers/*.ts`, a plain module with no React/hook context of its own — see
 * `packages/applets/eda/src/messages.ts`). An id with no entry here still renders fine (its raw English
 * label), so a future `registerImporter({ to: "eda" })` never breaks this sheet — it just ships
 * untranslated until its own entry lands here.
 */
const IMPORTER_LABEL_SUFFIX: Record<string, string> = {
  tscircuit: "tscircuit",
};

export default function ImportSheet({ open, onClose, listFiles, readFileById, onImported }: Props) {
  const t = useTranslations("editors.eda.importSheet");
  const [files, setFiles] = useState<RefFileMeta[] | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("pick");
  const [error, setError] = useState<string | null>(null);
  const [runningImporter, setRunningImporter] = useState<string | null>(null);

  // Load the file list when the sheet opens.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setFiles(null);
    setListErr(null);
    setSelectedId(null);
    setPhase("pick");
    setError(null);
    (async () => {
      try {
        const all = await listFiles("owner");
        if (!alive) return;
        // Only files for which at least one EDA importer exists are worth showing.
        const importable = all.filter((f) => importersFor(f.type, "eda").length > 0);
        setFiles(importable);
      } catch (e) {
        if (alive) setListErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, listFiles]);

  const selected = useMemo(
    () => files?.find((f) => f.id === selectedId) ?? null,
    [files, selectedId],
  );
  const importers: ImporterDef[] = useMemo(
    () => (selected ? importersFor(selected.type, "eda") : []),
    [selected],
  );

  async function run(imp: ImporterDef) {
    if (!selected) return;
    setPhase("running");
    setRunningImporter(imp.id);
    setError(null);
    try {
      const buf = await readFileById(selected.id);
      if (!buf) throw new Error(t("errors.cannotReadFile"));
      const out = await imp.convert(buf, {
        fileName: selected.name,
        readFile: (id: string) => readFileById(id),
      });
      const text = typeof out === "string" ? out : new TextDecoder().decode(out as ArrayBuffer);
      const stem = selected.name.replace(/\.[^.]+$/, "");
      await onImported(text, `${stem}.kicad_sch`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase("error");
    } finally {
      setRunningImporter(null);
    }
  }

  return (
    <Sheet closeLabel={t("close")} open={open} onClose={onClose} title={t("title")}>
      <div className="flex flex-col gap-4 p-1">
        <p className="text-muted text-[13px]">
          {t.rich("description", {
            code: (chunks) => (
              <code className="bg-panel rounded px-1 py-0.5 text-[12px]">{chunks}</code>
            ),
          })}
        </p>

        {listErr && (
          <div className="text-bad text-[13px]">{t("listError", { error: listErr })}</div>
        )}
        {!files && !listErr && <div className="text-muted text-[13px]">{t("loading")}</div>}
        {files && files.length === 0 && (
          <div className="text-muted text-[13px]">
            {t.rich("empty", {
              code: (chunks) => <code>{chunks}</code>,
            })}
          </div>
        )}

        {files && files.length > 0 && (
          <div className="cagi-scroll border-line max-h-72 overflow-y-auto rounded-xl border">
            {files.map((f) => {
              const active = f.id === selectedId;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelectedId(f.id)}
                  className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] ${
                    active ? "bg-accent text-accent-on" : "text-text hover:bg-panel"
                  }`}
                >
                  <span
                    className="min-w-0 truncate"
                    title={`${f.path ? f.path + "/" : ""}${f.name}`}
                  >
                    {f.name}
                  </span>
                  <span className={`shrink-0 text-[11px] ${active ? "" : "text-muted"}`}>
                    {f.path || "/"}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {selected && (
          <div className="border-line flex flex-col gap-2 border-t pt-3">
            <div className="text-muted text-[11px] font-semibold uppercase tracking-wide">
              {t("convertWith", { name: selected.name })}
            </div>
            {importers.map((imp) => {
              const suffix = IMPORTER_LABEL_SUFFIX[imp.id];
              const label = suffix ? t(`importer.${suffix}`) : imp.label;
              return (
                <Button
                  key={imp.id}
                  variant="secondary"
                  onClick={() => run(imp)}
                  disabled={phase === "running"}
                >
                  {runningImporter === imp.id ? t("importing") : label}
                </Button>
              );
            })}
          </div>
        )}

        {error && <div className="text-bad text-[13px]">{t("importFailed", { error })}</div>}
      </div>
    </Sheet>
  );
}
