/**
 * A KERNEL'S ANSWERS, KEPT BY WHAT WAS ASKED (docs/formats.md § logistics, pricing a plan): an op whose answer depends
 * only on its request is answered again at once when the same request comes again. A design's `check` is one: its
 * request holds the document, every file it places, the device definitions and the quantities, so the same request is
 * the same files. The key is the SHA-256 of the op and the request as JSON. A request asked again while the first is
 * running waits for that one. A refusal is not kept, and neither is an answer over `maxChars`; the newest `max`
 * answers are kept, in memory, for as long as the process that holds them. Each caller gets its own copy.
 * `ask(op, request, run)`: `run()` asks the kernel when nothing is kept.
 *
 * The local host's roll-ups (local-host/check-cli.mjs `designRollUps`) and the platform's (api-worker
 * data/design-rollups.ts) keep their checks here. Pure: no network, no file system.
 */
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export function kernelAnswers({ max = 64, maxChars = 16 * 2 ** 20 } = {}) {
    const kept = new Map(); // key → Promise<string>, oldest first
    return {
        get size() { return kept.size; },
        async ask(op, request, run) {
            const asked = JSON.stringify(request ?? {});
            const key = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${op}\n${asked}`)));
            let answer = kept.get(key);
            if (answer) {
                kept.delete(key);
                kept.set(key, answer);
            }
            else {
                answer = Promise.resolve().then(run).then(a => JSON.stringify(a));
                kept.set(key, answer);
                answer.then(text => { if (text.length > maxChars) kept.delete(key); }, () => kept.delete(key));
                while (kept.size > max)
                    kept.delete(kept.keys().next().value);
            }
            return JSON.parse(await answer);
        }
    };
}
