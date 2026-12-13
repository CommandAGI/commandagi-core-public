/**
 * THE FIELD OF THE REACT PAGES (owner, 2026-11-18, on a search box drawn as a square: "should be rounded pill. that's
 * our design style"). A box a person types or chooses in is a pill: one line of text, a search, a date, a select. A
 * box of several lines is a rounded rectangle at the house radius, because a pill cannot hold lines. A page names one
 * of these; it does not write a box of its own.
 */
const BOX = 'border-line bg-panel text-text placeholder:text-muted focus:border-accent min-w-0 border outline-none disabled:opacity-50'; // i18n-ignore: Tailwind classes
/** One line: an input, a search, a date, a select. */
export const field = `${BOX} h-8 rounded-pill px-3 text-sm`; // i18n-ignore: Tailwind classes
/** One line in a dense row (a toolbar, a member's row). */
export const fieldSmall = `${BOX} h-7 rounded-pill px-2.5 text-xs`; // i18n-ignore: Tailwind classes
/** Several lines. Give it its height (`h-20`) or its rows. */
export const area = `${BOX} rounded-2xl px-3 py-2 text-sm leading-relaxed`; // i18n-ignore: Tailwind classes
/** A button with words, beside a field: the same height and the same pill. */
export const pillButton = 'border-line hover:border-line-strong h-8 rounded-pill border px-3.5 text-sm disabled:opacity-50'; // i18n-ignore: Tailwind classes
export const pillButtonSmall = 'border-line hover:border-line-strong h-7 rounded-pill border px-3 text-xs disabled:opacity-50'; // i18n-ignore: Tailwind classes
export const pillButtonPrimary = 'bg-accent text-accent-on h-8 rounded-pill px-3.5 text-sm disabled:opacity-50'; // i18n-ignore: Tailwind classes
