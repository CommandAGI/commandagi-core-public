/**
 * DRIVE BATCHES: what one request of `POST /drive/batch/write` and `POST /drive/batch/visibility` takes
 * (docs/api-worker.md § batch writes), held by the worker and by every client from this one place, so a client never
 * sends a batch the route refuses.
 *
 * A batch holds plain files. What a door must read one at a time takes the per-file door: an authority file or anything
 * in `.commandagi/`, a strand (it only grows), an action file, a secret file (it is in no index, and a batch indexes
 * what it writes) and anything inside `.git`.
 */
import { isAccountAuthorityPath, keepsGrowth } from './world-authority.js';
import { actionFileOf } from './action-files.js';
import { isSecretFile } from './sync.js';

/**
 * One write request. 50 files keep a request under D1's 1000 queries (the derived indexes read about nine rows a file);
 * a script is judged and applied in the request, so ten with forty other files still fit. `body` is the bound on any
 * JSON body (`PARSED_BODY_MAX`), and base64 makes a file a third larger in it.
 */
export const DRIVE_BATCH_WRITE = Object.freeze({ files: 50, scripts: 10, fileBytes: 1024 * 1024, body: 8 * 1024 * 1024 });
/** One visibility request: about ten queries a file, and each script is judged and applied in the request. */
export const DRIVE_BATCH_VISIBILITY = Object.freeze({ files: 50, scripts: 25 });

/** A script file: a write takes {@link DRIVE_BATCH_WRITE}`.scripts` of them. */
export const BATCH_SCRIPT = /(^|\/)[^/]+\.script\.(?:[jt]sx|py|rs)$/i;
/** What one file adds to a write's JSON body at most: its bytes in base64, its names and a journal entry. */
export const batchFileBytes = size => Math.ceil(size / 3) * 4 + 8 * 1024;

/** Why a batch may not write the file at `path` (its folders and name joined by `/`), or null when it may. */
export function batchWriteRefusal(path) {
    const full = String(path ?? '').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
    const parts = full.split('/');
    if (parts.includes('.commandagi') || isAccountAuthorityPath(full))
        return "a .commandagi/ file or an authority file (a level's settings, a run's record or members) takes the per-file door";
    if (parts.includes('.git'))
        return 'a file inside .git belongs to the repository';
    if (keepsGrowth(full))
        return 'a strand only grows; it takes the per-file door';
    if (actionFileOf(full))
        return 'an action file (a market file, an outreach run) is written through its action route';
    if (isSecretFile(full))
        return 'a secret file stays private to its account and out of every index; it takes the per-file door';
    return null;
}
