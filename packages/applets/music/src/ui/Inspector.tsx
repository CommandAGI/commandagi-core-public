"use client";

// The inspector, the first panel of the right dock: what is selected, in stacked sections. A note shows its pitch,
// timing and velocity; a clip its placement (an audio clip also its file, where it starts in it and its volume); a
// track its channel, its instrument (one of the sound kernel's, by preset, with its kind's fields) and its effects
// (each with its kind's fields), which a drag of their grip reorders; with nothing selected, the song (length, cycle,
// master level). Each value edits its graph node. The kernel's kinds, presets and fields are read from the kernel
// (KernelFields.tsx): none is listed here.

import { useRef, type ReactNode } from "react";
import {
  FieldRow,
  Inspector as KitInspector,
  InspectorSection,
  NumberField,
  QuickActions,
  SelectField,
  SliderRow,
  type QuickAction,
} from "@commandagi/appkit-ui/studio/creative";
import { ParametersPanel } from "@commandagi/appkit-ui";
import { setGraphInputValue, literals, type GraphInput } from "@commandagi/document/graph";
import { EFFECT_FIELDS } from "@commandagi/audio-core";
import {
  clipParams,
  insertEffect,
  listTracks,
  masterParams,
  mixOf,
  moveEffect,
  removeEffect,
  sampleParams,
  setClipParams,
  setSampleParams,
  setEffectSpec,
  setInstrumentSpec,
  setMasterParams,
  setTrackParams,
  updateNote,
  effectNodeType,
  type EffectNodeType,
  type EffectParams,
  type EffectSpec,
  type OpGraph,
  type TrackView,
} from "@commandagi/app-music";
import { KitIcon } from "@commandagi/appkit-ui/studio/creative";
import type { KernelEngine } from "./engine/KernelEngine";
import { TRACK_HUES, beatsPerBar, clipOfSelection, isAudioClip, noteName, trackColor, trackOf, type Mutate, type Selection } from "./shared";
import { useTranslations } from "../messages";
import { EFFECT_KINDS, KernelFields, PRESET_NAMES, kernelInstrumentOf, useKernelNames } from "./KernelFields";

export function Inspector({
  graph,
  tracks,
  sel,
  setSel,
  mutate,
  canEdit,
  engine,
  params,
  actions,
}: {
  graph: OpGraph;
  tracks: TrackView[];
  sel: Selection;
  setSel: (s: Selection) => void;
  mutate: Mutate;
  canEdit: boolean;
  engine: KernelEngine | null;
  params: (GraphInput & { value: number })[];
  /** The selection's actions (duplicate, delete): the studio's own commands. */
  actions: QuickAction[];
}) {
  const t = useTranslations("editors.music.inspector");
  const track = trackOf(tracks, sel);
  const clipId = clipOfSelection(sel);
  const off = !canEdit;

  let body: ReactNode;
  if (!track || sel?.kind === "master") body = <SongSections graph={graph} mutate={mutate} disabled={off} />;
  else
    body = (
      <>
        {sel?.kind === "note" && clipId && <NoteSection graph={graph} clipId={clipId} noteId={sel.id} mutate={mutate} disabled={off} />}
        {clipId && (isAudioClip(graph, clipId) ? <AudioClipSection graph={graph} clipId={clipId} mutate={mutate} disabled={off} /> : <ClipSection graph={graph} clipId={clipId} mutate={mutate} disabled={off} />)}
        <TrackSections track={track} graph={graph} sel={sel} setSel={setSel} mutate={mutate} disabled={off} engine={engine} collapsed={!!clipId} />
      </>
    );

  return (
    <KitInspector label={t("title")}>
      {body}
      {params.length > 0 && (
        <InspectorSection title={t("sections.parameters")}>
          <ParametersPanel params={params} onChange={(n, v) => mutate((g) => setGraphInputValue(g, n, v))} />
        </InspectorSection>
      )}
      {canEdit && <QuickActions actions={actions} />}
    </KitInspector>
  );
}

function SongSections({ graph, mutate, disabled }: { graph: OpGraph; mutate: Mutate; disabled: boolean }) {
  const t = useTranslations("editors.music.inspector");
  const m = masterParams(graph);
  return (
    <>
      <InspectorSection title={t("sections.song")}>
        <SliderRow label={t("fields.bars")} value={m.bars} min={1} max={128} unit={t("units.bars")} defaultValue={8} disabled={disabled} onChange={(bars) => mutate((g) => setMasterParams(g, { bars }))} />
      </InspectorSection>
      {m.cycle && <CycleSection graph={graph} mutate={mutate} disabled={disabled} />}
      <InspectorSection title={t("sections.master")}>
        <SliderRow label={t("fields.volume")} value={m.volumeDb} min={-60} max={6} step={0.5} precision={1} unit="dB" defaultValue={0} disabled={disabled} onChange={(volumeDb) => mutate((g) => setMasterParams(g, { volumeDb }))} />
      </InspectorSection>
    </>
  );
}

function NoteSection({ graph, clipId, noteId, mutate, disabled }: { graph: OpGraph; clipId: string; noteId: string; mutate: Mutate; disabled: boolean }) {
  const t = useTranslations("editors.music.inspector");
  const n = clipParams(graph, clipId)?.notes.find((x) => x.id === noteId);
  if (!n) return null;
  const set = (patch: Parameters<typeof updateNote>[3]) => mutate((g) => updateNote(g, clipId, noteId, patch));
  return (
    <InspectorSection title={t("sections.note")}>
      <FieldRow label={t("fields.pitch")}>
        <span className="inline-flex items-center gap-2">
          <span className="text-text-strong w-8 text-right font-mono text-[11px]">{noteName(n.pitch)}</span>
          <NumberField aria-label={t("fields.pitch")} value={n.pitch} min={0} max={127} width={44} disabled={disabled} onChange={(pitch) => set({ pitch })} />
        </span>
      </FieldRow>
      <FieldRow label={t("fields.start")}>
        <NumberField aria-label={t("fields.start")} value={n.start} min={0} step={0.25} precision={3} unit={t("units.beats")} width={84} disabled={disabled} onChange={(start) => set({ start })} />
      </FieldRow>
      <FieldRow label={t("fields.length")}>
        <NumberField aria-label={t("fields.length")} value={n.dur} min={0.0625} step={0.25} precision={3} unit={t("units.beats")} width={84} disabled={disabled} onChange={(dur) => set({ dur })} />
      </FieldRow>
      <SliderRow label={t("fields.velocity")} value={Math.round(n.vel * 127)} min={1} max={127} defaultValue={102} disabled={disabled} onChange={(v) => set({ vel: Math.round((v / 127) * 100) / 100 })} />
    </InspectorSection>
  );
}

/** The cycle range in bars (the ruler's upper band sets it by a drag). */
function CycleSection({ graph, mutate, disabled }: { graph: OpGraph; mutate: Mutate; disabled: boolean }) {
  const t = useTranslations("editors.music.inspector");
  const m = masterParams(graph);
  const bar = beatsPerBar(m.timeSig);
  if (!m.cycle) return null;
  const { start, end } = m.cycle;
  const set = (range: { start: number; end: number }) => range.end > range.start && mutate((g) => setMasterParams(g, { cycle: range }));
  return (
    <InspectorSection title={t("sections.cycle")} onReset={disabled ? undefined : () => mutate((g) => setMasterParams(g, { cycle: undefined }))}>
      <FieldRow label={t("fields.from")}>
        <NumberField aria-label={t("fields.cycleFrom")} value={start / bar + 1} min={1} step={1} precision={2} unit={t("units.bar")} width={84} disabled={disabled} onChange={(v) => set({ start: (v - 1) * bar, end })} />
      </FieldRow>
      <FieldRow label={t("fields.to")}>
        <NumberField aria-label={t("fields.cycleTo")} value={end / bar + 1} min={1} step={1} precision={2} unit={t("units.bar")} width={84} disabled={disabled} onChange={(v) => set({ start, end: (v - 1) * bar })} />
      </FieldRow>
    </InspectorSection>
  );
}

/** An audio clip: its file, its place, where it starts in its file (the trim), its volume and loop. */
function AudioClipSection({ graph, clipId, mutate, disabled }: { graph: OpGraph; clipId: string; mutate: Mutate; disabled: boolean }) {
  const t = useTranslations("editors.music.inspector");
  const c = sampleParams(graph, clipId);
  if (!c) return null;
  const set = (patch: Parameters<typeof setSampleParams>[2]) => mutate((g) => setSampleParams(g, clipId, patch));
  const db = 20 * Math.log10(Math.max(1e-3, c.gain ?? 1));
  return (
    <InspectorSection title={t("sections.audioClip")}>
      <TextRow label={t("fields.name")} value={c.name} disabled={disabled} onChange={(name) => set({ name })} />
      <FieldRow label={t("fields.file")}>
        <span className="text-text-soft max-w-36 truncate font-mono text-[11px]" title={c.src ?? c.url}>
          {c.src ?? c.url}
        </span>
      </FieldRow>
      <FieldRow label={t("fields.start")}>
        <NumberField aria-label={t("fields.start")} value={c.start} min={0} step={0.25} precision={3} unit={t("units.beats")} width={84} disabled={disabled} onChange={(start) => set({ start })} />
      </FieldRow>
      <FieldRow label={t("fields.length")}>
        <NumberField aria-label={t("fields.length")} value={c.length} min={0.25} step={0.25} precision={3} unit={t("units.beats")} width={84} disabled={disabled} onChange={(length) => set({ length })} />
      </FieldRow>
      <FieldRow label={t("fields.offset")}>
        <NumberField aria-label={t("fields.offset")} value={c.offsetSeconds ?? 0} min={0} step={0.01} precision={3} unit="s" width={84} disabled={disabled} onChange={(offsetSeconds) => set({ offsetSeconds })} />
      </FieldRow>
      <SliderRow
        label={t("fields.volume")}
        value={Math.round(db * 10) / 10}
        min={-40}
        max={6}
        step={0.5}
        precision={1}
        unit="dB"
        defaultValue={0}
        disabled={disabled}
        onChange={(v) => set({ gain: Math.round(Math.pow(10, v / 20) * 1000) / 1000 })}
      />
      <FieldRow label={t("fields.loop")}>
        <input type="checkbox" aria-label={t("fields.loop")} checked={!!c.loop} disabled={disabled} onChange={(e) => set({ loop: e.target.checked })} className="accent-accent" />
      </FieldRow>
    </InspectorSection>
  );
}

function ClipSection({ graph, clipId, mutate, disabled }: { graph: OpGraph; clipId: string; mutate: Mutate; disabled: boolean }) {
  const t = useTranslations("editors.music.inspector");
  const c = clipParams(graph, clipId);
  if (!c) return null;
  const set = (patch: Parameters<typeof setClipParams>[2]) => mutate((g) => setClipParams(g, clipId, patch));
  return (
    <InspectorSection title={t("sections.clip")}>
      <TextRow label={t("fields.name")} value={c.name} disabled={disabled} onChange={(name) => set({ name })} />
      <FieldRow label={t("fields.start")}>
        <NumberField aria-label={t("fields.start")} value={c.start} min={0} step={0.25} precision={3} unit={t("units.beats")} width={84} disabled={disabled} onChange={(start) => set({ start })} />
      </FieldRow>
      <FieldRow label={t("fields.length")}>
        <NumberField aria-label={t("fields.length")} value={c.length} min={0.25} step={0.25} precision={3} unit={t("units.beats")} width={84} disabled={disabled} onChange={(length) => set({ length })} />
      </FieldRow>
      <FieldRow label={t("fields.loop")}>
        <input type="checkbox" aria-label={t("fields.loop")} checked={!!c.loop} disabled={disabled} onChange={(e) => set({ loop: e.target.checked })} className="accent-accent" />
      </FieldRow>
      <FieldRow label={t("fields.notes")}>
        <span className="text-text-soft font-mono text-[11px] tabular-nums">{c.notes.length}</span>
      </FieldRow>
    </InspectorSection>
  );
}

function TrackSections({
  track,
  graph,
  sel,
  setSel,
  mutate,
  disabled,
  engine,
  collapsed,
}: {
  track: TrackView;
  graph: OpGraph;
  sel: Selection;
  setSel: (s: Selection) => void;
  mutate: Mutate;
  disabled: boolean;
  engine: KernelEngine | null;
  collapsed: boolean;
}) {
  const t = useTranslations("editors.music.inspector");
  const hues = useTranslations("editors.music.arrange");
  const tr = track.track;
  // What an effect of this track may listen to: the song's other tracks by name, and its buses.
  const keys = [...listTracks(graph).filter((other) => other.trackId !== track.trackId).map((other) => other.track.name), ...mixOf(graph).buses.map((bus) => bus.id)];
  const setTrack = (patch: Parameters<typeof setTrackParams>[2]) => mutate((g) => setTrackParams(g, track.trackId, patch));
  const spec = track.instrument?.spec;
  const kernel = kernelInstrumentOf(spec);
  const names = useKernelNames();
  // A changed sound is heard on the track once the engine has the edit (the song goes to it after this render).
  const hearSoon = () => setTimeout(() => engine?.audition({ part: track.trackId }, 60), 80);
  // The effect sections in signal order; a drag of a grip moves its effect to the section under the pointer.
  const fxDrag = useRef<{ id: string; moved: boolean } | null>(null);
  const fxIndexAt = (clientY: number) => {
    const rows = [...document.querySelectorAll<HTMLElement>(`[data-effect-of="${track.trackId}"]`)];
    const i = rows.findIndex((r) => clientY < r.getBoundingClientRect().bottom);
    return i < 0 ? rows.length - 1 : i;
  };
  const moveFx = (id: string, index: number) => mutate((g) => moveEffect(g, track.trackId, id, index));
  return (
    <>
      <InspectorSection key={`track-${track.trackId}-${collapsed}`} title={t("sections.track")} defaultOpen={!collapsed}>
        <TextRow label={t("fields.name")} value={tr.name} disabled={disabled} onChange={(name) => setTrack({ name })} />
        <FieldRow label={t("fields.colour")}>
          <span className="inline-flex gap-1" role="radiogroup" aria-label={t("fields.colour")}>
            {TRACK_HUES.map((hue, i) => (
              <button
                key={hue}
                type="button"
                role="radio"
                aria-checked={tr.colorIndex % TRACK_HUES.length === i}
                aria-label={hues(`hues.${hue}`)}
                disabled={disabled}
                onClick={() => setTrack({ colorIndex: i })}
                className={`h-3.5 w-3.5 rounded-[2px] ${tr.colorIndex % TRACK_HUES.length === i ? "ring-text-strong ring-1 ring-offset-1 ring-offset-transparent" : ""}`}
                style={{ background: trackColor(i) }}
              />
            ))}
          </span>
        </FieldRow>
        <SliderRow label={t("fields.volume")} value={tr.volumeDb} min={-60} max={6} step={0.5} precision={1} unit="dB" defaultValue={0} disabled={disabled} onChange={(volumeDb) => setTrack({ volumeDb })} />
        <SliderRow label={t("fields.pan")} value={Math.round(tr.pan * 100)} min={-100} max={100} defaultValue={0} disabled={disabled} onChange={(v) => setTrack({ pan: v / 100 })} />
      </InspectorSection>

      {kernel && track.instrumentId && (
        <InspectorSection key={`kernel-${track.trackId}-${collapsed}`} title={t("sections.instrument")} defaultOpen={!collapsed}>
          <SelectField
            className="w-full"
            label={t("fields.instrument")}
            value={kernel.preset ?? ""}
            options={[...(kernel.preset ? [] : [{ value: "", label: names.instrument(kernel.kind) }]), ...PRESET_NAMES.map((name) => ({ value: name, label: names.preset(name) }))]}
            onChange={(preset) => {
              if (disabled || !preset) return;
              // Another instrument: the preset alone, with none of the fields set for the one before.
              mutate((g) => setInstrumentSpec(g, track.instrumentId!, { preset }));
              hearSoon();
            }}
          />
          <FieldRow label={t("fields.kind")}>
            <span className="text-text-soft text-[11.5px]" data-instrument-kind={kernel.kind}>
              {names.instrument(kernel.kind)}
            </span>
          </FieldRow>
          <KernelFields
            fields={kernel.fields}
            value={(name) => kernel.resolved[name]}
            disabled={disabled}
            onChange={(name, value) => mutate((g) => setInstrumentSpec(g, track.instrumentId!, { ...spec, [name]: value }))}
          />
        </InspectorSection>
      )}

      {track.effectIds.map((fxId, index) => {
        const p = literals(graph.nodes[fxId]) as unknown as EffectParams | undefined;
        if (!p) return null;
        return (
          <div key={`${fxId}-${collapsed}`} data-effect-of={track.trackId} data-effect-name={p.name}>
          <InspectorSection
            id={`effect-${fxId}`}
            title={p.name}
            defaultOpen={!collapsed || (sel?.kind === "effect" && sel.id === fxId)}
            actions={
              disabled ? undefined : (
                <>
                {track.effectIds.length > 1 && (
                  <button
                    type="button"
                    aria-label={t("moveEffect", { name: p.name })}
                    title={t("moveEffect", { name: p.name })}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      fxDrag.current = { id: fxId, moved: false };
                      e.currentTarget.setPointerCapture(e.pointerId);
                    }}
                    onPointerMove={(e) => {
                      const d = fxDrag.current;
                      if (!d) return;
                      const to = fxIndexAt(e.clientY);
                      if (to !== track.effectIds.indexOf(d.id)) {
                        d.moved = true;
                        moveFx(d.id, to);
                      }
                    }}
                    onPointerUp={() => (fxDrag.current = null)}
                    onKeyDown={(e) => {
                      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
                      e.preventDefault();
                      moveFx(fxId, index + (e.key === "ArrowUp" ? -1 : 1));
                    }}
                    className="text-muted hover:text-text grid h-6 w-5 cursor-grab touch-none place-items-center rounded-sm"
                  >
                    <svg viewBox="0 0 8 12" className="h-3 w-2" fill="currentColor" aria-hidden>
                      <circle cx="2" cy="2" r="1" />
                      <circle cx="6" cy="2" r="1" />
                      <circle cx="2" cy="6" r="1" />
                      <circle cx="6" cy="6" r="1" />
                      <circle cx="2" cy="10" r="1" />
                      <circle cx="6" cy="10" r="1" />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t("removeEffect", { name: p.name })}
                  title={t("removeEffect", { name: p.name })}
                  onClick={() => {
                    mutate((g) => removeEffect(g, fxId));
                    setSel({ kind: "track", id: track.trackId });
                  }}
                  className="text-muted hover:text-text grid h-6 w-6 place-items-center rounded-sm"
                >
                  <KitIcon.Trash size={12} />
                </button>
                </>
              )
            }
          >
            <EffectFields spec={p.spec} parts={keys} disabled={disabled} onChange={(spec) => mutate((g) => setEffectSpec(g, fxId, spec))} />
          </InspectorSection>
          </div>
        );
      })}

      {!disabled && (track.instrumentId || track.playerId) && (
        <div className="border-line border-b px-[var(--rdock-inset,14px)] py-2">
          <SelectField
            className="w-full"
            label={t("addEffect")}
            value={"" as EffectNodeType | ""}
            options={[{ value: "" as EffectNodeType | "", label: t("addEffect") }, ...EFFECT_KINDS.map((kind) => ({ value: effectNodeType(kind) as EffectNodeType | "", label: names.effect(kind) }))]}
            onChange={(ft) => {
              if (!ft) return;
              mutate((g) => {
                const { graph: g2, effectId } = insertEffect(g, track.trackId, ft);
                if (effectId) queueMicrotask(() => setSel({ kind: "effect", id: effectId }));
                return g2;
              });
            }}
          />
        </div>
      )}
    </>
  );
}

/** An effect's fields: its kind's own, read from the kernel, as the song's code writes them. */
function EffectFields({ spec, parts, disabled, onChange }: { spec: EffectSpec; parts: readonly string[]; disabled: boolean; onChange: (s: EffectSpec) => void }) {
  return (
    <KernelFields
      fields={EFFECT_FIELDS[spec.kind] ?? []}
      value={(name) => spec[name]}
      parts={parts}
      disabled={disabled}
      onChange={(name, value) => {
        const { [name]: _was, ...rest } = spec;
        onChange((value === undefined ? rest : { ...spec, [name]: value }) as EffectSpec);
      }}
    />
  );
}

function TextRow({ label, value, disabled, onChange }: { label: string; value: string; disabled: boolean; onChange: (v: string) => void }) {
  return (
    <FieldRow label={label}>
      <input
        key={value}
        type="text"
        aria-label={label}
        defaultValue={value}
        disabled={disabled}
        onBlur={(e) => e.currentTarget.value.trim() && e.currentTarget.value !== value && onChange(e.currentTarget.value.trim())}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="border-line hover:border-line-strong focus:border-accent text-text h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none"
      />
    </FieldRow>
  );
}
