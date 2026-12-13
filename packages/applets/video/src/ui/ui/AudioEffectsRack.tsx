"use client";
/**
 * An audio effects rack (Premiere's): a clip's, a track's or the master's chain, first to last. Each effect is a
 * section with its on/off, reset and remove; drag its grip (or Alt+↑ / Alt+↓ on it) to move it in the chain. "Add"
 * at the foot lists what the audio engine runs: EQ, compressor, reverb, gain, filters, delay, distortion.
 */
import React, { useRef } from "react";
import { InspectorSection, SliderRow, SelectField, KitIcon } from "@commandagi/appkit-ui/studio/creative";
import { AUDIO_EFFECTS, AUDIO_EFFECT_LIST, createAudioEffect } from "../engine/audioEffects";
import type { AudioEffectInstance, AudioEffectType } from "../../types";
import { clamp } from "../../utils";
import { useTranslations } from "../../messages";

/** The unit each parameter is in, as the engine reads it. */
const UNIT: Record<string, string> = { frequency: "Hz", threshold: "dB", attack: "s", release: "s", decay: "s", time: "s", lowGain: "dB", midGain: "dB", highGain: "dB", reduction: "dB", floor: "dB", target: "LUFS", peak: "dB" };

type Recipe = (fx: AudioEffectInstance[]) => AudioEffectInstance[];

export function AudioEffectsRack({ effects, edit, scope }: { effects: AudioEffectInstance[]; edit: (recipe: Recipe) => void; scope: string }): React.ReactElement {
  const t = useTranslations("editors.video.library");
  const tr = useTranslations("editors.video.rightPanel");
  const host = useRef<HTMLDivElement>(null);
  const name = (type: string) => t(`audioEffects.names.${type}`);
  const move = (from: number, to: number) =>
    edit((list) => {
      const next = [...list];
      const [fx] = next.splice(from, 1);
      if (fx) next.splice(clamp(to, 0, next.length), 0, fx);
      return next;
    });
  const patch = (id: string, fn: (fx: AudioEffectInstance) => AudioEffectInstance) => edit((list) => list.map((fx) => (fx.id === id ? fn(fx) : fx)));
  const grip = (index: number, label: string) => {
    const down = (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      const slots = () => [...(host.current?.querySelectorAll<HTMLElement>("[data-afx-slot]") ?? [])];
      let to = index;
      const moveTo = (ev: PointerEvent) => {
        to = slots().filter((n, i) => {
          const r = n.getBoundingClientRect();
          return i !== index && r.top + r.height / 2 < ev.clientY;
        }).length;
        for (const [i, n] of slots().entries()) n.dataset.dropBefore = String(i === (to >= index ? to + 1 : to));
      };
      const up = () => {
        el.removeEventListener("pointermove", moveTo);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        for (const n of slots()) delete n.dataset.dropBefore;
        if (to !== index) move(index, to);
      };
      el.addEventListener("pointermove", moveTo);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    };
    return (
      <button
        type="button"
        aria-label={tr("effects.reorder", { name: label })}
        title={tr("effects.reorder", { name: label })}
        data-afx-grip={index}
        onPointerDown={down}
        onKeyDown={(e) => {
          if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault();
          e.stopPropagation();
          move(index, index + (e.key === "ArrowUp" ? -1 : 1));
        }}
        className="text-muted hover:text-text grid h-6 w-5 cursor-grab touch-none place-items-center rounded-sm"
      >
        <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden>
          {[2, 6, 10].flatMap((y) => [<circle key={`a${y}`} cx="2" cy={y} r="1" />, <circle key={`b${y}`} cx="6" cy={y} r="1" />])}
        </svg>
      </button>
    );
  };
  return (
    <div ref={host} data-audio-rack={scope}>
      {effects.map((fx, i) => {
        const def = AUDIO_EFFECTS[fx.type];
        if (!def) return null;
        const label = name(fx.type);
        return (
          <div key={fx.id} data-afx-slot={i}>
            <InspectorSection
              title={label}
              id={`afx-${scope}-${fx.id}`}
              enabled={fx.enabled}
              onEnabledChange={(on) => patch(fx.id, (x) => ({ ...x, enabled: on }))}
              onReset={() => patch(fx.id, (x) => ({ ...x, params: Object.fromEntries(def.params.map((p) => [p.key, p.default])) }))}
              actions={
                <>
                  {effects.length > 1 && grip(i, label)}
                  <button
                    type="button"
                    aria-label={tr("effects.remove", { name: label })}
                    title={tr("effects.remove", { name: label })}
                    onClick={() => edit((list) => list.filter((x) => x.id !== fx.id))}
                    className="text-muted hover:text-text grid h-6 w-6 place-items-center rounded-sm"
                  >
                    <KitIcon.Trash size={12} />
                  </button>
                </>
              }
            >
              {def.params.map((p) => (
                <SliderRow
                  key={p.key}
                  label={t(`audioEffects.params.${p.key}`)}
                  value={fx.params[p.key] ?? p.default}
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  defaultValue={p.default}
                  {...(UNIT[p.key] ? { unit: UNIT[p.key] } : {})}
                  onChange={(v) => patch(fx.id, (x) => ({ ...x, params: { ...x.params, [p.key]: v } }))}
                />
              ))}
            </InspectorSection>
          </div>
        );
      })}
      <div className="px-[var(--rdock-inset,14px)] py-1.5">
        <SelectField
          label={t("audioEffects.add")}
          value=""
          options={[{ value: "", label: t("audioEffects.add") }, ...AUDIO_EFFECT_LIST.map((d) => ({ value: d.type, label: name(d.type) }))]}
          onChange={(v) => v && edit((list) => [...list, createAudioEffect(v as AudioEffectType)])}
        />
      </div>
    </div>
  );
}
