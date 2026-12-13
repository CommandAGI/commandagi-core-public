"use client";

// DataSourcePicker — the "add a data source" sheet: pick a live platform surface, or an HTTP/API URL.
// EVERY option here is backed by a real, implemented adapter:
//   • surface — one of the implemented platform surfaces (real per-surface API route)
//   • remote  — an HTTP URL returning CSV/JSON/NDJSON/Parquet (server-fetched → DuckDB)
// No speculative engines are offered (Workers can't open TCP DB sockets — see types.ts).

import { useState } from "react";
import { Icons, Sheet, Button, Input } from "@commandagi/ui";
import type { DataSourceRef, PlatformSurface } from "@commandagi/app-sheets/types";
import { useTranslations } from "./messages";

/**
 * The surfaces the API route actually tabularizes — kept in lock-step with the route's SURFACES.
 *
 * `id` is the catalog key (`editors.sheets.surface.<id>.{label,hint}`); the English label and hint moved
 * into the catalog per .old/docs/product/I18N.md §6, so no component reads a label off a registry row.
 *
 * `sheetName` is the interesting field and it is deliberately NOT translatable. Picking a surface names
 * the new data sheet, and a sheet name is DOCUMENT data: it is written into the workbook's code, referenced by
 * formulas (`Threads!A1`), and read by the headless sheet-eval service and by whoever the workbook is
 * shared with. If it followed the UI language, the same click would produce a different document in
 * Spanish than in English, and a formula authored in one would break when opened in the other. So the
 * BUTTON is translated and the DOCUMENT is not. (§1c: user- and agent-generated content is never
 * translated — and a seeded identifier belongs to the document, not to the chrome that seeded it.)
 */
const SURFACES: {
  id: PlatformSurface;
  sheetName: string;
  icon: keyof typeof Icons;
}[] = [
  { id: "threads", sheetName: "Threads", icon: "Monitor" },
  { id: "drive", sheetName: "Drive files", icon: "Folder" },
  { id: "snapshots", sheetName: "Snapshots", icon: "Layers" },
  { id: "devices", sheetName: "Devices", icon: "Camera" },
  { id: "notifications", sheetName: "Notifications", icon: "Inbox" },
  { id: "credits", sheetName: "Credit history", icon: "Credit" },
  { id: "marketplace", sheetName: "My listings", icon: "Tag" },
];

type Tab = "surface" | "remote";

export function DataSourcePicker({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (name: string, source: DataSourceRef) => void;
}) {
  const t = useTranslations("editors.sheets.source");
  const [tab, setTab] = useState<Tab>("surface");
  const [url, setUrl] = useState("");

  const add = (name: string, source: DataSourceRef) => {
    onAdd(name, source);
    onClose();
  };

  const tabs: { id: Tab; label: string; icon: keyof typeof Icons }[] = [
    { id: "surface", label: t("tabSurface"), icon: "Layers" },
    { id: "remote", label: t("tabRemote"), icon: "Globe" },
  ];

  const urlValid = (() => {
    try {
      const u = new URL(url.trim());
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  })();

  const addRemote = () => {
    if (!urlValid) return;
    const u = url.trim();
    const stem = (() => {
      try {
        const p = new URL(u).pathname.split("/").filter(Boolean).pop() ?? "Remote";
        return p.replace(/\.[^.]+$/, "") || "Remote";
      } catch {
        return "Remote";
      }
    })();
    add(stem, { kind: "remote", engine: "http", url: u });
  };

  return (
    <Sheet closeLabel={t("close")} open={open} onClose={onClose} title={t("title")} size="md">
      <div className="flex flex-col gap-4">
        {/* tab switcher */}
        <div className="rounded-pill bg-panel-2 flex items-center gap-1 p-1 text-sm">
          {tabs.map((t) => {
            const Icon = Icons[t.icon];
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-pill inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-1.5 transition ${
                  tab === t.id
                    ? "bg-bg text-text-strong font-medium shadow-sm"
                    : "text-muted hover:text-text"
                }`}
              >
                <Icon className="h-3.5 w-3.5" /> {t.label}
              </button>
            );
          })}
        </div>

        {tab === "surface" && (
          <div className="grid grid-cols-2 gap-2">
            {SURFACES.map((s) => {
              const Icon = Icons[s.icon];
              return (
                <button
                  key={s.id}
                  type="button"
                  // `s.sheetName`, not the translated label — see the note on SURFACES.
                  onClick={() => add(s.sheetName, { kind: "surface", surface: s.id })}
                  className="border-line bg-panel hover:border-strong hover:bg-panel-2 flex items-start gap-2.5 rounded-xl border p-3 text-left transition"
                >
                  <span className="bg-panel-2 text-text mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="text-text-strong block truncate text-sm font-medium">
                      {t(`surface.${s.id}.label`)}
                    </span>
                    <span className="text-muted block truncate text-[12px]">
                      {t(`surface.${s.id}.hint`)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {tab === "remote" && (
          <div className="flex flex-col gap-3">
            <div>
              <label className="text-text-strong mb-1.5 block text-sm font-medium">
                {t("endpointUrl")}
              </label>
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") addRemote();
                }}
                placeholder={t("urlPlaceholder")}
                spellCheck={false}
                autoFocus
              />
              <p className="text-muted mt-1.5 text-[12px] leading-5">{t("urlHint")}</p>
            </div>
            <div className="flex justify-end">
              <Button onClick={addRemote} disabled={!urlValid}>
                <Icons.Plus className="h-4 w-4" /> {t("addSource")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
