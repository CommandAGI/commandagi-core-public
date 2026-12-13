/**
 * An app's recommended action chosen on the new tab (docs/regions.md § the new tab, domain/world/newtab.js `validActions`):
 * the new file is written in the pane's folder, then the agent's composer opens holding the action's prompt. The prompt
 * is only handed over: the composer sends nothing until the person submits (threads.jsx reads HANDED_PROMPT).
 */

/** The sessionStorage key the threads app's new-thread composer reads its first words from (threads.jsx HANDED_PROMPT). */
export const HANDED_PROMPT = 'commandagi-prompt';

/**
 * `write(name, bytes)` makes the file (a name free in the folder; the shell opens it) and resolves to its path.
 * `openAgent()` opens the threads app. → the new file's path.
 */
export async function startFromAction(action, { write, openAgent, storage = globalThis.sessionStorage }) {
    const path = await write(`${action.id}${action.ext}`, new TextEncoder().encode(action.source ?? ''));
    storage.setItem(HANDED_PROMPT, action.prompt);
    openAgent();
    return path;
}
