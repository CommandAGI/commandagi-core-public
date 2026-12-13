/**
 * A public page's prompt on the hosted site, for a guest (docs/worlds-and-runs.md § a prompt makes a file):
 * `/app?make=<kind>&prompt=<words>` starts a thread in the guest's `~` (this browser's storage), the turn of the writer
 * the page names runs in this page (core guest-writer.js), and the file it wrote opens in its editor.
 *
 * The page holds the tools: the shipped definitions (`cloud://home/user-commandagi/global/devices`, read by running their code), the guest's
 * folder (written through its drive) and the code worker that runs what the writer wrote. The model call is the
 * platform's guest door (`POST /platform/v1/guest/writer { writer, messages }`), which sends that writer's own
 * instructions and tools and bounds the call under the guest rules (api-worker routes/guest-agent.ts).
 */
import { writerTools, writerTurn, writerStream, DEVICES } from '../../domain/world/guest-writer.js';
import { guestWriter } from '../../domain/world/guest-writers.js';
import { address } from '../../domain/world/addresses.js';
import { isDesign } from '../../domain/world/catalogs.js';
import { changedElsewhere } from '../../runtime/adapters/files.js';
import { l10n } from './i18n.js';

/** The platform's guest door. */
export const GUEST_WRITER_DOOR = '/platform/v1/guest/writer';

/**
 * The writer a page's prompt names, from the workbench's address (`?make=<kind>&prompt=<words>`), for a guest: its kind
 * and the words, or null when the address names no writer or no words. `?open` names a page, not a prompt for a writer.
 */
export function promptedWriter(params) {
    const kind = params.get('make'), words = params.get('prompt')?.trim();
    return words && guestWriter(kind) && !params.has('open') ? { kind, words } : null;
}

/** One model call of the writer of `kind` at the guest door. A refusal is thrown with the door's own words. */
export async function guestStep(kind, messages, { fetchImpl = fetch } = {}) {
    // A request that reached nobody (the network dropped it) says so in plain words, not "Failed to fetch".
    const r = await fetchImpl(GUEST_WRITER_DOOR, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ writer: kind, messages }) })
        .catch(() => { throw Error(l10n('workbench.ui.the-guest-writer-was-not-reached', 'The writer could not be reached. Check your connection, then ask again.')); });
    const body = await r.json().catch(() => null);
    if (!r.ok)
        throw Error(body?.why ?? body?.error ?? l10n('workbench.ui.the-guest-writer-did-not-answer', 'The writer did not answer ({status})', { status: r.status }));
    return { text: body.text ?? '', toolCalls: body.toolCalls ?? [], model: body.model, usage: body.usage };
}

/**
 * What a file declares, run as the page runs it (places.json; a design's graph through places.designAt), once it is read:
 * null when it declares nothing.
 */
async function declaredBy(places, addr, { fresh = false, ms = 30000 } = {}) {
    if (fresh)
        places.forget(addr);
    if (isDesign({ address: addr })) {
        const d = await places.designAt(addr);
        if (d.error)
            throw Error(d.error);
        return d.empty ? null : d.run.graph;
    }
    let v = places.json(addr);
    for (let waited = 0; v === undefined && waited < ms; waited += 50) {
        await new Promise(r => setTimeout(r, 50));
        v = places.json(addr);
    }
    if (v === undefined)
        throw Error(l10n('workbench.ui.addr-was-not-read-in-time', '{addr} was not read in time', { addr }));
    if (v.error)
        throw Error(v.error);
    return v.empty ? null : v.doc;
}

/**
 * Run the turn of the writer of `kind` for `words` in the guest's home `home` (its drive's source). `global`: the
 * folder cloud://home/user-commandagi/global, as a source of its own. `places`: the shell's places (code runs). `conversation`: { start(title) → run, say(run, from,
 * text) } (devices.js). `by`: the page's person. `open(path)`: opens a file the turn wrote. → the turn's result.
 */
export async function guestWrite({ kind, words, home, global, places, conversation, by, open, step = messages => guestStep(kind, messages), log = () => { } }) {
    const writer = guestWriter(kind);
    const run = await conversation.start(words.slice(0, 120));
    await conversation.say(run, by, words);
    const stream = await run.open(null, writerStream(kind)), wrote = new Map();
    let shipped = null;
    const devices = () => shipped ??= global.list('devices').then(list => list.filter(e => e.kind === 'directory').map(e => ({ name: e.name, address: `${DEVICES}/${e.name}/definition.tsx` })));
    const tools = writerTools(kind, {
        devices,
        // Only a shipped definition: an address the listing does not hold is no definition (a robot of the guest's own
        // definitions is for a signed-in person's agent).
        definition: async addr => (await devices()).some(d => d.address === addr) ? declaredBy(places, addr) : null,
        // The turn replaces only what it wrote: a file at the path that this turn did not write is refused, never
        // overwritten (the guest's own file from an earlier turn stays).
        write: async (path, text) => {
            try {
                const r = await home.write(path, new TextEncoder().encode(text), { expect: wrote.get(path) ?? null });
                wrote.set(path, r?.version ?? await home.versionAt?.(path) ?? null);
            }
            catch (e) {
                if (changedElsewhere(e))
                    throw Error(l10n('workbench.ui.path-is-there-already-and-this-turn-did-not', '{path} is there already and this turn did not write it: choose another folder', { path }));
                throw e;
            }
        },
        declared: path => declaredBy(places, address(home.id, path), { fresh: true }),
        address: path => address(home.id, path),
    });
    const turn = `t-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const out = await writerTurn({ kind, words, by, step, tools, record: r => stream.append(r), turn });
    await stream.flush?.();
    const said = out.state === 'done' && out.text.trim() ? out.text : out.error ? l10n('workbench.ui.the-world-writer-stopped-error', 'I stopped: {error}', { error: out.error }) : null;
    if (said)
        await conversation.say(run, writer.agent, said);
    log(out.file ? l10n('workbench.ui.the-guest-writer-wrote-path', 'The writer wrote {path}', { path: out.file }) : l10n('workbench.ui.the-guest-writer-wrote-nothing', 'The writer wrote no file'));
    if (out.file)
        open(out.file);
    return { run, ...out };
}
