"use client";
/**
 * The Effects panel (Premiere's): one searchable list of what can go on a clip or into the sequence — video effects
 * by category, video transitions, titles and shapes. Drag a row onto a clip (an effect, a transition) or a track (a
 * title, a shape); a click applies it to the selected clip, or puts it at the playhead. Audio effects go on a clip
 * with sound (a track's and the master's are in the audio mixer). A LUT is not here: it is a `.cube` file, picked as
 * the Look in the Color panel.
 */
import React, { useMemo, useState } from "react";
import { cn } from "@commandagi/ui";
import { InspectorEmpty, InspectorSection, InspectorSubhead, KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { useEditor } from "../state/store";
import { effectCategories, createEffect } from "../engine/effects";
import { TRANSITIONS } from "../engine/transitions";
import { AUDIO_EFFECT_LIST, createAudioEffect } from "../engine/audioEffects";
import { clipHasSound, findClip } from "../../project";
import type { AudioEffectType, EffectType, StickerOptions, TextOptions, TransitionKind } from "../../types";
import { toast } from "./toast";
import { useTranslations } from "../../messages";

const CATEGORY_KEY: Record<string, string> = { Color: "color", Blur: "blur", Stylize: "stylize", Distort: "distort", Keying: "keying", Mask: "mask" };
/** Effects that need a file to mean anything: offered where the file is picked (the Look), not here. */
const BY_FILE = new Set<EffectType>(["lut"]);

const TITLE_PRESETS: { key: string; patch: Partial<TextOptions> }[] = [
  { key: "headline", patch: { fontSize: 160, bold: true } },
  { key: "subtitle", patch: { fontSize: 72, bold: false, background: "rgba(0,0,0,0.4)" } },
  { key: "lowerThird", patch: { fontSize: 64, align: "left", background: "rgba(0,0,0,0.5)" } },
  { key: "caption", patch: { fontSize: 56, strokeColor: "#000000", strokeWidth: 6 } },
];
const SHAPES: { kind: StickerOptions["kind"]; fill: string }[] = [
  { kind: "rect", fill: "#6d5efc" },
  { kind: "ellipse", fill: "#19a974" },
  { kind: "triangle", fill: "#f59e0b" },
  { kind: "star", fill: "#ffd166" },
  { kind: "arrow", fill: "#ef4444" },
  { kind: "speech", fill: "#ffffff" },
];

interface Row {
  id: string;
  label: string;
  mime: string;
  data: string;
  run: () => void;
}

export function EffectsBrowser(): React.ReactElement {
  const t = useTranslations("editors.video.library");
  const [query, setQuery] = useState("");
  const selected = () => useEditor.getState().selectedClipIds[0];
  const frontVideoTrack = () => useEditor.getState().project.tracks.find((tr) => tr.kind === "video");

  const groups = useMemo(() => {
    const addEffect = (type: EffectType) => {
      const id = selected();
      if (!id) return toast.info(t("toast.selectClip"));
      const s = useEditor.getState();
      s.editClip(id, (c) => void c.effects.push(createEffect(type)));
      s.setRightTab("controls");
    };
    const addTransition = (kind: TransitionKind) => {
      const id = selected();
      if (!id) return toast.info(t("toast.selectClip"));
      useEditor.getState().editClip(id, (c) => void (c.transitionIn = { kind, duration: c.transitionIn.duration || 1 }));
    };
    const addTitle = (patch: Partial<TextOptions>) => {
      const s = useEditor.getState();
      const v = frontVideoTrack();
      const id = v && s.addTextClip(v.id, s.currentTime);
      if (id)
        s.editClip(id, (c) => {
          if (c.text) Object.assign(c.text, patch);
          c.name = (patch.text || c.name).split("\n")[0]!;
        });
    };
    const addShape = (sticker: Partial<StickerOptions>) => {
      const s = useEditor.getState();
      const v = frontVideoTrack();
      if (v) s.addShapeClip(v.id, s.currentTime, sticker);
    };
    const addAudioEffect = (type: AudioEffectType) => {
      const id = selected();
      const s = useEditor.getState();
      const clip = id ? findClip(s.project, id)?.clip : undefined;
      if (!clip || !clipHasSound(clip, s.assets)) return toast.info(t("toast.selectSoundClip"));
      s.editClip(clip.id, (c) => void (c.audioEffects = [...(c.audioEffects ?? []), createAudioEffect(type)]));
      s.setRightTab("controls");
    };
    const effects = effectCategories().map((cat) => ({
      id: `effects-${CATEGORY_KEY[cat.category] ?? cat.category}`,
      title: t(`effects.categories.${CATEGORY_KEY[cat.category] ?? cat.category}`),
      rows: cat.effects
        .filter((e) => !BY_FILE.has(e.type))
        .map<Row>((e) => ({ id: e.type, label: t(`effects.names.${e.type}`), mime: "application/x-vedit-effect", data: e.type, run: () => addEffect(e.type) })),
    }));
    return [
      { id: "video-effects", title: t("groups.videoEffects"), sub: effects },
      {
        id: "audio-effects",
        title: t("groups.audioEffects"),
        rows: AUDIO_EFFECT_LIST.map<Row>((d) => ({ id: `audio-${d.type}`, label: t(`audioEffects.names.${d.type}`), mime: "application/x-vedit-audio-effect", data: d.type, run: () => addAudioEffect(d.type) })),
      },
      {
        id: "transitions",
        title: t("groups.transitions"),
        rows: TRANSITIONS.filter((tr) => tr.kind !== "none").map<Row>((tr) => ({
          id: tr.kind,
          label: t(`transitions.names.${tr.kind}`),
          mime: "application/x-vedit-transition",
          data: tr.kind,
          run: () => addTransition(tr.kind),
        })),
      },
      {
        id: "titles",
        title: t("groups.titles"),
        rows: TITLE_PRESETS.map<Row>((p) => {
          const patch = { ...p.patch, text: t(`titles.presets.${p.key}.text`) };
          return { id: p.key, label: t(`titles.presets.${p.key}.name`), mime: "application/x-vedit-title", data: JSON.stringify(patch), run: () => addTitle(patch) };
        }),
      },
      {
        id: "shapes",
        title: t("groups.shapes"),
        rows: SHAPES.map<Row>((sh) => {
          const sticker = { kind: sh.kind, fill: sh.fill, content: "" };
          return { id: sh.kind, label: t(`clipart.shapeNames.${sh.kind}`), mime: "application/x-vedit-sticker", data: JSON.stringify(sticker), run: () => addShape(sticker) };
        }),
      },
    ] as { id: string; title: string; rows?: Row[]; sub?: { id: string; title: string; rows: Row[] }[] }[];
  }, [t]);

  const q = query.trim().toLowerCase();
  const match = (r: Row) => !q || r.label.toLowerCase().includes(q);
  return (
    <div className="flex h-full min-h-0 flex-col text-[12px]" data-effects-browser="">
      <label className="border-line focus-within:border-accent mx-[var(--rdock-inset,14px)] my-2 flex h-7 items-center gap-1.5 rounded-sm border px-2">
        <KitIcon.Search size={12} className="text-muted" />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} aria-label={t("search")} className="text-text min-w-0 flex-1 border-0 bg-transparent p-0 text-[12px] outline-none" />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {groups.map((g) => {
          const rows = (g.rows ?? []).filter(match);
          const sub = (g.sub ?? []).map((c) => ({ ...c, rows: c.rows.filter(match) })).filter((c) => c.rows.length);
          if (!rows.length && !sub.length) return null;
          return (
            <InspectorSection key={`${g.id}-${q ? "q" : ""}`} title={g.title} id={g.id} defaultOpen={!!q || g.id === "video-effects"}>
              {rows.map((r) => (
                <BrowserRow key={r.id} row={r} />
              ))}
              {sub.map((c) => (
                <div key={c.id} className="pb-1">
                  <InspectorSubhead>{c.title}</InspectorSubhead>
                  {c.rows.map((r) => (
                    <BrowserRow key={r.id} row={r} />
                  ))}
                </div>
              ))}
            </InspectorSection>
          );
        })}
        {q && groups.every((g) => !(g.rows ?? []).some(match) && !(g.sub ?? []).some((c) => c.rows.some(match))) && <InspectorEmpty>{t("noMatch")}</InspectorEmpty>}
      </div>
    </div>
  );
}

function BrowserRow({ row }: { row: Row }): React.ReactElement {
  return (
    <button
      type="button"
      draggable
      data-browser-row={row.id}
      onDragStart={(e) => {
        e.dataTransfer.setData(row.mime, row.data);
        e.dataTransfer.effectAllowed = "copy";
      }}
      onClick={row.run}
      className={cn("text-text-soft hover:bg-panel-3 hover:text-text -mx-1 flex h-6 w-[calc(100%+8px)] cursor-grab items-center rounded-sm px-1 text-left text-[11.5px]")}
    >
      <span className="truncate">{row.label}</span>
    </button>
  );
}
