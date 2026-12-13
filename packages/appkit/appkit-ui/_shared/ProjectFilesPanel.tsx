"use client";

// ProjectFilesPanel — an in-editor list of the project's sibling Drive files (the KiCad sch+pcb+pro of a
// board, the parts of a 3D bundle, …) with inline Rename + Delete. This is where per-SIBLING-file naming
// lives; the header renames the PRIMARY file, this renames the others. Editors feed it the relevant files
// + the host's onRenameFile/onDeleteFile (by id).

import { useState } from "react";
import { Icons, IconButton, cn } from "@commandagi/ui";
import { useTranslations } from "../messages";

export interface ProjectFileItem {
  id: string;
  name: string;
}

export function ProjectFilesPanel({
  files,
  currentId,
  canEdit,
  onRename,
  onDelete,
  onOpen,
  emptyHint,
}: {
  files: ProjectFileItem[];
  /** Highlight the primary (currently-open) file. */
  currentId?: string;
  canEdit: boolean;
  onRename?: (id: string, newName: string) => void | Promise<void>;
  onDelete?: (id: string) => void | Promise<void>;
  onOpen?: (file: ProjectFileItem) => void;
  /** Overrides the default empty state. Undefined = the kit's own translated line. */
  emptyHint?: string;
}) {
  const t = useTranslations("editors.kit.files");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="cagi-scroll min-h-0 flex-1 overflow-y-auto py-1">
        {files.length === 0 ? (
          <p className="text-soft px-3 py-6 text-center text-sm">{emptyHint ?? t("empty")}</p>
        ) : (
          <ul className="space-y-0.5 px-2">
            {files.map((f) => (
              <FileRow
                key={f.id}
                file={f}
                active={f.id === currentId}
                canEdit={canEdit}
                onRename={onRename}
                onDelete={onDelete}
                onOpen={onOpen}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function FileRow({
  file,
  active,
  canEdit,
  onRename,
  onDelete,
  onOpen,
}: {
  file: ProjectFileItem;
  active: boolean;
  canEdit: boolean;
  onRename?: (id: string, newName: string) => void | Promise<void>;
  onDelete?: (id: string) => void | Promise<void>;
  onOpen?: (file: ProjectFileItem) => void;
}) {
  const t = useTranslations("editors.kit.files");
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(file.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const commit = async () => {
    const next = draft.trim();
    if (!next || next === file.name) {
      setRenaming(false);
      return;
    }
    setBusy(true);
    try {
      await onRename?.(file.id, next);
      setRenaming(false);
      setError(null);
    } catch (e) {
      // Keep the row in edit mode and show why (e.g. a duplicate name).
      setError(e instanceof Error ? e.message : t("renameFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li>
      <div
        className={cn(
          // ComputaCo inset rounded-rect row matching the Workbench left sidebar.
          "group flex min-h-8 items-center gap-2 rounded-lg px-2.5 py-1 transition-colors",
          active ? "bg-panel-2 text-text-strong font-medium" : "text-muted hover:bg-panel-2/60 hover:text-text-strong",
        )}
      >
        <Icons.FileText className="h-4 w-4 shrink-0 opacity-80" />
        {renaming ? (
          <span className="relative min-w-0 flex-1">
            <input
              autoFocus
              value={draft}
              disabled={busy}
              onChange={(e) => {
                setDraft(e.target.value);
                if (error) setError(null);
              }}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                else if (e.key === "Escape") {
                  setDraft(file.name);
                  setError(null);
                  setRenaming(false);
                }
              }}
              aria-label={t("nameLabel")}
              aria-invalid={!!error}
              className="border-accent bg-panel text-text aria-[invalid=true]:border-bad w-full min-w-0 rounded border px-1 py-0.5 text-sm outline-none"
            />
            {error ? (
              <span
                role="alert"
                className="bg-bad absolute left-0 top-full z-10 mt-0.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium text-white shadow-sm"
              >
                {error}
              </span>
            ) : null}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onOpen?.(file)}
            disabled={!onOpen}
            className="min-w-0 flex-1 truncate py-1 text-left text-sm disabled:cursor-default"
          >
            {file.name}
          </button>
        )}
        {canEdit && !renaming && (onRename || onDelete) && (
          <span className="flex shrink-0 items-center opacity-0 group-hover:opacity-100">
            {onRename && (
              <IconButton
                size="sm"
                onClick={() => {
                  setDraft(file.name);
                  setRenaming(true);
                }}
                aria-label={t("renameNamed", { name: file.name })}
                title={t("rename")}
              >
                <Icons.Pencil className="h-3.5 w-3.5" />
              </IconButton>
            )}
            {onDelete && (
              <IconButton
                size="sm"
                onClick={() => void onDelete(file.id)}
                aria-label={t("deleteNamed", { name: file.name })}
                title={t("delete")}
              >
                <Icons.Trash className="h-3.5 w-3.5" />
              </IconButton>
            )}
          </span>
        )}
      </div>
    </li>
  );
}
