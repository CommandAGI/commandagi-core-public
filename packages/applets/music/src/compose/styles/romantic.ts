// Source: Todd 1992 (the phrase arch was fitted to Romantic piano playing); Hudson, "Stolen Time: The History of
// Tempo Rubato" (1994); Philip, "Early Recordings and Musical Style" (1992) on portamento and continuous vibrato.
import type { Style } from "./style";

export const romantic: Style = {
  name: "romantic",
  source: "Todd 1992; Hudson 1994; Philip 1992",
  rules: { legato: 0.97, phraseArch: 1.6, finalRitard: 1.3, vibrato: 1.2, portamento: 0.6, swell: 1.3, melodyLead: 14, melodyVoicing: 4, leadingTone: 6, pedal: 1 },
  voicing: "open",
  phraseBars: 4,
  counterpoint: "voice-leading",
  accompaniment: ["arpeggio", "block"],
  players: [
    { name: "piano", family: "keyboard", preset: "grandPiano" },
    { name: "cello", family: "strings", preset: "cello" },
  ],
};
