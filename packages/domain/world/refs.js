/**
 * The small rules the world files, the dashboards and the streams share. They live apart from `worlds.js` so a page that reads streams
 * does not carry the simulation engine `worlds.js` validates a scene with.
 */

import { isAddress } from './addresses.js';

/** A unit's uid (one unit in its world). A group has a uid too, in the same namespace: `#<uid>` names one thing. */
export const UNIT_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** A ref as a file holds it: a relative path (`..` allowed) or an address; never absolute on a disk, never empty. */
export const validRef = r => typeof r === 'string' && r.length > 0 && r.length <= 1024 && !r.includes('\\') && !r.includes('\0') && (isAddress(r) || (!r.startsWith('/') && r.split('/').every(s => s !== '')));
/**
 * Who may append records to a stream of this run: its own `reality` decides, never the file it is of, so an edit of a
 * world cannot change what a past run claims. Simulated and hardware records never mix in one run; a run with no
 * reality yet (a conversation) takes operator records only.
 */
export function mayAppend(run, src) {
    if (src === 'operator')
        return true;
    return run?.reality === 'physical' ? src === 'device' : run?.reality === 'simulation' ? src === 'sim' : false;
}
