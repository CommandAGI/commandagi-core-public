import { createScreens } from './screens.mjs';
import { closeOrphanStreams } from './orphan-streams.mjs';
import { watchMemory } from './memory-line.mjs';
import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, readFile, readdir, mkdir, mkdtemp, writeFile, rename, realpath, appendFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRequest, resolveWithin, hiddenSegments, cspFor, LOOPBACK_HOST, resolveRoots } from './paths.mjs';
import { globalListing, globalModel } from './global-models.mjs';
import { fetchedAsset } from './fetched-assets.mjs';
import { staleServed } from './built-from.mjs';
import { listFolder } from './listing.mjs';
import { validateWorld } from '../../domain/world/worlds.js';
import { validateDevice } from '../../domain/world/models.js';
import { declaredIn, importTextAt, ontologyFormatOf } from './ontology.mjs';
import { searchPath, codeFile } from '../../domain/world/catalogs.js';
import { parseAddress, address } from '../../domain/world/addresses.js';
import { parseJsonc, validateSettingsFile, mergeSettings } from '../../domain/world/settings.js';
import { parseRecents, serializeRecents } from '../../domain/world/recents.js';
import { createMarket } from './market.mjs';
import { createShipping } from './shipping.mjs';
import { hostPlatform } from './platform-grants.mjs';
import { createMcp, createWindows } from './mcp.mjs';
import { createAgentClis, AGENT_TURNS } from './agent-clis.mjs';
import { createTraceJudgeFollower } from './trace-judge.mjs';
import { createQuestions } from './questions.mjs';
import { flushSeals } from './strands.mjs';
import { eraseRecord } from './erase.mjs';
import { createHome } from './home.mjs';
import { createTriggers } from './triggers.mjs';
import { createScoutTimer } from './scouts.mjs';
import { createVpn } from './vpn.mjs';
import { createDeviceHost } from './devices.mjs';
import { createComputerHost } from './computer-host.mjs';
import { createControl, folderSink } from './control.mjs';
import { createFollow } from './follow.mjs';
import { createTestPlans } from './testplans.mjs';
import { createRollouts } from './rollouts.mjs';
import { createImageStore } from './firmware-images.mjs';
import { createNetwork } from './network.mjs';
import { createRelay, forgotReason } from './relay.mjs';
import { cloudComputerPlace } from './cloud-computer.mjs';
import { hostKey, createBlockFeed, createAnchors, createSealRecovery, createIntegrity, publicChain } from './integrity.mjs';
import { sealGroupLog, sealGroupsDir, standsAt, appendAt, sweepSealGroups, SEAL_GROUPS } from './seal-groups.mjs';
import { encodeFollowFrame } from '../../domain/world/relay-frames.js';
import { runHostCode } from './host-code.mjs';
import { compileRust, RUST_LIMITS } from './rust.mjs';
import { HOST_ID } from '../../domain/world/network.js';
import { addGrant, grantsPath, credentialsPath, readGrants } from './grants.mjs';
import { gitInit, gitTopInfo, gitStatus, gitOperation, GitRefusal, CLOUD_ONLY } from './tools.mjs';
import { diffVersions } from './design-diff.mjs';
import { reviewChanges } from './change-proposals.mjs';
import { makeRelease, releaseStatusOf } from './release.mjs';
import { loadDocumentTools } from './threed-cli.mjs';
import { designBuilder } from './design-build.mjs';
import { createHere } from './here.mjs';
import { createMounts, MOUNT_NAME } from './mounts.mjs';
import { createConnectorMounts } from './connector-mounts.mjs';
import { createCatalog } from './catalog.mjs';
import { createAgentWrites, runRecordReader } from './agent-writes.mjs';
import { onRunRecord } from './run-records.mjs';
import { chmod, unlink, copyFile, lstat } from 'node:fs/promises';
import { createBackend } from './backend.mjs';
import { createTerrainTiles } from './terrain-tiles.mjs';
import { createGroundTiles } from './ground-tiles.mjs';
import { runningVersion } from './version.mjs';
import { collectHostTelemetry, detectStuckGpuJobs } from './host-telemetry.mjs';
import { acquireGpuLease, releaseGpuLease, listGpuLeases } from './gpu-leases.mjs';
import { registerWorkload, listWorkloads, getWorkload, removeWorkload, probeWorkload, probeInferenceRuntimes } from './inference-broker.mjs';
import { validateVersionInfo } from '../../domain/world/version.js';
import { createAccount, foreignRequest, gitCredentials } from './account.mjs';
import { createSyncRunner } from './sync-runner.mjs';
import { createLocalPlatform, platformReplica } from './local-platform.mjs';
import { kernelPlaces } from '../../domain/world/kernels.js';
import { secretsPath, accountsHeld, heldSecret } from './secrets.mjs';
import { createComputacoPlacement } from './computaco-placement.mjs';
import { createWebSearch } from './web-search.mjs';
import { createSystemOne } from './system-one.mjs';
import { createFileSearch } from './file-search.mjs';
import { forwardTimestamp } from './pdf.mjs';
import { SYSTEMS_FILE, checkSystemsFile } from './systems.mjs';
import { createWorkflowSessions, hostSecrets } from './workflows.mjs';
import { createFlowRobots } from './flow-robot.mjs';
import { createFlowChains } from './cua/flow-chain.mjs';
import { createFlowComputers } from './cua/flow-computer.mjs';
import { FLOW } from '../../domain/world/flows.js';
import { ERROR_STATUS as WEB_ERROR_STATUS } from '../../domain/world/web-search.js';
import { createWatches, serveWatch } from './watch.mjs';
import { createMoves, movesPath, MOVED_TO_HEADER, MOVES_FILE } from './moves.mjs';
import { TRASH_DIR } from '../../domain/world/sync.js';
import { createSources } from './sources.mjs';
import { requestExpectation, requiredExpectation, writeExpected, withFileLock, versionAt, versionOf, listedVersion, etagOf, changedElsewhere, configureVersionCache, closeVersionCache } from './versions.mjs';
import { SYNC_STATE, closeDriveJournals } from './sync.mjs';
import { SIGN_INS } from './agent-sign-ins.mjs';
import { WORKTREES } from './thread-tasks.mjs';
import { createCallers } from './callers.mjs';
import { createAgentDoor } from './agent-door.mjs';
import { createCostReporter } from './agent-cost-report.mjs';
const { coreRoot, repoRoot } = resolveRoots(import.meta.url);
/**
 * Files in the user folder that are never listed or served: the agent connection (mcp.json: a token) and the host's
 * config (host.json: the platform link's settings, this host's id, its paired hosts) and the principal credentials'
 * hashes and trusted account keys (principals.json).
 */
/** How long /devices/streams waits for an open page to say which streams it holds. */
const HELD_ASK_MS = 1500;
/** How long a host waits for the cloud to take the word of a post that says now. */
const CLOUD_WORD_MS = 10000;
const SEALS_ANCHORED = 'seals-anchored.json';
const HOST_PRIVATE = ['mcp.json', 'host.json', 'principals.json', 'focus.json', SEALS_ANCHORED, MOVES_FILE, 'workloads.json', 'workloads.json.lock', 'gpu-leases.json', 'gpu-leases.json.lock', 'credential-requests.jsonl', 'credential-requests.jsonl.lock'];
/**
 * The host's own state under the user folder: the files above (`moves.json`: the moves its rename made, ./moves.mjs),
 * the sync journals (`sync/`, ./sync.mjs), the agent
 * CLIs' named sign-ins (`sign-ins/`, ./agent-sign-ins.mjs: each a CLI's own config folder, its credentials in it),
 * each agent run's private files (`agent-turns/`: a turn's MCP credential, ./agent-clis.mjs), and the worktrees of
 * the tasks a thread's members work (`worktrees/`: a copy of a repository per task, ./thread-tasks.mjs), and the
 * device-sealed groups that wait for their seal (`seal-groups/`, ./seal-groups.mjs).
 */
const HOST_STATE = [SYNC_STATE, SIGN_INS, AGENT_TURNS, WORKTREES, SEAL_GROUPS];
const hostPrivate = rel => rel === 'screens' || rel.startsWith('screens/') || HOST_PRIVATE.includes(rel) || HOST_STATE.some(d => rel === d || rel.startsWith(`${d}/`));
/**
 * The two files under a folder's .commandagi/ the host reads and writes through a drive: the folder's settings
 * (domain/world/settings.js) and its recent files (domain/world/recents.js), plain files written whole.
 * `<folder>/.commandagi/<name>.json` of any folder of a drive but the home drive's root (whose .commandagi is the user
 * level, with its own door).
 */
const FOLDER_LEVEL_FILE = /^(.+)\/\.commandagi\/(settings|recents)\.json$/;
/**
 * This computer's own levels: global (its copy of cloud://home/user-commandagi/global) and user (~/.commandagi). Every other folder is a
 * folder of a drive, named by its address (./mounts.mjs, docs/addresses.md).
 */
export function defaultDirs(env = process.env) {
    return { global: env.COMMANDAGI_GLOBAL_DIR ?? path.join(repoRoot, 'working/home+user-commandagi+global'), user: env.COMMANDAGI_USER_DIR ?? path.join(os.homedir(), '.commandagi') };
}
async function ensureUserDir(dir) {
    await mkdir(path.join(dir, 'devices'), { recursive: true });
    await mkdir(path.join(dir, 'worlds'), { recursive: true });
    await writeFile(path.join(dir, 'README.md'), '# commandagi user level\n\nYour own device definitions (`devices/<name>/definition.tsx` + its `assets/`), worlds (`worlds/<name>/world.tsx`: physical or simulation, and the devices placed in them, each named by ref) and dashboards. Every list of devices, worlds and templates looks here after the folders above the pane, and before what ships. `settings.json` holds your preferences (theme, 3D quality, default editors); `recents.json` your recent files.\n', { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST')
        throw e; });
}
/**
 * Every write comes from the commandagi page itself: its Origin, plus the per-launch token the server put in its HTML,
 * sent as a custom header (which also forces a CORS preflight, so other sites cannot even send the request).
 */
function writeGuard(req, token) {
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)
        return [403, 'writes must come from the commandagi page'];
    const presented = req.headers['x-commandagi-window'];
    if (typeof presented !== 'string' || typeof token !== 'string')
        return [401, 'missing or wrong page token'];
    const a = Buffer.from(presented, 'utf8');
    const b = Buffer.from(token, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b))
        return [401, 'missing or wrong page token'];
    return null;
}
const IMMUTABLE_DIGEST = /^[0-9a-f]{64}$/i;
function maybeImmutableCacheControl(reqUrl, etag) {
    const idx = (reqUrl ?? '').indexOf('?');
    if (idx < 0 || !etag)
        return null;
    const v = new URLSearchParams(reqUrl.slice(idx + 1)).get('v');
    if (!v || !IMMUTABLE_DIGEST.test(v))
        return null;
    const clean = String(etag).replace(/^W\//, '').replace(/^"|"$/g, '');
    return clean.toLowerCase() === v.toLowerCase() ? 'private, max-age=31536000, immutable' : null;
}
async function readBody(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > limit)
            throw Object.assign(Error('too large'), { status: 413 });
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
async function atomicWrite(target, bytes) {
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.part`;
    await writeFile(tmp, bytes);
    await rename(tmp, target);
}
/**
 * A file of the user level the page writes (~/.commandagi, local://<host>/home/.commandagi): settings.json and
 * recents.json (their own checks), and any file under devices/, worlds/ and dashboards/ — a world.tsx that runs must
 * declare a valid world, a definition.tsx that runs a valid device definition. Code is edited through states that do
 * not run: such a file is written, and it reads as nothing until it runs (./catalog.mjs). Every write names the version it replaces (If-Match, or
 * If-None-Match: * for a new file; 412 when it changed elsewhere). Nothing else of the user level is written here: its
 * grants, credentials and the host's own files are never reached over HTTP.
 */
/**
 * What a world or a definition in code that is being written declares; null when it is empty or does not run yet. One
 * that runs and declares something else is refused (422).
 */
async function declaredWrite(userDir, rel, bytes) {
    const format = ontologyFormatOf(rel);
    if (format !== 'world' && format !== 'device')
        return null;
    // What it imports by relative path is read beside it in the user level, as the host reads it.
    const at = path.join(userDir, rel);
    const d = await declaredIn(at, bytes.toString('utf8'), importTextAt(at, userDir)).catch(e => {
        if (e.ran)
            throw Object.assign(Error(e.message), { status: 422 });
        return null;
    });
    return d?.doc ?? null;
}
async function saveUserFile(req, userDir, rel) {
    if (rel === 'settings.json')
        return saveSettingsFile(req, path.join(userDir, 'settings.json'));
    if (rel === 'recents.json')
        return saveRecentsFile(req, path.join(userDir, 'recents.json'));
    if (!/^(devices|worlds|dashboards)\/./.test(rel) || rel.split('/').some(x => !x || x === '..' || x.startsWith('.')) || rel.includes('\0') || rel.includes('\\'))
        return [403, 'the user level is written in settings.json, recents.json, devices/, worlds/ and dashboards/ only'];
    let expect, bytes;
    try {
        expect = requiredExpectation(req.headers);
        bytes = await readBody(req, 64 * 1024 * 1024);
        const declared = await declaredWrite(userDir, rel, bytes);
        if (codeFile('^worlds/[^/]+/world').test(rel) && declared) {
            const w = validateWorld(declared);
            if (w.id !== undefined)
                return [422, 'a world is named by its file (its address), never by an id field'];
        }
        if (codeFile('^devices/[^/]+/definition').test(rel) && declared)
            validateDevice(declared, rel);
    }
    catch (e) {
        return [e.status ?? 422, e.message];
    }
    let target;
    try {
        target = await driveTarget(userDir, rel, { forbidden: [] });
    }
    catch (e) {
        return [e.status ?? 403, e.message];
    }
    return writeExpected(target, expect, bytes, b => atomicWrite(target, b), rel);
}
/** The shell's events log at the user level: one file a day, which only grows (docs/regions.md § events). */
const EVENTS_FILE = /^events\/\d{4}-\d{2}-\d{2}\.jsonl$/;
/**
 * POST /user/events/<yyyy-mm-dd>.jsonl: one or more lines of the page's events log, appended. Nothing else of the user
 * level is appended to, and this file is never replaced or removed by a page: it is a record that only grows.
 */
async function appendUserEvents(req, userDir, rel) {
    if (!EVENTS_FILE.test(rel))
        return [403, 'the user level takes appends in events/<yyyy-mm-dd>.jsonl only'];
    const bytes = await readBody(req, 64 * 1024);
    if (!bytes.length || bytes[bytes.length - 1] !== 0x0a)
        return [422, 'an events append is whole lines, each ending in a newline'];
    const target = path.join(userDir, rel);
    return withFileLock(target, async () => {
        const size = (await stat(target).catch(e => { if (e.code === 'ENOENT')
            return null; throw e; }))?.size ?? 0;
        await mkdir(path.dirname(target), { recursive: true });
        await appendFile(target, bytes);
        return [204, '', 'text/plain', { 'x-commandagi-size': String(size + bytes.length) }];
    });
}
/**
 * A settings.json (core/settings.js): JSON with comments, checked against the schema, stored exactly as sent so the
 * person's comments survive. Used for ~/.commandagi/settings.json and the project's .commandagi/settings.json.
 */
async function saveSettingsFile(req, target) {
    let text, expect;
    try {
        expect = requiredExpectation(req.headers);
        text = (await readBody(req, 64 * 1024)).toString('utf8');
        validateSettingsFile(parseJsonc(text));
    }
    catch (e) {
        return [e.status ?? 422, e.message];
    }
    return writeExpected(target, expect, Buffer.from(text.endsWith('\n') ? text : text + '\n'), bytes => atomicWrite(target, bytes), 'settings.json');
}
/** A recents.json (domain/world/recents.js): the entries are checked and the file is written whole, naming the version read. */
async function saveRecentsFile(req, target) {
    let text, expect;
    try {
        expect = requiredExpectation(req.headers);
        text = (await readBody(req, 64 * 1024)).toString('utf8');
        if (!Array.isArray(JSON.parse(text)?.recent))
            return [422, 'recents.json is { "recent": [ { scope, source, path, t }, … ] }'];
        text = serializeRecents(parseRecents(text));
    }
    catch (e) {
        return [e.status ?? 422, e.message];
    }
    return writeExpected(target, expect, Buffer.from(text), bytes => atomicWrite(target, bytes), 'recents.json');
}
/**
 * A path of a drive (its folder `home` on this computer) this host may write for the page (docs/addresses.md):
 * relative, no `..`, no dotfile segment but a folder's `.commandagi/settings.json` or `.commandagi/recents.json`
 * (FOLDER_LEVEL_FILE) and a folder's own `.view.json`; nothing under the user level, this host's copy of cloud://home/user-commandagi/global
 * or its examples (those have their own doors, or are never written); nothing through a link that leads out of the
 * drive. → the absolute target.
 */
async function driveTarget(home, relative, { forbidden = [] } = {}) {
    if (typeof relative !== 'string' || !relative || relative.includes('\0') || relative.includes('\\') || relative.split('/').some(x => !x || x === '..'))
        throw Object.assign(Error('not a writable path'), { status: 403 });
    if (hiddenSegments(relative) && !FOLDER_LEVEL_FILE.test(relative))
        throw Object.assign(Error('dotfiles are not written (but a folder\'s .commandagi/settings.json and recents.json)'), { status: 403 });
    const realRoot = await realpath(home), target = path.resolve(realRoot, relative);
    if (!target.startsWith(realRoot + path.sep))
        throw Object.assign(Error('outside its drive'), { status: 403 });
    // The nearest folder that exists (a write may make the folders below it) must resolve inside home too.
    let probe = path.dirname(target);
    for (;;) {
        const real = await realpath(probe).catch(e => e.code === 'ENOENT' ? null : Promise.reject(e));
        if (real) {
            if (real !== realRoot && !real.startsWith(realRoot + path.sep))
                throw Object.assign(Error('outside its drive'), { status: 403 });
            for (const f of forbidden)
                if (f && (real === f || real.startsWith(f + path.sep) || target === f || target.startsWith(f + path.sep)))
                    throw Object.assign(Error('This file is read-only. Save a copy to your Drive to change it.'), { status: 403 });
            break;
        }
        probe = path.dirname(probe);
    }
    return target;
}
/**
 * Writing a file of a drive (driveTarget says which). PUT replaces a file and must name the version it replaces
 * (versions.mjs: If-Match / If-None-Match: *, else 428; 412 when it changed elsewhere); POST appends (a recording
 * growing in place): its version is the file's size — `x-commandagi-expect-size: <bytes>` appends only to a file of that
 * size (412 with the size now otherwise; absent = growth only), and every answer carries `x-commandagi-size`, the size
 * after it. A folder's settings.json is checked against the schema and its recents.json against its shape.
 */
async function saveDriveFile(req, home, relative, { append = false, forbidden = [] } = {}) {
    let target;
    try {
        target = await driveTarget(home, relative, { forbidden });
    }
    catch (e) {
        return [e.status ?? 403, e.message];
    }
    const level = FOLDER_LEVEL_FILE.exec(relative);
    if (level && append)
        return [405, `${level[2]}.json is written whole`];
    if (level?.[2] === 'settings')
        return saveSettingsFile(req, target);
    if (level?.[2] === 'recents')
        return saveRecentsFile(req, target);
    const expect = append ? undefined : requiredExpectation(req.headers);
    const bytes = await readBody(req, 64 * 1024 * 1024);
    if (append) {
        const raw = req.headers['x-commandagi-expect-size'], expectSize = raw === undefined ? undefined : /^\d{1,15}$/.test(String(raw).trim()) ? Number(raw) : NaN;
        if (Number.isNaN(expectSize))
            return [400, 'x-commandagi-expect-size is the size the file has now, in bytes'];
        return withFileLock(target, async () => {
            const size = (await stat(target).catch(e => { if (e.code === 'ENOENT')
                return null; throw e; }))?.size ?? 0;
            if (expectSize !== undefined && size !== expectSize)
                return [412, `${relative} grew or changed elsewhere: it is ${size} bytes, not ${expectSize}`, 'text/plain; charset=utf-8', { 'x-commandagi-size': String(size) }];
            await mkdir(path.dirname(target), { recursive: true });
            await appendFile(target, bytes);
            return [204, '', 'text/plain', { 'x-commandagi-size': String(size + bytes.length) }];
        });
    }
    return writeExpected(target, expect, bytes, b => atomicWrite(target, b), relative);
}
/** A plain file of a drive named by `relative` (no dotfiles at all, nothing forbidden, nothing through a link out). */
async function plainDriveFile(home, relative, forbidden) {
    if (typeof relative !== 'string' || !relative || relative.split('/').some(x => !x || x.startsWith('.') || x === '..'))
        throw Object.assign(Error('not a writable path'), { status: 403 });
    return driveTarget(home, relative, { forbidden });
}
/** Deleting one file of a drive (never a folder); with If-Match, only that version (412 otherwise). */
async function deleteDriveFile(home, relative, headers = {}, forbidden = []) {
    const target = await plainDriveFile(home, relative, forbidden), expect = requestExpectation(headers), s = await lstat(target).catch(() => null);
    if (!s)
        return [404, `${relative} does not exist`];
    if (!s.isFile())
        return [409, `${relative} is not a plain file`];
    return withFileLock(target, async () => {
        if (expect !== undefined) {
            const current = await versionAt(target);
            if (current !== expect)
                return changedElsewhere(relative, current);
        }
        await unlink(target);
        return [204, ''];
    });
}
/** The folder a delete moves things to, at a drive's root (domain/world/sync.js TRASH_DIR). */
const inTrash = rel => rel === TRASH_DIR || rel.startsWith(TRASH_DIR + '/');
/**
 * Renaming (or moving) one file or one folder of a drive, inside it. Never replaces: an existing destination is
 * refused (409). A folder moves with everything under it, as one rename(2): the whole folder is at the destination or
 * nothing changed. It never moves into itself (400), and a destination on
 * another file system is refused (409): this host has no copy-then-remove, and a copy that stops part way is two half
 * folders. Both paths pass the checks of a write (plainDriveFile). → [status, text, kind] (`kind`: what moved).
 */
async function renameDriveFile(fromRoot, from, toRoot, to, forbidden = []) {
    const source = await plainDriveFile(fromRoot, from, forbidden), target = await plainDriveFile(toRoot, to, forbidden), s = await lstat(source).catch(() => null);
    if (!s)
        return [404, `${from} does not exist`];
    if (!s.isFile() && !s.isDirectory())
        return [409, `${from} is not a plain file or a folder`];
    if (s.isDirectory()) {
        if (target === source || target.startsWith(source + path.sep))
            return [400, `${from} does not move into itself (${to})`];
    }
    if (await lstat(target).then(() => true, () => false))
        return [409, `${to} already exists`];
    await mkdir(path.dirname(target), { recursive: true });
    try {
        await rename(source, target);
    }
    catch (e) {
        if (e.code === 'EXDEV')
            return [409, `${to} is on another file system than ${from}: it is not moved`];
        // Another writer made the destination between the check and the move: a folder is never merged into one.
        if (e.code === 'ENOTEMPTY' || e.code === 'EEXIST' || e.code === 'ENOTDIR' || e.code === 'EISDIR')
            return [409, `${to} already exists`];
        throw e;
    }
    return [204, '', s.isDirectory() ? 'folder' : 'file'];
}
/**
 * Making one empty folder of a drive: a real directory, with the folders above it. Refused (409) when anything is at
 * the path already. The path passes the checks of a write (plainDriveFile).
 */
async function makeDriveFolder(home, relative, forbidden = []) {
    const target = await plainDriveFile(home, relative, forbidden);
    if (await lstat(target).then(() => true, () => false))
        return [409, `${relative} already exists`];
    await mkdir(path.dirname(target), { recursive: true });
    try {
        await mkdir(target);
    }
    catch (e) {
        if (e.code === 'EEXIST')
            return [409, `${relative} already exists`];
        throw e;
    }
    return [204, ''];
}
/**
 * Removing one folder of a drive and everything under it (never the drive's root). Only an explicit action calls it:
 * what it removes is not in the Trash, so nothing restores it (the tasks app's "empty trash", over `Trash/<when>/`,
 * and the folder a delete left empty).
 */
async function removeDriveFolder(home, relative, forbidden = []) {
    const target = await plainDriveFile(home, relative, forbidden), s = await lstat(target).catch(() => null);
    if (!s)
        return [404, `${relative} does not exist`];
    if (!s.isDirectory())
        return [409, `${relative} is not a folder`];
    await withFileLock(target, () => rm(target, { recursive: true, force: true }));
    return [204, ''];
}
/** Folders a deep listing (a folder's whole tree) does not go into. */
const HEAVY = new Set(['node_modules', '.git']);
// A library indexes a folder by one deep listing: KiCad's symbols alone are about 23,000 files (docs/regions.md § the library).
const DEEP_LIMIT = 60000;
/**
 * One folder of a drive, for the page (an API, not a file: docs/namespace.md): its entries `{ name, path, kind,
 * size?, mtime?, created? }`, folders first, dotfiles left out. With `deep`, every file under it instead (`{ path, size,
 * mtime, created? }`, drive paths), heavy folders skipped, at most DEEP_LIMIT. `mtime` is the file's last change in
 * milliseconds since the epoch, so a reader can list what changed most recently without reading the files; `created` is
 * its birth time where the file system keeps one (a Home's Created sort, docs/home.md).
 */
/** `versions`: each file row also carries `version`, the SHA-256 of its bytes (docs/sync.md; ./versions.mjs listedVersion). */
async function listDrive(home, rel, { deep = false, versions = false } = {}) {
    const version = async abs => (versions ? { version: await listedVersion(abs) } : {});
    const born = s => (s?.birthtimeMs > 0 ? { created: Math.floor(s.birthtimeMs) } : {});
    const dir = await resolveWithin(home, rel || '.');
    const drivePath = abs => path.relative(home, abs).split(path.sep).join('/');
    if (!deep) {
        const out = [];
        for (const e of await readdir(dir, { withFileTypes: true })) {
            if (e.name.startsWith('.'))
                continue;
            const abs = path.join(dir, e.name), s = await stat(abs).catch(() => null);
            if (!s || !(s.isDirectory() || s.isFile()))
                continue;
            out.push({ name: e.name, path: drivePath(abs), kind: s.isDirectory() ? 'directory' : 'file', ...(s.isFile() ? { size: s.size, mtime: s.mtimeMs, ...born(s), ...await version(abs) } : {}) });
        }
        return out.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1);
    }
    const out = [];
    const walkDir = async d => {
        for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
            if (out.length >= DEEP_LIMIT)
                return;
            if (e.name.startsWith('.') || HEAVY.has(e.name) || e.isSymbolicLink())
                continue;
            const abs = path.join(d, e.name);
            if (e.isDirectory())
                await walkDir(abs);
            else if (e.isFile()) {
                const s = await stat(abs).catch(() => null), mtime = s?.mtimeMs ?? 0;
                out.push({ path: drivePath(abs), size: s?.size ?? 0, mtime, ...born(s), ...await version(abs) });
            }
        }
    };
    await walkDir(dir);
    return out.sort((a, b) => a.path.localeCompare(b.path));
}
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.pdf': 'application/pdf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.stl': 'model/stl', '.csv': 'text/csv; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.map': 'application/json', '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
/**
 * The local host's HTTP server: the workbench page, the global/user/project folders, listings, settings, the
 * version-control tab, the /devices bridge, agent control and MCP. `hostControl` (./service.mjs) adds the machine-host
 * control API that `commandagi daemon status|stop`, `commandagi platform start|stop|status` and the desktop app use:
 * GET /state, POST /apply, /stop, /shutdown, /local-platform ({ op: start | stop }), each with the bearer token from ~/.commandagi/daemon.json and never from a browser (an Origin header is refused).
 */
export async function startServer({ port = 4173, dirs = {}, home = os.homedir(), devices: deviceOptions = {}, hostControl = null, account: accountOptions = {}, relay: relayOptions = {}, sources: sourceOptions = {}, backend: backendOptions = {}, market: marketOptions = {}, agents: agentOptions = {}, traceJudge: traceJudgeOptions = {}, web: webOptions = {}, systemOne: systemOneOptions = {}, fileSearch: fileSearchOptions = {}, vpn: vpnOptions = {}, computer: computerOptions = {}, localPlatform: localPlatformOptions = {}, sync: syncOptions = {}, outreach: outreachOptions = {}, opportunities: opportunityOptions = {}, surrogates: surrogateOptions = {}, articulate: articulateOptions = {}, cloudUrl = process.env.COMMANDAGI_CLOUD_URL, appsWatched = false } = {}) {
    dirs = { ...defaultDirs(), ...dirs };
    // Node 26's fetch over HTTP/2: an answer that comes after its request was aborted must not end the host.
    closeOrphanStreams({ log: line => console.log(line) });
    await ensureUserDir(dirs.user);
    // The examples ship with commandagi and are never written: cloud://home/user-commandagi/examples/<name>/ (read-only). Their files are
    // the Drive folder cloud://home/user-commandagi/examples/, a Drive input (scripts/working-copy/files.mjs).
    const examples = path.join(repoRoot, 'working/home+user-commandagi+examples');
    dirs.examples = examples;
    const exampleList = (await readdir(examples, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory()).map(e => ({ name: e.name }));
    // The account this host acts as on the platform, and the one door the page reaches the platform API through
    // (/platform.json, /platform/v1/*: account.mjs). The platform link (service.mjs) and the device
    // network's relay dial out with it too.
    // While the local platform runs (./local-platform.mjs), the door goes to it.
    let localPlatform = null, syncRunner = null;
    const account = createAccount({ userDir: dirs.user, door: () => localPlatform?.door() ?? null, ...accountOptions });
    // The device network (./network.mjs): this host's id and name, pairing, and the account's machines on request.
    // host.json gets its id before the platform link (service.mjs) reads and rewrites that file, and before any address
    // of this host's drives is made (local://<host id>/…).
    // The link also reports whether this machine is offered for rent, and how many renters hold it now (platform.mjs,
    // the daemon's `rentalState`): the devices app shows that state beside this host. Reported as the daemon says it,
    // and absent when it says nothing — a machine nobody has described must not read as "not for rent".
    const network = createNetwork({ userDir: dirs.user, account, linkBase: () => cloudUrl || url, sessions: () => control.sessions(), relay: () => reach.state(), platform: async () => { if (!hostControl)
            return null; const s = await hostControl.state(); return { state: s.platform, ...(s.platformReason ? { reason: s.platformReason } : {}), ...(typeof s.rentalState === 'string' ? { rental: { state: s.rentalState, active: Number(s.activeRentals) || 0 } } : {}) }; } });
    const hostId = (await network.ready).hostId;
    // The drives this host offers (home and the settings' host.mounts) and its copies of cloud://home/user-commandagi/global (./mounts.mjs);
    // no open folder: each call is about the folder it names, its session's, or the focused pane's (./here.mjs).
    const mounts = createMounts({ hostId, home, user: dirs.user, global: dirs.global, examples });
    // host.mounts' connectors: a connector's tree as a drive, read-only (./connector-mounts.mjs, docs/namespace.md § connectors).
    const connectorDrives = createConnectorMounts({ mounts });
    const here = createHere({ mounts, user: dirs.user });
    // What an agent's own process wrote to an authority file is not read as the person's (./agent-writes.mjs).
    const agentWrites = createAgentWrites({ userDir: dirs.user });
    const stopRunRecords = onRunRecord(agentWrites.runWritten);
    // The one reader of a run's record here: a run an agent's process made is not a run until a person writes it.
    const readRunRecord = runRecordReader(file => agentWrites.unrecorded(file, p => here.addressOf(p), 'read'));
    const files = createCatalog({ mounts, refused: agentWrites.refused });
    // What a drive never writes into: the user level (its own door), this host's copy of cloud://home/user-commandagi/global and its examples.
    const forbidden = await Promise.all([dirs.user, dirs.global, examples].map(d => realpath(d).catch(() => path.resolve(d))));
    const realHome = await realpath(home).catch(() => path.resolve(home));
    const running = await runningVersion(coreRoot);
    // The stdio relay agents launch (scripts/workbench/mcp.mjs). A checkout's copy is stable; a packaged app's may live in a
    // per-launch mount (AppImage), so it is copied to the user folder and that stable path is the one shown.
    let relay = path.join(coreRoot, 'packages', 'runtime', 'local-host', 'mcp-relay.mjs');
    if (running.source === 'bundle')
        relay = await copyFile(relay, path.join(dirs.user, 'mcp.mjs')).then(() => path.join(dirs.user, 'mcp.mjs'), () => null);
    // Never the token: the page learns where the endpoint is and whether ~/.commandagi/mcp.json points at this launch.
    const mcpInfo = async () => ({ endpoint: url + '/mcp', relay, connectionFile: connection, connection: await readFile(connection, 'utf8').then(t => t === mine ? 'this launch' : 'another launch', () => 'missing') });
    // A mount's folder never leaves this host: the page learns the drives by name.
    const pagePrincipal = `person:${(() => { try {
        return os.userInfo().username.replace(/[^A-Za-z0-9._@-]/g, '') || 'local';
    }
    catch {
        return 'local';
    } })()}`;
    // `person`: who the page is at this computer, so what it writes (an answer, a note) names the person the host's
    // records name (a thread's members), never a second `person:local`.
    const hostInfo = async () => ({ kind: 'local', hostId, home: realHome, person: pagePrincipal, mounts: mounts.public(), shippedIn: mounts.shippedIn(), examples: exampleList, dirs: { global: dirs.global, user: dirs.user }, cloud: cloudUrl || null, mcp: await mcpInfo() });
    const windows = createWindows();
    const readSettings = file => readFile(file, 'utf8').then(parseJsonc).catch(() => ({}));
    // The workbench this host links to: the host.workbenchUrl setting (production by default). An empty cloudUrl means none.
    cloudUrl ??= mergeSettings({ global: await readSettings(path.join(dirs.global, 'settings.json')), user: await readSettings(path.join(dirs.user, 'settings.json')) }, { folders: [] }).get('host.workbenchUrl');
    // devices.lanListener (off by default): this computer's own settings, its global then its user level, read when a LAN
    // driver opens so turning it on or off applies to the next connection. A folder cannot turn it on.
    const lanListener = async () => mergeSettings({ global: await readSettings(path.join(dirs.global, 'settings.json')), user: await readSettings(path.join(dirs.user, 'settings.json')) }, { folders: [] }).get('devices.lanListener') === true;
    // A terminal starts where the page says (the channel's config.cwd), else in the request's folder (x-commandagi-folder,
    // else the focus) when it is a folder of this computer, else at home. Grants made at the page are the local account's:
    // `acct:user:<id>` while linked, else `account:<os user>` (account.mjs); a files or market grant covers the folder
    // the page names (./here.mjs).
    const watches = createWatches();
    // The moves /fs/rename made on this host's drives: a read follows them (./moves.mjs).
    const moves = createMoves({ file: movesPath(dirs.user), log: line => console.log(line) });
    const hostContext = () => {
        const folder = here.folder();
        let cwd = home;
        try {
            if (folder)
                cwd = here.pathOf(folder);
        }
        catch { /* a folder of no drive here */ }
        return { folder, writable: !!folder && here.writable(folder), cwd };
    };
    // What this host records it seals with its own key, naming the contract log's head (and its own block, with a
    // chain.rpc); every seal's hash goes to the contract to be anchored (./integrity.mjs, docs/integrity.md), and so does
    // every seal of a device's that this host keeps. The devices that seal on this host get the same head from the same feed.
    const chainSettings = async () => { const m = await localSettings(); return { 'chain.rpc': m.get('chain.rpc'), 'chain.network': m.get('chain.network'), 'chain.registry': m.get('chain.registry'), 'chain.command': m.get('chain.command') }; };
    const sealKey = hostKey(dirs.user).then(k => {
        if (k.made)
            console.log(`[integrity] this host made its seal key ${k.key}: a strand it continues starts a new chain under it`);
        return k;
    });
    // The platform is this host's account: a host with no account key (tests, offline, signed out) names no log head and
    // asks the platform nothing, and its seals say so by the absence (docs/integrity.md § time).
    const platformAt = async () => { const c = await account.credential(); return c?.apiKey ? c : {}; };
    const feed = createBlockFeed({ settings: chainSettings, platform: platformAt });
    const anchors = createAnchors({ platform: platformAt, log: line => console.log(line) });
    // What a host that died had queued comes back from the files. The walk runs behind this start.
    const sealRecovery = createSealRecovery({ anchors, roots: () => [...mounts.list().map(m => m.dir), dirs.user], skip: dir => { const rel = path.relative(dirs.user, dir); return !rel.startsWith('..') && hostPrivate(rel); }, stateFile: path.join(dirs.user, SEALS_ANCHORED), log: line => console.log(line) });
    await sealRecovery.start();
    // Before any hub opens: a hub that never opens again would keep its device's bytes for good.
    await sweepSealGroups(sealGroupsDir(dirs.user), { log: line => console.log(line) }).catch(e => console.log(`[seal-groups] the sweep did not finish: ${e.message}`));
    const seal = async () => { const k = await sealKey; return { alg: k.alg, key: k.key, spki: k.spki, sign: k.sign, clock: 'host', block: feed.block, log: feed.log, onSeal: line => void anchors.add(line) }; };
    const chainRoutes = publicChain(feed);
    // This computer (./computer-host.mjs): its one screen overlay, on when this computer's own settings say
    // `computer.overlay` (a folder cannot turn it on), the drawing evaluator, and the session the platform link drives.
    const computer = createComputerHost({ settings: async () => mergeSettings({ global: await readSettings(path.join(dirs.global, 'settings.json')), user: await readSettings(path.join(dirs.user, 'settings.json')) }, { folders: [] }), log: line => console.log(line), ...computerOptions });
    // The firmware images a rollout under way offers the drivers that fetch one by its digest (./firmware-images.mjs).
    const images = createImageStore();
    // Simulated computers (docs/providers/computaco.md § placement): placed on the computaco accounts this host holds.
    const computaco = createComputacoPlacement({ accounts: () => accountsHeld(secretsPath(dirs.user)) });
    // A grant for a platform venue is made on the platform with this host's account key (./platform-grants.mjs).
    const platformLink = () => hostPlatform({ userDir: dirs.user, credential: () => account.credential() });
    const devices = createDeviceHost({ pagePrincipal, grants: { file: grantsPath(dirs.user), grantedBy: () => account.localAccount(), issued: () => account.registerOwnPrincipals(), platform: platformLink }, lanListener, hostContext, ...deviceOptions, services: { anchors, publicChain: chainRoutes, sealGroups: id => ({ ...sealGroupLog(sealGroupsDir(dirs.user), id), standsAt, appendAt }), computer, images, computaco, platform: () => account.credential(), secret: name => heldSecret(secretsPath(dirs.user), name), pkiDir: path.join(dirs.user, 'pki'), ...deviceOptions.services } });
    // A design's run steps the bodies its document builds, by the 3D kernel as this host places it (./design-build.mjs).
    const buildDesign = designBuilder({ here, kernel: (route, body) => backend.kernel(route, body) });
    const control = createControl({ here, files, devices, readRunRecord, grantsFile: grantsPath(dirs.user), pages: windows, seal, anchors, platformLink, buildDesign, ...(deviceOptions.safingNoteMs ? { safingNoteMs: deviceOptions.safingNoteMs } : {}), ...(deviceOptions.safingSendMs ? { safingSendMs: deviceOptions.safingSendMs } : {}), ...(deviceOptions.catalog ? { catalog: deviceOptions.catalog } : {}) });
    // Terminal sessions and their connections (./device-sessions.mjs): held here, so a page's reload reattaches to them.
    // The host's sessions of every kind, and their connections: control.open and control.close are its door.
    const deviceSessions = control.deviceSessions;
    // Follow policies with a physical follower (./follow.mjs, docs/follow.md § host): sim control, teleop, replay.
    const follow = createFollow({ control, devices, files, here, grantsFile: grantsPath(dirs.user) });
    // Test plans run on a unit and firmware rollouts (docs/testplans.md, docs/firmware-updates.md): both act through control.
    const testplans = createTestPlans({ control, files, here, readRunRecord });
    // Supervised workflow runs (docs/workflows.md § the app): a person steps a `.flow.*` run from the pane. The runs are
    // the runner's own, written beside the flow; a session is this process's, and its secrets come from this host.
    // A chain step plays a frozen skill on a computer channel through the same control door (./cua/flow-chain.mjs).
    // A computer step gives a goal to the computer-use agent on a private screen, through that door too (./cua/flow-computer.mjs).
    // A robot step sends one command on a unit's channel through that door, in the run's reality (./flow-robot.mjs).
    const workflows = createWorkflowSessions({ replica: 'page', secrets: () => hostSecrets(dirs.user), chains: createFlowChains({ control, log: line => console.log(JSON.stringify(line)) }), computers: createFlowComputers({ control, screens: () => screens, runGoal: args => computer.runGoal(args), grantsFile: grantsPath(dirs.user), log: line => console.log(JSON.stringify(line)) }), robots: createFlowRobots({ control, here, grantsFile: grantsPath(dirs.user), log: line => console.log(JSON.stringify(line)) }), threads: () => agents.stepDoor, stateFile: path.join(dirs.user, 'workflow-sessions.json'), approvers: { grants: () => readGrants(grantsPath(dirs.user)) }, log: line => console.log(JSON.stringify(line)) });
    const rollouts = createRollouts({ control, files, here, images });
    const integrity = createIntegrity({ here, control, grantsFile: grantsPath(dirs.user), userDir: dirs.user, key: await sealKey, settings: chainSettings, writeDoor: (who, args, extra) => mcp.writeFile(who, args, extra), messageDoor: (who, args, extra) => mcp.appendMessage(who, args, extra), anchors });
    // Streams held open now: the host's control sessions (agents, relay callers) and every open page's own (a page asked
    // briefly; one that does not answer in time is left out, never waited on).
    devices.setDeclared?.(control.declaredOpen);
    devices.setHeld?.(async () => {
        const pages = await Promise.all(windows.pages().map(p => Promise.race([windows.ask('held_streams', {}, p).catch(() => []), new Promise(r => setTimeout(r, HELD_ASK_MS, []))])));
        return [...control.sessions().filter(s => s.runs !== 'page'), ...pages.flatMap(a => Array.isArray(a) ? a : [])];
    });
    // Orders from market files (./market.mjs): the page places them as its person, under a market grant.
    const market = createMarket({ dirs, here, files, grantsFile: grantsPath(dirs.user), platform: () => account.credential(), ...marketOptions });
    // Shipping (./shipping.mjs): the page quotes a logistics plan's legs here; a label is the page's person's act under a shipping grant.
    const shipping = createShipping({ here, files, userDir: dirs.user, grantsFile: grantsPath(dirs.user) });
    /**
     * The settings a call's folder sees (docs/addresses.md § settings): this computer's global, its user level, then every
     * `.commandagi/settings.json` from the folder's drive root down to the folder, the nearest winning. The home drive's
     * root holds no folder level: its .commandagi is the user level.
     */
    const localSettings = async () => {
        const layers = { global: await readSettings(path.join(dirs.global, 'settings.json')), user: await readSettings(path.join(dirs.user, 'settings.json')) };
        const folder = here.folder(), folders = [];
        if (folder && parseAddress(folder).scheme === 'local')
            for (const f of searchPath(folder, { user: null, global: null }).reverse()) {
                const level = address(parseAddress(f).drive, [parseAddress(f).path, '.commandagi'].filter(Boolean).join('/'));
                if (level === mounts.userAddress)
                    continue;
                let file;
                try {
                    file = mounts.pathOf(address(parseAddress(level).drive, `${parseAddress(level).path}/settings.json`));
                }
                catch {
                    continue;
                }
                folders.push(f);
                const text = await readFile(file, 'utf8').catch(() => null);
                layers[`folder:${f}`] = text === null || await agentWrites.refused(address(parseAddress(level).drive, `${parseAddress(level).path}/settings.json`), text) ? {} : (() => { try { return parseJsonc(text); } catch { return {}; } })();
            }
        return mergeSettings(layers, { folders });
    };
    // The feed reads its sources now, so the first seal finds a block and a head held and waits for no network.
    void feed.block();
    void feed.head();
    // The agent CLIs on this computer (./agent-clis.mjs, docs/agent-clis.md): the person's own Claude Code, Codex and Gemini
    // CLI subscriptions as agents of this host, each run with a credential minted in memory that the MCP server honours.
    // The VPN (./vpn.mjs, docs/vpn.md): this computer's node, its exit, and each agent thread's exit. Its settings are
    // this computer's own levels, never a folder's.
    const userSettings = async () => mergeSettings({ global: await readSettings(path.join(dirs.global, 'settings.json')), user: await readSettings(path.join(dirs.user, 'settings.json')) }, { folders: [] });
    const sandboxWorld = here.addressOf(path.join(dirs.user, 'worlds/sandbox/world.tsx'));
    const screens = createScreens({ userDir: dirs.user, worldAddress: sandboxWorld, settings: userSettings, beforeRemove: uid => control.closeUnit(sandboxWorld, uid) });
    computer.isSandboxUnit = key => typeof key === 'string' && key.startsWith(`${sandboxWorld}#`);
    computer.screenEnvironment = (display, key) => screens.environment(display, key);
    const vpn = createVpn({ userDir: dirs.user, credential: () => account.credential(), settings: userSettings, doorPort: () => door.port(), log: line => console.log(line), ...vpnOptions });
    // The single-task models (./system-one.mjs, docs/system-one.md): this computer's keys, for the harnesses and the tools.
    const models = createSystemOne({ userDir: dirs.user, log: line => console.log(line), ...systemOneOptions });
    // The threads this host is the home of (./home.mjs): their triggers fire here, once a minute, and nowhere else
    // (docs/sync.md § rule 3). A firing wakes the thread's agent; the turn is handed over, not waited for.
    const threadHome = createHome({ hostId, seal });
    const threadTriggers = createTriggers({
        home: threadHome,
        here,
        fire: async (runDir, t) => {
            if (t.then?.kind !== 'wake_agent')
                throw Error(`a trigger on this host wakes its thread's agent; ${t.then?.kind} runs in the cloud`);
            void agents.turn({ run: here.addressOf(runDir), text: t.then.prompt || `Trigger ${JSON.stringify(t.label)} fired.`, by: `agent:triggers@${hostId}` }).catch(e => console.log(`[triggers] ${t.label}: ${e.message}`));
        },
        log: line => console.log(line),
    });
    // The scouts' comparisons this computer runs on a timer (./scouts.mjs, docs/scouts.md § on a timer): its own levels only.
    // The runner reads the account key from host.json where account.mjs keeps it.
    const scoutTimer = createScoutTimer({ settings: userSettings, root: repoRoot, env: { ...process.env, COMMANDAGI_CONFIG_DIR: process.env.COMMANDAGI_CONFIG_DIR || dirs.user }, log: line => console.log(line) });
    // The questions of this host's runs (./questions.mjs, docs/questions.md): the folders of host.mounts and host.sync,
    // `questions.folders` (a folder of recorded demos) and the focused pane's folder. An agent of this host it waits for
    // is given its turn.
    const questions = createQuestions({
        here, hostId, seal,
        folders: async () => {
            const extra = ((await userSettings()).get('questions.folders') ?? []).map(a => { try { return here.pathOf(a); } catch { return null; } }).filter(Boolean);
            // The folder of the pane the person has focused: the runs beside its files (a thread of a world there).
            const focused = (() => { try { const f = here.folder(); return f ? here.pathOf(f) : null; } catch { return null; } })();
            return [...new Set([...(await runFolders()), ...extra, ...(focused ? [focused] : [])])];
        },
        writerAt: async address => (await agents.noteWriter(address)) ?? (() => { try { return control.heldAt(address).writer; } catch { return null; } })(),
        onAsked: q => agents.questionAsked(q).catch(e => console.log(`[questions] ${e.message}`)),
        onAnswered: q => agents.questionAnswered(q).catch(e => console.log(`[questions] ${e.message}`)),
    });
    // A post that says now (docs/agent-clis.md § posts to a member): the run folder leaves here in a round, then each
    // paired host hears on the link and this account's other hosts hear from the cloud, paired or not. A host that is
    // off misses the word; its own next round brings the post.
    const pushPost = async run => {
        if (!await syncRunner?.push(path.join(run.dir, 'runs', run.id), 'a post said now')) return;
        const [{ peers }, { api, apiKey, self }] = await Promise.all([network.state(), network.platformCredential()]);
        await Promise.all([
            ...peers.map(p => reach.call(p.id, 'sync_run', { run: run.id }).catch(e => console.log(`[agents] ${p.id} did not hear of the post in ${run.id}: ${e.message}`))),
            ...(apiKey ? [fetch(`${api}/v1/accounts/me/threads/${encodeURIComponent(run.id)}/take`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ except: self.id }), signal: AbortSignal.timeout(CLOUD_WORD_MS) })
                .then(r => { if (!r.ok) throw Error(`${r.status}`); }).catch(e => console.log(`[agents] the cloud did not hear of the post in ${run.id}: ${e.message}`))] : []),
        ]);
    };
    // The folders this host records threads in: each drive it offers and each folder it syncs (a tick's runs, the cost
    // report's, an agent's own cost). Sync starts after the agents, so until then the drives alone.
    const runFolders = async () => [...new Set([...mounts.list().map(m => m.dir), ...((await syncRunner?.folders()) ?? [])])];
    const agents = createAgentClis({ hostPort: () => server.address()?.port ?? null, dirs, here, files, models, seal, homeWriter: threadHome, grantsFile: grantsPath(dirs.user), relayPath: relay ?? path.join(coreRoot, 'packages', 'runtime', 'local-host', 'mcp-relay.mjs'), settings: localSettings, localAccount: () => account.localAccount(), accountCredential: () => account.credential(), agentWrites, egress: ({ principal }) => vpn.threadRoute({ principal }), tools: (name, args, who) => mcp.call(name, args, who), control, watches, log: line => console.log(line), pushPost, recordFolders: runFolders, ...agentOptions, threadTasks: { syncRound: folder => syncRunner?.now({ folder }) ?? null, pushRun: abs => syncRunner?.push(abs, 'a post said now on another host') ?? 0, ...agentOptions.threadTasks } });
    // What this host's agents cost, sent to the account each REPORT_EVERY_MS and on POST /agents/cost/report (set below, with the tick).
    let costReporter = null;
    // Principal credentials (grants.mjs) are verified against the user level's principals.json and this host's id.
    // Web search (./web-search.mjs, docs/search.md): this computer's keys, the folder's settings, the platform when signed in.
    const web = createWebSearch({ settings: localSettings, platform: () => account.credential(), ...webOptions });
    const mcp = createMcp({ dirs, here, files, windows, control, seal, readRunRecord, testplans, rollouts, web, models, search: createFileSearch({ here, cacheDir: path.join(dirs.user, 'cache', 'sgrep'), ...fileSearchOptions }), vpn, kernel: (route, body) => backend.kernel(route, body), fea: (op, files, params) => backend.fea(op, files, params), slicer: (op, files, params) => backend.slicer(op, files, params), flow: (op, files, params) => backend.flow(op, files, params), reach: () => ({ network, relay: reach }), platform: () => account.credential(), credentials: { file: credentialsPath(dirs.user), session: token => agents.verify(token), refresh: target => account.refreshKey(target), hostId: async () => hostId }, threads: agents, questions, follow, workflows, outreach: outreachOptions, opportunities: opportunityOptions, surrogates: surrogateOptions, articulate: articulateOptions });
    // Reach (./relay.mjs): this host on its thread for its paired hosts (when the person turned it on), and calls to theirs.
    // The monitors' sources this host reads for the account (docs/scripts.md § the host path), with this host's secrets.
    const sources = createSources({ userDir: dirs.user, replica: hostId, log: line => console.log(line), settings: userSettings, ...sourceOptions });
    const reach = createRelay({ network, control, here, files, integrity, sources, takeRun: id => agents.tasks.takeRun(id), heldStreams: () => devices.heldStreams(), credentialsFile: credentialsPath(dirs.user), grantsFile: grantsPath(dirs.user), writeFile: (who, args, extra) => mcp.writeFile(who, args, extra), localAccount: () => account.localAccount(), refreshTrust: target => account.refreshKey(target), registerPrincipals: () => account.registerOwnPrincipals(), platformLink, watches, log: line => console.log(line), ...relayOptions });
    // Generative models, the 3D geometry service and the asset library the bundled editors ask for (./backend.mjs).
    // A placed file the page names by its local:// address alone is read from this host's drive (./threed-parts.mjs).
    const backend = createBackend({ dirs, root: coreRoot, settings: userSettings, resolvePart: address => readFile(mounts.pathOf(address)), partAddresses: [`local://${hostId}/`], articulate: articulateOptions, sessionAllowed: (req, u) => (!req.headers.origin || req.headers.origin === `http://${req.headers.host}`) && u.searchParams.get('window') === windows.token, ...backendOptions });
    // The streamed ground's elevation tiles, cached under the user folder (./terrain-tiles.mjs).
    // The photoreal ground's imagery, 3DEP, buildings and LiDAR files, cached the same way (./ground-tiles.mjs), and the
    // daily budget both doors ask before an upstream fetch. A file whose upstream does not answer here goes on to the platform.
    // An OSM tile is read from our extract at the platform's door first (`?from=extract`), then from Overpass here.
    const groundTiles = createGroundTiles({
        userDir: dirs.user,
        platform: (req, res, pathname) => account.handle(req, res, pathname),
        extract: async pathname => {
            const { api } = localPlatform?.door() ?? await account.credential();
            const r = await fetch(`${api}/v1/${pathname.slice('/platform/v1/'.length)}?from=extract`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
            return r?.ok ? Buffer.from(await r.arrayBuffer()) : null;
        },
        fromPlatform: async pathname => {
            const { api } = localPlatform?.door() ?? await account.credential();
            const r = await fetch(`${api}/v1/${pathname.slice('/platform/v1/'.length)}`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
            if (r)
                await r.arrayBuffer().catch(() => null);
            return { ok: !!r?.ok, cache: r?.headers.get('x-cache') ?? undefined };
        },
    });
    const terrainTiles = createTerrainTiles({ userDir: dirs.user, budget: groundTiles.budget });
    // A page request about a folder names it (`x-commandagi-folder: <address>`, URI-encoded: the focused pane's folder):
    // the request runs with it as the call's folder (./here.mjs). Only the routes that act in a folder take it (agent
    // threads, market orders, device sessions and grants, test plans and rollouts); every other request runs with none named, so nothing it starts
    // (the relay's socket) carries one along. Naming a folder grants nothing: what may be done there is the grants' to say.
    const SCOPED = /^\/(agents(\/|$)|market\/|devices\/|sessions(\/|$)|testplans\/|rollouts\/)/;
    const folderOfRequest = req => {
        const named = req.headers['x-commandagi-folder'];
        if (named === undefined || !SCOPED.test((req.url ?? '').split('?')[0]))
            return null;
        let a;
        try {
            a = decodeURIComponent(String(named));
        }
        catch {
            throw Object.assign(Error('x-commandagi-folder is a URI-encoded address'), { status: 400 });
        }
        try {
            return here.resolve(a);
        }
        catch (e) {
            // A pane on a drive of no host here (the cloud, a paired host, this browser's storage) names no folder of this one.
            if (e.status === 409)
                return null;
            throw e;
        }
    };
    /** A mount by the name a request gives, or a refusal (its folder stays private). */
    const mountRoot = name => {
        const m = typeof name === 'string' && MOUNT_NAME.test(name) ? mounts.mount(name) : null;
        if (!m && typeof name === 'string' && connectorDrives.has(name))
            throw Object.assign(Error(`${name} is a connector's tree: it is read-only and has no folder on this computer`), { status: 405 });
        if (!m)
            throw Object.assign(Error(`this host offers no drive ${name}`), { status: 404 });
        return m.name === 'home' ? realHome : m.dir;
    };
    /** A folder of a drive's root by its path (resolveWithin). */
    const withinDrive = (root, rel) => resolveWithin(root, rel || '.');
    /** The drive's path of an absolute path under its folder `root`. */
    const driveRel = (root, abs) => path.relative(root, abs).split(path.sep).filter(Boolean).join('/');
    // The host knows who calls it (docs/agent-clis.md § the host knows who calls it). The host token (daemon.json) and
    // the page's window token are the person's, but an agent's process runs as the same computer user and can read
    // both. A call with either is looked up to its process (./callers.mjs); when an agent's process made it, it is the
    // agent's: it reads, and stops a unit under its own grants, and every other act is the person's and refused.
    const callers = createCallers();
    const callsFile = path.join(dirs.user, 'host-calls.jsonl');
    const AGENT_HOST_POSTS = new Set(['/units/stop', '/agents/rate', '/agents/ratings/sync']);
    const isPage = route => resolveRequest(route) === 'packages/appkit/workbench/index.html';
    const gateCaller = async req => {
        const route = (req.url ?? '/').split('?')[0], read = req.method === 'GET' || req.method === 'HEAD';
        // The page's HTML carries its token: fetching it is holding it.
        const windowToken = req.headers['x-commandagi-window'] ?? (route === '/mcp/window/events' ? new URL(req.url ?? '/', 'http://h').searchParams.get('token') : null);
        const holds = hostControl && req.headers.authorization === `Bearer ${hostControl.token}` ? 'host' : windowToken === windows.token ? 'page' : read && isPage(route) ? 'page' : null;
        if (!holds)
            return null;
        const { pid, agent, unknown } = await callers.caller(req.socket);
        // A caller this host cannot find (Linux: not this user's process, or hidden) is not taken as the person.
        const who = agent ?? (unknown ? 'unknown' : null);
        // The page's token is the page's alone; with the host token an agent reads, and acts only where its own
        // principal decides (a unit's stop under its grants, a rating that is not a person's: § answerAgents).
        const refused = who && (holds === 'page' || !(read || (agent && req.method === 'POST' && AGENT_HOST_POSTS.has(route))));
        req.caller = { principal: who ?? pagePrincipal, agent: !!who, pid };
        if (holds === 'host' || who)
            await appendFile(callsFile, JSON.stringify({ t: new Date().toISOString(), by: req.caller.principal, pid, token: holds, method: req.method, path: route, ...(refused ? { refused: true } : {}) }) + '\n', { mode: 0o600 });
        const from = agent ? `the process of ${agent} (pid ${pid})` : 'a process this host cannot find (another computer user, a container, or a hidden process)';
        return refused ? { error: `${req.method} ${route} is the person's act${holds === 'page' ? ' (the page and its token are the person\'s)' : ''}, and this call comes from ${from}; an agent acts with its own credential (COMMANDAGI_CREDENTIAL, the MCP tools)`, principal: who } : null;
    };
    // Where an agent's process reaches this host (./agent-door.mjs): the MCP endpoint, its own credential, nothing else.
    const door = createAgentDoor({ mcp, here, userDir: dirs.user, pipe: agents.confinement.pipe, socket: agents.confinement.socket });
    const server = http.createServer((req, res) => {
        let scoped;
        try {
            scoped = folderOfRequest(req);
        }
        catch (e) {
            res.writeHead(e.status ?? 400, { 'Content-Type': 'text/plain' });
            return res.end(e.message);
        }
        // A request that throws is answered 500 (or cut, once its answer has begun): it never takes the host down.
        return here.run(scoped, () => answer(req, res)).catch(e => {
            console.error(`[host] ${req.method} ${(req.url ?? '').split('?')[0]}: ${e?.stack ?? e}`);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end('the host could not answer this request');
            }
            else
                res.destroy();
        });
    });
    const answer = async (req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
        // The page's policy; a code sandbox worker gets its own (no network: paths.mjs WORKER_POLICIES).
        res.setHeader('Content-Security-Policy', cspFor((req.url ?? '/').split('?')[0]));
        if (!LOOPBACK_HOST.test(req.headers.host ?? '')) {
            res.writeHead(403);
            return res.end('host not permitted');
        }
        // Who calls with the person's tokens (./callers.mjs): a person's act from an agent's process is refused, and
        // every call with the host token is recorded with its principal before it is answered.
        const refusedCaller = await gateCaller(req);
        if (refusedCaller) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify(refusedCaller));
        }
        if (hostControl && await handleHostControl(req, res, hostControl))
            return;
        if (await mcp.handle(req, res) || await windows.handle(req, res))
            return;
        const send = (code, body, type = 'text/plain', headers = {}) => { res.setHeader('Content-Type', type); for (const [k, v] of Object.entries(headers ?? {}))
            res.setHeader(k, v); res.writeHead(code); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
        const pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
        // The kernel door (./backend.mjs): the local platform's worker, with the bearer this host gave it.
        if (backend.kernelDoor.owns(pathname))
            return backend.kernelDoor.handle(req, res, pathname);
        // Before the platform door: an elevation tile of the streamed ground is this host's to answer (./terrain-tiles.mjs).
        if (terrainTiles.owns(req.method, pathname))
            return terrainTiles.handle(req, res, pathname);
        if (groundTiles.owns(req.method, pathname, req.headers))
            return groundTiles.handle(req, res, pathname);
        // Before the platform door: the asset library paths under /platform/v1/ are the backend's (local seed when signed out).
        if (backend.owns(req.method, pathname)) {
            // Reads (services, the asset library) are open to the page; a POST spends the account's compute: guarded. The
            // slicing route is a platform route the 3D app fetches as it fetches every other (no page token): it is
            // guarded as the platform door guards those, by its origin.
            const refused = req.method === 'GET' ? null : backend.platformRoute(pathname) ? (foreignRequest(req.headers) ? [403, foreignRequest(req.headers)] : null) : writeGuard(req, windows.token);
            return refused ? send(...refused) : backend.handle(req, res, pathname);
        }
        if (await account.handle(req, res, pathname, { guard: r => writeGuard(r, windows.token) }))
            return;
        // A run's agents' device-action state machines (docs/agent-bootstrap.md § device-action state machines): the
        // person at this computer reads which agent waits on their decision and states what a lost dispatch did
        // (./control.mjs, the constraint store in its protected file). Only the page asks — its window token, from its
        // own origin, never the CLI's host token: an agent cannot clear its own reservation. The state is kept per agent
        // principal here, not per thread, so the same agent shows the same reservation in every run on this computer.
        if (pathname === '/agents/constraints' || pathname === '/agents/constraints/reconcile') {
            const refused = writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            const who = { principal: pagePrincipal, account: null, page: true };
            try {
                if (pathname === '/agents/constraints' && req.method === 'GET') {
                    const agent = new URL(req.url, 'http://x').searchParams.get('agent') ?? '';
                    return send(200, await control.constraints(who, { principal: agent }), 'application/json');
                }
                if (pathname === '/agents/constraints/reconcile' && req.method === 'POST') {
                    const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                    if (typeof body.agent !== 'string' || !body.agent)
                        return send(422, { error: 'a reconciliation names the agent whose reservation is in doubt' }, 'application/json');
                    return send(200, await control.constraints(who, { principal: body.agent, reconcile: { token: body.token, outcome: body.outcome, evidence: body.evidence } }), 'application/json');
                }
                return send(405, 'method not allowed');
            }
            catch (e) {
                return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
            }
        }
        // Device sessions (./device-sessions.mjs, docs/devices.md § device, session, connection): the page, as its person.
        if (pathname === '/sessions' || pathname.startsWith('/sessions/')) {
            const refused = writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            const who = { principal: pagePrincipal, account: null, page: true };
            if (pathname === '/sessions/places' && req.method === 'GET')
                return send(200, { places: await deviceSessions.places().catch(() => []) }, 'application/json');
            // The person's ephemeral cloud computer (./cloud-computer.mjs): its world, written at this act the first time.
            if (pathname === '/sessions/cloud' && req.method === 'POST')
                return send(200, await cloudComputerPlace({ userDir: dirs.user, userAddress: mounts.userAddress }), 'application/json');
            if (await deviceSessions.handle(req, res, pathname, { who, send, body: async () => JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}') }))
                return;
        }
        // Stop a unit (./control.mjs stopUnit, docs/devices.md § stop a unit): every channel of it this host holds gets
        // its safing verb, then the agents' sessions on it end. The page as its person (the unit card's stop), or `commandagi
        // unit stop` with this machine's host token. An agent's key stops a unit through the control door (stop_unit).
        if (pathname === '/units/stop') {
            const refused = req.headers.authorization && hostControl && !req.headers.origin ? (req.headers.authorization === `Bearer ${hostControl.token}` ? null : [401, 'unauthorized']) : writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            if (req.method !== 'POST')
                return send(405, 'POST only');
            try {
                const b = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                // An agent's process stops only the channels its own grants cover (control.stopUnit's safing rule).
                const who = req.caller?.agent ? { principal: req.caller.principal, account: null } : { principal: pagePrincipal, account: null, page: true };
                return send(200, await control.stopUnit(who, { world: b.world, unit: b.unit }), 'application/json');
            }
            catch (e) {
                return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
            }
        }
        // Disable or enable one joint of a unit in its calibration, as the page's person (./control.mjs setJointDisabled,
        // docs/devices.md § a disabled joint): recorded on a channel of the unit this host holds, then the file is written;
        // the channel takes it at its next command boundary. A calibration is authority over the servos: never an agent's.
        if (pathname === '/units/joint-disabled') {
            const refused = writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            if (req.method !== 'POST')
                return send(405, 'POST only');
            try {
                const b = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                return send(200, await control.setJointDisabled({ principal: pagePrincipal, account: null, page: true }, { world: b.world, unit: b.unit, joint: b.joint, disabled: b.disabled !== false, at: b.at ?? null }), 'application/json');
            }
            catch (e) {
                return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
            }
        }
        // A frame on demand from a channel this host holds, as the page's person (./control.mjs frame, docs/devices.md § a
        // frame on demand): GET ?world= lists the channels it holds on a world (the devices view shows them); POST asks one.
        if (pathname === '/units/frame') {
            const refused = writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            try {
                if (req.method === 'GET')
                    return send(200, control.held(new URL(req.url, 'http://x').searchParams.get('world') ?? ''), 'application/json');
                if (req.method !== 'POST')
                    return send(405, 'GET or POST');
                const b = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                return send(200, await control.frame({ principal: pagePrincipal, account: null, page: true }, { world: b.world, unit: b.unit, channel: b.channel, expedite: b.expedite === true }), 'application/json');
            }
            catch (e) {
                return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message, ...(e.outcome ? { outcome: e.outcome, requestId: e.requestId } : {}) }, 'application/json');
            }
        }
        // Agent CLIs (./agent-clis.mjs): the page, as its person, or `commandagi agents` with this machine's host token.
        if (pathname === '/agents' || pathname.startsWith('/agents/')) {
            const refused = req.headers.authorization && hostControl && !req.headers.origin ? (req.headers.authorization === `Bearer ${hostControl.token}` ? null : [401, 'unauthorized']) : writeGuard(req, windows.token);
            return refused ? send(...refused) : handleAgents(req, res, pathname, { agents, questions, costReporter, by: req.caller?.principal ?? pagePrincipal, agentCaller: !!req.caller?.agent, send, here });
        }
        // Questions (./questions.mjs): the page lists those that wait for its person; it answers through the drive.
        if (pathname === '/questions' && req.method === 'GET') {
            const refused = writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            const q = new URL(req.url, 'http://x').searchParams;
            try {
                return send(200, await questions.list({ who: q.get('for') || null, state: q.get('state') === 'all' ? 'all' : 'open', task: q.get('task') || null, project: q.get('project') || null }), 'application/json');
            }
            catch (e) {
                return send(e.status ?? 422, { error: e.message }, 'application/json');
            }
        }
        // Web search spends the person's keys or credits and sends their words to providers: only the page asks.
        if (pathname === '/web/search' || pathname === '/web/providers') {
            const refused = writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            try {
                if (pathname === '/web/providers' && req.method === 'GET')
                    return send(200, await web.providers(), 'application/json');
                if (pathname === '/web/search' && req.method === 'POST')
                    return send(200, await web.search(JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}')), 'application/json');
                return send(405, 'method not allowed');
            }
            catch (e) {
                return send(WEB_ERROR_STATUS[e.code] ?? e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message, code: e.code ?? null, ...(e.topUp ? { topUp: e.topUp } : {}) }, 'application/json');
            }
        }
        // A PDF signature's timestamp (./pdf.mjs): only the page asks, and only the authority this computer's settings name.
        if (pathname === '/pdf/timestamp') {
            const refused = req.method !== 'POST' ? [405, 'method not allowed'] : writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            const [code, body, type] = await forwardTimestamp(userSettings, await readBody(req, 64 * 1024));
            res.writeHead(code, { 'Content-Type': type });
            return res.end(body);
        }
        // Requirements, budgets and interfaces (./systems.mjs): the editors ask the host what `commandagi check` says of a
        // file of a drive. It runs the file's code and reads the files its refs name, within that drive: only the page asks.
        if (pathname === '/systems/check') {
            const refused = req.method !== 'POST' ? [405, 'method not allowed'] : writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            try {
                const { mount, path: rel } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                if (typeof rel !== 'string' || !SYSTEMS_FILE.test(rel) || rel.split('/').some(s => !s || s === '..' || s.startsWith('.')))
                    return send(400, { error: 'path is a requirements file, a system or an interface of the drive (.req.tsx, .system.tsx, .interface.tsx)' }, 'application/json');
                return send(200, await checkSystemsFile(mountRoot(String(mount ?? 'home')), rel), 'application/json');
            }
            catch (e) {
                return send(e.status ?? 422, { error: e.message }, 'application/json');
            }
        }
        // A supervised workflow run (../local-host/workflows.mjs, docs/workflows.md § the app): the pane starts a
        // `.flow.*` run and then steps, runs, pauses, takes over and resumes it. Each act is the page's person's, and
        // the run is recorded before each step is sent. The person approves or rejects a step that waits for an approval
        // only as an approver the step names (the MCP tool `workflow_approve` is the same act for an agent).
        {
            const act = /^\/workflows\/(start|([^/]+)\/(state|step|run|pause|takeover|resume|stop|approve|reject))$/.exec(pathname);
            if (act) {
                const refused = req.method !== 'POST' ? [405, 'method not allowed'] : writeGuard(req, windows.token);
                if (refused)
                    return send(...refused);
                try {
                    if (act[1] === 'start') {
                        const { mount, path: rel, reality, inputs, thread } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                        if (typeof rel !== 'string' || !FLOW.test(rel) || rel.split('/').some(s => !s || s === '..' || s.startsWith('.')))
                            return send(400, { error: 'path is a workflow code file of the drive (.flow.tsx, .flow.py or .flow.rs)' }, 'application/json');
                        if (inputs !== undefined && (typeof inputs !== 'object' || inputs === null || Array.isArray(inputs)))
                            return send(400, { error: 'inputs is an object of input name to value' }, 'application/json');
                        if (thread !== undefined && thread !== null && typeof thread !== 'string')
                            return send(400, { error: 'thread is the address of a thread' }, 'application/json');
                        return send(200, await workflows.start({ root: mountRoot(String(mount ?? 'home')), rel, reality, principal: pagePrincipal, inputs: inputs ?? {}, thread: thread || null }), 'application/json');
                    }
                    return send(200, await workflows.operate(pagePrincipal, act[2], act[3]), 'application/json');
                }
                catch (e) {
                    return send(e.status ?? 422, { error: e.message }, 'application/json');
                }
            }
        }
        // The VPN (./vpn.mjs): the page as its person, or `commandagi vpn` with this machine's host token.
        if (pathname === '/vpn' || pathname.startsWith('/vpn/')) {
            const refused = req.headers.authorization && hostControl && !req.headers.origin ? (req.headers.authorization === `Bearer ${hostControl.token}` ? null : [401, 'unauthorized']) : writeGuard(req, windows.token);
            return refused ? send(...refused) : handleVpn(req, res, pathname, { vpn, send });
        }
        if (pathname === '/host.json' && req.method === 'GET')
            return send(200, await hostInfo(), 'application/json');
        // What a device that seals names in its seals: the contract log's head, from this host's feed.
        if (req.method === 'GET' && pathname.startsWith('/public/')) {
            const answer = await chainRoutes(pathname);
            if (answer)
                return send(answer[0], answer[1], 'application/json');
        }
        if (pathname === '/version.json' && req.method === 'GET')
            return send(200, running, 'application/json');
        if (pathname === '/cloud/version.json' && req.method === 'GET') {
            // What the deployed commandagi is on, for "is there a newer version?" (the page may only talk to this host).
            if (!cloudUrl)
                return send(404, 'no cloud');
            try {
                const r = await fetch(`${cloudUrl}/version.json`, { signal: AbortSignal.timeout(4000), cache: 'no-store' });
                if (!r.ok)
                    return send(404, 'no version in the cloud');
                return send(200, validateVersionInfo(await r.json()), 'application/json');
            }
            catch (e) {
                return send(502, `cloud version unavailable: ${e.message}`);
            }
        }
        // Listings are an API, not files: nothing is synthesized inside a folder (docs/namespace.md).
        if (req.method === 'GET' && pathname.startsWith('/fs/list/')) {
            const which = pathname.slice('/fs/list/'.length).replace(/\.json$/, '');
            if (which === 'global')
                return send(200, await globalListing(dirs.global, '/global/').catch(() => []), 'application/json');
            if (which === 'user')
                return send(200, await listFolder(dirs.user, '/user/', { skip: hostPrivate }).catch(() => []), 'application/json');
            // A drive: one folder at a time, or with deep=1 the files of one folder's tree (never a drive's whole root).
            // versions=1 adds each file's version (the SHA-256 of its bytes), so a reader knows what changed with no read.
            if (which === 'drive') {
                const q = new URL(req.url, 'http://x').searchParams, rel = q.get('path') ?? '', deep = q.get('deep') === '1';
                // `missing=empty`: a folder that is not there lists nothing (a reader probing for one asks this way).
                const missing = q.get('missing') === 'empty';
                // A connector's tree: listed by its connector, one folder at a time (deep is a walk of the source: refused).
                if (connectorDrives.has(q.get('mount') ?? '')) {
                    if (deep)
                        return send(400, 'a connector drive is listed one folder at a time');
                    try {
                        return send(200, await connectorDrives.list(q.get('mount'), rel), 'application/json');
                    }
                    catch (e) {
                        return e.status === 404 && missing ? send(200, [], 'application/json') : send(e.status ?? 502, e.message);
                    }
                }
                let dir;
                try {
                    dir = mountRoot(q.get('mount'));
                }
                catch (e) {
                    return send(e.status ?? 404, e.message);
                }
                if (deep && !rel.split('/').filter(Boolean).length)
                    return send(400, 'a whole drive is not walked: name a folder of it');
                // A folder's .commandagi/ lists its two level files only (never the home drive root's: the user level).
                const level = /^(.+)\/\.commandagi$/.exec(rel);
                if (level && !deep && !hiddenSegments(level[1])) {
                    const out = [];
                    for (const name of ['settings.json', 'recents.json']) {
                        const file = `${rel}/${name}`, s = await driveTarget(dir, file, { forbidden }).then(t => stat(t)).catch(() => null);
                        if (s?.isFile())
                            out.push({ name, path: file, kind: 'file', size: s.size });
                    }
                    return send(200, out, 'application/json');
                }
                try {
                    if (rel && hiddenSegments(rel))
                        throw Error('dotfolders are not listed');
                    const rows = await listDrive(await realpath(dir), rel, { deep, versions: q.get('versions') === '1' });
                    return send(200, deep ? rows : rows.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1), 'application/json');
                }
                catch (e) {
                    if (e.code === 'ENOENT' || /no such file|ENOENT/.test(e.message))
                        return missing ? send(200, [], 'application/json') : send(404, `no folder ${rel}`);
                    return send(403, e.message);
                }
            }
            if (which === 'examples')
                return send(200, (await readdir(examples, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => ({ name: d.name, path: d.name })).sort((a, b) => a.name.localeCompare(b.name)), 'application/json');
            const ex = /^examples\/([a-z0-9][a-z0-9-]*)$/.exec(which);
            if (ex && await stat(path.join(examples, ex[1])).then(x => x.isDirectory(), () => false))
                return send(200, await listFolder(path.join(examples, ex[1]), `/examples/${ex[1]}/`, { levels: true }), 'application/json');
            return send(404, 'no such listing');
        }
        // A file of a drive: /drive/<mount>/<path> (the mount by name; its folder on this computer stays here).
        const driveMatch = /^\/drive\/([^/]+)\/(.+)$/.exec(pathname);
        // A file of a connector's tree: its bytes from its source, a Range passed on (./connector-mounts.mjs).
        if (driveMatch && (req.method === 'GET' || req.method === 'HEAD') && connectorDrives.has(driveMatch[1])) {
            const part = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
            const range = part ? { offset: Number(part[1]), ...(part[2] ? { length: Number(part[2]) - Number(part[1]) + 1 } : {}) } : {};
            try {
                const got = await connectorDrives.read(driveMatch[1], driveMatch[2], range);
                const headers = { 'Content-Type': got.contentType, 'Accept-Ranges': 'bytes', ETag: got.etag };
                const cc = maybeImmutableCacheControl(req.url, got.etag);
                if (cc)
                    headers['Cache-Control'] = cc;
                if (part)
                    headers['Content-Range'] = `bytes ${got.offset}-${got.offset + got.length - 1}/${got.size}`;
                if (got.length >= 0)
                    headers['Content-Length'] = got.length;
                res.writeHead(part ? 206 : 200, headers);
                if (req.method === 'HEAD')
                    return res.end();
                if (got.body instanceof Uint8Array)
                    return res.end(Buffer.from(got.body));
                for await (const chunk of got.body)
                    res.write(chunk);
                return res.end();
            }
            catch (e) {
                return send(e.status ?? 502, e.message);
            }
        }
        let driveDir = null;
        if (driveMatch)
            try {
                driveDir = mountRoot(driveMatch[1]);
            }
            catch (e) {
                return send(e.status ?? 404, e.message);
            }
        // A folder's own settings.json and recents.json (a dotfolder, so not served by the plain read below).
        const levelFile = req.method === 'GET' && driveMatch ? FOLDER_LEVEL_FILE.exec(driveMatch[2]) : null;
        if (levelFile) {
            let bytes = null;
            try {
                bytes = await readFile(await driveTarget(driveDir, driveMatch[2], { forbidden }));
            }
            catch { }
            if (bytes === null)
                return send(404, 'no such folder file');
            const etag = etagOf(versionOf(bytes));
            const cc = maybeImmutableCacheControl(req.url, etag);
            return send(200, bytes.toString('utf8'), 'application/json', cc ? { ETag: etag, 'Cache-Control': cc } : { ETag: etag });
        }
        if (driveMatch && (req.method === 'GET' || req.method === 'HEAD')) {
            try {
                /** The file a read of the drive's path `rel` answers, or a throw: every check of a read is here. */
                const fileAt = async rel => {
                    if (hiddenSegments(rel))
                        throw Error('dotfiles are not served');
                    const target = await resolveWithin(driveDir, rel || '.'), s = await stat(target);
                    // Through a drive, never the user level (its own door, which keeps its private files): it may sit in one.
                    if (target === forbidden[0] || target.startsWith(forbidden[0] + path.sep))
                        throw Error('not served');
                    if (!s.isFile())
                        throw Error('not a permitted file');
                    return { target, s };
                };
                // A path this host's rename emptied answers the file where it is now, and says where (docs/addresses.md
                // § moved paths). The follow passes the same checks at the path it reaches: a move never widens a read.
                const asked = driveMatch[2];
                const { target, s } = await fileAt(asked).catch(async e => {
                    const now = await moves.follow(driveMatch[1], asked, p => fileAt(p).then(() => true, () => false));
                    if (!now)
                        throw e;
                    res.setHeader(MOVED_TO_HEADER, now.split('/').map(encodeURIComponent).join('/'));
                    return fileAt(now);
                });
                const type = types[path.extname(target)] ?? 'text/plain; charset=utf-8';
                // A player or a waveform reads a large file in parts: only the part is read, so no whole-file limit.
                const part = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
                if (part && (part[1] || part[2])) {
                    const from = part[1] ? Number(part[1]) : Math.max(0, s.size - Number(part[2]));
                    const to = part[1] && part[2] ? Math.min(s.size - 1, Number(part[2])) : s.size - 1;
                    if (from > to || from >= s.size) {
                        res.writeHead(416, { 'Content-Range': `bytes */${s.size}` });
                        return res.end();
                    }
                    res.writeHead(206, { 'Content-Type': type, 'Content-Length': to - from + 1, 'Content-Range': `bytes ${from}-${to}/${s.size}`, 'Accept-Ranges': 'bytes' });
                    if (req.method === 'HEAD')
                        return res.end();
                    return createReadStream(target, { start: from, end: to }).pipe(res);
                }
                if (s.size > 64 * 1024 * 1024)
                    throw Error('not a permitted file');
                const bytes = await readFile(target);
                res.setHeader('Content-Type', type);
                res.setHeader('Accept-Ranges', 'bytes');
                res.setHeader('Content-Length', bytes.length);
                const etag = etagOf(versionOf(bytes));
                res.setHeader('ETag', etag);
                const cc = maybeImmutableCacheControl(req.url, etag);
                if (cc)
                    res.setHeader('Cache-Control', cc);
                res.writeHead(200);
                return res.end(req.method === 'HEAD' ? undefined : bytes);
            }
            catch {
                res.writeHead(404);
                return res.end('not found');
            }
        }
        // The device door (./network.mjs admitDevice, docs/devices.md § a browser as a device): a device presents the
        // one-time code of this host's pairing link. The code is its only credential, so the page token is not asked;
        // a web page is refused (only the extension, or a program with no Origin, presents a code). The answer carries
        // the device's own credential once: it is never logged.
        if (pathname === '/network/pair-device') {
            if (req.method !== 'POST')
                return send(405, { error: 'POST only' }, 'application/json');
            const origin = req.headers.origin;
            if (origin && !origin.startsWith('chrome-extension://') && origin !== `http://${req.headers.host}`)
                return send(403, { error: 'a device presents its pairing code from the CommandAGI extension, never from a web page' }, 'application/json');
            try {
                const body = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}');
                const paired = await network.admitDevice({ code: body.code, name: body.name, kind: body.kind, hwid: body.hwid, client: body.client });
                console.log(`[network] a device presented a pairing code: ${paired.device.name} (${paired.device.kind}) is machine ${paired.device.id} of this host's account; it holds no grant`);
                return send(200, paired, 'application/json');
            }
            catch (e) {
                return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
            }
        }
        const writeRoute = (['PUT', 'POST'].includes(req.method) && pathname.startsWith('/user/')) || (driveMatch && ['PUT', 'POST', 'DELETE'].includes(req.method)) || (req.method === 'POST' && pathname === '/fs/rename') || (req.method === 'POST' && pathname === '/fs/remove-folder') || (req.method === 'POST' && pathname === '/fs/make-folder') || (req.method === 'POST' && pathname === '/fs/erase') || (req.method === 'POST' && pathname === '/fs/home') || pathname.startsWith('/devices/') || (req.method === 'POST' && pathname === '/fs/focus') || (req.method === 'GET' && pathname === '/fs/watch') || (req.method === 'GET' && pathname === '/fs/address') || pathname.startsWith('/fs/git/') || (req.method === 'GET' && (pathname === '/fs/design-diff' || pathname === '/fs/change-review' || pathname === '/fs/release-status')) || (req.method === 'POST' && (pathname === '/fs/release' || pathname === '/fs/design-rollups' || pathname === '/fs/robot-import' || pathname === '/fs/automationml-import' || pathname === '/fs/3dxml-import' || pathname === '/fs/jt-import' || pathname === '/fs/robot-program-export' || pathname === '/fs/surrogate-run')) || pathname === '/host/telemetry' || pathname === '/host/gpu-leases' || pathname.startsWith('/host/gpu-leases/') || pathname === '/host/workloads' || pathname.startsWith('/host/workloads/') || pathname.startsWith('/network/') || pathname.startsWith('/market/') || pathname.startsWith('/ship/') || pathname.startsWith('/testplans/') || pathname.startsWith('/rollouts/') || (req.method === 'POST' && (pathname === '/code/rust' || pathname === '/code/host'));
        if (writeRoute) {
            // Test plans and rollouts also answer `commandagi testplan|rollout` with this machine's host token, as its person.
            const hostCall = /^\/(testplans|rollouts)\//.test(pathname) && req.headers.authorization && hostControl && !req.headers.origin;
            const refused = hostCall ? (req.headers.authorization === `Bearer ${hostControl.token}` ? null : [401, 'unauthorized']) : writeGuard(req, windows.token);
            if (refused)
                return send(...refused);
            try {
                if (req.method === 'PUT' && pathname.startsWith('/user/'))
                    return send(...await saveUserFile(req, dirs.user, pathname.slice('/user/'.length)));
                if (req.method === 'POST' && pathname.startsWith('/user/'))
                    return send(...await appendUserEvents(req, dirs.user, pathname.slice('/user/'.length)));
                // Desktop lifecycle is the page's explicit act. It uses the same private screens as the CLI.
                if (pathname === '/devices/screens') {
                    if (req.method !== 'POST')
                        return send(405, { error: 'POST only' }, 'application/json');
                    try {
                        const { op, ...args } = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}');
                        if (!['add', 'list', 'remove'].includes(op))
                            return send(400, { error: 'op is add, list or remove' }, 'application/json');
                        return send(200, await screens[op](args), 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 400, { error: e.message }, 'application/json');
                    }
                }
                // Follow policies (./follow.mjs), as the page's person: start or stop one, what each does, and the newest
                // state of a unit's channel in a run (the twin's page runner feeds its scene from it).
                if (pathname === '/devices/follow' || pathname === '/devices/latest-state') {
                    const page = { principal: pagePrincipal, account: null, page: true };
                    try {
                        const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
                        if (pathname === '/devices/latest-state' && req.method === 'GET')
                            return send(200, await follow.latestState(q), 'application/json');
                        if (pathname === '/devices/follow' && req.method === 'GET')
                            return send(200, await follow.status(q), 'application/json');
                        if (pathname === '/devices/follow' && req.method === 'POST') {
                            const b = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                            if (b.action === 'jog-twin')
                                return send(200, await follow.jogTwin(page, { world: b.world, unit: b.unit, angles: b.angles }), 'application/json');
                            if (b.action !== 'start' && b.action !== 'stop')
                                return send(400, { error: 'action is start, stop or jog-twin' }, 'application/json');
                            return send(200, await follow[b.action](page, { world: b.world, policy: b.policy }), 'application/json');
                        }
                        return send(405, { error: 'method not allowed' }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
                    }
                }
                // A page that records a channel in a run this host is home of: its unit's join or leave, which the home
                // writes in members.jsonl (control.mjs pageMember; docs/worlds-and-runs.md § a page in a host's run).
                if (pathname === '/devices/run-member' && req.method === 'POST') {
                    try {
                        return send(200, await control.pageMember(JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}')), 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
                    }
                }
                // Host drivers (local-host/devices.mjs): device sessions the page opened.
                if (pathname.startsWith('/devices/')) {
                    const answer = await devices.handle(req, res, pathname);
                    return answer ? send(answer[0], answer[1], typeof answer[1] === 'string' ? 'text/plain' : 'application/json') : undefined;
                }
                // A drive: PUT replaces a file; POST appends to it (a recording growing in place); DELETE removes one file.
                if ((req.method === 'PUT' || req.method === 'POST') && driveMatch)
                    return send(...await saveDriveFile(req, driveDir, driveMatch[2], { append: req.method === 'POST', forbidden }));
                if (req.method === 'DELETE' && driveMatch)
                    return send(...await deleteDriveFile(driveDir, driveMatch[2], req.headers, forbidden));
                // /fs/rename moves one file or one folder inside one drive and never replaces one. Same rules as writes,
                // for the path it takes from and the path it moves to.
                if (req.method === 'POST' && pathname === '/fs/rename') {
                    const { mount, from, to } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                    const root = mountRoot(mount);
                    if (from === TRASH_DIR)
                        return send(409, `${TRASH_DIR} is this drive's Trash: it is not moved`);
                    const [status, text, kind] = await renameDriveFile(root, from, root, to, forbidden);
                    // The move is recorded, so a read of a path it emptied finds the file (./moves.mjs). A delete is not
                    // followed: the Trash has its own restore.
                    if (kind && !inTrash(from) && !inTrash(to))
                        await moves.record(mount, from, to, kind);
                    return send(status, text);
                }
                // /fs/make-folder makes one empty folder of a drive, where nothing is. Same rules as writes.
                if (req.method === 'POST' && pathname === '/fs/make-folder') {
                    const { mount, path: relative } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                    return send(...await makeDriveFolder(mountRoot(mount), relative, forbidden));
                }
                // /fs/remove-folder removes one folder of a drive and everything under it: the one act no Trash restores.
                // A mounted tree's own folder is the repository's, and is not removed through the working copy.
                if (req.method === 'POST' && pathname === '/fs/remove-folder') {
                    const { mount, path: relative } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                    return send(...await removeDriveFolder(mountRoot(mount), relative, forbidden));
                }
                // /fs/erase erases one record of a run on a drive (./erase.mjs, docs/integrity.md § erasing one record). It is
                // the page's person who erases: the window token is the only credential this route takes, so an agent's
                // credential never reaches it. The command is recorded before any byte changes.
                if (req.method === 'POST' && pathname === '/fs/erase') {
                    const { mount, run, stream, seq, why } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                    try {
                        return send(200, await eraseRecord({ runDir: await withinDrive(mountRoot(mount), String(run ?? '')), hostId: here.hostId, stream, seq, by: pagePrincipal, why, seal }), 'application/json');
                    }
                    catch (e) {
                        if (!e.status)
                            throw e;
                        return send(e.status, { error: e.message }, 'application/json');
                    }
                }
                // /fs/home moves a thread's home (./home.mjs, docs/sync.md § rule 3): handoff { to }, accept, seize { why }. It
                // is the page's person who moves it: the window token is the only credential this route takes, so an agent
                // never seizes a home.
                if (req.method === 'POST' && pathname === '/fs/home') {
                    const { mount, run, event, to, why } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
                    if (!['handoff', 'accept', 'seize'].includes(event))
                        return send(400, { error: 'event is handoff, accept or seize' }, 'application/json');
                    if (event === 'seize' && !(typeof why === 'string' && why.trim()))
                        return send(400, { error: 'a seize says why: the home it takes is lost' }, 'application/json');
                    try {
                        const runDir = await withinDrive(mountRoot(mount), String(run ?? ''));
                        return send(200, await threadHome.move(runDir, event, { ...(event === 'handoff' ? { to } : {}), ...(event === 'seize' ? { by: pagePrincipal, why } : {}) }), 'application/json');
                    }
                    catch (e) {
                        if (!e.status)
                            throw e;
                        return send(e.status, { error: e.message }, 'application/json');
                    }
                }
                // The pane the page has focused: its folder's address (./here.mjs) — what an agent's call that names no
                // folder is about. Reported by the page as focus moves; kept in the user level's focus.json.
                // An absolute path of this computer as its address (a drive of this host that holds it), or 404: what a
                // thread's chip opens when its agent named a file outside the home folder (another mount, the user level).
                if (req.method === 'GET' && pathname === '/fs/address') {
                    const at = new URL(req.url, 'http://x').searchParams.get('path') ?? '';
                    const a = path.isAbsolute(at) ? mounts.addressOf(at) : null;
                    return a ? send(200, { address: a }, 'application/json') : send(404, { error: `${at} is in no drive of this computer` }, 'application/json');
                }
                if (req.method === 'POST' && pathname === '/fs/focus') {
                    const f = here.setFocus(JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}'));
                    return send(200, { folder: f.folder }, 'application/json');
                }
                // What changes under a folder of a drive (an agent writing a file, another program saving one), as it
                // happens: a stream of the paths that changed under it, so the panes that show them refresh (./watch.mjs).
                // Every folder a page watches on a drive is one `path` of one stream: a browser holds six connections to a host.
                if (pathname === '/fs/watch' && req.method === 'GET') {
                    const q = new URL(req.url, 'http://x').searchParams, rels = q.getAll('path');
                    if (!rels.length || rels.some(rel => !rel.split('/').filter(Boolean).length))
                        return send(400, 'a whole drive is not watched: name a folder of it');
                    const root = mountRoot(q.get('mount'));
                    return serveWatch(watches, await Promise.all(rels.map(async rel => ({ path: rel, dir: await withinDrive(root, rel) }))), req, res);
                }
                const q = new URL(req.url, 'http://x').searchParams, json = async () => JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8') || '{}');
                // Orders (./market.mjs): the page's person places them under a market grant; recorded in the file first.
                // A Rust file, compiled to WebAssembly for the page's code sandbox (./rust.mjs): the page cannot compile it.
                // A host code part (./host-code.mjs): the page's person runs a program of a folder with the folder's own
                // Python, under their code grant. A page that goes away (its request closed) cancels the run.
                if (pathname === '/code/host') {
                    const ac = new AbortController();
                    res.once('close', () => { if (!res.writableEnded) ac.abort(); });
                    try {
                        const { document, code } = await json();
                        const who = { principal: pagePrincipal, account: null, page: true };
                        return send(200, await runHostCode({ here, userDir: dirs.user, who, document, code, signal: ac.signal }), 'application/json');
                    }
                    catch (e) {
                        // A program that failed says how: its exit code and the tail of its standard error.
                        return send(e.status ?? 400, { error: e.message, ...(e.exitCode !== undefined ? { exitCode: e.exitCode, stderr: e.stderr ?? '' } : {}), ...(e.status === 403 ? { grant: true, principal: pagePrincipal } : {}) }, 'application/json');
                    }
                }
                if (pathname === '/code/rust') {
                    const { path: file, source } = JSON.parse((await readBody(req, RUST_LIMITS.maxSourceBytes + 64 * 1024)).toString('utf8') || '{}');
                    const { wasm } = await compileRust({ path: file, source });
                    res.setHeader('Content-Type', 'application/wasm');
                    res.writeHead(200);
                    return res.end(wasm);
                }
                if (pathname === '/media/tts/voices' && req.method === 'GET') {
                    try {
                        const script = path.join(repoRoot, 'scripts', 'media', 'tts-voices.py');
                        const { stdout } = await execFileAsync('python3', [script, '--list-voices'], { timeout: 15000 });
                        return send(200, JSON.parse(stdout), 'application/json');
                    }
                    catch (e) {
                        return send(500, { error: e.message }, 'application/json');
                    }
                }
                if (pathname === '/media/tts' && req.method === 'POST') {
                    let td = null;
                    try {
                        const body = await json();
                        const text = String(body.text ?? '').trim();
                        if (!text)
                            return send(400, { error: 'text is required' }, 'application/json');
                        const voice = String(body.voice ?? 'bm_george').trim() || 'bm_george';
                        const speed = Math.max(0.5, Math.min(2.0, Number(body.speed ?? 1.0) || 1.0));
                        const speaker = String(body.speaker ?? 'SPEAKER').trim() || 'SPEAKER';
                        const clipId = String(body.clipId ?? 'clip').replace(/[^A-Za-z0-9_-]/g, '') || 'clip';
                        const backend = ['auto', 'kokoro', 'say', 'espeak'].includes(body.backend) ? body.backend : 'auto';
                        td = await mkdtemp(path.join(os.tmpdir(), 'cagi-tts-http-'));
                        const outWav = path.join(td, `${clipId}.wav`);
                        const outJson = path.join(td, `${clipId}.json`);
                        const script = path.join(repoRoot, 'scripts', 'media', 'tts-voices.py');
                        await execFileAsync('python3', [
                            script, '--single',
                            '--text', text,
                            '--voice', voice,
                            '--speed', String(speed),
                            '--speaker', speaker,
                            '--clip-id', clipId,
                            '--backend', backend,
                            '--out-wav', outWav,
                            '--out-json', outJson,
                        ], { timeout: 120000 });
                        const [wavBytes, metaText] = await Promise.all([readFile(outWav), readFile(outJson, 'utf8')]);
                        const meta = JSON.parse(metaText);
                        return send(200, {
                            ...meta,
                            text: meta.say ?? text,
                            duration: meta.seconds ?? 0,
                            wavBase64: wavBytes.toString('base64'),
                        }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 500, { error: e.stderr?.trim() || e.message }, 'application/json');
                    }
                    finally {
                        if (td)
                            await rm(td, { recursive: true, force: true }).catch(() => {});
                    }
                }
                if (pathname === '/ship/providers' && req.method === 'GET')
                    return send(200, await shipping.providers(), 'application/json');
                const shipAct = /^\/ship\/(quote|validate|buy|track|void|pickup)$/.exec(pathname);
                if (req.method === 'POST' && shipAct) {
                    try {
                        // A quote and a read spend nothing; a buy, a void and a pickup are the page's person's acts under a shipping grant.
                        const who = { principal: pagePrincipal, account: null, page: true };
                        return send(200, await shipping[shipAct[1]](who, await json()), 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 400, { error: e.message, ...(e.status === 403 ? { grant: true, principal: pagePrincipal } : {}) }, 'application/json');
                    }
                }
                if (pathname === '/market/venues' && req.method === 'GET')
                    return send(200, await market.venues(), 'application/json');
                if (req.method === 'POST' && (pathname === '/market/order' || pathname === '/market/sync' || pathname === '/market/cancel' || pathname === '/market/amend')) {
                    try {
                        // The page's person reads their own venue account back without a grant; placing, amending and
                        // cancelling need one (a cancel is safing: any grant naming the venue covers it).
                        const who = { principal: pagePrincipal, account: null, page: true };
                        const act = pathname === '/market/order' ? market.order : pathname === '/market/sync' ? market.sync : pathname === '/market/amend' ? market.amend : market.cancel;
                        return send(200, await act(who, await json()), 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 400, { error: e.message, ...(e.status === 403 ? { grant: true, principal: pagePrincipal } : {}) }, 'application/json');
                    }
                }
                // Test plans and firmware rollouts (./testplans.mjs, ./rollouts.mjs), as the page's person: every command
                // in them is checked against that person's grants and recorded before it is sent, as an agent's is.
                const planAct = /^\/(testplans)\/(check|claims|run|history|results)$/.exec(pathname) ?? /^\/(rollouts)\/(check|start|advance|retry|rollback|status|close)$/.exec(pathname);
                if (req.method === 'POST' && planAct) {
                    try {
                        const who = { principal: pagePrincipal, account: null, page: true }, body = await json(), [, kind, verb] = planAct;
                        const m = kind === 'testplans' ? testplans : rollouts;
                        const takesWho = { run: true, start: true, advance: true, retry: true, rollback: true, close: true }[verb];
                        return send(200, await (takesWho ? m[verb](who, body) : m[verb](body)), 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 400, { error: e.message, ...(e.checks ? { checks: e.checks } : {}), ...(e.status === 403 ? { grant: true, principal: pagePrincipal } : {}) }, 'application/json');
                    }
                }
                if (pathname === '/host/telemetry') {
                    if (req.method !== 'GET')
                        return send(405, { error: 'GET only' }, 'application/json');
                    const snapshot = await collectHostTelemetry();
                    const gpuLeases = listGpuLeases(dirs.user).active;
                    const stuckGpuJobs = detectStuckGpuJobs(snapshot, gpuLeases);
                    return send(200, { ...snapshot, gpuLeases, stuckGpuJobs }, 'application/json');
                }
                if (pathname === '/host/gpu-leases') {
                    if (req.method === 'GET')
                        return send(200, listGpuLeases(dirs.user), 'application/json');
                    if (req.method === 'POST') {
                        try {
                            const body = await json();
                            const result = acquireGpuLease(dirs.user, {
                                gpuIndex: body.gpuIndex,
                                owner: body.owner,
                                jobId: body.jobId ?? null,
                                purpose: body.purpose ?? '',
                                ...(body.ttlMs !== undefined ? { ttlMs: body.ttlMs } : {}),
                            });
                            if (result.ok)
                                return send(200, result, 'application/json');
                            return send(result.reason === 'already_leased' ? 409 : 400, result, 'application/json');
                        }
                        catch (e) {
                            return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
                        }
                    }
                    return send(405, { error: 'GET or POST only' }, 'application/json');
                }
                const gpuLeaseMatch = /^\/host\/gpu-leases\/([^/]+)$/.exec(pathname);
                if (gpuLeaseMatch) {
                    if (req.method !== 'DELETE')
                        return send(405, { error: 'DELETE only' }, 'application/json');
                    const rawIndex = gpuLeaseMatch[1];
                    if (!/^\d+$/.test(rawIndex))
                        return send(400, { ok: false, reason: 'invalid_args', error: 'gpuIndex must be a non-negative integer' }, 'application/json');
                    try {
                        const body = await json();
                        if (!body || typeof body !== 'object' || Array.isArray(body))
                            return send(400, { ok: false, reason: 'invalid_args', error: 'request body must be a JSON object' }, 'application/json');
                        const force = body.force === true;
                        if (!force && (typeof body.owner !== 'string' || !body.owner.trim()))
                            return send(400, { ok: false, reason: 'invalid_args', error: 'owner must be a non-empty string unless force is true' }, 'application/json');
                        const result = releaseGpuLease(dirs.user, {
                            gpuIndex: Number(rawIndex),
                            owner: force ? undefined : body.owner,
                            jobId: body.jobId ?? null,
                        });
                        if (result.ok)
                            return send(200, result, 'application/json');
                        return send(result.reason === 'not_owner' ? 409 : 400, result, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message }, 'application/json');
                    }
                }
                if (pathname === '/host/workloads') {
                    if (req.method === 'GET')
                        return send(200, listWorkloads(dirs.user), 'application/json');
                    if (req.method === 'POST') {
                        try {
                            const body = await json();
                            const result = registerWorkload(dirs.user, body);
                            if (result.ok)
                                return send(200, result, 'application/json');
                            return send(result.code === 'gpu_lease_conflict' ? 409 : 400, result, 'application/json');
                        }
                        catch (e) {
                            return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { ok: false, ...(e.code ? { code: e.code } : {}), error: e.message }, 'application/json');
                        }
                    }
                    return send(405, { error: 'GET or POST only' }, 'application/json');
                }
                if (pathname === '/host/workloads/runtimes') {
                    if (req.method !== 'GET')
                        return send(405, { error: 'GET only' }, 'application/json');
                    return send(200, probeInferenceRuntimes(), 'application/json');
                }
                const workloadProbeMatch = /^\/host\/workloads\/([^/]+)\/probe$/.exec(pathname);
                if (workloadProbeMatch) {
                    if (req.method !== 'POST')
                        return send(405, { error: 'POST only' }, 'application/json');
                    let id;
                    try {
                        id = decodeURIComponent(workloadProbeMatch[1]);
                    }
                    catch {
                        return send(400, { ok: false, code: 'invalid_id', error: 'malformed workload id' }, 'application/json');
                    }
                    const workload = getWorkload(dirs.user, id);
                    if (!workload)
                        return send(404, { ok: false, code: 'not_found', error: `unknown workload "${id}"` }, 'application/json');
                    try {
                        const body = await json();
                        if (!body || typeof body !== 'object' || Array.isArray(body))
                            return send(400, { ok: false, code: 'invalid_argument', error: 'request body must be a JSON object' }, 'application/json');
                        if (body.timeoutMs !== undefined && (typeof body.timeoutMs !== 'number' || !Number.isFinite(body.timeoutMs) || body.timeoutMs <= 0))
                            return send(400, { ok: false, code: 'invalid_timeout', error: 'timeoutMs must be a positive finite number' }, 'application/json');
                        const result = await probeWorkload(workload, { ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}) });
                        return send(200, result, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { ok: false, ...(e.code ? { code: e.code } : {}), error: e.message }, 'application/json');
                    }
                }
                const workloadMatch = /^\/host\/workloads\/([^/]+)$/.exec(pathname);
                if (workloadMatch) {
                    if (req.method !== 'DELETE')
                        return send(405, { error: 'DELETE only' }, 'application/json');
                    let id;
                    try {
                        id = decodeURIComponent(workloadMatch[1]);
                    }
                    catch {
                        return send(400, { ok: false, code: 'invalid_id', error: 'malformed workload id' }, 'application/json');
                    }
                    try {
                        const result = removeWorkload(dirs.user, id);
                        return send(200, result, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 500, { ok: false, ...(e.code ? { code: e.code } : {}), error: e.message }, 'application/json');
                    }
                }
                // The device network (./network.mjs): state, and pairing by link.
                if (pathname === '/network/state' && req.method === 'GET')
                    return send(200, await network.state({ account: q.get('account') === '1' }), 'application/json');
                if (req.method === 'POST' && pathname === '/network/forget') {
                    // Forgetting a paired host is the person's act; the other host is told through the relay when it can be
                    // (best effort, five seconds), so it forgets this one too. Either way this host forgets it, and its
                    // follows end first: telling it can take the whole five seconds, or never arrive.
                    const body = await json();
                    if (HOST_ID.test(body.id ?? ''))
                        reach.endFollows(body.id, forgotReason(body.id));
                    let told = false;
                    if (body.notify !== false && HOST_ID.test(body.id ?? '') && (await network.peerSecret(body.id))?.key)
                        told = await Promise.race([reach.call(body.id, 'unpair').then(() => true, () => false), new Promise(r => setTimeout(() => r(false), 5000).unref?.())]);
                    const forgotten = await network.forget(body);
                    reach.endFollows(body.id, forgotReason(body.id)); // one opened while it was being told
                    return send(200, { ...forgotten, told }, 'application/json');
                }
                if (req.method === 'POST' && ['/network/offer', '/network/accept'].includes(pathname))
                    return send(200, await network[pathname.slice('/network/'.length)](await json()), 'application/json');
                // Making this host reachable through the relay is the person's explicit act at the page (host.json `relay`).
                if (req.method === 'POST' && pathname === '/network/relay') {
                    const on = (await json()).on === true;
                    await network.setRelay(on);
                    if (on)
                        await reach.start();
                    else
                        reach.stop();
                    return send(200, { on, ...reach.state() }, 'application/json');
                }
                // A call to a paired host through the relay, made by the page's person: the account key this host is signed
                // in with is that person's credential, and the platform signs one naming them for the called host only.
                if (req.method === 'POST' && pathname === '/network/call') {
                    const body = await json();
                    return send(200, { answer: await reach.call(String(body.host ?? ''), String(body.method ?? ''), body.args ?? {}, { as: 'page' }) ?? null }, 'application/json');
                }
                // Follow something on a paired host (a channel session, a growing file, a channel's media file): length-prefixed
                // frames (relay-frames.js encodeFollowFrame) — the answer, then each push as the host sends it with its bytes as
                // bytes, until it ends or the page lets go. A page that reads slowly makes `res.write` wait for `drain`, and the
                // relay credits the other host for a push only once it is written: the page's reading is the flow control.
                if (req.method === 'POST' && pathname === '/network/follow') {
                    const body = await json(), early = [];
                    let head = false, done = false;
                    // One wait serves every write that finds the response full: they all resume on the same `drain` (or close).
                    let draining = null;
                    const drained = () => draining ??= new Promise(resolve => {
                        const over = () => { draining = null; res.off('drain', over); res.off('close', over); resolve(); };
                        res.once('drain', over);
                        res.once('close', over);
                    });
                    const emit = (message, bytes) => {
                        if (done)
                            return;
                        const frame = Buffer.from(encodeFollowFrame(message, bytes));
                        if (!head) {
                            early.push(frame);
                            return;
                        }
                        return res.write(frame) ? undefined : drained();
                    };
                    const f = await reach.follow(String(body.host ?? ''), body.args ?? {}, {
                        as: 'page',
                        onData: ({ bytes, ...push }) => emit({ push }, bytes),
                        onEnd: end => { emit({ end }); done = true; if (head)
                            res.end(); }
                    });
                    res.setHeader('Content-Type', 'application/x-commandagi-follow');
                    res.writeHead(200);
                    head = true;
                    res.write(encodeFollowFrame({ answer: f.answer }));
                    for (const frame of early.splice(0))
                        res.write(frame);
                    if (done)
                        res.end();
                    res.on('close', () => { done = true; void f.close(); });
                    return;
                }
                // The semantic diff of a design between two versions (./design-diff.mjs, docs/engineering.md § what changed):
                // `path` (a drive path) at `from` (a git revision; default HEAD), or the file `other`, against `path` at `to`
                // (absent: the file as it is now). The 3D kernel is this host's placed one. It runs the files' code; it writes nothing.
                if (pathname === '/fs/design-diff') {
                    const driveRoot = await realpath(mountRoot(q.get('mount') ?? 'home'));
                    const named = [q.get('path') ?? '', q.get('other')].filter(x => x !== null);
                    for (const p of named)
                        await withinDrive(driveRoot, p).catch(() => { throw Object.assign(Error(`no such file ${p}`), { status: 404 }); });
                    const base = driveRoot, [file, other = null] = named;
                    const at = (p, rev) => rev ? `${p}@${rev}` : p;
                    try {
                        const { summaries: _s, ...out } = await diffVersions(other !== null ? at(other, q.get('from')) : at(file, q.get('from') || 'HEAD'), at(file, q.get('to')), { base, userDir: dirs.user, kernel: (route, body) => backend.kernel(route, body), tools: await loadDocumentTools() });
                        return send(200, out, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message, ...(e.detail ? { detail: e.detail } : {}) }, 'application/json');
                    }
                }
                // The roll-up of the designs an open document's `<item ref>`s or process flows name (./check-cli.mjs
                // `designRollUps`): the page cannot read another file as a design, so the Checks tab prices it here and
                // completes its own roll-up with the answer (docs/formats.md § logistics, the roll-up); the logistics
                // view asks it for each `<bom>`. It runs the files' code and reads the files their refs name; it writes
                // nothing. It prices on the 3D service this host keeps up, so a design's builds stay warm between asks,
                // and a check asked again with the same files is answered from what was kept (docs/formats.md §
                // logistics, pricing a plan).
                if (pathname === '/fs/design-rollups' && req.method === 'POST') {
                    const { mount = 'home', items = [] } = await json();
                    if (!Array.isArray(items) || !items.length || items.length > 64)
                        return send(400, { error: 'items names the designs to price (1 to 64)' }, 'application/json');
                    const driveRoot = await realpath(mountRoot(mount));
                    try {
                        const { designRollUps } = await import('./check-cli.mjs');
                        const results = await designRollUps(driveRoot, items.map(it => ({ ...it, path: String(it.path ?? '') })), { service: backend.threeD?.describe?.().available ? backend.threeD : null });
                        return send(200, { results: results.map((r, i) => ({ ...r, path: items[i].path })) }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // A robot's URDF, xacro or MJCF imported as a device definition (./robot-import.mjs; docs/devices.md § a robot
                // from its URDF or MJCF): the page's person's "open as robot". `path` is the robot's file, `folder` the
                // folder whose devices/ takes it (the pane's); a name that is taken gets the next free one.
                if (pathname === '/fs/robot-import' && req.method === 'POST') {
                    const { mount = 'home', path: file = '', folder = '' } = await json();
                    const driveRoot = await realpath(mountRoot(mount));
                    const src = await withinDrive(driveRoot, String(file)).catch(() => null), into = await withinDrive(driveRoot, String(folder || '.')).catch(() => null);
                    if (!src || !into)
                        return send(404, { error: 'no such file or folder' }, 'application/json');
                    if (forbidden.some(f => into === f || into.startsWith(f + path.sep)))
                        return send(403, { error: 'that folder is not changed through a drive' }, 'application/json');
                    try {
                        const { importRobot } = await import('./robot-import.mjs');
                        const made = await importRobot({ file: src, into, free: true, options: { sourceUrl: here.addressOf(src) ?? undefined } });
                        const rel = p => driveRel(driveRoot, p);
                        return send(200, { ...made, definition: rel(made.definition), folder: rel(made.folder) }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // An AutomationML plant imported as a world of real equipment (./automationml-import.mjs; docs/formats.md §
                // AutomationML): the page's person's "open as world (AutomationML)". `path` is the .aml file, `folder` the
                // folder whose worlds/ and devices/ take it (the pane's). What it does not read is in the answer's `refused`.
                if (pathname === '/fs/automationml-import' && req.method === 'POST') {
                    const { mount = 'home', path: file = '', folder = '' } = await json();
                    const driveRoot = await realpath(mountRoot(mount));
                    const src = await withinDrive(driveRoot, String(file)).catch(() => null), into = await withinDrive(driveRoot, String(folder || '.')).catch(() => null);
                    if (!src || !into)
                        return send(404, { error: 'no such file or folder' }, 'application/json');
                    if (forbidden.some(f => into === f || into.startsWith(f + path.sep)))
                        return send(403, { error: 'that folder is not changed through a drive' }, 'application/json');
                    try {
                        const { importAutomationML } = await import('./automationml-import.mjs');
                        const r = await importAutomationML({ file: src, into, options: { world: true } });
                        const rel = p => driveRel(driveRoot, path.join(into, p));
                        return send(200, { ...r, worlds: r.worlds.map(w => ({ ...w, world: rel(w.world) })), definitions: r.definitions.map(rel) }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // A JT file imported as an assembly beside it (./jt-import.mjs; docs/formats.md § JT): the page's person's
                // "open as assembly (JT)". `path` is the .jt file, `folder` the folder that takes the .3d.tsx (the pane's).
                // What it does not read is in the answer's `refused`.
                if (pathname === '/fs/jt-import' && req.method === 'POST') {
                    const { mount = 'home', path: file = '', folder = '' } = await json();
                    const driveRoot = await realpath(mountRoot(mount));
                    const src = await withinDrive(driveRoot, String(file)).catch(() => null), into = await withinDrive(driveRoot, String(folder || '.')).catch(() => null);
                    if (!src || !into)
                        return send(404, { error: 'no such file or folder' }, 'application/json');
                    if (forbidden.some(f => into === f || into.startsWith(f + path.sep)))
                        return send(403, { error: 'that folder is not changed through a drive' }, 'application/json');
                    try {
                        const { importJt } = await import('./jt-import.mjs');
                        const r = await importJt({ file: src, into });
                        return send(200, { ...r, document: driveRel(driveRoot, path.join(into, r.document)) }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // A 3DXML imported as an assembly beside it (./threedxml-import.mjs; docs/formats.md § 3DXML): the page's
                // person's "open as assembly (3DXML)". `path` is the .3dxml file, `folder` the folder that takes the .3d.tsx
                // (the pane's). What it does not read is in the answer's `refused` and `unread`.
                if (pathname === '/fs/3dxml-import' && req.method === 'POST') {
                    const { mount = 'home', path: file = '', folder = '' } = await json();
                    const driveRoot = await realpath(mountRoot(mount));
                    const src = await withinDrive(driveRoot, String(file)).catch(() => null), into = await withinDrive(driveRoot, String(folder || '.')).catch(() => null);
                    if (!src || !into)
                        return send(404, { error: 'no such file or folder' }, 'application/json');
                    if (forbidden.some(f => into === f || into.startsWith(f + path.sep)))
                        return send(403, { error: 'that folder is not changed through a drive' }, 'application/json');
                    try {
                        const { importThreeDXml } = await import('./threedxml-import.mjs');
                        const r = await importThreeDXml({ file: src, into });
                        return send(200, { ...r, document: driveRel(driveRoot, path.join(into, r.document)) }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // A run's planned motion of a world's KUKA or ABB arm unit as the program its controller runs
                // (./robot-program.mjs; docs/formats.md § robot programs): the run row's "export robot program". `run` is the
                // run folder; the programs go to programs/ beside its world. A unit's refusal is in the answer's `refused`.
                if (pathname === '/fs/robot-program-export' && req.method === 'POST') {
                    const { mount = 'home', run = '' } = await json();
                    const driveRoot = await realpath(mountRoot(mount));
                    const dir = run ? await withinDrive(driveRoot, String(run)).catch(() => null) : null;
                    if (!dir)
                        return send(404, { error: 'no such run' }, 'application/json');
                    if (forbidden.some(f => dir === f || dir.startsWith(f + path.sep)))
                        return send(403, { error: 'that folder is not changed through a drive' }, 'application/json');
                    try {
                        const { exportRunPrograms } = await import('./robot-program.mjs');
                        const r = await exportRunPrograms({ run: dir, within: driveRoot });
                        const rel = p => driveRel(driveRoot, p);
                        return send(200, { world: rel(r.world), programs: r.programs.map(p => ({ unit: p.unit, language: p.language, kept: p.kept, files: p.written.map(rel) })), refused: r.refused }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // The simulation editor's "run by surrogate" (./surrogates.mjs runPair): from one start, the engine's run and the
                // recorded surrogate's run of a graph's prediction, both beside the world. Trains nothing; the run is the person's.
                if (pathname === '/fs/surrogate-run' && req.method === 'POST') {
                    const { mount = 'home', world: worldFile = '', graph: graphFile = '', problem, steps = 120, overrides = {} } = await json();
                    const driveRoot = await realpath(mountRoot(mount));
                    const graphAbs = await withinDrive(driveRoot, String(graphFile)).catch(() => null), worldAbs = await withinDrive(driveRoot, String(worldFile)).catch(() => null);
                    if (!graphAbs || !worldAbs)
                        return send(404, { error: 'no such world or graph' }, 'application/json');
                    if (typeof problem !== 'string' || !Number.isInteger(steps) || steps < 1 || steps > 100000)
                        return send(400, { error: 'problem names a prediction of the graph; steps is a whole number from 1 to 100000' }, 'application/json');
                    try {
                        const { runPair, folderHome } = await import('./surrogates.mjs');
                        const { sceneOf } = await import('../../domain/world/sim.js');
                        // A design (a .3d.tsx with a scene) or a world: the file the two runs are of.
                        const ofAddress = here.addressOf(worldAbs), world = /\.3d\.tsx$/.test(ofAddress) ? await files.design(ofAddress) : await files.world(ofAddress);
                        const place = files.runRoot(world, here.addressOf(path.dirname(graphAbs)));
                        const r = await runPair(folderSink(place.abs), { home: await folderHome(graphAbs), problem, world, scene: sceneOf(world), overrides, steps, principal: pagePrincipal, replica: hostId });
                        const rel = id => driveRel(driveRoot, path.join(place.abs, 'runs', id));
                        return send(200, { ...r, engineRun: rel(r.engine), surrogateRun: rel(r.surrogate) }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // A hardware release of a folder (./release.mjs, docs/formats.md § a hardware release): the page's person's act,
                // recorded as `by`. Refused, with each check's verdict, while a check fails or cannot run.
                if (pathname === '/fs/release' && req.method === 'POST') {
                    const { mount = 'home', folder = '', rev, note = '' } = await json();
                    const driveRoot = await realpath(mountRoot(mount)), abs = await withinDrive(driveRoot, String(folder || '.'));
                    if (forbidden.some(f => abs === f || abs.startsWith(f + path.sep)))
                        return send(403, { error: 'that folder is not changed through a drive' }, 'application/json');
                    try {
                        const made = await makeRelease({ folder: abs, rev, note: String(note), by: pagePrincipal, userDir: dirs.user });
                        const rel = p => driveRel(driveRoot, p);
                        return send(200, { file: rel(made.file), rev: made.release.rev, files: made.release.files.length, checks: made.release.checks, outputs: made.release.outputs }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message, ...(e.verdicts ? { checks: e.verdicts } : {}) }, 'application/json');
                    }
                }
                // A release against its folder now: what changed, was removed or added since, each changed design's diff.
                if (pathname === '/fs/release-status' && req.method === 'GET') {
                    const driveRoot = await realpath(mountRoot(q.get('mount') ?? 'home'));
                    const file = await withinDrive(driveRoot, q.get('path') ?? '').catch(() => { throw Object.assign(Error('no such release'), { status: 404 }); });
                    try {
                        const out = await releaseStatusOf(file, { userDir: dirs.user, diffs: true, kernel: (route, body) => backend.kernel(route, body) });
                        return send(200, { ...out, folder: driveRel(driveRoot, out.folder) }, 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // A change proposal's review (./change-proposals.mjs, docs/suggestions.md § change proposals): what each change
                // does, the checks before and after, and whether each file is still the version the change was made from.
                if (pathname === '/fs/change-review') {
                    const mount = q.get('mount') ?? 'home', driveRoot = await realpath(mountRoot(mount));
                    const task = q.get('path') ?? '';
                    await resolveWithin(driveRoot, task).catch(() => { throw Object.assign(Error(`no such file ${task}`), { status: 404 }); });
                    try {
                        return send(200, await reviewChanges({ root: driveRoot, task, address: here.addressOf(path.join(driveRoot, task)) ?? `local://${here.hostId}/${mount}/${task}`, kernel: (route, body) => backend.kernel(route, body), userDir: dirs.user }), 'application/json');
                    }
                    catch (e) {
                        return send(e.status ?? 422, { error: e.message }, 'application/json');
                    }
                }
                // Git in the repository a folder of a drive is in (`mount`, `root`: the focused pane's folder): status
                // names its top as a path of that drive, and every path is the repository's. The cloud's folder door
                // (`/accounts/<id>/git/*`) answers the same operations, shapes and statuses; a refusal is JSON
                // { error: 'git', detail, paths? } (./tools.mjs gitOperation).
                if (pathname.startsWith('/fs/git/')) {
                    const op = pathname.slice('/fs/git/'.length);
                    const refused = (status, detail, paths) => send(status, JSON.stringify({ error: 'git', detail, ...(paths?.length ? { paths } : {}) }), 'application/json');
                    try {
                        const driveRoot = await realpath(mountRoot(q.get('mount') ?? 'home'));
                        const folder = await withinDrive(driveRoot, q.get('root') || '.').catch(() => { throw new GitRefusal(404, 'no such folder'); });
                        const { top, ignored } = await gitTopInfo(folder);
                        const inside = !!top && (top === driveRoot || top.startsWith(driveRoot + path.sep));
                        const topPath = inside ? path.relative(driveRoot, top).split(path.sep).join('/') : null;
                        // A drive inside a repository that starts above it: the drive does not change that repository.
                        if (top && !inside) {
                            if (op === 'status' && req.method === 'GET')
                                return send(200, { repo: false, outside: true }, 'application/json');
                            return op === 'init'
                                ? refused(409, 'this folder is in a repository that starts above this drive; the drive does not change it')
                                : refused(404, 'not in a git repository inside this drive');
                        }
                        if (!top) {
                            if (op === 'init' && req.method === 'POST') {
                                // A folder in no repository starts one: the person's click, the one route that needs no top.
                                if (forbidden.some(f => folder === f || folder.startsWith(f + path.sep)))
                                    return refused(403, 'that folder is not changed through a drive');
                                await gitInit(folder);
                                // A synced folder whose cloud folder is a repository is linked to it: one history
                                // (./sync-link.mjs). Its state is the answer's `sync`; the init stands without it.
                                const linked = await syncRunner?.linkFolder(folder).catch(e => ({ linked: false, why: e.message }));
                                return send(200, { ...await gitStatus(folder), top: path.relative(driveRoot, folder).split(path.sep).join('/'), ...(linked ? { sync: linked } : {}) }, 'application/json');
                            }
                            if (req.method === 'GET' && op === 'status')
                                return send(200, ignored ? { repo: false, ignored: true } : { repo: false }, 'application/json');
                            if (req.method === 'GET' && op === 'log')
                                return send(200, [], 'application/json');
                            if (req.method === 'GET' && op === 'branches')
                                return send(200, { current: null, head: null, branches: [] }, 'application/json');
                            return CLOUD_ONLY.has(op)
                                ? refused(404, 'a fork makes a repository in the cloud: a folder of this computer has no fork (add a remote and push to it instead)')
                                : refused(404, 'not in a git repository');
                        }
                        if (op === 'init')
                            return refused(409, `this folder is already in a repository${topPath ? ` (${topPath})` : ''}`);
                        if (req.method === 'POST' && forbidden.some(f => top === f || top.startsWith(f + path.sep)))
                            return refused(403, 'that repository is not changed through a drive');
                        const body = req.method === 'POST' ? await json().catch(() => ({})) : {};
                        const out = await gitOperation(top, req.method, op, { query: q, body, credentialFor: gitCredentials({ userDir: dirs.user, accountKey: async () => (await account.credential()).apiKey }) });
                        if (out.bytes) {
                            res.setHeader('Content-Type', 'application/octet-stream');
                            res.writeHead(200);
                            return res.end(out.bytes);
                        }
                        if (out.text !== undefined)
                            return send(200, out.text, 'text/plain; charset=utf-8');
                        // A status answers with the repository's top as a path of the drive, as the cloud's does.
                        return send(200, ['status', 'stage', 'unstage', 'restore'].includes(op) ? { ...out.json, top: topPath } : out.json, 'application/json');
                    }
                    catch (e) {
                        return refused(e instanceof GitRefusal ? e.status : e.status ?? 400, e.message, e.paths);
                    }
                }
            }
            catch (e) {
                return send(e.status ?? 400, e.message);
            }
            return send(405, 'not a writable path');
        }
        if (!['GET', 'HEAD'].includes(req.method)) {
            res.writeHead(405);
            return res.end('read-only server');
        }
        const resolved = resolveRequest(req.url ?? '/');
        if (!resolved) {
            res.writeHead(404);
            return res.end('not found');
        }
        try {
            if (resolved === 'packages/appkit/workbench/index.html') {
                // The page's credential for the MCP window channel; only a page served from here can read it.
                const html = (await readFile(path.join(coreRoot, resolved), 'utf8')).replace('<head>', `<head><meta name="commandagi-window" content="${windows.token}">`);
                res.setHeader('Content-Type', types['.html']);
                res.writeHead(200);
                return res.end(req.method === 'HEAD' ? undefined : html);
            }
            // A build of this checkout that is not what the checkout builds now is refused, never served as if it were
            // (./built-from.mjs): the page would run an older SDK. Under `pnpm workbench:dev` the watcher keeps the apps.
            const stale = typeof resolved === 'string' ? staleServed(resolved, coreRoot, { appsWatched }) : null;
            if (stale) {
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.writeHead(503);
                return res.end(stale);
            }
            // The agent connection file (token) and the host's own config (the platform credential, paired hosts) are for
            // this host reading the disk, never for HTTP.
            if (resolved.scope === 'user' && hostPrivate(resolved.relative))
                throw Error('not served');
            const scopeRoot = { global: dirs.global, user: dirs.user, examples }[resolved.scope];
            const target = await (typeof resolved === 'string' ? resolveWithin(coreRoot, resolved) : resolveWithin(scopeRoot, resolved.relative)).catch(async e => {
                // A shipped model this install leaves out comes from the hosted site (./global-models.mjs), and so does a
                // large file of the workbench's apps (./fetched-assets.mjs).
                const fetched = e.code === 'ENOENT' && (typeof resolved === 'string'
                    ? await fetchedAsset({ rel: resolved, root: coreRoot, cacheDir: path.join(dirs.user, 'cache') })
                    : resolved.scope === 'global' && await globalModel({ relative: resolved.relative, globalDir: dirs.global, cacheDir: path.join(dirs.user, 'cache') }));
                if (!fetched)
                    throw e;
                return fetched;
            }), s = await stat(target);
            if (!s.isFile() || s.size > 64 * 1024 * 1024)
                throw Error('not a permitted file');
            res.setHeader('Content-Type', types[path.extname(target)] ?? 'text/plain; charset=utf-8');
            // The workbench's own modules may be kept by the browser and asked again by ETag. A page that opens a folder
            // started a code worker per world (about 175), and each loaded the 0.9 MB worker script whole under
            // no-store: their loads filled the page's six connections, and a read the person asked for waited up to 38 s.
            if (typeof resolved === 'string') {
                const tag = `W/"${s.size.toString(36)}-${Math.floor(s.mtimeMs).toString(36)}"`;
                res.setHeader('Cache-Control', 'no-cache');
                res.setHeader('ETag', tag);
                if (req.headers['if-none-match'] === tag) {
                    res.writeHead(304);
                    return res.end();
                }
            }
            const bytes = await readFile(target);
            res.setHeader('Content-Length', bytes.length);
            // A file of a folder (global, user, examples) carries its version, the ETag a write names (versions.mjs).
            if (typeof resolved !== 'string') {
                const etag = etagOf(versionOf(bytes));
                res.setHeader('ETag', etag);
                const cc = maybeImmutableCacheControl(req.url, etag);
                if (cc)
                    res.setHeader('Cache-Control', cc);
            }
            res.writeHead(200);
            res.end(req.method === 'HEAD' ? undefined : bytes);
        }
        catch (e) {
            // A file this install left out that the hosted site could not give (./fetched-assets.mjs) says why.
            if (e?.status === 502) {
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.writeHead(502);
                return res.end(e.message);
            }
            res.writeHead(404);
            res.end('not found');
        }
    };
    // A live session's page socket (./realtime.mjs), a 3D document session's (./backend.mjs), else a platform socket
    // through the account (./account.mjs). An upgraded socket leaves the server's connection list, so
    // closeAllConnections does not reach it: close cuts these.
    const upgraded = new Set();
    server.on('upgrade', (req, socket, head) => {
        upgraded.add(socket);
        socket.once('close', () => upgraded.delete(socket));
        if (!agents.realtime.upgrade(req, socket, head) && !backend.upgrade(req, socket, head) && !account.upgrade(req, socket, head))
            socket.destroy();
    });
    await screens.restore();
    // The workflow sessions a stop or a crash left open go on from their runs' records (docs/workflows.md § a session
    // after a restart): before the routes answer, so a pane that asks finds its run.
    await workflows.restore().catch(e => console.log(`[workflows] sessions not restored at start: ${e.message}`));
    // Before anyone can read: what a turn or a session a crash cut off changed of authority is not read as a person's.
    await agents.settleCrashed().catch(e => console.log(`[agents] crashed turns and sessions not settled at start: ${e.message}`));
    try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); }); }
    catch (e) { await screens.close(); throw e; }
    const bound = server.address(), url = `http://127.0.0.1:${bound.port}`;
    // Where agents find this launch's MCP endpoint (read by scripts/workbench/mcp.mjs); readable by this user only.
    const connection = path.join(dirs.user, 'mcp.json'), mine = JSON.stringify({ url: url + '/mcp', token: mcp.token, pid: process.pid }, null, 2);
    await writeFile(connection, mine, { mode: 0o600 });
    await chmod(connection, 0o600);
    await door.open();
    // Learn who the account key is (and, the first time, trust that account's signing key: account.mjs remember), so
    // the credentials the cloud signs for the account verify here from the start. A read; nothing waits on it. A host
    // with no account key asks the platform nothing, not even for its sign-in pages.
    if ((await account.credential())?.apiKey) {
        void account.status().then(() => account.refreshOwnKey()).catch(() => null);
        // Register this host's principals with the platform by hash (account.mjs registerPrincipals), so they cross the relay
        // as themselves. Nothing waits on it; a principal crossing registers first if this did not go through.
        void account.status().then(s => s.state === 'linked' ? account.registerOwnPrincipals() : null).catch(() => null);
    }
    if (await network.relayOn())
        void reach.start();
    // The runs a tick looks at: `runs/<run>/` directly under each drive this host offers and each folder it syncs.
    // The same tick watches the run folders of the threads homed here that mount tasks (a mount written while the thread
    // is idle, or while this host was stopped, wakes it); once when sync starts below, then each minute.
    const watchMounting = () => runFolders().then(folders => agents.watchMountingThreads(folders)).catch(e => console.log(`[task-loop] ${e.message}`));
    // The supervisor over the loops (docs/agent-clis.md § the supervisor a host runs): it revives, refills and reaps at
    // its own `agents.supervisor.everyMin`. It runs after the watch, so the loops a start of the host brings back exist.
    const supervise = () => watchMounting().then(() => agents.supervisor.due()).catch(e => console.log(`[supervisor] ${e.message}`));
    // The trace judge over each thread this host holds (docs/scripts.md § a run's trace judge): off unless
    // `agents.traceJudge.follow`; a verdict is a note to the agent that made the error.
    const traceJudge = createTraceJudgeFollower({ settings: localSettings, threads: () => agents.heldThreads(), accounts: async service => (await accountsHeld(secretsPath(dirs.user)))[service] ?? [], replica: hostId, host: agentOptions.hostName ?? os.hostname(), post: args => agents.post(args), log: line => console.log(line), ...traceJudgeOptions });
    // The agents' cost of the threads in this host's drives and synced folders, to the account (docs/agent-clis.md § a host's cost report).
    costReporter = createCostReporter({ agents, hostId, credential: () => account.credential(), folders: runFolders, fetch: agentOptions.fetch ?? globalThis.fetch, log: line => console.log(line) });
    const triggerTick = setInterval(() => {
        void runFolders().then(folders => threadTriggers.tick({ folders })).catch(e => console.log(`[triggers] ${e.message}`));
        void costReporter.due().catch(e => console.log(`[agents] the cost report: ${e.message}`));
        void scoutTimer.tick().catch(e => console.log(`[scouts] ${e.message}`));
        void supervise();
        void traceJudge.due().catch(e => console.log(`[judge] ${e.message}`));
    }, 60_000);
    triggerTick.unref?.();
    // The local platform (docs/local-platform.md): started by `commandagi platform start`, and with the host when the
    // user level says `platform.local`.
    // Its 3D kernel is this host's (the kernel door), placed by this computer's `kernels.3d.place`.
    const kernels = async () => ({ KERNEL_3D_URL: `${url}/kernels/3d`, KERNEL_3D_TOKEN: backend.kernelDoor.token, KERNEL_3D_PLACE: kernelPlaces('3d', (await userSettings()).get('kernels.3d.place')).join(',') });
    localPlatform = createLocalPlatform({ replica: platformReplica(hostId), root: repoRoot, userDir: dirs.user, globalDir: dirs.global, account, secretsFile: secretsPath(dirs.user), appOrigin: () => url, kernels, log: line => console.log(`[platform] ${line}`), ...localPlatformOptions });
    if ((await userSettings()).get('platform.local') === true)
        void localPlatform.start().catch(e => console.log(`[platform] the local platform did not start: ${e.message}`));
    if (dirs.user)
        configureVersionCache(dirs.user);
    // The folders of host.sync, each with its other copy, and with the local platform's Drive while it runs.
    syncRunner = createSyncRunner({ unrecorded: file => agentWrites.unrecorded(file, p => here.addressOf(p)), runWritten: agentWrites.runWritten, hostId, userDir: dirs.user, mounts, pairs: async () => (await userSettings()).get('host.sync') ?? [], refusedPairs: async () => (await userSettings()).problems.filter(x => x.key === 'host.sync' || x.key.startsWith('host.sync[')), cloud: () => account.credential(), localPlatform: () => localPlatform.door(), watches, onArrived: a => control.sawArrived(a), log: line => console.log(`[sync] ${line}`), ...syncOptions });
    // A thread that ended while this host was down (or by a path that did not revoke) leaves no grant behind.
    await agents.revokeEndedThreadGrants().catch(e => console.log(`[agents] thread grants not revoked at start: ${e.message}`));
    // Unstarted question wakes persisted before a crash or stop resume once the host's door and MCP endpoint are open.
    void agents.resumeQuestionTurns().catch(e => console.log(`[questions] pending turns not resumed at start: ${e.message}`));
    void supervise();
    const memory = watchMemory({ log: line => console.log(line), extra: () => { const a = Object.values(syncRunner.asked()); return a.length ? `sync rounds asked: ${a.reduce((x, y) => x + y, 0)} for ${a.length} pair(s)` : ''; } });
    const close = async () => {
        // First, before anything lets go of a unit: each physical channel held here gets its safing verb (noted, then sent).
        await control.safeAll().catch(e => console.log(`[control] safing at stop: ${e.message}`));
        clearInterval(triggerTick);
        memory.close();
        scoutTimer.close();
        stopRunRecords();
        await syncRunner.close();
        if (dirs.user) {
            closeDriveJournals(dirs.user);
            closeVersionCache(dirs.user);
        }
        await localPlatform.close();
        watches.closeAll();
        reach.close();
        await sources.close();
        windows.close();
        // A thread's live session ends (its last records, its units let go) while the control path still holds its run.
        await agents.closeAll();
        await workflows.close();
        await follow.closeAll();
        await deviceSessions.closeAll();
        await control.closeAll();
        await flushSeals();
        await devices.closeAll();
        await screens.close();
        backend.close();
        computer.close();
        await sealRecovery.stop();
        anchors.stop();
        // Stop listening and drop idle connections; a request a client still holds open (the page's, while the desktop
        // app quits) gets a moment to finish and is then cut: closing never waits on a client.
        const closed = new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
        server.closeIdleConnections();
        // A socket has no answer to finish: its page dials again. Held open, it held the close until its far end let go.
        for (const socket of upgraded)
            socket.destroy();
        const cut = setTimeout(() => server.closeAllConnections(), 2000);
        await closed.finally(() => clearTimeout(cut));
        await door.close();
        if (await readFile(connection, 'utf8').catch(() => '') === mine)
            await unlink(connection).catch(() => { });
    };
    return { server, url, door, mcp: { url: url + '/mcp', token: mcp.token }, kernelDoor: { url: `${url}/kernels/3d`, token: backend.kernelDoor.token }, agents, home: threadHome, triggers: threadTriggers, vpn, control, devices, workflows, testplans, rollouts, integrity, anchors, network, relay: reach, account, computer, screens, localPlatform, sync: syncRunner, dirs, info: hostInfo, close };
}
/**
 * /agents (docs/agent-clis.md): GET the agent CLIs on this computer (installed, signed in, plan, limits, mode); POST
 * /agents/threads { of?, reality?, agent, title?, folder? } starts a thread with one ('auto' routes each turn) → { run,
 * address, grants }; POST /agents/turn { run: <run address>, text, agent? } runs one turn and streams its events as JSON
 * lines; POST /agents/stop|close { run }; POST /agents/terminal { agent, run?, folder? } → the command that starts that CLI in a
 * terminal, as its principal; POST /agents/terminal/end { terminal } is the launcher's report that the CLI exited, and
 * the session is judged (docs/agent-clis.md § an agent's process cannot change authority). `of` is the file the thread is of: an address, or a path relative to the call's folder;
 * `reality: physical` (a physical world only) grants its agent the world's units. POST /agents/realtime { run, media,
 * budget?, reply? } opens a live session of a thread whose agent is a realtime model → { session, socket, plan } (the
 * page's socket: an upgrade of `socket`); POST /agents/realtime/stop { session } ends it (docs/realtime-agents.md).
 * A thread's agent members (docs/agent-clis.md § a thread's agent members): POST /agents/threads takes `members` (agent
 * ids) and `mount` (a folder, a task file or a query); POST /agents/join { run, member, role? } and /agents/leave { run, member } add an agent
 * member to a thread or take one out (members.jsonl); GET /agents/tasks?run=<run address> → what its members are
 * doing (each member's state, sign-in and task, the tasks); GET /agents/cost?run=<run address> | ?agent=<id>&days=<n>
 * → each CLI agent's plan or price, spend, work and window use (one thread, or the threads of the call's folder;
 * docs/agents.md § an agent's cost and work); POST /agents/cost/report sends the account this host's summary per agent
 * per day now (./agent-cost-report.mjs, docs/agent-clis.md § a host's cost report); POST /agents/stop also stops the members' turns and lets
 * their claims go. POST /agents/say { run, task? | member?, text, now? } posts in the thread to whoever holds the task,
 * or to the member: its next turn starts with the post; `now` interrupts its running turn (§ posts to a member). A thread's mounts (its run folder's mounts.tsx): GET /agents/mounts?run=<run address> → { mounts,
 * path, view, loop }; POST /agents/mount { run, task? | folder? | project?, assignee?, labels?, status?, label? } and POST
 * /agents/unmount { run, label } write the file, and an idle thread with work it can take starts.
 * The supervisor the host runs over those loops (docs/agent-clis.md § the supervisor a host runs): GET /agents/supervisor
 * → its settings and last round; POST /agents/supervisor { run? } runs one round now (revive a loop, refill an empty
 * queue, reap an orphan loop) → what it did.
 */
async function handleAgents(req, res, pathname, { agents, questions, costReporter = null, by, agentCaller = false, send, here }) {
    const body = async () => JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8') || '{}');
    const fail = e => send(e.status ?? 422, { error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.needs ? { needs: e.needs } : {}), ...(e.topUp ? { topUp: e.topUp } : {}) }, 'application/json');
    try {
        if (pathname === '/agents' && req.method === 'GET')
            return send(200, await agents.list({ fresh: new URL(req.url, 'http://x').searchParams.get('fresh') === '1' }), 'application/json');
        if (pathname === '/agents/usage' && req.method === 'GET')
            return send(200, await agents.usage(), 'application/json');
        if (pathname === '/agents/cost' && req.method === 'GET') {
            const q = new URL(req.url, 'http://x').searchParams;
            return send(200, await agents.cost({ run: q.get('run') || null, agent: q.get('agent') || null, days: q.has('days') ? Number(q.get('days')) : 30 }), 'application/json');
        }
        if (pathname === '/agents/routing' && req.method === 'GET')
            return send(200, await agents.routing.describe(), 'application/json');
        if (pathname === '/agents/tasks' && req.method === 'GET')
            return send(200, await agents.tasks.status({ run: new URL(req.url, 'http://x').searchParams.get('run') || '' }), 'application/json');
        if (pathname === '/agents/mounts' && req.method === 'GET')
            return send(200, await agents.mounts({ run: new URL(req.url, 'http://x').searchParams.get('run') || '' }), 'application/json');
        if (pathname === '/agents/supervisor' && req.method === 'GET')
            return send(200, await agents.supervisor.state(), 'application/json');
        if (req.method !== 'POST')
            return send(405, 'POST only');
        // The cost report to the account, now (docs/agent-clis.md § a host's cost report): it sends as the host's account key.
        if (pathname === '/agents/cost/report')
            return send(200, costReporter ? await costReporter.push() : { sent: false, why: 'the host is still starting' }, 'application/json');
        const b = await body();
        // An agent's process holding the host token rates as itself, never as the owner or a person.
        if (agentCaller && pathname === '/agents/rate' && ['owner', 'person'].includes(b.source ?? 'owner'))
            return send(403, { error: `a rating with source ${b.source ?? 'owner'} is the person's act, and this call comes from the process of ${by}`, principal: by }, 'application/json');
        // A call about a folder: the one the request names (the page's header, or `folder` from `commandagi agents`).
        if (b.folder !== undefined)
            return here.run(here.resolve(String(b.folder)), () => answerAgents(req, res, pathname, { agents, questions, by, send, b, fail }));
        return answerAgents(req, res, pathname, { agents, questions, by, send, b, fail });
    }
    catch (e) {
        return fail(e);
    }
}
async function answerAgents(req, res, pathname, { agents, questions, by, send, b, fail }) {
    try {
        // A question of a thread was answered (the page wrote the answer through the drive): its asking agent's turn.
        if (pathname === '/agents/answered') {
            const q = await questions.get(b.run, b.id);
            return send(200, { state: q.state, woke: q.state === 'answered' ? await agents.questionAnswered({ address: q.run, question: q }) : null }, 'application/json');
        }
        // A new agent: its file in the folder and, signed in, its fork in the account, as one act of the caller.
        if (pathname === '/agents/new')
            return send(200, await agents.newAgent({ parent: b.parent, name: b.name, instructions: b.instructions, model: b.model, by }), 'application/json');
        if (pathname === '/agents/threads')
            return send(200, await agents.start({ of: b.of, reality: b.reality, cli: b.agent ?? 'auto', title: b.title, sandbox: b.sandbox, members: b.members, mount: b.mount, by }), 'application/json');
        if (pathname === '/agents/stop')
            return send(200, await agents.stop({ run: b.run, by }), 'application/json');
        // A post to a member or to whoever holds a task (docs/agent-clis.md § posts to a member), as the caller.
        if (pathname === '/agents/say')
            return send(200, await agents.post({ run: b.run, task: b.task ?? null, member: b.member ?? null, members: b.members === true, text: b.text, now: b.now === true, by }), 'application/json');
        // A workflow step in a thread from another process (docs/workflows.md § what is built), always as the caller.
        const step = /^\/agents\/step\/(open|post|reply|hand|outcome)$/.exec(pathname);
        if (step) {
            const answer = await agents.stepDoor[step[1]]({ ...b, by });
            return send(200, step[1] === 'reply' ? { reply: answer } : answer, 'application/json');
        }
        if (pathname === '/agents/join' || pathname === '/agents/leave')
            return send(200, await (pathname === '/agents/join' ? agents.join({ run: b.run, member: b.member, role: b.role ?? 'participant', by }) : agents.leave({ run: b.run, member: b.member, by })), 'application/json');
        if (pathname === '/agents/supervise')
            return send(200, await agents.supervise({ run: b.run, member: b.member, supervisor: b.supervisor, by }), 'application/json');
        if (pathname === '/agents/supervisor')
            return send(200, await agents.supervisor.round({ run: b.run ?? null }), 'application/json');
        if (pathname === '/agents/close')
            return send(200, await agents.close({ run: b.run, by }), 'application/json');
        if (pathname === '/agents/rate')
            return send(200, await agents.routing.rate({ run: b.run, task: b.task, source: b.source, reaction: b.reaction, score: b.score, precision: b.precision, confidence: b.confidence, importance: b.importance, note: b.note, by }), 'application/json');
        if (pathname === '/agents/ratings/sync')
            return send(200, await agents.routing.syncRatings({ run: b.run }), 'application/json');
        if (pathname === '/agents/routing/rebuild')
            return send(200, await agents.routing.rebuild(), 'application/json');
        if (pathname === '/agents/mount')
            return send(200, await agents.mount({ run: b.run, task: b.task, folder: b.folder, project: b.project, assignee: b.assignee, labels: b.labels, status: b.status, label: b.label, by }), 'application/json');
        if (pathname === '/agents/unmount')
            return send(200, await agents.unmount({ run: b.run, label: b.label, by }), 'application/json');
        // A model call of a scene's agent (docs/agent-clis.md § an agent in a scene), on the person's own account.
        if (pathname === '/agents/model')
            return send(200, await agents.model({ model: b.model ?? null, messages: b.messages, tools: b.tools, maxTokens: b.maxTokens, by }), 'application/json');
        if (pathname === '/agents/terminal')
            return send(200, await agents.terminal({ agent: b.agent, launch: b.launch === true, run: b.run ?? null, launcher: b.launcher ?? null, by }), 'application/json');
        if (pathname === '/agents/terminal/end')
            return send(200, await agents.terminalEnded({ terminal: b.terminal }), 'application/json');
        if (pathname === '/agents/realtime')
            return send(200, await agents.realtime.open({ run: b.run, media: b.media, budget: b.budget, reply: b.reply, by }), 'application/json');
        if (pathname === '/agents/realtime/units')
            return send(200, { units: await agents.realtime.units({ run: b.run }) }, 'application/json');
        if (pathname === '/agents/realtime/stop')
            return send(200, await agents.realtime.stop({ session: b.session, by }), 'application/json');
        if (pathname === '/agents/turn') {
            // Streamed: one JSON event a line as the CLI says it; a refusal before the turn starts is a plain error.
            let started = false;
            const line = e => { if (!started) { started = true; res.setHeader('Content-Type', 'application/x-ndjson'); res.writeHead(200); } res.write(JSON.stringify(e) + '\n'); };
            try {
                await agents.turn({ run: b.run, text: b.text, cli: b.agent ?? null, by, onEvent: line });
                return void res.end();
            }
            catch (e) {
                if (!started)
                    return fail(e);
                line({ type: 'error', message: e.message, ...(e.topUp ? { topUp: e.topUp } : {}) });
                return void res.end();
            }
        }
        return send(404, 'no such agents route');
    }
    catch (e) {
        return fail(e);
    }
}
/**
 * /vpn (docs/vpn.md): GET the VPN's state here (settings, this node, its netmap, the exits, thread support); POST
 * /vpn/exit { choice: off | auto | <exit> }; POST /vpn/up and /vpn/down (host-wide mode); POST /vpn/offer-exit { name? }.
 * Each is the person's act at this computer: the page as its person, or the CLI with the host token.
 */
async function handleVpn(req, res, pathname, { vpn, send }) {
    const ok = v => send(200, v, 'application/json');
    try {
        if (pathname === '/vpn' && req.method === 'GET')
            return ok(await vpn.status());
        if (req.method !== 'POST')
            return send(405, 'POST only');
        const b = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
        if (pathname === '/vpn/exit')
            return ok(await vpn.setExit(b.choice));
        if (pathname === '/vpn/up')
            return ok(await vpn.up());
        if (pathname === '/vpn/down')
            return ok(await vpn.down());
        if (pathname === '/vpn/offer-exit')
            return ok(await vpn.offerExit({ ...(b.name ? { name: String(b.name) } : {}) }));
        return send(404, 'no such vpn route');
    }
    catch (e) {
        return send(e.status ?? 422, { error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.topUp ? { topUp: e.topUp } : {}) }, 'application/json');
    }
}
const CONTROL_ROUTES = { '/state': 'GET', '/apply': 'POST', '/stop': 'POST', '/shutdown': 'POST', '/local-platform': 'POST', '/sync': 'POST', '/screens': 'POST' };
/** The machine-host control API (./service.mjs). Returns true when it handled the request. */
async function handleHostControl(req, res, control) {
    const pathname = (req.url ?? '').split('?')[0];
    if (!(pathname in CONTROL_ROUTES))
        return false;
    const send = (code, body) => { res.setHeader('Content-Type', 'application/json'); res.writeHead(code); res.end(JSON.stringify(body)); };
    if (req.headers.origin)
        return send(403, { error: 'browser requests are refused' }), true;
    if (req.headers.authorization !== `Bearer ${control.token}`)
        return send(401, { error: 'unauthorized' }), true;
    if (req.method !== CONTROL_ROUTES[pathname])
        return send(405, { error: `${CONTROL_ROUTES[pathname]} only` }), true;
    try {
        if (pathname === '/screens') {
            const { op, ...args } = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}');
            if (!['add', 'list', 'remove'].includes(op)) return send(400, { error: 'op is add, list or remove' }), true;
            return send(200, await control.screens(op, args)), true;
        }
        if (pathname === '/apply')
            await control.apply(JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}'));
        if (pathname === '/stop')
            await control.stop();
        if (pathname === '/local-platform') {
            const { op } = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}');
            if (op !== 'start' && op !== 'stop')
                return send(400, { error: 'op is start or stop' }), true;
            return send(200, await control.localPlatform(op)), true;
        }
        // `commandagi sync status|now|emptied <folder>|cancel <folder>` (./sync-runner.mjs).
        if (pathname === '/sync') {
            const { op, folder } = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
            if (!['status', 'now', 'emptied', 'cancel'].includes(op))
                return send(400, { error: 'op is status, now, emptied or cancel' }), true;
            if ((op === 'emptied' || op === 'cancel') && typeof folder !== 'string')
                return send(400, { error: `${op} names the folder (its local:// address)` }), true;
            return send(200, await control.sync(op, folder ?? null)), true;
        }
        send(200, await control.state());
        if (pathname === '/shutdown')
            setImmediate(control.shutdown);
    }
    catch (e) {
        send(e.status ?? 500, { error: e.message });
    }
    return true;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const port = Number(process.env.PORT ?? 4173);
    if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw Error('invalid PORT');
    const s = await startServer({ port });
    console.log(`commandagi: ${s.url}`);
    for (const sig of ['SIGINT', 'SIGTERM'])
        process.on(sig, () => void s.close().then(() => process.exit(0)));
}
