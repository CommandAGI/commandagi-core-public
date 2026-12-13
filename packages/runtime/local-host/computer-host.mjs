/**
 * This computer as the host lends it (docs/computer-use.md): one screen overlay for every session, whether the overlay
 * is on for this host (settings.json `computer.overlay`, off by default), the evaluator that turns a `.draw.tsx` an
 * agent sends into its op graph, who has taken this computer over (a person pauses every agent on it until they hand
 * back), and the session the platform link drives (the cloud agent loop). The `computer`
 * driver (./drivers/computer.mjs) is the one implementation; this module only shares what is per host.
 */
import { createOverlay } from './overlay.mjs';
import { runCodeHeadless } from './code.mjs';
import { createComputer, createTakeOver } from './drivers/computer.mjs';
import { COMPUTER_AGENTS, SETTINGS } from '../../domain/world/settings.js';
import { computerControlSpecs } from '../../domain/world/protocols/computer-use.js';


/**
 * → { overlay, overlayOn(), evaluateDrawing(code), takeOver, platformLink(), close() }. `settings()` resolves the merged settings
 * of this host (get(key)). `overlayEmbedder` is the desktop app's overlay windows.
 */
export function createComputerHost({ settings = async () => ({ get: () => undefined }), overlayEmbedder = null, env = process.env, platform = process.platform, evaluate = runCodeHeadless, driver = createComputer({ env, platform }), log = () => { } } = {}) {
    const overlay = createOverlay({ env, platform, embedder: overlayEmbedder, log });
    const host = {
        overlay,
        /** The caller supplies its already authorized computer session and the target's state check. */
        async runGoal(args) {
            if (typeof args.verifyTarget !== 'function') return { done: false, verified: null, steps: 0, final: 'A target-state verifier is required.' };
            const name = (await settings()).get('computer.agent') ?? SETTINGS['computer.agent'].default;
            if (!COMPUTER_AGENTS.includes(name)) throw Error('Unknown computer-use agent');
            const { run } = await import(`./cua/harnesses/${name}.mjs`);
            const out = await run({ log: () => {}, ...args });
            let verified = false;
            try { verified = (await args.verifyTarget()) === true; } catch { /* An unavailable target cannot attest success. */ }
            return { ...out, done: verified, verified, agent: name };
        },
        /** One per host: every session of the computer driver here drives the same screen. */
        takeOver: createTakeOver(),
        /** Whether a run that does not say has the overlay on: this host's settings.json `computer.overlay`, read now. */
        overlayOn: async () => (await settings()).get('computer.overlay') === true,
        /** Whether the overlay cursor jumps and fades instead of travelling: settings.json `computer.reducedMotion`, read now. */
        reducedMotion: async () => (await settings()).get('computer.reducedMotion') === true,
        /** A `.draw.tsx` (a `<drawing>`) → its op graph, in this host's code sandbox. */
        async evaluateDrawing(code) {
            const { graph } = await evaluate({ path: 'overlay.draw.tsx', source: code });
            return graph;
        },
        /**
         * What the platform link (the old computer-host-daemon's HostManager, ./platform.mjs) drives: this computer
         * through the same driver. Its actions arrive authorized by the platform (standing grants checked by the api
         * worker before it sends, recorded in the thread); the first one arms the session with the platform as `by`.
         */
        platformLink() {
            let session = null, opening = null;
            const records = [];
            const open = () => opening ??= (async () => {
                session = await driver.open({ channel: { id: 'computer' }, unit: { key: 'platform:this-computer', uid: 'this-computer' }, config: {}, onRecord: r => { records.push(r); if (records.length > 200)
                        records.shift(); log(`[computer] ${JSON.stringify(r).slice(0, 300)}`); }, onLog: line => log(`[computer] ${line}`), services: { computer: host } });
                return session;
            })();
            return {
                /**
                 * The controls the link declares (synchronous: host-core reads them when it announces): one channel,
                 * the input verbs, schemas bounded by the latest frame once the session has one, else unbounded.
                 */
                controls: () => computerControlSpecs(session?.frame ?? null),
                /** One platform control ({ type: verb, ...payload }) → what it changed. */
                async execute(action) {
                    const s = await open();
                    const { type, channelId: _c, ...payload } = action ?? {};
                    if (type === 'stop')
                        return s.stop();
                    if (!s.status.startsWith('armed'))
                        await s.send({ verb: 'arm', confirmed: true, confirmedUnitKey: 'platform:this-computer', by: 'the platform (a standing grant checked by the api worker)' });
                    const r = await s.send({ verb: type, ...payload });
                    return r?.frame ? { ...r, frame: { id: r.frame.id, width: r.frame.width, height: r.frame.height } } : r;
                },
                /** A frame for the link's stream: { png (base64), width, height, id }. */
                async capture() {
                    const s = await open();
                    const { frame, png } = await s.png({ fresh: true });
                    return { png, width: frame.width, height: frame.height, id: frame.id };
                },
                /** An overlay program from the platform: { drawing | code, ttlMs }. */
                async overlay(program) {
                    const s = await open();
                    // The SVG stays here: the platform hears what was drawn on which frame, not the markup.
                    const { svg: _svg, ...drawn } = await s.send({ verb: 'annotate', ...(program?.drawing !== undefined ? { drawing: program.drawing } : {}), ...(program?.code !== undefined ? { code: program.code } : {}), ...(program?.ttlMs ? { ttlMs: program.ttlMs } : {}) });
                    return drawn;
                },
                stop: async () => session?.stop(),
                records: () => [...records],
                async close() { await session?.close(); session = null; opening = null; }
            };
        },
        close() { overlay.close(); }
    };
    return host;
}
