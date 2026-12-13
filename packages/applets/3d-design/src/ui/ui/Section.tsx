"use client";
import { useCallback, useState, type ReactNode } from "react";

/**
 * A collapsible inspector section — the ONE canonical wrapper for every stacked panel in the right dock
 * (Object · Studio tabs). Replaces the old always-open `<div className="section">` blocks so the long
 * vertical stack becomes a tidy accordion: the title is a full-width toggle with a caret, and the body
 * only renders when open. Open/closed state persists per `id` in localStorage, so it survives a tab
 * switch or reload (each panel remounts when its tab is shown). See docs/product/DESIGN.md.
 *
 * `actions` renders right-aligned controls in the header (an "add" icon button), beside the toggle, so their clicks
 * do not toggle the section. `defaultOpen` seeds the first-ever state; the user's later choice wins.
 */
const LS_PREFIX = "cagi.3d.section.";

function readOpen(id: string, defaultOpen: boolean): boolean {
  if (typeof window === "undefined") return defaultOpen;
  try {
    const v = window.localStorage.getItem(LS_PREFIX + id);
    return v === null ? defaultOpen : v === "1";
  } catch {
    return defaultOpen;
  }
}

export function Section({
  id,
  title,
  defaultOpen = true,
  actions,
  children,
  bodyClassName,
}: {
  /** Stable key for persisting this section's open state. */
  id: string;
  title: ReactNode;
  /** Seed state before the user has ever toggled it. */
  defaultOpen?: boolean;
  /** Right-aligned header controls (clicks don't toggle the section). */
  actions?: ReactNode;
  children: ReactNode;
  /** Override the body wrapper class (default `.section-body`). */
  bodyClassName?: string;
}) {
  const [open, setOpen] = useState(() => readOpen(id, defaultOpen));
  const toggle = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(LS_PREFIX + id, next ? "1" : "0");
      } catch {
        /* private mode / disabled storage — in-memory state still works for the session */
      }
      return next;
    });
  }, [id]);

  return (
    <div className={`section${open ? "" : " section-collapsed"}`}>
      {/* The header's actions sit beside the toggle, not in it: a button inside a button is not one. */}
      <div className="section-head">
        <button type="button" className="section-title" aria-expanded={open} onClick={toggle}>
          <span className="section-caret" aria-hidden="true" />
          <span className="section-title-label">{title}</span>
        </button>
        {actions !== undefined && actions !== null && <span className="section-actions">{actions}</span>}
      </div>
      {open && <div className={bodyClassName ?? "section-body"}>{children}</div>}
    </div>
  );
}
