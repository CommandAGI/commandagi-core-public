/**
 * A pick and place station's job hand-off (format `pick-place-job`, dialect `openpnp`, docs/devices.md § pick and place).
 * OpenPnP has no network control API: a job reaches it as files that it opens (world/openpnp.js writes them). This
 * channel makes that hand-off an action like any other. `load` writes a job's files into a new folder inside the unit's
 * OpenPnP jobs folder. The host records it before it writes, with its principal, under a standing grant (`send`). It does
 * not start OpenPnP or a job, and never moves a machine. A job runs in OpenPnP, and physical readiness belongs to the
 * commissioned route (docs/commissioning.md), not to this channel.
 *
 * Pure: the command shape, the file rules and the folder name. packages/runtime/local-host/drivers/openpnp-files.mjs writes.
 *
 * The channel is `{ dir: duplex, medium: records, format: pick-place-job, dialect: openpnp, transport: files }`. Its
 * stream's records.jsonl holds
 *   command { verb: 'load', name, files: [{ name, bytes }] }   the job's file names and sizes, before anything is written
 *   command { verb: 'status' }
 *   reply   { text, folder?, files? }                          what was written (or listed), never that OpenPnP ran it
 *   state   { status: idle | loaded | unknown, job? }
 *   note    stops and failures
 */
export const VERBS = Object.freeze(['load', 'status']);
export const MAX_FILES = 16;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_BYTES = 4 * 1024 * 1024;
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(xml|json|csv)$/i, NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };
/** A command record's action part, checked: { verb: 'load', name, files: { <file name>: <text> } } | { verb: 'status' }. */
export function validatePickPlaceCommand(record) {
    if (record?.verb === 'status')
        return { verb: 'status' };
    if (record?.verb !== 'load')
        return fail(`a pick-place-job channel takes ${VERBS.join(' or ')} (and stop), not ${record?.verb}`);
    if (typeof record.name !== 'string' || !NAME.test(record.name))
        fail('the job name is letters, digits, dots, dashes and underscores (64 at most)');
    const files = record.files;
    if (!files || typeof files !== 'object' || Array.isArray(files) || !Object.keys(files).length)
        fail('load is { verb: "load", name, files: { <file name>: <text> } }');
    const names = Object.keys(files);
    if (names.length > MAX_FILES)
        fail(`a job is at most ${MAX_FILES} files`);
    let total = 0;
    for (const n of names) {
        if (!FILE.test(n))
            fail(`${n}: a job file is a plain name ending .xml, .json or .csv (no folders)`);
        if (typeof files[n] !== 'string')
            fail(`${n}: the file's text`);
        const bytes = Buffer.byteLength(files[n]);
        if (bytes > MAX_FILE_BYTES)
            fail(`${n}: a job file is at most ${MAX_FILE_BYTES} bytes`);
        total += bytes;
    }
    if (total > MAX_BYTES)
        fail(`a job is at most ${MAX_BYTES} bytes in all`);
    return { verb: 'load', name: record.name, files };
}
/** The folder a job goes in: its name and the UTC time, so a load never writes over an earlier one. */
export const jobFolder = (name, date) => `${name}-${date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`;
