"use client";
import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "../cn";
import { Icons } from "./icons";

const GAP = 0; // the list meets the trigger: one shape (owner, 2026-10-28)
const MARGIN = 8; // minimum breathing room from a viewport edge

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  /**
   * Shown on the trigger when no option matches `value`.
   *
   * Required, with no default. `packages/appkit/ui` is presentation-only and can never reach a translator,
   * so the old `"Select…"` default was English on every localized page — and worse, it only appeared
   * in the state nobody tests (a value out of range), which is exactly where an untranslated string
   * survives review.
   */
  placeholder: string;
  disabled?: boolean;
  /** Extra classes on the trigger (height, width, etc. — defaults to a full-width h-11 field). */
  className?: string;
  /** Popover alignment relative to the trigger. */
  align?: "left" | "right";
  id?: string;
  name?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}

/**
 * A custom select / combobox — the house replacement for the OS-native `<select>`, so dropdowns look
 * and behave the same on every platform (the native control can't be themed and renders an OS popup).
 * Drop-in shape of a native select: `value` + `onChange(value)` + `options`. The trigger is NAKED — its
 * text and a chevron, and a soft plate under the pointer, exactly as the shell's `select` is
 * (docs/regions.md § naked components); a boxed field beside an unboxed select is the shell's own look,
 * not an oversight. The list is a **portaled** popover positioned against the trigger — so it floats
 * over dialog/sheet edges instead of being clipped by an `overflow` container (and never forces a
 * scrollbar on the dialog). Keyboard: ↑/↓ to move, Enter to choose, Esc/outside-click to close,
 * type-ahead by first letter.
 */
export function Select({
  value,
  onChange,
  options,
  placeholder,
  disabled,
  className,
  align = "left",
  id,
  name,
  ...aria
}: SelectProps) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  // Edge-aware placement of the portaled list (mirrors the shared <Menu> engine): flip above the
  // trigger when there isn't room below, and cap the height to the available space (then scroll) so
  // a low-sitting trigger never overflows the bottom of the viewport.
  const [place, setPlace] = React.useState<{
    top: number;
    left?: number;
    right?: number;
    minWidth: number;
    maxHeight: number;
    above: boolean;
  } | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value) ?? null;
  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );

  // Measure the trigger + the list's natural (unconstrained) height, then flip/clamp so the popover
  // always sits fully on-screen. Re-runs while open on scroll/resize. `scrollHeight` stays the natural
  // content height even while a `maxHeight` cap is applied, so recompute is stable (no feedback loop).
  const reposition = React.useCallback(() => {
    const t = triggerRef.current?.getBoundingClientRect();
    if (!t) return;
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const natural = listRef.current?.scrollHeight ?? 0;
    const spaceBelow = vh - MARGIN - (t.bottom + GAP);
    const spaceAbove = t.top - GAP - MARGIN;
    let top: number;
    let maxHeight: number;
    let above = false;
    if (natural === 0 || natural <= spaceBelow || spaceBelow >= spaceAbove) {
      top = t.bottom + GAP;
      maxHeight = natural === 0 ? spaceBelow : Math.min(natural, spaceBelow);
    } else {
      maxHeight = Math.min(natural, spaceAbove);
      top = t.top - GAP - maxHeight;
      above = true;
    }
    top = Math.max(MARGIN, Math.min(top, vh - MARGIN - maxHeight));
    const horiz = align === "right" ? { right: vw - t.right } : { left: t.left };
    setPlace({ top, minWidth: t.width, maxHeight: Math.max(0, maxHeight), above, ...horiz });
  }, [align]);
  React.useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    reposition();
    const onReflow = () => reposition();
    window.addEventListener("scroll", onReflow, true);
    window.addEventListener("resize", onReflow);
    // The rows' natural height can change after the first measure: the workbench's scoped stylesheet reaches a
    // portal only once the shell marks it, a frame later (workbench/react/host.jsx), and fonts load late. The list
    // itself is capped, so watch the rows' box, which is not: a cap kept from unstyled rows was a one-row strip.
    const rows = listRef.current?.firstElementChild;
    const watch =
      rows && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onReflow) : null;
    if (rows) watch?.observe(rows);
    return () => {
      window.removeEventListener("scroll", onReflow, true);
      window.removeEventListener("resize", onReflow);
      watch?.disconnect();
    };
  }, [open, reposition, options.length]);

  // When opening, focus the current selection so ↑/↓ start from it.
  React.useEffect(() => {
    if (open) setActive(selectedIndex);
  }, [open, selectedIndex]);

  // Outside-click closes — but the list is portaled, so it counts as "inside" too.
  React.useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!rootRef.current?.contains(t) && !listRef.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  // Keep the active option scrolled into view as it changes — and once the height cap is applied
  // (`place`), so the current selection is visible even when the list flips up or scrolls.
  React.useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, open, place]);

  const choose = (i: number) => {
    const opt = options[i];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
  };

  const move = (dir: 1 | -1) => {
    setActive((cur) => {
      let next = cur;
      for (let n = 0; n < options.length; n++) {
        next = (next + dir + options.length) % options.length;
        if (!options[next]?.disabled) break;
      }
      return next;
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "Tab") {
      setOpen(false);
    } else if (e.key.length === 1) {
      // Type-ahead: jump to the next option whose label starts with the typed character.
      const ch = e.key.toLowerCase();
      const start = (active + 1) % options.length;
      for (let n = 0; n < options.length; n++) {
        const i = (start + n) % options.length;
        if (options[i] && !options[i]!.disabled && options[i]!.label.toLowerCase().startsWith(ch)) {
          setActive(i);
          break;
        }
      }
    }
  };

  return (
    // `className` lands on BOTH the positioning wrapper and the trigger. It used to reach only the
    // wrapper, so every caller passing a SIZE (`h-7`, `h-9`, `text-xs`, …) was silently ignored: the
    // button kept its 44px / 15px default and overflowed the box the caller had sized for it. The node
    // editor showed this most clearly — a `h-7 text-xs` gate select rendered full-size and spilled
    // out the bottom of its 216px node. Width/margin classes still work through the wrapper (the
    // trigger is `w-full`), and an explicit `w-*` now applies to both, which is the same result.
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        name={name}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        {...aria}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={onKeyDown}
        className={cn(
          "text-text hover:bg-panel-2 flex h-11 w-full items-center gap-1.5 rounded-none px-2.5 py-0 text-left text-base leading-none no-underline transition disabled:opacity-50",
          "focus-visible:font-semibold focus-visible:text-text-strong focus-visible:outline-none",
          className,
        )}
        // Open, the trigger takes the list's outline so the two join; at rest it stays naked with no underline.
        style={{ boxShadow: open ? "inset 0 0 0 1px var(--line)" : undefined }}
      >
        <span className={cn("min-w-0 flex-1 truncate leading-none", !selected && "text-muted")}>
          {selected ? selected.label : placeholder}
        </span>
        <Icons.ChevronDown
          className={cn("text-muted h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")}
        />
      </button>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={listRef}
            role="listbox"
            tabIndex={-1}
            aria-activedescendant={`${id ?? name ?? "sel"}-opt-${active}`}
            style={{
              position: "fixed",
              top: place?.top ?? 0,
              minWidth: place?.minWidth,
              maxHeight: place?.maxHeight,
              ...(place?.left !== undefined ? { left: place.left } : {}),
              ...(place?.right !== undefined ? { right: place.right } : {}),
              // Hidden for the pre-measure pass so it never flashes at the wrong spot.
              visibility: place ? "visible" : "hidden",
              boxShadow: "inset 0 0 0 1px var(--line), var(--shadow-pop, 0 8px 24px rgba(0,0,0,.18))",
            }}
            className="cagi-scroll animate-pop bg-panel z-[80] overflow-y-auto rounded-none"
          >
            <div role="presentation" className="py-1.5">
              {options.map((o, i) => {
                const isSel = o.value === value;
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="option"
                    id={`${id ?? name ?? "sel"}-opt-${i}`}
                    data-idx={i}
                    aria-selected={isSel}
                    disabled={o.disabled}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => choose(i)}
                    className={cn(
                      "flex min-h-11 w-full items-center gap-2.5 px-3.5 py-2 text-left text-sm transition disabled:opacity-40",
                      i === active ? "text-text-strong" : "text-text-soft",
                      isSel && "text-text-strong font-medium",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {isSel && <Icons.Check className="h-4 w-4 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>,
          // Inside an open modal <dialog> (the workbench's welcome), portal into it: a modal dialog is in the top
          // layer, so a list portaled to <body> would sit under it — unseen, and its clicks land on the dialog.
          rootRef.current?.closest("dialog") ?? document.body,
        )}
    </div>
  );
}
