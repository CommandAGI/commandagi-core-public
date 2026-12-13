"use client";
// LHS · Files — the Terraform project's `.tf` files, the source of truth. Click a file to edit its
// HCL in a Sheet; every keystroke reparses so the diagram updates live. New files start with a comment
// header. This is the "explorer" leg of the left rail (navigation → detail, left → right).

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "../../intl";
import { Icons, Sheet, cn } from "@commandagi/ui";
import { toastError } from "@commandagi/appkit-ui/host";
import { track } from "@commandagi/appkit-ui/host";
import { cloudSaveLabel, useCloud } from "../../lib/store";

export function FilesPanel() {
  const t = useTranslations("app.cloud.filesPanel");
  const files = useCloud((s) => s.files);
  const root = useCloud((s) => s.root);
  const activeFile = useCloud((s) => s.activeFile);
  const setActiveFile = useCloud((s) => s.setActiveFile);
  const setFileText = useCloud((s) => s.setFileText);
  const addFile = useCloud((s) => s.addFile);
  const persistFile = useCloud((s) => s.persistFile);
  const saveState = useCloud((s) => s.saveState);
  const saveError = useCloud((s) => s.saveError);
  const [editing, setEditing] = useState<string | null>(null);
  const lastError = useRef<string | null>(null);

  const editingFile = files.find((f) => f.path === editing);

  const saveLabels = {
    saving: t("stateSaving"),
    error: t("stateError"),
    saved: t("stateSaved"),
    idle: t("stateIdle"),
  };

  useEffect(() => {
    if (!saveError) {
      lastError.current = null;
      return;
    }
    if (saveError === lastError.current) return;
    lastError.current = saveError;
    toastError(t("saveError"));
  }, [saveError, t]);

  const onAdd = () => {
    const name = window.prompt(t("newFileName"), "resources.tf");
    if (!name) return;
    track("cloud_file_added", { nodeId: root?.id ?? null, from: "files_panel" });
    void addFile(name.endsWith(".tf") ? name : `${name}.tf`);
  };

  const closeEditor = () => {
    if (editingFile) void persistFile(editingFile.path);
    setEditing(null);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="border-line flex items-center justify-between border-b px-3 py-1.5">
        <span className="text-text-strong flex min-w-0 items-center gap-2 text-xs font-semibold">
          {/* The project folder the URL addresses — not a fixed "terraform" directory any more. */}
          <span className="truncate">{root?.name ?? t("projectFallback")}</span>
          <span role="status" aria-live="polite" className="text-muted truncate font-normal">
            {cloudSaveLabel(saveState, saveLabels)}
          </span>
        </span>
        <button
          type="button"
          onClick={onAdd}
          title={t("newFileTitle")}
          aria-label={t("newFileAriaLabel")}
          className="text-muted hover:text-text-strong grid h-11 w-11 place-items-center"
        >
          <Icons.Plus className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-1.5">
        {files.map((f) => (
          <button
            key={f.path}
            type="button"
            onClick={() => {
              setActiveFile(f.path);
              setEditing(f.path);
            }}
            className={cn(
              "group flex min-h-8 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors",
              activeFile === f.path
                ? "bg-panel-2 text-text-strong font-medium"
                : "text-text-soft hover:bg-panel-2/60 hover:text-text-strong",
            )}
          >
            <Icons.FileText className="text-muted h-4 w-4 shrink-0" />
            <span className="truncate">{f.path}</span>
          </button>
        ))}
      </div>

      <Sheet
        closeLabel={t("close")}
        open={!!editingFile}
        onClose={closeEditor}
        title={editingFile?.path}
        size="lg"
      >
        {editingFile && (
          <div className="flex h-[70vh] flex-col gap-2">
            <p className="text-muted text-xs">{t("editHint")}</p>
            <textarea
              value={editingFile.text}
              onChange={(e) => setFileText(editingFile.path, e.target.value)}
              onBlur={() => void persistFile(editingFile.path)}
              spellCheck={false}
              className="border-line bg-panel-2/40 text-text-strong focus:border-line-strong min-h-0 flex-1 resize-none rounded-2xl border p-3 font-mono text-sm leading-relaxed outline-none"
            />
          </div>
        )}
      </Sheet>
    </div>
  );
}
