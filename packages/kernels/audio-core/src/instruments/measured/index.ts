// The kernel's tables of measured tones, by name. A `measured` instrument names one (`table: "violin"`), so a
// spec, a song's performance and a message to the audio thread hold a name and not the tones. Each file beside
// this one is written by `scripts/music/tones.mts build` from recordings (docs/music.md § the measured
// instruments says which, and their licences).
import type { MeasuredSet } from "../measured";
import { grandPiano } from "./grandPiano";
import { nylonGuitar } from "./nylonGuitar";
import { steelGuitar } from "./steelGuitar";
import { electricBass } from "./electricBass";
import { electricPiano } from "./electricPiano";
import { fingerBass } from "./fingerBass";
import { stringSection } from "./stringSection";
import { harp } from "./harp";
import { pipeOrgan } from "./pipeOrgan";
import { violin, violin_pizzicato } from "./violin";
import { viola, viola_pizzicato } from "./viola";
import { cello, cello_pizzicato } from "./cello";
import { doubleBass, doubleBass_pizzicato } from "./doubleBass";
import { flute } from "./flute";
import { clarinet } from "./clarinet";
import { saxophone } from "./saxophone";
import { trumpet } from "./trumpet";
import { marimba } from "./marimba";
import { vibraphone } from "./vibraphone";
import { glockenspiel } from "./glockenspiel";
import { warmPad } from "./warmPad";
import { bellPluck } from "./bellPluck";

/** A table: an instrument's tones, and the tones of its other ways of playing by the articulation's name. */
export interface MeasuredTable extends MeasuredSet {
  articulations?: Readonly<Record<string, MeasuredSet>>;
}

// Each table is built the first time it is played, not at import. The tables are about 0.6 MB of literals and about
// 2.8 MB of heap once built, and every isolate that imports the kernel (a thread object of the api worker imports it
// with the music app's operations) held them: on 2026-11-13 that pushed a working thread object past the isolate's
// 128 MB, and its turns died with it (docs/next/turns-that-stop-when-the-page-socket-ends.md).
const TABLES = {
  grandPiano, nylonGuitar, steelGuitar, electricBass, fingerBass, electricPiano, harp, pipeOrgan, stringSection,
  violin: () => ({ ...violin(), articulations: { pizzicato: violin_pizzicato() } }),
  viola: () => ({ ...viola(), articulations: { pizzicato: viola_pizzicato() } }),
  cello: () => ({ ...cello(), articulations: { pizzicato: cello_pizzicato() } }),
  doubleBass: () => ({ ...doubleBass(), articulations: { pizzicato: doubleBass_pizzicato() } }),
  flute, clarinet, saxophone, trumpet, marimba, vibraphone, glockenspiel, warmPad, bellPluck,
} satisfies Record<string, () => MeasuredTable>;

export type MeasuredTableName = keyof typeof TABLES;

/** The names of the kernel's tables. */
export const MEASURED_TABLE_NAMES = Object.keys(TABLES) as readonly MeasuredTableName[];

const built = new Map<string, MeasuredTable>();

/** The table of this name, built once; none when the kernel has no table of that name. */
export function measuredTable(name: string): MeasuredTable | undefined {
  if (!Object.hasOwn(TABLES, name)) return undefined;
  let table = built.get(name);
  if (!table) built.set(name, (table = TABLES[name as MeasuredTableName]()));
  return table;
}
