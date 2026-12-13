"use client";

// Read-only video summary — resolution / fps, the track list with clip counts, and a simple proportional timeline
// strip (pure DOM, no WebGL). A video is code (`.vid.tsx`): it runs in the sandbox, and only the timeline it declares
// is read (the media files it names are not fetched) for a lightweight tile preview. Lazily imported by the viewer
// surface.

import { useEffect, useMemo, useState } from "react";
import type { Project, Track } from "../types";

interface Props {
  url: string;
  name: string;
  className?: string;
}

const TRACK_LABEL: Record<string, string> = { video: "Video", audio: "Audio", midi: "MIDI" };

export default function VideoSummary({ url, name, className }: Props) {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    setProject(null);
    (async () => {
      const res = await fetch(url);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const text = new TextDecoder().decode(bytes);
      if (!text.trim()) throw new Error("the video is empty");
      const [{ runInWorker }, { graphToProject }] = await Promise.all([
        import("@commandagi/document/code"),
        import("@commandagi/app-video/graph"),
      ]);
      // A summary reads the timeline only; the media files beside the video are not fetched.
      const { project } = graphToProject((await runInWorker({ path: name, source: text, inputs: {} })).graph);
      if (alive) setProject(project);
    })().catch((e: unknown) => {
      if (alive) setError(String((e as Error)?.message || e));
    });
    return () => {
      alive = false;
    };
  }, [url, name]);

  // Total timeline length = the latest clip end across all tracks (min 1s to avoid /0).
  const total = useMemo(() => {
    if (!project) return 1;
    let t = 0;
    for (const track of project.tracks)
      for (const c of track.clips) t = Math.max(t, c.start + c.duration);
    return Math.max(t, 1);
  }, [project]);

  if (error) {
    return (
      <div className="bg-bg text-muted grid h-full w-full place-items-center p-4 text-center text-xs">
        Couldn&apos;t read project
      </div>
    );
  }
  if (!project) {
    return (
      <div className="bg-bg text-muted grid h-full w-full place-items-center text-xs">
        Loading project…
      </div>
    );
  }

  const s = project.settings;
  const clipCount = project.tracks.reduce((n, t) => n + t.clips.length, 0);

  return (
    <div className={className ?? "bg-bg h-full w-full overflow-auto"}>
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        <div className="border-line bg-panel rounded-2xl border p-4 sm:p-5">
          <div className="text-text text-base font-semibold">{project.name || name}</div>
          <div className="text-muted mt-0.5 text-xs">
            {s.width}×{s.height} · {s.fps} fps · {project.tracks.length} track
            {project.tracks.length === 1 ? "" : "s"} · {clipCount} clip
            {clipCount === 1 ? "" : "s"} · {fmtTime(total)}
          </div>
        </div>

        <div className="mt-3 space-y-2">
          {project.tracks.map((track) => (
            <TrackRow key={track.id} track={track} total={total} />
          ))}
          {project.tracks.length === 0 && (
            <div className="border-line bg-panel text-muted rounded-2xl border px-4 py-4 text-xs">
              No tracks.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function TrackRow({ track, total }: { track: Track; total: number }) {
  return (
    <div className="border-line bg-panel rounded-2xl border p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="bg-panel-2 text-muted rounded-md px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide">
          {TRACK_LABEL[track.kind] ?? track.kind}
        </span>
        <span className="text-text min-w-0 flex-1 truncate text-sm">{track.name}</span>
        <span className="text-muted shrink-0 text-xs">
          {track.clips.length} clip{track.clips.length === 1 ? "" : "s"}
        </span>
      </div>
      {/* proportional timeline strip — each clip positioned by start/duration over the project length */}
      <div className="border-line bg-panel-2 relative h-6 w-full overflow-hidden rounded-md border">
        {track.clips.map((c) => {
          const left = (c.start / total) * 100;
          const width = Math.max((c.duration / total) * 100, 0.5);
          return (
            <div
              key={c.id}
              title={`${c.name} · ${fmtTime(c.duration)}`}
              className="bg-accent absolute inset-y-0.5 flex items-center overflow-hidden rounded-sm px-1"
              style={{ left: `${left}%`, width: `${width}%` }}
            >
              <span className="text-accent-on truncate text-[9px] font-medium">{c.name}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function fmtTime(sec: number): string {
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}
