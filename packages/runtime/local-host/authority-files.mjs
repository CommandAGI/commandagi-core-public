/**
 * THE FILES AN AGENT'S OWN PROCESS DOES NOT WRITE (docs/agent-clis.md § an agent's process cannot change authority).
 *
 * The world/definition rule (domain/world/world-authority.js) judges a write at the host's tools. An agent's CLI in edit
 * mode also writes with its own file tools and its shell, past every tool. So before the CLI starts, the host finds the
 * authority files it could reach and the confinement (./agent-sandbox.mjs) holds them read-only for the whole turn:
 *
 *   the physical worlds      along the working folder's search path, each one a grant of this host names, and each
 *                            one under the working folder (authorityWorlds: the worlds mcp.mjs judges a definition by)
 *   what they name           each unit's definition, release and calibration file that is on this host
 *   what those import        each file a physical world or a definition it names imports, at any depth (importsOf,
 *                            the resolver the host's tools judge an import by)
 *   settings                 each level's `.commandagi/` folder from the drive's root down to the working folder,
 *                            whether it holds a settings.json or not, and every `.commandagi/` under the folder
 *   runs                   every `runs/` folder that holds a run (a folder with a run.json, members or streams),
 *                            under the working folder and beside each of those worlds: a run's record and a new run
 *                            come from the host's API, which records the principal. One bind for all the runs in it
 *                            (a bind per run meets the walk's limits). A `runs/` that holds no run yet is sync's to
 *                            refuse (./agent-writes.mjs `unrecorded`)
 *   action files             a market file and an outreach thread's run (action-files.js)
 *   git                      each repository's hooks folder and config: the one the working folder is in, and each
 *                            under it (git runs them as the person; docs/agent-clis.md § what an agent writes does not
 *                            run as the person)
 *
 * A file that is its folder's document (a world, a definition, a level's settings) is held with its folder: no file is
 * added beside it (a `world.py` next to a `world.tsx`), and a rename the host makes there is seen at once. Any other (a
 * calibration, a market file) is held alone. The confinement also keeps every folder above a held one from being renamed, so the path the host
 * reads keeps naming the file it held.
 *
 * Every world under the working folder is read, and its evaluated kind decides: a word in its code does not (`kind` may
 * be computed in any way). An authority path with no file yet is held too: a settings level and a named definition by their folder
 * (the confinement makes it, empty), a named calibration or release by its folder when that folder is not there, else
 * by its path (macOS's profile holds a path with no file; Linux's binds cannot, see `authority`).
 *
 * A file that becomes authority during a turn (a world the agent writes where there was none, a settings level under
 * the folder) is held from the next turn. What it holds then is judged at the turn's end (./agent-writes.mjs): each
 * authority file whose bytes changed with no write of the host's is recorded and not read.
 *
 *   createAuthorityFiles({ files, here, grantsFile, home }) → { worldAddresses, authorityWorlds, held }
 *     home: the person's home, whose git config can name a hooks folder each repository has
 *   worldAddresses(folders) → [address]: every world along each folder's search path and each world a grant names
 *   authorityWorlds(folders) → [world]: those of them that read
 *   held(dir) → { dirs, files, count, truncated, authority }: absolute real paths; `dir` the agent's working folder (or
 *     null). `authority`: every authority file the turn could change, there or not (a world, what it names and
 *     imports, each level's settings.json and routing), not a run's record.
 */
import { readdir, readFile, stat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gitConfig, globalGitConfigs } from './agent-sandbox.mjs';
import { authorityAddresses, importsOf } from '../../domain/world/world-authority.js';
import { parseAddress } from '../../domain/world/addresses.js';
import { isActionFile } from '../../domain/world/action-files.js';
import { realWorld } from '../../domain/world/catalogs.js';
import { CODE_DOCUMENTS } from './catalog.mjs';
import { readGrants } from './grants.mjs';
import { codeImports } from './ontology.mjs';

/** Folders a walk does not enter: what tools rebuild, and hidden folders (a level's `.commandagi` is looked into). */
const SKIP = new Set(['node_modules', '.git']);
/** How many folders one walk reads at most: a working folder this large is held in part, and says so. */
const MAX_DIRS = 100_000;
/** A folder's own document: held with its folder. */
const OWN_DOCUMENT = name => CODE_DOCUMENTS.world.test(name) || CODE_DOCUMENTS.device.test(name);

/** What the host reads from a level folder: its settings and its agents' routing. */
const LEVEL_FILES = ['settings.json', path.join('agents', 'routing', 'routing.tsx')];

const realOf = async p => { try { return await realpath(p); } catch { return null; } };
/** The real path of `p`, which may not be there yet: its nearest existing folder's real path, and the rest. */
async function realOrUnborn(p) {
    const rest = [];
    for (let d = path.resolve(p); ; d = path.dirname(d)) {
        const r = await realOf(d);
        if (r) return path.join(r, ...rest);
        if (d === path.dirname(d)) return null;
        rest.unshift(path.basename(d));
    }
}

/**
 * What git runs as the person from the repository at `dotGit` (a `.git` folder, or a linked worktree's `.git` file):
 * its hooks folder and its config (an alias, `core.fsmonitor`, `core.hooksPath`), in the common folder a worktree
 * shares, and a worktree's own config, each file they include (./agent-sandbox.mjs `gitConfig`), and the folder
 * `core.hooksPath` names there or in git's global config (`global`, its `gitConfig`): a relative one is the work tree's
 * (the folder that holds `.git`). A hooks folder is named even when it does not exist (the confinement makes it).
 */
async function gitHolds(dotGit, out, { home, global }) {
    let gitDir = dotGit;
    if ((await stat(dotGit).catch(() => null))?.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8').catch(() => ''));
        if (!m) return;
        gitDir = path.resolve(path.dirname(dotGit), m[1].trim());
    }
    gitDir = await realOf(gitDir);
    if (!gitDir) return;
    const common = (await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => '')).trim();
    const commonDir = common ? (await realOf(path.resolve(gitDir, common))) ?? gitDir : gitDir;
    out.dirs.add(path.join(commonDir, 'hooks'));
    const own = [];
    for (const f of [path.join(commonDir, 'config'), path.join(gitDir, 'config.worktree')])
        if ((await stat(f).catch(() => null))?.isFile()) own.push(f);
    const local = gitConfig(own, home);
    for (const f of local.files) out.files.add(f);
    // git runs the hooks of the folder `core.hooksPath` names as it runs .git/hooks; this repository's value or the
    // global one, whichever git takes: both are held.
    const relative = [...local.relative, ...global.relative].map(r => path.resolve(path.dirname(dotGit), r));
    for (const dir of [...local.hooks, ...relative]) out.dirs.add((await realOf(dir)) ?? dir);
}

/**
 * Whether the folder `runs` holds a run. Another program's `runs/` (a training log's) stays that program's: a folder of
 * that name is held only when it holds a run's own file.
 */
async function holdsRun(runs) {
    for (const e of await readdir(runs, { withFileTypes: true }).catch(() => []))
        if (e.isDirectory())
            for (const n of ['run.json', 'members.jsonl', 'streams'])
                if (await stat(path.join(runs, e.name, n)).catch(() => null)) return true;
    return false;
}

export function createAuthorityFiles({ files, here, grantsFile, home = os.homedir() }) {
    /** path → { key, world }: a world under a working folder is read again only when it changed. */
    const readWorlds = new Map();

    async function worldAddresses(folders) {
        const out = new Set();
        for (const f of new Set(folders.filter(Boolean)))
            for (const a of await files.along(f, 'worlds')) out.add(a);
        for (const g of await readGrants(grantsFile))
            if (typeof g.world === 'string' && g.world) out.add(g.world);
        return [...out];
    }
    const authorityWorlds = async folders => (await Promise.all((await worldAddresses(folders)).map(a => files.world(a).catch(() => null)))).filter(Boolean);

    /** The world at the real path `p`, read through the catalog; null when it does not read. */
    async function worldAt(p) {
        const s = await stat(p).catch(() => null);
        const addr = s && here.addressOf(p);
        if (!addr) return null;
        const key = `${s.ino}:${s.size}:${s.mtimeMs}`, kept = readWorlds.get(p);
        if (kept?.key === key) return kept.world;
        const world = await files.world(addr).catch(() => null);
        readWorlds.set(p, { key, world });
        return world;
    }

    /** A level folder `p`, there or not: held whole, its files authority. Never the user level (the confinement hides it). */
    function level(p, out) {
        if (p === out.user) return;
        out.dirs.add(p);
        for (const f of LEVEL_FILES) out.authority.add(path.join(p, f));
    }

    /** Walks `root`: what it holds goes to `out`; the worlds found to `worlds`. */
    async function walk(root, out, worlds, budget) {
        const queue = [root];
        while (queue.length) {
            if (budget.dirs-- <= 0) { budget.truncated = true; return; }
            const dir = queue.shift();
            const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
            for (const e of entries) {
                // Relative to the folder above the walk's root, so a working folder that is a `runs/` still sees `runs/<id>/`.
                const p = path.join(dir, e.name), rel = path.relative(path.dirname(root), p).split(path.sep).join('/');
                if (e.name === '.git') { await gitHolds(p, out, out.git); continue; }
                if (e.isDirectory()) {
                    if (e.name === '.commandagi') level(p, out);
                    else if (e.name === 'runs' && await holdsRun(p)) out.dirs.add(p);
                    else if (!SKIP.has(e.name) && !e.name.startsWith('.')) queue.push(p);
                    continue;
                }
                if (!e.isFile()) continue;
                if (OWN_DOCUMENT(e.name) && CODE_DOCUMENTS.world.test(e.name)) { const w = await worldAt(p); if (w) worlds.push(w); }
                else if (isActionFile(rel)) out.files.add(p);
            }
        }
    }

    async function held(dir) {
        let user = null;
        try { user = await realOf(here.pathOf(here.mounts.userAddress)); } catch { }
        const out = { dirs: new Set(), files: new Set(), authority: new Set(), user, git: { home, global: gitConfig(globalGitConfigs(home), home) } }, budget = { dirs: MAX_DIRS, truncated: false };
        const cwd = dir ? await realOf(dir) : null;
        const found = [];
        if (cwd) {
            // Each level of the working folder's search path on this computer, from its drive's root down to it, there
            // or not: the host reads a settings.json the agent would add to one as the person's. Above the drive's
            // root, and above the user level for a folder inside it, only a level that is there.
            const at = here.addressOf(cwd);
            let root = null;
            try { root = at ? await realOf(here.pathOf(parseAddress(at).drive)) : null; } catch { }
            for (let d = cwd; ; d = path.dirname(d)) {
                const lvl = path.join(d, '.commandagi');
                const along = root && (d === root || d.startsWith(root + path.sep)) && (d === cwd || !user || !(d === user || d.startsWith(user + path.sep)));
                if (along || (d !== cwd && await stat(path.join(lvl, 'settings.json')).catch(() => null))) level(lvl, out);
                if (d === path.dirname(d)) break;
            }
            // The repository the working folder is in (the walk finds those under it).
            for (let d = path.dirname(cwd); d !== path.dirname(d); d = path.dirname(d))
                if (await stat(path.join(d, '.git')).catch(() => null)) { await gitHolds(path.join(d, '.git'), out, out.git); break; }
            await walk(cwd, out, found, budget);
        }
        const along = cwd ? here.addressOf(cwd) : null;
        const worlds = [...found, ...await authorityWorlds([along])].filter(w => realWorld(w));        // Only the files this host writes: a shipped definition (`cloud://home/user-commandagi/global`) or an example changes with a release.
        const ours = a => { try { return here.writable(a); } catch { return false; } };
        const named = authorityAddresses(worlds).filter(ours);
        // What a physical world or a definition it names imports is authority as they are.
        const loader = await codeImports();
        const importers = [...new Set([...worlds.map(w => w.address), ...worlds.flatMap(w => (w.units ?? []).map(u => u.deviceAddress))])].filter(ours);
        const imported = [];
        for (const importer of importers) {
            const text = await files.importText(importer, importer);
            if (text !== null) imported.push(...await importsOf(loader, importer, text, to => files.importText(importer, to)));
        }
        const inHeld = p => [...out.dirs].some(d => p.startsWith(d + path.sep));
        for (const a of [...named, ...new Set(imported)].filter(ours)) {
            let p;
            try { p = await realOrUnborn(here.pathOf(a)); } catch { p = null; }
            if (!p) continue;
            out.authority.add(p);
            // A path with no file yet is held as one that is: a definition by its folder (made, empty, when not there),
            // a calibration or release by its folder when that is not there either, else by its path (see `authority`).
            // A Python name with no file (the standard library's `math/__init__.py`) is held by the folder it would be
            // in: a held folder that is not there is made, and this one must not be.
            if (OWN_DOCUMENT(path.basename(p))) out.dirs.add(path.dirname(p));
            else if (inHeld(p)) continue;
            else if (!(await stat(path.dirname(p)).catch(() => null))) out.dirs.add(path.dirname(p));
            else out.files.add(p);
        }
        // The runs beside each physical world (its folder's runs/), wherever the world is.
        for (const w of worlds) {
            let p;
            try { p = await realOf(path.join(path.dirname(here.pathOf(w.address)), 'runs')); } catch { p = null; }
            if (p && !(cwd && (p === cwd || p.startsWith(cwd + path.sep))) && await holdsRun(p)) out.dirs.add(p);
        }
        const dirs = [...out.dirs].sort(), heldFiles = [...out.files].sort();
        return { dirs, files: heldFiles, count: dirs.length + heldFiles.length, truncated: budget.truncated, authority: [...out.authority].sort() };
    }

    return { worldAddresses, authorityWorlds, held };
}
