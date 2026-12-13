"use client";
import React, { useEffect, useRef, useState } from "react";
import type { Rect } from "@commandagi/2d-core/2d/geometry";
import { useEditor } from "../state/store";
import { findClip } from "../../project";
import { clamp } from "../../utils";
import { useTranslations } from "../../messages";
import { IconFit } from "./icons";
import { ColorField, FieldRow, InspectorSection, NumberField } from "@commandagi/appkit-ui/studio/creative";
import type { Clip } from "../../types";
import { artboardParams } from "../core/instances";

/** The smallest part of a page a crop keeps, as a fraction of the page's side. */
const MIN = 0.02;

/** The bounds of the page a renderable clip's reference resolves to, in the page's own units; null while it does not resolve. */
export function useArtboardPage(clipId: string | undefined): Rect | null {
  const resolver = useEditor((s) => s.renderableResolver);
  const version = useEditor((s) => s.resolverVersion);
  const ref = useEditor((s) => (clipId ? findClip(s.project, clipId)?.clip.renderable?.ref : undefined));
  return React.useMemo(() => {
    void version;
    if (!ref) return null;
    const r = resolver(ref) as ({ bounds?: Rect; width?: number; height?: number }) | null;
    if (!r) return null;
    if (r.bounds && r.bounds.width > 0 && r.bounds.height > 0) return r.bounds;
    return r.width && r.height ? { x: 0, y: 0, width: r.width, height: r.height } : null;
  }, [resolver, version, ref]);
}

type Grip = "move" | "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";
const GRIPS: Grip[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const GRIP_AT: Record<Exclude<Grip, "move">, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };

/** The crop a drag makes: the rectangle the grip moved from `start`, kept inside the page. */
export function dragCrop(grip: Grip, start: Rect, dx: number, dy: number, page: Rect): Rect {
  const minW = page.width * MIN, minH = page.height * MIN;
  let left = start.x, top = start.y, right = start.x + start.width, bottom = start.y + start.height;
  if (grip === "move") {
    const x = clamp(start.x + dx, page.x, page.x + page.width - start.width);
    const y = clamp(start.y + dy, page.y, page.y + page.height - start.height);
    return { x, y, width: start.width, height: start.height };
  }
  if (grip.includes("w")) left = clamp(left + dx, page.x, right - minW);
  if (grip.includes("e")) right = clamp(right + dx, left + minW, page.x + page.width);
  if (grip.includes("n")) top = clamp(top + dy, page.y, bottom - minH);
  if (grip.includes("s")) bottom = clamp(bottom + dy, top + minH, page.y + page.height);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The crop handle of an artboard clip. The page is drawn small at the corner of the monitor (the monitor itself shows
 * the page already fitted and moved by the clip's transform, which is not the page's own space); drag the box on it to
 * move the crop and its edges and corners to size it. Each drag is one undo step and is written into the video's code
 * as `crop={{ x, y, width, height }}`.
 */
export function ArtboardCropOverlay(): React.ReactElement | null {
  const t = useTranslations("editors.video.rightPanel");
  const selId = useEditor((s) => s.selectedClipIds[0]);
  const clip = useEditor((s) => (selId ? findClip(s.project, selId)?.clip : undefined));
  const playing = useEditor((s) => s.playing);
  const viewerMode = useEditor((s) => s.viewerMode);
  const rightTab = useEditor((s) => s.rightTab);
  const page = useArtboardPage(clip?.kind === "renderable" ? clip.id : undefined);
  const mapRef = useRef<HTMLDivElement>(null);
  const drags = useRef(0);
  const dragRef = useRef<{ grip: Grip; start: Rect; x: number; y: number; key: string } | null>(null);
  const [, force] = useState(0);
  const active = !!clip && clip.kind === "renderable" && !playing && viewerMode === "program" && rightTab === "controls";
  const crop: Rect | null = page ? (clip?.renderable?.crop ?? page) : null;

  useEffect(() => {
    if (!active || !page) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current, box = mapRef.current?.getBoundingClientRect();
      if (!d || !box || !clip) return;
      const next = dragCrop(d.grip, d.start, ((e.clientX - d.x) / box.width) * page.width, ((e.clientY - d.y) / box.height) * page.height, page);
      useEditor.getState().setArtboardCrop(clip.id, next, d.key);
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [active, page, clip?.id]);

  if (!active || !clip) return <div className="artboard-crop" style={{ display: "none" }} />;
  if (!page || !crop) {
    return (
      <div className="artboard-crop" data-artboard-crop="unresolved">
        <div className="artboard-crop-hint">{t("artboardCrop.unresolved")}</div>
      </div>
    );
  }

  const begin = (grip: Grip) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = { grip, start: crop, x: e.clientX, y: e.clientY, key: `crop:${clip.id}:${drags.current++}` };
    force((n) => n + 1);
  };
  const pct = (v: number, of: number, from: number) => `${((v - from) / of) * 100}%`;
  const box: React.CSSProperties = {
    left: pct(crop.x, page.width, page.x),
    top: pct(crop.y, page.height, page.y),
    width: `${(crop.width / page.width) * 100}%`,
    height: `${(crop.height / page.height) * 100}%`,
  };

  return (
    <div className="artboard-crop" data-artboard-crop="">
      <div className="artboard-crop-hint">{t("artboardCrop.hint")}</div>
      <div ref={mapRef} className="artboard-crop-page" style={{ aspectRatio: `${page.width} / ${page.height}` }}>
        <div className="artboard-crop-box" style={box} data-artboard-crop-box="" onPointerDown={begin("move")}>
          {GRIPS.map((g) => (
            <span
              key={g}
              className={`artboard-crop-grip ${g}`}
              data-artboard-crop-grip={g}
              style={{ left: `${GRIP_AT[g as Exclude<Grip, "move">][0] * 100}%`, top: `${GRIP_AT[g as Exclude<Grip, "move">][1] * 100}%` }}
              onPointerDown={begin(g)}
            />
          ))}
        </div>
      </div>
      <button
        type="button"
        className="artboard-crop-reset"
        title={t("artboardCrop.reset")}
        aria-label={t("artboardCrop.reset")}
        disabled={!clip.renderable?.crop}
        // The monitor deselects on a pointer down that hits no clip (Preview.tsx): a press here is this button's.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => useEditor.getState().setArtboardCrop(clip.id, null)}
      >
        <IconFit size={13} />
      </button>
    </div>
  );
}

/** The artboard's crop in the clip's inspector: its numbers, and the reset that shows the whole page. */
export function ArtboardCropSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const crop = clip.renderable?.crop;
  const n = (v: number) => String(Math.round(v * 100) / 100);
  return (
    <InspectorSection title={t("group.artboardCrop")} id="artboardCrop" onReset={crop ? () => useEditor.getState().setArtboardCrop(clip.id, null) : undefined}>
      <FieldRow label={t("group.artboardCrop")}>
        <span className="text-text truncate font-mono text-[11px] tabular-nums" data-artboard-crop-value="">
          {crop ? t("artboardCrop.rect", { x: n(crop.x), y: n(crop.y), width: n(crop.width), height: n(crop.height) }) : t("artboardCrop.whole")}
        </span>
      </FieldRow>
    </InspectorSection>
  );
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * The artboard's inputs in the clip's inspector: one field for each parameter its drawing declares
 * (`export const params`). A value set here is this artboard's only (another artboard of the drawing keeps its own),
 * and is written into the video's code as `inputs={{ name: value }}`; the drawing's own value removes it.
 */
export function ArtboardInputsSection({ clip }: { clip: Clip }): React.ReactElement | null {
  const t = useTranslations("editors.video.rightPanel");
  const resolver = useEditor((s) => s.renderableResolver);
  const locator = clip.renderable?.ref.locator ?? "";
  const params = React.useMemo(() => Object.entries(artboardParams(resolver, locator)), [resolver, locator]);
  const given = clip.renderable?.ref.overrides ?? {};
  if (!params.length) return null;
  const set = (name: string, fallback: unknown) => (v: number | string | boolean) =>
    useEditor.getState().setArtboardInput(clip.id, name, v === fallback ? undefined : v);
  const reset = Object.keys(given).length ? () => { for (const k of Object.keys(given)) useEditor.getState().setArtboardInput(clip.id, k, undefined); } : undefined;
  return (
    <InspectorSection title={t("group.artboardInputs")} id="artboardInputs" onReset={reset}>
      {params.map(([name, p]) => {
        const label = p.label ?? name;
        const value = name in given ? given[name] : p.default;
        const onChange = set(name, p.default);
        return (
          <FieldRow key={name} label={<span data-artboard-input={name}>{label}</span>}>
            {typeof p.default === "number" ? (
              <NumberField aria-label={label} value={typeof value === "number" ? value : p.default} min={p.min} max={p.max} step={p.step ?? 1} unit={p.unit} onChange={onChange} width={62} />
            ) : typeof p.default === "boolean" ? (
              <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
            ) : typeof p.default === "string" && HEX.test(p.default) ? (
              <ColorField label={label} value={typeof value === "string" ? value : p.default} onChange={onChange} />
            ) : (
              <input
                type="text"
                aria-label={label}
                value={String(value ?? "")}
                onChange={(e) => onChange(e.target.value)}
                className="border-line focus:border-accent text-text h-6 w-full rounded-sm border bg-transparent px-1.5 text-[12px] outline-none"
              />
            )}
          </FieldRow>
        );
      })}
    </InspectorSection>
  );
}
