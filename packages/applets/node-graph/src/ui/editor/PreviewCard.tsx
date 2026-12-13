"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { cn, Icons } from "@commandagi/ui";
import type { PreviewModel } from "../wirePreview";
import { PreviewRender } from "./PreviewRender";

/**
 * THE ONE PREVIEW SURFACE — a small floating card that says what a connection (or a port) is carrying.
 *
 * It replaces the permanent strip that used to sit along the foot of the editor. That strip watched
 * the SELECTION and cost every surface 128px of height forever; this appears at the pointer, only
 * while you are pointing at something, and answers about the WIRE — the one place in a dataflow graph
 * where a value is unambiguously in transit.
 *
 * All of the deciding happened already in `../wirePreview.ts` (pure, tested). This only formats a
 * {@link PreviewModel}: monochrome, house radius, tokens only, and — the rule that matters — never an
 * empty frame. Every state here is a sentence or a fact list.
 */
export function PreviewCard({
  model,
  x,
  y,
  placement = "below",
  sticky,
  onDismiss,
  className,
}: {
  model: PreviewModel;
  /** anchor in editor-local screen px (the card centers on x, and sits below/above y). */
  x: number;
  y: number;
  /** which side of the anchor to hang from — the dock is short, so pointing low must flip it up. */
  placement?: "below" | "above";
  /** a tapped/clicked card stays until dismissed and is interactive; a hovered one is not. */
  sticky?: boolean;
  onDismiss?: () => void;
  className?: string;
}) {
  const t = useTranslations("app.nodegraph.previewCard");
  return (
    <div
      className={cn(
        "border-line bg-panel absolute z-30 w-56 -translate-x-1/2 rounded-2xl border",
        placement === "above" ? "-translate-y-[calc(100%+12px)]" : "translate-y-3",
        sticky ? "pointer-events-auto" : "pointer-events-none",
        className,
      )}
      style={{ left: x, top: y }}
      role={sticky ? "dialog" : undefined}
    >
      <div className="flex items-start gap-2 px-3 pt-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-text-strong truncate text-[11.5px] font-medium leading-tight">
            {model.title}
          </div>
          {model.detail && (
            <div className="text-text-soft truncate text-[10.5px] leading-tight">
              {model.detail}
            </div>
          )}
        </div>
        {model.type && (
          <span className="text-text-soft/80 mt-0.5 shrink-0 text-xs uppercase tracking-wide">
            {model.type}
          </span>
        )}
        {sticky && onDismiss && (
          // ≥44px touch target: a 24px glyph box with 10px of invisible padding pulled back out by the
          // negative margin, so the target grows without moving anything on screen.
          <button
            type="button"
            onClick={onDismiss}
            onPointerDown={(e) => e.stopPropagation()}
            className="text-text-soft hover:text-text -m-2.5 grid h-11 w-11 shrink-0 place-items-center rounded-full"
            aria-label={t("dismissPreview")}
          >
            <Icons.X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="px-3 pb-2.5 pt-2">
        <Body model={model} t={t} />
      </div>
    </div>
  );
}

function Body({ model, t }: { model: PreviewModel; t: (key: string) => string }) {
  const body = model.body;
  switch (body.kind) {
    case "loading":
      return (
        <div className="text-text-soft flex items-center gap-1.5 text-xs">
          <Icons.Spinner className="h-3.5 w-3.5 animate-spin" />
          <span>{t("reading")}</span>
        </div>
      );
    case "error":
      return (
        <div className="text-bad flex items-start gap-1.5 text-xs">
          <Icons.Info className="mt-px h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{body.message}</span>
        </div>
      );
    case "value":
      return (
        <div className="grid max-h-24 place-items-center overflow-hidden">
          <PreviewRender preview={body.preview} compact className="max-h-24 w-full" />
        </div>
      );
    case "facts":
      return (
        <div>
          <dl className="divide-line divide-y">
            {body.facts.map((f, i) => (
              <div
                key={`${f.label}-${i}`}
                className="flex items-baseline justify-between gap-2 py-1 first:pt-0 last:pb-0"
              >
                <dt className="text-muted min-w-0 truncate text-[10.5px]">{f.label}</dt>
                {f.value && <dd className="text-text shrink-0 text-xs tabular-nums">{f.value}</dd>}
              </div>
            ))}
          </dl>
          {body.note && (
            <p className="text-text-soft mt-1.5 text-[10.5px] leading-snug">{body.note}</p>
          )}
        </div>
      );
    case "none":
      return <p className="text-text-soft text-xs leading-snug">{body.note}</p>;
  }
}
