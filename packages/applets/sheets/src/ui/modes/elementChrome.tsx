"use client";

// What the Chart and Pivot views share: the list of the sheet's elements of one kind, and what a view says when the
// sheet has none or the element cannot be shown.

import type { ReactNode } from "react";
import { Icons } from "@commandagi/ui";

/** The sheet's charts (or pivot tables) by name; the one shown is pressed. */
export function ElementTabs({ label, items, active, onSelect }: { label: string; items: readonly { id: string; name: string }[]; active: string; onSelect: (id: string) => void }) {
  return (
    <div role="tablist" aria-label={label} className="border-line bg-panel flex shrink-0 items-center gap-1 overflow-x-auto border-b px-2 py-1.5">
      {items.map((x) => (
        <button
          key={x.id}
          type="button"
          role="tab"
          aria-selected={x.id === active}
          onClick={() => onSelect(x.id)}
          className={`rounded-pill max-w-[14rem] shrink-0 truncate border px-2.5 py-0.5 text-[12px] transition ${
            x.id === active ? "border-accent bg-accent text-accent-on" : "border-line bg-bg text-text hover:bg-panel-2"
          }`}
        >
          {x.name}
        </button>
      ))}
    </div>
  );
}

/** A view with nothing to show: why, and the action that makes something (when there is one). */
export function ElementNotice({ children, action }: { children: ReactNode; action?: { label: string; onClick: () => void; disabled?: boolean } }) {
  return (
    <div className="text-muted grid h-full place-items-center p-6 text-center text-sm">
      <div className="flex max-w-md flex-col items-center gap-3">
        <p>{children}</p>
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            disabled={action.disabled}
            className="rounded-pill border-line bg-panel text-text hover:bg-panel-2 inline-flex items-center gap-1.5 border px-3 py-1.5 text-[13px] transition disabled:opacity-40"
          >
            <Icons.Plus className="h-3.5 w-3.5" /> {action.label}
          </button>
        )}
      </div>
    </div>
  );
}
