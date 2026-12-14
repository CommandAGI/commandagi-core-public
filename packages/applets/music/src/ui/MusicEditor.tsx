"use client";

// The music studio. Its document is a song in code (`.mus.tsx`, `.mus.py`, `.mus.rs`), which runs to one op-graph
// (midiClip → instrument → [effect] → track → master); every gesture is a graph edit (@commandagi/app-music,
// `project.ts`) written back into the file, and the graph is performed (`performanceOf`) for the sound kernel, which
// plays it on the audio thread (engine/KernelEngine.ts): what is heard here is what the song's render writes.
//
// The screen is a DAW's (Logic, Ableton, GarageBand): the transport over the arrangement, track headers at the left
// of their lanes, the piano roll of the selected clip under them, and in the right dock the inspector, the mixer and
// the library. The status bar holds the zoom, what the pointer can do now, and the song's facts.

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Icons } from "@commandagi/ui";
import {
  createMusicRegistry,
  evaluateGraph,
  expandSong,
  masterParams,
  listTracks,
  addTrack,
  addClip,
  addNote,
  clipParams,
  removeClip,
  removeEffect,
  removeNote,
  removeTrack,
  setClipNotes,
  setClipParams,
  newNoteId,
  addAudioClip,
  addAudioTrack,
  addSamplerTrack,
  reorderTracks,
  type AudioSignal,
  GRID_BEATS,
  arrangeGridBeats,
  type Note,
  type OpGraph,
  type MusicEvalCtx,
} from "@commandagi/app-music";
import { numericGraphInputs, literals, setLiterals, type GraphNode } from "@commandagi/document/graph";
import { genNodeModelId, resolveGenNodeInputs, registerGenNodes, GEN_NODE_PROVENANCE_KEY, genOutputRecord } from "@commandagi/document/genmodels";
import { usePublishEditorGraph, CodeSourceBanners, FocusFrame, LoadingScreen, OpPanel, openOpPanel, toastSuccess } from "@commandagi/appkit-ui";
import { KitIcon, StatusBar, ToolSearch, useCommands, ownsKeys, isTyping, showShortcut, DEFAULT_ZOOM_PRESETS, type StudioCommand, type Hint } from "@commandagi/appkit-ui/studio/creative";
import { OperationPanelBody, ToolOptionsBar, useDeclaredCommands, useToolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { usePublishDeixisPicker, pickDomTargets } from "@commandagi/appkit-ui/editorDeixis";
import { useCodeSession, useCodeWatch, type CodeSessionState } from "@commandagi/appkit-ui/codeSession";
import { runInWorker } from "@commandagi/document/code";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import { useMusicEngine } from "./engine/useMusicEngine";
import { Transport, type MidiInputs } from "./Transport";
import { Arrange } from "./Arrange";
import { PianoRoll } from "./PianoRoll";
import { Mixer } from "./Mixer";
import { Inspector } from "./Inspector";
import { Library } from "./Library";
import { HEADER_W, PX_PER_BEAT, SOUND_FILE, beatsPerBar, clipOfSelection, isAudioClip, snap, stemOf, takeSpan, trackOf, type Selection, type SoundShape } from "./shared";
import { playNote, type HeldNote } from "./playedNote";
import { performanceOf } from "../performance";
import { adoptSongIds, emptySong, songMeaning, writeBackSong } from "../code-source";
import { ARRANGE_TOOL, MUSIC_OPERATIONS, NOTE_TOOL, type MusicOperation, type MusicOperationContext } from "../operations";
import { writesResult } from "../result-files";
import { decodeMusic } from "../song-model";
import { drawSongPicture } from "../picture";
import { useTranslations } from "../messages";

// The node-graph dock's handles, created once so the published handle stays stable.
const musicRegistry = createMusicRegistry();
const musicEvaluate = (g: OpGraph) => evaluateGraph(g, musicRegistry, { registry: musicRegistry } satisfies MusicEvalCtx).outputs;
/** The velocity of a note typed on the computer's keys: what it is heard at, and what its take holds. */
const TYPED_VELOCITY = 0.8;

const WAVE_BUCKETS = 96;

/** Every note reachable through a render tree, in absolute beats. */
function collectNotes(sig: AudioSignal | null | undefined, acc: (Note & { at: number })[] = []): (Note & { at: number })[] {
  if (!sig) return acc;
  if (sig.kind === "instrument") acc.push(...sig.notes);
  else if (sig.kind === "effect" || sig.kind === "track") collectNotes(sig.input, acc);
  else if (sig.kind === "mix") for (const input of sig.inputs) collectNotes(input, acc);
  return acc;
}

/** A coarse amplitude envelope over the notes: what the graph dock draws for a bus. */
function audioToWaveform(value: unknown): number[] | undefined {
  const notes = collectNotes(value as AudioSignal | null);
  if (!notes.length) return undefined;
  const end = notes.reduce((m, n) => Math.max(m, n.at + n.dur), 0) || 1;
  const buckets = new Array<number>(WAVE_BUCKETS).fill(0);
  for (const n of notes) {
    const from = Math.max(0, Math.floor((n.at / end) * WAVE_BUCKETS));
    const to = Math.min(WAVE_BUCKETS - 1, Math.floor(((n.at + n.dur) / end) * WAVE_BUCKETS));
    for (let i = from; i <= to; i++) buckets[i] = Math.min(1, buckets[i]! + (n.vel ?? 0.7));
  }
  return buckets.map((v, i) => (i % 2 === 0 ? v : -v));
}

type LoadPhase = { phase: "loading" } | { phase: "ready"; graph: OpGraph } | { phase: "error"; message: string };

/** A song is code (docs/formats.md § code as the source of truth): `<name>.mus.tsx`, `.mus.py` or `.mus.rs`. */
const CODE_SONG = /\.mus\.(tsx|jsx|py|rs)$/i;
const stem = (name: string) => (CODE_SONG.test(name) ? name.replace(CODE_SONG, "") : name.replace(/\.[^.]+$/, ""));

/** Run a song in the sandbox. An empty file declares nothing yet. */
async function runSong(fileName: string, text: string): Promise<OpGraph> {
  return text.trim() ? (await runInWorker({ path: fileName, source: text, inputs: {} })).graph : emptySong(stem(fileName));
}

/**
 * The MIDI inputs of this browser (Web MIDI). The browser asks the person for access the first time the transport's
 * settings open; the chosen input's note-on and note-off messages reach `onNote`.
 */
function useMidiInputs(onNote: (pitch: number, velocity: number, on: boolean) => void): MidiInputs {
  const [state, setState] = useState<MidiInputs["state"]>("unasked");
  const [inputs, setInputs] = useState<{ id: string; name: string }[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const access = useRef<MIDIAccess | null>(null);
  const note = useRef(onNote);
  note.current = onNote;
  const ask = useCallback(() => {
    const nav = navigator as Navigator & { requestMIDIAccess?: () => Promise<MIDIAccess> };
    if (!nav.requestMIDIAccess) return setState("unsupported");
    setState("asking");
    nav.requestMIDIAccess().then(
      (a) => {
        access.current = a;
        const list = () => setInputs([...a.inputs.values()].map((i) => ({ id: i.id, name: i.name || i.id })));
        list();
        a.onstatechange = list;
        setState("ready");
      },
      () => setState("refused"),
    );
  }, []);
  useEffect(() => {
    const input = selected ? access.current?.inputs.get(selected) : undefined;
    if (!input) return;
    input.onmidimessage = (e: MIDIMessageEvent) => {
      const [status = 0, pitch = 0, velocity = 0] = e.data ?? [];
      const kind = status & 0xf0;
      // A velocity has two decimals in a song's code, as a drawn note's has: the key is heard at the value its take holds.
      if (kind === 0x90 && velocity > 0) note.current(pitch, Math.round((velocity / 127) * 100) / 100, true);
      else if (kind === 0x80 || (kind === 0x90 && velocity === 0)) note.current(pitch, 0, false);
    };
    return () => {
      input.onmidimessage = null;
    };
  }, [selected, state]);
  return { state, inputs, selected, ask, select: setSelected };
}

/** Musical typing (GarageBand): the home row plays C to C an octave up, the row above it the black keys. */
const TYPING: Record<string, number> = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12 };

/** The icon of each operation of the arrangement's strip (those that read the whole song). */
const EXPORT_ICONS: Record<string, (typeof Icons)[keyof typeof Icons]> = {
  exportMidi: Icons.Download,
  renderPicture: Icons.Image,
  renderAudio: Icons.Waveform,
  describe: Icons.Doc,
  perform: Icons.List,
  analyze: Icons.Chart,
  compare: Icons.Scale,
  separate: Icons.Layers,
  reconstruct: Icons.Sparkles,
};

export default function MusicEditor(props: EditorSurfaceProps) {
  const { fileName, onClose, readSibling, writeSibling, watchFile } = props;
  const [load, setLoad] = useState<LoadPhase>({ phase: "loading" });
  // The file is the source of truth: it is opened here, and the studio shows and edits it through `graphRef`/`showRef`.
  const graphRef = useRef<OpGraph | null>(null);
  const showRef = useRef<(g: OpGraph) => void>(() => {});
  const songName = stem(fileName);
  const code = useCodeSession<OpGraph>({
    enabled: true,
    fileName,
    untitled: props.untitled,
    saveNew: (text) => props.onSave(text, "text/plain"),
    nameNew: props.nameDocument,
    read: readSibling,
    ...(writeSibling ? { write: writeSibling } : {}),
    ...(watchFile ? { watchFile } : {}),
    // A song's structure (its sections and players) is shown as the tracks it plays.
    run: async (text) => expandSong(await runSong(fileName, text)),
    writeBack: (text, before, after) => writeBackSong(text, before, after, songName, { language: sourceLanguage(fileName) ?? undefined }),
    adopt: adoptSongIds,
    same: (a, b) => songMeaning(a) === songMeaning(b),
    shown: () => graphRef.current,
    show: (g) => showRef.current(g),
  });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const graph = await code.open();
        if (alive) setLoad({ phase: "ready", graph });
      } catch (err) {
        if (alive) setLoad({ phase: "error", message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      alive = false;
    };
    // One code session per mount, whatever the file is named; `code` changes each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code.session]);

  if (load.phase === "error") return <FallbackShell fileName={fileName} onClose={onClose} message={load.message} />;
  if (load.phase === "loading") return <FallbackShell fileName={fileName} onClose={onClose} loading />;
  return <MusicEditorInner {...props} initial={load.graph} code={code} graphRef={graphRef} showRef={showRef} />;
}

function MusicEditorInner(
  props: EditorSurfaceProps & {
    initial: OpGraph;
    code: CodeSessionState<OpGraph>;
    graphRef: { current: OpGraph | null };
    showRef: { current: (g: OpGraph) => void };
  },
) {
  const { fileId, fileName, canEdit: hostCanEdit, onRename, onClose, initial, readFileById, readSibling, writeSibling, listFiles, runGenModel, genModels, onOpenPart } = props;
  // A song is edited by writing the file itself.
  const canEdit = hostCanEdit && !!props.writeSibling;
  const songName = stem(fileName);
  const t = useTranslations("editors.music.musicEditor");
  const root = useRef<HTMLDivElement>(null);
  const [graph, setGraph] = useState<OpGraph>(initial);
  const [sel, setSel] = useState<Selection>(null);
  const [rightTab, setRightTab] = useState("inspector");
  const [zoom, setZoom] = useState(1);
  const [editorOpen, setEditorOpen] = useState(true);
  // The piano roll's share of the canvas height.
  const [editorShare, setEditorShare] = useState(0.55);
  const [area, setArea] = useState<"arrange" | "header" | "piano" | "ruler" | "audio" | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [octave, setOctave] = useState(0);
  const { engine, transport } = useMusicEngine();
  // A song names its sound files by path from its folder: the engine reads them beside the file.
  useEffect(() => {
    engine?.setLoader((src) => readSibling(src));
  }, [engine, readSibling]);

  // ── The file is the source of truth. Each edit is written into it when the gesture ends (a drag at pointer up, a
  // typed value after a pause), then the file runs again. An edit the file cannot say (a note made by `.map`, a
  // computed value) is refused where it is made, with the reason. A change to the file from elsewhere is read and played.
  const code = props.code;
  if (props.graphRef.current === null) props.graphRef.current = initial;
  const graphRef = props.graphRef as { current: OpGraph };
  const show = useCallback(
    (g: OpGraph) => {
      graphRef.current = g;
      setGraph(g);
    },
    [graphRef],
  );
  props.showRef.current = show;
  useCodeWatch(code.session, true);
  const codePending = useRef(0);
  const [codeBusy, setCodeBusy] = useState(false);
  const writeCode = useCallback(
    (next: OpGraph) => {
      codePending.current++;
      setCodeBusy(true);
      code.edited(next);
      void code.settled().then(() => {
        if (--codePending.current === 0) setCodeBusy(false);
      });
    },
    [code],
  );
  const pressed = useRef(false);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unwritten = useRef(false);
  const flush = useCallback(() => {
    if (flushTimer.current) clearTimeout(flushTimer.current);
    flushTimer.current = null;
    if (!unwritten.current) return;
    unwritten.current = false;
    writeCode(graphRef.current);
  }, [writeCode, graphRef]);
  useEffect(() => {
    const down = () => void (pressed.current = true);
    const up = () => {
      pressed.current = false;
      flush();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      flush();
    };
  }, [flush]);

  // Undo history: one step per written edit (a whole drag is one step).
  const past = useRef<OpGraph[]>([]);
  const future = useRef<OpGraph[]>([]);
  const [, setHistoryTick] = useState(0);
  const mutate = useCallback(
    (fn: (g: OpGraph) => OpGraph) => {
      const next = fn(graphRef.current);
      if (next === graphRef.current) return;
      // What the code cannot say is refused before the edit is taken.
      if (code.refusal(next)) return;
      if (!unwritten.current) {
        past.current.push(graphRef.current);
        if (past.current.length > 200) past.current.shift();
        future.current = [];
        setHistoryTick((n) => n + 1);
      }
      show(next);
      unwritten.current = true;
      if (flushTimer.current) clearTimeout(flushTimer.current);
      if (!pressed.current) flushTimer.current = setTimeout(flush, 250);
    },
    [code, show, flush, graphRef],
  );
  const travel = useCallback(
    (from: { current: OpGraph[] }, to: { current: OpGraph[] }) => {
      flush();
      const g = from.current.pop();
      if (!g) return;
      to.current.push(graphRef.current);
      show(g);
      writeCode(g);
      setHistoryTick((n) => n + 1);
    },
    [flush, show, writeCode, graphRef],
  );
  const undo = useCallback(() => travel(past, future), [travel]);
  const redo = useCallback(() => travel(future, past), [travel]);

  // Generated audio lands as a sample track (the graph dock's GenNodes).
  const genRegistry = useMemo(() => registerGenNodes(musicRegistry, genModels ?? [], ["audio"]), [genModels]);
  const runNode = useCallback(
    async (node: GraphNode) => {
      if (!runGenModel) return;
      const modelId = genNodeModelId(node.type);
      if (!modelId) return;
      const inputs = await resolveGenNodeInputs(node, graph, genRegistry, (id) => readFileById?.(id) ?? Promise.resolve(null));
      const res = await runGenModel({ modelId, inputs: inputs as Record<string, string | number | boolean | undefined> });
      if (!res) return;
      const url = `/platform/v1/app/drive/${res.file.id}/content`;
      mutate((g) => {
        const t = addAudioTrack(g, { name: res.file.name });
        const g2 = addAudioClip(t.graph, t.trackId, { name: res.file.name, url, fileId: res.file.id }).graph;
        return setLiterals(g2, node.id, { [GEN_NODE_PROVENANCE_KEY]: genOutputRecord(res.file.id) });
      });
    },
    [runGenModel, readFileById, graph, genRegistry, mutate],
  );
  usePublishEditorGraph({ id: `music:${graph.id}`, title: "Music", graph, mutate, registry: genRegistry, evaluate: musicEvaluate, audioToWaveform, runNode });

  const tracks = useMemo(() => listTracks(graph), [graph]);
  const song = useMemo(() => masterParams(graph), [graph]);
  const bar = beatsPerBar(song.timeSig);
  const [arrangeTool, setArrangeTool] = useToolOptions(ARRANGE_TOOL);
  const arrangeGrid = arrangeGridBeats(arrangeTool.grid, bar);
  const selectedTrack = trackOf(tracks, sel);
  // The piano roll shows the selected MIDI clip, or the selected track's first clip.
  const selectedClip = clipOfSelection(sel);
  const editorClip = (selectedClip && !isAudioClip(graph, selectedClip) ? selectedClip : null) ?? (sel?.kind === "track" ? (selectedTrack?.clipIds[0] ?? null) : null);

  // ── sound files: the ones beside the song (the Library offers them), and the shape of each one the song plays ──
  const [soundFiles, setSoundFiles] = useState<string[]>([]);
  const refreshSounds = useCallback(async () => {
    const all = (await listFiles?.("project").catch(() => [])) ?? [];
    setSoundFiles(all.map((m) => m.id).filter((id) => SOUND_FILE.test(id)).sort().slice(0, 200));
  }, [listFiles]);
  useEffect(() => {
    void refreshSounds();
  }, [refreshSounds]);
  const [shapes, setShapes] = useState<Record<string, SoundShape>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!engine) return;
    for (const tv of tracks)
      for (const id of tv.audioClipIds) {
        const src = (graph.nodes[id]?.inputs.src as string | undefined) ?? "";
        if (!src || asked.current.has(src)) continue;
        asked.current.add(src);
        engine.soundFile(src).then(
          (shape) => setShapes((m) => ({ ...m, [src]: shape })),
          () => asked.current.delete(src),
        );
      }
  }, [engine, tracks, graph]);
  const editorTrack = editorClip ? tracks.find((tv) => tv.clipIds.includes(editorClip)) : undefined;

  // ── the song as the sound kernel plays it (`performanceOf`: each track a part, named by its track's id), given to
  // the engine at every edit. The engine plays on: an edit is heard with no restart. A song that cannot be performed
  // (a bus that is not declared, an instrument that names no kind) says why above the arrangement, and the song
  // before it plays on. A looping audio clip repeats over its file's length, known once the file is read.
  const mediaSeconds = useMemo(() => Object.fromEntries(Object.entries(shapes).map(([src, shape]) => [src, shape.duration])), [shapes]);
  const [unsound, setUnsound] = useState<string | null>(null);
  useEffect(() => {
    if (!engine) return;
    try {
      engine.setSong(performanceOf(graph, { mediaSeconds }), masterParams(graph));
      setUnsound(null);
    } catch (error) {
      setUnsound(error instanceof Error ? error.message : String(error));
    }
  }, [engine, graph, mediaSeconds]);

  // Deixis: what is under a gesture, as op-graph nodes ("the `Bass` track"), not as a screen region.
  const describeNode = useCallback(
    (id: string, kind: string) => {
      const node = graph.nodes?.[id];
      const name = typeof literals(node).name === "string" ? (literals(node).name as string) : undefined;
      return { node: id, label: name ?? node?.type ?? id, kind };
    },
    [graph],
  );
  usePublishDeixisPicker(`music:${fileId}`, (region) => {
    const clips = pickDomTargets(region, { selector: "[data-clip]", toTarget: (el) => ((el as HTMLElement).dataset.clip ? describeNode((el as HTMLElement).dataset.clip!, "clip") : null) });
    if (clips.length) return clips;
    const lanes = pickDomTargets(region, { selector: "[data-track]", toTarget: (el) => ((el as HTMLElement).dataset.track ? describeNode((el as HTMLElement).dataset.track!, "track") : null) });
    if (lanes.length) return lanes;
    if (!sel) return [];
    if (sel.kind === "master") return [{ path: "master", label: "master bus", kind: "master" }];
    return [describeNode(sel.kind === "note" ? sel.clipId : sel.id, sel.kind === "note" ? "clip" : sel.kind)];
  });

  // The first clip is selected when a song opens, so its notes are in view.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || sel) return;
    const first = tracks[0];
    if (!first) return;
    opened.current = true;
    setSel(first.clipIds[0] ? { kind: "clip", id: first.clipIds[0] } : { kind: "track", id: first.trackId });
  }, [tracks, sel]);

  // A new song is named at its first save; a saved one is written as each edit is made.
  const doSave = useCallback(async () => {
    flush();
    return code.save();
  }, [code, flush]);

  // ── edits the commands make ──
  const newTrack = useCallback(() => {
    if (!canEdit) return;
    mutate((g) => {
      const { graph: g2, trackId } = addTrack(g);
      const clip = listTracks(g2).find((x) => x.trackId === trackId)?.clipIds[0];
      queueMicrotask(() => {
        setSel(clip ? { kind: "clip", id: clip } : { kind: "track", id: trackId });
        setEditorOpen(true);
      });
      return g2;
    });
  }, [canEdit, mutate]);

  const deleteSelection = useCallback(() => {
    if (!canEdit || !sel) return;
    if (sel.kind === "note") {
      mutate((g) => removeNote(g, sel.clipId, sel.id));
      setSel({ kind: "clip", id: sel.clipId });
    } else if (sel.kind === "clip") {
      const owner = trackOf(tracks, sel);
      mutate((g) => removeClip(g, sel.id));
      setSel(owner ? { kind: "track", id: owner.trackId } : null);
    } else if (sel.kind === "effect") {
      const owner = trackOf(tracks, sel);
      mutate((g) => removeEffect(g, sel.id));
      setSel(owner ? { kind: "track", id: owner.trackId } : null);
    } else if (sel.kind === "track") {
      mutate((g) => removeTrack(g, sel.id));
      if (armed === sel.id) setArmed(null);
      setSel(null);
    }
  }, [canEdit, sel, tracks, mutate, armed]);

  const duplicateSelection = useCallback(() => {
    if (!canEdit || !sel) return;
    if (sel.kind === "note") {
      const n = clipParams(graphRef.current, sel.clipId)?.notes.find((x) => x.id === sel.id);
      if (!n) return;
      mutate((g) => {
        const { graph: g2, noteId } = addNote(g, sel.clipId, { pitch: n.pitch, start: n.start + n.dur, dur: n.dur, vel: n.vel });
        queueMicrotask(() => setSel({ kind: "note", clipId: sel.clipId, id: noteId }));
        return g2;
      });
    } else if (sel.kind === "clip") {
      const c = clipParams(graphRef.current, sel.id);
      const owner = trackOf(tracks, sel);
      if (!c || !owner) return;
      mutate((g) => {
        const { graph: g2, clipId } = addClip(g, owner.trackId, { start: c.start + c.length, length: c.length, name: `${owner.track.name} ${owner.clipIds.length + 1}` });
        if (!clipId) return g;
        queueMicrotask(() => setSel({ kind: "clip", id: clipId }));
        return setClipParams(setClipNotes(g2, clipId, c.notes.map((x) => ({ ...x, id: newNoteId() }))), clipId, { loop: !!c.loop });
      });
    }
  }, [canEdit, sel, tracks, mutate, graphRef]);

  /** A sound file on the song at the playhead: on the selected audio track, else on a new one named after it. */
  const placeSound = useCallback(
    async (src: string) => {
      if (!canEdit || !engine) return;
      let duration: number | undefined;
      try {
        const shape = await engine.soundFile(src);
        asked.current.add(src);
        setShapes((m) => ({ ...m, [src]: shape }));
        duration = shape.duration;
      } catch {
        duration = undefined;
      }
      const at = snap(transport.positionBeats, arrangeGrid);
      mutate((g) => {
        let g2 = g;
        let trackId = selectedTrack?.playerId ? selectedTrack.trackId : null;
        if (!trackId) {
          const made = addAudioTrack(g2, { name: stemOf(src) });
          g2 = made.graph;
          trackId = made.trackId;
        }
        const { graph: g3, clipId } = addAudioClip(g2, trackId, { name: stemOf(src), src, start: at, ...(duration !== undefined ? { durationSeconds: duration } : {}) });
        if (clipId) queueMicrotask(() => setSel({ kind: "clip", id: clipId }));
        return g3;
      });
    },
    [canEdit, engine, transport.positionBeats, arrangeGrid, mutate, selectedTrack],
  );
  const newSampler = useCallback(
    (src: string) => {
      if (!canEdit) return;
      mutate((g) => {
        const { graph: g2, trackId } = addSamplerTrack(g, { name: stemOf(src), src });
        const clip = listTracks(g2).find((x) => x.trackId === trackId)?.clipIds[0];
        queueMicrotask(() => {
          setSel(clip ? { kind: "clip", id: clip } : { kind: "track", id: trackId });
          setEditorOpen(true);
        });
        return g2;
      });
    },
    [canEdit, mutate],
  );
  // Import audio…: a file from the computer is written beside the song (`<song>.assets/<name>`), so the code names it.
  const fileInput = useRef<HTMLInputElement>(null);
  const importAudio = useCallback(async (file: File) => {
    if (!writeSibling) return;
    const path = `${songName}.assets/${file.name}`;
    await writeSibling(path, new Uint8Array(await file.arrayBuffer()), file.type || undefined);
    await refreshSounds();
    await placeSound(path);
  }, [writeSibling, songName, refreshSounds, placeSound]);
  const canImport = canEdit && !!writeSibling;

  const armTrack = useCallback((trackId: string) => setArmed((a) => (a === trackId ? null : trackId)), []);
  const toggleRecord = useCallback(() => {
    if (!canEdit || !engine) return;
    if (recording) return setRecording(false);
    // Recording needs an armed track: the selected one, else the first that plays an instrument.
    if (!armed) {
      const target = selectedTrack?.instrumentId ? selectedTrack : tracks.find((x) => x.instrumentId);
      if (!target) return;
      setArmed(target.trackId);
    }
    setRecording(true);
    if (!engine.isPlaying()) engine.play();
  }, [canEdit, engine, recording, armed, selectedTrack, tracks]);
  useEffect(() => {
    if (!transport.playing && recording) setRecording(false);
  }, [transport.playing, recording]);

  // ── musical typing on the armed track; with Record on and the transport running, each note is written into a clip ──
  const held = useRef(new Map<string, { pitch: number; at: number; note?: number }>());
  const [noteTool] = useToolOptions(NOTE_TOOL);
  const noteGrid = GRID_BEATS[noteTool.grid];
  const live = useRef({ armed, recording, octave, tracks, transport, engine, song, bar, noteGrid });
  live.current = { armed, recording, octave, tracks, transport, engine, song, bar, noteGrid };
  const record = useCallback(
    (pitch: number, from: number, to: number, vel = TYPED_VELOCITY) => {
      const { armed: trackId, song: s, bar: b, noteGrid: step } = live.current;
      const tv = live.current.tracks.find((x) => x.trackId === trackId);
      if (!tv) return;
      // A played note lands on the note tool's grid, as a drawn one does.
      const { start: at, length: dur } = takeSpan(from, to, step, s.bars * b);
      mutate((g) => {
        const clips = listTracks(g).find((x) => x.trackId === trackId)?.clipIds ?? [];
        const params = clips.map((id) => ({ id, p: clipParams(g, id)! })).filter((c) => c.p);
        let target = params.find((c) => at >= c.p.start && at < c.p.start + c.p.length);
        let g2 = g;
        if (!target) {
          // A clip that ends in the bar before the note grows to take it; else a new clip of one bar starts there.
          const grow = params.find((c) => c.p.start + c.p.length <= at && c.p.start + c.p.length > at - b);
          if (grow) {
            g2 = setClipParams(g2, grow.id, { length: Math.ceil((at + dur - grow.p.start) / b) * b });
            target = { id: grow.id, p: clipParams(g2, grow.id)! };
          } else {
            const start = Math.floor(at / b) * b;
            const made = addClip(g2, trackId!, { start, length: b, name: `${tv.track.name} ${clips.length + 1}` });
            if (!made.clipId) return g;
            g2 = made.graph;
            target = { id: made.clipId, p: clipParams(g2, made.clipId)! };
          }
        }
        const clip = target.id;
        // The take's clip comes into the piano roll.
        queueMicrotask(() => setSel((cur) => (clipOfSelection(cur) === clip ? cur : { kind: "clip", id: clip })));
        return addNote(g2, clip, { pitch, start: at - target.p.start, dur, vel }).graph;
      });
    },
    [mutate],
  );
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const l = live.current;
      if (!l.armed || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || !ownsKeys(root.current)) return;
      const key = e.key.toLowerCase();
      if (key === "z" || key === "x") {
        e.preventDefault();
        e.stopPropagation();
        setOctave((o) => Math.max(-3, Math.min(3, o + (key === "z" ? -1 : 1))));
        return;
      }
      const semis = TYPING[key];
      if (semis === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || held.current.has(key)) return;
      const pitch = 60 + l.octave * 12 + semis;
      // The key sounds the armed track's instrument until it is let go, at the velocity its take is written with.
      const sounds = l.tracks.find((x) => x.trackId === l.armed)?.instrument;
      const note = sounds ? l.engine?.noteOn({ part: l.armed }, pitch, TYPED_VELOCITY) : undefined;
      held.current.set(key, { pitch, at: l.transport.positionBeats, ...(note === undefined ? {} : { note }) });
    };
    const up = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const h = held.current.get(key);
      if (!h) return;
      held.current.delete(key);
      const l = live.current;
      if (h.note !== undefined) l.engine?.noteOff(h.note);
      if (l.recording && l.transport.playing) record(h.pitch, h.at, l.transport.positionBeats);
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  }, [record]);

  // ── a MIDI keyboard plays the armed track; with Record on, its notes are written as typed ones are ──
  const midiHeld = useRef(new Map<number, HeldNote>());
  const midi = useMidiInputs((pitch, velocity, on) => {
    const { armed: part, engine: sounds } = live.current;
    const plays = !!live.current.tracks.find((x) => x.trackId === part)?.instrument;
    playNote(
      {
        audition: (p, v) => {
          if (!plays || !part || !sounds) return;
          const note = sounds.noteOn({ part }, p, v);
          return () => sounds.noteOff(note);
        },
        record: (p, from, to, v) => {
          if (live.current.armed) record(p, from, to, v);
        },
        playhead: () => live.current.transport.positionBeats,
        taking: () => !!(live.current.armed && live.current.recording && live.current.transport.playing),
        held: midiHeld.current,
      },
      { pitch, velocity, on },
    );
  });

  // ── the declared operations (operations.ts): their op panels sit in the piano roll's header; the palette opens them ──
  const exportFile = props.onExportFile ?? props.onExport;
  const opCtx = useMemo<MusicOperationContext>(
    () => ({
      graph: () => graphRef.current,
      edit: (next) => mutate(() => next),
      name: () => songName,
      picture: async (options) => {
        const { canvas, width, height } = drawSongPicture(decodeMusic(graphRef.current), options, (w, h) => {
          const el = document.createElement("canvas");
          el.width = w;
          el.height = h;
          return { canvas: el, context: el.getContext("2d")! };
        });
        const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
        if (!blob) throw new Error("the browser made no PNG");
        return { png: new Uint8Array(await blob.arrayBuffer()), width, height };
      },
      // Written beside the song, under a free name.
      deliver: async (file) => {
        const made = await exportFile(file.bytes, file.name, file.contentType);
        const name = made?.name ?? file.name;
        toastSuccess(t("exported", { name }));
        return { name, bytes: file.bytes.byteLength, tracks: file.tracks };
      },
      // A sound file beside the song, decoded by the browser (an analysis or a comparison reads one).
      ...(engine ? { sound: (path: string) => engine.sound(path) } : {}),
    }),
    [graphRef, mutate, songName, exportFile, t, engine],
  );
  // The song's render runs in the engine's worker, off this thread, and says how far it is. It is the `renderAudio`
  // operation's own code (sound.ts) there; what it makes is handed over here as the operation hands it over.
  const [rendering, setRendering] = useState<number | null>(null);
  // An operation that answers data (describe, perform, analyze, compare) also writes its answer beside the song, as
  // an export is written: the studio has no panel that shows data (result-files.ts).
  const operations = useMemo<readonly MusicOperation[]>(
    () =>
      MUSIC_OPERATIONS.map((op) =>
        op.id !== "renderAudio" || !engine
          ? writesResult(op)
          : {
              ...op,
              run: async (params, ctx) => {
                setRendering(0);
                try {
                  const { files, facts } = await engine.renderAudio(ctx.graph(), params, ctx.name(), setRendering);
                  const made = [];
                  for (const file of files) made.push({ file: file.name, ...((await ctx.deliver({ name: file.name, contentType: "audio/wav", bytes: file.bytes, tracks: (facts.parts as string[]).length })) as object) });
                  return { ...made[0], ...facts, ...(made.length > 1 ? { stems: made.slice(1) } : {}) };
                } finally {
                  setRendering(null);
                }
              },
            },
      ),
    [engine],
  );
  const pick = useMemo<PickContext>(
    () => ({
      clip: {
        value: () => editorClip ?? undefined,
        options: () => tracks.flatMap((tv) => tv.clipIds.map((id) => ({ value: id, label: `${tv.track.name} · ${clipParams(graph, id)?.name ?? id}` }))),
      },
      note: { value: () => (sel?.kind === "note" ? [sel.id] : undefined) },
    }),
    [editorClip, tracks, graph, sel],
  );
  const full = useFullKeys("");
  // A note edit's panel is in the piano roll's header (it acts on the clip shown there); an export's is in the
  // arrangement's strip (it reads the whole song).
  const noteOps = operations.filter((op) => !op.readOnly);
  const exportOps = operations.filter((op) => op.readOnly);
  const openOperation = useCallback((op: MusicOperation) => {
    if (!op.readOnly) setEditorOpen(true);
    // After the piano roll is drawn: its header holds the panel's button.
    setTimeout(() => openOpPanel(root.current, op.id), 0);
  }, []);
  const declared = useDeclaredCommands({ operations, ctx: opCtx, open: openOperation });
  const opButton = (op: MusicOperation, key?: string | null) => (
    <span key={op.id} data-operation-button={op.id}>
      <OpPanel
        id={op.id}
        label={full(op.label)}
        // The arrangement's strip shares its row with the arrange tool's options: its operations are icons, named
        // by their tooltips, or eight words of buttons left the options no room.
        icon={op.readOnly ? ((Icon) => <Icon className="h-4 w-4" />)(EXPORT_ICONS[op.id] ?? Icons.Tools) : undefined}
        title={full.raw(op.label.replace(/\.label$/, ".description"))}
        render={(close) => <OperationPanelBody key={key} op={op} ctx={opCtx} pick={pick} onDone={close} />}
      />
    </span>
  );
  const opButtons = "flex shrink-0 items-center gap-1 [&_button.active]:bg-accent-soft [&_button]:h-6 [&_button]:rounded-sm [&_button]:px-2 [&_button:hover]:bg-panel-3";
  const moveTrack = useCallback(
    (dir: -1 | 1) => {
      if (!canEdit || !selectedTrack) return;
      const order = tracks.map((x) => x.trackId);
      const i = order.indexOf(selectedTrack.trackId);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= order.length) return;
      [order[i], order[j]] = [order[j]!, order[i]!];
      mutate((g) => reorderTracks(g, order));
    },
    [canEdit, selectedTrack, tracks, mutate],
  );

  // ── commands: the keys, Ctrl+K and the shell's palette reach the same handlers ──
  const g = { transport: t("groups.transport"), edit: t("groups.edit"), track: t("groups.track"), view: t("groups.view") };
  const commands: StudioCommand[] = [
    { id: "transport.play", label: transport.playing ? t("commands.pause") : t("commands.play"), group: g.transport, keywords: "space start", run: () => (transport.playing ? engine?.pause() : engine?.play()) },
    { id: "transport.stop", label: t("commands.stop"), group: g.transport, run: () => engine?.stop() },
    { id: "transport.record", label: t("commands.record"), group: g.transport, shortcut: "R", enabled: canEdit, run: toggleRecord },
    { id: "transport.metronome", label: t("commands.metronome"), group: g.transport, shortcut: "K", keywords: "click", run: () => engine?.setMetronome(!transport.metronome) },
    { id: "transport.cycle", label: t("commands.cycle"), group: g.transport, shortcut: "C", keywords: "loop repeat range", run: () => engine?.setLoop(!transport.loop) },
    { id: "edit.undo", label: t("commands.undo"), group: g.edit, shortcut: "Mod+Z", enabled: canEdit && past.current.length > 0, run: undo },
    { id: "edit.redo", label: t("commands.redo"), group: g.edit, shortcut: "Mod+Shift+Z", enabled: canEdit && future.current.length > 0, run: redo },
    { id: "edit.delete", label: t("commands.delete"), group: g.edit, shortcut: "Delete", enabled: canEdit && !!sel && sel.kind !== "master", run: deleteSelection },
    { id: "edit.delete-back", label: t("commands.delete"), group: g.edit, shortcut: "Backspace", palette: false, enabled: canEdit && !!sel && sel.kind !== "master", run: deleteSelection },
    { id: "edit.duplicate", label: t("commands.duplicate"), group: g.edit, shortcut: "Mod+D", enabled: canEdit && (sel?.kind === "clip" || sel?.kind === "note") && !isAudioClip(graph, selectedClip), run: duplicateSelection },
    // Quantize and Transpose open their panels (Q: Quantize); a song with no MIDI clip in the piano roll has none.
    ...declared.map((c) =>
      exportOps.some((op) => c.id === `operation.${op.id}`)
        ? { ...c, keywords: "save file mid png image" }
        : { ...c, enabled: canEdit && !!editorClip, ...(c.id === "operation.quantize" ? { shortcut: "Q", keywords: "grid snap timing" } : {}) },
    ),
    { id: "track.import-audio", label: t("commands.importAudio"), group: g.track, keywords: "sound file wav sample", enabled: canImport, run: () => fileInput.current?.click() },
    { id: "track.up", label: t("commands.moveTrackUp"), group: g.track, enabled: canEdit && !!selectedTrack && tracks[0]?.trackId !== selectedTrack.trackId, run: () => moveTrack(-1) },
    { id: "track.down", label: t("commands.moveTrackDown"), group: g.track, enabled: canEdit && !!selectedTrack && tracks.at(-1)?.trackId !== selectedTrack.trackId, run: () => moveTrack(1) },
    { id: "track.add", label: t("commands.addTrack"), group: g.track, shortcut: "Mod+Shift+T", enabled: canEdit, run: newTrack },
    { id: "track.arm", label: t("commands.arm"), group: g.track, enabled: canEdit && !!selectedTrack?.instrumentId, run: () => selectedTrack && armTrack(selectedTrack.trackId) },
    { id: "view.editor", label: editorOpen ? t("commands.hideEditor") : t("commands.showEditor"), group: g.view, shortcut: "Mod+E", keywords: "piano roll notes", run: () => setEditorOpen((o) => !o) },
    { id: "view.inspector", label: t("panels.inspector"), group: g.view, run: () => setRightTab("inspector") },
    { id: "view.mixer", label: t("panels.mixer"), group: g.view, run: () => setRightTab("mixer") },
    { id: "view.library", label: t("panels.library"), group: g.view, run: () => setRightTab("library") },
  ];
  const commandSet = useCommands(commands, { scope: root });

  // ── zoom of the arrangement (status bar, +/−) ──
  const arrangeBox = useRef<HTMLDivElement>(null);
  const totalBeats = song.bars * bar;
  const fit = () => {
    const w = arrangeBox.current?.clientWidth ?? 0;
    if (w > HEADER_W) setZoom(Math.max(0.1, Math.min(8, (w - HEADER_W - 16) / (totalBeats * PX_PER_BEAT))));
  };
  const onZoomStep = useCallback((dir: 1 | -1) => setZoom((z) => Math.max(0.1, Math.min(8, dir > 0 ? z * 1.25 : z / 1.25))), []);

  // ── the split between the arrangement and the piano roll ──
  const column = useRef<HTMLDivElement>(null);
  const resizing = useRef(false);
  const onSplitDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    resizing.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onSplitMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = column.current?.getBoundingClientRect();
    if (resizing.current && box) setEditorShare(Math.max(0.2, Math.min(0.85, (box.bottom - e.clientY) / box.height)));
  };

  // ── the hint line: what the pointer can do where it is ──
  const hints: Hint[] = armed
    ? [
        { keys: "A–K", text: t("hints.play") },
        { keys: "Z X", text: t("hints.octave", { octave: 4 + octave }) },
        { keys: "R", text: recording ? t("hints.stopRecording") : t("hints.record") },
      ]
    : area === "piano"
      ? [
          { keys: t("keys.click"), text: t("hints.drawNote") },
          { keys: t("keys.drag"), text: t("hints.moveNote") },
          { keys: t("keys.dragEdge"), text: t("hints.noteLength") },
          { keys: "Alt", text: t("hints.offGrid") },
          { keys: t("keys.dragAcross"), text: t("hints.velocityLine") },
        ]
      : area === "ruler"
        ? [
            { keys: t("keys.dragTop"), text: t("hints.cycleRange") },
            { keys: "C", text: t("hints.cycle") },
            { keys: t("keys.click"), text: t("hints.playhead") },
          ]
      : area === "audio"
        ? [
            { keys: t("keys.drag"), text: t("hints.moveClip") },
            { keys: t("keys.dragLeftEdge"), text: t("hints.trim") },
            { keys: t("keys.drag"), text: t("hints.clipLength") },
          ]
      : area === "header"
        ? [
            { keys: t("keys.doubleClick"), text: t("hints.rename") },
            { keys: t("keys.clickStripe"), text: t("hints.colour") },
          ]
        : tracks.length
          ? [
              { keys: t("keys.doubleClick"), text: t("hints.addClip") },
              { keys: t("keys.drag"), text: t("hints.moveClip") },
              { keys: t("keys.drag"), text: t("hints.clipLength") },
              { keys: t("keys.space"), text: t("hints.playStop") },
            ]
          : [{ keys: showShortcut("Mod+Shift+T"), text: t("hints.firstTrack") }];

  const right =
    rightTab === "mixer" ? (
      <Mixer tracks={tracks} master={song} sel={sel} setSel={setSel} mutate={mutate} canEdit={canEdit} engine={engine} playing={transport.playing} />
    ) : rightTab === "library" ? (
      <Library
        tracks={tracks}
        track={selectedTrack}
        mutate={mutate}
        setSel={setSel}
        canEdit={canEdit}
        engine={engine}
        sounds={soundFiles}
        {...(canImport ? { onImport: () => fileInput.current?.click() } : {})}
        onPlace={(src) => void placeSound(src)}
        onSampler={newSampler}
      />
    ) : (
      <Inspector
        graph={graph}
        tracks={tracks}
        sel={sel}
        setSel={setSel}
        mutate={mutate}
        canEdit={canEdit}
        engine={engine}
        params={numericGraphInputs(graph)}
        actions={[
          ...((sel?.kind === "clip" || sel?.kind === "note") && !isAudioClip(graph, selectedClip) ? [{ id: "duplicate", label: t("commands.duplicate"), icon: <KitIcon.Duplicate />, run: duplicateSelection }] : []),
          ...(sel && sel.kind !== "master" ? [{ id: "delete", label: t(`deleteWhat.${sel.kind}`), icon: <KitIcon.Trash />, run: deleteSelection }] : []),
        ]}
      />
    );

  const noteCount = tracks.reduce((n, tv) => n + tv.clipIds.reduce((m, c) => m + (clipParams(graph, c)?.notes.length ?? 0), 0), 0);

  return (
    <div ref={root} className="relative flex h-full min-h-0 flex-col" data-music-studio="" data-op-root="">
      <FocusFrame
        fileName={fileName}
        kind={t("kind")}
        onExit={onClose}
        onRename={canEdit ? onRename : undefined}
        onSave={canEdit ? () => void doSave() : undefined}
        saveState={codeBusy ? "saving" : "saved"}
        canSave={canEdit}
        onUndo={canEdit ? undo : undefined}
        onRedo={canEdit ? redo : undefined}
        canUndo={past.current.length > 0}
        canRedo={future.current.length > 0}
        toolbar={
          <Transport
            engine={engine}
            transport={transport}
            master={song}
            mutate={mutate}
            canEdit={canEdit}
            recording={recording}
            onRecord={toggleRecord}
            scope={root}
            onZoom={onZoomStep}
            midi={midi}
          />
        }
        rightTabs={[
          { id: "inspector", label: t("panels.inspector"), icon: "sliders" },
          { id: "mixer", label: t("panels.mixer"), icon: "mixer" },
          { id: "library", label: t("panels.library"), icon: "library" },
        ]}
        rightActiveTab={rightTab}
        onRightTabChange={setRightTab}
        right={right}
        status={
          <StatusBar
            zoom={{ value: zoom, onChange: setZoom, onFit: fit, presets: DEFAULT_ZOOM_PRESETS, min: 0.1, max: 8 }}
            hints={hints}
            facts={[
              t("facts.tracks", { count: tracks.length }),
              t("facts.notes", { count: noteCount }),
              `${song.bars} ${t("facts.bars")} · ${song.timeSig.num}/${song.timeSig.den}`,
            ]}
          />
        }
      >
        <div ref={column} className="bg-canvas flex h-full min-h-0 flex-col">
          <CodeSourceBanners
            file={fileName}
            problem={code.problem}
            blocked={code.blocked}
            {...(onOpenPart ? { onOpen: () => onOpenPart(fileId, "code") } : {})}
            onDismissProblem={code.dismissProblem}
            onDismissBlocked={code.dismissBlocked}
          />
          {(() => {
            // One line for what does not sound, by what is nearest to the person: the song as written, then the
            // engine's own word, then the load.
            const problem = transport.problem;
            const line = unsound
              ? t("problem.refused", { message: unsound })
              : problem && "missing" in problem
                ? t("problem.missing", { files: problem.missing.join(", ") })
                : problem && "refused" in problem
                  ? t("problem.refused", { message: problem.refused })
                  : problem
                    ? t("problem.silent")
                    : transport.overloaded
                      ? t("problem.overloaded")
                      : null;
            return line ? (
              <div role="alert" data-sound-problem="" className="border-bad bg-panel text-bad shrink-0 border-b px-3 py-1.5 text-xs">
                {line}
              </div>
            ) : null;
          })()}
          {transport.separation && (
            <div role="status" data-separation={transport.separation.ready ? "model" : "none"} className="border-line bg-panel text-text-soft shrink-0 border-b px-3 py-1.5 text-xs">
              {transport.separation.ready
                ? t("separation.model", { reads: transport.separation.reads, slowest: transport.separation.slowestRoundMs, late: transport.separation.late })
                : t("separation.none", { message: transport.separation.failed ?? "" })}
            </div>
          )}
          {rendering !== null && (
            <div role="status" data-rendering="" className="border-line bg-panel text-text-soft shrink-0 border-b px-3 py-1.5 text-xs">
              {t("rendering", { percent: Math.round(rendering * 100) })}
            </div>
          )}
          <div data-arrange-bar="" className="border-line bg-panel flex h-8 shrink-0 items-center border-b pr-1 text-[11.5px]">
            {canEdit ? (
              <ToolOptionsBar tool={ARRANGE_TOOL} value={arrangeTool} onChange={setArrangeTool} lead={<span className="text-muted shrink-0">{full(ARRANGE_TOOL.label)}</span>} />
            ) : (
              <span className="flex-1" />
            )}
            <span className={opButtons}>{exportOps.map((op) => opButton(op))}</span>
          </div>
          <div ref={arrangeBox} className="min-h-0 flex-1" onPointerOver={(e) => {
              const at = e.target as HTMLElement;
              setArea(at.closest("[data-track-header]") ? "header" : at.closest("[data-ruler]") ? "ruler" : at.closest("[data-audio-clip]") ? "audio" : "arrange");
            }} onPointerLeave={() => setArea(null)}>
            <Arrange
              graph={graph}
              tracks={tracks}
              master={song}
              sel={sel}
              setSel={setSel}
              mutate={mutate}
              canEdit={canEdit}
              transport={transport}
              engine={engine}
              pxPerBeat={PX_PER_BEAT * zoom}
              grid={arrangeGrid}
              armed={armed}
              sounds={shapes}
              onArm={armTrack}
              onAddTrack={newTrack}
              onOpenEditor={() => setEditorOpen(true)}
              onZoom={(factor) => setZoom((z) => Math.max(0.1, Math.min(8, z * factor)))}
            />
          </div>
          {editorOpen && editorClip && editorTrack && (
            <>
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label={t("resizeEditor")}
                className="bg-line hover:bg-accent h-px shrink-0 cursor-row-resize"
                style={{ boxShadow: "0 0 0 3px transparent" }}
                onPointerDown={onSplitDown}
                onPointerMove={onSplitMove}
                onPointerUp={() => (resizing.current = false)}
              />
              <div className="shrink-0" style={{ height: `${editorShare * 100}%` }} onPointerEnter={() => setArea("piano")} onPointerLeave={() => setArea(null)}>
                <PianoRoll
                  graph={graph}
                  clipId={editorClip}
                  track={editorTrack}
                  sel={sel}
                  setSel={setSel}
                  mutate={mutate}
                  engine={engine}
                  transport={transport}
                  master={song}
                  canEdit={canEdit}
                  onClose={() => setEditorOpen(false)}
                  actions={
<span className={opButtons}>{noteOps.map((op) => opButton(op, editorClip))}</span>
                  }
                />
              </div>
            </>
          )}
        </div>
      </FocusFrame>
      <ToolSearch commands={commandSet} />
      {canImport && (
        <input
          ref={fileInput}
          type="file"
          accept="audio/*,.wav,.mp3,.ogg,.m4a,.flac"
          hidden
          data-import-audio=""
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void importAudio(f);
          }}
        />
      )}
    </div>
  );
}

function FallbackShell({ fileName, onClose, loading, message }: { fileName: string; onClose: () => void; loading?: boolean; message?: string }) {
  const t = useTranslations("editors.music.musicEditor");
  return (
    <FocusFrame fileName={fileName} kind={t("kind")} onExit={onClose}>
      <div className="bg-canvas grid h-full place-items-center">
        <div className="text-muted flex flex-col items-center gap-3 text-sm">
          {loading ? (
            <LoadingScreen label={t("loading")} />
          ) : (
            <>
              <Icons.Info className="text-bad h-5 w-5" />
              <span>{message ?? t("openError")}</span>
            </>
          )}
        </div>
      </div>
    </FocusFrame>
  );
}
