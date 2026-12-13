/**
 * Has a followed file been rewritten behind its reader? A recorded file only grows, except when a person erases one
 * record: its line is replaced by a marker, often with the file's size unchanged (docs/integrity.md § erasing one
 * record). A follower that holds an offset cannot see that from the size. This guard holds a SHA-256 per whole chunk of
 * the bytes the follower has handed over, and the last part chunk itself. `check` reads the file's prefix again and says
 * whether it is those bytes still. Both followers use it: the host's relay (local-host/relay.mjs) and the page
 * (files.js followFile). Pure: the caller gives the reads.
 */
export const GUARD_CHUNK = 64 * 1024;
/** Past this many bytes held, a follower stops guarding: the check reads the whole prefix. */
export const GUARD_MAX = 32 * 1024 * 1024;
const digest = async bytes => {
    const d = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
    let out = '';
    for (const b of d)
        out += b.toString(16).padStart(2, '0');
    return out;
};
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export function createPrefixGuard({ chunk = GUARD_CHUNK } = {}) {
    let digests = [], tail = new Uint8Array(0);
    const guard = {
        get length() { return digests.length * chunk + tail.length; },
        clear() { digests = []; tail = new Uint8Array(0); },
        /** The next bytes of the file, in order from where the guard's length stands. */
        async add(bytes) {
            let rest = bytes;
            if (tail.length) {
                rest = new Uint8Array(tail.length + bytes.length);
                rest.set(tail, 0);
                rest.set(bytes, tail.length);
            }
            let at = 0;
            for (; rest.length - at >= chunk; at += chunk)
                digests.push(await digest(rest.subarray(at, at + chunk)));
            tail = rest.slice(at);
        },
        /** Read the first `length` bytes of the file (`read(from, to)` → bytes) into an empty guard. */
        async prime(read, length) {
            guard.clear();
            for (let at = 0; at < length; at += chunk) {
                const got = await read(at, Math.min(length, at + chunk));
                if (got.length !== Math.min(length, at + chunk) - at)
                    return false;
                await guard.add(got);
            }
            return true;
        },
        /** Are the first `length` bytes of the file the bytes handed over? A short read is a change too. */
        async check(read) {
            for (let i = 0; i < digests.length; i++) {
                const got = await read(i * chunk, (i + 1) * chunk);
                if (got.length !== chunk || await digest(got) !== digests[i])
                    return false;
            }
            if (!tail.length)
                return true;
            const at = digests.length * chunk, got = await read(at, at + tail.length);
            return same(got, tail);
        }
    };
    return guard;
}
