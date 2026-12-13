/**
 * What the tasks timeline view reads and keeps (docs/formats.md § the timeline view), over the pane's drive:
 *   - the view's settings, the `tasks.timeline` key of the task folder's own `.commandagi/settings.json` (filters and the
 *     thread); the one settings model, no second store;
 *   - the `tasks` stream of a thread (`streams/tasks@<replica>/records.jsonl` of its run, docs/agent-clis.md § a thread's
 *     agent members), the thread the settings name, else the newest run under the folder that has one.
 * `files` is the pane's drive (`{ list(dir), read(path), write(path, bytes) }`). Pure apart from `files`.
 */
import { parseJsonc, settingsWithValue } from '../../../../domain/world/settings.js';
import { timelineSettings } from '../../../../domain/world/task-timeline.js';
import { parseRecords } from '../../../../domain/world/streams.js';
import { strandFile } from '../../../../domain/world/sync.js';
const decoder = new TextDecoder();
const text = bytes => (bytes ? (typeof bytes === 'string' ? bytes : decoder.decode(bytes)) : null);
const settingsPath = dir => `${String(dir ?? '').replace(/^\/+|\/+$/g, '') ? `${String(dir).replace(/^\/+|\/+$/g, '')}/` : ''}.commandagi/settings.json`;

/** The folder's settings file as an object ({} when it is absent or unreadable). */
async function readFile(files, dir) {
    const body = text(await Promise.resolve(files?.read?.(settingsPath(dir))).catch(() => null));
    try { return body ? parseJsonc(body) : {}; }
    catch { return {}; }
}
/** The view's settings of the folder: `{ status, label, member, host, thread? }`. */
export async function readTimelineSettings(files, dir) {
    return timelineSettings((await readFile(files, dir))['tasks.timeline']);
}
/** Keeps `value` as the folder's `tasks.timeline` (the other keys of the file stay). */
export async function writeTimelineSettings(files, dir, value) {
    const next = settingsWithValue(await readFile(files, dir), 'tasks.timeline', timelineSettings(value));
    await files.write(settingsPath(dir), new TextEncoder().encode(`${JSON.stringify(next, null, 2)}\n`));
}
/**
 * The runs under the folder that have a `tasks` stream, oldest first: `[{ run, records }]` (`run` is the run's folder,
 * `records` how many task records its strands hold). The picker offers these; the newest is the default.
 */
export async function listTimelineRuns(files, dir) {
    let paths;
    try { paths = (await files.list(String(dir ?? '').replace(/^\/+|\/+$/g, ''))).filter(p => strandFile(p)?.stream === 'tasks'); }
    catch { return []; }
    const runs = new Map();
    for (const p of paths) {
        const run = strandFile(p).run?.replace(/\/$/, '') ?? '';
        const n = parseRecords(text(await files.read(p).catch(() => null)) ?? '').records.length;
        runs.set(run, (runs.get(run) ?? 0) + n);
    }
    return [...runs].sort(([a], [b]) => a.localeCompare(b)).map(([run, records]) => ({ run, records }));
}
/** The person ref tasks use for the signed-in account (`user:<id>`, the id without its kind), or null when signed out. */
export function personRefOf(account) {
    const id = String(account?.id ?? '').split(':').pop();
    return id ? `user:${id}` : null;
}
/**
 * The records of the thread's `tasks` stream, from every host's strand, in time order, and the run they came from:
 * `{ records, run }`. `thread` is the path of the run's `run.json` (or its folder).
 */
export async function readTaskRecords(files, dir, thread) {
    let paths;
    try { paths = (await files.list(String(dir ?? '').replace(/^\/+|\/+$/g, ''))).filter(p => strandFile(p)?.stream === 'tasks'); }
    catch { return { records: [], run: null }; }
    const runOf = p => strandFile(p).run?.replace(/\/$/, '') ?? '';
    const want = thread ? thread.replace(/\/?run\.json$/, '').replace(/\/$/, '') : null;
    const runs = [...new Set(paths.map(runOf))];
    const run = want ?? runs.sort().at(-1) ?? null;
    if (run === null) return { records: [], run: null };
    const records = [];
    for (const p of paths.filter(p => runOf(p) === run))
        records.push(...parseRecords(text(await files.read(p).catch(() => null)) ?? '').records);
    return { records: records.sort((a, b) => String(a.t ?? a.at ?? '').localeCompare(String(b.t ?? b.at ?? ''))), run };
}
