import { useCallback, useEffect, useRef, useState } from "react";
import { Icons } from "@commandagi/ui";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { useThreeDHost, useThreeDHostIfAny } from "./host";
import { readTrackRecording, type TrackRecordingInfo } from "../model/trackReplay";
import { runTrackReplay, type TrackReplayCall } from "../model/trackReplayCommand";

/** The window event the shell's `world.replay_tracks` command sends (packages/appkit/workbench/app.js `replayTracks`). */
export const TRACKS_REPLAY_EVENT = "commandagi:viewer-tracks-replay";

interface Listed extends TrackRecordingInfo {
  id: string;
}

/**
 * REPLAY A RECORDED TRACK STREAM over a georeferenced document (docs/worlds-and-runs.md § the Matrix's live tracks): the
 * `.jsonl` files beside the document that read as recorded vessels, aircraft or satellites are listed; the person picks
 * one and the viewport draws its tracks at the pane's time. The time is the shell's: its time bar scrubs, plays and
 * pauses the replay (`useTrackReplayWiring`); this panel has no second timeline.
 */
export function TrackReplayPanel() {
  const t = useTranslations("editors.3d-design.rightPanel.trackReplaySection");
  const useStore = useDocumentStore();
  const host = useThreeDHostIfAny();
  const source = host?.designRuns;
  const geo = useStore((s) => s.doc.environment?.georeference ?? null);
  const replay = useStore((s) => s.trackReplay);
  const [listed, setListed] = useState<Listed[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = useCallback(() => {
    if (!source?.tracks || !source.readTrack) return;
    setProblem(null);
    source
      .tracks()
      .then(async (rows) => {
        const read = await Promise.all(
          rows.map(async (row) => {
            try {
              const text = await source.readTrack!(row.id);
              return text === null ? null : { id: row.id, ...readTrackRecording(text) };
            } catch {
              return null; // a .jsonl file that is no track stream is not offered
            }
          }),
        );
        setListed(read.filter((r): r is Listed => r !== null));
      })
      .catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
  }, [source]);
  useEffect(refresh, [refresh]);
  // Leaving the panel's editor puts the tracks back to real time.
  useEffect(() => () => useStore.getState().endTrackReplay(), [useStore]);

  const run = useCallback(
    (call: TrackReplayCall) => {
      setProblem(null);
      runTrackReplay(useStore, source, call).catch((e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
    },
    [source, useStore],
  );

  if (!geo || !source?.tracks || !source.readTrack) return null;
  return (
    <div className="section">
      <div className="section-title">{t("title")}</div>
      <div className="section-body">
        <div className="row">
          <select aria-label={t("recordingLabel")} value={replay?.path ?? ""} onChange={(e) => run(e.target.value ? { recording: e.target.value } : { end: true })}>
            <option value="">{listed && listed.length === 0 ? t("noRecordings") : t("pickRecording")}</option>
            {(listed ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {t("recordingRow", { name: r.id, kind: t(`kinds.${r.kind}`), tracks: r.tracks })}
              </option>
            ))}
          </select>
          <button type="button" className="icon-button" title={t("refresh")} aria-label={t("refresh")} onClick={refresh}>
            <Icons.Refresh className="h-3.5 w-3.5" />
          </button>
          <button type="button" className="icon-button" title={t("clear")} aria-label={t("clear")} onClick={() => run({ end: true })} disabled={!replay}>
            <Icons.X className="h-3.5 w-3.5" />
          </button>
        </div>
        {replay && (
          <>
            <div className="muted" data-testid="track-replay-at" data-at={replay.at}>
              {t("at", { time: new Date(replay.at).toISOString() })}
            </div>
            <div className="muted">{t("span", { start: new Date(replay.start).toISOString(), end: new Date(replay.end).toISOString() })}</div>
            <div className="muted">{host?.paneClock ? t("timeBar") : t("noTimeBar")}</div>
          </>
        )}
        {problem && <div className="err">{problem}</div>}
      </div>
    </div>
  );
}

/**
 * What keeps the replay and the shell together, mounted with the editor (not with the panel): the replay follows the
 * pane's clock, so the time bar scrubs, plays and pauses it; and the shell's `world.replay_tracks` command (an agent's
 * `replay_tracks` tool) reaches the store through the window event.
 */
export function useTrackReplayWiring(): void {
  const useStore = useDocumentStore();
  const host = useThreeDHost();
  const clock = host.paneClock;
  const geo = useStore((s) => s.doc.environment?.georeference ?? null);
  const replay = useStore((s) => s.trackReplay);
  const key = replay ? `${replay.path}|${replay.start}|${replay.end}` : null;
  const spanRef = useRef<{ start: number; end: number } | null>(null);
  spanRef.current = replay ? { start: replay.start, end: replay.end } : null;
  const linkRef = useRef<ReturnType<NonNullable<typeof clock>["link"]> | null>(null);

  // One source on the pane's clock for as long as one recording is replayed: its span is the recording's.
  useEffect(() => {
    if (!clock || !key) return;
    const first = useStore.getState().trackReplay!;
    const link = clock.link({
      id: "track-replay",
      label: first.path,
      kind: "recording",
      span: () => spanRef.current,
      onTime: (time) => {
        if (time !== useStore.getState().trackReplay?.at) useStore.getState().seekTrackReplay(time);
      },
    });
    linkRef.current = link;
    link.seek(first.at); // the clock shows a finished span's end until told: start where the pick said
    return () => {
      link.dispose();
      linkRef.current = null;
    };
  }, [clock, key, useStore]);

  // An instant set by a call (an agent's `at`) moves the playhead too.
  const at = replay?.at;
  useEffect(() => {
    const link = linkRef.current;
    if (link && at !== undefined && link.at()?.t !== at) link.seek(at);
  }, [at]);

  const designRuns = host.designRuns;
  useEffect(() => {
    if (!geo) return;
    const onCall = (e: Event) => {
      const d = (e as CustomEvent<TrackReplayCall & { reply?: (answer: unknown) => void }>).detail;
      runTrackReplay(useStore, designRuns, d).then(
        (answer) => d.reply?.(answer),
        (err: unknown) => d.reply?.({ problem: err instanceof Error ? err.message : String(err) }),
      );
    };
    window.addEventListener(TRACKS_REPLAY_EVENT, onCall);
    return () => window.removeEventListener(TRACKS_REPLAY_EVENT, onCall);
  }, [geo, designRuns, useStore]);
}

/** Mounts `useTrackReplayWiring` inside the editor's providers. */
export function TrackReplayWiring(): null {
  useTrackReplayWiring();
  return null;
}
