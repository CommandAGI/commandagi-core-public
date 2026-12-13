"use client";
/**
 * The audio track mixer (Premiere's): one strip per track that carries sound — its name, mute, solo and level in dB —
 * its effects rack (fx), and the master's level meter and rack. Mute, level and the racks are the document's (written
 * into the code); solo is for listening and is not written (it does not change an export).
 */
import React from "react";
import { cn } from "@commandagi/ui";
import { InspectorEmpty, SliderRow } from "@commandagi/appkit-ui/studio/creative";
import { useEditor } from "../state/store";
import { Meters } from "./Meters";
import { AudioEffectsRack } from "./AudioEffectsRack";
import { useTranslations } from "../../messages";

const FLOOR = -48;
const NO_EFFECTS: import("../../types").AudioEffectInstance[] = [];
const toDb = (gain: number) => (gain <= 0 ? FLOOR : Math.max(FLOOR, 20 * Math.log10(gain)));
const toGain = (db: number) => (db <= FLOOR ? 0 : 10 ** (db / 20));

export function AudioMixer(): React.ReactElement {
  const t = useTranslations("editors.video.mixer");
  const tracks = useEditor((s) => s.project.tracks);
  const soloIds = useEditor((s) => s.soloTrackIds);
  const s = useEditor.getState();
  const master = useEditor((st) => st.project.masterEffects) ?? NO_EFFECTS;
  const [open, setOpen] = React.useState<string | null>(null);
  const fxButton = (id: string, count: number, name: string) => (
    <button
      type="button"
      aria-expanded={open === id}
      aria-label={t("effects", { name })}
      title={t("effects", { name })}
      data-mixer-fx={id}
      onClick={() => setOpen(open === id ? null : id)}
      className={cn("border-line h-[18px] rounded-[2px] border px-1 font-mono text-[10px]", count ? "text-text" : "text-text-soft hover:text-text", open === id && "bg-accent-soft")}
    >
      {count ? t("fxCount", { count }) : t("fx")}
    </button>
  );
  const sounding = tracks.filter((tr) => tr.kind !== "video" || tr.clips.some((c) => c.kind === "video"));
  return (
    <div className="flex h-full min-h-0 flex-col text-[12px]" data-audio-mixer="">
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {sounding.map((tr) => {
          const soloed = soloIds.includes(tr.id);
          return (
            <div key={tr.id} className="border-line border-b py-1.5" data-mixer-track={tr.name}>
              <div className="px-[var(--rdock-inset,14px)]">
              <div className="flex items-center gap-1.5">
                <span className="text-text min-w-0 flex-1 truncate font-medium">{tr.name}</span>
                <TrackToggle on={tr.muted && !soloIds.length} label={t("mute", { name: tr.name })} onClick={() => s.setTrackMuted(tr.id, !tr.muted)}>
                  M
                </TrackToggle>
                <TrackToggle on={soloed} label={t("solo", { name: tr.name })} onClick={() => s.toggleSolo(tr.id)}>
                  S
                </TrackToggle>
                {fxButton(tr.id, tr.audioEffects?.length ?? 0, tr.name)}
              </div>
              <SliderRow label={t("level")} value={Math.round(toDb(tr.volume) * 10) / 10} min={FLOOR} max={6} step={0.5} precision={1} unit="dB" defaultValue={0} onChange={(db) => s.setTrackProp(tr.id, { volume: toGain(db) })} />
              </div>
              {open === tr.id && <AudioEffectsRack effects={tr.audioEffects ?? []} scope={`track-${tr.name}`} edit={(recipe) => s.editTrackEffects(tr.id, recipe)} />}
            </div>
          );
        })}
        {!sounding.length && <InspectorEmpty>{t("empty")}</InspectorEmpty>}
        <div className="border-line border-b py-1.5" data-mixer-track="master">
          <div className="px-[var(--rdock-inset,14px)] flex items-center gap-1.5">
            <span className="text-text min-w-0 flex-1 truncate font-medium">{t("master")}</span>
            {fxButton("master", master.length, t("master"))}
          </div>
          {open === "master" && <AudioEffectsRack effects={master} scope="master" edit={(recipe) => s.editMasterEffects(recipe)} />}
        </div>
      </div>
      <div className="border-line flex h-36 shrink-0 items-stretch gap-3 border-t px-[var(--rdock-inset,14px)] py-2">
        <span className="text-muted self-end text-[10.5px]">{t("master")}</span>
        <Meters orientation="vertical" className="flex-1" />
      </div>
    </div>
  );
}

/** A track's M or S: a small square that is lit when on. */
export function TrackToggle({ on, label, onClick, children }: { on: boolean; label: string; onClick: () => void; children: React.ReactNode }): React.ReactElement {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn("border-line grid h-[18px] w-[18px] place-items-center rounded-[2px] border font-mono text-[10px] font-semibold", on ? "bg-accent border-accent text-[color:var(--bg)]" : "text-text-soft hover:text-text")}
    >
      {children}
    </button>
  );
}
