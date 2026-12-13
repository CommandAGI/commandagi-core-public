"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { KitIcon } from "./icons";
import { showShortcut } from "./keys";
import type { CommandSet, StudioCommand } from "./useCommands";

/**
 * Find tools and commands (Ctrl+K inside the app; printcraft's palette): a field over the top of the app, the ranked
 * commands under it with their shortcut and their group at the right. Enter runs, arrows move, Escape closes. A
 * disabled command is listed dimmed, so a person learns it exists and why it does nothing now.
 */
export function ToolSearch({ commands, className }: { commands: CommandSet; className?: string }) {
  const t = useTranslations("editors.kit.creative");
  const { searchOpen: open, setSearchOpen } = commands;
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const results = useMemo(() => (open ? commands.search(query).slice(0, 50) : []), [open, query, commands]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    const raf = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);
  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!open) return null;
  const close = () => setSearchOpen(false);
  const pick = (c: StudioCommand | undefined) => {
    if (!c || c.enabled === false) return;
    close();
    c.run();
  };
  return (
    <div className={cn("absolute inset-0 z-[60] flex justify-center bg-transparent pt-10", className)} onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div
        role="dialog"
        aria-label={t("searchLabel")}
        className="border-line bg-panel shadow-pop flex h-fit max-h-[min(440px,80%)] w-[min(560px,92%)] flex-col overflow-hidden rounded-md border"
      >
        <div className="border-line flex h-10 shrink-0 items-center gap-2 border-b px-3">
          <span className="text-muted">
            <KitIcon.Search />
          </span>
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={results[index] ? `${listId}-${index}` : undefined}
            aria-label={t("findTools")}
            placeholder={t("findTools")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setIndex((i) => Math.min(results.length - 1, i + 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)));
              else if (e.key === "Enter") (e.preventDefault(), pick(results[index]));
              else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), close());
            }}
            className="text-text h-full min-w-0 flex-1 border-0 bg-transparent text-[13px] outline-none"
          />
          <kbd className="text-muted font-mono text-[10px]">{showShortcut("Mod+K")}</kbd>
        </div>
        <div ref={list} id={listId} role="listbox" aria-label={t("searchLabel")} className="min-h-0 overflow-y-auto py-1">
          {results.length === 0 ? (
            <p className="text-muted px-3 py-3 text-[12px]">{t("noMatch", { query })}</p>
          ) : (
            results.map((c, i) => (
              <div
                key={c.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === index}
                aria-disabled={c.enabled === false || undefined}
                data-index={i}
                data-command={c.id}
                onPointerMove={() => setIndex(i)}
                onClick={() => pick(c)}
                className={cn(
                  "flex h-8 cursor-default items-center gap-2.5 px-3 text-[12.5px]",
                  i === index && "bg-panel-3",
                  c.enabled === false ? "text-muted" : "text-text",
                )}
              >
                <span className="text-text-soft grid w-4 place-items-center">{c.icon}</span>
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {c.shortcut && <kbd className="text-muted font-mono text-[10.5px]">{showShortcut(c.shortcut)}</kbd>}
                {c.group && <span className="text-muted w-28 truncate text-right text-[11.5px]">{c.group}</span>}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
