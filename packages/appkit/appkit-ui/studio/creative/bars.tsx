"use client";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Menu, cn, type MenuItem } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { KitIcon } from "./icons";

// ── options bar ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The active tool's settings in one row above the canvas (Photoshop's options bar). Put it in FocusFrame's `toolbar`.
 * Children are `OptionField`s and `OptionsSeparator`s.
 *
 * It is one line at every width, as tall as the shell's tab strip (owner, 2026-10-31: never a second row, never a
 * scroll bar): the fields past the edge are hidden in the row and shown in the More (⋯) menu at its end, so the canvas
 * under it never moves.
 */
export function OptionsBar({
  children,
  label,
  className,
  rowClassName = "gap-3 px-2",
  ...marks
}: { children: ReactNode; label?: string; className?: string; rowClassName?: string } & { [mark: `data-${string}`]: string }) {
  const tMore = useTranslations("editors.kit.regions.panelActionsBar");
  const outer = useRef<HTMLDivElement | null>(null);
  const row = useRef<HTMLDivElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const [folded, setFolded] = useState(0);
  const [open, setOpen] = useState(false);
  // Which fields fit, measured on every resize and every change of the fields. A folded field keeps its place in the
  // row (visibility, not display), so measuring does not move what it measures.
  useLayoutEffect(() => {
    const box = outer.current, el = row.current;
    if (!box || !el) return;
    const measure = () => {
      // What draws nothing (a hidden file input beside an Add button) takes no room and ends nothing.
      const items = ([...el.children] as HTMLElement[]).filter((e) => e.offsetParent !== null || e.style.visibility === "hidden");
      const right = (e: HTMLElement) => e.offsetLeft + e.offsetWidth;
      const room = box.clientWidth - 8;
      const last = items[items.length - 1];
      const all = !last || right(last) <= room;
      let n = 0;
      for (const e of items) {
        const past = !all && right(e) > room - MORE_W;
        if (e.style.visibility !== (past ? "hidden" : "")) e.style.visibility = past ? "hidden" : "";
        if (past) n++;
      }
      setFolded(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    const mo = new MutationObserver(measure);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, []);
  // The menu holds the same fields in the same order; it shows the ones the row hides.
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const items = [...menu.current.children] as HTMLElement[];
    const inRow = items.length - folded;
    items.forEach((e, i) => (e.style.display = i < inRow ? "none" : ""));
  });
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (e.target instanceof Node && outer.current?.contains(e.target)) return;
      setOpen(false);
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  useEffect(() => {
    if (folded === 0) setOpen(false);
  }, [folded]);
  const more = tMore("moreTools");
  return (
    <div ref={outer} className={cn("relative flex h-8 min-w-0 flex-1 items-center", className)}>
      <div
        ref={row}
        role="toolbar"
        aria-label={label}
        data-options-bar=""
        {...marks}
        className={cn("relative flex h-8 min-w-0 flex-1 items-center overflow-hidden whitespace-nowrap text-[11.5px]", rowClassName)}
      >
        {children}
      </div>
      {folded > 0 ? (
        <button
          type="button"
          title={more}
          aria-label={more}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="text-text-soft hover:bg-panel-3 hover:text-text absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-sm"
        >
          <KitIcon.More size={16} />
        </button>
      ) : null}
      {open ? (
        <div
          ref={menu}
          role="group"
          aria-label={more}
          className="bg-panel border-line absolute right-1 top-full z-50 mt-1 flex max-w-[min(420px,90vw)] flex-col items-start gap-2 rounded-md border p-2 text-[11.5px] shadow-lg"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
/** The More tile's width with its gap (px). */
const MORE_W = 32;

/** One setting of the options bar: its label (the kit adds the colon, ":" or "：") and its control, named as a group. */
export function OptionField({ label, children }: { label: string; children: ReactNode }) {
  const t = useTranslations("editors.kit.creative");
  return (
    <span role="group" aria-label={label} className="inline-flex shrink-0 items-center gap-1.5">
      <span className="text-text-soft whitespace-nowrap">{t("fieldLabel", { label })}</span>
      {children}
    </span>
  );
}

export function OptionsSeparator() {
  return <span aria-hidden className="bg-line h-4 w-px shrink-0" />;
}

// ── status bar ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A hint: what the pointer can do now. `keys` is the gesture ("Click", "Shift+Click"), shown bold. */
export interface Hint {
  keys: string;
  text: string;
}

export const DEFAULT_ZOOM_PRESETS = [0.25, 0.5, 1, 2, 4] as const;

/**
 * The foot of the app (FocusFrame `status`): the zoom field with presets, the page or frame navigator ("‹ 3 / 13 ›"),
 * the hint line ("**Click** an anchor to select it | **Drag** to move"), and the document's facts at the right
 * (size, colour, layers). Each part is shown only when given.
 */
export function StatusBar({
  zoom,
  navigator,
  hints,
  facts,
  children,
}: {
  zoom?: { value: number; onChange: (z: number) => void; onFit?: () => void; presets?: readonly number[]; min?: number; max?: number };
  navigator?: { index: number; count: number; onChange: (index: number) => void; label?: string; display?: (index: number) => string; parse?: (text: string) => number | null };
  hints?: readonly Hint[];
  facts?: readonly ReactNode[];
  children?: ReactNode;
}) {
  return (
    <div role="status" aria-live="off" data-status-bar="" className="border-line bg-panel text-text-soft flex h-7 shrink-0 items-center gap-3 border-t px-2 text-[11px]">
      {zoom && <ZoomField {...zoom} />}
      {navigator && navigator.count > 1 && <Navigator {...navigator} />}
      {hints && hints.length > 0 && (
        <span className="min-w-0 flex-1 truncate" data-hints="">
          {hints.map((h, i) => (
            <Fragment key={i}>
              {i > 0 && <span className="text-line-strong mx-2">|</span>}
              <b className="text-text font-semibold">{h.keys}</b> {h.text}
            </Fragment>
          ))}
        </span>
      )}
      {!hints?.length && <span className="flex-1" />}
      {children}
      {facts?.map((f, i) => (
        <span key={i} className="text-muted shrink-0 whitespace-nowrap font-mono text-[10.5px] tabular-nums">
          {f}
        </span>
      ))}
    </div>
  );
}

/** "52%": typed and Enter, arrows step through the presets, the chevron lists them and Fit. */
function ZoomField({ value, onChange, onFit, presets = DEFAULT_ZOOM_PRESETS, min = 0.01, max = 64 }: NonNullable<Parameters<typeof StatusBar>[0]["zoom"]>) {
  const t = useTranslations("editors.kit.creative");
  const shown = `${Math.round(value * 1000) / 10}%`;
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  useEffect(() => setDraft(null), [value]);
  const set = (z: number) => onChange(Math.min(max, Math.max(min, z)));
  const commit = () => {
    if (draft === null) return;
    const n = parseFloat(draft);
    setDraft(null);
    if (Number.isFinite(n) && n > 0) set(n / 100);
  };
  const step = (dir: 1 | -1) => {
    const sorted = [...presets].sort((a, b) => a - b);
    const next = dir > 0 ? sorted.find((p) => p > value + 1e-6) : [...sorted].reverse().find((p) => p < value - 1e-6);
    if (next !== undefined) set(next);
  };
  const items: MenuItem[] = [
    ...(onFit ? [{ label: t("fit"), onSelect: onFit }] : []),
    ...presets.map((p) => ({ label: `${p * 100}%`, checked: Math.abs(p - value) < 1e-6, onSelect: () => set(p) })),
  ];
  return (
    <span className="border-line inline-flex h-5 shrink-0 items-center rounded-sm border" data-zoom="">
      <input
        aria-label={t("zoom")}
        value={draft ?? shown}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Enter") (e.preventDefault(), commit(), e.currentTarget.blur());
          else if (e.key === "Escape") (setDraft(null), e.currentTarget.blur());
          else if (e.key === "ArrowUp") (e.preventDefault(), step(1));
          else if (e.key === "ArrowDown") (e.preventDefault(), step(-1));
        }}
        className="text-text w-[52px] border-0 bg-transparent px-1.5 py-0 text-right font-mono text-[10.5px] tabular-nums outline-none"
      />
      <button ref={anchor} type="button" aria-label={t("zoomPresets")} title={t("zoomPresets")} aria-haspopup="menu" onClick={() => setOpen((o) => !o)} className="border-line text-muted hover:text-text grid h-full w-4 place-items-center border-l">
        <KitIcon.ChevronDown size={10} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={{ kind: "element", el: anchor.current }} items={items} width={120} emptySubmenuLabel="" />
    </span>
  );
}

/** `display` shows an index as the document names it (a PDF's page label, "iv"); `parse` reads what was typed back. */
function Navigator({ index, count, onChange, label, display, parse }: { index: number; count: number; onChange: (i: number) => void; label?: string; display?: (i: number) => string; parse?: (text: string) => number | null }) {
  const t = useTranslations("editors.kit.creative");
  const [draft, setDraft] = useState<string | null>(null);
  const go = (i: number) => onChange(Math.min(count, Math.max(1, i)));
  return (
    <span role="group" aria-label={label} className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10.5px] tabular-nums" data-navigator="">
      <button type="button" aria-label={t("previous")} title={t("previous")} disabled={index <= 1} onClick={() => go(index - 1)} className="text-muted hover:text-text grid h-5 w-4 place-items-center disabled:opacity-30">
        <KitIcon.ChevronLeft size={11} />
      </button>
      <input
        aria-label={label}
        value={draft ?? (display ? display(index) : String(index))}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const n = parse ? parse(draft ?? "") : parseInt(draft ?? "", 10);
            setDraft(null);
            if (n !== null && Number.isFinite(n)) go(n);
            e.currentTarget.blur();
          }
        }}
        className="text-text border-0 bg-transparent p-0 text-center outline-none"
        style={{ width: `${Math.max(2, (draft ?? (display ? display(index) : String(index))).length) + 1}ch` }}
      />
      <span className="text-muted">/ {count}</span>
      <button type="button" aria-label={t("next")} title={t("next")} disabled={index >= count} onClick={() => go(index + 1)} className="text-muted hover:text-text grid h-5 w-4 place-items-center disabled:opacity-30">
        <KitIcon.ChevronRight size={11} />
      </button>
    </span>
  );
}

// ── banner ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One line under the task tabs when the document has something to act on, with its one action and a close. */
export function Banner({
  children,
  action,
  onDismiss,
  icon,
}: {
  children: ReactNode;
  action?: { label: string; run: () => void };
  onDismiss?: () => void;
  icon?: ReactNode;
}) {
  const t = useTranslations("editors.kit.creative");
  return (
    <div role="note" data-banner="" className="border-line bg-panel-2 text-text flex h-8 shrink-0 items-center gap-2.5 border-b px-3 text-[12px]">
      {icon && <span className="text-muted">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {action && (
        <button type="button" onClick={action.run} className="border-line hover:bg-panel-3 h-6 shrink-0 rounded-full border px-3 text-[11.5px]">
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button type="button" aria-label={t("dismiss")} title={t("dismiss")} onClick={onDismiss} className="text-muted hover:text-text grid h-6 w-6 shrink-0 place-items-center">
          <KitIcon.X size={12} />
        </button>
      )}
    </div>
  );
}

// ── task tabs ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The task tabs under the title (printcraft's All tools · Read · Edit · Convert · Sign): one row, one underlined. */
export function TaskTabs<T extends string>({
  tabs,
  active,
  onChange,
  end,
  label,
  inRow,
}: {
  tabs: readonly { id: T; label: string }[];
  active: T;
  onChange: (id: T) => void;
  /** At the right of the row (a search field, a share). */
  end?: ReactNode;
  label?: string;
  /** In the frame's tool row, which draws the bottom rule and sets the height (`--header-h`): fill it, no rule. */
  inRow?: boolean;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (from: number, dir: number) => {
    const i = (from + dir + tabs.length) % tabs.length;
    refs.current[i]?.focus();
    onChange(tabs[i]!.id);
  };
  return (
    <div className={cn("flex shrink-0 items-stretch gap-1 px-2", inRow ? "h-full min-w-0 flex-1" : "border-line h-9 border-b")} data-task-tabs="">
      <div role="tablist" aria-label={label} className="flex items-stretch gap-1">
        {tabs.map((tab, i) => (
          <button
            key={tab.id}
            ref={(n) => void (refs.current[i] = n)}
            type="button"
            role="tab"
            aria-selected={tab.id === active}
            tabIndex={tab.id === active ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => (e.key === "ArrowRight" ? move(i, 1) : e.key === "ArrowLeft" ? move(i, -1) : undefined)}
            className={cn(
              "-mb-px shrink-0 whitespace-nowrap border-b-2 px-2.5 text-[12.5px] transition-colors",
              tab.id === active ? "border-accent text-text-strong font-medium" : "text-text-soft hover:text-text border-transparent",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {end && <div className="ml-auto flex min-w-0 items-center gap-2 pl-2">{end}</div>}
    </div>
  );
}
