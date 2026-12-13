// Pervasive 3D animation — pure, additive, kernel-free.
//
// Animation is NOT a mode (see docs/architecture/platform/EDITORS.md): it's optional document data, available across ALL 3D
// modes, that keyframes a document over time. A `ThreeDAnimation` is a set of TRACKS; each track targets
// either a BODY's placement transform (position / rotation-euler / uniform-scale channels) or a named
// numeric PARAMETER (`doc.parameters[name].value`). Each channel carries time-keyed keyframes; sampling
// at time `t` interpolates them and returns a NEW document with those targets evaluated — the editor
// then rebuilds/re-renders the sampled doc. No DOM, no three, no kernel: usable server-side (agent
// tools) and in the browser editor alike.
//
// Design notes:
// - Additive: `ThreeDDocument.animation?` is optional; every document loads + behaves unchanged without it.
// - Body transform channels compose onto a NEUTRAL base (identity unless the body already had a static
//   `bodyMeta.transform` placement, which is taken as the rest pose). Rotation is authored as XYZ Euler
//   degrees (intuitive in a timeline) and baked to the body's transform quaternion on sample.
// - Parameter channels write straight into `doc.parameters[name].value`.

import type { BodyTransform } from "./materials";
import type { ThreeDDocument } from "./types";
import type { ArmaturePose } from "./rig";
import { newId, type Id } from "./ids";

// ============================================================================
// Types
// ============================================================================

/** A single time-keyed value on a channel. `time` is in seconds. */
export interface Keyframe {
  id: Id;
  /** Seconds from the start of the timeline. */
  time: number;
  /** Scalar value at this time (a channel is always one scalar). */
  value: number;
  /** Interpolation INTO this key from the previous key. */
  ease?: "linear" | "step" | "smooth";
}

/** Per-track channel ids. Body tracks use the transform channels; parameter tracks use only `value`. */
export type ChannelId = "px" | "py" | "pz" | "rx" | "ry" | "rz" | "scale" | "value";

export const BODY_CHANNELS: ChannelId[] = ["px", "py", "pz", "rx", "ry", "rz", "scale"];

/** Bone tracks author a per-bone LOCAL pose delta: translation + Euler rotation (no scale). */
export const BONE_CHANNELS: ChannelId[] = ["px", "py", "pz", "rx", "ry", "rz"];

/** One animated channel = a sorted list of keyframes. */
export interface Channel {
  id: ChannelId;
  keys: Keyframe[];
}

export type AnimTrackTarget =
  /** Animate a rebuilt body's placement transform (by body id). */
  | { kind: "body"; bodyId: string }
  /** Animate a named document parameter's numeric value. */
  | { kind: "parameter"; name: string }
  /** Animate an armature BONE's local pose (rotation/translation about its head). Consumed by the
   *  viewport's skinning step (NOT by the kernel rebuild — bones deform the mesh per-frame). */
  | { kind: "bone"; armatureId: string; boneId: string };

/** A track binds a target to one-or-more channels of keyframes. */
export interface AnimTrack {
  id: Id;
  /** Human label shown in the timeline (e.g. a body name or the parameter name). */
  label: string;
  target: AnimTrackTarget;
  channels: Channel[];
}

/** Document-level animation data (optional, additive). */
export interface ThreeDAnimation {
  /** Total timeline length in seconds. */
  duration: number;
  /** Playback rate multiplier (1 = realtime). */
  fps?: number;
  tracks: AnimTrack[];
}

// ============================================================================
// Construction
// ============================================================================

export function newAnimation(duration = 5): ThreeDAnimation {
  return { duration, fps: 30, tracks: [] };
}

/** Whether a document carries any animation (with at least one keyed channel). */
export function hasAnimation(doc: ThreeDDocument): boolean {
  const a = doc.animation;
  if (!a || !a.tracks.length) return false;
  return a.tracks.some((t) => t.channels.some((c) => c.keys.length > 0));
}

function emptyChannels(target: AnimTrackTarget): Channel[] {
  if (target.kind === "parameter") return [{ id: "value", keys: [] }];
  if (target.kind === "bone") return BONE_CHANNELS.map((id) => ({ id, keys: [] }));
  return BODY_CHANNELS.map((id) => ({ id, keys: [] }));
}

/** Get (or lazily create) the track for a target. Returns a new animation + the track id. */
export function ensureTrack(
  anim: ThreeDAnimation,
  target: AnimTrackTarget,
  label: string,
): { anim: ThreeDAnimation; trackId: Id } {
  const existing = anim.tracks.find((t) => sameTarget(t.target, target));
  if (existing) return { anim, trackId: existing.id };
  const track: AnimTrack = { id: newId("track"), label, target, channels: emptyChannels(target) };
  return { anim: { ...anim, tracks: [...anim.tracks, track] }, trackId: track.id };
}

export function sameTarget(a: AnimTrackTarget, b: AnimTrackTarget): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "body" && b.kind === "body") return a.bodyId === b.bodyId;
  if (a.kind === "parameter" && b.kind === "parameter") return a.name === b.name;
  // Bone targets identify by armature + bone; without this, ensureTrack would spawn a duplicate track
  // for every keyframe on an already-tracked bone (the pose sampler would then read a stale/empty one).
  if (a.kind === "bone" && b.kind === "bone")
    return a.armatureId === b.armatureId && a.boneId === b.boneId;
  return false;
}

// ============================================================================
// Keyframe editing (pure)
// ============================================================================

function sortKeys(keys: Keyframe[]): Keyframe[] {
  return [...keys].sort((a, b) => a.time - b.time);
}

function withChannel(
  track: AnimTrack,
  channelId: ChannelId,
  fn: (keys: Keyframe[]) => Keyframe[],
): AnimTrack {
  let found = false;
  const channels = track.channels.map((c) => {
    if (c.id !== channelId) return c;
    found = true;
    return { ...c, keys: sortKeys(fn(c.keys)) };
  });
  if (!found) channels.push({ id: channelId, keys: sortKeys(fn([])) });
  return { ...track, channels };
}

function mapTrack(
  anim: ThreeDAnimation,
  trackId: Id,
  fn: (t: AnimTrack) => AnimTrack,
): ThreeDAnimation {
  return { ...anim, tracks: anim.tracks.map((t) => (t.id === trackId ? fn(t) : t)) };
}

/** Add (or replace at the same time) a keyframe on a channel. */
export function addKey(
  anim: ThreeDAnimation,
  trackId: Id,
  channelId: ChannelId,
  time: number,
  value: number,
  ease: Keyframe["ease"] = "smooth",
): ThreeDAnimation {
  return mapTrack(anim, trackId, (t) =>
    withChannel(t, channelId, (keys) => {
      const others = keys.filter((k) => Math.abs(k.time - time) > 1e-6);
      return [...others, { id: newId("key"), time, value, ease }];
    }),
  );
}

/** Move a keyframe (new time and/or value). */
export function moveKey(
  anim: ThreeDAnimation,
  trackId: Id,
  channelId: ChannelId,
  keyId: Id,
  patch: { time?: number; value?: number; ease?: Keyframe["ease"] },
): ThreeDAnimation {
  return mapTrack(anim, trackId, (t) =>
    withChannel(t, channelId, (keys) => keys.map((k) => (k.id === keyId ? { ...k, ...patch } : k))),
  );
}

/** Delete a keyframe. */
export function deleteKey(
  anim: ThreeDAnimation,
  trackId: Id,
  channelId: ChannelId,
  keyId: Id,
): ThreeDAnimation {
  return mapTrack(anim, trackId, (t) =>
    withChannel(t, channelId, (keys) => keys.filter((k) => k.id !== keyId)),
  );
}

/** Remove an entire track. */
export function removeTrack(anim: ThreeDAnimation, trackId: Id): ThreeDAnimation {
  return { ...anim, tracks: anim.tracks.filter((t) => t.id !== trackId) };
}

// ============================================================================
// Sampling / interpolation (pure)
// ============================================================================

function smoothstep(u: number): number {
  return u * u * (3 - 2 * u);
}

/** Sample one channel at time `t`. Returns null if the channel has no keys. */
export function sampleChannel(channel: Channel, t: number): number | null {
  const keys = channel.keys;
  if (keys.length === 0) return null;
  // Keys are kept sorted by editing helpers, but be defensive.
  const ks = keys[0]!.time <= keys[keys.length - 1]!.time ? keys : sortKeys(keys);
  if (t <= ks[0]!.time) return ks[0]!.value;
  if (t >= ks[ks.length - 1]!.time) return ks[ks.length - 1]!.value;
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i]!;
    const b = ks[i + 1]!;
    if (t >= a.time && t <= b.time) {
      const span = b.time - a.time;
      const u = span <= 1e-9 ? 0 : (t - a.time) / span;
      const ease = b.ease ?? "smooth";
      if (ease === "step") return a.value;
      const w = ease === "smooth" ? smoothstep(u) : u;
      return a.value + (b.value - a.value) * w;
    }
  }
  return ks[ks.length - 1]!.value;
}

function channelValue(track: AnimTrack, id: ChannelId, t: number, fallback: number): number {
  const ch = track.channels.find((c) => c.id === id);
  if (!ch) return fallback;
  const v = sampleChannel(ch, t);
  return v == null ? fallback : v;
}

const DEG2RAD = Math.PI / 180;

/** Euler XYZ (radians) → quaternion [x,y,z,w]. */
function eulerToQuat(rx: number, ry: number, rz: number): [number, number, number, number] {
  const cx = Math.cos(rx / 2);
  const sx = Math.sin(rx / 2);
  const cy = Math.cos(ry / 2);
  const sy = Math.sin(ry / 2);
  const cz = Math.cos(rz / 2);
  const sz = Math.sin(rz / 2);
  // XYZ intrinsic order.
  const x = sx * cy * cz + cx * sy * sz;
  const y = cx * sy * cz - sx * cy * sz;
  const z = cx * cy * sz + sx * sy * cz;
  const w = cx * cy * cz - sx * sy * sz;
  return [x, y, z, w];
}

/**
 * Evaluate the document at time `t` (seconds): returns a NEW document with every animated body
 * transform + parameter sampled. Bodies keep their rest pose (`bodyMeta.transform`) as a base for any
 * channel that has no keys. Untouched docs (no animation) are returned as-is.
 */
export function sampleDocumentAt(doc: ThreeDDocument, t: number): ThreeDDocument {
  const anim = doc.animation;
  if (!anim || !anim.tracks.length) return doc;

  let bodyMeta = doc.bodyMeta;
  let parameters = doc.parameters;
  let touchedBody = false;
  let touchedParam = false;

  for (const track of anim.tracks) {
    const keyed = track.channels.some((c) => c.keys.length > 0);
    if (!keyed) continue;

    if (track.target.kind === "body") {
      const bodyId = track.target.bodyId;
      const base = doc.bodyMeta?.[bodyId]?.transform;
      const basePos = base?.position ?? [0, 0, 0];
      const baseQuat = base?.quaternion ?? [0, 0, 0, 1];
      const baseScale = base?.scale ?? 1;
      const basePivot = base?.pivot ?? [0, 0, 0];

      const px = channelValue(track, "px", t, basePos[0]);
      const py = channelValue(track, "py", t, basePos[1]);
      const pz = channelValue(track, "pz", t, basePos[2]);
      const hasRot = track.channels.some(
        (c) => (c.id === "rx" || c.id === "ry" || c.id === "rz") && c.keys.length > 0,
      );
      const rx = channelValue(track, "rx", t, 0) * DEG2RAD;
      const ry = channelValue(track, "ry", t, 0) * DEG2RAD;
      const rz = channelValue(track, "rz", t, 0) * DEG2RAD;
      const scale = channelValue(track, "scale", t, baseScale);

      const transform: BodyTransform = {
        position: [px, py, pz],
        quaternion: hasRot
          ? eulerToQuat(rx, ry, rz)
          : (baseQuat as [number, number, number, number]),
        scale,
        pivot: basePivot,
      };
      if (!touchedBody) {
        bodyMeta = { ...(doc.bodyMeta ?? {}) };
        touchedBody = true;
      }
      bodyMeta[bodyId] = { ...(bodyMeta[bodyId] ?? {}), transform };
    } else if (track.target.kind === "parameter") {
      const name = track.target.name;
      const v = channelValue(track, "value", t, doc.parameters?.[name]?.value ?? 0);
      if (!touchedParam) {
        parameters = { ...(doc.parameters ?? {}) };
        touchedParam = true;
      }
      const existing = parameters[name];
      parameters[name] = existing ? { ...existing, value: v } : { name, value: v };
    }
  }

  if (!touchedBody && !touchedParam) return doc;
  return { ...doc, bodyMeta, parameters };
}

/**
 * Sample every BONE track of an armature at time `t` (seconds) → an {@link ArmaturePose} (bone id → local
 * pose delta). Bones with no keyed channel are absent (they stay at bind). Consumed by the viewport's
 * skinning step each frame — NOT by the kernel rebuild. Rotation channels are Euler DEGREES; translation
 * channels are mm. A bone is included only if at least one of its channels is keyed.
 */
export function sampleArmaturePose(
  anim: ThreeDAnimation | undefined,
  armatureId: string,
  t: number,
): ArmaturePose {
  const pose: ArmaturePose = {};
  if (!anim) return pose;
  for (const track of anim.tracks) {
    if (track.target.kind !== "bone" || track.target.armatureId !== armatureId) continue;
    const keyed = track.channels.some((c) => c.keys.length > 0);
    if (!keyed) continue;
    const rx = channelValue(track, "rx", t, 0);
    const ry = channelValue(track, "ry", t, 0);
    const rz = channelValue(track, "rz", t, 0);
    const px = channelValue(track, "px", t, 0);
    const py = channelValue(track, "py", t, 0);
    const pz = channelValue(track, "pz", t, 0);
    pose[track.target.boneId] = { rot: [rx, ry, rz], pos: [px, py, pz] };
  }
  return pose;
}

/** Whether the animation has any keyed bone track (for a given armature, or any). */
export function hasBoneAnimation(anim: ThreeDAnimation | undefined, armatureId?: string): boolean {
  if (!anim) return false;
  return anim.tracks.some(
    (t) =>
      t.target.kind === "bone" &&
      (armatureId == null || t.target.armatureId === armatureId) &&
      t.channels.some((c) => c.keys.length > 0),
  );
}

