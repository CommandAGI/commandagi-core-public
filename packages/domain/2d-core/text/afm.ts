/**
 * THE 14 STANDARD PDF FONT METRICS — published AFM advance widths, transcribed.
 *
 * Why these specifically: a PDF or PPTX export that uses a base-14 face gets EXACT layout from these,
 * with no font file, no measurement and no browser. That is the difference between a headless deck
 * export whose line breaks match the editor and one that "looks about right". They are also the honest
 * fallback for an unknown family — a report can say "measured with Helvetica metrics" instead of
 * silently guessing a width.
 *
 * Values are in 1/1000 em, exactly as the AFM files publish them. Transcribed from the Adobe Core 14
 * AFM set rather than measured from any renderer — a table derived from our own output would lock in
 * whatever our own output happens to do.
 */

/** Advance widths for U+0020..U+007E, in 1/1000 em. */
export interface AfmFace {
  name: string;
  /** Indexed by `codepoint - 32`, length 95. */
  widths: number[];
  ascent: number;
  descent: number;
  capHeight: number;
  xHeight: number;
  /** True when every glyph has the same advance. */
  monospace?: boolean;
}

const W = (s: string): number[] => s.trim().split(/\s+/).map(Number);

const HELVETICA = W(`
278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278
556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556
1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778
667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556
333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556
556 556 333 500 278 556 500 722 500 500 500 334 260 334 584
`);

const HELVETICA_BOLD = W(`
278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278
556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611
975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778
667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556
333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611
611 611 389 556 333 611 556 778 556 556 500 389 280 389 584
`);

const TIMES_ROMAN = W(`
250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278
500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444
921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722
556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500
333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500
500 500 333 389 278 500 500 722 500 500 444 480 200 480 541
`);

const TIMES_BOLD = W(`
250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278
500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500
930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778
611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500
333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500
556 556 444 389 333 556 500 722 500 500 444 394 220 394 520
`);

const TIMES_ITALIC = W(`
250 333 420 500 500 833 778 214 333 333 500 675 250 333 250 278
500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500
920 611 611 667 722 611 611 722 722 333 444 667 556 833 667 722
611 722 611 500 556 722 611 833 611 556 556 389 278 389 422 500
333 500 500 444 500 444 278 500 500 278 278 444 278 722 500 500
500 500 389 389 278 500 444 667 444 444 389 400 275 400 541
`);

const TIMES_BOLD_ITALIC = W(`
250 389 555 500 500 833 778 278 333 333 500 570 250 333 250 278
500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500
832 667 667 667 722 667 667 722 778 389 500 667 611 889 722 722
611 722 667 556 611 722 667 889 667 611 611 333 278 333 570 500
333 500 500 444 500 444 333 500 556 278 278 500 278 778 556 500
500 500 389 389 278 556 444 667 500 444 389 348 220 348 570
`);

const COURIER = new Array(95).fill(600);

/** The base-14 faces, keyed by their PostScript name. */
export const AFM_FACES: Readonly<Record<string, AfmFace>> = {
  Helvetica: { name: "Helvetica", widths: HELVETICA, ascent: 718, descent: -207, capHeight: 718, xHeight: 523 },
  "Helvetica-Bold": { name: "Helvetica-Bold", widths: HELVETICA_BOLD, ascent: 718, descent: -207, capHeight: 718, xHeight: 532 },
  "Helvetica-Oblique": { name: "Helvetica-Oblique", widths: HELVETICA, ascent: 718, descent: -207, capHeight: 718, xHeight: 523 },
  "Helvetica-BoldOblique": { name: "Helvetica-BoldOblique", widths: HELVETICA_BOLD, ascent: 718, descent: -207, capHeight: 718, xHeight: 532 },
  "Times-Roman": { name: "Times-Roman", widths: TIMES_ROMAN, ascent: 683, descent: -217, capHeight: 662, xHeight: 450 },
  "Times-Bold": { name: "Times-Bold", widths: TIMES_BOLD, ascent: 676, descent: -205, capHeight: 676, xHeight: 461 },
  "Times-Italic": { name: "Times-Italic", widths: TIMES_ITALIC, ascent: 683, descent: -217, capHeight: 653, xHeight: 441 },
  "Times-BoldItalic": { name: "Times-BoldItalic", widths: TIMES_BOLD_ITALIC, ascent: 683, descent: -217, capHeight: 669, xHeight: 462 },
  Courier: { name: "Courier", widths: COURIER, ascent: 629, descent: -157, capHeight: 562, xHeight: 426, monospace: true },
  "Courier-Bold": { name: "Courier-Bold", widths: COURIER, ascent: 629, descent: -157, capHeight: 562, xHeight: 439, monospace: true },
  "Courier-Oblique": { name: "Courier-Oblique", widths: COURIER, ascent: 629, descent: -157, capHeight: 562, xHeight: 426, monospace: true },
  "Courier-BoldOblique": { name: "Courier-BoldOblique", widths: COURIER, ascent: 629, descent: -157, capHeight: 562, xHeight: 439, monospace: true },
};

/** Which base-14 family a requested family maps onto — the substitution a report must name. */
export function base14Family(family: string): "Helvetica" | "Times" | "Courier" {
  const f = family.toLowerCase();
  if (/courier|mono|consolas|menlo|"?sf mono"?|jetbrains|source code|ibm plex mono/.test(f))
    return "Courier";
  if (/times|georgia|garamond|serif|book|charter|palatino|cambria|merriweather/.test(f) && !/sans/.test(f))
    return "Times";
  return "Helvetica";
}

/** The base-14 PostScript name for a family + weight + style. */
export function base14Name(family: string, weight: number, italic: boolean): string {
  const bold = weight >= 600;
  switch (base14Family(family)) {
    case "Times":
      return bold && italic
        ? "Times-BoldItalic"
        : bold
          ? "Times-Bold"
          : italic
            ? "Times-Italic"
            : "Times-Roman";
    case "Courier":
      return bold && italic
        ? "Courier-BoldOblique"
        : bold
          ? "Courier-Bold"
          : italic
            ? "Courier-Oblique"
            : "Courier";
    default:
      return bold && italic
        ? "Helvetica-BoldOblique"
        : bold
          ? "Helvetica-Bold"
          : italic
            ? "Helvetica-Oblique"
            : "Helvetica";
  }
}
