// Source: Rosenblum, "Performance Practices in Classic Piano Music" (1988): four-bar phrases, a light non-legato
// touch as the plain articulation, the broken-chord bass (Alberti) under a singing right hand.
import type { Style } from "./style";

export const classical: Style = {
  name: "classical",
  source: "Rosenblum 1988",
  rules: { legato: 0.86, phraseArch: 1, vibrato: 0.6, finalRitard: 0.8, pedal: 0.5, melodyVoicing: 4 },
  voicing: "close",
  phraseBars: 4,
  counterpoint: "voice-leading",
  accompaniment: ["alberti", "block", "roots"],
  players: [
    { name: "piano", family: "keyboard", preset: "grandPiano" },
    { name: "violin1", family: "strings", preset: "violin" },
    { name: "violin2", family: "strings", preset: "violin" },
    { name: "viola", family: "strings", preset: "viola" },
    { name: "cello", family: "strings", preset: "cello" },
  ],
};
