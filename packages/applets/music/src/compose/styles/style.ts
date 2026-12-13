// A style is data: the defaults a kind of music gives to a score. A score's own fields replace them. Adding a
// style is one file here and one line in `index.ts`.

import type { DrumPattern } from "../patterns";
import type { Rules } from "../rules";
import type { Groove, Player } from "../score";
import type { CompVoicing } from "../voicing";

export interface Style {
  name: string;
  /** Where its numbers and patterns come from. */
  source: string;
  groove?: Groove;
  rules?: Rules;
  /** How a comping player voices a chord. */
  voicing?: CompVoicing;
  /** The length of a phrase where the score declares none. Default 4. */
  phraseBars?: number;
  /** What `describe` checks the lines for: every rule of strict counterpoint, or only the voice-leading rules
   *  (parallel fifths and octaves, crossing, range). None: the lines are not checked (a walking bass under a blues
   *  head is not a fault). */
  counterpoint?: "strict" | "voice-leading";
  /** The accompaniment patterns the style uses (`patterns.ts`), for whoever writes a score in it. */
  accompaniment?: readonly string[];
  /** The players the style usually has, each with the kernel's preset that sounds it (`preset(name)`). */
  players?: readonly (Pick<Player, "name" | "family"> & { preset: string })[];
  /** Drum patterns by name; `<drums pattern="…">` names one. */
  drums?: Readonly<Record<string, DrumPattern>>;
  /** The fill `<drums fill>` plays in its last bar. */
  fill?: Readonly<Record<string, string>>;
}
