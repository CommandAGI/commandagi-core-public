// A sample set: the recorded notes of one real instrument, as the kernel's `sampled` kind plays them (sampled.ts).
// The set's numbers are here, in the repository; its sound files are not (docs/music.md § the sampled instruments):
// they are public files of CommandAGI's Drive, one folder a set under `SAMPLES_ADDRESS`, and a render is given the
// ones its notes play as media, each under its address.

/** Where the sets' sound files are: `<SAMPLES_ADDRESS>/<set>/<file>`. */
export const SAMPLES_ADDRESS = "cloud://home/user-commandagi/assets/instruments";

/** One recording of one note (or of one stroke of one piece of a kit). */
export interface SampleZone {
  /** The file in the set's folder: a WAV of 16 bits at 44.1 kHz. */
  file: string;
  /** The pitch the recording sounds, as measured (MIDI, with its fraction). A kit's: the General MIDI note of the piece. */
  root: number;
  /** The strength layer, 0 the softest (`SampleSet.layers`). */
  layer: number;
  /** dB that brings the file to the level of the set's other files: the files are stored at full scale. */
  gainDb: number;
  seconds: number;
  /** Seconds from the file's start until its sound has risen to nine tenths. */
  attack: number;
  /** A struck or plucked recording: dB a second it falls by in its first second (negative). */
  fall?: number;
  /** A held recording: the seconds that repeat while the note is held, `[start, end]`. */
  loop?: readonly [number, number];
  /** A held recording: the second where the player lets go. A let-go note goes on from there. */
  tail?: number;
}

export interface SampleSource {
  /** The library and who made it. */
  name: string;
  url: string;
  /** The licence as the source's own file says it. */
  licence: string;
  /** Who is named where the licence asks for it. */
  attribution?: string;
  /** The commit of the source's repository that was read, where it is one. */
  revision?: string;
}

export interface SampleSet {
  name: string;
  /** What is recorded, in a sentence. */
  title: string;
  /** As `presetInfo` (presets.ts): what a listener names it, and how it sounds. */
  family: string;
  sound: "acoustic" | "electric";
  role: "melodic" | "kit";
  /** True: a note holds while its key is down (a bow, a breath, a voice): its recording loops. False: it is struck
   *  or plucked, and plays as recorded. */
  held: boolean;
  /** A struck set: a let-go key stops the note (a damper, a hand). False: it rings on (a harp, a drum). */
  damped: boolean;
  /** Seconds to fall 60 dB after a let-go key, where the recording has no let-go of its own. */
  release: number;
  /** The strength up to which each layer plays, softest first: `[0.45, 0.75, 1]`. */
  layers: readonly number[];
  /** The exponent from a note's strength to its amplitude. */
  velocityCurve: number;
  /** The notes the instrument plays (MIDI). A note outside is played by the nearest recording all the same. */
  low: number;
  high: number;
  /** The recordings that sound one note together, each a different take (a choir of single voices). Default 1. */
  unison?: number;
  /** A kit: the pieces a General MIDI note without a recording is played by (`{ 35: 36 }`), and the notes that
   *  stop another's ring when they start (a closed hi-hat on the open one). */
  alias?: Readonly<Record<number, number>>;
  chokes?: Readonly<Record<number, readonly number[]>>;
  zones: readonly SampleZone[];
  /** A song's own set (reconstruct/harvest.ts): the folder of its files, a ref from the song's file
   *  (`Song.instruments/keys`). A recording's key in a render's media is then `<folder>/<file>`. Absent: a set of
   *  the library, whose files are at `SAMPLES_ADDRESS/<name>/`. */
  folder?: string;
  source: SampleSource;
  /** Bytes of the set's files together. */
  bytes: number;
}
