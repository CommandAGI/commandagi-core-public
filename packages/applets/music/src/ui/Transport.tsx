"use client";

// The transport strip over the arrangement, in the order a DAW hand expects (Logic's control bar, Ableton's top
// bar): stop, play, record; the position; the tempo and the time signature; metronome and cycle; at the end the
// settings popover (the MIDI input to play and record from). Tempo and time signature are the song's (the master
// node's) and are written into the file, as is the cycle range; the rest is the session's.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icons, cn } from "@commandagi/ui";
import { NumberField, OptionsBar, ownsKeys } from "@commandagi/appkit-ui/studio/creative";
import { transportCommand, isSeekCommand } from "@commandagi/appkit-ui/transportKeys";
import { masterParams, setMasterParams, setTempoAtStart, tempoAt, type MasterParams } from "@commandagi/app-music";
import type { KernelEngine, TransportState } from "./engine/KernelEngine";
import { beatsPerBar, position, type Mutate } from "./shared";
import { useTranslations } from "../messages";

const DENOMINATORS = [1, 2, 4, 8, 16] as const;

export function Transport({
  engine,
  transport,
  master,
  mutate,
  canEdit,
  recording,
  onRecord,
  scope,
  onZoom,
  midi,
}: {
  /** The MIDI inputs (Web MIDI): asked for when the settings open, one chosen to play and record from. */
  midi: MidiInputs;
  engine: KernelEngine | null;
  transport: TransportState;
  master: MasterParams;
  mutate: Mutate;
  canEdit: boolean;
  recording: boolean;
  onRecord: () => void;
  /** The studio's root: the transport keys act while its pane has the keyboard. */
  scope: RefObject<HTMLElement | null>;
  onZoom: (dir: 1 | -1) => void;
}) {
  const t = useTranslations("editors.music.transport");
  const bar = beatsPerBar(master.timeSig);
  const end = master.bars * bar;

  // The shared transport keys (space, ←/→ a beat, Shift+←/→ a bar, Home, End, L, +/−), only while this pane has them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !engine || !ownsKeys(scope.current)) return;
      const command = transportCommand(e);
      if (!command) return;
      e.preventDefault();
      const now = engine.isPlaying();
      const at = transport.positionBeats;
      if (isSeekCommand(command) && now) engine.pause();
      const seek = (b: number) => engine.seek(Math.max(0, Math.min(end, b)));
      switch (command) {
        case "toggle-play":
          return now ? engine.pause() : engine.play();
        case "stop":
          return engine.stop();
        case "step-back":
          return seek(Math.ceil(at) - 1);
        case "step-forward":
          return seek(Math.floor(at) + 1);
        case "coarse-back":
          return seek((Math.ceil(at / bar) - 1) * bar);
        case "coarse-forward":
          return seek((Math.floor(at / bar) + 1) * bar);
        case "jump-start":
          return seek(0);
        case "jump-end":
          return seek(end);
        case "toggle-loop":
          return engine.setLoop(!transport.loop);
        case "zoom-in":
          return onZoom(1);
        case "zoom-out":
          return onZoom(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, scope, transport.positionBeats, transport.loop, end, bar, onZoom]);

  return (
    // One row at every width: what does not fit is behind its More (⋯); the settings gear stays outside it, so its popover is not clipped.
    <div className="relative flex h-8 min-w-0 flex-1 items-center">
    <OptionsBar label={t("label")} data-transport="" rowClassName="gap-1 px-2">
      <Btn label={t("stop")} onClick={() => engine?.stop()}>
        <Icons.Stop className="h-3.5 w-3.5" />
      </Btn>
      <Btn label={transport.playing ? t("pause") : t("play")} shortcut={t("space")} on={transport.playing} onClick={() => (transport.playing ? engine?.pause() : engine?.play())}>
        {transport.playing ? <Icons.Pause className="h-3.5 w-3.5" /> : <Icons.Play className="h-3.5 w-3.5" />}
      </Btn>
      {canEdit && (
        <Btn label={t("record")} shortcut="R" on={recording} danger onClick={onRecord}>
          <svg viewBox="0 0 16 16" className="h-3 w-3" aria-hidden>
            <circle cx="8" cy="8" r="5.5" fill="currentColor" />
          </svg>
        </Btn>
      )}
      <Sep />
      <span aria-label={t("position")} title={t("position")} className="text-text min-w-[60px] px-1 text-center font-mono text-[12px] tabular-nums" data-position="">
        {position(transport.positionBeats, bar)}
      </span>
      <Sep />
      <NumberField
        aria-label={t("tempo")}
        value={Math.round(tempoAt(master.tempo))}
        min={20}
        max={300}
        unit={t("bpm")}
        width={68}
        disabled={!canEdit}
        // The tempo in force from beat 0; later tempo changes in the file stay.
        onChange={(v) => mutate((g) => setMasterParams(g, { tempo: setTempoAtStart(masterParams(g).tempo, v) }))}
      />
      <span className="inline-flex items-center gap-0.5" aria-label={t("timeSignature")} title={t("timeSignature")}>
        <NumberField
          aria-label={t("beatsPerBar")}
          value={master.timeSig.num}
          min={1}
          max={16}
          width={30}
          disabled={!canEdit}
          onChange={(v) => mutate((g) => setMasterParams(g, { timeSig: { ...masterParams(g).timeSig, num: v } }))}
        />
        <span className="text-muted">/</span>
        <select
          aria-label={t("beatUnit")}
          value={master.timeSig.den}
          disabled={!canEdit}
          onChange={(e) => {
            const den = Number(e.target.value);
            mutate((g) => setMasterParams(g, { timeSig: { ...masterParams(g).timeSig, den } }));
          }}
          className="border-line hover:border-line-strong text-text h-6 rounded-sm border bg-transparent px-1 font-mono text-[11px] tabular-nums outline-none"
        >
          {DENOMINATORS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </span>
      <Sep />
      <Btn label={t("metronome")} shortcut="K" on={transport.metronome} onClick={() => engine?.setMetronome(!transport.metronome)}>
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
          <path d="M5.5 2.5h5l2.5 11h-10z" />
          <path d="M8 10.5l3.5-6" />
        </svg>
      </Btn>
      <Btn label={t("cycle")} shortcut="C" on={transport.loop} onClick={() => engine?.setLoop(!transport.loop)}>
        <Icons.Rotate className="h-3.5 w-3.5" />
      </Btn>
    </OptionsBar>
      <Settings midi={midi} />
    </div>
  );
}

/** What the studio knows of the MIDI inputs: none asked yet, refused, or a list with one chosen. */
export interface MidiInputs {
  state: "unasked" | "asking" | "ready" | "refused" | "unsupported";
  inputs: { id: string; name: string }[];
  selected: string | null;
  ask: () => void;
  select: (id: string | null) => void;
}

/** The transport's settings: a popover under a gear at its right end. */
function Settings({ midi }: { midi: MidiInputs }) {
  const t = useTranslations("editors.music.transport");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    if (midi.state === "unasked") midi.ask();
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc);
    };
  }, [open, midi]);
  return (
    <div ref={box} className="shrink-0 pr-2">
      <Btn label={t("settings")} on={open} onClick={() => setOpen((o) => !o)}>
        <Icons.Settings className="h-3.5 w-3.5" />
      </Btn>
      {open && (
        <div role="dialog" aria-label={t("settings")} data-transport-settings="" className="border-line bg-panel absolute right-0 top-7 z-40 w-60 rounded-sm border p-2 text-[11.5px] shadow-lg">
          <div className="text-text-strong pb-1 font-medium">{t("midiInput")}</div>
          {midi.state === "ready" && midi.inputs.length > 0 ? (
            <ul role="radiogroup" aria-label={t("midiInput")} className="-mx-1">
              {[{ id: "", name: t("midiNone") }, ...midi.inputs].map((d) => (
                <li key={d.id || "none"}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={(midi.selected ?? "") === d.id}
                    data-midi-input={d.id || "none"}
                    onClick={() => midi.select(d.id || null)}
                    className={cn("flex h-6 w-full items-center gap-2 rounded-sm px-1 text-left", (midi.selected ?? "") === d.id ? "bg-accent-soft text-text-strong" : "text-text hover:bg-panel-2")}
                  >
                    <span className="min-w-0 flex-1 truncate">{d.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted" data-midi-state={midi.state}>
              {midi.state === "ready" ? t("midiNoDevice") : midi.state === "asking" || midi.state === "unasked" ? t("midiAsking") : midi.state === "refused" ? t("midiRefused") : t("midiUnsupported")}
            </p>
          )}
          <p className="text-muted pt-1.5 text-[10.5px]">{t("midiHint")}</p>
        </div>
      )}
    </div>
  );
}

function Sep() {
  return <span aria-hidden className="bg-line mx-1 h-4 w-px shrink-0" />;
}

function Btn({
  label,
  shortcut,
  on,
  danger,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string;
  on?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={shortcut ? `${label} (${shortcut})` : label}
      onClick={onClick}
      className={cn(
        "grid h-6 w-7 shrink-0 place-items-center rounded-sm transition",
        on ? (danger ? "text-bad bg-panel-2" : "text-accent bg-accent-soft") : danger ? "text-muted hover:text-bad" : "text-text-soft hover:text-text hover:bg-panel-2",
      )}
    >
      {children}
    </button>
  );
}
