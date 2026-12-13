// ---------------------------------------------------------------------------
// MIDI synthesizer
// ---------------------------------------------------------------------------
// A lightweight subtractive synth: each instrument is a set of oscillators with
// an ADSR envelope. Used for live preview scheduling and offline export render.
// ---------------------------------------------------------------------------

import { InstrumentId, Project, Track } from "../../types";

interface InstrumentDef {
  name: string;
  oscillators: { type: OscillatorType; detune: number; gain: number }[];
  attack: number;
  decay: number;
  sustain: number; // 0..1
  release: number;
  gain: number;
}

export const INSTRUMENTS: Record<InstrumentId, InstrumentDef> = {
  grandPiano: {
    name: "Grand Piano",
    oscillators: [
      { type: "triangle", detune: 0, gain: 1 },
      { type: "sine", detune: 0, gain: 0.5 },
    ],
    attack: 0.004,
    decay: 0.9,
    sustain: 0.15,
    release: 0.4,
    gain: 0.5,
  },
  electricPiano: {
    name: "Electric Piano",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "sine", detune: 7, gain: 0.4 },
    ],
    attack: 0.005,
    decay: 0.6,
    sustain: 0.3,
    release: 0.5,
    gain: 0.5,
  },
  synthLead: {
    name: "Synth Lead",
    oscillators: [
      { type: "sawtooth", detune: 0, gain: 1 },
      { type: "square", detune: -5, gain: 0.3 },
    ],
    attack: 0.01,
    decay: 0.2,
    sustain: 0.7,
    release: 0.2,
    gain: 0.35,
  },
  synthPad: {
    name: "Synth Pad",
    oscillators: [
      { type: "sawtooth", detune: -8, gain: 0.7 },
      { type: "sawtooth", detune: 8, gain: 0.7 },
    ],
    attack: 0.4,
    decay: 0.4,
    sustain: 0.8,
    release: 0.8,
    gain: 0.3,
  },
  strings: {
    name: "Strings",
    oscillators: [
      { type: "sawtooth", detune: -4, gain: 0.6 },
      { type: "sawtooth", detune: 4, gain: 0.6 },
    ],
    attack: 0.18,
    decay: 0.3,
    sustain: 0.85,
    release: 0.5,
    gain: 0.32,
  },
  organ: {
    name: "Organ",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "sine", detune: 1200, gain: 0.5 },
      { type: "sine", detune: 1900, gain: 0.3 },
    ],
    attack: 0.01,
    decay: 0.0,
    sustain: 1.0,
    release: 0.1,
    gain: 0.3,
  },
  bass: {
    name: "Bass",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "triangle", detune: 0, gain: 0.4 },
    ],
    attack: 0.01,
    decay: 0.25,
    sustain: 0.5,
    release: 0.2,
    gain: 0.6,
  },
  pluck: {
    name: "Pluck",
    oscillators: [{ type: "triangle", detune: 0, gain: 1 }],
    attack: 0.002,
    decay: 0.25,
    sustain: 0.0,
    release: 0.15,
    gain: 0.5,
  },
  bell: {
    name: "Bell",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "sine", detune: 2400, gain: 0.4 },
    ],
    attack: 0.002,
    decay: 1.6,
    sustain: 0.0,
    release: 1.2,
    gain: 0.4,
  },
  sawLead: {
    name: "Saw Lead",
    oscillators: [{ type: "sawtooth", detune: 0, gain: 1 }],
    attack: 0.008,
    decay: 0.15,
    sustain: 0.75,
    release: 0.18,
    gain: 0.32,
  },
  squareLead: {
    name: "Square Lead",
    oscillators: [{ type: "square", detune: 0, gain: 1 }],
    attack: 0.006,
    decay: 0.12,
    sustain: 0.7,
    release: 0.16,
    gain: 0.28,
  },
  superSaw: {
    name: "Supersaw",
    oscillators: [
      { type: "sawtooth", detune: -12, gain: 0.6 },
      { type: "sawtooth", detune: 0, gain: 0.7 },
      { type: "sawtooth", detune: 12, gain: 0.6 },
    ],
    attack: 0.02,
    decay: 0.2,
    sustain: 0.8,
    release: 0.3,
    gain: 0.26,
  },
  reeseBass: {
    name: "Reese Bass",
    oscillators: [
      { type: "sawtooth", detune: -14, gain: 0.8 },
      { type: "sawtooth", detune: 14, gain: 0.8 },
    ],
    attack: 0.01,
    decay: 0.2,
    sustain: 0.7,
    release: 0.2,
    gain: 0.5,
  },
  subBass: {
    name: "Sub Bass",
    oscillators: [{ type: "sine", detune: 0, gain: 1 }],
    attack: 0.01,
    decay: 0.1,
    sustain: 0.9,
    release: 0.15,
    gain: 0.7,
  },
  fmBell: {
    name: "FM Bell",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "sine", detune: 1400, gain: 0.5 },
      { type: "sine", detune: 2790, gain: 0.25 },
    ],
    attack: 0.002,
    decay: 1.2,
    sustain: 0.0,
    release: 0.9,
    gain: 0.35,
  },
  musicBox: {
    name: "Music Box",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "triangle", detune: 1900, gain: 0.3 },
    ],
    attack: 0.001,
    decay: 0.8,
    sustain: 0.0,
    release: 0.6,
    gain: 0.4,
  },
  marimba: {
    name: "Marimba",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "sine", detune: 1200, gain: 0.3 },
    ],
    attack: 0.002,
    decay: 0.4,
    sustain: 0.0,
    release: 0.25,
    gain: 0.5,
  },
  vibraphone: {
    name: "Vibraphone",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "sine", detune: 7, gain: 0.5 },
    ],
    attack: 0.004,
    decay: 1.0,
    sustain: 0.2,
    release: 0.8,
    gain: 0.4,
  },
  kalimba: {
    name: "Kalimba",
    oscillators: [
      { type: "triangle", detune: 0, gain: 1 },
      { type: "sine", detune: 1900, gain: 0.2 },
    ],
    attack: 0.002,
    decay: 0.5,
    sustain: 0.0,
    release: 0.3,
    gain: 0.45,
  },
  harp: {
    name: "Harp",
    oscillators: [{ type: "triangle", detune: 0, gain: 1 }],
    attack: 0.003,
    decay: 0.9,
    sustain: 0.0,
    release: 0.6,
    gain: 0.4,
  },
  clav: {
    name: "Clav",
    oscillators: [
      { type: "square", detune: 0, gain: 0.7 },
      { type: "sawtooth", detune: 0, gain: 0.3 },
    ],
    attack: 0.002,
    decay: 0.2,
    sustain: 0.1,
    release: 0.1,
    gain: 0.4,
  },
  brass: {
    name: "Brass",
    oscillators: [
      { type: "sawtooth", detune: -3, gain: 0.6 },
      { type: "sawtooth", detune: 3, gain: 0.6 },
    ],
    attack: 0.06,
    decay: 0.2,
    sustain: 0.8,
    release: 0.2,
    gain: 0.34,
  },
  flute: {
    name: "Flute",
    oscillators: [
      { type: "sine", detune: 0, gain: 1 },
      { type: "triangle", detune: 0, gain: 0.15 },
    ],
    attack: 0.05,
    decay: 0.1,
    sustain: 0.9,
    release: 0.2,
    gain: 0.32,
  },
  choir: {
    name: "Choir",
    oscillators: [
      { type: "sawtooth", detune: -5, gain: 0.5 },
      { type: "sine", detune: 0, gain: 0.6 },
      { type: "sawtooth", detune: 5, gain: 0.5 },
    ],
    attack: 0.25,
    decay: 0.3,
    sustain: 0.85,
    release: 0.6,
    gain: 0.3,
  },
  glass: {
    name: "Glass Pad",
    oscillators: [
      { type: "sine", detune: -7, gain: 0.6 },
      { type: "sine", detune: 7, gain: 0.6 },
      { type: "triangle", detune: 1200, gain: 0.2 },
    ],
    attack: 0.4,
    decay: 0.4,
    sustain: 0.7,
    release: 0.9,
    gain: 0.28,
  },
  sineLead: {
    name: "Sine Lead",
    oscillators: [{ type: "sine", detune: 0, gain: 1 }],
    attack: 0.01,
    decay: 0.1,
    sustain: 0.85,
    release: 0.2,
    gain: 0.4,
  },
  pwmPad: {
    name: "PWM Pad",
    oscillators: [
      { type: "square", detune: -6, gain: 0.5 },
      { type: "square", detune: 6, gain: 0.5 },
    ],
    attack: 0.3,
    decay: 0.4,
    sustain: 0.8,
    release: 0.7,
    gain: 0.26,
  },
  pluckSynth: {
    name: "Synth Pluck",
    oscillators: [{ type: "sawtooth", detune: 0, gain: 1 }],
    attack: 0.002,
    decay: 0.18,
    sustain: 0.0,
    release: 0.12,
    gain: 0.4,
  },
  eightBit: {
    name: "8-Bit",
    oscillators: [{ type: "square", detune: 0, gain: 1 }],
    attack: 0.001,
    decay: 0.05,
    sustain: 0.6,
    release: 0.05,
    gain: 0.3,
  },
  drumKit: {
    name: "Drum Kit (pitched)",
    oscillators: [
      { type: "triangle", detune: 0, gain: 1 },
      { type: "square", detune: 0, gain: 0.2 },
    ],
    attack: 0.001,
    decay: 0.18,
    sustain: 0.0,
    release: 0.08,
    gain: 0.6,
  },
};

export const INSTRUMENT_LIST = Object.entries(INSTRUMENTS).map(([id, def]) => ({
  id: id as InstrumentId,
  name: def.name,
}));

export function pitchToFreq(pitch: number): number {
  return 440 * Math.pow(2, (pitch - 69) / 12);
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function pitchName(pitch: number): string {
  return `${NOTE_NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}
export function isBlackKey(pitch: number): boolean {
  return [1, 3, 6, 8, 10].includes(pitch % 12);
}

/** Spawn a single note voice into an audio graph. Returns when it fully ends. */
export function spawnVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  instrument: InstrumentId,
  pitch: number,
  velocity: number,
  when: number,
  duration: number,
  masterGain: number,
): number {
  const inst = INSTRUMENTS[instrument] ?? INSTRUMENTS.grandPiano;
  const freq = pitchToFreq(pitch);
  const peak = Math.max(0.0001, velocity * inst.gain * masterGain);
  const env = ctx.createGain();
  env.connect(dest);

  const t0 = when;
  const tA = t0 + inst.attack;
  const tD = tA + inst.decay;
  const sustainLevel = Math.max(0.0001, peak * inst.sustain);
  const end = t0 + Math.max(duration, 0.05);

  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(peak, tA);
  env.gain.exponentialRampToValueAtTime(sustainLevel, Math.max(tA + 0.001, Math.min(end, tD)));
  env.gain.setTargetAtTime(0.0001, end, inst.release / 3 + 0.01);

  const stopAt = end + inst.release + 0.1;
  for (const o of inst.oscillators) {
    const osc = ctx.createOscillator();
    osc.type = o.type;
    osc.frequency.value = freq;
    osc.detune.value = o.detune;
    const og = ctx.createGain();
    og.gain.value = o.gain;
    osc.connect(og);
    og.connect(env);
    osc.start(t0);
    osc.stop(stopAt);
  }
  return stopAt;
}

/** Live look-ahead scheduler for preview playback. */
export class MidiScheduler {
  private scheduled = new Set<string>();
  private lookahead = 0.4;

  constructor(
    private ctx: AudioContext,
    private destFor: (trackId: string) => AudioNode,
  ) {}

  reset(): void {
    this.scheduled.clear();
  }

  /** Schedule notes starting within the look-ahead window. */
  tick(project: Project, timelineTime: number, generation: number): void {
    const audioNow = this.ctx.currentTime;
    for (const track of project.tracks) {
      if (track.kind !== "midi" || track.muted) continue;
      for (const clip of track.clips) {
        if (!clip.midi) continue;
        for (const note of clip.midi.notes) {
          const startT = clip.start + note.start;
          if (startT < clip.start || startT >= clip.start + clip.duration) continue;
          if (startT < timelineTime - 0.01 || startT >= timelineTime + this.lookahead) continue;
          const key = `${generation}:${note.id}`;
          if (this.scheduled.has(key)) continue;
          this.scheduled.add(key);
          const when = Math.max(audioNow + 0.01, audioNow + (startT - timelineTime));
          const dur = Math.min(note.duration, clip.start + clip.duration - startT);
          spawnVoice(
            this.ctx,
            this.destFor(track.id),
            clip.midi.instrument,
            note.pitch,
            note.velocity,
            when,
            dur,
            clip.midi.gain * track.volume,
          );
        }
      }
    }
  }
}

/** Render all MIDI notes into an offline audio graph for export, routed per track. */
export function renderMidiOffline(
  ctx: OfflineAudioContext,
  project: Project,
  destFor: (trackId: string) => AudioNode,
): void {
  for (const track of project.tracks as Track[]) {
    if (track.kind !== "midi" || track.muted) continue;
    const dest = destFor(track.id);
    for (const clip of track.clips) {
      if (!clip.midi) continue;
      for (const note of clip.midi.notes) {
        const startT = clip.start + note.start;
        if (startT >= clip.start + clip.duration) continue;
        const dur = Math.min(note.duration, clip.start + clip.duration - startT);
        spawnVoice(
          ctx,
          dest,
          clip.midi.instrument,
          note.pitch,
          note.velocity,
          startT,
          dur,
          clip.midi.gain * track.volume,
        );
      }
    }
  }
}
