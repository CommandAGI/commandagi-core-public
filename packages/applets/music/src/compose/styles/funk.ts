// Source: Stewart 2000, "'Funky Drummer': New Orleans, James Brown and the rhythmic transformation of American
// popular music" (sixteenth-note subdivision, a strong first beat, ghost notes on the snare); Butterfield 2006,
// "The power of anacrusis" on the lightly swung sixteenth. The rhythm section is tight.
import type { Style } from "./style";

export const funk: Style = {
  name: "funk",
  source: "Stewart 2000; Butterfield 2006",
  groove: { swing: 1.15, unit: 0.25, accents: [2, 0, 0, 0], bars: 1 },
  rules: { phraseArch: 0, finalRitard: 0, legato: 0.7, staccato: 0.4, vibrato: 0.2, timingVariation: 4, tightness: 0.8, melodyLead: 0, durationContrast: 0.2 },
  voicing: "drop2",
  phraseBars: 4,
  accompaniment: ["roots", "block"],
  players: [
    { name: "guitar", family: "plucked", preset: "steelGuitar" },
    { name: "bass", family: "plucked", preset: "electricBass" },
    { name: "drums", family: "drums", preset: "drumKit" },
  ],
  drums: { funk: { kit: { hat: "x.x.x.x.x.x.x.xo", snare: "....X..g.g..X..g", kick: "x..x......x..x.." } } },
  fill: { snare: "....X..g.gx.xxXX", kick: "x..x......x.....", hat: "x.x.x.x.x.x....." },
};
