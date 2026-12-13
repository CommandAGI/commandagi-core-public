// Source: Friberg & Sundström 2002, "Swing ratios and ensemble timing in jazz performance" (the ride cymbal's ratio
// falls from about 3:1 at slow tempos to 1:1 at fast ones; soloists lay back; bass and drums are together on the
// beat); Riley, "The Art of Bop Drumming" (1994) for the ride pattern, the hat on 2 and 4 and the feathered bass
// drum; Levine, "The Jazz Piano Book" (1989) for rootless voicings.
import type { Style } from "./style";

export const swing: Style = {
  name: "swing",
  source: "Friberg & Sundström 2002; Riley 1994; Levine 1989",
  groove: { swing: 2, unit: 0.5, narrows: true, accents: [0, 1.5] },
  rules: { phraseArch: 0.3, finalRitard: 0.5, legato: 0.92, vibrato: 0.5, timingVariation: 8, melodyLead: 0, durationContrast: 0.3 },
  voicing: "rootless",
  phraseBars: 4,
  accompaniment: ["walking", "swing-comp"],
  players: [
    { name: "piano", family: "keyboard", preset: "grandPiano" },
    { name: "bass", family: "plucked", preset: "doubleBass" },
    { name: "drums", family: "drums", preset: "drumKit" },
  ],
  drums: {
    ride: { kit: { ride: "x.xxx.xx", pedal: "..x...x.", kick: "g.g.g.g." } },
    brushes: { kit: { snare: "g.ggg.gg", pedal: "..x...x." } },
  },
  fill: { ride: "x.xx....", snare: "..g.x.gx", tom1: "....x...", kick: "x.....x." },
};
