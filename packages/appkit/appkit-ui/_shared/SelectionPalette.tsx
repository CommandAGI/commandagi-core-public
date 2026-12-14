"use client";

/**
 * THE SELECTION PALETTE — the pill of actions that floats near whatever is currently selected.
 *
 * Jacob's own name for it was "tooltip palette", which he flagged himself as the wrong phrase — a
 * tooltip is a passive hover hint, and this is neither passive nor hover-triggered: it appears on a
 * SELECTION (a text range, a shape, a sketch entity, a face) and holds ACTIONS, not information. It is
 * a fourth standing UX primitive alongside the toolbar, the tool rail (`studio/creative/ToolStrip.tsx`) and
 * the bottom prompt rail — one more place in the shell an editor can plug an affordance into, chosen by
 * PROXIMITY TO THE SELECTION rather than by a fixed screen edge.
 *
 * ## The relation, and why it is a declaration and not a switch
 *
 * `docs/architecture/platform/APPLET_SPEC.md` §0 states the rule this primitive follows: a fact about ONE app (there:
 * "what a file kind opens with") belongs on that app's own declaration, never in a table elsewhere keyed
 * by kind. The same law applies one level down, to what a SELECTION affords: a text run's actions are
 * Docs' business, a sketch entity's are 3D Design's, and neither editor's answer belongs inside this
 * component. So `SelectionPalette` never asks "what kind of selection is this" — it receives the
 * ALREADY-RESOLVED action list and renders it. The kind-to-actions lookup lives in each editor as a
 * `SelectionPaletteSource` (see below): one object literal, one entry per selection kind, found by kind
 * id — a lookup table, not a branch. `docs/records/decisions/2026-09-09-selection-palette-is-a-declaration-not-a-switch.md`
 * has the full design note, including a survey of what a dozen other editors would declare and the
 * cardinality rule for multi-select.
 *
 * ## Three control kinds, and nothing else
 *
 * An action is one of `"icon"` (a single tap — Copy, Delete), `"toggle"` (reflects live state — Bold is
 * ON or OFF on the current selection, and CAN be `"mixed"` when a multi-run/multi-item selection
 * disagrees), or `"dropdown"` (a named choice — Format, Replace with). These three cover every example
 * in the brief; a fourth kind is deliberately not provided until an editor's declaration cannot be
 * expressed in these three, because widening the control vocabulary is easy and narrowing it back after
 * editors depend on a fourth is not.
 *
 * ## Placement
 *
 * Anchored to a live rect (a `Range.getBoundingClientRect()`, an element's box) via `anchorRect`. Flips
 * above/below to stay clear of the anchor — NEVER over it, which is the one hard rule in the brief —
 * and clamps horizontally within the viewport. The caller owns computing/refreshing `anchorRect` (on
 * `selectionchange`, on scroll, on drag) because only the caller knows what changed; this component only
 * positions against whatever rect it is handed, on every render.
 *
 * An editor that has no spare room beside its selection docks the palette instead (`docked`): the
 * workbook's grid has a cell under every pixel beside a selection, so a floating pill there covers a
 * cell a person clicks (it took the click instead). That editor gives the palette a strip it owns
 * outside the cells (the grid's, under the formula bar) and renders it as a row: same actions, same
 * controls, no anchor and no floating position. Placement stays the editor's declaration — this
 * component never decides where it goes, it renders where its caller puts it.
 *
 * ## Touch and the OS's own selection menu
 *
 * On a coarse pointer, selecting TEXT already summons the platform's own bubble (Copy / Look Up / …)
 * directly over the selection — the exact spot this component would also want. Two floating pills
 * racing for the same few pixels is worse than either alone, and there is no reliable way to suppress
 * the OS bubble from web content. So on a coarse pointer, a `"text"`-kind selection renders NOTHING —
 * the editor's persistent toolbar (Docs/Decks already have one) remains the touch path for formatting,
 * exactly as it was before this component existed. Every OTHER selection kind (an image, a shape, a
 * sketch entity, a face) has no competing OS chrome — nothing there ever drew a selection bubble over an
 * arbitrary canvas hit — so the palette renders on touch for those kinds. `nonTextOnCoarse` lets a
 * caller override this for a kind it knows is safe; the default is the conservative one.
 *
 * ## Keyboard
 *
 * Reachable by continuing Tab from the selection (it portals to the end of `document.body`, so it sits
 * last in tab order — a real limitation for a selection made far up the page; revisit with a
 * roving-tabindex + focus-trap if that proves painful in practice). A docked palette is in its strip's
 * own place in that order instead. Esc calls `onDismiss`. It never calls `.focus()` on mount and never
 * moves the caret — typing must keep going straight through it.
 *
 * ## Motion
 *
 * The entrance fade/scale is `motion-reduce:transition-none` — `prefers-reduced-motion` gets an instant
 * appearance, never a cross-fade.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { isAnnotating } from "../studio/creative/keys";
import { Icons, Menu, cn, type MenuItem } from "@commandagi/ui";
import { useTranslations } from "../messages";
import { track } from "../host";

// ── The declaration shape ────────────────────────────────────────────────────────────────────────

/** One row in a dropdown action's menu. */
export interface SelectionPaletteMenuItem {
  value: string;
  label: string;
  /** This is the currently-applied choice (e.g. the block's current format). */
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/**
 * One control in the palette. `icon`/`toggle` fire `onSelect`; `dropdown` opens `items`. Every action
 * carries its own `label` — `packages/appkit/appkit-ui` CAN reach a translator (unlike `packages/appkit/ui`), so this
 * is resolved copy from the editor's own catalog, never a raw English default.
 */
export type SelectionPaletteAction =
  | {
      id: string;
      type: "icon";
      icon?: keyof typeof Icons;
      /** PRESENTATION ONLY escape hatch — same convention as `ToolMode.glyph` in `studio/creative/ToolStrip.tsx`: a
       *  drawn glyph (a literal "B"/"I"/"U" letterform, or a `lucide-react` icon from an editor that
       *  has not migrated to the house `Icons.*` set) for a control with no house icon. Never read by
       *  anything but this component. */
      glyph?: ReactNode;
      label: string;
      hint?: string;
      disabled?: boolean;
      destructive?: boolean;
      section?: string;
      /** Only the icon, even in a `labelled` palette (a colour chip, a lock). */
      iconOnly?: boolean;
      onSelect: () => void;
    }
  | {
      id: string;
      type: "toggle";
      icon?: keyof typeof Icons;
      glyph?: ReactNode;
      label: string;
      hint?: string;
      disabled?: boolean;
      section?: string;
      /** `"mixed"`: the selection spans both states (bold on some runs, not others) — rendered as a
       *  third, visually distinct state, never silently coerced to true or false. */
      active: boolean | "mixed";
      onSelect: () => void;
    }
  | {
      id: string;
      type: "dropdown";
      icon?: keyof typeof Icons;
      glyph?: ReactNode;
      /** Trigger text (e.g. the current format's name, "Body"). */
      label: string;
      hint?: string;
      disabled?: boolean;
      section?: string;
      items: SelectionPaletteMenuItem[];
    };

/** The minimum any editor's own selection-state type must carry to drive a palette: which declared
 *  kind it is, and how many things are selected (the cardinality rule — see the decision note). A
 *  richer editor selection type extends this with whatever ELSE that kind's resolver needs to read
 *  (current formatting, a range's shape, a constraint's operand count, …). */
export interface SelectionInfo {
  kind: string;
  count: number;
}

/**
 * AN EDITOR'S DECLARATION: one resolver PER SELECTION KIND, keyed by kind id — the same shape as the
 * op registry (`packages/domain/document/graph/registry.ts`: register a factory under a `type`, look it up
 * uniformly) and the mode list (`packages/domain/document/editors.ts`: one entry per mode). A resolver is a
 * FUNCTION rather than a static list because a selection's actions depend on its live state — which
 * format is currently applied, whether bold is mixed across the selection, how many faces are picked —
 * not just on its kind. This is a plain object literal, so "what does kind X afford" is answered by
 * reading one entry, never by tracing branches through a renderer.
 */
export type SelectionPaletteSource<S extends SelectionInfo> = {
  [K in S["kind"]]?: (selection: Extract<S, { kind: K }>) => SelectionPaletteAction[];
};

/** Resolve the current action list for a selection, or `[]` when nothing is selected or the selection's
 *  kind has no entry in the source (an editor may legitimately declare palettes for only SOME of its
 *  selection kinds). */
export function resolveSelectionPalette<S extends SelectionInfo>(
  source: SelectionPaletteSource<S>,
  selection: S | null | undefined,
): SelectionPaletteAction[] {
  if (!selection) return [];
  const resolve = (source as Record<string, ((s: S) => SelectionPaletteAction[]) | undefined>)[
    selection.kind
  ];
  return resolve ? resolve(selection) : [];
}

// ── Placement ─────────────────────────────────────────────────────────────────────────────────────

/** A `DOMRect`-shaped anchor in viewport coordinates — a `Range`/element's `getBoundingClientRect()`,
 *  or a hand-built box for a canvas hit (a sketch entity, a face) that has no DOM node of its own. */
export interface SelectionPaletteRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const GAP = 8; // distance from the anchor rect
const MARGIN = 8; // minimum breathing room from a viewport edge

function usePointerIsCoarse(): boolean {
  const [coarse, setCoarse] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia("(pointer: coarse)");
    const update = () => setCoarse(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, []);
  return coarse;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function SelectionPalette({
  actions,
  anchorRect,
  onDismiss,
  editorId,
  selectionKind,
  /** Skip the coarse-pointer text/OS-menu suppression for a kind the caller knows draws no native
   *  selection chrome (see the file header). Defaults to false — the conservative behavior. */
  nonTextOnCoarse = false,
  max,
  labelled = false,
  side = "above",
  docked = false,
  className,
}: {
  actions: readonly SelectionPaletteAction[];
  /** `null` ⇒ nothing selected, render nothing. Unused when `docked`. */
  anchorRect?: SelectionPaletteRect | null;
  onDismiss?: () => void;
  /** For `track()` — which editor this palette belongs to. */
  editorId: string;
  /** For `track()` — the declared selection kind that produced `actions`. */
  selectionKind: string;
  nonTextOnCoarse?: boolean;
  /** At most this many controls show; the rest are behind a "…" at the end (the creative apps' context bar). */
  max?: number;
  /** Icon actions show their label beside the icon ("Offset path", "Simplify"). */
  labelled?: boolean;
  /** Where the palette goes when there is room: over the selection, or under it (the creative apps' context bar). */
  side?: "above" | "below";
  /** Render as a row in the strip the editor owns (the workbook grid's, under the formula bar): no anchor, no
   *  floating position, no portal. `anchorRect` is unused; the palette shows while there are actions. */
  docked?: boolean;
  className?: string;
}) {
  const t = useTranslations("editors.kit.selectionPalette");
  const more = useTranslations("editors.kit.creative")("moreActions");
  const shown =
    max !== undefined && actions.length > max ? actions.slice(0, Math.max(0, max - 1)) : actions;
  const rest = shown.length < actions.length ? actions.slice(shown.length) : [];
  const coarse = usePointerIsCoarse();
  const paletteRef = useRef<HTMLDivElement | null>(null);
  // ONE Z-ORDER FOR AN EDITOR'S FLOATING CHROME: in an editor with operation panels (`[data-op-root]`, opPanel.tsx)
  // the palette is drawn inside that root, under the panels' layer (z-index 60), so a panel a person opened is never
  // covered by the bar of the selection behind it. An editor without one keeps the palette on the body.
  const markerRef = useRef<HTMLSpanElement | null>(null);
  // Inside a pane a fixed box is placed from the pane's corner when an ancestor is its containing block (a transform,
  // `contain`): this probe at fixed 0,0 says where that corner is, so the palette lands at the anchor's window place.
  const originRef = useRef<HTMLSpanElement | null>(null);
  const [host, setHost] = useState<HTMLElement | null | undefined>(undefined);
  useLayoutEffect(() => setHost(markerRef.current?.closest<HTMLElement>("[data-op-root]") ?? null), []);
  const [placed, setPlaced] = useState<{ top: number; left: number } | null>(null);
  const [entered, setEntered] = useState(false);

  const suppressed = coarse && selectionKind === "text" && !nonTextOnCoarse;
  const visible = !suppressed && actions.length > 0 && (docked || !!anchorRect);

  useLayoutEffect(() => {
    if (docked || !visible || !anchorRect) {
      setPlaced(null);
      return;
    }
    const el = paletteRef.current;
    const h = el?.offsetHeight ?? 44;
    const w = el?.offsetWidth ?? 160;
    const spaceAbove = anchorRect.top - MARGIN;
    const spaceBelow = window.innerHeight - MARGIN - (anchorRect.top + anchorRect.height);
    const placeAbove = side === "below" ? spaceBelow < h + GAP && spaceAbove >= h + GAP : spaceAbove >= h + GAP;
    const top = placeAbove ? anchorRect.top - h - GAP : anchorRect.top + anchorRect.height + GAP;
    const left = anchorRect.left + anchorRect.width / 2 - w / 2;
    const origin = originRef.current?.getBoundingClientRect();
    setPlaced({
      top: clamp(top, MARGIN, window.innerHeight - h - MARGIN) - (origin?.top ?? 0),
      left: clamp(left, MARGIN, window.innerWidth - w - MARGIN) - (origin?.left ?? 0),
    });
    // Re-measure on every anchor move and whenever the action set changes the pill's own size.
  }, [docked, visible, anchorRect, actions, side, host]);

  useEffect(() => {
    if (!placed) {
      setEntered(false);
      return;
    }
    const id = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(id);
  }, [placed === null]);

  useEffect(() => {
    if (!visible || !onDismiss) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !isAnnotating(e)) onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, onDismiss]);

  const controls = (
    <>
      {shown.map((action, i) => (
        <PaletteControl
          key={action.id}
          action={action}
          editorId={editorId}
          selectionKind={selectionKind}
          labelled={labelled}
          docked={docked}
          separatorBefore={
            i > 0 &&
            shown[i - 1]!.section !== undefined &&
            shown[i - 1]!.section !== action.section
          }
        />
      ))}
      {rest.length > 0 && (
        <DropdownControl
          more
          className={cn(docked ? DOCKED_BASE : PALETTE_BASE, "text-text-soft hover:bg-panel-2 hover:text-text")}
          action={{
            id: "more",
            type: "dropdown",
            label: more,
            items: rest.flatMap((a) =>
              a.type === "dropdown"
                ? a.items.map((it) => ({ ...it, label: `${a.label}: ${it.label}` }))
                : [
                    {
                      value: a.id,
                      label: a.label,
                      checked: a.type === "toggle" ? a.active === true : undefined,
                      disabled: a.disabled,
                      onSelect: () => {
                        a.onSelect();
                        trackAction(editorId, selectionKind, a.id);
                      },
                    },
                  ],
            ),
          }}
        />
      )}
    </>
  );

  // A docked palette is a row in the editor's own strip: exact-fit flush rectangular items, no nested rounded pills.
  if (docked) {
    if (!visible) return null;
    return (
      <div role="toolbar" aria-label={t("label")} className={cn("flex h-full items-stretch gap-0", className)}>
        {controls}
      </div>
    );
  }

  const marker = <span ref={markerRef} hidden data-selection-palette-of={editorId} />;
  if (!visible || typeof document === "undefined" || host === undefined) return marker;

  // The outer box takes the app scope when portalled (react/host.jsx marks body portals `.cagi-app`); the palette's
  // own utility classes are scoped below it.
  return (
    <>
      {marker}
      {createPortal(
    <div>
      <span ref={originRef} aria-hidden style={{ position: "fixed", top: 0, left: 0, width: 0, height: 0 }} />
      <div
        ref={paletteRef}
        role="toolbar"
        aria-label={t("label")}
        style={{
          position: "fixed",
          top: placed?.top ?? -9999,
          left: placed?.left ?? -9999,
          visibility: placed ? "visible" : "hidden",
          zIndex: host ? 55 : 70,
        }}
        className={cn(
          // Only the controls take the pointer: the rim of the bar never steals a press meant for the canvas under it.
          "border-line bg-panel pointer-events-none flex items-center gap-0.5 rounded-[6px] border p-0.5 shadow-lg [&>*]:pointer-events-auto",
          "transition-[opacity,transform] duration-100 motion-reduce:transition-none",
          entered ? "translate-y-0 opacity-100" : "translate-y-0.5 opacity-0",
          className,
        )}
        // Mousedown (not click) would steal the live selection before an action runs in a
        // contentEditable host — callers that need that guard apply it on their own action handlers,
        // since only the editor knows whether its selection lives in the DOM or in its own model.
      >
        {controls}
      </div>
    </div>,
        host ?? document.body,
      )}
    </>
  );
}

function trackAction(editorId: string, selectionKind: string, actionId: string) {
  track("selection_palette_action", { editorId, selectionKind, actionId });
}

function PaletteControl({
  action,
  editorId,
  selectionKind,
  separatorBefore,
  labelled,
  docked,
}: {
  action: SelectionPaletteAction;
  editorId: string;
  selectionKind: string;
  separatorBefore: boolean;
  labelled: boolean;
  docked: boolean;
}) {
  const Icon = action.icon ? Icons[action.icon] : undefined;
  const icon = action.glyph ?? (Icon ? <Icon className="h-3.5 w-3.5" /> : null);
  const content =
    labelled && action.type === "icon" && !action.iconOnly ? (
      <span className="flex items-center gap-1.5">
        {icon}
        <span className="text-[12px]">{action.label}</span>
      </span>
    ) : (
      icon
    );
  const base = docked ? DOCKED_BASE : PALETTE_BASE;

  return (
    <>
      {separatorBefore && (
        <span
          aria-hidden
          className={docked ? "bg-line h-full w-px shrink-0" : "bg-line mx-0.5 h-5 w-px shrink-0"}
        />
      )}
      {action.type === "dropdown" ? (
        <DropdownControl action={action} className={base} />
      ) : (
        <button
          type="button"
          title={action.hint ?? action.label}
          aria-label={action.label}
          aria-pressed={action.type === "toggle" ? action.active !== false : undefined}
          disabled={action.disabled}
          onClick={() => {
            action.onSelect();
            trackAction(editorId, selectionKind, action.id);
          }}
          className={cn(
            base,
            action.type === "icon" && (action as { destructive?: boolean }).destructive
              ? "text-bad hover:bg-bad/10"
              : action.type === "toggle" && action.active === true
                ? "bg-accent/12 text-accent"
                : action.type === "toggle" && action.active === "mixed"
                  ? "text-accent/70"
                  : "text-text-soft hover:bg-panel-2 hover:text-text",
          )}
        >
          {content}
        </button>
      )}
    </>
  );
}

/** Floating selection palette item: crisp 4px radius matching our unified technical compromise. */
const PALETTE_BASE = cn(
  "grid h-10 min-w-10 place-items-center rounded-[4px] px-2 text-xs font-medium transition-colors sm:h-7 sm:min-w-7 sm:px-1.5",
  "disabled:pointer-events-none disabled:opacity-40",
);

/** Docked strip item: exact-fit full-height rectangular cell with zero outer padding or rounded container chrome. */
const DOCKED_BASE = cn(
  "grid h-full min-w-8 place-items-center rounded-none px-2.5 text-[12px] font-medium transition-colors",
  "disabled:pointer-events-none disabled:opacity-40",
);

function DropdownControl({
  action,
  className,
  more = false,
}: {
  action: Extract<SelectionPaletteAction, { type: "dropdown" }>;
  className: string;
  /** The "…" that holds the actions past `max`. */
  more?: boolean;
}) {
  const t = useTranslations("editors.kit.selectionPalette");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const Icon = action.icon ? Icons[action.icon] : undefined;

  const items: MenuItem[] = useMemo(
    () =>
      action.items.map((it) => ({
        label: it.label,
        checked: it.checked,
        disabled: it.disabled,
        onSelect: it.onSelect,
      })),
    [action.items],
  );

  return (
    <>
      {more ? (
        <button
          ref={triggerRef}
          type="button"
          title={action.label}
          aria-label={action.label}
          aria-haspopup="menu"
          onClick={() => setOpen((o) => !o)}
          className={className}
        >
          <Icons.More className="h-4 w-4" />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          title={action.hint ?? action.label}
          disabled={action.disabled}
          onClick={() => setOpen((o) => !o)}
          className={cn(className, "text-text-soft hover:bg-panel-2 hover:text-text flex w-auto items-center gap-1")}
        >
          {action.glyph ?? (Icon && <Icon className="h-4 w-4" />)}
          <span className="max-w-[9rem] truncate">{action.label}</span>
          <Icons.ChevronDown className="h-3.5 w-3.5 shrink-0" />
        </button>
      )}
      <Menu
        open={open}
        items={items}
        anchor={{ kind: "element", el: triggerRef.current }}
        onClose={() => setOpen(false)}
        emptySubmenuLabel={t("emptySubmenu")}
      />
    </>
  );
}

/** For a caller that positions against an editor-owned rect (not a DOM node), a small helper to build
 *  one from x/y/width/height without importing `SelectionPaletteRect` at every call site. */
export function rectFrom(
  top: number,
  left: number,
  width: number,
  height: number,
): SelectionPaletteRect {
  return { top, left, width, height };
}

export type { RefObject };
