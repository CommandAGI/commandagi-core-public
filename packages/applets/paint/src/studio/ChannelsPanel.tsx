"use client";

/**
 * CHANNELS (Photoshop's panel, view only): the composite RGB, then Red, Green, Blue and Alpha of what the canvas shows,
 * each a thumbnail with an eye. The eyes choose what the canvas shows: one channel alone is shown in grey, as Photoshop
 * does; RGB shows the colour channels whose eyes are open. Nothing here changes the document (the engine has no
 * channel operations to edit with).
 */

import { useEffect, useState } from "react";
import { cn } from "@commandagi/ui";
import { KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../layer-messages";

export type Channel = "r" | "g" | "b" | "a";
export const COLOR_CHANNELS: readonly Channel[] = ["r", "g", "b"];

/** The canvas's RGBA bytes as the channel view shows them (in place). */
export function viewChannels(bytes: Uint8ClampedArray, shown: ReadonlySet<Channel>): void {
  const all = COLOR_CHANNELS.every((c) => shown.has(c)) && !shown.has("a");
  if (all) return;
  const only = shown.size === 1 ? [...shown][0]! : null;
  const at = { r: 0, g: 1, b: 2, a: 3 } as const;
  for (let i = 0; i < bytes.length; i += 4) {
    if (only) {
      const v = bytes[i + at[only]]!;
      bytes[i] = bytes[i + 1] = bytes[i + 2] = v;
      bytes[i + 3] = 255;
      continue;
    }
    if (!shown.has("r")) bytes[i] = 0;
    if (!shown.has("g")) bytes[i + 1] = 0;
    if (!shown.has("b")) bytes[i + 2] = 0;
  }
}

export function ChannelsPanel({ source, tick, shown, onChange }: { source: HTMLCanvasElement | null; tick: number; shown: ReadonlySet<Channel>; onChange: (shown: Set<Channel>) => void }) {
  const t = useTranslations("editors.paintLayer");
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!source || !source.width) return;
    const k = Math.min(1, 60 / Math.max(source.width, source.height));
    const w = Math.max(1, Math.round(source.width * k)), h = Math.max(1, Math.round(source.height * k));
    const small = document.createElement("canvas");
    small.width = w;
    small.height = h;
    const ctx = small.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(source, 0, 0, w, h);
    const base = ctx.getImageData(0, 0, w, h);
    const out: Record<string, string> = { rgb: small.toDataURL() };
    for (const c of ["r", "g", "b", "a"] as Channel[]) {
      const img = new ImageData(new Uint8ClampedArray(base.data), w, h);
      viewChannels(img.data, new Set([c]));
      ctx.putImageData(img, 0, 0);
      out[c] = small.toDataURL();
    }
    setThumbs(out);
  }, [source, tick]);

  const rows: { id: "rgb" | Channel; label: string; on: boolean; toggle: () => void }[] = [
    {
      id: "rgb",
      label: t("channel.rgb"),
      on: COLOR_CHANNELS.every((c) => shown.has(c)),
      toggle: () => onChange(new Set(COLOR_CHANNELS.every((c) => shown.has(c)) ? [] : COLOR_CHANNELS)),
    },
    ...(["r", "g", "b", "a"] as Channel[]).map((c) => ({
      id: c,
      label: t(`channel.${c}`),
      on: shown.has(c),
      toggle: () => {
        const next = new Set(shown);
        if (next.has(c)) next.delete(c);
        else next.add(c);
        onChange(next.size ? next : new Set(COLOR_CHANNELS));
      },
    })),
  ];
  return (
    <div role="list" aria-label={t("channels")} data-channels="" className="flex flex-col py-1">
      {rows.map((r) => (
        <div key={r.id} role="listitem" data-channel={r.id} className={cn("flex h-9 items-center gap-1.5 pl-[calc(var(--rdock-inset,14px)-3px)] pr-[var(--rdock-inset,14px)]", !r.on && "text-muted")}>
          <button
            type="button"
            aria-label={r.on ? t("hideChannel", { name: r.label }) : t("showChannel", { name: r.label })}
            aria-pressed={r.on}
            onClick={r.toggle}
            className="text-text-soft hover:text-text grid h-6 w-5 shrink-0 place-items-center"
          >
            {r.on ? <KitIcon.Eye size={13} /> : <KitIcon.EyeOff size={13} />}
          </button>
          <span className="border-line bg-panel-2 grid h-[24px] w-[30px] shrink-0 place-items-center overflow-hidden rounded-[2px] border">
            {thumbs[r.id] && <img alt="" src={thumbs[r.id]} className="h-full w-full object-contain" />}
          </span>
          <span className="flex-1 truncate text-[12px]">{r.label}</span>
        </div>
      ))}
    </div>
  );
}
