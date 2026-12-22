/**
 * Interactive PTY CLI supervision helpers for terminal TUIs (Ink, Ratatui, etc.).
 *
 * Pure, zero-dependency utilities covering:
 * - OAuth-seat API-key scrubbing so supervised user-subscription CLIs never
 *   silently bill ambient host API keys.
 * - Bracketed paste framing + 400ms submit delay to clear Ratatui paste-burst
 *   detection.
 * - Anchor-free, zero-space-tolerant TUI completion marker matching and echoed
 *   prompt prefix stripping.
 */

export const CLI_SUBMIT_DELAY_MS = 400;

const DEFAULT_SCRUBBED_API_KEYS = Object.freeze([
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
]);

/**
 * Return a shallow copy of `env` with ambient provider API keys removed so an
 * OAuth-backed CLI seat uses its isolated credential snapshot.
 *
 * @param {Record<string, string | undefined>} env
 * @param {readonly string[]} [keys]
 * @returns {Record<string, string | undefined>}
 */
export function scrubApiKeysForOAuthSeat(env, keys = DEFAULT_SCRUBBED_API_KEYS) {
    const out = { ...(env || {}) };
    for (const k of keys)
        delete out[k];
    return out;
}

/**
 * Wrap `text` in XTerm bracketed-paste escape sequences so interactive TUIs
 * treat multi-line prompts as a single paste rather than premature Enter keys.
 *
 * @param {string} text
 * @returns {string}
 */
export function wrapBracketedPaste(text) {
    const body = String(text ?? '');
    return `\x1b[200~${body}\x1b[201~`;
}

/** Strip ANSI CSI/OSC escape sequences from a terminal buffer. */
export function stripAnsi(text) {
    return String(text ?? '')
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

/**
 * Match TUI turn-completion markers (e.g. Ratatui `Worked for 4s` / zero-space
 * ANSI cursor-gap `Workedfor4s` or Ink completion markers) anywhere in a line
 * without relying on fragile `^` line-start anchors.
 *
 * @param {string} rawOutput
 * @returns {{ matched: boolean, marker: string | null }}
 */
export function matchTuiCompletion(rawOutput) {
    const clean = stripAnsi(rawOutput);
    const worked = clean.match(/Worked\s*for\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h)/i);
    if (worked)
        return { matched: true, marker: worked[0] };
    const baked = clean.match(/(?:Baked|Cogitated|Brewed|Churned)\s*for\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h)/i);
    if (baked)
        return { matched: true, marker: baked[0] };
    return { matched: false, marker: null };
}

/**
 * Strip wrapped echoed prompt lines preceding the first assistant response
 * bullet (e.g., `●` / `•`) in an interactive CLI transcript.
 *
 * @param {string} text
 * @param {string} [bullet]
 * @returns {string}
 */
export function stripEchoedPromptPrefix(text, bullet = '●') {
    const clean = stripAnsi(text);
    const idx = clean.indexOf(bullet);
    if (idx === -1)
        return clean.trim();
    return clean.slice(idx + bullet.length).trim();
}
