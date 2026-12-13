/**
 * `commandagi drive`: a folder of this computer as working state against a named Drive, as a clone stands to its remotes
 * (docs/sync.md § working state). The folder may be ahead of the Drive, behind it, or both.
 *
 *   status | diff    what a push and a pull would carry; changes no file of either side
 *   push             changes the Drive and nothing in the folder
 *   pull             changes the folder and nothing in the Drive
 *   write            puts a path into the Drive as it is here: an ordinary Drive write, with no plan and no merge
 *
 * Status, diff, push and pull are rounds of the sync engine (`syncPair`), with the working tree's rule of what a folder
 * holds, this host's journal of the folder and its bases for three-way merges. The host's own rounds use the same
 * journal, so the two agree on what each side has seen. No state of its own, and no running host needed.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseAddress } from '../../domain/world/addresses.js';
import { isSecretFile, neverSynced, treeHolds } from '../../domain/world/sync.js';
import { accountReplica, BASE_MAX, batchTakes, batchWriter, syncPair } from '../adapters/sync.js';
import { ChangedElsewhere, versionOf } from '../adapters/files.js';
import { apiOrigin, createAccount } from './account.mjs';
import { WORKING_TREE, checkoutPath } from './address-files.mjs';
import { readWithKey } from './keys.mjs';
import { addressOnThisHost, createMounts } from './mounts.mjs';
import { driveReplica, folderStore, hostBases } from './sync.mjs';
import { accountDoor, REQUEST_TIMEOUT_MS } from './sync-runner.mjs';
import { hostUploads } from './uploads.mjs';

const DRIVES = { dev: 'https://api-dev.commandagi.com', production: 'https://api.commandagi.com' };
// `.keys/` is key material: the Drive keeps it as secret files, and no diff prints it.
const SECRET = ['.keys'];
const USAGE = 'commandagi drive status|diff|push|pull <dev|production|url> [<folder>] | write <dev|production|url> <file or folder> [--to cloud://home/<account>/<path>] [--key <file>[:<VAR>]]';

/**
 * The direct write of `files` (an async iterable, so a folder is read as it goes), through the door a round uses: small
 * files in batches, every other file by itself. A file that is no longer the version named stops the command.
 */
export async function writeFiles(door, files) {
    const one = ({ path: at, bytes, ...how }) => door.write(at, bytes, how);
    const batch = batchWriter(door, {
        single: one,
        sent({ path: at, expect }, state) {
            if (state === 'changed')
                throw new ChangedElsewhere(at, null, expect);
        },
    });
    for await (const file of files)
        await (!file.secret && batchTakes(file.path, file.bytes.length) ? batch.add(file) : one(file));
    await batch.flush();
}

/** Where the folder is in a Drive: `--to`, else its place under `working/home+<account>/`. */
function placeInDrive(abs, to) {
    if (to) {
        const a = parseAddress(to), [, account, ...rest] = a.drive.slice('cloud://'.length).split('/');
        if (a.scheme !== 'cloud' || !account)
            throw Error(`--to names a place in an account's Drive (cloud://home/<account>/<path>), not ${to}`);
        return { account, inHome: [rest.join('/'), a.path].filter(Boolean).join('/') };
    }
    // `working/<checkout>/<path>`: the checkout's name is the address it holds (`home+<account>+<folder>`).
    const m = new RegExp(`/${WORKING_TREE}/([^/]+)(?:/(.+))?$`).exec(abs), held = m && checkoutPath(m[1]);
    if (!held)
        throw Error(`${abs} is not in a checkout under ${WORKING_TREE}/ (home+<account>[+<folder>…]): name its place with --to cloud://home/<account>/<path>`);
    const [, account, ...folder] = held.split('/');
    return { account, inHome: [...folder, m[2]].filter(Boolean).join('/') };
}

async function open({ drive, target, to, key, userDir, globalDir, examples, env }) {
    if (!DRIVES[drive] && !/^https?:\/\//.test(drive))
        throw Error(`no Drive named ${drive}: dev, production, or the platform's URL`);
    const api = apiOrigin({ COMMANDAGI_BASE_URL: DRIVES[drive] ?? drive });
    const signedIn = key ? null : await createAccount({ env, userDir }).credential();
    if (!key && (signedIn.api !== api || !signedIn.apiKey))
        throw Error(`this host holds no key for ${drive}: name one with --key <file>[:<VAR>]`);
    const apiKey = key ? (await readWithKey(key)).apiKey : signedIn.apiKey;
    const abs = path.resolve(target), dirs = { user: userDir, home: os.homedir(), global: globalDir, examples };
    const { account, inHome } = placeInDrive(abs, to);
    const door = accountDoor(api, apiKey, account, (url, init = {}) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS) }), { uploads: hostUploads(userDir) });
    return { abs, dirs, account, inHome, door, api, with: `cloud://home/${account}${inHome ? `/${inHome}` : ''}` };
}

/**
 * Where a folder is among this host's drives → { hostId, at } (a mount's place). The folder is a folder of this computer
 * even when it is the host's copy of a shipped folder (`global`, `examples`): those copies answer a cloud address, and
 * a round needs the local one (2026-11-25: `drive diff` of `working/home+user-commandagi+examples` died on a TypeError).
 */
export function placeOnThisHost(abs, dirs) {
    const own = d => (d && (abs === path.resolve(d) || abs.startsWith(path.resolve(d) + path.sep)) ? path.join(dirs.user, '.no-shipped-copy') : d);
    const here = { ...dirs, global: own(dirs.global), examples: own(dirs.examples) };
    const address = addressOnThisHost(abs, here), hostId = /^local:\/\/([^/]+)/.exec(address)?.[1];
    const at = hostId && createMounts({ hostId, ...here }).locate(address);
    if (at?.kind !== 'mount')
        throw Error(`${abs} is not in a drive of this host that it writes`);
    return { hostId, at };
}

/** The folder and the Drive as the two sides of a round. */
function sidesOf(s, userDir) {
    const { hostId, at } = placeOnThisHost(s.abs, s.dirs);
    // One `holds` for the walk and the round: the ignore files the walk meets rule on the plan too.
    const holds = treeHolds();
    return {
        holds,
        local: driveReplica({ hostId, userDir, mount: at.mount, root: at.root, folder: at.rel, holds }),
        drive: accountReplica(s.door, { folder: s.inHome, secret: SECRET, holds }),
    };
}
const round = ({ local, drive, holds }, userDir, how) => syncPair(local, drive, { holds, bases: hostBases(userDir), ...how });

/** Which way an action of the plan goes: `ahead` (a push carries it), `behind` (a pull does), `both`; null: no file. */
const wayOf = act => (act.do === 'note' ? null
    : act.do === 'copy' || act.do === 'grow' ? (act.from === 'a' ? 'ahead' : 'behind')
        : act.do === 'remove' ? (act.at === 'b' ? 'ahead' : 'behind')
            : 'both');
const changeOf = act => (act.do === 'remove' ? 'removed' : act.do === 'copy' && act.expect === null ? 'added' : 'changed');

async function plan(sides, userDir) {
    const r = await round(sides, userDir, { planOnly: true });
    if (r.stopped)
        throw Error(r.stopped);
    return { ...r.planned, moves: r.planned.actions.filter(wayOf) };
}

/** The changes as `git diff` of the Drive's version and the folder's. A secret file and a large file are only named. */
async function diffText({ local, drive }, { a, b, moves }) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'commandagi-drive-diff-')), unshown = [];
    try {
        await mkdir(path.join(tmp, 'drive'));
        await mkdir(path.join(tmp, 'folder'));
        for (const { path: rel } of moves) {
            const here = a[rel]?.id ? a[rel] : null, there = b[rel]?.id ? b[rel] : null;
            const why = isSecretFile(rel, SECRET) ? 'a secret file' : Math.max(here?.size ?? 0, there?.size ?? 0) > BASE_MAX ? 'a large file' : null;
            if (why) {
                unshown.push(`${rel}: ${why}, not shown\n`);
                continue;
            }
            for (const [name, side, entry] of [['folder', local, here], ['drive', drive, there]])
                if (entry) {
                    const file = path.join(tmp, name, rel);
                    await mkdir(path.dirname(file), { recursive: true });
                    await writeFile(file, await side.read(rel));
                }
        }
        // Exit code 1 is "they differ". A person's git settings (a pager, an external diff) do not apply here.
        const out = await promisify(execFile)('git', ['diff', '--no-index', '--no-renames', '--no-color', '--no-ext-diff', '--', 'drive', 'folder'], { cwd: tmp, maxBuffer: 256 * 1024 * 1024, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
            .catch(e => { if (e.code === 1) return e; throw e; });
        return out.stdout + unshown.join('');
    }
    finally {
        await rm(tmp, { recursive: true, force: true });
    }
}

/** The files of `write`, read one at a time, each with the version the Drive holds now. */
async function* filesToWrite(s, isFolder) {
    // A listing of a file's own path answers that file, so a file at a Drive's root does not list the Drive.
    const { entries } = await s.door.syncListing(s.inHome), holds = treeHolds();
    const rels = isFolder ? (await folderStore(s.abs, { holds }).list({ links: [] })).map(f => f.path) : [''];
    for (const rel of rels) {
        const at = [s.inHome, rel].filter(Boolean).join('/');
        // A named file goes even when an ignore rule covers it; these never go.
        if (neverSynced(at) || at.split('/').includes('.git'))
            throw Error(`${at} is never carried to a Drive`);
        const bytes = await readFile(path.join(s.abs, rel)), expect = entries[at]?.id ?? null;
        s.seen++;
        if (expect === await versionOf(bytes))
            continue;
        s.wrote.push(at);
        yield { path: at, bytes, expect, ...(isSecretFile(at, SECRET) ? { secret: true } : {}) };
    }
}

export async function driveCli(argv, { userDir, globalDir, examples, write, out = process.stdout, env = process.env }) {
    const valued = new Set(['--to', '--key']), words = argv.filter((a, i) => !valued.has(a) && !valued.has(argv[i - 1]));
    const value = name => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
    const [cmd, name, target = '.'] = words;
    if (!['status', 'diff', 'push', 'pull', 'write'].includes(cmd) || !name || (cmd === 'write' && words.length < 3))
        throw Error(USAGE);
    const s = await open({ drive: name, target, to: value('--to'), key: value('--key'), userDir, globalDir, examples, env });
    const where = { drive: name, folder: s.abs, with: s.with };
    if (cmd === 'write') {
        Object.assign(s, { seen: 0, wrote: [] });
        await writeFiles(s.door, filesToWrite(s, (await stat(s.abs)).isDirectory()));
        return write({ ...where, wrote: s.wrote, same: s.seen - s.wrote.length });
    }
    if (cmd === 'pull')
        await mkdir(s.abs, { recursive: true });
    const sides = sidesOf(s, userDir);
    if (cmd === 'status' || cmd === 'diff') {
        const planned = await plan(sides, userDir);
        if (cmd === 'diff')
            return void out.write(await diffText(sides, planned));
        const listOf = way => planned.moves.filter(m => wayOf(m) === way).map(m => ({ path: m.path, change: changeOf(m) }));
        return write({ ...where, ahead: listOf('ahead'), behind: listOf('behind'), both: planned.moves.filter(m => wayOf(m) === 'both').map(m => m.path) });
    }
    const r = await round(sides, userDir, { only: cmd === 'push' ? 'b' : 'a' });
    if (r.stopped)
        process.exitCode = 1;
    write({ ...where, moved: r.done.filter(d => d.do !== 'note').length, settled: r.settled, waiting: r.refrained.length, skipped: r.skipped.length, failed: r.failed, problems: r.problems, stopped: r.stopped });
}
