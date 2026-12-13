// Source: Friberg & Sundström 2002 (at slow tempos soloists play far behind the beat and the swing ratio is
// large); the KTH rules at their Romantic settings for the phrasing; Riley 1994 for the brushes.
import type { Style } from "./style";

export const ballad: Style = {
  name: "ballad",
  source: "Friberg & Sundström 2002; Friberg, Bresin & Sundberg 2006; Riley 1994",
  groove: { swing: 1.6, unit: 0.5 },
  rules: { phraseArch: 1.4, finalRitard: 1.3, legato: 0.98, vibrato: 1.1, portamento: 0.3, timingVariation: 9, layBack: 18, melodyLead: 0, swell: 1.2 },
  voicing: "rootless",
  phraseBars: 4,
  accompaniment: ["roots", "block", "arpeggio"],
  players: [
    { name: "piano", family: "keyboard", preset: "grandPiano" },
    { name: "bass", family: "plucked", preset: "doubleBass" },
    { name: "drums", family: "drums", preset: "drumKit" },
  ],
  drums: { brushes: { kit: { snare: "g.ggg.gg", pedal: "..x...x." } } },
};
