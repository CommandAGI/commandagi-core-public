/**
 * CHANGE PROPOSALS (docs/suggestions.md § change proposals): an engineering change that an agent proposes and a person
 * approves. The proposal is a task (`proposals/<title>.task.tsx`, status `proposed`) with one `<change file base
 * proposed>` per file it edits, and the edited copies in `proposals/<title>/`, each at the file's own path from the
 * proposals' folder. The files themselves are not touched until a person approves at the page.
 *
 *   proposeChange(who, { title, readme?, changes: [{ file, text }] })   the agent's side (MCP `propose_change`): every
 *       file it writes (the task, its readme, each copy) is covered by its files grants and recorded first, like
 *       `propose` (./propose.mjs). It answers what each change does (the semantic diff) as the review will show it.
 *   reviewChanges({ root, task, kernel })   the review's half on this host (`GET /fs/change-review`): for each change,
 *       the file now against the folder as approval would leave it (the copy over the file, the other copies over
 *       theirs, every other file as it is): the semantic diff, the checks before and after (their verdicts), the bill
 *       of materials' cost and the mass; and whether the file is still the version the edit was made from.
 *
 * Approval writes the copies at the page (react/apps/proposal-review.jsx): the person's own act, a compare-and-set on
 * each file's base. Pure policy is in packages/domain/world/proposals.js (`changesOf`, `changePlan`).
 */
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readGrants, authorizeWrite } from './grants.mjs';
import { ontologyText, readOntology } from './ontology.mjs';
import { openVersion, diffVersions, checkVersion, DOCUMENT } from './design-diff.mjs';
import { checkSystemsFile } from './systems.mjs';
import { loadDocumentTools } from './threed-cli.mjs';
import { folderReader } from './code.mjs';
import { verdictsOf } from '../../domain/world/releases.js';
import { changesOf, changeTotals, PROPOSED } from '../../domain/world/proposals.js';
import { folderOf, nameOf, refFrom, isAddress, parseAddress } from '../../domain/world/addresses.js';

const refuse = (message, status = 422) => Object.assign(Error(message), { status });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const DESIGN = /\.(?:3d|sch|pcb)\.(?:[jt]sx|py|rs)$/i;
const fileName = title => String(title).replace(/[/\\]/g, '-').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(0, 120).trim();
const slug = title => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'change';

/** The folder that holds every one of these addresses (a drive's path prefix), as an address. */
function commonFolder(addresses) {
    const parsed = addresses.map(a => parseAddress(a));
    if (new Set(parsed.map(p => p.drive)).size !== 1)
        throw refuse('a change proposal changes files of one drive');
    const parts = parsed.map(p => p.path.split('/').slice(0, -1));
    const common = [];
    for (let i = 0; parts.every(p => i < p.length && p[i] === parts[0][i]); i++)
        common.push(parts[0][i]);
    return `${parsed[0].drive}${common.length ? `/${common.join('/')}` : ''}`;
}

/**
 * The agent's side. `here`, `files`, `recordWrite`, `writeTarget`, `writeExpectedFile` are the host's (./write.mjs, from ./mcp.mjs);
 * `kernel` its placed 3D kernel (for the diff it answers).
 */
export function createChangeProposals({ here, files, grantsFile, recordWrite, writeTarget, writeExpectedFile, kernel, now = () => Date.now() }) {
    async function proposeChange(who, args = {}) {
        const { title, readme, changes } = args;
        if (typeof title !== 'string' || !fileName(title))
            throw refuse('title names the proposal (its file is <title>.task.tsx)', 400);
        if (!Array.isArray(changes) || !changes.length || !changes.every(c => c && typeof c.file === 'string' && typeof c.text === 'string'))
            throw refuse('changes lists the files it changes: [{ file (an address, or a path relative to the folder), text (the file as the change leaves it) }]', 400);
        if (readme !== undefined && typeof readme !== 'string')
            throw refuse('readme is the proposal\'s text (Markdown): what it changes and why', 400);
        const targets = changes.map(c => ({ ...c, address: files.addressFor(c.file, here.folder()) }));
        if (new Set(targets.map(t => t.address)).size !== targets.length)
            throw refuse('each file is changed once');
        // Each file must exist now: its content id is the version the change is made from.
        for (const t of targets) {
            const bytes = await readFile(here.pathOf(t.address)).catch(() => null);
            if (!bytes)
                throw refuse(`${t.address} does not exist: a change proposal edits files that are there`, 404);
            t.base = sha256(bytes);
            if (sha256(Buffer.from(t.text)) === t.base)
                throw refuse(`${t.address}: the text is the file as it is; nothing would change`);
        }
        // The proposals' folder: the call's folder when it holds every file, else the folder that holds them all.
        const call = here.folder(), holds = commonFolder(targets.map(t => t.address));
        const home = call && (holds === call || holds.startsWith(`${call}/`)) ? call : holds;
        if (!here.writable(home))
            throw refuse(`this host cannot write in ${home}`, 409);
        const proposals = `${home}/proposals`;
        const taken = new Set(await readdir(here.pathOf(proposals)).catch(() => []));
        let stem = fileName(title);
        for (let i = 2; ['.task.tsx', '.md', ''].some(x => taken.has(`${stem}${x}`)); i++)
            stem = `${fileName(title)} ${i}`;
        const task = `${proposals}/${stem}.task.tsx`, text = `${proposals}/${stem}.md`;
        const copies = targets.map(t => ({ ...t, copy: `${proposals}/${stem}/${t.address.slice(home.length + 1)}` }));
        // Every file written is covered by a files grant, all checked before a byte is written, and recorded first.
        const all = await readGrants(grantsFile);
        const by = target => authorizeWrite(all, { principal: who.principal, account: who.account, target });
        const grants = [...new Set([by(task), ...(readme ? [by(text)] : []), ...copies.map(c => by(c.copy))].map(g => g.id))];
        const at = {};
        for (const p of [task, ...(readme ? [text] : []), ...copies.map(c => c.copy)])
            at[p] = await writeTarget(here, p);
        await recordWrite(who, { grants, action: 'propose_change', path: task, changes: copies.map(c => ({ file: c.address, base: c.base, copy: c.copy })) });
        for (const c of copies)
            await writeExpectedFile(at[c.copy], c.copy, null, Buffer.from(c.text));
        if (readme)
            await writeExpectedFile(at[text], text, null, Buffer.from(readme.endsWith('\n') ? readme : `${readme}\n`));
        const doc = {
            id: `${slug(stem)}-${createHash('sha256').update(task).digest('hex').slice(0, 6)}`,
            title: String(title).trim(),
            status: PROPOSED,
            assignees: [who.principal],
            createdBy: 'agent',
            ...(readme ? { readme: `${stem}.md` } : {}),
            createdAt: now(),
            updatedAt: now(),
            changes: copies.map(c => ({ file: refFrom(task, c.address), base: c.base, proposed: refFrom(task, c.copy) })),
        };
        const version = await writeExpectedFile(at[task], task, null, Buffer.from(await ontologyText(task, doc, '')));
        // What each change does and its checks before and after, as the review will show them (the agent reads them;
        // nothing is stored: the review computes them again from the files).
        const l = here.locate(task);
        const review = await reviewChanges({ root: l.root, task: path.relative(l.root, l.abs).split(path.sep).join('/'), address: task, kernel })
            .then(r => r.changes.map(c => ({ file: c.file, lines: c.lines, checks: c.checks })), e => [{ error: e.message }]);
        return {
            proposal: task, version, ...(readme ? { readme: text } : {}), copies: copies.map(c => c.copy), review,
            note: 'the proposal changes nothing yet; a person reviews what it does and its checks before and after at the page (the tasks app), and approval writes each copy over its file while the file is still the version it was made from',
        };
    }
    return { proposeChange };
}

/**
 * A change proposal written by this computer's own command line in a folder of its person (`commandagi validate
 * --revise`: the gains a step-response study's search found, for the unit's calibration). The same files as
 * `proposeChange` writes: `proposals/<title>.task.tsx` (status proposed, one `<change file base proposed>` per file),
 * its readme, and each edited copy at the file's path under `proposals/<title>/`. `changes[].file` is a path in `dir`.
 * Nothing it changes is touched: approval at the page writes the copies. → { proposal, readme?, copies }.
 */
export async function proposeInFolder({ dir, principal, title, readme, changes, now = () => Date.now() }) {
    if (!fileName(title))
        throw refuse('title names the proposal (its file is <title>.task.tsx)', 400);
    const targets = [];
    for (const c of changes) {
        const rel = path.posix.normalize(c.file);
        if (rel.startsWith('../') || path.posix.isAbsolute(rel))
            throw refuse(`${c.file} is not in the folder: a proposal here changes the folder's own files`);
        const bytes = await readFile(path.join(dir, rel)).catch(() => null);
        if (!bytes)
            throw refuse(`${rel} does not exist: a change proposal edits files that are there`, 404);
        if (sha256(Buffer.from(c.text)) === sha256(bytes))
            throw refuse(`${rel}: the text is the file as it is; nothing would change`);
        targets.push({ rel, text: c.text, base: sha256(bytes) });
    }
    const taken = new Set(await readdir(path.join(dir, 'proposals')).catch(() => []));
    let stem = fileName(title);
    for (let i = 2; ['.task.tsx', '.md', ''].some(x => taken.has(`${stem}${x}`)); i++)
        stem = `${fileName(title)} ${i}`;
    const task = `proposals/${stem}.task.tsx`, text = `proposals/${stem}.md`;
    for (const t of targets) {
        t.copy = `proposals/${stem}/${t.rel}`;
        await mkdir(path.dirname(path.join(dir, t.copy)), { recursive: true });
        await writeFile(path.join(dir, t.copy), t.text);
    }
    if (readme)
        await writeFile(path.join(dir, text), readme.endsWith('\n') ? readme : `${readme}\n`);
    const doc = {
        id: `${slug(stem)}-${createHash('sha256').update(task).digest('hex').slice(0, 6)}`,
        title: String(title).trim(),
        status: PROPOSED,
        assignees: [principal],
        createdBy: principal.startsWith('agent:') ? 'agent' : 'person',
        ...(readme ? { readme: `${stem}.md` } : {}),
        createdAt: now(),
        updatedAt: now(),
        changes: targets.map(t => ({ file: path.posix.relative('proposals', t.rel), base: t.base, proposed: path.posix.relative('proposals', t.copy) })),
    };
    await writeFile(path.join(dir, task), await ontologyText(task, doc, ''));
    return { proposal: task, ...(readme ? { readme: text } : {}), copies: targets.map(t => t.copy) };
}

/**
 * The review of a change proposal on this host. `root`: the drive's folder on this computer; `task`: the task's path
 * in the drive; `address`: its address. → { changes: [{ n, file, proposed, base, now, stale, kind?, diff?, lines,
 * marks?, checks: { before, after } }], totals: { massG, cost } }.
 */
export async function reviewChanges({ root, task, address, kernel, tools, userDir = null }) {
    const doc = await readOntology(task, await readFile(path.join(root, task), 'utf8'));
    const changes = changesOf(doc, address);
    const loaded = tools ?? await loadDocumentTools();
    const folder = path.posix.dirname(task);
    // A ref of the task as a path of the drive (refs are relative: a change of another drive is not reviewed here).
    const inDrive = (c, key) => {
        const ref = doc.changes[c.n - 1][key];
        if (isAddress(ref))
            throw refuse(`change ${c.n}: ${ref} is an address; this host reviews files of the task's own drive`);
        const p = path.posix.normalize(path.posix.join(folder === '.' ? '' : folder, ref));
        if (p.startsWith('../'))
            throw refuse(`change ${c.n}: ${ref} leads out of the drive`);
        return p;
    };
    const plan = changes.map(c => ({ ...c, filePath: inDrive(c, 'file'), proposedPath: inDrive(c, 'proposed') }));
    const overlay = new Map(plan.map(c => [c.filePath, c.proposedPath]));
    // The one reader of a drive's folder: a dotfile and a link out of the folder are refused, with the reason.
    const readIn = folderReader(root, root, { bytes: true });
    const readAt = p => readIn(p);
    const out = [];
    for (const c of plan) {
        let nowBytes, proposed;
        try {
            [nowBytes, proposed] = [await readAt(c.filePath), await readAt(c.proposedPath)];
        }
        catch (e) {
            out.push({ n: c.n, file: c.filePath, proposed: c.proposedPath, base: c.base, now: null, stale: true, lines: [`not read: ${e.message}`], checks: { before: [], after: [] } });
            continue;
        }
        const entry = { n: c.n, file: c.filePath, proposed: c.proposedPath, base: c.base, now: nowBytes ? sha256(nowBytes) : null };
        entry.stale = entry.now !== c.base;
        if (!proposed) {
            out.push({ ...entry, lines: [`the edited copy ${c.proposedPath} is not there`], checks: { before: [], after: [] } });
            continue;
        }
        if ((!DESIGN.test(c.filePath) && !DOCUMENT.test(c.filePath)) || !nowBytes) {
            out.push({ ...entry, lines: [nowBytes ? 'not a design: the text diff says what changed' : `${c.filePath} is not there now`], checks: { before: [], after: [] } });
            continue;
        }
        // The version after approval: this copy over the file, every other copy over its file, the rest as it is.
        const dir = path.posix.dirname(c.filePath);
        const after = {
            label: c.proposedPath, name: path.posix.basename(c.filePath), abs: path.join(root, c.filePath), bytes: proposed,
            read: async rel => {
                const p = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, rel));
                return p.startsWith('../') ? null : readIn(overlay.get(p) ?? p);
            },
        };
        const before = await openVersion(c.filePath, { base: root });
        const d = await diffVersions(before, after, { base: root, userDir, kernel, tools: loaded }).catch(e => ({ error: e.message }));
        // A flow, a system, requirements or an interface is checked in the folder, before and with every copy over its file.
        const checks = DOCUMENT.test(c.filePath)
            ? async v => verdictsOf(c.filePath, await checkSystemsFile(root, c.filePath, v === after ? { overlay } : {}).catch(e => ({ error: e.message })))
            : async v => verdictsOf(c.filePath, await checkVersion(v, { kernel, tools: loaded }).catch(e => ({ error: e.message })));
        out.push({ ...entry, ...(d.error ? { lines: [`not compared: ${d.error}`] } : { kind: d.kind, diff: d.diff, lines: d.lines, ...(d.marks ? { marks: d.marks } : {}) }), checks: { before: await checks(before), after: await checks(after) } });
    }
    return { task: address, title: doc.title, status: doc.status, changes: out, totals: changeTotals(out) };
}
