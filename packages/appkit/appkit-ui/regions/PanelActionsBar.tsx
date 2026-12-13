"use client";

/**
 * **The active panel's controls, in the row its region already has.**
 *
 * The ONE renderer for a {@link PanelAction} list. It is mounted by `RegionStrip` (so a panel's tools
 * ride in the tab row, right of the tabs and left of whatever the placement docks there — the bottom
 * pane's maximize button), and by any surface that hosts a panel body outside a region and therefore
 * has to draw the row itself. Same component, same behaviour, one definition.
 *
 * WIDTH IS THE WHOLE PROBLEM. On a phone the row is already tabs + maximize, and a graph publishes
 * seven controls. So the bar is measured against the room it actually has (`fitPanelActions`, pure and
 * tested) and everything it cannot fit goes into ONE menu — nothing is ever dropped, and the controls
 * that survive inline are chosen by declared priority rather than by which happened to be first. The
 * tab strip keeps its floor before any of this (`ACTION_TABS_MIN_W`): navigation outranks tools.
 *
 * Monochrome throughout — a pressed toggle is INKED (`text-text`), never tinted.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslations } from "../messages";
import {
  Button,
  Icons,
  IconButton,
  Menu,
  Select,
  cn,
  type DropMenuItem,
  type MenuItem,
} from "@commandagi/ui";
import { track } from "../host";
import {
  choiceDisplay,
  fitPanelActions,
  type PanelAction,
  type PanelChoice,
  type PanelControl,
  type PanelField,
  type PanelRange,
  type PanelReadout,
} from "./panelActions";

/**
 * How much room a row has for its actions: the row's own width, minus what the rest of it must keep.
 *
 * Lives beside the bar so every host that draws one measures it the same way — the region strip
 * (reserving the tab strip's floor) and a full-page editor drawing its own row (reserving its
 * breadcrumb) are the same measurement with a different reservation. Starts at `Infinity`, which
 * `fitPanelActions` reads as "not measured yet, shed nothing"; the layout effect lands the real number
 * before paint.
 *
 * **THE ELEMENT YOU HAND `ref` TO MUST BE LAYOUT-DRIVEN** — `flex-1`, `w-full`, a block — never
 * shrink-to-fit. This asks "how much room do my actions have"; measuring a box that is sized BY those
 * actions asks the box its own answer, and the two chase each other: shedding a control narrows the
 * row, the narrower row sheds another, the emptied row grows back. That is a live ResizeObserver loop
 * — React reports it as "Maximum update depth exceeded" from `measure` — and it is why the identity
 * guard below is not enough on its own. It stops the same number being committed twice; it cannot stop
 * two numbers alternating.
 */
export function useActionRowSpace(reserved: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // A ResizeObserver fires for every layout that touches the box and most of them land on the same
    // number. Commit only real changes: an unchanged width must not re-render the bar, because the bar
    // re-rendering is itself a layout that fires the observer again.
    const measure = () => {
      const next = Math.max(0, el.clientWidth - reserved);
      setAvailable((prev) => (prev === next ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [reserved]);
  return { ref, available };
}

/**
 * Whether the pointer is a FINGER — the one input every host of this bar has to ask about.
 *
 * Lives beside the bar because both hosts need the same answer and had started to answer it separately:
 * the region strip kept its own `matchMedia("(pointer: coarse)")` effect, and the app header was about
 * to grow a second copy of the same six lines. It is gated on pointer TYPE and never on viewport width,
 * because a 1024px-wide tablet is a finger and a 900px-wide browser window is a mouse.
 */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(pointer: coarse)");
    const sync = () => setCoarse(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return coarse;
}

/** The tone classes a {@link PanelReadout} may wear — semantic status only, per docs/product/DESIGN.md. */
const READOUT_TONE = {
  default: "text-muted",
  good: "text-good",
  warn: "text-warn",
  bad: "text-bad",
} as const;

/**
 * A CLOSED SET, inline — segments when they fit, a dropdown when they do not.
 *
 * Which one is decided by `choiceDisplay` in the pure module rather than here, so the width the row
 * measured and the control it draws can never be two different controls.
 */
function ChoiceControl({
  control,
  onPick,
  coarse,
  emptySubmenuLabel,
}: {
  control: PanelChoice;
  onPick: (value: string) => void;
  coarse?: boolean;
  emptySubmenuLabel: string;
}) {
  // A columned choice is neither a pill row nor a select — it is a menu with a rule down it.
  if (control.columns?.length) {
    return (
      <ColumnChoiceControl
        control={control}
        onPick={onPick}
        coarse={coarse}
        emptySubmenuLabel={emptySubmenuLabel}
      />
    );
  }
  if (choiceDisplay(control) === "select") {
    return (
      <Select
        className="h-7 w-32 shrink-0 text-xs leading-none"
        value={control.value}
        onChange={onPick}
        disabled={control.disabled}
        placeholder={control.label}
        aria-label={control.hint ?? control.label}
        options={control.options.map((option) => ({
          value: option.value,
          label: option.label,
          disabled: option.disabled,
        }))}
      />
    );
  }
  return (
    <div
      role="radiogroup"
      aria-label={control.hint ?? control.label}
      // Naked segments: active and focused options bolden ink and stroke weight with no underline.
      className="flex shrink-0 items-center gap-0.5"
    >
      {control.options.map((option) => {
        const on = option.value === control.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={control.disabled || option.disabled}
            title={option.hint ?? option.label}
            onClick={() => onPick(option.value)}
            className={cn(
              "grid h-7 place-items-center rounded-none px-2.5 text-[11px] font-medium no-underline shadow-none transition focus-visible:font-semibold focus-visible:text-text-strong focus-visible:no-underline focus-visible:outline-none focus-visible:[&_svg]:stroke-[2.5] disabled:opacity-40",
              option.icon !== undefined && "w-7 px-0",
              on
                ? "bg-transparent font-semibold text-text-strong [&_svg]:stroke-[2.5]"
                : "text-text-soft hover:text-text-strong",
              coarse && "relative after:absolute after:-inset-1 after:content-['']",
            )}
          >
            {option.icon ?? option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A live text field — the one control in the row that is typed into rather than pressed — plus, when
 * the descriptor carries `suggestions`, the type-ahead results under it.
 *
 * The results popover is drawn HERE, from the descriptor's option list, and never handed in as a node:
 * a search box's results are the most important thing on the row and the least readable thing inside a
 * `ReactNode`.
 */
function FieldControl({ control }: { control: PanelField }) {
  const [focused, setFocused] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const hits = control.suggestions;
  useEffect(() => {
    if (!focused) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setFocused(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [focused]);
  const open = focused && hits !== undefined && control.value.trim() !== "";
  return (
    <div ref={boxRef} className="relative shrink-0" style={{ width: control.width ?? 176 }}>
      {control.icon !== undefined && (
        <span
          aria-hidden
          className="text-muted pointer-events-none absolute inset-y-0 left-2 flex items-center"
        >
          {control.icon}
        </span>
      )}
      {control.pending && (
        <Icons.Spinner
          aria-hidden
          className="text-text-soft absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 animate-spin"
        />
      )}
      {open && (
        <div className="border-line bg-bg absolute right-0 top-full z-20 mt-1 max-h-80 w-[min(20rem,80vw)] overflow-y-auto rounded-2xl border p-1 shadow-lg">
          {hits.length === 0 ? (
            <p className="text-text-soft px-3 py-3 text-sm">
              {control.emptyLabel ?? control.label}
            </p>
          ) : (
            <ul className="flex flex-col">
              {hits.map((hit) => (
                <li key={hit.value}>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      control.onPickSuggestion?.(hit.value);
                      setFocused(false);
                    }}
                    className="hover:bg-panel flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left"
                  >
                    {hit.icon}
                    <span className="min-w-0 flex-1">
                      <span className="text-text-strong block truncate text-sm">{hit.label}</span>
                      {hit.hint && (
                        <span className="text-text-soft font-mono text-[11px]">{hit.hint}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <input
        onFocus={() => setFocused(true)}
        type="text"
        value={control.value}
        disabled={control.disabled}
        placeholder={control.placeholder ?? control.label}
        aria-label={control.hint ?? control.label}
        onChange={(e) => control.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && control.onSubmit) {
            e.preventDefault();
            control.onSubmit();
          }
        }}
        className={cn(
          // Tight h-7 vertical alignment matching header labels and combo boxes beside it.
          "border-line text-text placeholder:text-muted h-7 w-full rounded-none border-0 border-b bg-transparent px-2.5 py-0 text-xs leading-none outline-none transition",
          "focus:border-accent disabled:opacity-50",
          control.icon !== undefined && "pl-7",
        )}
      />
    </div>
  );
}

/** A live status word that is NOT a button. It competes for the same pixels, so it sheds by the same rule. */
function ReadoutControl({ control }: { control: PanelReadout }) {
  return (
    <span
      title={control.hint ?? control.label}
      className={cn(
        "shrink-0 truncate px-1.5 text-[11px] tabular-nums",
        READOUT_TONE[control.tone ?? "default"],
        control.disabled && "opacity-50",
      )}
    >
      {control.icon}
      {control.text}
    </span>
  );
}

/**
 * A CLOSED SET drawn as a two-(or more)-column menu — {@link PanelChoice.columns}.
 *
 * The trigger states the CURRENT SELECTION rather than the control's name, because that is the fact the
 * reader needs from a row they are not currently using: "vs Rest" says what the numbers beside it are
 * measured against, where "Reference" would only say that a control exists.
 */
function ColumnChoiceControl({
  control,
  onPick,
  coarse,
  emptySubmenuLabel,
}: {
  control: PanelChoice;
  onPick: (value: string) => void;
  coarse?: boolean;
  emptySubmenuLabel: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const byValue = new Map(control.options.map((o) => [o.value, o]));
  const current = byValue.get(control.value);

  const row = (value: string): MenuItem | null => {
    const option = byValue.get(value);
    if (!option) return null;
    return {
      label: option.label,
      ...(option.icon !== undefined ? { icon: option.icon } : {}),
      ...(option.hint
        ? { trailing: <span className="text-muted text-[11px]">{option.hint}</span> }
        : {}),
      checked: value === control.value,
      disabled: option.disabled,
      onSelect: () => onPick(value),
    };
  };

  const columns: MenuItem[][] = control.columns!.map((column) => {
    const rows: MenuItem[] = [];
    if (column.heading) rows.push({ label: `heading-${column.heading}`, heading: column.heading });
    const limit = column.inlineLimit ?? column.options.length;
    const inline = column.options.slice(0, limit);
    const rest = column.options.slice(limit);
    for (const value of inline) {
      const item = row(value);
      if (item) rows.push(item);
    }
    if (rest.length) {
      rows.push({
        label: column.moreLabel ?? "",
        trailing: <span className="text-muted text-[11px]">{rest.length}</span>,
        children: rest.map(row).filter((r): r is MenuItem => r !== null),
      });
    }
    return rows;
  });

  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={control.disabled}
        title={control.hint ?? control.label}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "border-line bg-panel text-text-soft hover:text-text-strong flex h-[23px] shrink-0 items-center gap-1.5 rounded-md border px-1.5 text-[10.5px] font-medium transition disabled:opacity-40",
          open && "border-line-strong text-text-strong",
          coarse && "relative after:absolute after:-inset-1 after:content-['']",
        )}
      >
        <span className="text-muted">{control.label}</span>
        <span className="text-text-strong font-mono">{current?.label ?? control.value}</span>
        <Icons.ChevronDown className="h-3 w-3" />
      </button>
      <Menu
        emptySubmenuLabel={emptySubmenuLabel}
        open={open}
        onClose={() => setOpen(false)}
        anchor={{ kind: "element", el: ref.current, align: "right" }}
        items={[]}
        columns={columns}
        width={236}
      />
    </>
  );
}

/**
 * A button with its own chevron — a SPLIT button when it also has a default action, a plain dropdown
 * when it has not. The menu is built from `PanelAction` descriptors, so its rows carry the same label /
 * pressed / disabled facts the row's own controls do and describe through the same function.
 */
function MenuControl({
  control,
  onRun,
  onPick,
  className,
  coarse,
  moreLabel,
  emptySubmenuLabel,
}: {
  control: PanelAction;
  onRun: (action: PanelAction, via: "inline" | "overflow") => void;
  onPick: (choice: PanelChoice, value: string, via: "inline" | "overflow") => void;
  className?: string;
  coarse?: boolean;
  moreLabel: string;
  emptySubmenuLabel: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const items = panelMenuItems(control.menu ?? [], { onRun, onPick, emptySubmenuLabel });
  const primary = control.emphasis === "primary";
  // A menu-only control (no default action) is named by itself: the glyph IS the control, not a chevron beside one.
  const toggleLabel = control.onSelect ? moreLabel : (control.hint ?? control.label);
  return (
    <>
      {control.onSelect && (
        <Button
          size="sm"
          variant={primary ? "primary" : "ghost"}
          disabled={control.disabled}
          onClick={() => onRun(control, "inline")}
          aria-label={control.label}
          title={control.hint ? `${control.label}\n${control.hint}` : control.label}
          className={cn("shrink-0 gap-1.5 rounded-r-none pr-1.5", className)}
        >
          {control.icon}
        </Button>
      )}
      <IconButton
        ref={ref}
        size="sm"
        aria-label={toggleLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        title={toggleLabel}
        disabled={control.disabled}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "shrink-0 no-underline shadow-none focus-visible:font-semibold focus-visible:text-text-strong focus-visible:no-underline focus-visible:[&_svg]:stroke-[2.5]",
          control.onSelect && "-ml-0.5 w-5 rounded-l-none",
          open && "text-text-strong [&_svg]:stroke-[2.5]",
          coarse && "relative after:absolute after:-inset-1 after:content-['']",
        )}
      >
        {control.onSelect ? (
          <Icons.ChevronDown size={16} strokeWidth={2} />
        ) : (
          (control.icon ?? <Icons.More size={18} strokeWidth={2} />)
        )}
      </IconButton>
      <Menu
        emptySubmenuLabel={emptySubmenuLabel}
        open={open}
        onClose={() => setOpen(false)}
        anchor={{ kind: "element", el: ref.current, align: "right" }}
        items={items}
        width={224}
      />
    </>
  );
}

/**
 * A CONTINUOUS SETTING — the slider, plus its current value spelled out beside it.
 *
 * The number is not decoration: a range whose value you cannot read is one you can only set by feel,
 * and it is the same fact `describeAction` puts in the projection. `inMenu` pads it to a menu row's
 * rhythm (the menu row already insets it) and gives the track whatever the row has left, so the row
 * never outgrows its menu.
 */
function RangeControl({ control, inMenu = false }: { control: PanelRange; inMenu?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2",
        inMenu ? "w-full min-w-0 py-0.5" : "shrink-0 px-1",
      )}
    >
      {control.icon !== undefined &&
        (inMenu ? (
          // The menu's own rows draw a 16px glyph; the slider's lines up with them.
          <span className="grid size-4 shrink-0 place-items-center [&>svg]:size-4">
            {control.icon}
          </span>
        ) : (
          control.icon
        ))}
      <input
        type="range"
        min={control.min}
        max={control.max}
        step={control.step ?? 1}
        value={control.value}
        disabled={control.disabled}
        aria-label={control.label}
        title={control.hint ?? control.label}
        onChange={(e) => control.onChange(Number(e.target.value))}
        className={cn("accent-accent h-1 cursor-pointer", inMenu ? "min-w-0 flex-1" : "w-24")}
      />
      <span className="text-muted w-11 shrink-0 whitespace-nowrap text-end text-[11px] tabular-nums">
        {control.value}
        {control.unit ?? ""}
      </span>
    </div>
  );
}

/**
 * ONE control as a menu row — recursive, so a split button's alternates keep their own submenus and a
 * shed choice becomes a submenu of checked options.
 *
 * Every kind has a menu form, because "shed into the menu" has to be true for ALL of them or the
 * narrowest row silently loses a control. The two that cannot be a row at all — a live field, and a
 * readout that is not a button — become a custom row the SHELL renders from the descriptor; never a
 * node a caller handed in.
 */
function menuRow(
  control: PanelControl,
  onRun: (action: PanelAction, via: "inline" | "overflow") => void,
  onPick: (choice: PanelChoice, value: string, via: "inline" | "overflow") => void,
  emptySubmenuLabel: string,
): MenuItem {
  switch (control.kind) {
    case undefined:
    case "action": {
      const nested = control.menu ?? [];
      return {
        label: control.text != null ? `${control.label} (${control.text})` : control.label,
        icon: control.icon,
        disabled: control.disabled,
        ...(control.tone === "danger" ? { tone: "danger" as const } : {}),
        ...(control.pressed !== undefined ? { checked: control.pressed } : {}),
        ...(nested.length > 0
          ? { children: nested.map((c) => menuRow(c, onRun, onPick, emptySubmenuLabel)) }
          : {}),
        ...(control.onSelect ? { onSelect: () => onRun(control, "overflow") } : {}),
      };
    }
    case "choice":
      return {
        label: `${control.label}: ${
          control.options.find((o) => o.value === control.value)?.label ?? control.value
        }`,
        icon: control.icon,
        disabled: control.disabled,
        children: control.options.map((option) => ({
          label: option.label,
          icon: option.icon,
          disabled: option.disabled,
          checked: option.value === control.value,
          onSelect: () => onPick(control, option.value, "overflow"),
        })),
      };
    case "field":
      return { label: control.id, render: <FieldControl control={{ ...control, width: 200 }} /> };
    case "readout":
      return {
        label: control.id,
        render: (
          <div className="text-muted flex items-center gap-2 px-3 py-1.5 text-[11px]">
            <span>{control.label}</span>
            <ReadoutControl control={control} />
          </div>
        ),
      };
    // A slider cannot be a menu ROW — a row is a thing you pick — so it renders in place, exactly as a
    // field and a readout do. This is the shape Files' zoom actually has: it has always lived inside
    // the options menu rather than on the row.
    case "range":
      return { label: control.id, render: <RangeControl control={control} inMenu /> };
  }
}

/**
 * A list of controls as MENU ROWS, with their groups turned back into the two rows a menu needs that
 * are not controls: a hairline where the group changes, and a heading when the new group is named.
 *
 * Exported because the header bar is not the only host that draws a menu from descriptors — the Code
 * app's terminal launcher renders the same descriptors in its own `Menu`. One projection, several
 * hosts, exactly as there is one `PanelActionsBar` for several rows.
 */
export function panelMenuItems(
  controls: readonly PanelControl[],
  opts: {
    onRun: (action: PanelAction, via: "inline" | "overflow") => void;
    onPick: (choice: PanelChoice, value: string, via: "inline" | "overflow") => void;
    emptySubmenuLabel: string;
  },
): MenuItem[] {
  const out: MenuItem[] = [];
  let group: string | undefined;
  controls.forEach((control, i) => {
    if (i > 0 && control.group !== group) out.push({ label: `sep-${i}`, separator: true });
    if (control.group && control.group !== group)
      out.push({ label: `head-${i}`, heading: control.group });
    group = control.group;
    out.push(menuRow(control, opts.onRun, opts.onPick, opts.emptySubmenuLabel));
  });
  return out;
}

/**
 * A `DropMenuItem[]` (what a MENU is authored as everywhere in the app) projected onto descriptors.
 *
 * The direction matters: a toolbar ROW is described data and a menu's ROWS are too, but a menu is not a
 * toolbar and `DropMenuItem` stays the shape editors write their File/Export menus in — ten editor
 * packages author dozens of rows each, and rewriting them would buy nothing the projection does not.
 * What this converts is the SEAM: the moment a menu becomes a control in a row, it has to be readable,
 * so it is turned into descriptors here instead of being handed to the shell as markup.
 *
 * The two rows a menu has that are not controls are folded the way the descriptor already models them:
 * a `heading` becomes the following rows' {@link PanelControlBase.group}, and a `separator` starts an
 * unnamed one. A row with no handler and no children is a {@link PanelReadout} — not a disabled button,
 * because "you cannot press this" and "this is not a button" are different answers.
 */
export function dropMenuToControls(
  items: readonly DropMenuItem[],
  idPrefix: string,
): PanelControl[] {
  const out: PanelControl[] = [];
  let group: string | undefined;
  items.forEach((item, i) => {
    if (item.heading !== undefined) {
      group = item.heading;
      return;
    }
    if (item.separator) {
      group = "";
      return;
    }
    const id = `${idPrefix}-${i}`;
    const children = item.children ? dropMenuToControls(item.children, id) : [];
    if (!item.onSelect && children.length === 0) {
      out.push({ kind: "readout", id, label: item.label, text: item.label, group });
      return;
    }
    out.push({
      id,
      label: item.label,
      icon: item.icon,
      disabled: item.disabled,
      group,
      ...(item.tone === "danger" ? { tone: "danger" as const } : {}),
      ...(item.checked !== undefined ? { pressed: item.checked } : {}),
      ...(children.length > 0 ? { menu: children } : {}),
      ...(item.onSelect ? { onSelect: item.onSelect } : {}),
    } as PanelControl);
  });
  return out;
}

export function PanelActionsBar({
  actions,
  available,
  region,
  panelId,
  coarse,
  scope = "panel",
  ariaLabel,
  className,
}: {
  actions: PanelControl[];
  /**
   * Px of row left for the controls (Infinity when the row has not been measured yet — see
   * {@link fitPanelActions}).
   */
  available: number;
  /** Analytics only: which row this is and what it belongs to. */
  region: string;
  panelId: string;
  /**
   * The pointer is a finger: hit areas grow to 44px via a negative-inset pseudo-element, so the row
   * stays 36px tall and the glyphs stay 20px. Gated on POINTER TYPE, never on viewport width.
   */
  coarse?: boolean;
  /**
   * Whose row this is, for a screen reader: one panel's tools, or the whole app's.
   *
   * The NAME comes from this component's own catalog rather than from the host, because the host would
   * otherwise need a string for a control it does not own — which is what left `app.shell.appTools`
   * stranded in the web catalog after the bar moved into the kit.
   */
  scope?: "panel" | "app";
  /** An explicit override, for a row that is neither. */
  ariaLabel?: string;
  className?: string;
}) {
  const t = useTranslations("editors.kit.regions.panelActionsBar");
  const moreRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const { inline, overflow } = fitPanelActions(actions, available);

  const run = useCallback(
    (action: PanelAction, via: "inline" | "overflow") => {
      track("panel_action", { region, panel: panelId, action: action.id, via });
      action.onSelect?.();
    },
    [region, panelId],
  );
  const pick = useCallback(
    (control: PanelChoice, value: string, via: "inline" | "overflow") => {
      track("panel_action", { region, panel: panelId, action: control.id, via, value });
      control.onChange(value);
    },
    [region, panelId],
  );

  if (actions.length === 0) return null;

  const hit = coarse
    ? "relative shrink-0 after:absolute after:-inset-1 after:content-['']"
    : "shrink-0";
  const menuItems = panelMenuItems(overflow, {
    onRun: run,
    onPick: pick,
    emptySubmenuLabel: t("emptySubmenu"),
  });

  return (
    <div
      className={cn("flex shrink-0 items-center gap-0.5", className)}
      role="toolbar"
      aria-label={ariaLabel ?? (scope === "app" ? t("appTools") : t("panelTools"))}
    >
      {inline.map((c) => {
        switch (c.kind) {
          case "choice":
            return (
              <ChoiceControl
                key={c.id}
                control={c}
                coarse={coarse}
                emptySubmenuLabel={t("emptySubmenu")}
                onPick={(value) => pick(c, value, "inline")}
              />
            );
          case "field":
            return <FieldControl key={c.id} control={c} />;
          case "readout":
            return <ReadoutControl key={c.id} control={c} />;
          case "range":
            return <RangeControl key={c.id} control={c} />;
          case undefined:
          case "action":
            break;
        }
        const a: PanelAction = c;
        if ((a.menu?.length ?? 0) > 0) {
          return (
            <MenuControl
              key={a.id}
              control={a}
              onRun={run}
              coarse={coarse}
              onPick={pick}
              moreLabel={t("moreOptions", { label: a.label })}
              emptySubmenuLabel={t("emptySubmenu")}
            />
          );
        }
        if (a.emphasis === "primary") {
          // The page's MAIN affordance: a naked glyph in the accent ink, no fill (owner, 2026-11-22: "naked icon
          // style, not filled button"). Its words are its name and its tooltip, never beside the glyph
          // (docs/regions.md § toolbars are icons).
          return (
            <IconButton
              key={a.id}
              size="sm"
              disabled={a.disabled}
              onClick={() => run(a, "inline")}
              aria-pressed={a.pressed}
              aria-label={a.label}
              title={a.hint ? `${a.label}\n${a.hint}` : a.label}
              className={cn(hit, a.tone === "danger" ? "text-bad" : "text-accent hover:text-accent")}
            >
              {a.icon}
            </IconButton>
          );
        }
        return a.text != null ? (
          // toolbar-words: a readout that is its own button. The number is the point of it, so it is shown rather than
          // hidden behind a glyph — and clicking it is the action (the graph's zoom → back to 100%).
          <button
            key={a.id}
            type="button"
            onClick={() => run(a, "inline")}
            disabled={a.disabled}
            aria-label={a.hint ?? a.label}
            title={a.hint ?? a.label}
            className={cn(
              "text-text-soft hover:text-text-strong h-9 rounded px-1.5 text-[11px] tabular-nums transition-colors disabled:opacity-50",
              coarse ? "relative after:absolute after:-inset-1 after:content-['']" : "",
              "shrink-0",
            )}
          >
            {a.text}
          </button>
        ) : (
          <IconButton
            key={a.id}
            size="sm"
            onClick={() => run(a, "inline")}
            disabled={a.disabled}
            aria-pressed={a.pressed}
            aria-label={a.hint ?? a.label}
            title={a.hint ?? a.label}
            className={cn(
              hit,
              "no-underline shadow-none focus-visible:font-semibold focus-visible:text-text-strong focus-visible:no-underline focus-visible:[&_svg]:stroke-[2.5]",
              a.pressed && "font-semibold text-text-strong [&_svg]:stroke-[2.5]",
              a.tone === "danger" && "text-bad",
            )}
          >
            {a.icon}
          </IconButton>
        );
      })}
      {overflow.length > 0 && (
        <>
          <IconButton
            ref={moreRef}
            size="sm"
            aria-label={t("moreTools")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={t("moreTools")}
            // A stable hook for a test that a row does NOT shed into a second ⋯: a page's row sheds into its pane's
            // menu by descriptor (react/pages.jsx HeaderBridge), and its words are localized while this is not.
            data-panel-actions-more=""
            onClick={() => setMenuOpen((v) => !v)}
            className={cn(
              hit,
              "no-underline shadow-none focus-visible:text-text-strong focus-visible:no-underline focus-visible:[&_svg]:stroke-[2.5]",
              menuOpen && "text-text-strong [&_svg]:stroke-[2.5]",
            )}
          >
            <Icons.More size={18} strokeWidth={2} />
          </IconButton>
          <Menu
            emptySubmenuLabel={t("emptySubmenu")}
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            anchor={{ kind: "element", el: moreRef.current, align: "right" }}
            items={menuItems}
            width={208}
          />
        </>
      )}
    </div>
  );
}
