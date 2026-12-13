// A note played in from a MIDI keyboard: it is HEARD at the velocity it was played for as long as the key is held,
// and — with Record on and the transport running — WRITTEN as a take of the armed track at that same velocity. One
// path for both, so what is heard while playing is what the take holds afterwards.

/** One message of a MIDI input, as Web MIDI's reader gives it: a note-on (`on`) or a note-off with its velocity (0..1). */
export interface PlayedNoteMessage {
  pitch: number;
  velocity: number;
  on: boolean;
}

/** A key that is down: where it began, the velocity it was played at, and what lets its sound go. */
export interface HeldNote {
  at: number;
  velocity: number;
  release?: () => void;
}

/** What a played note reaches: the engine (heard), the arrangement (written), and the song's clock. */
export interface PlayedNoteDeps {
  /** Sound the note now, at that velocity, until the function it answers is called (nothing: it ends by itself). */
  audition: (pitch: number, velocity: number) => (() => void) | void;
  /** Write the take: the beats it began and ended at, and the velocity it was played at. */
  record: (pitch: number, from: number, to: number, velocity: number) => void;
  /** The playhead's beat now. */
  playhead: () => number;
  /** Record is on, the transport runs, and a track is armed. */
  taking: () => boolean;
  /** The notes held down now, by pitch. */
  held: Map<number, HeldNote>;
}

/** Play a note in: a note-on sounds it and holds it; a note-off lets it go, and writes it when a take is running. */
export function playNote(deps: PlayedNoteDeps, message: PlayedNoteMessage): void {
  if (message.on) {
    // A key that comes down twice with no release between (a lost note-off) lets the first sound go.
    deps.held.get(message.pitch)?.release?.();
    const release = deps.audition(message.pitch, message.velocity) ?? undefined;
    deps.held.set(message.pitch, { at: deps.playhead(), velocity: message.velocity, ...(release ? { release } : {}) });
    return;
  }
  const held = deps.held.get(message.pitch);
  deps.held.delete(message.pitch);
  held?.release?.();
  if (held && deps.taking()) deps.record(message.pitch, held.at, deps.playhead(), held.velocity);
}
