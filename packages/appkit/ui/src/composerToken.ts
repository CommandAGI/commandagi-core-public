/**
 * The composer's trigger-token parser — the pure half of the `/` and `@` palettes.
 *
 * A "token" is the thing under the caret that a palette is completing: a trigger character sitting at a
 * word boundary, plus everything typed after it up to the caret. The parser is caret-aware rather than
 * text-aware because the same text means different things depending on where you are in it — going back
 * to edit `@ada` mid-sentence must reopen that palette, and typing past the end of it must close it.
 *
 * No DOM, no React: the component supplies the text and the caret offset, so this can be unit-tested and
 * so the same rules can be checked from anywhere. `replaceToken` is the write half, returning both the
 * new text and where the caret belongs afterwards.
 */

export interface ComposerToken {
  /** The trigger character that opened it (e.g. `/` or `@`). */
  trigger: string;
  /** Everything between the trigger and the caret — what the palette filters on. */
  query: string;
  /** Index of the trigger character within the full text. */
  start: number;
  /** Index just past the query — i.e. the caret. */
  end: number;
}

/** Past this many characters a "query" is prose that happens to follow a stray `/`, not a search. */
const MAX_QUERY = 48;

/**
 * The token under the caret, or null when the caret isn't in one.
 *
 * A trigger only opens a palette at a word boundary (start of text, or after whitespace / an opening
 * bracket), which is what keeps `alex@ada.com` and `http://x` from turning into pickers mid-typing. Any
 * whitespace between the trigger and the caret closes the token — a palette that survived a space would
 * still be filtering on "research the" three words later.
 */
export function activeToken(
  text: string,
  caret: number,
  triggers: readonly string[],
): ComposerToken | null {
  if (caret < 0 || caret > text.length) return null;
  for (let i = caret - 1; i >= 0 && caret - i <= MAX_QUERY + 1; i--) {
    const ch = text[i]!;
    if (/\s/.test(ch)) return null;
    if (!triggers.includes(ch)) continue;
    const before = i > 0 ? text[i - 1]! : "";
    // A trigger glued to the end of a word is part of that word, not a new token.
    if (before && !/[\s([{]/.test(before)) return null;
    return { trigger: ch, query: text.slice(i + 1, caret), start: i, end: caret };
  }
  return null;
}

/**
 * Substitute `insert` for the token and report the resulting caret position. An empty `insert` deletes
 * the token outright — which is what accepting a `/` item does, because bringing a skill into the room is
 * a change to the room, not words in your message. A non-empty one gets a trailing space so the palette
 * closes and you can keep typing (`@Ada ` → then prose).
 */
export function replaceToken(
  text: string,
  token: ComposerToken,
  insert: string,
): { text: string; caret: number } {
  const body = insert ? `${insert} ` : "";
  return {
    text: text.slice(0, token.start) + body + text.slice(token.end),
    caret: token.start + body.length,
  };
}
