"use client";
import React, { useEffect } from "react";
import { useEditor } from "../../state/store";
import { findClip } from "../../../project";
import { Preview } from "../Preview";
import { MonitorTabs, SourceMonitor } from "../SourceMonitor";
import { AudioEditor } from "./AudioEditor";
import { MidiEditor } from "./MidiEditor";
import { CurveEditor } from "./CurveEditor";
import { IconClose } from "../icons";
import { useTranslations } from "../../../messages";

export function CenterViewer(): React.ReactElement {
  const t = useTranslations("editors.video.centerViewer");
  const mode = useEditor((s) => s.viewerMode);
  const focusedId = useEditor((s) => s.focusedClipId);
  const project = useEditor((s) => s.project);
  const found = focusedId ? findClip(project, focusedId) : null;
  const clip = found?.clip;
  const showSource = useEditor((s) => s.monitor === "source" && !!s.source);

  // The 'midiNotation' entry point (Notation ▸ button / older focus) just preselects the sheet view;
  // the MIDI editor's own toggle owns piano/sheet/tab thereafter.
  useEffect(() => {
    if (mode === "midiNotation") useEditor.getState().setMidiView("sheet");
    else if (mode === "midiPiano") useEditor.getState().setMidiView("piano");
  }, [mode]);

  return (
    <div className="center-col" style={{ position: "relative" }}>
      <MonitorTabs />
      {/* The program monitor stays mounted (its engine) while the source monitor is shown. */}
      <div className="monitor-pane" hidden={showSource}>
        <Preview />
      </div>
      {showSource && (
        <div className="monitor-pane">
          <SourceMonitor />
        </div>
      )}
      {mode !== "program" && clip && (
        <div className="editor-overlay">
          <div className="editor-header cagi-stage-inset">
            <span className="editor-title">
              {titleFor(mode, t)} — {clip.name}
            </span>
            <button
              className="ghost icon"
              title={t("backToProgram")}
              onClick={() => useEditor.getState().focusClip(null)}
            >
              <IconClose size={16} />
            </button>
          </div>
          <div className="editor-content">
            {mode === "audio" && <AudioEditor clip={clip} />}
            {(mode === "midiPiano" || mode === "midiNotation") && <MidiEditor clip={clip} />}
            {mode === "curves" && <CurveEditor clip={clip} />}
          </div>
        </div>
      )}
    </div>
  );
}

function titleFor(mode: string, t: (key: string) => string): string {
  switch (mode) {
    case "audio":
      return t("title.audio");
    case "midiPiano":
      return t("title.midiPiano");
    case "midiNotation":
      return t("title.midiNotation");
    case "curves":
      return t("title.curves");
    default:
      return t("title.default");
  }
}
