"use client";
/**
 * Effect controls (Premiere's panel of that name): the selected clip's properties as stacked sections, each property
 * with its stopwatch, its value and, once animated, the keyframe navigator (‹ ◆ ›) and a lane of its keyframes across
 * the clip. With no clip selected it shows the sequence: its settings, markers and parameters. Every change is an
 * edit of the document, so it is written into the code file as it is made.
 */
import React from "react";
import { cn } from "@commandagi/ui";
import { ParametersPanel } from "@commandagi/appkit-ui";
import {
  IconAction,
  Inspector,
  InspectorEmpty,
  InspectorSection,
  FieldRow,
  NumberField,
  SliderRow,
  SelectField,
  SegmentedField,
  ColorField,
  KitIcon,
  SelectionPalette,
  type SelectionPaletteAction,
} from "@commandagi/appkit-ui/studio/creative";
import { numericGraphInputs } from "@commandagi/document/graph";
import { useEditor } from "../state/store";
import { ANIM_PRESETS, BLEND_MODES, DEFAULT_TRANSFORM, type AnimPreset, type Clip, type EffectInstance, type TextOptions, type TransitionKind } from "../../types";
import { findClip } from "../../project";
import { VoiceSection } from "./VoicePanel";
import { EASING_LIST, effectiveValue, getTrack, keyframeAt, labelForProperty, upsertKeyframe } from "../../keyframes";
import { clamp, formatTimecode } from "../../utils";
import { EFFECTS } from "../engine/effects";
import { SHAPE_WIPE_SHAPES, TRANSITIONS } from "../engine/transitions";
import { INSTRUMENT_LIST } from "../engine/midiSynth";
import { IconDiamond, IconReplace, IconStopwatch } from "./icons";
import { ArtboardCropSection, ArtboardInputsSection } from "./ArtboardCrop";
import { CompositionArtboardSection, OverrideMark, OverridesSection } from "./Artboards";
import { useReplaceMedia } from "./useReplaceMedia";
import { LutPicker } from "./LutPicker";
import { AudioEffectsRack } from "./AudioEffectsRack";
import { useTranslations } from "../../messages";
import { clipBounds } from "../../operations";

/** A clip patch field's bounds in the unit an inspector shows (`scale` per stored unit): the declaration's. */
const shown = (path: string, scale = 1) => {
  const { min, max } = clipBounds(path);
  return { ...(min !== undefined ? { min: min * scale } : {}), ...(max !== undefined ? { max: max * scale } : {}) };
};

const EMPTY_MARKERS: import("../../types").Marker[] = [];

/** The inspector of the right dock's first tab. */
export function EffectControls(): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const selectedIds = useEditor((s) => s.selectedClipIds);
  const project = useEditor((s) => s.project);
  const clip = selectedIds[0] ? findClip(project, selectedIds[0])?.clip : undefined;
  return (
    <Inspector label={t("tabs.controls")} className="h-full">
      {clip ? <ClipControls key={clip.id} clip={clip} /> : <SequenceControls />}
    </Inspector>
  );
}

// ── one animatable property ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * A property row: stopwatch, label, value field(s), and while it is animated the keyframe navigator and a lane under
 * it. `props` are the clip properties the row drives together (Position drives x and y; a uniform Scale drives both
 * scales); `scale` turns the stored value into the shown one (0..1 → %).
 */
function KeyRow({
  clip,
  props,
  label,
  scale = 1,
  unit,
  step = 1,
  precision,
  min,
  max,
  drive,
}: {
  clip: Clip;
  props: string[];
  label: string;
  scale?: number;
  unit?: string;
  step?: number;
  precision?: number;
  min?: number;
  max?: number;
  /** Which of `props` each field shows; default one field per prop. A uniform row shows one field for all. */
  drive?: "each" | "all";
}): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const currentTime = useEditor((s) => s.currentTime);
  const s = useEditor.getState();
  const local = clamp(currentTime - clip.start, 0, clip.duration);
  const animated = props.some((p) => (getTrack(clip, p)?.keys.length ?? 0) > 0);
  const onKey = props.some((p) => !!keyframeAt(clip, p, local));
  const times = [...new Set(props.flatMap((p) => getTrack(clip, p)?.keys.map((k) => k.time) ?? []))].sort((a, b) => a - b);
  const fields = drive === "all" ? [props] : props.map((p) => [p]);
  const seek = (time: number) => {
    s.setPlaying(false);
    s.setCurrentTime(clip.start + time);
  };
  const before = [...times].reverse().find((k) => k < local - 1e-4);
  const after = times.find((k) => k > local + 1e-4);
  return (
    <div className="py-0.5" data-property={props.join(" ")}>
      <div className="grid min-h-7 grid-cols-[18px_minmax(56px,1fr)_auto_auto] items-center gap-1.5">
        <button
          type="button"
          aria-pressed={animated}
          aria-label={animated ? t("keys.stopAnimating", { name: label }) : t("keys.animate", { name: label })}
          title={animated ? t("keys.stopAnimating", { name: label }) : t("keys.animate", { name: label })}
          onClick={() => {
            if (animated) for (const p of props) s.clearKeyframes(clip.id, p);
            else for (const p of props) s.toggleKeyframe(clip.id, p);
          }}
          className={cn("grid h-5 w-5 place-items-center rounded-sm", animated ? "text-accent" : "text-muted hover:text-text")}
        >
          <IconStopwatch size={13} />
        </button>
        <span className="flex min-w-0 items-center gap-1">
          <span className="text-text-soft truncate text-[11.5px]">{label}</span>
          <OverrideMark clip={clip} paths={[...props, ...props.map((p) => `keyframes.${p}`)]} label={label} />
        </span>
        <span className="flex items-center gap-1">
          {fields.map((group) => (
            <NumberField
              key={group.join()}
              aria-label={fields.length > 1 ? `${label} ${group[0]!.endsWith("x") ? "X" : "Y"}` : label}
              value={effectiveValue(clip, group[0]!, local) * scale}
              onChange={(v) => {
                for (const p of group) s.setAnimatable(clip.id, p, v / scale);
              }}
              step={step}
              precision={precision}
              min={min}
              max={max}
              unit={unit}
              width={unit ? 62 : 56}
            />
          ))}
        </span>
        <span className={cn("flex items-center", !animated && "invisible")}>
          <button type="button" aria-label={t("keys.previous")} title={t("keys.previous")} disabled={before === undefined} onClick={() => before !== undefined && seek(before)} className="text-muted hover:text-text grid h-5 w-4 place-items-center disabled:opacity-30">
            <KitIcon.ChevronLeft size={11} />
          </button>
          <button
            type="button"
            aria-pressed={onKey}
            aria-label={onKey ? t("keys.remove") : t("keys.add")}
            title={onKey ? t("keys.remove") : t("keys.add")}
            onClick={() => {
              for (const p of props) s.toggleKeyframe(clip.id, p);
            }}
            className={cn("grid h-5 w-4 place-items-center", onKey ? "text-accent" : "text-muted hover:text-text")}
          >
            <IconDiamond size={10} fill={onKey ? "currentColor" : "none"} />
          </button>
          <button type="button" aria-label={t("keys.next")} title={t("keys.next")} disabled={after === undefined} onClick={() => after !== undefined && seek(after)} className="text-muted hover:text-text grid h-5 w-4 place-items-center disabled:opacity-30">
            <KitIcon.ChevronRight size={11} />
          </button>
        </span>
      </div>
      {animated && <KeyLane clip={clip} props={props} times={times} local={local} onSeek={seek} label={label} />}
    </div>
  );
}

/**
 * The clip's length as a thin lane: a diamond at each keyframe, the playhead as a line. Drag across the lane to pick the keys it crosses (Shift adds). Click a diamond to pick it and
 * go to it (Shift or Ctrl+click adds it to the picked keys); drag picked keys along the lane (they land on frames, and
 * on the playhead when near it); Delete removes them, Ctrl+C and Ctrl+V copy them to the playhead. The picked keys'
 * easing is in the context bar under them.
 */
function KeyLane({ clip, props, times, local, onSeek, label }: { clip: Clip; props: string[]; times: number[]; local: number; onSeek: (t: number) => void; label: string }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const fps = useEditor((s) => s.project.settings.fps);
  const picked = useEditor((s) => s.selectedKeyIds);
  const lane = React.useRef<HTMLDivElement>(null);
  const frac = (x: number) => `${(clamp(x / (clip.duration || 1), 0, 1) * 100).toFixed(3)}%`;
  /** The keys a diamond stands for: each property's key at that time. */
  const idsAt = (time: number) => props.flatMap((p) => getTrack(clip, p)?.keys.filter((k) => Math.abs(k.time - time) < 1e-6).map((k) => k.id) ?? []);
  const isPicked = (time: number) => {
    const ids = idsAt(time);
    return ids.length > 0 && ids.every((id) => picked.includes(id));
  };
  const down = (e: React.PointerEvent<HTMLButtonElement>, time: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const s = useEditor.getState();
    const ids = idsAt(time);
    const add = e.shiftKey || e.ctrlKey || e.metaKey;
    if (add) s.selectKeys(ids, "toggle");
    else if (!isPicked(time)) s.selectKeys(ids);
    const moving = add ? useEditor.getState().selectedKeyIds : isPicked(time) ? picked : ids;
    const base = structuredClone(clip.keyframes ?? []);
    const width = lane.current?.getBoundingClientRect().width || 1;
    const x0 = e.clientX;
    let moved = false;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) useEditor.getState().snapshotHistory();
      moved = true;
      // The grabbed key lands on a frame, or on the playhead when within five pixels of it.
      let to = time + (dx / width) * clip.duration;
      const head = clamp(useEditor.getState().currentTime - clip.start, 0, clip.duration);
      if (Math.abs(((to - head) / clip.duration) * width) < 5) to = head;
      else to = Math.round(to * fps) / fps;
      to = clamp(to, 0, clip.duration);
      useEditor.getState().liveMoveKeys(clip.id, base, moving, to - time);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (!moved && !add) onSeek(time);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  /** A drag on the empty lane picks the keys it crosses; Shift keeps the keys already picked. A click only clears them. */
  const [box, setBox] = React.useState<[number, number] | null>(null);
  const marquee = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const add = e.shiftKey;
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    const at = (x: number) => clamp(((x - rect.left) / (rect.width || 1)) * clip.duration, 0, clip.duration);
    const from = at(e.clientX);
    const x0 = e.clientX;
    if (!add) useEditor.getState().selectKeys([]);
    el.setPointerCapture(e.pointerId);
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (!dragging && Math.abs(ev.clientX - x0) < 3) return;
      dragging = true;
      setBox([from, at(ev.clientX)]);
      useEditor.getState().marqueeKeys(clip.id, props, from, at(ev.clientX), add);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setBox(null);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div
      ref={lane}
      className="border-line relative ml-[24px] mt-0.5 h-3.5 touch-none border-y"
      role="group"
      aria-label={t("keys.lane", { name: label })}
      data-key-lane={props.join(" ")}
      onPointerDown={marquee}
    >
      {box && <span data-key-marquee className="border-accent bg-accent/20 pointer-events-none absolute top-0 h-full border-x" style={{ left: frac(Math.min(box[0], box[1])), width: `${(Math.abs(box[1] - box[0]) / (clip.duration || 1)) * 100}%` }} aria-hidden />}
      <span className="bg-accent pointer-events-none absolute top-0 h-full w-px" style={{ left: frac(local) }} aria-hidden />
      {times.map((k) => {
        const on = isPicked(k);
        return (
          <button
            key={k}
            type="button"
            aria-label={t("keys.at", { time: k.toFixed(2) })}
            aria-pressed={on}
            title={t("keys.at", { time: k.toFixed(2) })}
            data-key-time={k.toFixed(3)}
            onPointerDown={(e) => down(e, k)}
            className={cn("absolute top-1/2 grid h-3.5 w-3 -translate-x-1/2 -translate-y-1/2 place-items-center", on ? "text-accent" : Math.abs(k - local) < 1e-3 ? "text-text" : "text-text-soft hover:text-text")}
            style={{ left: frac(k) }}
          >
            <IconDiamond size={on ? 10 : 9} fill="currentColor" />
          </button>
        );
      })}
    </div>
  );
}

// ── the clip ────────────────────────────────────────────────────────────────────────────────────────────────────────

function ClipControls({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const fps = useEditor((s) => s.project.settings.fps);
  const asset = useEditor((s) => (clip.assetId ? s.assets[clip.assetId] : undefined));
  const s = useEditor.getState();
  const visual = clip.kind !== "audio" && clip.kind !== "midi";
  const placed = visual && clip.kind !== "adjustment";
  const hasAudio = clip.kind === "audio" || (clip.kind === "video" && !!asset?.hasAudio);
  // One Scale row while width and height agree (and are keyed together); two rows once they differ.
  const keysOf = (p: string) => (getTrack(clip, p)?.keys ?? []).map((k) => `${k.time}:${k.value}`).join();
  const replace = useReplaceMedia(clip.id);
  const uniform = Math.abs(clip.transform.scaleX - clip.transform.scaleY) < 1e-6 && keysOf("transform.scaleX") === keysOf("transform.scaleY");
  return (
    <>
      <div className="border-line flex items-center gap-2 border-b px-[var(--rdock-inset,14px)] py-2" data-clip-header="">
        <input
          aria-label={t("clip.name")}
          value={clip.name}
          onChange={(e) => s.setClipProp(clip.id, { name: e.target.value })}
          className="text-text-strong hover:border-line focus:border-accent min-w-0 flex-1 truncate rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-[12px] font-medium outline-none"
        />
        {asset && (
          <>
            <button
              type="button"
              className="text-muted hover:text-text grid h-6 w-6 shrink-0 place-items-center rounded-sm"
              title={t("source.replace")}
              aria-label={t("source.replace")}
              data-replace-media=""
              onClick={replace.pick}
            >
              <IconReplace size={13} />
            </button>
            {replace.input}
          </>
        )}
        <span className="text-muted shrink-0 font-mono text-[10.5px] tabular-nums" title={t("clip.duration")}>
          {formatTimecode(clip.duration, fps)}
        </span>
      </div>

      {visual && <OverridesSection clip={clip} />}

      {placed && (
        <InspectorSection title={t("group.motion")} id="motion" onReset={() => s.setClipTransform(clip.id, { ...DEFAULT_TRANSFORM })}>
          <KeyRow clip={clip} props={["transform.x", "transform.y"]} label={t("motion.position")} step={1} />
          {uniform ? (
            <KeyRow clip={clip} props={["transform.scaleX", "transform.scaleY"]} drive="all" label={t("motion.scale")} scale={100} unit="%" step={1} {...shown("transform.scaleX", 100)} />
          ) : (
            <>
              <KeyRow clip={clip} props={["transform.scaleY"]} label={t("motion.scaleHeight")} scale={100} unit="%" step={1} {...shown("transform.scaleY", 100)} />
              <KeyRow clip={clip} props={["transform.scaleX"]} label={t("motion.scaleWidth")} scale={100} unit="%" step={1} {...shown("transform.scaleX", 100)} />
            </>
          )}
          <KeyRow clip={clip} props={["transform.rotation"]} label={t("motion.rotation")} unit="°" step={1} />
          <FieldRow label={t("motion.anchor")}>
            <NumberField aria-label={`${t("motion.anchor")} X`} value={clip.transform.anchorX * 100} unit="%" onChange={(v) => s.setClipTransform(clip.id, { anchorX: v / 100 })} width={62} />
            <NumberField aria-label={`${t("motion.anchor")} Y`} value={clip.transform.anchorY * 100} unit="%" onChange={(v) => s.setClipTransform(clip.id, { anchorY: v / 100 })} width={62} />
            <span className="w-[38px]" aria-hidden />
          </FieldRow>
          <FieldRow label={t("motion.fit")}>
            <SelectField
              label={t("motion.fit")}
              value={clip.fitMode ?? (clip.kind === "text" || clip.kind === "shape" ? "stretch" : "fit")}
              options={[
                { value: "fit", label: t("motion.fitLetterbox") },
                { value: "fill", label: t("motion.fitFill") },
                { value: "stretch", label: t("motion.fitStretch") },
              ]}
              onChange={(v) => s.editClip(clip.id, (c) => void (c.fitMode = v as "fit" | "fill" | "stretch"))}
            />
          </FieldRow>
        </InspectorSection>
      )}

      {placed && <CropSection clip={clip} />}

      {visual && (
        <InspectorSection title={t("group.opacity")} id="opacity" onReset={() => s.setAnimatable(clip.id, "opacity", 1)}>
          <KeyRow clip={clip} props={["opacity"]} label={t("opacity.opacity")} scale={100} unit="%" step={1} {...shown("opacity", 100)} />
          <FieldRow label={t("opacity.blend")}>
            <SelectField
              label={t("opacity.blend")}
              value={clip.blendMode ?? "normal"}
              options={BLEND_MODES.map((b) => ({ value: b.id, label: t(`transform.blendModes.${b.id.replace(/-(\w)/g, (_m, c: string) => c.toUpperCase())}`) }))}
              onChange={(v) => s.editClip(clip.id, (c) => void (c.blendMode = v as typeof clip.blendMode))}
            />
          </FieldRow>
        </InspectorSection>
      )}

      {(clip.kind === "video" || clip.kind === "audio") && (
        <InspectorSection title={t("group.speed")} id="speed" onReset={() => s.setClipProp(clip.id, { speed: 1 })} defaultOpen={false}>
          <FieldRow label={t("speed.speed")}>
            <NumberField aria-label={t("speed.speed")} value={clip.speed * 100} unit="%" {...shown("speed", 100)} step={5} onChange={(v) => s.setClipProp(clip.id, { speed: v / 100 })} width={62} />
          </FieldRow>
        </InspectorSection>
      )}

      {(clip.kind === "video" || clip.kind === "audio") && <TrimSection clip={clip} />}

      {clip.kind === "text" && clip.text && <TextSection clip={clip} />}
      {clip.kind === "shape" && clip.sticker && <ShapeSection clip={clip} />}

      {visual && clip.effects.map((fx, i) => (
        <div key={fx.id} data-effect-slot={i}>
          <EffectSection clip={clip} fx={fx} index={i} />
        </div>
      ))}

      {placed && <TransitionSection clip={clip} />}
      {placed && <IntroOutroSection clip={clip} />}

      {hasAudio && <AudioSection clip={clip} />}
      {clip.kind === "audio" && <VoiceSection clip={clip} />}
      {hasAudio && (
        <AudioEffectsRack effects={clip.audioEffects ?? []} scope="clip" edit={(recipe) => s.editClip(clip.id, (c) => void (c.audioEffects = recipe(c.audioEffects ?? [])))} />
      )}
      {clip.kind === "midi" && clip.midi && <MidiSection clip={clip} />}

      <CompositionArtboardSection clip={clip} />
      {clip.kind === "renderable" && <ArtboardInputsSection clip={clip} />}
      {clip.kind === "renderable" && <ArtboardCropSection clip={clip} />}
      <KeyframesSection clip={clip} />
      {asset && <SourceInfo asset={asset} />}
      <KeyContextBar clip={clip} />
    </>
  );
}

/**
 * Slip and ripple as numbers (the timeline's Y and B tools are the gestures): a typed amount applies once and the
 * field returns to zero, so the same field makes the next trim too. Slip moves what the clip shows; a ripple trim
 * moves an edge and pulls every later clip on the track with it.
 */
function TrimSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const s = useEditor.getState;
  const [slipBy, setSlipBy] = React.useState(0);
  const [rippleBy, setRippleBy] = React.useState(0);
  const [edge, setEdge] = React.useState<"start" | "end">("end");
  const applySlip = (v: number) => {
    setSlipBy(0);
    if (v) s().slipClip(clip.id, v);
  };
  const applyRipple = (v: number) => {
    setRippleBy(0);
    if (v) s().rippleTrimClip(clip.id, edge, v);
  };
  return (
    <InspectorSection title={t("group.trim")} id="trim" defaultOpen={false}>
      <FieldRow label={t("trim.slipBy")}>
        <NumberField
          aria-label={t("trim.slipBy")}
          value={slipBy}
          unit="s"
          step={0.1}
          precision={2}
          onChange={setSlipBy}
          onCommit={applySlip}
          width={62}
        />
      </FieldRow>
      <FieldRow label={t("trim.rippleBy")}>
        <span className="flex items-center gap-1">
          <SelectField
            label={t("trim.edge")}
            value={edge}
            options={[
              { value: "start", label: t("trim.start") },
              { value: "end", label: t("trim.end") },
            ]}
            onChange={(v) => setEdge(v as "start" | "end")}
          />
          <NumberField
            aria-label={t("trim.rippleBy")}
            value={rippleBy}
            unit="s"
            step={0.1}
            precision={2}
            onChange={setRippleBy}
            onCommit={applyRipple}
            width={58}
          />
        </span>
      </FieldRow>
    </InspectorSection>
  );
}

/** The bezier a key gets when Bezier is picked and it had none: CSS's `ease`. */
const BEZIER_DEFAULT: [number, number, number, number] = [0.25, 0.1, 0.25, 1];

/** The context bar under the picked keys: their easing, copy and delete (After Effects' keyframe assistant, short). */
function KeyContextBar({ clip }: { clip: Clip }): React.ReactElement | null {
  const t = useTranslations("editors.video.rightPanel");
  const picked = useEditor((s) => s.selectedKeyIds);
  const keys = (clip.keyframes ?? []).flatMap((tr) => tr.keys).filter((k) => picked.includes(k.id));
  const [rect, setRect] = React.useState<{ top: number; left: number; width: number; height: number } | null>(null);
  React.useLayoutEffect(() => {
    const el = document.querySelector<HTMLElement>("[data-key-lane] button[aria-pressed=true]");
    const r = el?.getBoundingClientRect();
    setRect(r ? { top: r.top, left: r.left, width: r.width, height: r.height } : null);
  }, [picked, clip]);
  if (!keys.length || !rect) return null;
  const s = useEditor.getState();
  const easings = [...new Set(keys.map((k) => k.easing))];
  const current = easings.length === 1 ? easings[0]! : null;
  const options = [...EASING_LIST.map((e) => e.id), ...(EASING_LIST.some((e) => e.id === "bezier") ? [] : ["bezier"])] as string[];
  const actions: SelectionPaletteAction[] = [
    {
      id: "easing",
      type: "dropdown",
      label: current ? t(`keyframes.easingNames.${current}`) : t("keyframes.mixed"),
      hint: t("keyframes.easing"),
      items: options.map((id) => ({
        value: id,
        label: t(`keyframes.easingNames.${id}`),
        checked: current === id,
        onSelect: () => s.setKeysEasing(id as never, id === "bezier" ? (((keys[0] as { bezier?: [number, number, number, number] }).bezier) ?? BEZIER_DEFAULT) : undefined),
      })),
    },
    { id: "copy", type: "icon", icon: "Copy", label: t("keys.copy"), onSelect: () => void s.copySelectedKeys() },
    { id: "delete", type: "icon", icon: "Trash", label: t("keys.delete"), destructive: true, onSelect: () => void s.deleteSelectedKeys() },
  ];
  return <SelectionPalette actions={actions} anchorRect={rect} editorId="video" selectionKind="keyframe" labelled side="below" onDismiss={() => s.selectKeys([])} />;
}

/** The clip's media (Premiere's Info panel): its file, frame, frame rate as the file declares it, and length. */
function SourceInfo({ asset }: { asset: import("../../types").MediaAsset }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const fps = useEditor((s) => s.project.settings.fps);
  const fact = (label: string, value: string, id: string) => (
    <FieldRow label={label}>
      <span className="text-text truncate font-mono text-[11px] tabular-nums" data-source-fact={id} title={value}>
        {value}
      </span>
    </FieldRow>
  );
  const rate = asset.fps ? t("source.fps", { fps: Number(asset.fps.toFixed(3)) }) : t("source.fpsUnknown");
  return (
    <InspectorSection title={t("group.source")} id="source" defaultOpen={false}>
      {fact(t("source.file"), asset.path ?? asset.name, "file")}
      {asset.kind !== "audio" && fact(t("source.frame"), `${asset.width} × ${asset.height}`, "frame")}
      {asset.kind === "video" && fact(t("source.frameRate"), rate, "fps")}
      {asset.kind !== "image" && fact(t("source.duration"), formatTimecode(asset.duration, asset.fps ?? fps), "duration")}
    </InspectorSection>
  );
}

function TextSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const s = useEditor.getState();
  const txt = clip.text!;
  const set = (patch: Partial<TextOptions>) => s.setClipText(clip.id, patch);
  return (
    <InspectorSection title={t("group.text")} id="text">
      <textarea
        aria-label={t("text.content")}
        rows={2}
        value={txt.text}
        onChange={(e) => set({ text: e.target.value })}
        className="border-line focus:border-accent text-text mb-1 w-full resize-y rounded-sm border bg-transparent px-1.5 py-1 text-[12px] outline-none"
      />
      <FieldRow label={t("text.fontSize")}>
        <NumberField aria-label={t("text.fontSize")} value={txt.fontSize} unit="px" {...shown("text.fontSize")} onChange={(v) => set({ fontSize: v })} width={62} />
      </FieldRow>
      <FieldRow label={t("text.color")}>
        <ColorField label={t("text.color")} value={txt.color} onChange={(v) => set({ color: v })} />
      </FieldRow>
      <FieldRow label={t("text.align")}>
        <SegmentedField
          label={t("text.align")}
          value={txt.align}
          options={[
            { value: "left", label: t("text.alignLeft") },
            { value: "center", label: t("text.alignCenter") },
            { value: "right", label: t("text.alignRight") },
          ]}
          onChange={(v) => set({ align: v })}
        />
      </FieldRow>
      <FieldRow label={t("text.style")}>
        <button type="button" aria-pressed={txt.bold} aria-label={t("text.bold")} title={t("text.bold")} onClick={() => set({ bold: !txt.bold })} className={cn("border-line grid h-6 w-6 place-items-center rounded-sm border text-[12px] font-extrabold", txt.bold ? "bg-accent-soft text-text-strong" : "text-text-soft")}>
          B
        </button>
        <button type="button" aria-pressed={txt.italic} aria-label={t("text.italic")} title={t("text.italic")} onClick={() => set({ italic: !txt.italic })} className={cn("border-line grid h-6 w-6 place-items-center rounded-sm border text-[12px] italic", txt.italic ? "bg-accent-soft text-text-strong" : "text-text-soft")}>
          I
        </button>
      </FieldRow>
      <FieldRow label={t("text.background")}>
        <SelectField
          label={t("text.background")}
          value={txt.background === "transparent" ? "transparent" : "solid"}
          options={[
            { value: "transparent", label: t("text.backgroundTransparent") },
            { value: "solid", label: t("text.backgroundSolid") },
          ]}
          onChange={(v) => set({ background: v === "transparent" ? "transparent" : "rgba(0,0,0,0.6)" })}
        />
      </FieldRow>
      <FieldRow label={t("text.outline")}>
        <NumberField aria-label={t("text.outline")} value={txt.strokeWidth} unit="px" {...shown("text.strokeWidth")} onChange={(v) => set({ strokeWidth: v })} width={62} />
      </FieldRow>
      <FieldRow label={t("text.typewriter")}>
        <NumberField aria-label={t("text.typewriter")} value={txt.typewriter ?? 0} unit="s" {...shown("text.typewriter")} max={Math.max(2, clip.duration)} step={0.1} onChange={(v) => set({ typewriter: v > 0 ? v : undefined })} width={62} />
      </FieldRow>
    </InspectorSection>
  );
}

function ShapeSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const s = useEditor.getState();
  const sk = clip.sticker!;
  const set = (patch: Partial<typeof sk>) => s.editClip(clip.id, (c) => void (c.sticker && Object.assign(c.sticker, patch)));
  return (
    <InspectorSection title={t("group.shape")} id="shape">
      {sk.kind === "emoji" ? (
        <FieldRow label={t("shape.emoji")}>
          <input aria-label={t("shape.emoji")} value={sk.content} onChange={(e) => set({ content: e.target.value })} className="border-line w-16 rounded-sm border bg-transparent px-1 text-center" />
        </FieldRow>
      ) : (
        <>
          <FieldRow label={t("shape.fill")}>
            <ColorField label={t("shape.fill")} value={sk.fill} onChange={(v) => set({ fill: v })} />
          </FieldRow>
          <FieldRow label={t("shape.stroke")}>
            <ColorField label={t("shape.stroke")} value={sk.stroke.startsWith("#") ? sk.stroke.slice(0, 7) : "#000000"} onChange={(v) => set({ stroke: v })} />
          </FieldRow>
          <FieldRow label={t("shape.strokeWidth")}>
            <NumberField aria-label={t("shape.strokeWidth")} value={sk.strokeWidth} unit="px" min={0} max={40} onChange={(v) => set({ strokeWidth: v })} width={62} />
          </FieldRow>
        </>
      )}
    </InspectorSection>
  );
}

/** One effect of the clip: its on/off at the right of the header, its parameters as animatable rows. */
/** Move the effect at `from` to `to` in the clip's stack (the order they render in, first to last). */
function moveEffect(clipId: string, from: number, to: number): void {
  if (from === to) return;
  useEditor.getState().editClip(clipId, (c) => {
    const [fx] = c.effects.splice(from, 1);
    if (fx) c.effects.splice(clamp(to, 0, c.effects.length), 0, fx);
  });
}

/**
 * The grip at the right of an effect's header: drag it up or down the stack (Premiere drags effects in Effect
 * controls), or Alt+↑ / Alt+↓ on it.
 */
function EffectGrip({ clip, index, name }: { clip: Clip; index: number; name: string }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const down = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const slots = () => [...document.querySelectorAll<HTMLElement>("[data-effect-slot]")];
    let to = index;
    const move = (ev: PointerEvent) => {
      const mids = slots().map((n) => {
        const r = n.getBoundingClientRect();
        return r.top + r.height / 2;
      });
      to = mids.filter((m, i) => i !== index && m < ev.clientY).length;
      for (const [i, n] of slots().entries()) n.dataset.dropBefore = String(i === (to >= index ? to + 1 : to));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      for (const n of slots()) delete n.dataset.dropBefore;
      moveEffect(clip.id, index, to);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <button
      type="button"
      aria-label={t("effects.reorder", { name })}
      title={t("effects.reorder", { name })}
      data-effect-grip={index}
      onPointerDown={down}
      onKeyDown={(e) => {
        if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
        e.preventDefault();
        e.stopPropagation();
        moveEffect(clip.id, index, index + (e.key === "ArrowUp" ? -1 : 1));
      }}
      className="text-muted hover:text-text grid h-6 w-5 cursor-grab touch-none place-items-center rounded-sm active:cursor-grabbing"
    >
      <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden>
        {[2, 6, 10].flatMap((y) => [<circle key={`a${y}`} cx="2" cy={y} r="1" />, <circle key={`b${y}`} cx="6" cy={y} r="1" />])}
      </svg>
    </button>
  );
}

function EffectSection({ clip, fx, index }: { clip: Clip; fx: EffectInstance; index: number }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const tLib = useTranslations("editors.video.library");
  const s = useEditor.getState();
  const def = EFFECTS[fx.type];
  const reset = () =>
    s.editClip(clip.id, (c) => {
      const e = c.effects.find((x) => x.id === fx.id);
      if (e) for (const p of def.params) e.params[p.key] = p.default;
      if (c.keyframes) c.keyframes = c.keyframes.filter((k) => !k.property.startsWith(`effect.${fx.id}.`));
    });
  return (
    <InspectorSection
      title={tLib(`effects.names.${fx.type}`)}
      id={`effect-${fx.id}`}
      enabled={fx.enabled}
      onEnabledChange={(on) => s.editClip(clip.id, (c) => void (c.effects.find((x) => x.id === fx.id)!.enabled = on))}
      onReset={reset}
      actions={
        <>
        {clip.effects.length > 1 && <EffectGrip clip={clip} index={index} name={tLib(`effects.names.${fx.type}`)} />}
        <button
          type="button"
          aria-label={t("effects.remove", { name: tLib(`effects.names.${fx.type}`) })}
          title={t("effects.remove", { name: tLib(`effects.names.${fx.type}`) })}
          onClick={() =>
            s.editClip(clip.id, (c) => {
              c.effects = c.effects.filter((x) => x.id !== fx.id);
              if (c.keyframes) c.keyframes = c.keyframes.filter((k) => !k.property.startsWith(`effect.${fx.id}.`));
            })
          }
          className="text-muted hover:text-text grid h-6 w-6 place-items-center rounded-sm"
        >
          <KitIcon.Trash size={12} />
        </button>
        </>
      }
    >
      {fx.type === "lut" && <LutPicker clip={clip} fx={fx} />}
      {def.params.map((p) => (
        <KeyRow key={p.key} clip={clip} props={[`effect.${fx.id}.${p.key}`]} label={p.label} step={p.step} min={p.min} max={p.max} />
      ))}
      {def.colors.map((col) => (
        <FieldRow key={col.key} label={col.label}>
          <ColorField
            label={col.label}
            value={fx.colors?.[col.key] ?? col.default}
            onChange={(v) => s.editClip(clip.id, (c) => {
              const e = c.effects.find((x) => x.id === fx.id);
              if (e) e.colors = { ...e.colors, [col.key]: v };
            })}
          />
        </FieldRow>
      ))}
    </InspectorSection>
  );
}

function TransitionSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const tLib = useTranslations("editors.video.library");
  const s = useEditor.getState();
  const tr = clip.transitionIn;
  const active = tr.kind !== "none" && tr.kind !== "cut";
  const params = (tr.params ?? {}) as { align?: string; color?: string; shape?: number };
  /** Set one of the transition's settings; its default is not written. */
  const setParam = (key: "align" | "color" | "shape", value: string | number, fallback: string | number) =>
    s.editClip(clip.id, (c) => {
      const next = { ...(c.transitionIn.params ?? {}) } as Record<string, string | number>;
      if (value === fallback) delete next[key];
      else next[key] = value;
      c.transitionIn = { ...c.transitionIn, ...(Object.keys(next).length ? { params: next } : { params: undefined }) };
    });
  return (
    <InspectorSection title={t("group.transition")} id="transition" defaultOpen={active}>
      <FieldRow label={t("transition.type")}>
        <SelectField
          label={t("transition.type")}
          value={tr.kind}
          options={TRANSITIONS.map((o) => ({ value: o.kind, label: tLib(`transitions.names.${o.kind}`) }))}
          onChange={(v) => s.editClip(clip.id, (c) => void (c.transitionIn = { kind: v as TransitionKind, duration: c.transitionIn.duration || 1, ...(c.transitionIn.params ? { params: c.transitionIn.params } : {}) }))}
        />
      </FieldRow>
      {active && (
        <>
          <FieldRow label={t("transition.duration")}>
            <NumberField aria-label={t("transition.duration")} value={tr.duration} unit="s" min={0.1} max={Math.max(0.3, clip.duration)} step={0.05} onChange={(v) => s.editClip(clip.id, (c) => void (c.transitionIn = { ...c.transitionIn, duration: v }))} width={62} />
          </FieldRow>
          <FieldRow label={t("transition.alignment")}>
            <SelectField
              label={t("transition.alignment")}
              value={params.align ?? "start"}
              options={[
                { value: "center", label: t("transition.alignCenter") },
                { value: "start", label: t("transition.alignStart") },
                { value: "end", label: t("transition.alignEnd") },
              ]}
              onChange={(v) => setParam("align", v, "start")}
            />
          </FieldRow>
          {tr.kind === "dipToColor" && (
            <FieldRow label={t("transition.color")}>
              <ColorField label={t("transition.color")} value={params.color ?? "#000000"} onChange={(v) => setParam("color", v, "#000000")} />
            </FieldRow>
          )}
          {tr.kind === "shapeWipe" && (
            <FieldRow label={t("transition.shape")}>
              <SelectField
                label={t("transition.shape")}
                value={String(params.shape ?? 0)}
                options={SHAPE_WIPE_SHAPES.map((_n, i) => ({ value: String(i), label: t(`transition.shapeNames.${i}`) }))}
                onChange={(v) => setParam("shape", Number(v), 0)}
              />
            </FieldRow>
          )}
        </>
      )}
    </InspectorSection>
  );
}

/** Crop (Premiere's): each edge as a percentage of the picture, hidden from the outside in. */
function CropSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const s = useEditor.getState();
  const crop = clip.crop ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const on = crop.top + crop.right + crop.bottom + crop.left > 0;
  const set = (edge: keyof typeof crop, pct: number) =>
    s.editClip(clip.id, (c) => {
      const next = { ...(c.crop ?? { top: 0, right: 0, bottom: 0, left: 0 }), [edge]: clamp(pct / 100, clipBounds(`crop.${edge}`).min ?? 0, clipBounds(`crop.${edge}`).max ?? 0.49) };
      c.crop = next.top + next.right + next.bottom + next.left > 0 ? next : undefined;
    });
  const row = (edge: keyof typeof crop, label: string) => (
    <FieldRow key={edge} label={label}>
      <NumberField aria-label={`${t("group.crop")} ${label}`} value={Math.round(crop[edge] * 1000) / 10} unit="%" {...shown(`crop.${edge}`, 100)} step={0.5} precision={1} onChange={(v) => set(edge, v)} width={62} />
    </FieldRow>
  );
  return (
    <InspectorSection title={t("group.crop")} id="crop" defaultOpen={on} onReset={on ? () => s.editClip(clip.id, (c) => void (c.crop = undefined)) : undefined}>
      {row("left", t("crop.left"))}
      {row("top", t("crop.top"))}
      {row("right", t("crop.right"))}
      {row("bottom", t("crop.bottom"))}
    </InspectorSection>
  );
}

function IntroOutroSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const s = useEditor.getState();
  const row = (edge: "in" | "out") => {
    const key = edge === "in" ? "animIn" : "animOut";
    const anim = clip[key];
    const label = edge === "in" ? t("animation.intro") : t("animation.outro");
    return (
      <React.Fragment key={edge}>
        <FieldRow label={label}>
          <SelectField
            label={label}
            value={anim?.preset ?? "none"}
            options={ANIM_PRESETS.map((a) => ({ value: a.id, label: t(`animation.presetNames.${a.id}`) }))}
            onChange={(v) => s.editClip(clip.id, (c) => void (c[key] = v === "none" ? undefined : { preset: v as AnimPreset, duration: c[key]?.duration ?? 1 }))}
          />
        </FieldRow>
        {anim && anim.preset !== "none" && (
          <FieldRow label={edge === "in" ? t("animation.introTime") : t("animation.outroTime")}>
            <NumberField aria-label={edge === "in" ? t("animation.introTime") : t("animation.outroTime")} value={anim.duration} unit="s" {...shown(`${key}.duration`)} max={Math.max(0.5, clip.duration)} step={0.05} onChange={(v) => s.editClip(clip.id, (c) => void (c[key] && (c[key] = { ...c[key]!, duration: v })))} width={62} />
          </FieldRow>
        )}
      </React.Fragment>
    );
  };
  const on = !!(clip.animIn || clip.animOut);
  return (
    <InspectorSection title={t("group.animation")} id="animation" defaultOpen={on}>
      {row("in")}
      {row("out")}
    </InspectorSection>
  );
}

function AudioSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const s = useEditor.getState();
  const fade = (dir: "in" | "out") => s.editClip(clip.id, (c) => fadeEnvelope(c, dir));
  return (
    <InspectorSection title={t("group.audio")} id="audio">
      <KeyRow clip={clip} props={["volume"]} label={t("audio.volume")} scale={100} unit="%" step={1} {...shown("volume", 100)} />
      <QuickActionsInline
        actions={[
          {
            id: "fade-in",
            label: t("audio.fadeIn"),
            icon: (
              <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round">
                <path d="M3 19 21 5v14Z" />
              </svg>
            ),
            run: () => fade("in"),
          },
          {
            id: "fade-out",
            label: t("audio.fadeOut"),
            icon: (
              <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round">
                <path d="M3 5v14h18Z" />
              </svg>
            ),
            run: () => fade("out"),
          },
        ]}
      />
    </InspectorSection>
  );
}

function MidiSection({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const s = useEditor.getState();
  const midi = clip.midi!;
  return (
    <InspectorSection title={t("group.midi")} id="midi">
      <FieldRow label={t("midi.instrument")}>
        <SelectField
          label={t("midi.instrument")}
          value={midi.instrument}
          options={INSTRUMENT_LIST.map((i) => ({ value: i.id, label: t(`midi.instrumentNames.${i.id}`) }))}
          onChange={(v) => s.editClip(clip.id, (c) => void (c.midi && (c.midi.instrument = v as typeof midi.instrument)))}
        />
      </FieldRow>
      <SliderRow label={t("midi.gain")} value={midi.gain * 100} min={0} max={150} unit="%" defaultValue={80} onChange={(v) => s.editClip(clip.id, (c) => void (c.midi && (c.midi.gain = v / 100)))} />
      <FieldRow label={t("midi.notes")}>
        <span className="text-text font-mono text-[11px] tabular-nums">{midi.notes.length}</span>
      </FieldRow>
    </InspectorSection>
  );
}

/** The clip's animated properties with their easing, and the graph editor (effectcraft's value graph). */
function KeyframesSection({ clip }: { clip: Clip }): React.ReactElement | null {
  const t = useTranslations("editors.video.rightPanel");
  const kfEasing = useEditor((s) => s.kfEasing);
  const s = useEditor.getState();
  const picked = useEditor((st) => st.selectedKeyIds);
  const animated = (clip.keyframes ?? []).filter((kf) => kf.keys.length > 0);
  if (!animated.length) return null;
  // The picked keys' curve, when they share one bezier (the graph editor shows it).
  const pickedKeys = animated.flatMap((kf) => kf.keys).filter((k) => picked.includes(k.id)) as { easing: string; bezier?: number[] }[];
  const curves = [...new Set(pickedKeys.map((k) => (k.easing === "bezier" ? JSON.stringify(k.bezier ?? BEZIER_DEFAULT) : "")))];
  const bezier = pickedKeys.length && curves.length === 1 && curves[0] ? (JSON.parse(curves[0]) as number[]) : null;
  const easing = EASING_LIST.map((e) => ({ value: e.id, label: t(`keyframes.easingNames.${e.id}`) }));
  const name = (p: string) => {
    switch (p) {
      case "transform.x":
        return t("motion.positionX");
      case "transform.y":
        return t("motion.positionY");
      case "transform.scaleX":
        return t("motion.scaleWidth");
      case "transform.scaleY":
        return t("motion.scaleHeight");
      case "transform.rotation":
        return t("motion.rotation");
      case "opacity":
        return t("opacity.opacity");
      case "volume":
        return t("audio.volume");
      default:
        return labelForProperty(clip, p);
    }
  };
  return (
    <InspectorSection title={t("group.keyframes")} id="keyframes">
      <FieldRow label={t("keyframes.newKeys")}>
        <SelectField label={t("keyframes.newKeys")} value={kfEasing} options={easing} onChange={(v) => s.setKfEasing(v as typeof kfEasing)} />
      </FieldRow>
      {animated.map((kf) => (
        <FieldRow key={kf.property} label={`${name(kf.property)} · ${kf.keys.length}`}>
          <SelectField label={name(kf.property)} value={kf.keys[0]?.easing ?? "linear"} options={easing} onChange={(v) => s.setKeyframeEasing(clip.id, kf.property, v as typeof kfEasing)} />
        </FieldRow>
      ))}
      {bezier && (
        <FieldRow label={t("keyframes.bezier")}>
          {bezier.map((v, i) => (
            <NumberField
              key={i}
              aria-label={`${t("keyframes.bezier")} ${["x1", "y1", "x2", "y2"][i]}`}
              value={v}
              step={0.01}
              precision={2}
              min={i % 2 === 0 ? 0 : -2}
              max={i % 2 === 0 ? 1 : 3}
              width={44}
              onChange={(n) => s.setKeysEasing("bezier" as never, bezier.map((x, j) => (j === i ? n : x)) as [number, number, number, number])}
            />
          ))}
        </FieldRow>
      )}
      <QuickActionsInline
        actions={[
          {
            id: "graph",
            label: t("keyframes.graph"),
            icon: (
              <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
                <path d="M3 20h18M3 4v16" />
                <path d="M5 17c4 0 5-11 9-11s4 6 7 6" />
              </svg>
            ),
            run: () => s.focusClip(clip.id, "curves"),
          },
        ]}
      />
    </InspectorSection>
  );
}

/** The section's actions, as icon buttons at its end (docs/regions.md § property rows). */
function QuickActionsInline({ actions }: { actions: { id: string; label: string; icon: React.ReactNode; run: () => void }[] }): React.ReactElement {
  return (
    <div className="flex justify-end gap-0.5 pt-1.5">
      {actions.map((a) => (
        <IconAction key={a.id} label={a.label} onClick={a.run} data-action={a.id}>
          {a.icon}
        </IconAction>
      ))}
    </div>
  );
}

// ── the sequence (nothing selected) ─────────────────────────────────────────────────────────────────────────────────

function SequenceControls(): React.ReactElement {
  const t = useTranslations("editors.video.rightPanel");
  const settings = useEditor((s) => s.project.settings);
  const markers = useEditor((s) => s.project.markers) ?? EMPTY_MARKERS;
  const graph = useEditor((s) => s.graph);
  const s = useEditor.getState();
  const presets: [string, number, number][] = [
    [t("project.presetNames.hd1080"), 1920, 1080],
    [t("project.presetNames.hd720"), 1280, 720],
    [t("project.presetNames.uhd4k"), 3840, 2160],
    [t("project.presetNames.vertical"), 1080, 1920],
    [t("project.presetNames.square"), 1080, 1080],
  ];
  const size = `${settings.width}x${settings.height}`;
  const options = presets.map(([name, w, h]) => ({ value: `${w}x${h}`, label: name }));
  if (!options.some((o) => o.value === size)) options.push({ value: size, label: t("project.custom") });
  const params = numericGraphInputs(graph);
  return (
    <>
      <InspectorSection title={t("group.settings")} id="sequence">
        <FieldRow label={t("project.frameSize")}>
          <SelectField
            label={t("project.frameSize")}
            value={size}
            options={options}
            onChange={(v) => {
              const [w, h] = v.split("x").map(Number);
              s.setProjectSettings({ width: w!, height: h! });
            }}
          />
        </FieldRow>
        <FieldRow label={t("project.size")}>
          <NumberField aria-label={t("project.width")} value={settings.width} min={2} max={8192} onChange={(v) => s.setProjectSettings({ width: v })} width={58} />
          <span className="text-muted text-[11px]">×</span>
          <NumberField aria-label={t("project.height")} value={settings.height} min={2} max={8192} onChange={(v) => s.setProjectSettings({ height: v })} width={58} />
        </FieldRow>
        <FieldRow label={t("project.frameRate")}>
          <SelectField
            label={t("project.frameRate")}
            value={String(settings.fps)}
            options={[24, 25, 30, 50, 60].map((f) => ({ value: String(f), label: t("project.fpsOption", { count: f }) }))}
            onChange={(v) => s.setProjectSettings({ fps: Number(v) })}
          />
        </FieldRow>
        <FieldRow label={t("project.background")}>
          <ColorField label={t("project.background")} value={settings.background} onChange={(v) => s.setProjectSettings({ background: v })} />
        </FieldRow>
      </InspectorSection>
      <InspectorSection title={t("group.markers")} id="markers" defaultOpen={markers.length > 0}>
        {markers.length === 0 && <InspectorEmpty className="py-1">{t("markers.empty")}</InspectorEmpty>}
        {markers.map((m) => (
          <div key={m.id} className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-1.5 py-0.5">
            <ColorSwatch value={m.color} label={t("markers.color", { name: m.name })} onChange={(c) => s.updateMarker(m.id, { color: c })} />
            <input aria-label={t("markers.name")} value={m.name} onChange={(e) => s.updateMarker(m.id, { name: e.target.value })} className="hover:border-line focus:border-accent text-text min-w-0 rounded-sm border border-transparent bg-transparent px-1 text-[11.5px] outline-none" />
            <button type="button" title={t("markers.jump")} onClick={() => (s.setPlaying(false), s.setCurrentTime(m.time))} className="text-text-soft hover:text-text font-mono text-[10.5px] tabular-nums">
              {formatTimecode(m.time, settings.fps)}
            </button>
            <button type="button" aria-label={t("markers.remove", { name: m.name })} title={t("markers.remove", { name: m.name })} onClick={() => s.removeMarker(m.id)} className="text-muted hover:text-text grid h-5 w-5 place-items-center">
              <KitIcon.Trash size={11} />
            </button>
          </div>
        ))}
      </InspectorSection>
      {params.length > 0 && (
        <InspectorSection title={t("group.parameters")} id="parameters">
          <ParametersPanel params={params} title="" onChange={(name: string, value: number) => s.setParameter(name, value)} />
        </InspectorSection>
      )}
    </>
  );
}

function ColorSwatch({ value, label, onChange }: { value: string; label: string; onChange: (c: string) => void }): React.ReactElement {
  return (
    <label className="border-line relative block h-3.5 w-3.5 cursor-pointer rounded-[1px] border" style={{ background: value }} title={label}>
      <input type="color" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="sr-only" />
    </label>
  );
}

/** A fade at one end of the clip, as a volume keyframe envelope (what the engine reads). */
function fadeEnvelope(c: Clip, dir: "in" | "out"): void {
  const peak = c.volume || 1;
  const d = Math.min(1, c.duration / 2);
  if (dir === "in") {
    upsertKeyframe(c, "volume", 0, 0, "linear");
    upsertKeyframe(c, "volume", d, peak, "linear");
  } else {
    upsertKeyframe(c, "volume", Math.max(0, c.duration - d), peak, "linear");
    upsertKeyframe(c, "volume", c.duration, 0, "linear");
  }
}
