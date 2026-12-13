"use client";
// Draw — pick another Drive file to place as a LINKED image (a reference, not an embedded copy). Lists
// drawings (.draw.tsx/.svg) + raster images from the user's accessible Drive (via the IO contract's
// listFiles), filterable by name. Choosing one inserts a link node whose pixels re-resolve on open.
import { useEffect, useMemo, useState } from "react";
import { Icons, Sheet, cn } from "@commandagi/ui";
import type { RefFileMeta, RefScope } from "@commandagi/document/references";
import { useTranslations } from "../../messages.js";

const isImageLike = (m: RefFileMeta) => m.type === "drawing" || m.type === "image";

export function LinkPicker({
  open,
  selfId,
  listFiles,
  onClose,
  onPick,
  accept,
  title,
}: {
  open: boolean;
  /** The current file's id — excluded so a drawing can't link itself. */
  selfId?: string;
  listFiles: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  onClose: () => void;
  onPick: (meta: RefFileMeta) => void;
  /** Restrict the candidate list (default: any image-like file). e.g. a drawings-only filter for live linking. */
  accept?: (m: RefFileMeta) => boolean;
  /** Sheet title (default: "Insert linked file"). */
  title?: string;
}) {
  const t = useTranslations("editors.draw.linkPicker");
  const keep = accept ?? isImageLike;
  const [files, setFiles] = useState<RefFileMeta[] | null>(null);
  const [q, setQ] = useState("");

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setFiles(null);
    // `accessible` folds in shared-with-me files; we keep only image-like candidates.
    listFiles("accessible")
      .then((all) => {
        if (alive) setFiles(all.filter((m) => m.id !== selfId && keep(m)));
      })
      .catch(() => alive && setFiles([]));
    return () => {
      alive = false;
    };
  }, [open, listFiles, selfId]);

  const shown = useMemo(() => {
    const list = files ?? [];
    const needle = q.trim().toLowerCase();
    return needle
      ? list.filter(
          (m) =>
            m.name.toLowerCase().includes(needle) || (m.path ?? "").toLowerCase().includes(needle),
        )
      : list;
  }, [files, q]);

  return (
    <Sheet
      closeLabel={t("close")}
      open={open}
      onClose={onClose}
      title={title ?? t("title")}
      size="md"
      padded={false}
    >
      <div className="flex flex-col gap-3 px-4 pb-2 pt-1">
        <label className="rounded-pill border-line bg-panel flex items-center gap-2 border px-3 py-2">
          <Icons.Search className="text-muted h-4 w-4" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("searchPlaceholder")}
            className="text-text-strong placeholder:text-muted w-full min-w-0 bg-transparent text-sm focus:outline-none"
          />
        </label>
      </div>
      <div className="cagi-scroll max-h-[55vh] overflow-auto px-2 pb-2">
        {files === null ? (
          <div className="text-muted flex items-center justify-center gap-2 py-10 text-sm">
            <Icons.Spinner className="h-4 w-4 animate-spin" /> {t("loading")}
          </div>
        ) : shown.length === 0 ? (
          <p className="text-muted px-4 py-10 text-center text-sm">
            {q ? t("noMatches") : t("empty")}
          </p>
        ) : (
          <ul className="flex flex-col">
            {shown.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(m);
                    onClose();
                  }}
                  className={cn(
                    "hover:bg-panel-2 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition",
                  )}
                >
                  <span className="bg-panel-2 text-text-soft grid h-8 w-8 shrink-0 place-items-center rounded-lg">
                    <Icons.Layers className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="text-text-strong block truncate text-[13px] font-medium">
                      {m.name}
                    </span>
                    {m.path && (
                      <span className="text-muted block truncate text-[11px]">{m.path}</span>
                    )}
                  </span>
                  {m.shared && (
                    <span className="rounded-pill bg-panel-2 text-muted shrink-0 px-2 py-0.5 text-[10px]">
                      {t("shared")}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
