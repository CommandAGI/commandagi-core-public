/**
 * This page as a replica (docs/sync.md § the words): a browser has its own replica id, made once and kept in this
 * origin's storage. What the page records goes into its own stream folders, `<stream>@<id>` (a strand): a run the
 * devices view writes, a note the run replay appends to a conversation. Two browsers that write to one run write two
 * folders, so neither rewrites the other's lines. Where storage cannot be written (a private window) the id lasts as
 * long as the page: a later page is then another replica, which is the safe direction.
 */
import { REPLICA } from '../../domain/world/sync.js';
const KEY = 'commandagi-replica';
let held = null;
const made = () => `browser-${Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, '0')).join('')}`;
/** This browser's replica id: `browser-<8 hex>`. */
export function replicaId() {
    if (held)
        return held;
    try {
        const kept = localStorage.getItem(KEY);
        if (kept && REPLICA.test(kept))
            return (held = kept);
        held = made();
        localStorage.setItem(KEY, held);
    }
    catch {
        held ??= made();
    }
    return held;
}
