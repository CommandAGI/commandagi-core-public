"use client";

// SheetTabs — the bottom tab strip: switch / add / rename / delete / reorder sheets.
// Grid sheets and data sheets share the strip; a data sheet shows a small layers glyph.

import { useState } from "react";
import { DropMenu, Icons, type DropMenuItem } from "@commandagi/ui";
import type { Workbook } from "@commandagi/app-sheets/types";
import type { WorkbookStore } from "./store";
import { DataSourcePicker } from "./DataSourcePicker";
import { useTranslations } from "./messages";

export function SheetTabs({ store }: { store: WorkbookStore }) {
  const t = useTranslations("editors.sheets.tabs");
  const wb: Workbook = store.wb;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  return (
    <div className="border-line cagi-scroll flex h-12 items-center gap-0.5 overflow-x-auto border-t px-2">
      {wb.sheets.map((s, idx) => {
        const active = s.id === store.activeSheetId;
        const actions: DropMenuItem[] = [
          {
            label: t("rename"),
            icon: <Icons.Pencil className="h-4 w-4" />,
            onSelect: () => setRenaming(s.id),
          },
          {
            label: t("moveLeft"),
            icon: <Icons.ChevronDown className="h-4 w-4 rotate-90" />,
            disabled: idx === 0,
            onSelect: () => store.reorderSheet(s.id, idx - 1),
          },
          {
            label: t("moveRight"),
            icon: <Icons.ChevronDown className="h-4 w-4 -rotate-90" />,
            disabled: idx === wb.sheets.length - 1,
            onSelect: () => store.reorderSheet(s.id, idx + 1),
          },
          {
            label: t("delete"),
            icon: <Icons.Trash className="h-4 w-4" />,
            tone: "danger",
            disabled: wb.sheets.length <= 1,
            onSelect: () => store.deleteSheet(s.id),
          },
        ];
        return (
          <div
            key={s.id}
            draggable={renaming !== s.id}
            onDragStart={() => setDragId(s.id)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => {
              if (dragId && dragId !== s.id) store.reorderSheet(dragId, idx);
              setDragId(null);
            }}
            className={`group flex h-10 shrink-0 items-center gap-1 rounded-md pl-3 pr-0.5 text-[12px] transition ${
              active
                ? "bg-bg text-text-strong ring-line font-medium ring-1"
                : "text-muted hover:bg-panel-2 hover:text-text"
            }`}
          >
            {s.kind === "data" && <Icons.Layers className="h-3 w-3 opacity-70" />}
            {renaming === s.id ? (
              <input
                autoFocus
                defaultValue={s.name}
                onBlur={(e) => {
                  store.renameSheet(s.id, e.target.value);
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setRenaming(null);
                }}
                className="text-text h-10 w-28 bg-transparent text-[12px] outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => store.setActive(s.id)}
                onDoubleClick={() => setRenaming(s.id)}
                className="h-10 max-w-[12rem] truncate"
              >
                {s.name}
              </button>
            )}
            <DropMenu
              emptySubmenuLabel={t("emptySubmenu")}
              items={actions}
              label={t("actionsFor", { name: s.name })}
              size="md"
              triggerClassName={`!h-10 !w-10 ${
                active
                  ? "opacity-70"
                  : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-70 group-focus-within:pointer-events-auto group-focus-within:opacity-70"
              }`}
            />
          </div>
        );
      })}
      <button
        type="button"
        onClick={store.addSheet}
        className="text-muted hover:bg-panel-2 hover:text-text ml-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-md transition"
        aria-label={t("add")}
        title={t("add")}
      >
        <Icons.Plus className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => setPicking(true)}
        className="text-muted hover:bg-panel-2 hover:text-text grid h-10 w-10 shrink-0 place-items-center rounded-md transition"
        aria-label={t("addDataSource")}
        title={t("addDataSourceTitle")}
      >
        <Icons.Layers className="h-4 w-4" />
      </button>
      <DataSourcePicker
        open={picking}
        onClose={() => setPicking(false)}
        onAdd={(name, source) => store.addDataSheet(name, source)}
      />
    </div>
  );
}
