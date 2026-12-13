// A look in words ("neon rain at midnight") → the renderer's options. Glyphloom's generative preset without a model:
// no network, so a page that forbids one can use it, and the same words give the same look in the local host's
// `character_art` and in the Worker's. Pure, like the renderer; a look is a preset, so any option the caller names
// replaces the one a look gives.

import { EFFECTS } from "./character-art.js";

/**
 * The words people use for a look, and the options each names. Each is some of a preset's dimensions, not a whole
 * preset: a prompt may name two looks ("neon newsprint"), and where they disagree the word that comes first in the
 * prompt wins. A word is matched whole and in lower case.
 */
export const LOOKS = [
  { id: "terminal", words: ["terminal", "retro", "crt", "monitor", "arcade", "console", "vintage", "dos"],
    options: { charset: "detailed", color: "none", paper: "dark", dither: "none", scanlines: 0.55, crt: 0.35, bloom: 0.3 } },
  { id: "neon", words: ["neon", "glow", "glowing", "luminous", "synthwave", "cyber", "rave", "electric"],
    options: { charset: "detailed", color: "truecolor", colorTarget: "fg", paper: "dark", dither: "none", bloom: 0.85, scanlines: 0.2 } },
  { id: "print", words: ["print", "newsprint", "newspaper", "ink", "zine", "book", "press", "letterpress"],
    options: { charset: "blocks", color: "none", paper: "light", dither: "floyd-steinberg", halftone: 0.65, scanlines: 0, bloom: 0 } },
  { id: "fine", words: ["braille", "fine", "delicate", "lace", "loom", "woven", "weave", "thread", "threads"],
    options: { charset: "braille", color: "none", dither: "atkinson", scanlines: 0, bloom: 0, halftone: 0 } },
  { id: "mosaic", words: ["mosaic", "pixel", "pixels", "tile", "tiles", "block", "blocks", "led", "grid"],
    options: { charset: "blocks", color: "ansi256", colorTarget: "bg", dither: "none", scanlines: 0, bloom: 0, halftone: 0 } },
  { id: "binary", words: ["binary", "matrix", "code", "coded", "digits", "ones", "zeros", "machine", "hacker"],
    options: { charset: "binary", color: "ansi16", colorTarget: "fg", dither: "ordered", scanlines: 0, bloom: 0, halftone: 0 } },
  { id: "film", words: ["film", "grain", "grainy", "analog", "analogue", "photo", "photograph", "dust", "vhs", "tape"],
    options: { grain: 0.55 } },
  { id: "night", words: ["night", "midnight", "dark", "noir", "shadow", "shadows", "moon", "moonlit", "dusk"],
    options: { paper: "dark", contrast: 1.2, vignette: 0.45 } },
  { id: "day", words: ["day", "daylight", "bright", "sun", "sunny", "noon", "morning"],
    options: { paper: "light", contrast: 0.9, brightness: 0.06, vignette: 0 } },
  { id: "warm", words: ["warm", "amber", "gold", "golden", "sunset", "copper", "ember"],
    options: { brightness: 0.05, gamma: 0.92, bloom: 0.25 } },
  { id: "cool", words: ["cool", "cold", "ice", "icy", "steel", "silver", "frost", "winter"],
    options: { brightness: -0.03, gamma: 1.08 } },
  { id: "soft", words: ["soft", "haze", "hazy", "dream", "dreamy", "gentle", "mist", "misty", "blur"],
    options: { contrast: 0.85, bloom: 0.45, grain: 0.2 } },
  { id: "sharp", words: ["sharp", "hard", "crisp", "bold", "punch", "punchy", "stark"],
    options: { contrast: 1.25, halftone: 0, vignette: 0 } },
  { id: "glitch", words: ["glitch", "glitchy", "error", "corrupt", "broken", "static", "noise"],
    options: { scanlines: 0.7, crt: 0.55, dither: "ordered" } },
];

/** What a prompt that names no effect still gets: one of these, mildly, so no two prompts give the same picture. */
const GENTLE = ["vignette", "grain", "scanlines"];

/** FNV-1a over the prompt's words: the same words pick the same values in every runtime. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/**
 * A look from a prompt in words: `{ prompt, words, options }`. `words` are the looks the prompt named, in the order
 * they appear, for an agent to see what the prompt did; `options` are the renderer's options, merged in that order
 * over what the prompt's own hash gives the words it does not name (a width, one soft effect).
 */
export function lookFromPrompt(prompt) {
  const text = String(prompt ?? "").trim().toLowerCase();
  const tokens = text.match(/[a-z0-9']+/g) ?? [];
  if (!tokens.length)
    throw new Error("a look needs a word, as a person would say it: \"neon rain at midnight\"");
  const named = [];
  for (const look of LOOKS) {
    const at = look.words.reduce((first, word) => {
      const i = tokens.indexOf(word);
      return i < 0 || (first >= 0 && first <= i) ? first : i;
    }, -1);
    if (at >= 0) named.push({ at, look });
  }
  named.sort((a, b) => a.at - b.at);
  const h = hash(tokens.join(" "));
  // 70 … 130 columns, and one soft effect at 0.15 … 0.4 when no word named an effect: two prompts that share their
  // words' look still differ, and a look that does name its effects keeps them.
  const options = { columns: 70 + 10 * (h % 7) };
  for (const { look } of named) Object.assign(options, look.options);
  if (!EFFECTS.some(name => name in options))
    options[GENTLE[h % GENTLE.length]] = Number((0.15 + ((h >>> 3) % 26) / 100).toFixed(2));
  return { prompt: String(prompt), words: named.map(({ look }) => look.id), options };
}
