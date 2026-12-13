"use client";
/**
 * The video's own artboards in the editor (artboards.ts): the program monitor's artboard menu (which frame the monitor
 * shows and the edits land on, with add, rename and remove), and in Effect controls what the chosen artboard overrides on the
 * selected clip, each with a reset. With no artboard chosen an edit changes the clip on every artboard. A composition
 * chooses which artboard of the other video it shows.
 */
import React from "react";
import { cn } from "@commandagi/ui";
import { InspectorSection, SelectField } from "@commandagi/appkit-ui/studio/creative";
import { useEditor } from "../state/store";
import { useDocumentHost } from "../core/documentHost";
import { overriddenPaths } from "../../artboards";
import { graphToProject, precompClipMap } from "../../graph";
import type { Clip } from "../../types";
import { IconPencil, IconPlus, IconTrash, IconUndo } from "./icons";
import { useTranslations } from "../../messages";

/** The frames an artboard is added as, by ratio, each the video's shorter side across or down. */
const RATIOS = [
  { ratio: "9:16", w: 9, h: 16 },
  { ratio: "1:1", w: 1, h: 1 },
  { ratio: "4:5", w: 4, h: 5 },
  { ratio: "16:9", w: 16, h: 9 },
] as const;
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** The program monitor's artboard menu, and its add, rename and remove icons. Rename edits the name in place. */
export function ArtboardPicker(): React.ReactElement {
  const t = useTranslations("editors.video.monitor");
  const active = useEditor((s) => s.activeArtboard);
  const [naming, setNaming] = React.useState<string | null>(null);
  const graphSettings = useEditor((s) => s.graph.nodes.composite?.inputs.settings as { width: number; height: number } | undefined);
  const artboards = useEditor((s) => s.project.artboards) ?? [];
  const own = graphSettings ?? { width: 1920, height: 1080 };
  const side = Math.min(own.width, own.height);
  const next = RATIOS.find((r) => !artboards.some((a) => a.name === r.ratio) && Math.abs(r.w / r.h - own.width / own.height) > 1e-3);
  const s = useEditor.getState();
  const host = useDocumentHost();
  const icon = (label: string, run: () => void, children: React.ReactNode, disabled = false, data?: string) => (
    <button
      type="button"
      className="text-text-soft hover:text-text grid h-7 w-6 place-items-center rounded-sm disabled:opacity-30"
      aria-label={label}
      title={label}
      disabled={disabled}
      data-artboard-action={data}
      onClick={run}
    >
      {children}
    </button>
  );
  const rename = () => {
    const to = naming?.trim();
    if (active && to && to !== active) {
      if (!s.renameArtboard(active, to)) return;
      void host.followArtboardRename?.(active, to);
    }
    setNaming(null);
  };
  const taken = !!naming?.trim() && naming.trim() !== active && artboards.some((a) => a.name === naming.trim());
  if (active && naming !== null)
    return (
      <span className="flex items-center" data-artboard-picker="">
        <input
          autoFocus
          className={cn("bg-panel-2 text-text h-7 w-[128px] rounded-sm border px-1.5 text-[11px]", taken ? "border-red-500" : "border-line")}
          aria-label={t("renameArtboard", { name: active })}
          title={taken ? t("renameArtboardTaken", { name: naming.trim() }) : t("renameArtboard", { name: active })}
          data-artboard-name=""
          value={naming}
          onChange={(e) => setNaming(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename();
            else if (e.key === "Escape") setNaming(null);
          }}
        />
      </span>
    );
  return (
    <span className="flex items-center" data-artboard-picker="">
      <SelectField
        label={t("artboard")}
        value={active ?? ""}
        options={[
          { value: "", label: t("artboardOwn", { width: own.width, height: own.height }) },
          ...artboards.map((a) => ({ value: a.name, label: t("artboardOf", { name: a.name, width: a.width, height: a.height }) })),
        ]}
        onChange={(v) => s.setActiveArtboard(v || null)}
        className="w-[128px]"
      />
      {icon(
        next ? t("addArtboard", { ratio: next.ratio }) : t("addArtboardNone"),
        () => next && s.addArtboard({ name: next.ratio, width: next.w >= next.h ? even((side * next.w) / next.h) : side, height: next.w >= next.h ? side : even((side * next.h) / next.w) }),
        <IconPlus size={13} />,
        !next,
        "add",
      )}
      {active && icon(t("renameArtboard", { name: active }), () => setNaming(active), <IconPencil size={13} />, false, "rename")}
      {active && icon(t("removeArtboard", { name: active }), () => s.removeArtboard(active), <IconTrash size={13} />, false, "remove")}
    </span>
  );
}

/** What the chosen artboard overrides on `clip` and `paths` of it (all of them when absent). */
function useOverridden(clip: Clip, paths?: readonly string[]): { artboard: string | null; overridden: string[] } {
  const artboard = useEditor((s) => s.activeArtboard);
  const all = overriddenPaths(clip, artboard);
  return { artboard, overridden: paths ? all.filter((p) => paths.includes(p)) : all };
}

/**
 * The mark of a property row the chosen artboard overrides: a dot that says so, and the icon that gives the clip's own
 * value back. Nothing when the artboard does not override it (or no artboard is chosen).
 */
export function OverrideMark({ clip, paths, label }: { clip: Clip; paths: readonly string[]; label: string }): React.ReactElement | null {
  const t = useTranslations("editors.video.rightPanel");
  const { artboard, overridden } = useOverridden(clip, paths);
  if (!artboard || !overridden.length) return null;
  return (
    <button
      type="button"
      className="text-accent hover:text-text grid h-5 w-5 place-items-center rounded-sm"
      aria-label={t("override.reset", { name: label, artboard })}
      title={t("override.reset", { name: label, artboard })}
      data-override-reset={overridden.join(" ")}
      onClick={() => useEditor.getState().resetClipOverride(clip.id, overridden)}
    >
      <IconUndo size={12} />
    </button>
  );
}

/**
 * Effect controls' head while an artboard is chosen: edits land on that artboard only, and each property it overrides
 * on this clip is listed with its reset (and one that takes them all off).
 */
export function OverridesSection({ clip }: { clip: Clip }): React.ReactElement | null {
  const t = useTranslations("editors.video.rightPanel");
  const { artboard, overridden } = useOverridden(clip);
  if (!artboard) return null;
  const effectName = (path: string) => {
    const m = /^effect\.([^.]+)\.(.+)$/.exec(path);
    const fx = m ? clip.effects.find((e) => e.id === m[1]) : undefined;
    if (fx) return `${fx.type} ${m![2]}`;
    const keys = /^keyframes\.(?:effect\.([^.]+)\.)?(.+)$/.exec(path);
    if (!keys) return path.replace(/^(transform|color|crop|text|sticker|inputs)\./, "");
    const of = keys[1] ? `${clip.effects.find((e) => e.id === keys[1])?.type} ${keys[2]}` : keys[2]!;
    const tracks = [...(clip.overrides?.[artboard]?.keyframes ?? []), ...clip.effects.flatMap((e) => e.overrides?.[artboard]?.keyframes ?? [])];
    return tracks.find((k) => `keyframes.${k.property}` === path)?.keys.length ? t("override.keysOf", { name: of }) : t("override.noKeys", { name: of });
  };
  const reset = (paths?: string[]) => useEditor.getState().resetClipOverride(clip.id, paths);
  return (
    <InspectorSection title={t("override.title", { artboard })} id="artboardOverrides" onReset={overridden.length ? () => reset() : undefined}>
      <p className="text-text-soft px-[var(--rdock-inset,14px)] py-1 text-[11px]" data-override-note="">
        {overridden.length ? t("override.some", { artboard, count: overridden.length }) : t("override.none", { artboard })}
      </p>
      {overridden.map((p) => (
        <div key={p} className={cn("flex items-center justify-between gap-2 px-[var(--rdock-inset,14px)] py-0.5")} data-overridden={p}>
          <span className="text-accent truncate font-mono text-[11px]">{effectName(p)}</span>
          <button
            type="button"
            className="text-muted hover:text-text grid h-5 w-5 place-items-center rounded-sm"
            aria-label={t("override.reset", { name: effectName(p), artboard })}
            title={t("override.reset", { name: effectName(p), artboard })}
            onClick={() => reset([p])}
          >
            <IconUndo size={12} />
          </button>
        </div>
      ))}
    </InspectorSection>
  );
}

/**
 * Effect controls' row of a composition: which of the other video's artboards it shows. An artboard the code names that
 * the other video does not declare stays in the menu and says so (that video's own frame is drawn).
 */
export function CompositionArtboardSection({ clip }: { clip: Clip }): React.ReactElement | null {
  const t = useTranslations("editors.video.rightPanel");
  const graph = useEditor((s) => s.graph);
  const resolver = useEditor((s) => s.instanceResolver);
  useEditor((s) => s.resolverVersion);
  const precomp = precompClipMap(graph)[clip.id];
  if (!precomp) return null;
  const sub = resolver?.get(precomp.ref)?.graph;
  const artboards = (sub && graphToProject(sub).project.artboards) ?? [];
  const named = precomp.ref.artboard;
  return (
    <InspectorSection title={t("composition.title")} id="compositionArtboard">
      <div className="px-[var(--rdock-inset,14px)] py-1" data-composition-artboard="">
        <SelectField
          label={t("composition.artboard")}
          value={named ?? ""}
          options={[
            { value: "", label: t("composition.ownFrame") },
            ...artboards.map((a) => ({ value: a.name, label: t("composition.artboardOf", { name: a.name, width: a.width, height: a.height }) })),
            ...(named && sub && !artboards.some((a) => a.name === named) ? [{ value: named, label: t("composition.missing", { name: named }) }] : []),
          ]}
          onChange={(v) => useEditor.getState().setCompositionArtboard(clip.id, v || null)}
        />
      </div>
    </InspectorSection>
  );
}
