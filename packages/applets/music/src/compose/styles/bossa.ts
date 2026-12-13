// Source: Faria, "The Brazilian Guitar Book" (1995) for the guitar's two-bar rhythm and the bass; da Fonseca &
// Weiner, "Brazilian Rhythms for Drumset" (1991) for the kit: eighths on the hat, the bass drum on 1, 2-and, 3,
// 4-and, and the rim playing the bossa clave over two bars. Even eighths, not swung.
import type { Style } from "./style";

export const bossa: Style = {
  name: "bossa",
  source: "Faria 1995; da Fonseca & Weiner 1991",
  // The accents are the bossa clave over two bars of eighths: everybody leans on it.
  groove: { swing: 1, unit: 0.5, bars: 2, accents: [2, 0, 0, 2, 0, 0, 2, 0, 0, 0, 2, 0, 0, 2, 0, 0] },
  rules: { phraseArch: 0.4, finalRitard: 0.6, legato: 0.95, vibrato: 0.4, timingVariation: 6, layBack: 4 },
  voicing: "close",
  phraseBars: 4,
  accompaniment: ["bossa-comp", "bossa-bass"],
  players: [
    { name: "guitar", family: "plucked", preset: "nylonGuitar" },
    { name: "bass", family: "plucked", preset: "doubleBass" },
    { name: "drums", family: "drums", preset: "drumKit" },
  ],
  drums: { bossa: { per: 2, kit: { hat: "xxxxxxxx xxxxxxxx", kick: "x..xx..x x..xx..x", rim: "x..x..x. ..x..x.." } } },
  fill: { hat: "xxxxxxxx", kick: "x..xx..x", snare: "......gx" },
};
