/** One namespace, every primitive a file (docs/namespace.md). Pure path grammar: classify, never touch storage. */
import { catalogFile, codeFile } from './catalogs.js';
const DASHBOARD = codeFile('\\.dashboard');
const ID =/^[a-z0-9][a-z0-9-]*$/;
const STREAM = /^([a-z0-9][a-z0-9-]*)\.([a-z0-9][a-z0-9-]*)$/;
/** A stream folder: `<stream>@<replica>`, the strand of the replica that wrote it (docs/sync.md § rule 2). */
const STRAND = /^([^@/]+)@([a-z0-9][a-z0-9-]{0,62})$/;
const refuse = p => { throw Error(`invalid namespace path: ${p}`); };
/** Split and check a relative path: no leading slash, no empty or dot segments, no backslashes. */
function segments(path) {
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('\\'))
        refuse(path);
    const parts = path.split('/');
    if (parts.some(s => !s || s === '.' || s === '..'))
        refuse(path);
    return parts;
}
const id = (value, path) => ID.test(value) ? value : refuse(path);
const stem = (name, ext, path) => name.endsWith(ext) ? id(name.slice(0, -ext.length), path) : refuse(path);
/**
 * What a path is (docs/addresses.md): a device definition or its asset (`…/devices/<name>/…`), a dashboard, a world
 * (`…/worlds/<name>/world.tsx`), or a file of a run (`…/runs/<run>/…`, beside its world or in any folder). The path is
 * read from its end, so it may sit in any folder: `code/lab/worlds/bench/runs/r1/run.json` is a run of the world at
 * `code/lab/worlds/bench/world.tsx`. `at` (in the answer) is the folder the classified thing starts at.
 */
export function classify(path) {
    const s = segments(path);
    if (s.length === 1 && s[0] === 'inventory.json')
        return { kind: 'inventory', at: '' };
    const runAt = s.lastIndexOf('runs', s.length - 2);
    if (runAt >= 0 && s.length - runAt >= 3) {
        const r = classifyRun(s.slice(runAt + 1), path);
        if (r)
            return { ...r, at: s.slice(0, runAt).join('/') };
    }
    const devAt = s.lastIndexOf('devices', s.length - 2);
    if (devAt >= 0) {
        const rest = s.slice(devAt + 1), device = id(rest[0], path), at = s.slice(0, devAt).join('/');
        if (rest.length === 2 && catalogFile('devices', rest[1]))
            return { kind: 'device', device, at };
        // Its files: assets/model.glb (or model.local.glb: not redistributable, gitignored, fetched per machine), a .3d.tsx, …
        if (rest.length === 3 && rest[1] === 'assets')
            return { kind: 'device-asset', device, file: rest[2], local: /\.local\./.test(rest[2]), at };
    }
    // A dashboard (a multi-pane tab and its region tabs) or a dashboard template: one file (dashboards.js).
    const dashboard = s.length >= 2 && s.at(-2) === 'dashboards' && DASHBOARD.exec(s.at(-1));
    if (dashboard)
        return { kind: 'dashboard', dashboard: stem(s.at(-1), s.at(-1).slice(dashboard.index), path), at: s.slice(0, -2).join('/') };
    // A world is its file. What happened in it are its runs (beside it by default).
    if (s.length >= 3 && s.at(-3) === 'worlds' && catalogFile('worlds', s.at(-1)))
        return { kind: 'world', world: id(s.at(-2), path), at: s.slice(0, -3).join('/') };
    return refuse(path);
}
/** The files of one run: `[<run>, …]` (the segments after `runs/`). */
function classifyRun(r, path) {
    const run = ID.test(r[0]) ? r[0] : null;
    if (!run)
        return null;
    if (r.length === 2 && r[1] === 'run.json')
        return { kind: 'run', run };
    if (r.length === 2 && r[1] === 'steps.jsonl')
        return { kind: 'run-steps', run };
    // Who joined and left while it ran (units per channel, people, agents: runs.js).
    if (r.length === 2 && r[1] === 'members.jsonl')
        return { kind: 'run-members', run };
    if (r[1] === 'evidence' && r.length >= 3)
        return { kind: 'run-evidence', run };
    if (r[1] === 'streams' && r.length >= 4) {
        // The folder is one replica's strand. <uid>.<channel> is one channel of one unit; a bare <channel> is the run's
        // own (a thread's `chat`).
        const strand = STRAND.exec(r[2]) ?? refuse(path), name = strand[1];
        const m = STREAM.exec(name), own = !m && ID.test(name) ? name : null;
        if (!m && !own)
            refuse(path);
        const at = { run, stream: name, replica: strand[2], unit: m ? m[1] : null, channel: m ? m[2] : own }, f = r[3];
        if (r.length === 4 && f === 'stream.json')
            return { kind: 'stream', ...at };
        if (r.length === 4 && f === 'records.jsonl')
            return { kind: 'stream-records', ...at };
        // A bytes stream's one growing file (streams.js streamPaths).
        if (r.length === 4 && f === 'data.bin')
            return { kind: 'stream-data', ...at };
        // A media stream is one ordinary file that grows while it records (webm, mp4, mjpeg: concatenated stamped
        // JPEG frames, or an audio stream's clips: webm, ogg, wav, mp4; clips.js). Nothing here is virtual.
        const media = /^(video|audio)\.(webm|mp4|mjpeg|ogg|wav)$/.exec(f);
        if (r.length === 4 && media)
            return { kind: 'stream-media', ...at, medium: media[1], format: media[2] };
        if (f === 'input')
            return { kind: 'stream-input', ...at };
    }
    return refuse(path);
}
/** A world's file in a folder, by its folder name; a run's file in a folder holding `runs/` (a world's folder, by default). */
export const worldPath = name => `worlds/${name}/world.tsx`;
export const runPath = run => `runs/${run}/run.json`;
