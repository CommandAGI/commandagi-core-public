// Source: Donington, "The Interpretation of Early Music" (1963), on articulation and tempo; Quantz, "Versuch"
// (1752), ch. 11 and 17: notes are detached unless slurred, the phrase is short, vibrato is an ornament, and a
// movement ends with a broadening.
import type { Style } from "./style";

export const baroque: Style = {
  name: "baroque",
  source: "Donington 1963; Quantz 1752",
  rules: { legato: 0.78, phraseArch: 0.5, vibrato: 0.25, portamento: 0, finalRitard: 1.2, durationContrast: 0.6, metricalAccent: 1.4, pedal: 0, melodyLead: 4 },
  voicing: "close",
  phraseBars: 2,
  counterpoint: "strict",
  accompaniment: ["roots", "block"],
  players: [
    { name: "keyboard", family: "keyboard", preset: "grandPiano" },
    { name: "violin", family: "strings", preset: "violin" },
    { name: "cello", family: "strings", preset: "cello" },
  ],
};
