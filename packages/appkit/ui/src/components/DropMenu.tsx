"use client";
import * as React from "react";
import { cn } from "../cn";
import { Icons } from "./icons";
import { Menu, type MenuItem } from "./Menu";

/**
 * The item shape for {@link DropMenu}. Structurally identical to (an alias of) the shared
 * {@link MenuItem} — every existing DropMenu consumer keeps working unchanged, and gains the
 * optional `separator`/`heading` layout rows for free.
 */
export type DropMenuItem = MenuItem;

/**
 * The three-dot overflow menu for resource tiles (agents, computers, robots, simulations,
 * snapshots) and sidebar rows. An ellipsis trigger anchors a small popover of resource-appropriate
 * actions; clicks never bubble to the tile's link. Items may nest (e.g. "Move to project → a project
 * list"), which opens a real FLYOUT panel beside the row — or, on a phone, one that covers it.
 * Closes on selection, outside click, or Escape.
 *
 * The popover itself is the consolidated {@link Menu} engine — portaled to `document.body` (so it is
 * never painted under the fixed left nav) and edge-aware (flips/clamps to stay fully on-screen, and
 * scrolls with hover-to-scroll edges when it would otherwise overflow the viewport).
 */
export function DropMenu({
  items,
  label,
  emptySubmenuLabel,
  align = "right",
  width,
  size = "md",
  className,
  triggerClassName,
}: {
  items: DropMenuItem[];
  /**
   * Accessible name for the ellipsis trigger, e.g. "More options" — the trigger has no visible text,
   * so this IS its name. Required, with no default: `packages/appkit/ui` is presentation-only and can never
   * reach a translator, so a baked-in English string would be the only untranslated word on an
   * otherwise localized page and nothing on screen would show it.
   */
  label: string;
  /** Forwarded to {@link Menu} — the wording for an expanded submenu that turned out to be empty. */
  emptySubmenuLabel: React.ReactNode;
  align?: "left" | "right";
  /** Popover width in px — omit for the historical 224px (w-56). Widen it for rows that carry a
   *  combo box or a Start/Connect button (the device affordance panel), which read as cramped at the
   *  default overflow-menu width. */
  width?: number;
  /**
   * Trigger button size — "sm" for dense sidebar rows, "md" for tiles, "touch" when the menu IS the
   * interface on a phone rather than an overflow affordance.
   *
   * "sm"/"md" are 24px/32px, both under the 44px minimum `docs/product/DESIGN.md` sets for touch
   * targets. That is fine for a hover-reveal overflow dot next to a row the user can also just tap —
   * but not when the menu carries a primary action (a board card's "Move to…", where drag is the
   * mouse shortcut and this is the only way through on touch). Callers were reaching 44px by passing
   * `triggerClassName="h-11 w-11"`, which works but leaves every caller to remember the number.
   */
  size?: "sm" | "md" | "touch";
  className?: string;
  /** Extra classes on the trigger button (e.g. hover-reveal opacity for sidebar rows). */
  triggerClassName?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);

  if (items.length === 0) return null;

  // Tiles are usually wrapped in links — swallow events so opening the menu never navigates.
  const swallow = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className={cn("relative", className)} onClick={swallow}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          swallow(e);
          setOpen((v) => !v);
        }}
        className={cn(
          "rounded-pill grid place-items-center transition",
          size === "sm" ? "h-6 w-6" : size === "touch" ? "h-11 w-11" : "h-8 w-8",
          open ? "text-text-strong" : "text-muted hover:text-text",
          triggerClassName,
        )}
      >
        {/* The glyph stays tile-sized at "touch": the 44px is the HIT area, not a bigger dot. */}
        <Icons.More className={size === "sm" ? "h-4 w-4" : "h-[18px] w-[18px]"} />
      </button>
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        anchor={{ kind: "element", el: triggerRef.current, align }}
        items={items}
        width={width}
        emptySubmenuLabel={emptySubmenuLabel}
      />
    </div>
  );
}
