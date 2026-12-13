/**
 * Host driver `openpnp-files`: a pick and place station's job hand-off (format `pick-place-job`, dialect `openpnp`,
 * ../../../domain/world/protocols/pickplace.js). A person operates OpenPnP from its own application; it has no remote
 * control API here. So this driver does the one thing the host can do for it: put a job's files, as world/openpnp.js
 * writes them, in a new folder of the folder the unit keeps OpenPnP jobs in, where OpenPnP opens them (File > Open Job).
 * It starts nothing and moves nothing.
 *
 * Authority: the catalog row's `grant: 'send'`. A standing grant on the unit is enough to hand a job over; the host
 * checks it on every command. The driver records every load, with its principal, before it writes the first file. The
 * folder is a connection setting typed at connect time (an absolute path inside the home folder that already exists).
 * The driver creates one new subfolder per load. It never writes into or over an existing one, never follows a link
 * out, and never retries. A load that fails part-way says which files it wrote; the next load is its own recorded command.
 */
import { mkdir, writeFile, readdir, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validatePickPlaceCommand, jobFolder } from '../../../domain/world/protocols/pickplace.js';

const refused = (message, status = 422) => Object.assign(Error(message), { status });
export function createOpenPnpFiles({ now = () => new Date(), home = os.homedir() } = {}) {
    return {
        async open({ config = {}, onRecord = () => { }, onLog = () => { }, onStatus = () => { } } = {}) {
            const dir = typeof config.dir === 'string' ? config.dir.trim() : '';
            if (!dir || !path.isAbsolute(dir))
                throw refused('enter the folder OpenPnP jobs are kept in (an absolute path)');
            const relative = path.relative(home, path.resolve(dir));
            if (relative.startsWith('..') || path.isAbsolute(relative))
                throw refused('the jobs folder must be inside your home folder');
            const base = path.resolve(dir);
            if (!(await lstat(base).then(s => s.isDirectory() && !s.isSymbolicLink(), () => false)))
                throw refused(`${base} is not a folder here (create it first: nothing here creates the jobs folder itself)`);
            let state = 'idle', last = null;
            const setState = (status, job) => { state = status; last = job ?? last; onRecord({ src: 'device', kind: 'state', status, ...(job ? { job } : {}) }); onStatus(status, false); };
            setState('idle');
            onLog(`OpenPnP jobs go to ${base}`);
            return {
                get status() { return state; },
                busy: false,
                async send(record) {
                    const action = validatePickPlaceCommand(record);
                    if (action.verb === 'status') {
                        onRecord({ src: 'operator', kind: 'command', verb: 'status' });
                        const jobs = (await readdir(base, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name).sort();
                        onRecord({ src: 'device', kind: 'reply', text: `${jobs.length} job folder${jobs.length === 1 ? '' : 's'} in ${base}`, jobs });
                        return { jobs };
                    }
                    const folder = jobFolder(action.name, now()), target = path.join(base, folder), names = Object.keys(action.files);
                    // Record before the first file: the job as the driver will write it (names and sizes, not the contents).
                    onRecord({ src: 'operator', kind: 'command', verb: 'load', name: action.name, files: names.map(n => ({ name: n, bytes: Buffer.byteLength(action.files[n]) })) });
                    const written = [];
                    try {
                        await mkdir(target); // not recursive: an existing folder is an error, never written into
                        for (const n of names) {
                            await writeFile(path.join(target, n), action.files[n], { flag: 'wx', mode: 0o644 });
                            written.push(n);
                        }
                    }
                    catch (e) {
                        onRecord({ src: 'operator', kind: 'note', text: `load failed after ${written.length} of ${names.length} files (${e.code ?? e.message}); ${folder} may be incomplete; not retried` });
                        setState('unknown', folder);
                        throw refused(`the job was not fully written (${e.code ?? e.message}): ${written.length} of ${names.length} files are in ${folder}; not retried`, 502);
                    }
                    const text = `wrote ${names.length} files to ${folder}: open its .job.xml in OpenPnP (File > Open Job); nothing was started`;
                    onRecord({ src: 'device', kind: 'reply', text, folder, files: names });
                    setState('loaded', folder);
                    return { folder, files: names, text };
                },
                /** Safing: there is nothing to stop. A person stops OpenPnP in OpenPnP; this says so, once, in the record. */
                async stop() {
                    onRecord({ src: 'operator', kind: 'note', text: 'stop: this channel only hands files over; OpenPnP is stopped in OpenPnP' });
                    return { stopped: true, note: 'nothing to stop here' };
                },
                async close() { }
            };
        }
    };
}
export const { open } = createOpenPnpFiles();
