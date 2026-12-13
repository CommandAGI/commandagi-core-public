"use client";

/**
 * THE RHS COLOR DOCK — the wheel, the current-color readout, an eyedropper button, saved swatches (a
 * persistent, cross-document set the viewer builds up — `localStorage`, a per-viewer convenience exactly
 * like the accent picker's `cagi-accent`, never a place to keep anything that must survive a cleared
 * browser or be shared between viewers) and a per-DOCUMENT recent-color row (mirrors the spirit of
 * `app-draw/src/ui/panels/LayersPanel.tsx`'s own `SWATCHES`/recent handling, but this panel needs a real
 * wheel, which Draw's doesn't have).
 */

import { useState } from "react";
import { AddIcon, Icons, cn } from "@commandagi/ui";
import { FieldRow, IconAction, Inspector, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { ColorWheel } from "./ColorWheel";
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv, rgbToRgb255, type Hsv, type Rgb } from "./color";
import { useTranslations } from "../messages";

export interface ColorPanelProps {
  color: Rgb;
  onChange: (rgb: Rgb) => void;
  onEyedrop: () => void;
  eyedropActive: boolean;
  swatches: string[];
  onAddSwatch: (hex: string) => void;
  onPickSwatch: (hex: string) => void;
  recent: string[];
}

const FIELD = "border-line hover:border-line-strong focus:border-accent text-text h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 font-mono text-[11.5px] uppercase outline-none";

/** The right dock's sections (docs/regions.md § property rows): the colour, then the swatches and the recent ones. */
export function ColorPanel({
  color,
  onChange,
  onEyedrop,
  eyedropActive,
  swatches,
  onAddSwatch,
  onPickSwatch,
  recent,
}: ColorPanelProps) {
  const t = useTranslations("editors.paint.color");
  const hsv: Hsv = rgbToHsv(color);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const hex = rgbToHex(color);
  const [r255, g255, b255] = rgbToRgb255(color);

  const commitHex = (value: string) => {
    const rgb = hexToRgb(value);
    if (rgb) onChange(rgb);
    setHexDraft(null);
  };
  const chip = (s: string, i: number, current: boolean) => (
    <button
      key={`${s}-${i}`}
      type="button"
      title={s}
      aria-label={t("useSwatch", { hex: s })}
      onClick={() => onPickSwatch(s)}
      className={cn("border-line-strong h-5 w-5 rounded-sm border", current && "ring-accent ring-2 ring-offset-1")}
      style={{ background: s }}
    />
  );

  return (
    <Inspector label={t("wheel")}>
      <div className="flex flex-col items-center gap-3 px-[var(--rdock-inset,14px)] pb-2 pt-3">
        <ColorWheel hsv={hsv} onChange={({ h, s }) => onChange(hsvToRgb({ h, s, v: hsv.v }))} ariaLabel={t("wheel")} />
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={hsv.v}
          aria-label={t("value")}
          onChange={(e) => onChange(hsvToRgb({ h: hsv.h, s: hsv.s, v: Number(e.target.value) }))}
          className="accent-accent w-full"
        />
      </div>
      <div className="border-line border-b px-[var(--rdock-inset,14px)] pb-2.5">
        <FieldRow label={t("hex")}>
          <span aria-hidden className="border-line-strong h-6 w-6 shrink-0 rounded-sm border" style={{ background: hex }} />
          <input
            value={hexDraft ?? hex}
            onChange={(e) => setHexDraft(e.target.value)}
            onFocus={() => setHexDraft(hex)}
            onBlur={(e) => commitHex(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setHexDraft(null);
            }}
            aria-label={t("hex")}
            spellCheck={false}
            className={FIELD}
          />
          <IconAction label={t("eyedropper")} pressed={eyedropActive} onClick={onEyedrop}>
            <Icons.Crosshair size={14} />
          </IconAction>
        </FieldRow>
        <FieldRow label={t("rgb")}>
          <span className="text-text-soft font-mono text-[11px] tabular-nums">{t("rgbValue", { r: r255, g: g255, b: b255 })}</span>
        </FieldRow>
      </div>
      <InspectorSection
        title={t("swatches")}
        id="swatches"
        actions={
          <IconAction label={t("addSwatch")} onClick={() => onAddSwatch(hex)} data-add-swatch="">
            <AddIcon glyph={Icons.Square} size={14} />
          </IconAction>
        }
      >
        <div className="flex flex-wrap gap-1.5">{swatches.map((s, i) => chip(s, i, s.toUpperCase() === hex))}</div>
      </InspectorSection>
      {recent.length > 0 && (
        <InspectorSection title={t("recent")} id="recent">
          <div className="flex flex-wrap gap-1.5">{recent.map((s, i) => chip(s, i, false))}</div>
        </InspectorSection>
      )}
    </Inspector>
  );
}
