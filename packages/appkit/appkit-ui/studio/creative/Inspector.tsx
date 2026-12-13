"use client";
import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { Menu, cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { KitIcon } from "./icons";

/**
 * The right dock's body for the selected thing: stacked sections. With nothing selected the app shows the document's
 * sections here. One column, hairlines between sections, no boxes.
 */
export function Inspector({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <div role="region" aria-label={label} data-inspector="" className={cn("flex min-h-0 flex-col overflow-y-auto text-[12px]", className)}>
      {children}
    </div>
  );
}

/**
 * One section: a chevron, the title, and at the right a reset (↺) or an on/off toggle (lightcraft's Light, Lumetri's
 * Basic Correction). Open state is the section's own unless `open` is given. A section that is off keeps its values
 * and shows them dimmed.
 */
export function InspectorSection({
  title,
  children,
  defaultOpen = true,
  open: openProp,
  onOpenChange,
  onReset,
  enabled,
  onEnabledChange,
  actions,
  id,
}: {
  title: string;
  children?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** A reset at the right of the header. */
  onReset?: () => void;
  /** An on/off toggle at the right of the header (with `onEnabledChange`). */
  enabled?: boolean;
  onEnabledChange?: (on: boolean) => void;
  /** More header controls, before the reset or toggle (an "Auto" pill). */
  actions?: ReactNode;
  id?: string;
}) {
  const t = useTranslations("editors.kit.creative");
  const [own, setOwn] = useState(defaultOpen);
  const open = openProp ?? own;
  const bodyId = useId();
  const toggle = () => {
    setOwn(!open);
    onOpenChange?.(!open);
  };
  const off = enabled === false;
  return (
    <section className="border-line border-b" data-section={id ?? title}>
      <header className="cagi-section-head flex h-8 items-center gap-1 pr-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
          className="text-text hover:text-text-strong flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[11.5px] font-medium"
        >
          <span className="text-muted grid w-3 place-items-center">{open ? <KitIcon.ChevronDown size={12} /> : <KitIcon.ChevronRight size={12} />}</span>
          <span className={cn("truncate", off && "text-muted")}>{title}</span>
        </button>
        {actions}
        {onReset && (
          <button type="button" aria-label={t("reset", { name: title })} title={t("reset", { name: title })} onClick={onReset} className="text-muted hover:text-text grid h-6 w-6 place-items-center rounded-sm">
            <KitIcon.Reset size={12} />
          </button>
        )}
        {onEnabledChange && (
          <button
            type="button"
            role="switch"
            aria-checked={!off}
            aria-label={off ? t("turnOn", { name: title }) : t("turnOff", { name: title })}
            title={off ? t("turnOn", { name: title }) : t("turnOff", { name: title })}
            onClick={() => onEnabledChange(off)}
            className={cn("grid h-6 w-6 place-items-center rounded-sm", off ? "text-muted hover:text-text" : "text-accent")}
          >
            <KitIcon.Power size={12} />
          </button>
        )}
      </header>
      {open && (
        <div id={bodyId} className={cn("cagi-section-body pb-2.5", off && "opacity-50")}>
          {children}
        </div>
      )}
    </section>
  );
}

export interface QuickAction {
  id: string;
  /** Its name: the tooltip and the accessible name (a quick action draws no text). */
  label: string;
  /** Its glyph: every quick action is an icon (owner, 2026-10-28). */
  icon: ReactNode;
  disabled?: boolean;
  run: () => void;
  /** A choice to make first (an adjustment, a filter, a layer style): the icon opens a menu of these. */
  items?: readonly QuickChoice[];
}

/** One choice of a quick action's menu: its name is content, so the menu shows it. */
export interface QuickChoice {
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  run: () => void;
}

/**
 * Quick actions at the end of an inspector (designcraft): a row of icon buttons for what fits the selection, each
 * named by its tooltip (docs/regions.md § property rows). An action with `items` opens a menu of them.
 */
export function QuickActions({ actions, title }: { actions: readonly QuickAction[]; title?: string }) {
  const t = useTranslations("editors.kit.creative");
  if (!actions.length) return null;
  return (
    <InspectorSection title={title ?? t("quickActions")} id="quick-actions">
      <div className="flex flex-wrap gap-0.5" data-quick-actions="">
        {actions.map((a) =>
          a.items ? (
            <IconMenu key={a.id} label={a.label} items={a.items} disabled={a.disabled} data-action={a.id}>
              {a.icon}
            </IconMenu>
          ) : (
            <IconAction key={a.id} label={a.label} onClick={a.run} disabled={a.disabled} data-action={a.id}>
              {a.icon}
            </IconAction>
          ),
        )}
      </div>
    </InspectorSection>
  );
}

/**
 * An icon that opens a choice (Add filter → Gaussian Blur, Add adjustment → Curves): the icon is the action, its name
 * the tooltip; the menu's rows are the choices by name.
 */
export function IconMenu({
  label,
  items,
  children,
  disabled,
  className,
  ...rest
}: {
  label: string;
  items: readonly QuickChoice[];
  children: ReactNode;
  disabled?: boolean;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  // One function for the menu's life, so a redraw of the dock hands the open menu nothing new.
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        {...rest}
        className={cn(
          "grid h-6 w-6 shrink-0 place-items-center rounded-sm disabled:opacity-40",
          open ? "bg-accent-soft text-text-strong" : "text-text-soft hover:bg-panel-3 hover:text-text-strong",
          className,
        )}
      >
        {children}
      </button>
      <Menu
        open={open}
        onClose={close}
        anchor={{ kind: "element", el: ref.current, align: "right" }}
        items={items.map((c) => ({ label: c.label, icon: c.icon, disabled: c.disabled, onSelect: c.run }))}
        emptySubmenuLabel=""
        width={200}
      />
    </>
  );
}

/**
 * A group's name inside a section (Lumetri's "Color" and "Light" under Basic Correction): small, muted, on the
 * section's inset. A section's own title is `InspectorSection`'s; this only divides one section's rows.
 */
export function InspectorSubhead({ children }: { children: ReactNode }) {
  return <div className="text-muted pb-0.5 pt-2 text-[10.5px] font-medium first:pt-0.5">{children}</div>;
}

/**
 * What a panel says when it has nothing to show ("Select a clip"): one muted line on the dock's inset. Inside a
 * section it sits on the section's inset; as a panel's whole body it takes the inset itself.
 */
export function InspectorEmpty({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p data-empty="" className={cn("cagi-panel-empty text-muted py-3 text-[11.5px]", className)}>
      {children}
    </p>
  );
}

/**
 * An action in a panel (docs/regions.md § property rows): an icon button, its name the tooltip and the accessible
 * name. An add is its thing's glyph with a plus in the corner (`@commandagi/ui` `AddIcon`); a remove is a bin.
 */
export function IconAction({
  label,
  onClick,
  children,
  disabled,
  pressed,
  tone,
  className,
  ...rest
}: {
  label: string;
  onClick?: () => void;
  children: ReactNode;
  disabled?: boolean;
  /** A toggle's state (Bold, a filter): drawn pressed. */
  pressed?: boolean;
  tone?: "danger";
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onClick}
      {...rest}
      className={cn(
        "grid h-6 w-6 shrink-0 place-items-center rounded-sm disabled:opacity-40",
        pressed ? "bg-accent-soft text-text-strong" : "text-text-soft hover:bg-panel-3 hover:text-text-strong",
        tone === "danger" && "hover:text-bad",
        className,
      )}
    >
      {children}
    </button>
  );
}
