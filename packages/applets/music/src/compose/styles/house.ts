// Source: Butler, "Unlocking the Groove: Rhythm, Meter, and Musical Design in Electronic Dance Music" (2006): the
// bass drum on every beat (four on the floor), the clap on 2 and 4, an open hat between the beats. A machine plays
// it: no timing variation, no phrase arch, no final ritard.
import type { Style } from "./style";

export const house: Style = {
  name: "house",
  source: "Butler 2006",
  groove: { swing: 1, unit: 0.25 },
  rules: { phraseArch: 0, finalRitard: 0, timingVariation: 0, melodyLead: 0, metricalAccent: 0.3, legato: 0.8, vibrato: 0, durationContrast: 0, tightness: 1 },
  voicing: "close",
  phraseBars: 8,
  accompaniment: ["block", "roots"],
  players: [
    { name: "pad", family: "synth", preset: "synthPad" },
    { name: "bass", family: "synth", preset: "synthBass" },
    { name: "drums", family: "drums", preset: "drumKit" },
  ],
  drums: { "four-on-the-floor": { kit: { kick: "x...x...x...x...", clap: "....x.......x...", hat: "..o...o...o...o.", shaker: "gggggggggggggggg" } } },
  fill: { kick: "x...x...x...x...", snare: "........x.x.xxxx", hat: "..o...o........." },
};
