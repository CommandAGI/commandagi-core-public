"use client";

// The library, a panel of the right dock: the sound kernel's instruments (its presets: a guitar, a piano, a violin, a
// marimba, a flute, a drum kit …), the sound files beside the song, and the kernel's effects (GarageBand's library,
// Ableton's browser). A click on an instrument plays a note of it; it becomes the selected track's instrument when
// that track has an instrument, else a new track is added with it. A sound file goes on the song as an audio
// clip at the playhead, or becomes a track of the kernel's sampler; Import audio… brings a file from the computer beside the song
// first; an effect goes at the end of the selected track's chain. The instruments and the effects are read from the
// kernel (KernelFields.tsx): none is listed here.

import { AddIcon, Icons, cn } from "@commandagi/ui";
import { IconAction, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { resolveInstrument } from "@commandagi/audio-core";
import {
  addTrack,
  insertEffect,
  listTracks,
  effectNodeType,
  setInstrumentSpec,
  type OpGraph,
  type TrackView,
} from "@commandagi/app-music";
import { EFFECT_KINDS, PRESET_NAMES, useKernelNames } from "./KernelFields";
import type { KernelEngine } from "./engine/KernelEngine";
import { stemOf, type Mutate, type Selection } from "./shared";
import { useTranslations } from "../messages";

/** The pitch an instrument is heard at when it is clicked: middle C, a snare for the kit, an octave down for a bass. */
const heardAt = (name: string) => (resolveInstrument({ preset: name }).kind === "drums" ? 38 : /bass/i.test(name) ? 36 : 60);

export function Library({
  tracks,
  track,
  mutate,
  setSel,
  canEdit,
  engine,
  sounds,
  onImport,
  onPlace,
  onSampler,
}: {
  /** The sound files the song can name: paths from its folder. */
  sounds: string[];
  onImport?: () => void;
  onPlace: (src: string) => void;
  onSampler: (src: string) => void;
  tracks: TrackView[];
  /** The selected track. */
  track: TrackView | undefined;
  mutate: Mutate;
  setSel: (s: Selection) => void;
  canEdit: boolean;
  engine: KernelEngine | null;
}) {
  const t = useTranslations("editors.music.library");
  const names = useKernelNames();
  // A track that holds an instrument takes another; an audio track keeps its clips (the code refuses a change from
  // audio clips to an instrument), so the instrument goes on a new track.
  const kernelTrack = track?.instrumentId ? track : undefined;
  const fxTrack = track?.instrumentId || track?.playerId ? track : undefined;

  const applyPreset = (name: string) => {
    // Heard at once, on the instrument alone: it is on no track yet.
    engine?.audition({ instrument: resolveInstrument({ preset: name }) }, heardAt(name), { seconds: 0.6 });
    if (!canEdit) return;
    const spec = { preset: name };
    if (kernelTrack) {
      mutate((g) => setInstrumentSpec(g, kernelTrack.instrumentId!, spec));
      return;
    }
    mutate((g: OpGraph) => {
      const added = addTrack(g, { name: names.preset(name), instrument: spec, order: tracks.length });
      queueMicrotask(() => setSel({ kind: "track", id: added.trackId }));
      return added.graph;
    });
  };

  return (
    <div role="region" aria-label={t("title")} data-library="" className="flex min-h-0 flex-col overflow-y-auto text-[12px]">
      <InspectorSection title={t("instruments")}>
        <p className="text-muted pb-1.5 text-[11px]">{kernelTrack ? t("patchFor", { name: kernelTrack.track.name }) : t("patchNew")}</p>
        <ul className="-mx-1.5">
          {PRESET_NAMES.map((name) => {
            const on = kernelTrack?.instrument?.spec.preset === name;
            return (
              <li key={name}>
                <button
                  type="button"
                  data-patch={name}
                  aria-current={on || undefined}
                  onClick={() => applyPreset(name)}
                  className={cn("flex h-7 w-full items-center gap-2 rounded-sm px-1.5 text-left", on ? "bg-accent-soft text-text-strong" : "text-text hover:bg-panel-2")}
                >
                  <span className="min-w-0 flex-1 truncate">{names.preset(name)}</span>
                  <span className="text-muted text-[10.5px]">{names.instrument(resolveInstrument({ preset: name }).kind)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </InspectorSection>
      <InspectorSection
        title={t("sounds")}
        actions={
          canEdit && onImport ? (
            <IconAction label={t("importAudio")} onClick={onImport} data-import-audio="">
              <AddIcon glyph={Icons.Waveform} size={14} />
            </IconAction>
          ) : undefined
        }
      >
        {sounds.length > 0 && (
          <ul className="-mx-1.5 pb-1" data-sounds="">
            {sounds.map((src) => (
              <li key={src} className="group flex items-center">
                <button
                  type="button"
                  data-sound={src}
                  disabled={!canEdit}
                  title={t("placeSound", { name: src })}
                  onClick={() => onPlace(src)}
                  className="text-text hover:bg-panel-2 flex h-7 min-w-0 flex-1 items-center gap-2 rounded-sm px-1.5 text-left disabled:opacity-40"
                >
                  <span className="min-w-0 flex-1 truncate">{stemOf(src)}</span>
                  <span className="text-muted min-w-0 max-w-[45%] truncate font-mono text-[10px]">{src.includes("/") ? src.replace(/\/[^/]*$/, "/") : ""}</span>
                </button>
                {canEdit && (
                  <button
                    type="button"
                    aria-label={t("samplerFrom", { name: stemOf(src) })}
                    title={t("samplerFrom", { name: stemOf(src) })}
                    onClick={() => onSampler(src)}
                    className="text-muted hover:text-text hover:bg-panel-2 grid h-7 w-7 shrink-0 place-items-center rounded-sm opacity-0 focus:opacity-100 group-hover:opacity-100"
                  >
                    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden>
                      <rect x="2" y="3" width="12" height="10" rx="1" />
                      <path d="M5.5 3v6M8 3v6M10.5 3v6" />
                    </svg>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </InspectorSection>
      <InspectorSection title={t("effects")}>
        <p className="text-muted pb-1.5 text-[11px]">{fxTrack ? t("effectFor", { name: fxTrack.track.name }) : t("effectNeedsTrack")}</p>
        <ul className="-mx-1.5">
          {EFFECT_KINDS.map((kind) => [effectNodeType(kind), kind] as const).map(([ft, kind]) => (
            <li key={ft}>
              <button
                type="button"
                data-effect={ft}
                disabled={!canEdit || !fxTrack}
                onClick={() =>
                  fxTrack &&
                  mutate((g) => {
                    const { graph: g2, effectId } = insertEffect(g, fxTrack.trackId, ft);
                    if (effectId) queueMicrotask(() => setSel({ kind: "effect", id: effectId }));
                    return g2;
                  })
                }
                className="text-text hover:bg-panel-2 flex h-7 w-full items-center rounded-sm px-1.5 text-left disabled:opacity-40 disabled:hover:bg-transparent"
              >
                {names.effect(kind)}
              </button>
            </li>
          ))}
        </ul>
      </InspectorSection>
    </div>
  );
}
