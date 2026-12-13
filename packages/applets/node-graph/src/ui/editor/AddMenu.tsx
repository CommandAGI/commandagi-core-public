"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { cn, Icons } from "@commandagi/ui";
import type { NGNodeTypeDef } from "../types";
import {
  buildAddMenuTree,
  groupAt,
  nodesAt,
  searchAddMenu,
  type AddMenuGroup,
  type AddMenuLeaf,
} from "../addMenuTree";

/**
 * The "add node" palette (toolbar + / Shift+A / Tab / double-click / right-click / press-and-hold).
 *
 * A DRILL-DOWN, not an accordion. Entries come from `binding.nodeTypes()` and are arranged by
 * `../addMenuTree.ts` into a hierarchy DERIVED from what each type already declares — never from a
 * per-domain tree (read that file's header for the rule and for how a small registry stays shallow).
 * One level is shown at a time, and the whole row descends or ascends, so the target is the row and
 * never a 10px chevron. That also keeps the panel a predictable size, which is what lets it stay inside
 * the canvas when it is anchored to a pointer — an accordion grows unboundedly downward from wherever
 * you happened to press.
 *
 * TYPING SUSPENDS THE HIERARCHY. Search runs across every branch at once and each result prints the
 * path it lives at, so the person who knows the node's name never navigates, and learns where it lives
 * on the way past. A search that only saw the open branch would make the tree a cost with no benefit.
 *
 * Keyboard: type to filter, ↑/↓ move, Enter picks (or descends), → descends, ←/Backspace ascends, Esc
 * closes. Positioned at a point in the CANVAS's coordinates and clamped — with its measured size — to
 * stay inside it as branches open and close.
 */

/** How the row was reached, for the analytics the host records on a pick. */
export interface AddMenuPick {
  via: "search" | "browse";
  /** how many levels deep the row was; a search hit reports where the node lives. */
  depth: number;
}

type Row =
  | { kind: "up"; label: string }
  | { kind: "group"; node: AddMenuGroup }
  | { kind: "leaf"; node: AddMenuLeaf; showPath: boolean };

const WIDTH_FINE = 264;
const WIDTH_COARSE = 296;
/** Keep the panel off the canvas edges by this much, on every side. */
const EDGE = 8;

export function AddMenu({
  types,
  x,
  y,
  containerW,
  containerH,
  coarse,
  onPick,
  onClose,
}: {
  types: NGNodeTypeDef[];
  x: number;
  y: number;
  /** The canvas's own size — the box the palette must stay inside (NOT the window: it is a dock). */
  containerW: number;
  containerH: number;
  /** The pointer is a finger: rows become 44px targets and the palette widens to match. */
  coarse?: boolean;
  onPick: (type: string, pick: AddMenuPick) => void;
  onClose: () => void;
}) {
  const t = useTranslations("app.nodegraph.addMenu");
  const [query, setQuery] = React.useState("");
  const [path, setPath] = React.useState<string[]>([]);
  const [active, setActive] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const tree = React.useMemo(() => buildAddMenuTree(types), [types]);
  const searching = query.trim().length > 0;
  const results = React.useMemo(
    () => (searching ? searchAddMenu(tree, query) : []),
    [tree, query, searching],
  );
  const level = React.useMemo(
    () => (searching ? [] : nodesAt(tree, path)),
    [tree, path, searching],
  );
  const here = React.useMemo(
    () => (searching ? null : groupAt(tree, path)),
    [tree, path, searching],
  );

  // A branch can disappear under us (the catalog is `scope`-filtered by depth, and descending into a
  // node re-reads it). Standing in a path that no longer exists would show an empty menu with no way
  // out, so we return to the root instead.
  React.useEffect(() => {
    if (!searching && path.length > 0 && !groupAt(tree, path)) setPath([]);
  }, [tree, path, searching]);

  const rows = React.useMemo<Row[]>(() => {
    if (searching) return results.map((node) => ({ kind: "leaf" as const, node, showPath: true }));
    const out: Row[] = [];
    if (path.length > 0)
      out.push({ kind: "up", label: path.length > 1 ? path[path.length - 2]! : "All" });
    for (const node of level) {
      if (node.kind === "group") out.push({ kind: "group", node });
      else out.push({ kind: "leaf", node, showPath: false });
    }
    return out;
  }, [searching, results, level, path]);

  React.useEffect(() => {
    setActive(rows.length && rows[0]!.kind === "up" ? 1 : 0);
  }, [rows.length, path, query]);

  // Keep the highlighted row in view under arrow keys (the list scrolls; the highlight must not leave).
  React.useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-row="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // ── Staying inside the canvas ───────────────────────────────────────────────────────────────────
  // Measured, because the panel's height changes every time a branch opens or a filter narrows — a
  // one-shot placement at open time is correct for exactly one frame.
  const width = coarse ? WIDTH_COARSE : WIDTH_FINE;
  const [height, setHeight] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const maxHeight = Math.max(160, containerH - EDGE * 2);
  const left = Math.max(EDGE, Math.min(x, containerW - width - EDGE));
  const top = Math.max(EDGE, Math.min(y, containerH - (height || maxHeight) - EDGE));

  // ── Activation ──────────────────────────────────────────────────────────────────────────────────
  const ascend = React.useCallback(() => setPath((p) => p.slice(0, -1)), []);
  const descend = React.useCallback((group: AddMenuGroup) => setPath(group.path), []);
  const take = React.useCallback(
    (node: AddMenuLeaf) =>
      onPick(node.type, { via: searching ? "search" : "browse", depth: node.path.length }),
    [onPick, searching],
  );

  const activate = React.useCallback(
    (row: Row | undefined) => {
      if (!row) return;
      switch (row.kind) {
        case "up":
          ascend();
          return;
        case "group":
          descend(row.node);
          return;
        case "leaf":
          take(row.node);
          return;
      }
    },
    [ascend, descend, take],
  );

  // Close on outside pointer.
  React.useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!panelRef.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActive((a) => Math.min(rows.length - 1, a + 1));
        return;
      case "ArrowUp":
        e.preventDefault();
        setActive((a) => Math.max(0, a - 1));
        return;
      case "Enter":
        e.preventDefault();
        activate(rows[active]);
        return;
      case "ArrowRight": {
        const row = rows[active];
        if (row?.kind === "group") {
          e.preventDefault();
          descend(row.node);
        }
        return;
      }
      case "ArrowLeft":
        if (!searching && path.length) {
          e.preventDefault();
          ascend();
        }
        return;
      case "Backspace":
        // Only when there is no text to delete — otherwise this is an ordinary edit.
        if (!query && path.length) {
          e.preventDefault();
          ascend();
        }
        return;
      case "Escape":
        e.preventDefault();
        onClose();
        return;
    }
  };

  return (
    <div
      ref={panelRef}
      className="bg-panel shadow-pop absolute z-30 flex flex-col overflow-hidden rounded-2xl"
      style={{ left, top, width, maxHeight }}
      onPointerDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-label={t("dialogLabel")}
    >
      <div className="border-line flex shrink-0 items-center gap-1.5 border-b px-2.5 py-2">
        <Icons.Search className="text-text-soft h-3.5 w-3.5 shrink-0" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchLabel")}
          className={cn(
            "text-text placeholder:text-text-soft/70 w-full bg-transparent text-sm focus:outline-none",
            coarse && "h-9",
          )}
        />
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1">
        {rows.length === 0 && (
          <div className="text-text-soft px-3 py-3 text-xs">{t("noMatches")}</div>
        )}

        {/* Where you are. The same 10px header the flat menu used for its category rules — it names the
            branch without spending a row, and it is absent at the root, where the branch is "all of it". */}
        {here && (
          <div className="text-text-soft/80 px-3 pb-0.5 pt-1 text-xs font-semibold uppercase tracking-wide">
            {here.title}
          </div>
        )}

        {rows.map((row, i) => {
          const isActive = i === active;
          const common = cn(
            "flex w-full items-center gap-2 px-3 text-left text-sm transition-colors",
            // A 28px row is a mouse row. Under a finger every entry is a 44px target — the palette is
            // the one place a mis-tap silently ADDS a node you did not want.
            coarse ? "h-11" : "py-1.5",
            isActive ? "bg-accent/10 text-text-strong" : "text-text hover:bg-line/50",
          );

          switch (row.kind) {
            case "up":
              return (
                <button
                  key="up"
                  type="button"
                  data-row={i}
                  onPointerEnter={() => setActive(i)}
                  onClick={ascend}
                  // The whole row goes back — not the chevron. Ascending is as common as descending and
                  // deserves the same target, which on a phone is the full width of the menu.
                  className={cn(common, "text-text-soft")}
                >
                  <Icons.ChevronLeft className="h-4 w-4 shrink-0" />
                  <span className="truncate">{row.label}</span>
                </button>
              );
            case "group":
              return (
                <button
                  key={`g:${row.node.path.join("/")}`}
                  type="button"
                  data-row={i}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => descend(row.node)}
                  className={common}
                >
                  <span className="min-w-0 flex-1 truncate">{row.node.title}</span>
                  <span className="text-text-soft/70 shrink-0 text-xs tabular-nums">
                    {row.node.count}
                  </span>
                  <Icons.ChevronRight className="text-text-soft h-4 w-4 shrink-0" />
                </button>
              );
            case "leaf": {
              // A search hit prints WHERE it lives, so the same lookup teaches the branch it is in; a
              // browsed row is already standing in its branch and prints its description instead.
              const trailing = row.showPath ? row.node.path.join(" › ") : row.node.description;
              return (
                <button
                  key={`l:${row.node.type}`}
                  type="button"
                  data-row={i}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => take(row.node)}
                  className={common}
                  title={row.node.description}
                >
                  <span className="min-w-0 flex-1 truncate">{row.node.label}</span>
                  {trailing && (
                    <span className="text-text-soft/70 max-w-[48%] shrink-0 truncate text-xs">
                      {trailing}
                    </span>
                  )}
                </button>
              );
            }
          }
        })}
      </div>

      {/* The trail, when there is one. A footer rather than a header because the branch title above is
          what answers "where am I" — this answers "how did I get here", which is the quieter question. */}
      {!searching && path.length > 1 && (
        <div className="border-line text-text-soft/70 shrink-0 truncate border-t px-3 py-2 text-xs leading-none">
          {path.join(" › ")}
        </div>
      )}
    </div>
  );
}
