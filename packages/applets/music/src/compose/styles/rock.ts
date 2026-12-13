// Source: Tamlyn 1998, "The Big Beat: Origins and Development of Snare Backbeat and Other Accompanimental Rhythms
// in Rock'n'Roll" (the snare on 2 and 4 over even eighths); Moore, "Rock: The Primary Text" (2001).
import type { Style } from "./style";

export const rock: Style = {
  name: "rock",
  source: "Tamlyn 1998; Moore 2001",
  groove: { swing: 1, unit: 0.5 },
  rules: { phraseArch: 0.2, finalRitard: 0.3, legato: 0.9, vibrato: 0.5, timingVariation: 6, tightness: 0.6, melodyLead: 0 },
  voicing: "close",
  phraseBars: 4,
  accompaniment: ["roots", "block"],
  players: [
    { name: "guitar", family: "plucked", preset: "steelGuitar" },
    { name: "bass", family: "plucked", preset: "electricBass" },
    { name: "drums", family: "drums", preset: "drumKit" },
  ],
  drums: { backbeat: { kit: { hat: "xxxxxxxx", snare: "..X...X.", kick: "x..xx..." } } },
  fill: { snare: "..X.xxxx", kick: "x...x..." },
};
