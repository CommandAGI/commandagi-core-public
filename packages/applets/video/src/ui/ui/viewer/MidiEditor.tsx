"use client";
import React from "react";
import { useEditor, type MidiView } from "../../state/store";
import type { Clip } from "../../../types";
import { PianoRoll } from "./PianoRoll";
import { NotationView } from "./NotationView";
import { GuitarTab } from "./GuitarTab";
import { useTranslations } from "../../../messages";

// `labelKey` is the SUFFIX only (not the full "views.piano" path) — resolved via the template literal
// `t(`views.${v.labelKey}`)` at the render site below, so check-catalog-freshness.mjs's static
// resolver can still see the shape even though the array itself has no translator.
const VIEWS: { id: MidiView; labelKey: "piano" | "sheet" | "tab" }[] = [
  { id: "piano", labelKey: "piano" },
  { id: "sheet", labelKey: "sheet" },
  { id: "tab", labelKey: "tab" },
];

/**
 * The MIDI editing surface — one set of notes shown three interchangeable ways. A segmented toggle
 * switches between the piano roll, sheet-music staff, and guitar tablature; all three edit the same
 * `clip.midi.notes` (click to place, drag to change pitch/time), so switching never loses work.
 */
export function MidiEditor({ clip }: { clip: Clip }): React.ReactElement {
  const t = useTranslations("editors.video.midiEditor");
  const view = useEditor((s) => s.midiView);
  const setView = useEditor((s) => s.setMidiView);
  return (
    <div className="midi-editor">
      <div className="midi-view-switch" role="tablist" aria-label={t("ariaLabel")}>
        {VIEWS.map((v) => (
          <button
            key={v.id}
            role="tab"
            aria-selected={view === v.id}
            className={`midi-view-btn ${view === v.id ? "active" : ""}`}
            onClick={() => setView(v.id)}
          >
            {t(`views.${v.labelKey}`)}
          </button>
        ))}
      </div>
      <div className="midi-view-body">
        {view === "piano" && <PianoRoll clip={clip} />}
        {view === "sheet" && <NotationView clip={clip} />}
        {view === "tab" && <GuitarTab clip={clip} />}
      </div>
    </div>
  );
}
