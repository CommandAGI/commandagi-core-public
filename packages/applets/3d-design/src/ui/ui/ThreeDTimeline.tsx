"use client";

// ThreeDTimeline — binds the SHARED `_shared/Timeline` to the 3D document's pervasive animation. Available
// across ALL 3D modes (object/sketch/assembly/sculpt/material) when the "Animate" toggle is on; it
// mounts in the FocusFrame bottom pane. It:
//   - maps `doc.animation` tracks → Timeline tracks (a header row per target + a row per channel),
//   - scrubs the playhead → `previewAnimAt(t)` (ephemeral rebuild at time t),
//   - plays/loops via rAF,
//   - lets the user keyframe the SELECTED body's transform or a chosen parameter at the playhead,
//   - persists all keyframe edits in `doc.animation` (history-tracked).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Diamond } from "lucide-react";
import { DropMenu, type DropMenuItem } from "@commandagi/ui";
import {
  Timeline,
  advance,
  clampTime,
  rangeOf,
  secondsFormat,
  track,
  type TimelineTrack,
} from "@commandagi/appkit-ui";
import { useTranslations } from "../../messages";
import { useDocumentStore } from "../store/context";
import {
  BODY_CHANNELS,
  BONE_CHANNELS,
  addKey,
  deleteKey,
  ensureTrack,
  moveKey,
  newAnimation,
  removeTrack,
  sameTarget,
  type AnimTrackTarget,
  type ChannelId,
} from "@commandagi/3d-core/animation";
import { effectiveBodyMeta } from "../model/body-meta";

export function ThreeDTimeline() {
  const useStore = useDocumentStore();
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const selectedBody = useStore((s) => s.selectedBody);
  const setAnimationDoc = useStore((s) => s.setAnimationDoc);
  const previewAnimAt = useStore((s) => s.previewAnimAt);
  const clearAnimPreview = useStore((s) => s.clearAnimPreview);
  const setAnimPlaying = useStore((s) => s.setAnimPlaying);
  // A refused preview is said HERE, at the controls that asked for it — never over the editor.
  const refusal = useStore((s) => s.animPreviewRefusal);
  const t = useTranslations("editors.3d-design.threeDTimeline");

  // One event per refusal (the store makes a fresh object for each).
  useEffect(() => {
    if (refusal) track("3d_anim_preview_refused", { time: refusal.time });
  }, [refusal]);

  const anim = doc.animation ?? newAnimation();
  const [time, setTime] = useState(0);
  const [pps, setPps] = useState(60);
  const playing = useStore((s) => s.animPlaying);
  const setPlaying = setAnimPlaying;
  const [looping, setLooping] = useState(true);

  // 3D animation is authored in SECONDS — the axis the shared bar formats, steps and rules by. (The
  // DAW's beats and the NLE's timecode are different `TimeFormat`s over the same shared machinery.)
  const format = useMemo(() => secondsFormat(), []);
  const range = useMemo(() => rangeOf(anim.duration), [anim.duration]);

  const bodies = rebuildResult?.bodies ?? [];
  const resolvedBodyMeta = effectiveBodyMeta(doc, rebuildResult);
  const bodyName = (id: string) =>
    resolvedBodyMeta[id]?.name ??
    t("defaultBodyName", { number: bodies.findIndex((b) => b.id === id) + 1 });

  // Always render through the sampled doc while the timeline is mounted.
  const seek = useCallback(
    (sec: number) => {
      const clamped = clampTime(sec, range);
      setTime(clamped);
      if (!previewAnimAt(clamped)) setPlaying(false);
    },
    [range, previewAnimAt],
  );

  // Mount → start previewing at current time; unmount → restore authored doc.
  useEffect(() => {
    previewAnimAt(time);
    return () => clearAnimPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Share playback state with the viewport so an invalid placement can stop the clock too.
  // Always clear on unmount so a closed timeline never looks "playing".
  useEffect(() => () => setAnimPlaying(false), [setAnimPlaying]);

  // Playback loop.
  const rafRef = useRef<number | null>(null);
  const lastRef = useRef<number>(0);
  useEffect(() => {
    if (!playing) {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    lastRef.current = performance.now();
    const tick = () => {
      const now = performance.now();
      const dt = (now - lastRef.current) / 1000;
      lastRef.current = now;
      setTime((prev) => {
        // The shared advance: loops by the REMAINDER (so a dropped frame keeps its phase) and reports
        // `ended` when a non-looping run reaches the end, instead of every editor re-deriving a modulo.
        const { time: next, ended } = advance(prev, dt, { range, looping });
        if (ended) setPlaying(false);
        if (!previewAnimAt(next)) setPlaying(false);
        return next;
      });
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, [playing, looping, range, previewAnimAt]);

  // ── Timeline tracks: one header per animated target, then a row per channel. ──────
  const tracks = useMemo<TimelineTrack[]>(() => {
    const out: TimelineTrack[] = [];
    for (const trk of anim.tracks) {
      out.push({ id: `h_${trk.id}`, kind: "header", label: trk.label });
      const chans =
        trk.target.kind === "parameter"
          ? (["value"] as ChannelId[])
          : trk.target.kind === "bone"
            ? BONE_CHANNELS
            : BODY_CHANNELS;
      for (const cid of chans) {
        const ch = trk.channels.find((c) => c.id === cid);
        out.push({
          id: `${trk.id}::${cid}`,
          kind: "track",
          depth: 1,
          label: t(`channels.${cid}`),
          muted: !ch || ch.keys.length === 0,
          keys: (ch?.keys ?? []).map((k) => ({ id: k.id, time: k.time, value: k.value })),
        });
      }
    }
    return out;
  }, [anim.tracks, t]);

  const parseRow = (rowId: string): { trackId: string; channelId: ChannelId } | null => {
    const idx = rowId.indexOf("::");
    if (idx < 0) return null;
    return { trackId: rowId.slice(0, idx), channelId: rowId.slice(idx + 2) as ChannelId };
  };

  // Sample the CURRENT live value of a channel's target at the playhead, so a new key captures the pose.
  const liveValue = (target: AnimTrackTarget, cid: ChannelId): number => {
    if (target.kind === "parameter") return doc.parameters?.[target.name]?.value ?? 0;
    if (target.kind === "bone") {
      // Author bone channels from the current MANUAL pose (set by the pose gizmo), else 0.
      const bp = useStore.getState().bonePose[target.boneId];
      if (!bp) return 0;
      if (cid === "px") return bp.pos?.[0] ?? 0;
      if (cid === "py") return bp.pos?.[1] ?? 0;
      if (cid === "pz") return bp.pos?.[2] ?? 0;
      if (cid === "rx") return bp.rot?.[0] ?? 0;
      if (cid === "ry") return bp.rot?.[1] ?? 0;
      if (cid === "rz") return bp.rot?.[2] ?? 0;
      return 0;
    }
    const tr = doc.bodyMeta?.[target.bodyId]?.transform;
    if (!tr) return cid === "scale" ? 1 : 0;
    if (cid === "px") return tr.position[0];
    if (cid === "py") return tr.position[1];
    if (cid === "pz") return tr.position[2];
    if (cid === "scale") return tr.scale;
    return 0; // rotation channels author from 0° by default
  };

  const onAddKey = (rowId: string, atTime: number) => {
    const row = parseRow(rowId);
    if (!row) return;
    const track = anim.tracks.find((tr) => tr.id === row.trackId);
    if (!track) return;
    const v = liveValue(track.target, row.channelId);
    setAnimationDoc((a) => addKey(a, row.trackId, row.channelId, atTime, v), `animkey:${rowId}`);
  };
  const onMoveKey = (rowId: string, keyId: string, atTime: number) => {
    const row = parseRow(rowId);
    if (!row) return;
    setAnimationDoc(
      (a) => moveKey(a, row.trackId, row.channelId, keyId, { time: atTime }),
      `animmove:${keyId}`,
    );
  };
  const onDeleteKey = (rowId: string, keyId: string) => {
    const row = parseRow(rowId);
    if (!row) return;
    setAnimationDoc((a) => deleteKey(a, row.trackId, row.channelId, keyId));
  };

  // "Add track" + "Key the selected body now" controls.
  const addTrackFor = (target: AnimTrackTarget, label: string) =>
    setAnimationDoc((a) => ensureTrack(a, target, label).anim);

  const keySelectedBodyNow = () => {
    if (!selectedBody) return;
    const target: AnimTrackTarget = { kind: "body", bodyId: selectedBody };
    setAnimationDoc((a) => {
      const { anim: a2, trackId } = ensureTrack(a, target, bodyName(selectedBody));
      const tr = doc.bodyMeta?.[selectedBody]?.transform;
      let next = a2;
      const set = (cid: ChannelId, v: number) => (next = addKey(next, trackId, cid, time, v));
      set("px", tr?.position[0] ?? 0);
      set("py", tr?.position[1] ?? 0);
      set("pz", tr?.position[2] ?? 0);
      set("scale", tr?.scale ?? 1);
      return next;
    }, `keybody:${selectedBody}`);
  };

  const addMenu: DropMenuItem[] = useMemo(() => {
    const items: DropMenuItem[] = [];
    const bodyItems: DropMenuItem[] = bodies
      .filter(
        (b) => !anim.tracks.some((trk) => sameTarget(trk.target, { kind: "body", bodyId: b.id })),
      )
      .map((b) => ({
        label: bodyName(b.id),
        onSelect: () => addTrackFor({ kind: "body", bodyId: b.id }, bodyName(b.id)),
      }));
    items.push({
      label: t("bodyTransform"),
      children: bodyItems.length ? bodyItems : [{ label: t("allBodiesAdded"), disabled: true }],
    });
    const paramNames = Object.keys(doc.parameters ?? {});
    const paramItems: DropMenuItem[] = paramNames
      .filter(
        (n) => !anim.tracks.some((trk) => sameTarget(trk.target, { kind: "parameter", name: n })),
      )
      .map((n) => ({ label: n, onSelect: () => addTrackFor({ kind: "parameter", name: n }, n) }));
    items.push({
      label: t("parameter"),
      children: paramItems.length
        ? paramItems
        : [
            {
              label: paramNames.length ? t("allParametersAdded") : t("noParameters"),
              disabled: true,
            },
          ],
    });
    // Bone tracks — one submenu per armature, listing its un-tracked bones.
    // A person's rig (../model/personRig) takes bone tracks as any armature does.
    const armatures = [...(doc.armatures ?? []), ...useStore.getState().personRigs.map((r) => r.armature)];
    if (armatures.length) {
      const armItems: DropMenuItem[] = armatures.map((arm) => {
        const boneItems: DropMenuItem[] = arm.bones
          .filter(
            (b) =>
              !anim.tracks.some((trk) =>
                sameTarget(trk.target, { kind: "bone", armatureId: arm.id, boneId: b.id }),
              ),
          )
          .map((b) => ({
            label: b.name,
            onSelect: () =>
              addTrackFor(
                { kind: "bone", armatureId: arm.id, boneId: b.id },
                `${arm.name}·${b.name}`,
              ),
          }));
        return {
          label: arm.name,
          children: boneItems.length ? boneItems : [{ label: t("allBonesAdded"), disabled: true }],
        };
      });
      items.push({ label: t("bone"), children: armItems });
    }
    return items;
  }, [bodies, doc.parameters, doc.armatures, anim.tracks, t]);

  const removeRowTrack = useCallback(
    (rowId: string) => {
      // Allow removing a whole target by clicking its header? Headers aren't interactive in Timeline;
      // expose track removal through the add-menu instead.
      const row = parseRow(rowId);
      if (!row) return;
      setAnimationDoc((a) => removeTrack(a, row.trackId));
    },
    [setAnimationDoc],
  );
  void removeRowTrack;

  const refusalDetail = refusal ? t("previewRefusedDetail", { reason: refusal.message }) : "";
  const toolbarExtra = (
    <div className="flex min-w-0 items-center gap-1" role="toolbar" aria-label={t("track")}>
      {refusal && (
        <span
          role="alert"
          aria-live="polite"
          title={refusalDetail}
          className="text-bad flex min-w-0 max-w-[22rem] items-center gap-1 px-1 text-[11px]"
        >
          <AlertTriangle size={13} aria-hidden="true" className="shrink-0" />
          <span className="shrink-0 font-medium">
            {t("previewRefused", { time: refusal.time.toFixed(2) })}
          </span>
          <span className="truncate">{refusal.message}</span>
          <span className="sr-only">{refusalDetail}</span>
        </span>
      )}
      <button
        type="button"
        className="rounded-pill text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center disabled:opacity-40"
        onClick={keySelectedBodyNow}
        disabled={!selectedBody}
        aria-label={t("keyBody")}
        title={`${t("keyBody")}\n${selectedBody ? t("keyBodyTooltip") : t("selectBodyFirst")}`}
      >
        <Diamond size={14} />
      </button>
      <DropMenu emptySubmenuLabel={t("emptySubmenu")} items={addMenu} label={t("track")} />
    </div>
  );

  return (
    <Timeline
      duration={anim.duration}
      time={time}
      tracks={tracks}
      format={format}
      surface="3d"
      pixelsPerSecond={pps}
      playing={playing}
      looping={looping}
      onSeek={seek}
      onZoom={setPps}
      onAddKey={onAddKey}
      onMoveKey={onMoveKey}
      onDeleteKey={onDeleteKey}
      onTogglePlay={() => setPlaying(!playing)}
      onToggleLoop={() => setLooping((v) => !v)}
      onStop={() => {
        setPlaying(false);
        seek(0);
      }}
      toolbarExtra={toolbarExtra}
    />
  );
}
