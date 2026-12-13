/**
 * A project's sound, and a nested composition's sound inside it: the one path the export and the program monitor
 * share. A composition clip plays its video's own mix (rendered by {@link renderProjectAudio}, at any depth to the
 * guard) over the part of its timeline the clip shows, at the clip's speed and volume, through the clip's effects, as
 * a sound clip plays its file ({@link connectClipSound}).
 */
import type { Clip, MediaAsset, Project } from "../../types";
import { effectiveVolume } from "../../keyframes";
import { buildAudioChain } from "./audioEffects";
import { renderMidiOffline } from "./midiSynth";
import { precompClipMap, subCompositionProject } from "@commandagi/app-video/graph";
import type { VideoEvalCtx } from "@commandagi/app-video/graph";
import type { InstanceResolver, OpGraph } from "@commandagi/document/graph";

/** How deep a nested composition recurses (pictures and sound, preview and export) before it is empty: the cycle
 *  and cost guard. */
export const MAX_NEST_DEPTH = 6;

/** The nested compositions a project's clips show, for its audio: the graph that says which clips are compositions,
 *  the resolver of the videos they name, and how deep this project is nested. */
export interface AudioNesting {
  graph?: OpGraph;
  instanceResolver?: InstanceResolver<VideoEvalCtx>;
  depth?: number;
}

/** A composition clip's video: its own project, media and nesting (one level deeper). */
export interface NestedMix {
  project: Project;
  assets: Record<string, MediaAsset>;
  nesting: AudioNesting;
}

export function projectDuration(project: Project): number {
  let max = 0;
  for (const t of project.tracks) for (const c of t.clips) max = Math.max(max, c.start + c.duration);
  return max;
}

/** Each composition clip of `project` whose video resolves, by clip id. */
export function nestedMixes(project: Project, nesting: AudioNesting): Map<string, NestedMix> {
  const depth = nesting.depth ?? 0;
  const out = new Map<string, NestedMix>();
  if (!nesting.graph || !nesting.instanceResolver || depth >= MAX_NEST_DEPTH) return out;
  const map = precompClipMap(nesting.graph);
  for (const track of project.tracks)
    for (const clip of track.clips) {
      const precomp = map[clip.id];
      const hit = precomp ? nesting.instanceResolver.get(precomp.ref) : undefined;
      if (!precomp || !hit) continue;
      const sub = subCompositionProject(hit.graph, precomp.overrides);
      out.set(clip.id, {
        project: sub.project,
        assets: hit.ctx?.subAssets ?? sub.assets,
        nesting: { graph: hit.graph, instanceResolver: nesting.instanceResolver, depth: depth + 1 },
      });
    }
  return out;
}

/** Whether a project makes any sound: an audio clip, a video with sound, MIDI notes, or a nested video that does. */
export function projectHasAudio(project: Project, assets: Record<string, MediaAsset>, nesting: AudioNesting = {}): boolean {
  const nested = nestedMixes(project, nesting);
  for (const track of project.tracks) {
    if (track.muted) continue;
    if (track.kind === "midi" && track.clips.some((c) => c.midi && c.midi.notes.length)) return true;
    for (const clip of track.clips) {
      if (clip.kind === "audio") return true;
      if (clip.kind === "video" && clip.assetId && assets[clip.assetId]?.hasAudio) return true;
      const sub = nested.get(clip.id);
      if (sub && projectHasAudio(sub.project, sub.assets, sub.nesting)) return true;
    }
  }
  return false;
}

/**
 * A clip's sound from a decoded buffer: buffer → (the clip's speed) → [the clip's effects] → gain → `bus`. The caller
 * sets the gain (an export schedules the volume envelope, the monitor sets it each frame) and starts the source.
 */
export function connectClipSound(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  clip: Clip,
  bus: AudioNode,
): { source: AudioBufferSourceNode; gain: GainNode } {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = clip.speed;
  const gain = ctx.createGain();
  const chain = buildAudioChain(ctx, clip.audioEffects);
  if (chain) {
    source.connect(chain.input);
    chain.output.connect(gain);
  } else source.connect(gain);
  gain.connect(bus);
  return { source, gain };
}

/**
 * Render the whole project's audio offline (sources + MIDI) into a stereo buffer,
 * applying per-clip volume automation (volume keyframes) as a gain envelope.
 * A nested composition's clip plays that video's own mix (rendered the same way, at any depth to the guard) over the
 * part of its timeline the clip shows, at the clip's speed and volume, as a sound clip plays its file.
 */
export async function renderProjectAudio(
  project: Project,
  assets: Record<string, MediaAsset>,
  signal?: AbortSignal,
  nesting: AudioNesting = {},
): Promise<AudioBuffer | null> {
  const sampleRate = project.settings.sampleRate;
  const duration = projectDuration(project);
  const length = Math.ceil(duration * sampleRate);
  if (length <= 0) return null;

  const offline = new OfflineAudioContext(2, length, sampleRate);

  // Master bus: masterBus -> [master fx] -> destination.
  const masterBus = offline.createGain();
  const masterChain = buildAudioChain(offline, project.masterEffects);
  if (masterChain) {
    masterBus.connect(masterChain.input);
    masterChain.output.connect(offline.destination);
  } else masterBus.connect(offline.destination);

  // Per-track bus: trackBus -> [track fx] -> masterBus.
  const trackBuses = new Map<string, GainNode>();
  const trackBusFor = (trackId: string): GainNode => {
    let bus = trackBuses.get(trackId);
    if (!bus) {
      bus = offline.createGain();
      const track = project.tracks.find((t) => t.id === trackId);
      const chain = buildAudioChain(offline, track?.audioEffects);
      if (chain) {
        bus.connect(chain.input);
        chain.output.connect(masterBus);
      } else bus.connect(masterBus);
      trackBuses.set(trackId, bus);
    }
    return bus;
  };

  const decodeCache = new Map<string, AudioBuffer>();
  const decode = async (asset: MediaAsset | undefined): Promise<AudioBuffer | null> => {
    if (!asset) return null;
    const cached = decodeCache.get(asset.id);
    if (cached) return cached;
    try {
      // A nested video's media are object URLs read by the resolver; the document's own keep their File.
      const buf = asset.file ? await asset.file.arrayBuffer() : asset.url ? await (await fetch(asset.url)).arrayBuffer() : null;
      if (!buf) return null;
      const decoded = await offline.decodeAudioData(buf.slice(0));
      decodeCache.set(asset.id, decoded);
      return decoded;
    } catch {
      return null;
    }
  };

  const nested = nestedMixes(project, nesting);
  for (const track of project.tracks) {
    if (track.muted) continue;
    for (const clip of track.clips) {
      if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
      const sub = nested.get(clip.id);
      let decoded: AudioBuffer | null = null;
      if (sub) {
        if (!projectHasAudio(sub.project, sub.assets, sub.nesting)) continue;
        decoded = await renderProjectAudio(sub.project, sub.assets, signal, sub.nesting);
      } else {
        const isAudible =
          clip.kind === "audio" || (clip.kind === "video" && clip.assetId && assets[clip.assetId]?.hasAudio);
        if (!isAudible || !clip.assetId) continue;
        decoded = await decode(assets[clip.assetId]);
      }
      if (!decoded) continue;
      const { source, gain } = connectClipSound(offline, decoded, clip, trackBusFor(track.id));
      const volTrack = (clip.keyframes ?? []).find((t) => t.property === "volume");
      if (volTrack && volTrack.keys.length) {
        // Sample the volume envelope across the clip and schedule the gain.
        const steps = Math.max(2, Math.ceil(clip.duration * 60));
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps) * clip.duration;
          gain.gain.setValueAtTime(effectiveVolume(clip, clip.start + t) * track.volume, clip.start + t);
        }
      } else {
        gain.gain.value = clip.volume * track.volume;
      }
      try {
        source.start(clip.start, clip.inPoint, clip.duration * clip.speed);
      } catch {
        /* skip */
      }
    }
  }

  renderMidiOffline(offline, project, (trackId) => trackBusFor(trackId));
  return offline.startRendering();
}
