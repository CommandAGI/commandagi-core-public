/**
 * `commandagi release <folder> --rev <rev> [--note TEXT | --note-file F] [--product NAME]` and
 * `commandagi release status <file.release.tsx>`: a hardware release of a product's folder (docs/formats.md § a
 * hardware release; packages/domain/world/releases.js has the rules).
 *
 * A release is made only when every check its designs declare passes or is accepted in the design:
 *
 *   1. every file of the folder (but releases/, proposals/, runs/, dotfiles, conflict copies and what its
 *      `.releaseignore` names) is read and its content id (SHA-256) taken;
 *   2. each design (a 3D document, a circuit) runs its declared checks (`commandagi check`: a 3D document's `<check>`s
 *      through the local 3D design service, a circuit's electrical and design rules), and so do its requirements,
 *      systems, interfaces and process flows (their trace, budgets, sides and steps). A check that fails or cannot run (an unknown budget,
 *      an unverified requirement) refuses the release: nothing is written, and the answer names each;
 *   3. the outputs are made from the designs: a STEP of each 3D document with bodies, each drawing sheet it declares
 *      (SVG), its bill of materials (CSV); a board's fabrication files (Gerbers, drill, BOM, placement) one file each;
 *      a schematic's bill of materials (CSV);
 *   4. `releases/<rev>/` is written: each file's frozen copy under `files/` at its own path, and each file a design read
 *      outside the folder (a module's part by `../`) beside it, at its place from the folder (`frozen`: the folder of
 *      the release that stands for the released folder, `files/<names>` then), `outputs/`, the release note
 *      (`README.md`: the note given, what changed since the previous release in the designs' own terms, the checks)
 *      and `<rev>.release.tsx`, the record in code. Each copy is read back and must have the digest recorded.
 *
 * The designs read files inside the folder they may read (`reads`: the folder's repository, else the folder itself);
 * what they read outside the released folder is frozen with it, so a shop builds the frozen copy, never a module's part
 * as it is now.
 *
 * A release is never rewritten: a revision that exists is refused. `--dry-run` runs the checks and lists the files and
 * the outputs a release would make, and writes nothing. `status` reads a release and the folder now: which files
 * changed, were removed or were added since. Plain files only: no archive, no bundle.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from './check-cli.mjs';
import { threeDQuery, loadDocumentTools, threedDocument } from './threed-cli.mjs';
import { createThreeDService, threeDOp, kernelRunsSummary, kernelRunsWords } from './threed.mjs';
import { openVersion, summarize, diffVersions, declaredOf } from './design-diff.mjs';
import { onePath, readsFolder } from './paths.mjs';
import { importTextAt, ontologyText, readOntology } from './ontology.mjs';
import { localAccountOf } from './account.mjs';
import { designDiffLines } from '../../domain/world/design-diff.js';
import { releasedPath, isDesign, isAcceptance, releaseIgnore, verdictsOf, releaseRefusal, releaseStatus, validateRelease, frozenFolder, outsidePaths, REV } from '../../domain/world/releases.js';

const rootDir = () => fileURLToPath(new URL('../../../', import.meta.url));
const posix = p => p.split(path.sep).join('/');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const refuse = (message, status = 422, extra = {}) => Object.assign(Error(message), { status, ...extra });
const THREED = /\.3d\.(?:[jt]sx|py|rs)$/i;
/**
 * The folder the designs of `folder` may read in (their code parts, placed parts, data files): `reads` when given, else
 * the folder's repository (paths.mjs `readsFolder`: the nearest folder at or above it that holds `.git`), else the folder.
 */
const readScope = (folder, reads) => path.resolve(reads ?? readsFolder(path.join(folder, 'releases')));
/** A reader of a version (`openVersion`'s `read`) that notes each file it found, by its absolute path, in `seen`. */
const noting = (version, seen) => ({ ...version, read: async rel => {
        const bytes = await version.read(rel);
        if (bytes)
            seen.add(path.resolve(path.dirname(version.abs), rel));
        return bytes;
    } });
const stemOf = rel => path.posix.basename(rel).replace(/\.(?:3d|sch|pcb)\.(?:[jt]sx|py|rs)$/i, '');

/** The patterns of a folder's `.releaseignore` (none when it has none). */
const ignoreText = folder => readFile(path.join(folder, '.releaseignore'), 'utf8').catch(() => '');

/** Every released file of a folder: its paths (relative, `/`) and content ids, in order. */
export async function releasedFiles(folder) {
    const out = {};
    const ignored = releaseIgnore(await ignoreText(folder));
    async function walk(dir, rel) {
        for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
            const p = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) {
                if (releasedPath(`${p}/x`) && !ignored(`${p}/`))
                    await walk(path.join(dir, e.name), p);
            }
            else if (e.isFile() && releasedPath(p) && !ignored(p))
                out[p] = sha256(await readFile(path.join(dir, e.name)));
        }
    }
    await walk(folder, '');
    // One order on every computer: by the path's characters.
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * One design's `commandagi check` report (./check-cli.mjs), without touching this process's exit code. `scope`: the folder
 * the check reads in (`readScope`), which holds `folder`. A circuit's parts are checked even where it declares no
 * `pinout` or `footprint` check (`--parts`): a release makes the board's fabrication files, so a part nobody checked
 * keeps it from release (docs/eda-authoring.md § datasheet-checked parts).
 */
const CIRCUIT_FILE = /\.(sch|pcb)\.(?:[jt]sx|py|rs)$/i;
async function checkReport(folder, rel, service, scope = folder) {
    let report = null;
    const was = process.exitCode;
    try {
        await check([posix(path.relative(scope, path.join(folder, rel))), '--folder', scope, ...(CIRCUIT_FILE.test(rel) ? ['--parts'] : [])], v => { report = v; }, { say: () => { }, service });
    }
    catch (e) {
        report = { file: rel, error: e.message };
    }
    finally {
        process.exitCode = was;
    }
    return report;
}

/** The releases in a folder's `releases/`, read: [{ rev, file (abs), release }], oldest first. */
export async function releasesOf(folder) {
    const at = path.join(path.resolve(folder), 'releases');
    if (!existsSync(at))
        return [];
    const out = [];
    for (const rev of (await readdir(at)).filter(n => REV.test(n))) {
        const file = path.join(at, rev, `${rev}.release.tsx`);
        if (!existsSync(file))
            continue;
        try {
            out.push({ rev, file, release: validateRelease(await readOntology(file, await readFile(file, 'utf8'), importTextAt(file, path.resolve(folder)))) });
        }
        catch { /* a folder that holds no readable release is not one */ }
    }
    return out.sort((a, b) => (a.release.createdAt ?? 0) - (b.release.createdAt ?? 0));
}

/** The outputs of the designs, written into `out` (the release's folder): [{ path, from, kind }]. */
async function makeOutputs({ folder, rev, out, designs, root, userDir, tools, log, dry = false, runs = [], scope = folder, seen = new Set() }) {
    const made = [];
    const service = createThreeDService({ root });
    // The sheet and BOM commands close the service they are given; they share this one, which closes here.
    const shared = Object.create(service, { close: { value: () => { } } });
    const kernel = (route, body) => { const { docText, ...params } = body ?? {}; return threeDOp(service, route.replace(/^\//, ''), docText, params); };
    // The sheet and BOM commands set the exit code of a command they answer (a body with no material); a release is
    // not that command.
    const was = process.exitCode;
    try {
        for (const rel of designs) {
            const stem = stemOf(rel), abs = path.join(folder, rel), inScope = posix(path.relative(scope, abs));
            if (!dry)
                await mkdir(path.join(out, 'outputs'), { recursive: true });
            if (THREED.test(rel)) {
                const summary = await summarize(noting(await openVersion(rel, { base: folder, folder: scope }), seen), { kernel, tools });
                // A dry run lists what it would make from the design's summary, and makes nothing.
                if (dry) {
                    made.push(...(summary.bodies.length ? [{ path: `outputs/${stem}.step`, from: rel, kind: 'step' }] : []), ...(summary.sheets ?? []).map(sheet => ({ path: `outputs/${stem} ${sheet}.svg`, from: rel, kind: 'drawing' })), ...(summary.bodies.length ? [{ path: `outputs/${stem}.bom.csv`, from: rel, kind: 'bom' }] : []));
                    continue;
                }
                if (summary.bodies.length) {
                    log(`release: ${rel} → STEP`);
                    const step = `outputs/${stem}.step`;
                    const r = await threeDQuery({ root, query: 'export', file: abs, folder: scope, args: { format: 'step' }, out: path.join(out, step), service, tools });
                    if (r.error)
                        throw refuse(`${rel}: its STEP could not be made: ${JSON.stringify(r.result)}`);
                    made.push({ path: step, from: rel, kind: 'step' });
                }
                for (const sheet of summary.sheets ?? []) {
                    log(`release: ${rel} → drawing ${sheet}`);
                    const p = `outputs/${stem} ${sheet}.svg`;
                    await threedDocument('sheet', ['sheet', inScope, '--folder', scope, '--sheet', sheet, '--rev', rev, '--format', 'svg', '--out', path.join(out, p)], { root, userDir, write: () => { }, service: shared });
                    made.push({ path: p, from: rel, kind: 'drawing' });
                }
                if (summary.bodies.length) {
                    const p = `outputs/${stem}.bom.csv`;
                    await threedDocument('bom', ['bom', inScope, '--folder', scope, '--out', path.join(out, p)], { root, userDir, write: () => { }, service: shared });
                    made.push({ path: p, from: rel, kind: 'bom' });
                }
                continue;
            }
            const bytes = new Uint8Array(await readFile(abs));
            const version = noting(await openVersion(rel, { base: folder, folder: scope }), seen);
            const io = { read: version.read, siblings: async () => [], list: async () => [], files: async () => [], kernel, pdfEngine: async () => { throw Error('no PDF engine here'); } };
            if (/\.pcb\./i.test(rel)) {
                log(`release: ${rel} → fabrication files`);
                const tool = tools.find(t => t.name === 'pcb_fabricate');
                const r = await tool.run({ name: path.basename(rel), bytes }, { path: rel }, io);
                if (r.error)
                    throw refuse(`${rel}: its fabrication files could not be made: ${JSON.stringify(r.result)}`);
                for (const w of r.writes ?? []) {
                    const p = `outputs/${stem}/${w.path}`;
                    if (!dry) {
                        await mkdir(path.dirname(path.join(out, p)), { recursive: true });
                        await writeFile(path.join(out, p), w.bytes);
                    }
                    made.push({ path: p, from: rel, kind: /-bom\.csv$/.test(w.path) ? 'bom' : /-pos\.csv$/.test(w.path) ? 'pick-and-place' : /\.drl$/i.test(w.path) ? 'drill' : /\.gbr|\.g[a-z]{1,3}$/i.test(w.path) ? 'gerber' : 'fabrication' });
                }
                continue;
            }
            // A schematic: its bill of materials, from the parts it declares.
            const summary = await summarize(version, { kernel, tools });
            const fields = [...new Set(summary.parts.flatMap(p => Object.keys(p.fields)))].sort();
            const cell = v => /[",\n]/.test(String(v ?? '')) ? `"${String(v).replaceAll('"', '""')}"` : String(v ?? '');
            const csv = [['ref', 'value', 'footprint', ...fields], ...summary.parts.map(p => [p.ref, p.value ?? '', p.footprint ?? '', ...fields.map(f => p.fields[f] ?? '')])].map(r => r.map(cell).join(',')).join('\n') + '\n';
            const p = `outputs/${stem}.bom.csv`;
            if (!dry)
                await writeFile(path.join(out, p), csv);
            made.push({ path: p, from: rel, kind: 'bom' });
        }
    }
    finally {
        process.exitCode = was;
        runs.push(...service.kernelRuns);
        service.close?.();
    }
    return made;
}

/** The release note: the person's note, what changed since the previous release, the checks, the files and the outputs. */
function noteText({ release, note, changes, ignored = [] }) {
    const outside = outsidePaths(release);
    const lines = [`# ${release.product ?? release.id}, release ${release.rev}`, ''];
    lines.push(`Made ${new Date(release.createdAt).toISOString()} by ${release.by}. The design files are frozen in this folder by their SHA-256; a shop makes the part from these copies, not from the files as they are now.`, '');
    if (note.trim())
        lines.push(note.trim(), '');
    if (changes) {
        lines.push(`## changes since release ${changes.rev}`, '');
        if (!changes.files.length)
            lines.push('No design changed.', '');
        for (const c of changes.files)
            lines.push(`- ${c.path}${c.lines ? '' : ` (${c.how})`}`, ...(c.lines ?? []).map(l => `  - ${l}`));
        if (changes.files.length)
            lines.push('');
    }
    lines.push('## checks', '', '| file | check | kind | verdict |', '|---|---|---|---|');
    for (const c of release.checks)
        lines.push(`| ${c.file} | ${c.id} | ${c.kind} | ${c.status}${c.accepted ? ` (${c.accepted} accepted in the design)` : ''} |`);
    if (!release.checks.length)
        lines.push('| (none declared) | | | |');
    lines.push('', '## outputs', '', ...release.outputs.map(o => `- \`${o.path}\` (${o.kind}${o.from ? `, from ${o.from}` : ''})`), '');
    lines.push(`## files (${release.files.length})`, '', ...release.files.map(f => `- \`${f.path}\` ${f.digest.slice(0, 12)}`), '');
    if (outside.length)
        lines.push(`The designs read ${outside.length === 1 ? 'one file' : `${outside.length} files`} outside the folder; ${outside.length === 1 ? 'it is' : 'they are'} frozen with it, in \`${release.frozen}/\` at ${outside.length === 1 ? 'its place' : 'their places'} from the folder:`, '', ...outside.map(p => `- \`${p}\``), '');
    if (ignored.length)
        lines.push('Left out by the folder\'s `.releaseignore`:', '', ...ignored.map(p => `- \`${p}\``), '');
    return lines.join('\n');
}

/**
 * Make release `rev` of `folder` (absolute). `by`: who makes it (the page's person, or this host's account). → { release,
 * dir, file, note } — or throws with `status`: 409 when the revision exists, 422 with `verdicts` when a check refuses it.
 */
export async function makeRelease({ folder, rev, note = '', product, by, root = rootDir(), userDir = null, tools, now = Date.now(), log = () => { }, dryRun = false, reads }) {
    if (typeof rev !== 'string' || !REV.test(rev))
        throw refuse(`a revision is a short name (letters, digits, . _ -), not ${JSON.stringify(rev)}`, 400);
    folder = path.resolve(folder);
    if (!(await stat(folder).catch(() => null))?.isDirectory())
        throw refuse(`${folder} is not a folder`, 404);
    const dir = path.join(folder, 'releases', rev);
    if (existsSync(dir))
        throw refuse(`release ${rev} exists: a release is never rewritten; name a new revision`, 409);
    const files = await releasedFiles(folder);
    const scope = readScope(folder, reads);
    if (posix(path.relative(scope, folder)).startsWith('..'))
        throw refuse(`${folder} is not inside ${scope}, the folder its designs read in`, 400);
    const designs = Object.keys(files).filter(isDesign), acceptance = Object.keys(files).filter(isAcceptance);
    const ignored = (await ignoreText(folder)).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    log(`release: ${Object.keys(files).length} files, ${designs.length} designs, ${acceptance.length} requirements, systems, interfaces and flows${ignored.length ? `; .releaseignore leaves out ${ignored.join(', ')}` : ''}`);
    const service = createThreeDService({ root });
    // Every kernel call of the release, for where it ran (COMMANDAGI_THREED): `ran`.
    const runs = [];
    const ranOf = () => { const r = kernelRunsSummary(runs); return r ? { ran: r } : {}; };
    const verdicts = [];
    try {
        for (const rel of [...designs, ...acceptance]) {
            log(`release: checks of ${rel}`);
            verdicts.push(...verdictsOf(rel, await checkReport(folder, rel, service, scope)));
        }
    }
    finally {
        runs.push(...service.kernelRuns);
        service.close?.();
    }
    const refused = releaseRefusal(verdicts);
    const loaded = tools ?? await loadDocumentTools();
    // The files the designs, requirements, systems, interfaces and flows read, wherever they are (by absolute path).
    const seen = new Set();
    for (const rel of acceptance)
        await declaredOf(noting(await openVersion(rel, { base: folder, folder: scope }), seen)).catch(() => null);
    /** Each file read outside the folder, by its path from the folder (`../modules/arm/cad/Arm.3d.tsx`), with its digest. */
    const outside = async () => Object.fromEntries(await Promise.all([...seen].map(abs => posix(path.relative(folder, abs))).filter(p => p.startsWith('../')).sort().map(async p => [p, sha256(await readFile(path.resolve(folder, p)))])));
    if (dryRun) {
        // What a release would be, and nothing written: its files, the verdicts, and the outputs it would make.
        const outputs = refused ? [] : await makeOutputs({ folder, rev, out: dir, designs, root, userDir, tools: loaded, log, dry: true, runs, scope, seen });
        return { dryRun: true, rev, files: [...Object.keys(await outside()), ...Object.keys(files)], checks: verdicts, outputs, ignored, ...(refused ? { refused: `release ${rev} would not be made: ${refused}` } : {}), ...ranOf() };
    }
    if (refused)
        throw refuse(`release ${rev} is not made: ${refused}`, 422, { verdicts, ...ranOf() });
    const previous = (await releasesOf(folder)).at(-1) ?? null;
    try {
        const outputs = await makeOutputs({ folder, rev, out: dir, designs, root, userDir, tools: loaded, log, runs, scope, seen });
        const all = { ...(await outside()), ...files };
        if (Object.keys(all).length > Object.keys(files).length)
            log(`release: ${Object.keys(all).length - Object.keys(files).length} file(s) the designs read outside the folder are frozen with it`);
        const frozen = frozenFolder(Object.keys(all), posix(folder));
        for (const [rel, digest] of Object.entries(all)) {
            const to = path.join(dir, frozen, rel);
            await mkdir(path.dirname(to), { recursive: true });
            await copyFile(path.resolve(folder, rel), to);
            if (sha256(await readFile(to)) !== digest)
                throw refuse(`${rel} changed while the release was made; nothing is released`, 409);
        }
        const release = {
            id: `${path.basename(folder)}-${rev}`.toLowerCase().replace(/[^a-z0-9.-]+/g, '-'),
            rev, of: '../..', frozen, product: product || path.basename(folder), createdAt: now, by, note: 'README.md',
            ...(previous ? { previous: `../${previous.rev}/${previous.rev}.release.tsx` } : {}),
            files: Object.entries(all).map(([p, digest]) => ({ path: p, digest })),
            checks: verdicts,
            outputs: await Promise.all(outputs.map(async o => ({ path: o.path, digest: sha256(await readFile(path.join(dir, o.path))), from: o.from, kind: o.kind }))),
        };
        // What changed since the previous release, in the designs' own terms (docs/engineering.md § what changed).
        let changes = null;
        if (previous) {
            const before = new Map(previous.release.files.map(f => [f.path, f.digest]));
            const prevDir = path.dirname(previous.file);
            const list = [];
            for (const f of release.files.filter(x => before.get(x.path) !== x.digest)) {
                if (!before.has(f.path)) {
                    list.push({ path: f.path, how: 'added' });
                    continue;
                }
                if (!isDesign(f.path) && !isAcceptance(f.path)) {
                    list.push({ path: f.path, how: 'changed' });
                    continue;
                }
                const d = await diffVersions(path.join(prevDir, previous.release.frozen, f.path), path.resolve(folder, f.path), { base: folder, folder: scope, userDir, tools: loaded }).catch(e => ({ lines: [`not compared: ${e.message}`] }));
                list.push({ path: f.path, lines: d.lines });
            }
            for (const p of before.keys())
                if (!(p in all))
                    list.push({ path: p, how: 'removed' });
            changes = { rev: previous.rev, files: list };
        }
        const readme = noteText({ release, note, changes, ignored });
        await writeFile(path.join(dir, 'README.md'), readme);
        const file = path.join(dir, `${rev}.release.tsx`);
        await writeFile(file, await ontologyText(path.basename(file), release, ''), { flag: 'wx' });
        log(`release: ${posix(path.relative(folder, file))}`);
        return { release, dir, file, note: readme, ...ranOf() };
    }
    catch (e) {
        // A release is all or nothing: what was written for it goes.
        await rm(dir, { recursive: true, force: true });
        throw e;
    }
}

/** The folder of a release now against the release (releases.js `releaseStatus`), with each changed design's diff lines. */
export async function releaseStatusOf(file, { userDir = null, diffs = false, kernel } = {}) {
    const release = validateRelease(await readOntology(path.resolve(file), await readFile(file, 'utf8'), importTextAt(path.resolve(file))));
    const folder = path.resolve(path.dirname(file), release.of);
    // The files it froze outside the folder, as they are now (a module's part edited since is changed; one gone, removed).
    const now = await releasedFiles(folder);
    for (const p of outsidePaths(release)) {
        const bytes = await readFile(path.resolve(folder, p)).catch(() => null);
        if (bytes)
            now[p] = sha256(bytes);
    }
    const status = releaseStatus(release, now);
    // Both versions read in the folder that holds the folder and every file it froze outside it.
    const scope = path.resolve(folder, ...Array(Math.max(0, ...outsidePaths(release).map(p => p.split('/').findIndex(x => x !== '..')))).fill('..'));
    const changed = [];
    for (const p of status.changed)
        changed.push({ path: p, ...(diffs && (isDesign(p) || isAcceptance(p)) ? await diffVersions(path.join(path.dirname(file), release.frozen, p), path.resolve(folder, p), { base: folder, folder: scope, userDir, kernel }).then(d => ({ lines: d.lines, diff: d.diff }), e => ({ lines: [`not compared: ${e.message}`] })) : {}) });
    return { release: { id: release.id, rev: release.rev, product: release.product }, folder, ...status, changed };
}

const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const USAGE = 'commandagi release <folder> --rev <rev> [--note TEXT | --note-file F] [--product NAME] [--reads F] [--dry-run] [--timeout S] | release status <file.release.tsx> [--diff]';

/** The command. */
export async function releaseCli(argv, { write = v => process.stdout.write(JSON.stringify(v, null, 2) + '\n'), say = l => process.stderr.write(l + '\n'), userDir = null } = {}) {
    if (argv[0] === 'status') {
        if (!argv[1])
            throw Error(USAGE);
        const out = await releaseStatusOf(path.resolve(argv[1]), { userDir, diffs: argv.includes('--diff') });
        write(out);
        say(out.same ? `release ${out.release.rev}: the folder is as released` : `release ${out.release.rev}: ${out.changed.length} changed, ${out.removed.length} removed, ${out.added.length} added since`);
        if (!out.same)
            process.exitCode = 1;
        return out;
    }
    const folder = onePath(argv, 'release', { noun: 'folder' });
    const reads = flag(argv, 'reads') ? path.resolve(flag(argv, 'reads')) : undefined;
    const rev = flag(argv, 'rev');
    if (!folder || !rev)
        throw Error(USAGE);
    const note = flag(argv, 'note-file') ? await readFile(path.resolve(flag(argv, 'note-file')), 'utf8') : flag(argv, 'note') ?? '';
    // How long one call to the 3D service may take (./threed.mjs threeDTimeoutMs).
    if (flag(argv, 'timeout'))
        process.env.COMMANDAGI_THREED_TIMEOUT = flag(argv, 'timeout');
    if (argv.includes('--dry-run')) {
        const out = await makeRelease({ folder: path.resolve(folder), rev, note, product: flag(argv, 'product'), by: await localAccountOf({ userDir }), userDir, log: say, dryRun: true, reads });
        write(out);
        say((out.refused ?? `release ${rev} would freeze ${out.files.length} files and make ${out.outputs.length} outputs; its ${out.checks.length} checks pass (a dry run: nothing written)`) + (out.ran ? `; ${kernelRunsWords(out.ran)}` : ''));
        if (out.refused)
            process.exitCode = 1;
        return out;
    }
    try {
        const out = await makeRelease({ folder: path.resolve(folder), rev, note, product: flag(argv, 'product'), by: await localAccountOf({ userDir }), userDir, log: say, reads });
        const shown = { file: out.file, rev: out.release.rev, files: out.release.files.length, checks: out.release.checks, outputs: out.release.outputs.map(o => o.path), ...(out.ran ? { ran: out.ran } : {}) };
        write(shown);
        if (out.ran)
            say(`release ${rev}: ${kernelRunsWords(out.ran)}`);
        return shown;
    }
    catch (e) {
        if (e.verdicts)
            write({ refused: e.message, checks: e.verdicts, ...(e.ran ? { ran: e.ran } : {}) });
        throw e;
    }
}
