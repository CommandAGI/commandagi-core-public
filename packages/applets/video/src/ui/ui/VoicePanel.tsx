"use client";
import React, { useEffect, useMemo, useState } from "react";
import { InspectorSection, FieldRow, SelectField, NumberField } from "@commandagi/appkit-ui/studio/creative";
import { findClip, homeTrack } from "../../project";
import type { Clip } from "../../types";
import { useDocumentHost } from "../core/documentHost";
import { importFiles } from "../core/media";
import { useEditor, useEditorStore } from "../state/store";
import { toast } from "./toast";

export interface VoiceOption {
  id: string;
  label: string;
  lang?: string;
  gender?: string;
}

const DEFAULT_VOICES: VoiceOption[] = [
  { id: "bm_george", label: "George (British Warm Narrator)", lang: "en-GB", gender: "M" },
  { id: "bm_lewis", label: "Lewis (British Crisp)", lang: "en-GB", gender: "M" },
  { id: "bf_emma", label: "Emma (British Warm)", lang: "en-GB", gender: "F" },
  { id: "bf_isabella", label: "Isabella (British Clear)", lang: "en-GB", gender: "F" },
  { id: "am_adam", label: "Adam (American Grounded)", lang: "en-US", gender: "M" },
  { id: "am_michael", label: "Michael (American Conversational)", lang: "en-US", gender: "M" },
  { id: "am_onyx", label: "Onyx (American Deep)", lang: "en-US", gender: "M" },
  { id: "am_echo", label: "Echo (American Young)", lang: "en-US", gender: "M" },
  { id: "af_heart", label: "Heart (American Expressive)", lang: "en-US", gender: "F" },
  { id: "af_bella", label: "Bella (American Warm)", lang: "en-US", gender: "F" },
  { id: "af_nova", label: "Nova (American Bright)", lang: "en-US", gender: "F" },
  { id: "af_sarah", label: "Sarah (American Natural)", lang: "en-US", gender: "F" },
];

function pageToken(): string {
  if (typeof document === "undefined") return "";
  return document.querySelector<HTMLMetaElement>('meta[name="commandagi-window"]')?.content ?? "";
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sidecarJsonPath(mediaPath: string | undefined): string | null {
  if (!mediaPath) return null;
  if (!/\.(wav|mp3|m4a|ogg|flac|aac)$/i.test(mediaPath)) return null;
  return mediaPath.replace(/\.[^.]+$/, ".json");
}

function stemOf(pathOrName: string): string {
  const base = pathOrName.split("/").pop() ?? pathOrName;
  return base.replace(/\.[^.]+$/, "") || "clip";
}

function useVoiceCatalog(): { voices: VoiceOption[]; backend: string } {
  const [voices, setVoices] = useState<VoiceOption[]>(DEFAULT_VOICES);
  const [backend, setBackend] = useState<string>("auto");
  useEffect(() => {
    let alive = true;
    const token = pageToken();
    void fetch("/media/tts/voices", {
      headers: token ? { "x-commandagi-window": token } : {},
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!alive || !data) return;
        if (Array.isArray(data.voices) && data.voices.length) setVoices(data.voices);
        if (typeof data.backend === "string") setBackend(data.backend);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return { voices, backend };
}

/**
 * Editable Speech / Voice Generator controls for a selected audio clip (or for generating a new voice clip
 * at the playhead). Reads sibling `<clip>.json` sidecars when present, synthesizes WAV via the local host's
 * portable `/media/tts` endpoint (Kokoro-82M / macOS say / espeak), saves both `.wav` and `.json` beside
 * the video, and hot-reloads the clip's audio & waveform immediately.
 */
export function VoiceSection({ clip, standalone = false }: { clip?: Clip | null; standalone?: boolean }): React.ReactElement {
  const store = useEditorStore();
  const host = useDocumentHost();
  const asset = useEditor((s) => (clip?.assetId ? s.assets[clip.assetId] : undefined));
  const { voices, backend } = useVoiceCatalog();

  const [text, setText] = useState("");
  const [speaker, setSpeaker] = useState("NARRATOR");
  const [voice, setVoice] = useState("bm_george");
  const [speed, setSpeed] = useState(0.95);
  const [busy, setBusy] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [statusNote, setStatusNote] = useState<string>("");

  const clipKey = `${clip?.id ?? "new"}:${asset?.path ?? asset?.name ?? ""}`;

  // Load companion `<stem>.json` metadata whenever the selected clip changes.
  useEffect(() => {
    if (clipKey === loadedKey) return;
    setLoadedKey(clipKey);
    setStatusNote("");
    if (!clip) {
      setText("");
      setSpeaker("NARRATOR");
      setVoice("bm_george");
      setSpeed(0.95);
      return;
    }
    const inferredSpeaker = /\(([^)]+)\)/.exec(clip.name)?.[1]?.trim() || "SPEAKER";
    setSpeaker(inferredSpeaker);
    const jsonRel = sidecarJsonPath(asset?.path);
    if (!jsonRel || !host.readSibling) {
      setText("");
      return;
    }
    let alive = true;
    void host
      .readSibling(jsonRel)
      .then((bytes) => {
        if (!alive || !bytes) return;
        const meta = JSON.parse(new TextDecoder().decode(bytes)) as {
          say?: string;
          text?: string;
          voice?: string;
          speed?: number;
          speaker?: string;
        };
        setText(String(meta.say ?? meta.text ?? ""));
        if (meta.voice) setVoice(String(meta.voice));
        if (typeof meta.speed === "number" && isFinite(meta.speed)) setSpeed(meta.speed);
        if (meta.speaker) setSpeaker(String(meta.speaker));
      })
      .catch(() => {
        if (alive) setText("");
      });
    return () => {
      alive = false;
    };
  }, [clipKey, loadedKey, clip, asset?.path, host]);

  const voiceOptions = useMemo(() => {
    const list = voices.map((v) => ({ value: v.id, label: v.label }));
    if (voice && !list.some((o) => o.value === voice)) list.unshift({ value: voice, label: `${voice} (custom)` });
    return list;
  }, [voices, voice]);

  const generate = async (asNewClip: boolean) => {
    const trimmed = text.trim();
    if (!trimmed) {
      toast.error("Enter spoken text before generating audio.");
      return;
    }
    setBusy(true);
    setStatusNote("Synthesizing speech…");
    try {
      const token = pageToken();
      const targetRel =
        !asNewClip && asset?.path && /\.wav$/i.test(asset.path)
          ? asset.path
          : `voice/gen_${Date.now().toString(36)}.wav`;
      const clipId = stemOf(targetRel);

      const res = await fetch("/media/tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "x-commandagi-window": token } : {}),
        },
        body: JSON.stringify({
          text: trimmed,
          voice: voice.trim() || "bm_george",
          speed,
          speaker: speaker.trim() || "SPEAKER",
          clipId,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        wavBase64?: string;
        duration?: number;
        seconds?: number;
        backend?: string;
        words?: unknown[];
      };
      if (!res.ok || !payload.wavBase64) {
        throw new Error(payload.error || `TTS failed (${res.status})`);
      }

      const wavBytes = base64ToBytes(payload.wavBase64);
      const dur = Number(payload.duration ?? payload.seconds ?? 0);
      const sidecarMeta = {
        id: clipId,
        speaker: speaker.trim() || "SPEAKER",
        say: trimmed,
        voice: voice.trim() || "bm_george",
        speed,
        backend: payload.backend ?? backend,
        seconds: dur,
        words: payload.words ?? [],
      };

      let savedPath = targetRel;
      if (host.writeSibling) {
        await host.writeSibling(targetRel, wavBytes, "audio/wav");
        const jsonRel = sidecarJsonPath(targetRel);
        if (jsonRel) {
          await host.writeSibling(jsonRel, JSON.stringify(sidecarMeta, null, 1), "application/json");
        }
      } else if (host.writeMedia) {
        const f = new File([wavBytes as BlobPart], `${clipId}.wav`, { type: "audio/wav" });
        savedPath = await host.writeMedia(f);
      }

      const wavFile = new File([wavBytes as BlobPart], targetRel.split("/").pop() || `${clipId}.wav`, { type: "audio/wav" });
      const [newAsset] = await importFiles([wavFile]);
      if (!newAsset) throw new Error("Generated audio could not be decoded.");
      newAsset.path = savedPath;
      newAsset.hasAudio = true;

      const st = store.getState();
      st.addAssets([newAsset]);

      if (!asNewClip && clip) {
        st.replaceClipMedia(clip.id, newAsset.id);
        const nextDur = newAsset.duration > 0 ? newAsset.duration : dur;
        if (nextDur > 0) {
          const nextName = `${clipId} (${speaker.trim() || "SPEAKER"})`;
          st.editClip(clip.id, (c) => {
            c.inPoint = 0;
            c.duration = nextDur;
            c.name = nextName;
          });
        }
        toast.ok(`Regenerated ${clipId} (${nextDur.toFixed(2)}s · ${payload.backend ?? backend})`);
        setStatusNote(`Updated ${savedPath} (${nextDur.toFixed(2)}s)`);
      } else {
        const track = homeTrack(st.project.tracks, "audio") ?? st.project.tracks.find((tr) => tr.kind === "audio");
        if (!track) throw new Error("No audio track in sequence.");
        st.addClipFromAsset(newAsset.id, track.id, st.currentTime);
        toast.ok(`Generated new voice clip (${(newAsset.duration || dur).toFixed(2)}s · ${payload.backend ?? backend})`);
        setStatusNote(`Created ${savedPath}`);
      }
    } catch (err) {
      const msg = (err as Error).message || "Voice generation failed";
      toast.error(msg);
      setStatusNote(msg);
    } finally {
      setBusy(false);
    }
  };

  const inner = (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <label className="text-muted text-[10.5px] font-medium">Script text</label>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Type what this voice clip should say…"
          rows={4}
          data-voice-text=""
          className="border-line bg-surface-2 text-text focus:border-accent w-full resize-y rounded-sm border px-2 py-1.5 text-[11.5px] leading-snug outline-none"
        />
      </div>

      <FieldRow label="Speaker">
        <input
          type="text"
          value={speaker}
          onChange={(e) => setSpeaker(e.target.value)}
          placeholder="NARRATOR"
          data-voice-speaker=""
          className="border-line bg-surface-2 text-text focus:border-accent h-6 min-w-0 flex-1 rounded-sm border px-1.5 text-[11px] outline-none"
        />
      </FieldRow>

      <FieldRow label="Voice">
        <SelectField
          label="Voice"
          value={voice}
          options={voiceOptions}
          onChange={(v) => setVoice(v)}
        />
      </FieldRow>

      <FieldRow label="Voice ID">
        <input
          type="text"
          value={voice}
          onChange={(e) => setVoice(e.target.value)}
          placeholder="bm_george / am_adam / Samantha"
          data-voice-id=""
          className="border-line bg-surface-2 text-text focus:border-accent h-6 min-w-0 flex-1 rounded-sm border px-1.5 font-mono text-[10.5px] outline-none"
        />
      </FieldRow>

      <FieldRow label="Speed">
        <NumberField
          aria-label="Speech speed"
          value={Math.round(speed * 100)}
          unit="%"
          min={50}
          max={160}
          step={5}
          onChange={(v) => setSpeed(Math.max(0.5, Math.min(1.6, v / 100)))}
          width={64}
        />
      </FieldRow>

      <div className="mt-1 flex items-center gap-1.5">
        {clip && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void generate(false)}
            data-voice-generate=""
            className="bg-accent hover:opacity-90 disabled:opacity-50 flex-1 rounded-sm px-2.5 py-1.5 text-[11px] font-medium text-white transition"
          >
            {busy ? "Generating…" : "Generate Audio"}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void generate(true)}
          data-voice-generate-new=""
          className="border-line bg-surface-2 text-text hover:bg-surface-3 disabled:opacity-50 rounded-sm border px-2.5 py-1.5 text-[11px] font-medium transition"
        >
          {clip ? "+ New" : busy ? "Generating…" : "Generate Clip"}
        </button>
      </div>

      <div className="text-muted flex items-center justify-between text-[10px]">
        <span>Engine: {backend}</span>
        {statusNote && <span className="truncate pl-2">{statusNote}</span>}
      </div>
    </div>
  );

  if (standalone) {
    return (
      <div className="flex flex-col gap-2 px-[var(--rdock-inset,14px)] py-2.5" data-voice-panel="">
        <div className="border-line flex items-center justify-between border-b pb-1.5">
          <span className="text-text-strong text-[12px] font-medium">
            {clip ? clip.name : "Voice Generator"}
          </span>
          <span className="text-muted text-[10px]">
            {clip ? "Selected clip" : "At playhead"}
          </span>
        </div>
        {inner}
      </div>
    );
  }

  return (
    <InspectorSection title="Voice / Speech" id="voice-speech" defaultOpen>
      {inner}
    </InspectorSection>
  );
}

/** Dedicated right-sidebar tab for editing & generating spoken audio clips. */
export function VoicePanel(): React.ReactElement {
  const project = useEditor((s) => s.project);
  const selectedIds = useEditor((s) => s.selectedClipIds);
  const clip = useMemo(() => {
    for (const id of selectedIds) {
      const hit = findClip(project, id);
      if (hit?.clip.kind === "audio") return hit.clip;
    }
    return null;
  }, [project, selectedIds]);

  return <VoiceSection clip={clip} standalone />;
}
