"use client";
import { useEffect, useRef } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { KitIcon } from "./icons";
import { isTyping, ownsKeys } from "./keys";

export type PaintTarget = "fill" | "stroke";

/**
 * Illustrator's fill and stroke after the tool strip's last group: the fill square, the stroke square (a hollow frame) behind
 * it, the active one in front. A click on the square behind makes it active; a click on the active one opens the
 * system colour picker. X makes the other one active, Shift+X swaps the colours, D sets the default (white fill,
 * black stroke) and / sets the active one to none. A colour of `null` is none: white with a red stroke through it.
 */
export function FillStrokeSwatches({
  fill,
  stroke,
  active,
  onActiveChange,
  onFill,
  onStroke,
  onSwap,
  onReset,
  bindKeys = true,
}: {
  fill: string | null;
  stroke: string | null;
  active: PaintTarget;
  onActiveChange: (target: PaintTarget) => void;
  onFill: (hex: string | null) => void;
  onStroke: (hex: string | null) => void;
  onSwap?: () => void;
  onReset?: () => void;
  bindKeys?: boolean;
}) {
  const t = useTranslations("editors.kit.creative");
  const root = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ active, onActiveChange, onFill, onStroke, onSwap, onReset });
  latest.current = { active, onActiveChange, onFill, onStroke, onSwap, onReset };
  useEffect(() => {
    if (!bindKeys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!ownsKeys(root.current?.closest<HTMLElement>(".cagi-app") ?? null)) return;
      const k = e.key.toLowerCase();
      const l = latest.current;
      const fn =
        k === "x" && e.shiftKey
          ? l.onSwap
          : k === "x"
            ? () => l.onActiveChange(l.active === "fill" ? "stroke" : "fill")
            : k === "d" && !e.shiftKey
              ? l.onReset
              : k === "/" && !e.shiftKey
                ? () => (l.active === "fill" ? l.onFill(null) : l.onStroke(null))
                : undefined;
      if (fn) (e.preventDefault(), fn());
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [bindKeys]);

  const none = "linear-gradient(to top right, transparent calc(50% - 1px), #e5484d calc(50% - 1px), #e5484d calc(50% + 1px), transparent calc(50% + 1px)), #fff";
  const square = (target: PaintTarget, value: string | null, set: (v: string) => void, cls: string) => {
    const label = target === "fill" ? t("fillColor") : t("strokeColor");
    const on = active === target;
    const look =
      target === "fill"
        ? { background: value ?? none }
        : value
          ? { boxShadow: `inset 0 0 0 4px ${value}`, background: "transparent" }
          : { background: none };
    const body = (
      <span
        aria-hidden
        className={cn("border-text-soft block h-full w-full border", target === "stroke" && value && "bg-transparent")}
        style={look}
      />
    );
    return on ? (
      <label
        className={cn("absolute z-[1] h-[15px] w-[15px] cursor-pointer shadow-[0_0_0_1px_var(--panel)]", cls)}
        title={label}
        data-paint={target}
        data-active=""
      >
        {body}
        <input
          type="color"
          aria-label={label}
          value={value ?? "#ffffff"}
          onChange={(e) => set(e.target.value)}
          className="sr-only"
        />
      </label>
    ) : (
      <button
        type="button"
        aria-label={label}
        title={label}
        data-paint={target}
        onClick={() => onActiveChange(target)}
        className={cn("absolute h-[15px] w-[15px] shadow-[0_0_0_1px_var(--panel)]", cls)}
      >
        {body}
      </button>
    );
  };
  const setActiveNone = () => (active === "fill" ? onFill(null) : onStroke(null));
  return (
    <div ref={root} className="relative h-[30px] w-[36px]" data-swatches="">
      {square("fill", fill, onFill, "left-[2px] top-[2px]")}
      {square("stroke", stroke, onStroke, "left-[11px] top-[11px]")}
      {onSwap && (
        <button
          type="button"
          aria-label={t("swapFillStroke")}
          title={t("swapFillStroke")}
          onClick={onSwap}
          className="text-muted hover:text-text absolute right-0 top-0 grid h-3 w-3 place-items-center"
        >
          <KitIcon.Swap size={10} />
        </button>
      )}
      {onReset && (
        <button
          type="button"
          aria-label={t("defaultFillStroke")}
          title={t("defaultFillStroke")}
          onClick={onReset}
          className="absolute bottom-0 left-0 grid h-3 w-3 place-items-center"
        >
          <span aria-hidden className="relative block h-2 w-2">
            <span className="absolute left-[3px] top-[3px] h-[5px] w-[5px] border-2 border-[var(--text)]" />
            <span className="border-text-soft absolute left-0 top-0 h-[5px] w-[5px] border bg-white" />
          </span>
        </button>
      )}
      <button
        type="button"
        aria-label={t("noPaint")}
        title={t("noPaint")}
        onClick={setActiveNone}
        className="absolute bottom-0 right-0 grid h-3 w-3 place-items-center"
      >
        <span aria-hidden className="border-text-soft block h-[9px] w-[9px] border" style={{ background: none }} />
      </button>
    </div>
  );
}
