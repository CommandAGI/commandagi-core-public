"use client";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icons, Menu, cn, type MenuItem } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { KitIcon } from "./icons";
import { isTyping, matchesShortcut, ownsKeys, showShortcut } from "./keys";

/**
 * One tool (a mode: what the pointer does). The data an agent reads and FocusFrame's `modes` take; `glyph` is
 * presentation only.
 */
export interface ToolMode {
  id: string;
  label: string;
  /** A house icon key (`@commandagi/ui` `Icons`). Absent: `glyph`, else the label's first letter. */
  icon?: string;
  glyph?: ReactNode;
  /** One key ("V", "B"), shown in the tooltip; ToolStrip binds it when `bindKeys` is on. */
  shortcut?: string;
  hint?: string;
  /** The group the tool is in. Consecutive tools with the same section form one group. */
  section?: string;
  /** Related tools behind this one (a corner triangle; long press, right click or Alt+click opens them). */
  flyout?: ToolMode[];
}

const LONG_PRESS_MS = 350;
const TIP_DELAY_MS = 450;

function ToolGlyph({ tool }: { tool: ToolMode }) {
  const Icon = tool.icon
    ? (Icons as Record<string, ((p: { className?: string }) => ReactNode) | undefined>)[tool.icon]
    : undefined;
  if (Icon) return <Icon className="h-4 w-4" />;
  if (tool.glyph) return <>{tool.glyph}</>;
  return <span className="text-[11px] font-semibold">{tool.label.slice(0, 1)}</span>;
}

/**
 * The tool strip: an editor's modal tools as one row of icons at the start of the pane's tool row (docs/regions.md §
 * the tool strip). Tools in groups split by a hairline, one active, a flyout of related tools behind a tool (long
 * press, right click or Alt+click), a tooltip with the name and key, and the colour swatches after the last group
 * (`foot`).
 */
export function ToolStrip({
  tools,
  active,
  onChange,
  groups,
  foot,
  bindKeys = true,
  scope,
  className,
  style,
}: {
  tools: readonly ToolMode[];
  active: string;
  onChange: (id: string) => void;
  /** Section id → its shown name: each group's accessible name. */
  groups?: Readonly<Record<string, string>>;
  foot?: ReactNode;
  /** Bind each tool's single key (and Shift+key to step through a flyout). */
  bindKeys?: boolean;
  /** The app's root, to know when the keys are the app's (default: the strip's pane). */
  scope?: RefObject<HTMLElement | null>;
  className?: string;
  style?: CSSProperties;
}) {
  const t = useTranslations("editors.kit.creative");
  const stripRef = useRef<HTMLDivElement | null>(null);
  // The tool each flyout shows: the member last chosen, or the active one.
  const [shown, setShown] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState<{ tool: ToolMode; el: HTMLElement } | null>(null);
  const [tip, setTip] = useState<{ tool: ToolMode; el: HTMLElement } | null>(null);
  const tipTimer = useRef(0);
  const press = useRef<{ timer: number; fired: boolean } | null>(null);
  const latest = useRef({ tools, active, onChange });
  latest.current = { tools, active, onChange };
  const shownRef = useRef(shown);
  shownRef.current = shown;

  const memberOf = (tool: ToolMode): ToolMode => {
    const all = [tool, ...(tool.flyout ?? [])];
    return all.find((x) => x.id === active) ?? all.find((x) => x.id === shown[tool.id]) ?? tool;
  };
  const choose = (tool: ToolMode, member: ToolMode) => {
    if (tool.flyout?.length) setShown((s) => ({ ...s, [tool.id]: member.id }));
    onChange(member.id);
  };

  useEffect(() => {
    if (!bindKeys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const root =
        scope?.current ?? stripRef.current?.closest<HTMLElement>(".cagi-app") ?? stripRef.current;
      if (!ownsKeys(root)) return;
      const { tools: list, active: now, onChange: change } = latest.current;
      for (const tool of list) {
        const all = [tool, ...(tool.flyout ?? [])];
        const hit = all.find(
          (x) =>
            x.shortcut &&
            matchesShortcut(
              e,
              x.shortcut.length === 1 && e.shiftKey ? `Shift+${x.shortcut}` : x.shortcut,
            ),
        );
        if (!hit) continue;
        e.preventDefault();
        // Shift+key steps through the group that shares the key, as in Photoshop.
        const same = all.filter((x) => x.shortcut === hit.shortcut);
        const at = same.findIndex((x) => x.id === now);
        const next =
          e.shiftKey && same.length > 1
            ? same[(at + 1) % same.length]!
            : at >= 0
              ? same[at]!
              : (same.find((x) => x.id === shownRef.current[tool.id]) ?? hit);
        if (tool.flyout?.length) setShown((s) => ({ ...s, [tool.id]: next.id }));
        change(next.id);
        return;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [bindKeys, scope]);

  // Consecutive tools of one section form a group.
  const runs: { section?: string; tools: ToolMode[] }[] = [];
  for (const tool of tools) {
    const last = runs[runs.length - 1];
    if (last && last.section === tool.section) last.tools.push(tool);
    else runs.push({ section: tool.section, tools: [tool] });
  }

  const openTip = (tool: ToolMode, el: HTMLElement) => {
    clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => setTip({ tool, el }), TIP_DELAY_MS);
  };
  const closeTip = () => {
    clearTimeout(tipTimer.current);
    setTip(null);
  };

  return (
    <div
      ref={stripRef}
      role="radiogroup"
      aria-label={t("tools")}
      aria-orientation="horizontal"
      data-tool-strip=""
      style={style}
      className={cn("relative flex h-full shrink-0 select-none flex-row items-center overflow-x-auto px-1", className)}
    >
      {runs.map((run, gi) => (
        <div
          key={`${run.section ?? ""}:${gi}`}
          role="group"
          aria-label={run.section ? (groups?.[run.section] ?? undefined) : undefined}
          className={cn("flex flex-row items-center gap-0.5", gi > 0 && "border-line ml-1 border-l pl-1")}
        >
          {run.tools.map((tool) => {
            const member = memberOf(tool);
            const on = [tool, ...(tool.flyout ?? [])].some((x) => x.id === active);
            const openFlyout = (el: HTMLElement) => {
              closeTip();
              setMenu({ tool, el });
            };
            return (
              <button
                key={tool.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={member.label}
                aria-keyshortcuts={member.shortcut}
                aria-haspopup={tool.flyout?.length ? "menu" : undefined}
                data-mode={member.id}
                data-tool={member.id}
                onClick={(e) => {
                  if (press.current?.fired) return;
                  if (e.altKey && tool.flyout?.length) return openFlyout(e.currentTarget);
                  choose(tool, member);
                }}
                onContextMenu={(e) => {
                  if (!tool.flyout?.length) return;
                  e.preventDefault();
                  openFlyout(e.currentTarget);
                }}
                onPointerDown={(e) => {
                  if (!tool.flyout?.length || e.button !== 0) return;
                  const el = e.currentTarget;
                  press.current = {
                    fired: false,
                    timer: window.setTimeout(() => {
                      press.current!.fired = true;
                      openFlyout(el);
                    }, LONG_PRESS_MS),
                  };
                }}
                onPointerUp={() => {
                  if (press.current) clearTimeout(press.current.timer);
                  // Let the click that follows see `fired`, then forget it.
                  setTimeout(() => (press.current = null), 0);
                }}
                onPointerLeave={() => {
                  if (press.current && !press.current.fired) clearTimeout(press.current.timer);
                  closeTip();
                }}
                onPointerEnter={(e) => openTip(member, e.currentTarget)}
                onFocus={(e) => openTip(member, e.currentTarget)}
                onBlur={closeTip}
                className={cn(
                  // `p-0`: an editor's button default (the 3D editor's 6px 10px) would leave 8px of a 28px tile for a
                  // 16px glyph, which overflowed to the right and sat off-centre.
                  "relative grid h-7 w-7 shrink-0 place-items-center rounded-md p-0 transition-colors",
                  // Keyboard focus is brighter text, no ring or line (appkit.css `[data-tool-strip]`).
                  "focus-visible:outline-none",
                  on
                    ? "bg-accent-soft text-text-strong"
                    : "text-text-soft hover:bg-panel-3 hover:text-text",
                )}
              >
                <ToolGlyph tool={member} />
              </button>
            );
          })}
        </div>
      ))}
      {foot && (
        <div className="border-line ml-1 flex h-full items-center border-l pl-1" data-tool-strip-foot="">
          {foot}
        </div>
      )}
      {tip && !menu && (
        <ToolTip anchor={tip.el} tool={tip.tool} />
      )}
      {menu && (
        <Menu
          open
          onClose={() => setMenu(null)}
          anchor={{ kind: "element", el: menu.el }}
          width={220}
          emptySubmenuLabel=""
          items={[menu.tool, ...(menu.tool.flyout ?? [])].map(
            (m): MenuItem => ({
              label: m.label,
              trailing: m.shortcut ? (
                <kbd className="text-muted font-mono text-[10px]">{showShortcut(m.shortcut)}</kbd>
              ) : undefined,
              icon: <ToolGlyph tool={m} />,
              checked: m.id === active,
              onSelect: () => choose(menu.tool, m),
            }),
          )}
        />
      )}
    </div>
  );
}

/** The strip's tooltip, under the tool: its name and, in a key cap, its shortcut. Fixed to the viewport so no panel
 * clips it. */
function ToolTip({ anchor, tool }: { anchor: HTMLElement; tool: ToolMode }) {
  const r = anchor.getBoundingClientRect();
  const style = { left: r.left + r.width / 2, top: r.bottom + 6, transform: "translateX(-50%)" };
  // On <body>: a pane's root contains layout, which would make `fixed` relative to the pane.
  // The wrapper takes the app scope (react/host.jsx marks body portals `.cagi-app`); the kit's classes need a scope above them.
  return createPortal(
    <div>
      <span
        role="tooltip"
        style={{ position: "fixed", zIndex: 80, ...style }}
        className="border-line bg-panel text-text shadow-pop pointer-events-none flex items-center gap-2 whitespace-nowrap rounded-sm border px-2 py-1 text-[11.5px]"
      >
        {tool.label}
        {tool.hint && <span className="text-muted">{tool.hint}</span>}
        {tool.shortcut && (
          <kbd className="border-line text-muted rounded-sm border px-1 font-mono text-[10px] leading-4">
            {showShortcut(tool.shortcut)}
          </kbd>
        )}
      </span>
    </div>,
    document.body,
  );
}

/**
 * The foreground and background colours after the tool strip's last group (Photoshop's two squares), with swap (X) and
 * default (D). Each square opens the system colour picker.
 */
export function ColorSwatches({
  foreground,
  background,
  onForeground,
  onBackground,
  onSwap,
  onReset,
  bindKeys = true,
}: {
  foreground: string;
  background: string;
  onForeground: (hex: string) => void;
  onBackground: (hex: string) => void;
  onSwap?: () => void;
  onReset?: () => void;
  bindKeys?: boolean;
}) {
  const t = useTranslations("editors.kit.creative");
  const root = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ onSwap, onReset });
  latest.current = { onSwap, onReset };
  useEffect(() => {
    if (!bindKeys) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        isTyping(e.target) ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey
      )
        return;
      if (!ownsKeys(root.current?.closest<HTMLElement>(".cagi-app") ?? null)) return;
      const k = e.key.toLowerCase();
      const fn = k === "x" ? latest.current.onSwap : k === "d" ? latest.current.onReset : undefined;
      if (fn) (e.preventDefault(), fn());
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [bindKeys]);
  const square = (value: string, label: string, set: (v: string) => void, cls: string) => (
    <label
      className={cn(
        "border-text-soft absolute h-[15px] w-[15px] cursor-pointer border shadow-[0_0_0_1px_var(--panel)]",
        cls,
      )}
      style={{ background: value }}
      title={label}
    >
      <input
        type="color"
        aria-label={label}
        value={value}
        onChange={(e) => set(e.target.value)}
        className="sr-only"
      />
    </label>
  );
  return (
    <div ref={root} className="relative h-[30px] w-[36px]" data-swatches="">
      {square(background, t("background"), onBackground, "left-[11px] top-[11px]")}
      {square(foreground, t("foreground"), onForeground, "left-[2px] top-[2px] z-[1]")}
      {onSwap && (
        <button
          type="button"
          aria-label={t("swapColors")}
          title={t("swapColors")}
          onClick={onSwap}
          className="text-muted hover:text-text absolute right-0 top-0 grid h-3 w-3 place-items-center"
        >
          <KitIcon.Swap size={10} />
        </button>
      )}
      {onReset && (
        <button
          type="button"
          aria-label={t("defaultColors")}
          title={t("defaultColors")}
          onClick={onReset}
          className="absolute bottom-0 left-0 grid h-3 w-3 place-items-center"
        >
          <span aria-hidden className="relative block h-2 w-2">
            <span className="border-text-soft absolute left-[3px] top-[3px] h-[5px] w-[5px] border bg-[var(--bg)]" />
            <span className="border-text-soft absolute left-0 top-0 h-[5px] w-[5px] border bg-[var(--text)]" />
          </span>
        </button>
      )}
    </div>
  );
}
