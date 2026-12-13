/**
 * `commandagi check <Name>.company.tsx | <Name>.brand.tsx` (docs/formats.md § companies, "a check from the command
 * line"): the company app's reading of a company or a brand, headless, writing nothing. The file runs in the code
 * sandbox; the domain's own functions read what it names, as the app reads them:
 *
 *   a company   its validation; each ref it names that is not there (a paper, an IP asset's file, a brand, a part of
 *               the standard); each brand's check of its own (below); the books' (hledger), the cap table's (OCF) and
 *               the people's problems; what falls due to its horizon (the catalog, its papers, its own obligations,
 *               its calendar folder's events), and what is unknown
 *   a brand     its validation, and each logo, design system and site folder it names that is not there
 *
 * Every fact the files declare unknown is listed as an open fact, never a problem. A problem is a refusal or a
 * missing file: the exit code is 1 while there is one. It calls no network (a brand's DNS and RDAP check is the
 * pane's), and it is not legal advice.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCompany, readJournal, readCapTable, readPeople, ocfIssuerProblems, resolveRef, OCF_LISTS } from '../../domain/world/company.js';
import { companyDeadlines } from '../../domain/world/company-due.js';
import { brandFiles, validateBrand, brandRef, BRAND_FILE } from '../../domain/world/company-brand.js';
import { known, openFacts } from '../../domain/world/facts.js';
import { md5Hex } from '../../domain/world/protocols/digest.js';
import { codeFile } from '../../domain/world/catalogs.js';

export const COMPANY_FILE = codeFile('\\.company', 'i');
export { BRAND_FILE };
const SHIPPED = fileURLToPath(new URL('../../../working/home+user-commandagi+global/', import.meta.url));

/** A reader of the files under `base`, by paths relative to it. */
function disk(base) {
    const at = rel => path.join(base, rel);
    return {
        read: rel => readFile(at(rel), 'utf8').catch(() => null),
        exists: rel => stat(at(rel)).then(() => true, () => false),
        async list(dir = '') {
            const out = [];
            const walk = async (d, pre) => {
                for (const e of await readdir(at(d), { withFileTypes: true }).catch(() => [])) {
                    if (e.name === 'node_modules' || e.name === '.git') continue;
                    if (e.isDirectory()) await walk(path.join(d, e.name), `${pre}${e.name}/`);
                    else out.push(`${pre}${e.name}`);
                }
            };
            await walk(dir, dir ? `${dir.replace(/\/?$/, '/')}` : '');
            return out;
        },
    };
}

async function declared(base, rel) {
    const { runCodeHeadless } = await import('./code.mjs');
    const out = await runCodeHeadless({ path: path.posix.basename(rel), source: await readFile(path.join(base, rel), 'utf8') }, { folder: path.join(base, path.posix.dirname(rel)) });
    const doc = out.document?.document ?? null;
    if (!doc) throw Error(`${rel} declares no document: ${out.runs?.[0]?.error ?? out.error ?? 'its default export is not a <Company> or a <BrandSurface>'}`);
    return { format: out.document.format, doc };
}

/** The jurisdiction files for `codes` and each above them: the company's folder and each folder above it, then what ships. */
async function catalogFor(files, rel, codes) {
    const dirs = [];
    for (let d = path.posix.dirname(rel); ; d = path.posix.dirname(d)) { dirs.push(d === '.' ? '' : `${d}/`); if (d === '.' || d === '/') break; }
    const one = async code => {
        for (const d of dirs) { const t = await files.read(`${d}jurisdictions/${code}.json`); if (t) return JSON.parse(t); }
        const t = await readFile(path.join(SHIPPED, 'jurisdictions', `${code}.json`), 'utf8').catch(() => null);
        return t ? JSON.parse(t) : null;
    };
    const out = {};
    for (let c of codes.filter(Boolean)) for (let g = 0; c && !(c in out) && g < 8; g++) { const j = await one(c).catch(() => null); if (!j) break; out[c] = j; c = j.parent; }
    return out;
}

/** One brand file's check → { report, problems }: `rel` from `base`. */
export async function checkBrandFile({ base, rel }) {
    const files = disk(base), { doc } = await declared(base, rel);
    const problems = validateBrand(doc).map(m => ({ what: 'brand', message: m }));
    const b = known(doc);
    for (const [what, ref] of [...(b.logos ?? []).map(l => ['logo', l.file]), ...(b.designSystem ? [['design system', b.designSystem]] : []), ...(b.sites ?? []).filter(s => s.folder).map(s => ['site', `${String(s.folder).replace(/\/?$/, '/')}site.json`])]) {
        const at = brandRef(rel, ref)?.path;
        if (at && !(await files.exists(at.replace(/\/$/, '')))) problems.push({ what, message: `${ref} is not there` });
    }
    return { report: { file: rel, kind: 'brand', name: b.name, problems, openFacts: openFacts(doc) }, problems: problems.length };
}

/** One company file's check → { report, problems }: `rel` from `base`. */
export async function checkCompanyFile({ base, rel }, { on = new Date().toISOString().slice(0, 10) } = {}) {
    const files = disk(base), { doc: raw } = await declared(base, rel), c = known(raw);
    const problems = validateCompany(raw).map(m => ({ what: 'company', message: m }));
    const ref = r => resolveRef(rel, r, { above: true })?.path ?? null;
    const missing = async (what, r, folder = false) => {
        const at = ref(r);
        if (at !== null && !(await files.exists(folder ? at.replace(/\/$/, '') : at))) problems.push({ what, message: `${r} is not there` });
    };
    for (const p of c.papers ?? []) await missing(`paper "${p.title ?? p.file}"`, p.file);
    for (const a of c.ip?.assets ?? []) if (a.file) await missing(`IP asset "${a.title}"`, a.file);
    if (c.relationships) await missing('relationships', c.relationships);
    const s = c.standard?.enabled ? c.standard : {};
    for (const [what, r] of [['books', s.books], ['people', s.people], ['calendar', s.calendar], ['matters', s.matters]]) if (r) await missing(what, r, r.endsWith('/'));
    const facts = [...openFacts(raw)];
    // The brands, each checked as `commandagi check <brand>` checks it.
    const brands = [];
    for (const b of brandFiles(c)) {
        const at = ref(b);
        if (!at || !(await files.exists(at))) { problems.push({ what: 'brand', message: `${b} is not there` }); continue; }
        try { const r = (await checkBrandFile({ base, rel: at })).report; brands.push({ file: b, name: r.name, problems: r.problems, openFacts: r.openFacts }); problems.push(...r.problems.map(p => ({ ...p, what: `brand ${b}: ${p.what}` }))); }
        catch (e) { problems.push({ what: `brand ${b}`, message: e.message }); }
    }
    // The books.
    let books = null;
    if (s.books && ref(s.books)) {
        const text = await files.read(ref(s.books));
        if (text !== null) {
            const { journal } = await readJournal({ read: p => files.read(p), ref: ref(s.books), text });
            books = { transactions: journal.transactions.length, problems: journal.problems ?? [] };
            problems.push(...books.problems.map(m => ({ what: 'books', message: typeof m === 'string' ? m : JSON.stringify(m) })));
        }
    }
    // The cap table: OCF's own rules, and its export's, which names what the issuer lacks.
    let captable = null;
    if (s.captable && ref(s.captable)) {
        const dir = ref(s.captable).replace(/\/?$/, '/'), mt = await files.read(`${dir}Manifest.ocf.json`);
        if (mt === null) problems.push({ what: 'cap table', message: `${s.captable} has no Manifest.ocf.json` });
        else {
            const manifest = JSON.parse(mt), parsed = {}, md5 = {};
            for (const list of Object.keys(OCF_LISTS)) for (const f of manifest[list] ?? []) {
                const at = String(f.filepath).replace(/^\.\//, ''), t = await files.read(`${dir}${at}`);
                if (t === null) continue;
                md5[at] = md5Hex(t);
                try { parsed[at] = JSON.parse(t); } catch { /* reported by the reader as not read */ }
            }
            const cap = readCapTable({ manifest, files: parsed, md5, on, entity: raw.entity });
            captable = { holders: cap.holders?.length ?? 0, outstanding: String(cap.totals?.outstanding ?? 0n), export: { refused: ocfIssuerProblems(manifest.issuer) } };
            problems.push(...(cap.problems ?? []).map(m => ({ what: 'cap table', message: typeof m === 'string' ? m : JSON.stringify(m) })));
            facts.push(...(cap.openFacts ?? []).map(f => ({ ...f, path: `captable/${f.path}` })));
        }
    }
    // The people.
    let people = null;
    if (s.people && ref(s.people)) {
        const dir = ref(s.people).replace(/\/?$/, '/'), names = (await files.list(dir.replace(/\/$/, ''))).map(p => p.slice(dir.length)).filter(n => !n.includes('/'));
        const cards = [], engagements = [];
        for (const n of names) {
            const t = await files.read(`${dir}${n}`);
            if (/\.vcf$/i.test(n)) cards.push({ path: n, text: t });
            else if (n.endsWith('.engagement.json')) try { engagements.push({ path: n, json: JSON.parse(t) }); } catch (e) { problems.push({ what: 'people', message: `${n}: ${e.message}` }); }
        }
        people = readPeople({ cards, engagements, on });
        problems.push(...people.problems.map(m => ({ what: 'people', message: m })));
        facts.push(...people.openFacts.map(f => ({ ...f, path: `people/${f.path}` })));
    }
    // What falls due, from every source the company names, to its horizon.
    const calDir = s.calendar && ref(s.calendar) ? ref(s.calendar).replace(/\/?$/, '/') : null;
    const calendar = calDir === null ? [] : await Promise.all((await files.list(calDir.replace(/\/$/, ''))).filter(p => /\.ics$/i.test(p)).map(async p => ({ path: p, text: await files.read(p) })));
    const catalog = await catalogFor(files, rel, c.entity ? [c.entity.jurisdiction, ...(c.entity.operatesIn ?? [])] : []);
    const d = companyDeadlines({ company: raw, catalog, people, on, companyPath: rel, calendar });
    const report = {
        file: rel, kind: 'company', name: c.name, on, problems, openFacts: facts, brands, books, captable,
        people: people ? { people: people.people.length, active: people.engagements.length } : null,
        deadlines: { to: d.to, due: d.due.map(x => ({ date: x.date, name: x.name, source: x.source, ...(x.ref ? { ref: x.ref } : {}) })), unknown: d.unknown.map(x => ({ name: x.name, why: x.why })), notes: d.problems },
    };
    return { report, problems: problems.length };
}

/** The line a person reads for a company's or a brand's check. */
export function companySentence(r, problems) {
    const open = r.openFacts.length ? `; ${r.openFacts.length} open fact(s)` : '';
    if (r.kind === 'brand') return `check ${r.file}: brand ${r.name}: ${problems} problem(s)${open}${problems ? '' : ' — passed'}`;
    return `check ${r.file}: company ${r.name}: ${problems} problem(s)${open}; ${r.deadlines.due.length} due by ${r.deadlines.to}${r.deadlines.unknown.length ? `, ${r.deadlines.unknown.length} unknown` : ''}${problems ? '' : ' — passed'}`;
}

/** The lines under the verdict: each problem, each open fact, and what falls due. */
export function companyLines(r) {
    return [
        ...r.problems.map(p => `  problem: ${p.what}: ${p.message}`),
        ...r.openFacts.map(f => `  unknown: ${f.path}: ${f.why}`),
        ...(r.deadlines?.due ?? []).map(x => `  due ${x.date}: ${x.name} (${x.source})`),
        ...(r.deadlines?.unknown ?? []).map(x => `  due unknown: ${x.name}: ${x.why}`),
        ...(r.captable?.export.refused.length ? [`  cap table: an OCF export refuses it until the issuer has ${r.captable.export.refused.join(', ')}`] : []),
    ];
}
