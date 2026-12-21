/**
 * The company app: opens a `<Name>.company.tsx` file (docs/formats.md § companies) as an executive view of the
 * company's status, with commands that act through the files and the shell's own doors, and a form that edits the file.
 * Its one-shot verbs with parameters (a journal entry, a stakeholder, a stock class, an issuance, a stock plan, vesting
 * terms, an option grant, a warrant, a convertible, a person, a matter, a task) are declared operations (domain/world/company-operations.js): a button
 * opens each in the shell's op panel.
 *
 *   a new company       a dialog of steps (apps.json `starts: "dialog"`): name and where the file goes, the entity
 *                       (the jurisdiction catalog, searched), the standard, and a review. "Import" starts from a folder
 *                       of documents and asks whether to turn the standard on (off until the person says yes). Nothing
 *                       is written until "create"; cancel leaves nothing behind. An empty `.company.tsx` opened in a pane
 *                       asks the same steps there.
 *   a company           one pane that shows one section at a time (a dashboard pane's `view.part` names the first;
 *                       opening a `.company.tsx` opens the `company` dashboard, global/dashboards). The pane
 *                       contributes the company's outline to the left dock (its **Company** tab: overview, people and
 *                       the org chart, the cap table and its waterfall, the deals pipeline, books, deadlines on a
 *                       timeline, documents, initiatives, brand, governance) and the selected thing's facts and
 *                       actions to the right dock (**Details**): company-views.jsx, company-docks.jsx. Each section is
 *                       computed from the files on view; nothing derived is written back. A write in one pane makes
 *                       every pane on the same company read its files again.
 *
 * The company is code (`./company-code.js`): it runs in the code sandbox, and each save writes the change into the code
 * as the smallest text edit.
 *
 * Every write is a real file through the editor's sibling door (a path from the company file's folder): a journal
 * entry, an OCF item and its manifest, a vCard and an engagement, an .ics per deadline, an empty .case.tsx / .rfc.tsx,
 * a .task.tsx.
 * Reading the jurisdiction catalog and the chart templates follows the editor's search path: the company file's folder,
 * each folder above it, the user level `.commandagi/`, and last what ships (`/fs/list/global.json`).
 * Inference over a company's own documents is an agent's work: "infer from documents" starts a thread with a
 * directive; nothing here guesses.
 */
import { createElement as h, isValidElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { MarkLoading } from '../mark-loading.jsx';
import { RouteContext, navigateTo, usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
    validateCompany, newCompany, companyStem, resolveRef, deadlines, readJournal, bookSummary, periodicEntries,
    formatAmount, formatQuantity, amountText, newJournal, readCapTable, newCapTable, ocfIssuer, readPeople, registrationStates,
    deadlineEventName, addDays, validDate, fiscalYearEndOf, recentFiles, filesUnder, workSummary, taskDueAt, taskOverdue, REGISTRATION_KINDS, OCF_LISTS
} from '../../../../domain/world/company.js';
import {
    COMPANY_ROOT, COMPANY_MESSAGES, addEntryOperation, addRecurringOperation, addStakeholderOperation, addStockClassOperation,
    issueSharesOperation, addStockPlanOperation, addVestingTermsOperation, grantOptionsOperation, issueWarrantOperation,
    issueConvertibleOperation, addPersonOperation, newMatterOperation, newTaskOperation
} from '../../../../domain/world/company-operations.js';
import { jurisdictionChain } from '../../../../domain/world/jurisdictions.js';
import { readGroup, consolidate, capTableOwnership } from '../../../../domain/world/company-entities.js';
import { addSubsidiaryOperation, intercompanyEntryOperation, newPaperOperation, signPaperOperation, paperStatusOperation } from '../../../../domain/world/company-substrate-operations.js';
import { paperStates } from '../../../../domain/world/company-papers.js';
import { companyDeadlines } from '../../../../domain/world/company-due.js';
import { isUnknown, isAbout, unknownWhy, known, openFacts } from '../../../../domain/world/facts.js';
import { CLOSED_TASK as CLOSED } from '../../../../domain/world/company.js';
import { applicationBoard } from '../../../../domain/world/capital.js';
import { csvObjects } from '../../../../domain/world/statistics.js';
import { md5Hex } from '../../../../domain/world/protocols/digest.js';
import { eventFileText } from '@commandagi/primitives/pim-files';
import { readRecordAt, isRecordPath, newTask, recordFileName, CODE_RECORD } from './task-files.js';
import { runCodeDocument, writeBackDocument } from '../../../../domain/document/code/documents.ts';
import { taskCode } from './task-code.js';
import { runInWorker } from '../../../../domain/document/code/client.ts';
import { sourceLanguage } from '../../../../domain/document/code/source-map.ts';
import { codeFile } from '../../../../domain/world/catalogs.js';
import { codeSession } from '../../../../domain/document/code/session.ts';
import { CodeSourceBanners } from '../../../appkit-ui/_shared/CodeSourceBanners.tsx';
import { refusalWords } from '../../../appkit-ui/_shared/refusalWords.ts';
import { companyMeaning, writeBackCompany } from './company-code.js';
import { Finance } from './company-finance.jsx';
import { Money } from './company-money.jsx';
import { Filings } from './company-filings.jsx';
import { formationPlan } from '../../../../domain/world/company-formation.js';
import Equity from './company-equity.jsx';
import { equityDeadlines } from '../../../../domain/world/company-equity.js';
import { Brands, brandContext, loadBrands, withBrandDeadlines } from './company-brand.jsx';
import { Market, loadMarket } from './company-market.jsx';
import { loadGovernance, governanceAttentionItems, Governance, Compliance, IpInsurance, GovernanceEditor, governanceDraftOut } from './company-governance.jsx';
import { seatsOf, seatPrincipalOf } from '../../../../domain/world/org-seats.js';
import { loadPlatform } from '../platform.js';
import { useWorkbenchBridge } from '../host.jsx';
import { l10n } from '../../i18n.js';
import { bannerColour, bannerPicture, bannerType, hueOf } from '../../picture.js';
import { workbenchSetting } from '../settings-bridge.js';
import { Checkbox, Radio } from '../../../ui/src/components/Checkbox.tsx';
import { Icons } from '../../../ui/src/components/icons.tsx';
import { MarkdownTree } from '../../../ui/src/components/MarkdownTree.tsx';
import { parseMarkdown } from '../../../../domain/world/markdown.js';
import { Team } from './company-people.jsx';
import { orgChart } from '../../../../domain/world/company-people.js';
import { readRelationships } from '../../../../domain/world/relationships.js';
import { pipeline, dealDeadlines, relationshipsByRole, relationshipsFile } from '../../../../domain/world/company-deals.js';
import { addDealOperation, moveDealOperation, setDealProbabilityOperation } from '../../../../domain/world/company-deals-operations.js';
import { waterfall, exitPresets } from '../../../../domain/world/company-waterfall.js';
import { Outline, OrgChart, Ownership, Classes, Waterfall, PipelineBoard, Forecast, Conversion, stageWord, Relationships, Ledger, Timeline, Tiles, Tile, Pill, Empty, Block as ViewBlock } from './company-views.jsx';
import {
    deriveCompanyPulse,
    deriveCompanyMandateRollup,
    deriveCompanyAttentionSummary,
    pulseSeverityCounts,
    topPulseActions,
    MAX_VISIBLE_PULSE_ACTIONS,
    MAX_VISIBLE_MANDATES,
} from './company-pulse.js';
import { useDockPanels, Details } from './company-docks.jsx';
import { field as input, pillButton as btn, pillButtonSmall as small, pillButtonPrimary as primary, area } from '../fields.js';

export { deriveCompanyPulse, deriveCompanyMandateRollup };

const dec = new TextDecoder(), enc = new TextEncoder();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** A listing's `mtime` (milliseconds since the epoch) as the day it changed, in this computer's own day (as today()). */
const dayOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const uuid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
// The company file's own folder is '' (a path from it), never '/'.
const folderOf = ref => (ref ? ref.replace(/\/?$/, '/') : '');
const OFFICE_CODE = codeFile('\\.(page|sheet)', 'i');
const isDocument = p => /\.(pdf|docx?|xlsx?|odt|ods|pptx?|csv|md|txt)$/i.test(p) || OFFICE_CODE.test(p);
const MATTER = codeFile('\\.(case|rfc)', 'i');

// ── the jurisdiction catalog and the chart templates: the folders along the search path, then what ships ────────────
// A person's folder may hold its own `jurisdictions/<code>.json` and `charts/<id>.journal`, and so may a folder above
// it and the user level: the nearest file answers (as a pane's worlds and definitions do, domain/world/catalogs.js
// `searchPath`). The user level is read through its own listing, not as a folder of the drive: the host lists no
// dotfolder of a drive (`hiddenSegments`), so a probe for `.commandagi/jurisdictions` there is a refusal, not a miss.
// What ships (`cloud://home/user-commandagi/global`, through the site's listing) is the last answer.
let shipped = null, userLevel = null;
const levelIndex = level => fetch(`/fs/list/${level}.json`).then(r => r.ok ? r.json() : [], () => []).catch(() => []);
const shippedIndex = () => shipped ??= levelIndex('global');
const userIndex = () => userLevel ??= levelIndex('user');
async function levelText(index, path) {
    const e = (await index()).find(f => f.path === path);
    if (!e) return null;
    const r = await fetch(e.url).catch(() => null);
    return r?.ok ? r.text() : null;
}
/** The folders a person's files are found in, nearest first: the document's folder and each folder above it to its drive's root. */
async function levelDirs(files) {
    if (files.levels) return files.levels;
    const out = ['']; // the document's own folder
    for (let n = 1; n < 64; n++) {
        const rel = '../'.repeat(n);
        if (await files.listFolder(rel) === null) break; // this one is past the drive's root
        out.push(rel);
    }
    return (files.levels = out);
}
/** A catalog file of `path` (`jurisdictions/US-DE.json`) along the search path → `{ text, ref }` (the ref: from the document's folder), or null. */
async function catalogText(files, path) {
    for (const rel of await levelDirs(files)) {
        const text = await files.read(`${rel}${path}`);
        if (text !== null) return { text, ref: `${rel}${path}` };
    }
    const user = await levelText(userIndex, path);
    if (user !== null) return { text: user, ref: `${(await levelDirs(files)).at(-1)}.commandagi/${path}` };
    const text = await levelText(shippedIndex, path);
    return text === null ? null : { text, ref: `cloud://home/user-commandagi/global/${path}` };
}
/** The catalog's file for `code` (`null`: the catalog has none, or the file does not read). */
function jurisdiction(files, code) {
    const key = `jurisdiction:${code}`;
    if (!files.cache.has(key)) files.cache.set(key, catalogText(files, `jurisdictions/${code}.json`).then(f => { try { return f ? JSON.parse(f.text) : null; } catch { return null; } }));
    return files.cache.get(key);
}
/** The catalog files for `codes` and every file above them, code → file (missing ones absent). */
async function catalogFor(files, codes) {
    const out = {};
    for (let c of codes.filter(Boolean)) {
        for (let guard = 0; c && !(c in out) && guard < 8; guard++) {
            const j = await jurisdiction(files, c);
            if (!j) break;
            out[c] = j;
            c = j.parent;
        }
    }
    return out;
}
/** The codes of the catalog along the search path, the user level and what ships, sorted. */
async function catalogCodes(files) {
    const seen = new Set();
    for (const rel of await levelDirs(files)) for (const name of await files.listFolder(`${rel}jurisdictions`).catch(() => []) ?? []) seen.add(/^([^/]+)\.json$/.exec(name)?.[1]);
    for (const f of [...await userIndex(), ...await shippedIndex()]) seen.add(/^jurisdictions\/([^/]+)\.json$/.exec(f.path)?.[1]);
    return [...seen].filter(c => c && c.split('-').length <= 2).sort();
}
/** A new company's chart of accounts: the template `chartId` names, else `generic`, from the nearest folder that has it. → { text, ref } */
async function chartFor(files, chartId) {
    return await catalogText(files, `charts/${chartId}.journal`) ?? await catalogText(files, 'charts/generic.journal') ?? { text: '', ref: null };
}
const chainSafe = (code, cat) => { try { return jurisdictionChain(code, c => cat[c]); } catch { return []; } };

// ── files through the editor's doors (paths from the company file's folder) ─────────────────────────────────────────────
function filesOf(props) {
    const read = async rel => { const b = await props.readSibling(rel).catch(() => null); return b ? dec.decode(b) : null; };
    const write = async (rel, text) => {
        if (!props.writeSibling) throw Error(l10n('workbench.ui.this-folder-is-read-only', 'This folder is read-only'));
        await props.writeSibling(rel, enc.encode(text));
    };
    // The files under the company's folders, as the drive lists them: `{ path, mtime? }` (a host gives a change time).
    const listed = async () => (await props.listFiles('project').catch(() => [])).map(m => ({ path: m.id, ...(m.mtime === undefined ? {} : { mtime: m.mtime }) }));
    const list = async () => (await listed()).map(e => e.path);
    // One folder's file names by a path from the document's folder (`../charts`), null past the drive's root: the walk
    // of the search path (levelDirs). `cache`: what the catalog and the chart templates answered, once a mount.
    const listFolder = async rel => (props.listFolder ? props.listFolder(rel) : null);
    return { read, write, list, listed, listFolder, levels: null, cache: new Map(), writable: !!props.writeSibling, open: rel => props.onOpenPart?.(rel) };
}
/** Write `text` at `rel` unless a file is there already (never over what the person has). → true when written. */
async function writeNew(files, rel, text) {
    if (await files.read(rel) !== null) return false;
    await files.write(rel, text);
    return true;
}
/** The standard's files for a company: a journal from its chart, the OCF folder with its issuer. Existing files stay. */
async function scaffoldStandard(files, company) {
    const s = company.standard, cat = await catalogFor(files, [company.entity?.jurisdiction]), chain = chainSafe(company.entity?.jurisdiction, cat);
    const chartId = chain.map(j => j.chartOfAccounts).find(Boolean) ?? 'generic', currency = chain.map(j => j.currency).find(Boolean) ?? null;
    const { text: chartText, ref: chartFrom } = await chartFor(files, chartId);
    const written = [];
    if (await writeNew(files, s.books, newJournal({ company: company.name, chartId, chartText, from: chartFrom, commodity: currency ? `1,000.00 ${currency}` : null }))) written.push(s.books);
    const cap = folderOf(s.captable), now = new Date().toISOString();
    if (validDate(company.entity?.formed) && await files.read(`${cap}Manifest.ocf.json`) === null)
        for (const [name, text] of Object.entries(newCapTable({ issuer: ocfIssuer({ id: uuid(), company }), asOf: today(), generatedAt: now })))
            if (await writeNew(files, `${cap}${name}`, text)) written.push(`${cap}${name}`);
    return written;
}

/** A company's seats beside its own file (docs/organization.md § people who work in a physical world). */
const SEATS_FILE = 'roles/assignments.csv';

// ── loading what the company points at ──────────────────────────────────────────────────────────────────────────────
/** `declared`: the company as its code declares it; the view computes on its known facts and lists its open ones. */
async function loadView(files, declared, fileName) {
    const company = known(declared), on = today(), s = company.standard?.enabled ? company.standard : null, listed = await files.listed(), all = listed.map(e => e.path);
    const out = { on, problems: [] };
    // People first: they settle the conditions some obligations name.
    if (s?.people) {
        const dir = folderOf(s.people), names = all.filter(p => p.startsWith(dir) && !p.slice(dir.length).includes('/'));
        const cards = [], engagements = [];
        for (const p of names) {
            const t = /\.vcf$/i.test(p) || p.endsWith('.engagement.json') ? await files.read(p) : null;
            if (t === null) continue;
            if (/\.vcf$/i.test(p)) cards.push({ path: p.slice(dir.length), text: t });
            else try { engagements.push({ path: p.slice(dir.length), json: JSON.parse(t) }); } catch (e) { out.problems.push(`${p}: ${e.message}`); }
        }
        out.people = readPeople({ cards, engagements, on });
    }
    const codes = company.entity ? [company.entity.jurisdiction, ...(company.entity.operatesIn ?? [])] : [];
    out.catalog = await catalogFor(files, codes);
    out.chain = company.entity ? chainSafe(company.entity.jurisdiction, out.catalog) : [];
    // What falls due from every source the company names: the catalog, its papers, its own obligations, its IP and
    // policies, and its calendar folder's events, to the end of its horizon (domain/world/company-due.js).
    const calDir = s?.calendar ? folderOf(s.calendar) : null;
    const calendar = calDir === null ? [] : await Promise.all(all.filter(p => p.startsWith(calDir) && /\.ics$/i.test(p)).map(async p => ({ path: p, text: (await files.read(p)) ?? '' })));
    out.deadlines = companyDeadlines({ company, catalog: out.catalog, people: out.people ?? null, on, companyPath: fileName, calendar });
    out.deadlines.due = out.deadlines.due.map(x => x.source === 'papers' ? { ...x, name: paperDeadlineName(x), authority: x.paper } : x);
    out.to = out.deadlines.to;
    // The papers' states read the declared statuses: an unknown one says why.
    out.papers = paperStates(declared, { on });
    // The brands' renewals (each domain's expiry) fall due beside the jurisdictions' obligations.
    out.brands = await loadBrands(files, company, on);
    out.deadlines = withBrandDeadlines(out.deadlines, out.brands);
    if (s?.books) {
        const text = await files.read(s.books);
        if (text !== null) {
            // The journal and the files it includes (include OTHER.journal, from the file that names it).
            const { journal } = await readJournal({ read: p => files.read(p), ref: s.books, text }), fye = company.entity?.fiscalYearEnd || fiscalYearEndOf(out.chain.map(j => j.fiscalYearDefault).find(Boolean)) || '12-31';
            const [fm, fd] = fye.split('-').map(Number), y = +on.slice(0, 4);
            let lastEnd = `${y}-${String(fm).padStart(2, '0')}-${String(fd).padStart(2, '0')}`;
            if (lastEnd >= on) lastEnd = `${y - 1}${lastEnd.slice(4)}`;
            const from = addDays(lastEnd, 1);
            // The journal's own money values its other commodities, at its prices: the place's currency when the
            // journal keeps it (a journal declares its currency first), else its first commodity.
            const currency = out.chain.map(j => j.currency).find(Boolean) ?? null;
            const base = journal.commodities.includes(currency) ? currency : journal.commodities.find(Boolean) ?? currency;
            // Recurring (periodic) entries are a forecast for the year ahead: they never enter a balance.
            out.books = { journal, summary: bookSummary(journal, { from, to: on, base }), from, text, base, recurring: periodicEntries(journal, { from: on, to: addDays(on, 365) }) };
        }
        else out.books = { missing: s.books };
    }
    if (s?.captable) {
        const dir = folderOf(s.captable), mt = await files.read(`${dir}Manifest.ocf.json`);
        if (mt === null) out.cap = { missing: dir };
        else {
            try {
                const manifest = JSON.parse(mt), texts = {}, parsed = {}, md5 = {};
                for (const list of Object.keys(OCF_LISTS))
                    for (const f of manifest[list] ?? []) {
                        const at = String(f.filepath).replace(/^\.\//, ''), t = await files.read(`${dir}${at}`);
                        if (t === null) continue;
                        texts[at] = t; md5[at] = md5Hex(t);
                        try { parsed[at] = JSON.parse(t); } catch { /* reported as not read */ }
                    }
                out.cap = { ...readCapTable({ manifest, files: parsed, md5, on, entity: declared.entity }), dir, texts, manifestText: mt };
                // What the instruments make fall due (company-equity.js): maturities, expiries, the 409A's age.
                out.deadlines.due = [...out.deadlines.due, ...equityDeadlines(out.cap, { from: on, to: out.to })].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
            }
            catch (e) { out.cap = { problems: [e.message], dir }; }
        }
    }
    if (s?.matters) {
        const dir = folderOf(s.matters), found = all.filter(p => p.startsWith(dir) && MATTER.test(p));
        out.matters = [];
        for (const p of found) {
            const t = (await files.read(p)) ?? '';
            let state = 'draft', id = null;
            // A draft in code names its contract id (`<Rfc id>`, `<Case id>`) once it was filed.
            try {
                const declared = t.trim() ? (await runInWorker({ path: p, source: t, inputs: {} })).document : null;
                if (declared?.document?.id) { state = 'filed'; id = declared.document.id; }
            }
            catch { state = 'unreadable'; }
            out.matters.push({ path: p, kind: MATTER.exec(p)[1].toLowerCase(), state, id });
        }
    }
    // Work: the .task.tsx and .project.tsx files under the company's own folders.
    const mine = filesUnder(fileName, company.files, all);
    const tasks = [], code = taskCode();
    let projects = 0, unreadable = 0;
    for (const p of mine.filter(p => CODE_RECORD.test(p))) {
        const t = await files.read(p);
        try {
            const r = await readRecordAt(p, t ?? '', isRecordPath(p, 'task') ? 'task' : 'project', code);
            if (r.kind === 'project') projects++;
            else tasks.push({ path: p, doc: r.doc });
        }
        catch { unreadable++; }
    }
    out.work = { projects, unreadable, ...workSummary(tasks, { now: Date.now() }) };
    // Applications: one folder each under applications/ (docs/capital.md § applications), its README, outcome and the
    // owner's steps, which are tasks of this company already read above.
    const readmes = mine.filter(p => /(^|\/)applications\/[^/]+\/README\.md$/.test(p));
    out.applications = readmes.length ? applicationBoard(await Promise.all(readmes.map(async p => {
        const dir = p.slice(0, -'README.md'.length);
        return { folder: dir.replace(/\/$/, ''), readme: (await files.read(p)) ?? '', outcome: csvObjects((await files.read(`${dir}outcome.csv`)) ?? ''),
            steps: tasks.filter(t => t.path.startsWith(`${dir}owner-steps`)).map(t => ({ path: t.path, title: t.doc.title, status: t.doc.status, dueAt: t.doc.dueAt })) };
    })), on) : null;
    // The company's own documents, the ones changed last first: the listing's time, never a guess (a drive that gives
    // none leaves them in path order).
    const byPath = new Map(listed.map(e => [e.path, e]));
    out.files = { all: mine, documents: mine.filter(p => isDocument(p)), recent: recentFiles(mine.filter(p => isDocument(p)).map(p => byPath.get(p) ?? { path: p })) };
    out.work.all = tasks;
    // The relationships beside the company (docs/outreach.md § relationships): who each deal is with, and who the
    // company stays connected to. The deals are the company's own code (docs/formats.md § companies, "deals").
    const relFile = relationshipsFile(company, all);
    if (relFile) {
        const read = readRelationships((await files.read(relFile)) ?? '');
        out.relationships = read.relationships;
        out.relationshipsDir = relFile.slice(0, relFile.lastIndexOf('/') + 1);
        out.problems.push(...read.problems.map(q => `${relFile}, line ${q.line}: ${q.error}`));
    }
    out.pipeline = pipeline(company, { relationships: out.relationships ?? [], on });
    // The market: the company's opportunities from their three homes and the board of them (./company-market.jsx).
    out.market = await loadMarket({ files, mine, all, view: out, company, fileName });
    out.deadlines.due = [...out.deadlines.due, ...dealDeadlines(company, { from: on, to: out.to, file: String(fileName ?? '').split('/').pop() })].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
    // The org chart: the team's roles, who holds each (the engagements), and the seats of roles/assignments.csv.
    const seatsText = await files.read(`${folderOf((company.files ?? []).find(f => f.endsWith('/')) ?? companyStem(fileName))}${SEATS_FILE}`);
    out.seats = seatsText ? seatsOf(seatsText) : [];
    out.chart = orgChart(company.team ?? { roles: [] }, { engagements: out.people?.engagements ?? [], seats: out.seats });
    const personNames = new Map((out.people?.people ?? []).map(x => [x.path, x.name || x.path]));
    out.nameOf = e => personNames.get(e.personPath) ?? e.person;
    out.registrations = registrationStates(company, { on });
    // Seats, resolutions, the compliance register, IP and policies (./company-governance.jsx).
    out.governance = await loadGovernance({ files, company, fileName, view: out, all, catalogFor });
    // Every fact the files declare unknown, with why: the company's, its people's and its cap table's.
    out.openFacts = [...openFacts(declared), ...(out.people?.openFacts ?? []), ...(out.cap?.openFacts ?? [])];
    return out;
}

// ── every pane on one company reads its files again after a write in any of them ────────────────────────────────────
// The panes of a company tab share this module (one bundle), so a write in the books pane reaches the overview.
const changes = new EventTarget();
const announce = key => { if (key) changes.dispatchEvent(new CustomEvent('company-changed', { detail: key })); };
function useChanged(key, fn) {
    const latest = useRef(fn);
    latest.current = fn;
    useEffect(() => {
        if (!key) return undefined;
        const on = e => { if (e.detail === key) void latest.current(); };
        changes.addEventListener('company-changed', on);
        return () => changes.removeEventListener('company-changed', on);
    }, [key]);
}

// ── small parts ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** A bar's tool: the glyph alone, its words its name and its tooltip (docs/regions.md § toolbars are icons). */
function GlyphButton({ glyph, label, disabled, onClick }) {
    return h('button', { type: 'button', className: 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50', 'aria-label': label, title: label, disabled, onClick }, h(glyph, { className: 'h-4 w-4' }));
}
/** A part of the company in a pane of its own. The pane's title names it, so only its actions head it. */
function Section({ title, action, children }) {
    return h('section', { 'aria-label': title, className: 'flex flex-col gap-8' },
        action ? h('div', { className: 'flex flex-wrap items-center justify-end gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.title-actions', '{title}: actions', { title }) }, action) : null,
        children);
}
/** A titled block inside a part (the overview's "next due", "needs attention"). */
function Block({ title, action, children }) {
    return h('section', { 'aria-label': title, className: 'flex flex-col gap-3' },
        h('div', { className: 'border-line flex items-baseline gap-2 border-b pb-3' }, h('h3', { className: 'text-text-strong text-base font-semibold' }, title), action ? h('span', { className: 'ml-auto' }, action) : null), children);
}
/** A section's quiet text action, at the end of its title's line ("View all"). */
const TextAction = ({ onClick, children }) => h('button', { type: 'button', className: 'text-accent text-sm hover:underline', onClick }, children);
function Field({ label, children }) {
    return h('label', { className: 'text-text-soft flex flex-col gap-1 text-xs' }, label, children);
}
const Muted = ({ children }) => h('p', { className: 'text-muted text-xs' }, children);
const Problems = ({ list }) => list?.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, list.map((p, i) => h('li', { key: i }, typeof p === 'string' ? p
    : p.file ? l10n('workbench.ui.file-line-line-message', '{file}, line {line}: {message}', { file: p.file, line: p.line, message: p.message })
        : l10n('workbench.ui.line-line-message', 'Line {line}: {message}', { line: p.line, message: p.message })))) : null;
const money = o => { const e = Object.entries(o ?? {}).filter(([, q]) => q !== 0n); return e.length ? e.map(([c, q]) => formatAmount(q, c)).join(' · ') : '0'; };
const units = q => formatQuantity(q, 0);
function useAct(setError, after) {
    const [busy, setBusy] = useState(false);
    const act = useCallback(fn => async (...a) => { setBusy(true); setError(null); try { await fn(...a); await after?.(); } catch (e) { setError(e.message); } finally { setBusy(false); } }, [setError, after]);
    return [busy, act];
}
/**
 * The button of a declared operation: it opens the operation's panel in this pane. After a run every pane on the
 * company reads its files again. `ops`: `{ ctx, files, refresh, setError }` (the context `run` gets, from CompanyPart).
 * The panel is the shell's own (`globalThis.commandagiOpPanel`, published by workbench/op-panel.js): this bundle must
 * not hold a copy of that module, which keeps each pane's panels.
 */
function OpButton({ op, ops, pick, initial, onDone }) {
    const open = e => {
        const anchor = e.currentTarget, shell = globalThis.commandagiOpPanel;
        void shell.openOperation(shell.paneOf(anchor), op, ops.ctx, { messages: COMPANY_MESSAGES, pick, initial, anchor, onDone: result => { ops.refresh(); onDone?.(result); } }).catch(err => ops.setError(err.message));
    };
    return h('button', { type: 'button', className: btn, disabled: !ops.files.writable, 'data-operation-open': op.id, onClick: open }, `${l10n(op.label, COMPANY_MESSAGES.operations[op.id].label)}…`);
}
/** A declared operation's tool in a pane's bar: its glyph, its label the tooltip (docs/regions.md § toolbars are icons). */
function OpGlyph({ op, ops, glyph, pick, initial, onDone }) {
    const open = e => {
        const anchor = e.currentTarget, shell = globalThis.commandagiOpPanel;
        void shell.openOperation(shell.paneOf(anchor), op, ops.ctx, { messages: COMPANY_MESSAGES, pick, initial, anchor, onDone: result => { ops.refresh(); onDone?.(result); } }).catch(err => ops.setError(err.message));
    };
    return h('span', { 'data-operation-open': op.id, className: 'inline-flex' }, h(GlyphButton, { glyph, label: `${l10n(op.label, COMPANY_MESSAGES.operations[op.id].label)}…`, disabled: !ops.files.writable, onClick: open }));
}
/** A part the standard keeps, while the standard is off. */
function StandardOff({ title, enable, enabling, files }) {
    return h(Section, { title },
        h(Muted, null, l10n('workbench.ui.the-standard-is-off-this-part', 'The standard is off, so this part is not kept.')),
        h('div', null, h('button', { type: 'button', className: btn, disabled: enabling || !files.writable, onClick: enable }, l10n('workbench.ui.turn-on-the-standard', 'Turn on the standard'))));
}
/** A ref from folder `from` to `to` (both paths from one folder). */
const refBetween = (from, to) => {
    const a = from ? from.split('/') : [], b = to ? to.split('/') : [];
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
};

// ── a new company, or one imported from a folder of documents: steps, then one write ─────────────────────────────────
/** The catalog's jurisdictions that match `q` (code or name), best first. */
function matching(list, q) {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    const rank = j => { const c = j.code.toLowerCase(), n = j.name.toLowerCase(); return c === s ? 0 : c.startsWith(s) ? 1 : n.startsWith(s) ? 2 : n.includes(s) || c.includes(s) ? 3 : 9; };
    return list.map(j => [rank(j), j]).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0] || a[1].code.localeCompare(b[1].code)).slice(0, 6).map(([, j]) => j);
}
/** Search over the jurisdiction catalog: type a name or a code, move with the arrows, Enter picks. */
function JurisdictionSearch({ catalog, code, onPick }) {
    const picked = catalog.find(j => j.code === code);
    const [q, setQ] = useState(picked ? `${picked.name} (${picked.code})` : code);
    const [active, setActive] = useState(0);
    const label = j => `${j.name} (${j.code})`;
    const open = picked ? q !== label(picked) : !code || q !== code;
    const found = open ? matching(catalog, q) : [];
    const typedCode = /^[a-z]{2}(-[a-z0-9]{1,6}){0,2}$/i.test(q.trim()) ? q.trim().toUpperCase() : null;
    const pick = j => { onPick(j.code); setQ(label(j)); setActive(0); };
    const onKey = e => {
        if (!open) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(a + 1, found.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
        // Enter picks the highlighted place (or a code typed in full); with nothing to pick it goes to the next step.
        else if (e.key === 'Enter' && found[active]) { e.preventDefault(); pick(found[active]); }
        else if (e.key === 'Enter' && typedCode && typedCode !== code) { e.preventDefault(); onPick(typedCode); setQ(typedCode); }
    };
    return h('div', { className: 'flex flex-col gap-1' },
        h(Field, { label: l10n('workbench.ui.jurisdiction-of-formation', 'Jurisdiction of formation') },
            h('input', { className: input, role: 'combobox', 'aria-expanded': open && found.length > 0, 'aria-controls': 'company-jurisdiction-list', value: q, autoFocus: true, placeholder: l10n('workbench.ui.search-a-place-or-a-code', 'Search a place or a code'), onKeyDown: onKey, onChange: e => { setQ(e.target.value); setActive(0); if (code) onPick(''); } })),
        open && found.length ? h('ul', { id: 'company-jurisdiction-list', role: 'listbox', 'aria-label': l10n('workbench.ui.jurisdictions', 'Jurisdictions'), className: 'border-line divide-line-soft flex flex-col divide-y border-y text-sm' },
            found.map((j, i) => h('li', { key: j.code, role: 'option', 'aria-selected': i === active, className: `flex cursor-pointer justify-between gap-2 px-1 py-2 ${i === active ? 'bg-panel text-text-strong' : ''}`, onMouseDown: e => { e.preventDefault(); pick(j); } }, // i18n-ignore: Tailwind classes
                h('span', null, j.name), h('span', { className: 'text-muted tabular-nums text-xs' }, j.code)))) : null,
        open && !found.length && q.trim() ? h(Muted, null, typedCode
            ? l10n('workbench.ui.the-catalog-has-no-file-for-enter', 'The catalog has no file for {code}. Enter uses it anyway, and nothing will be known to be due there.', { code: typedCode })
            : l10n('workbench.ui.no-place-in-the-catalog-matches', 'No place in the catalog matches.')) : null,
        code && !picked ? h(Muted, null, l10n('workbench.ui.the-catalog-has-no-file-for', 'The catalog has no file for {code}: nothing will be known to be due there.', { code })) : null);
}
/**
 * The steps of a new company (`create`) or an import (`import`): 1 the name and where its file goes (an import: the
 * folder of its documents first), 2 the entity, 3 the standard and what it writes, 4 a review. Only "create" writes:
 * the standard's files (when on), then the .company.tsx. An untitled document is named here (`nameDocument(path)`); an empty
 * file opened in a pane keeps its name and place.
 */
function Wizard({ props, files, save }) {
    const named = !props.untitled;
    const [mode, setMode] = useState('create');
    const [step, setStep] = useState(0);
    const [name, setName] = useState(named ? companyStem(props.fileName) : '');
    const [place, setPlace] = useState('');
    const [docs, setDocs] = useState('');
    const [code, setCode] = useState('');
    const [form, setForm] = useState('');
    const [formed, setFormed] = useState(today());
    const [standard, setStandard] = useState(true);
    const [all, setAll] = useState(null);
    const [catalog, setCatalog] = useState([]);
    const [forms, setForms] = useState([]);
    const [chart, setChart] = useState('generic');
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const root = useRef(null);
    useEffect(() => {
        void files.list().then(setAll, () => setAll([]));
        void catalogCodes(files).then(codes => Promise.all(codes.map(async c => ({ code: c, name: (await jurisdiction(files, c))?.name ?? c })))).then(setCatalog);
    }, []);
    useEffect(() => {
        let gone = false;
        void (async () => {
            const cat = code ? await catalogFor(files, [code]) : {}, chain = chainSafe(code, cat), seen = new Set(), list = [];
            for (const j of chain) for (const f of j.entityForms ?? []) if (!seen.has(f.id)) { seen.add(f.id); list.push({ id: f.id, name: f.name }); }
            if (gone) return;
            setForms(list);
            setForm(f => list.some(x => x.id === f) || !list.length ? f : list[0].id);
            setChart(chain.map(j => j.chartOfAccounts).find(Boolean) ?? 'generic');
        })();
        return () => { gone = true; };
    }, [code]);
    // While it writes, Escape does not close the dialog around it (app.js startInDialog).
    useEffect(() => { const d = root.current?.closest('dialog'); if (d) { if (busy) d.dataset.busy = '1'; else delete d.dataset.busy; } }, [busy]);
    const folders = useMemo(() => [...new Set((all ?? []).flatMap(p => { const parts = p.split('/').slice(0, -1); return parts.map((_, i) => parts.slice(0, i + 1).join('/')); }))].filter(f => !f.split('/').some(s => s.startsWith('.'))).sort(), [all]);
    const found = mode === 'import' && docs ? (all ?? []).filter(p => p.startsWith(`${docs}/`)) : [];
    const stem = name.trim(), filePath = named ? props.fileName : place ? `${place}/${stem}.company.tsx` : `${stem}.company.tsx`;
    const base = mode === 'import' ? `${refBetween(named ? '' : place, docs)}/` : `${stem}/`;
    const steps = [mode === 'import' ? l10n('workbench.ui.documents', 'Documents') : l10n('workbench.ui.name', 'Name'), l10n('workbench.ui.entity', 'Entity'), l10n('workbench.ui.standard', 'Standard'), l10n('workbench.ui.review', 'Review')];
    const pickMode = m => { setMode(m); setStandard(m === 'create'); setStep(0); setError(null); };
    const pickDocs = d => { setDocs(d); if (d && !name.trim()) setName(d.split('/').pop()); };
    /** What stops the person at this step, or null. */
    const problem = () => {
        if (step !== 0) return null;
        if (mode === 'import' && !docs) return l10n('workbench.ui.choose-the-folder-of-its-documents', 'Choose the folder of its documents');
        if (!stem) return l10n('workbench.ui.give-the-company-a-name', 'Give the company a name');
        if (/[\\/]/.test(stem) || stem.startsWith('.')) return l10n('workbench.ui.a-name-without-slashes-that-does', 'A name without slashes that does not start with a dot');
        if (!named && (all ?? []).includes(filePath)) return l10n('workbench.ui.path-is-there-already-choose-another', '{path} is there already: choose another name or folder', { path: filePath });
        return null;
    };
    const create = async () => {
        setBusy(true); setError(null);
        try {
            const fileName = named ? props.fileName : await props.nameDocument(filePath);
            if (!fileName) return;
            const company = newCompany({ name: stem, fileName, jurisdiction: code || null, form: code ? form.trim() || null : null, formed: code && validDate(formed) ? formed : null, standard, folder: mode === 'import' ? base : null });
            const bad = validateCompany(company);
            if (bad.length) throw Error(bad.join(' '));
            if (standard) await scaffoldStandard(files, company);
            await save(company);
        }
        catch (e) { setError(e.message); }
        finally { setBusy(false); }
    };
    const next = e => {
        e?.preventDefault();
        const p = problem();
        if (p) return void setError(p);
        setError(null);
        if (step < 3) setStep(step + 1);
        else void create();
    };
    const writes = standard ? [
        [`${base}books/main.journal`, l10n('workbench.ui.books-from-the-chart-chart', 'Books, from the {chart} chart', { chart })],
        ...(code && validDate(formed) ? [[`${base}captable/`, l10n('workbench.ui.cap-table-open-cap-table-format', 'Cap table (Open Cap Table Format)')]] : []),
        [`${base}people/`, l10n('workbench.ui.people', 'People')],
        [`${base}calendar/filings/`, l10n('workbench.ui.filing-calendar', 'Filing calendar')],
        [`${base}legal/`, l10n('workbench.ui.matters', 'Matters')]] : [];
    const entityLine = code ? [forms.find(f => f.id === form)?.name ?? form, catalog.find(j => j.code === code)?.name ?? code, validDate(formed) ? l10n('workbench.ui.formed-date', 'Formed {date}', { date: formed }) : null].filter(Boolean).join(' · ') : l10n('workbench.ui.none-yet-2', 'None yet');
    const body = [
        // 1. name and place (an import: its documents first)
        () => h('div', { className: 'flex flex-col gap-3' },
            h('div', { role: 'tablist', 'aria-label': l10n('workbench.ui.how-it-starts', 'How it starts'), className: 'flex gap-1' },
                h('button', { type: 'button', role: 'tab', 'aria-selected': mode === 'create', className: mode === 'create' ? primary : btn, onClick: () => pickMode('create') }, l10n('workbench.ui.new', 'New')),
                h('button', { type: 'button', role: 'tab', 'aria-selected': mode === 'import', className: mode === 'import' ? primary : btn, onClick: () => pickMode('import') }, l10n('workbench.ui.import-from-a-folder', 'Import from a folder'))),
            mode === 'import' ? h(Field, { label: l10n('workbench.ui.folder-of-its-documents', 'Folder of its documents') },
                h('select', { className: input, value: docs, autoFocus: true, onChange: e => pickDocs(e.target.value) }, h('option', { value: '' }, '—'), folders.map(f => h('option', { key: f, value: f }, f)))) : null,
            mode === 'import' && docs ? h('div', { 'aria-label': l10n('workbench.ui.found', 'Found'), className: 'flex flex-col gap-1' },
                h(Muted, null, l10n('workbench.ui.found-count-files-of-them-documents', 'Found {count, plural, one {# file} other {# files}}, {documents} of them documents', { count: found.length, documents: found.filter(p => isDocument(p)).length })),
                found.length ? h('ul', { className: 'text-text-soft text-xs' }, found.slice(0, 6).map(p => h('li', { key: p, className: 'truncate' }, p.slice(docs.length + 1)))) : null) : null,
            h(Field, { label: l10n('workbench.ui.company-name', 'Company name') }, h('input', { className: input, value: name, autoFocus: mode === 'create', onChange: e => setName(e.target.value) })),
            named ? null : h(Field, { label: l10n('workbench.ui.goes-in', 'Goes in') },
                h('select', { className: input, value: place, onChange: e => setPlace(e.target.value) }, h('option', { value: '' }, l10n('workbench.ui.this-folder', 'This folder')), folders.map(f => h('option', { key: f, value: f }, f)))),
            stem ? h(Muted, null, l10n('workbench.ui.the-file-is-path-its-files', 'The file is {path}. Its files are in {base}.', { path: filePath, base })) : null),
        // 2. the entity
        () => h('div', { className: 'flex flex-col gap-3' },
            h(JurisdictionSearch, { catalog, code, onPick: setCode }),
            code ? h(Field, { label: l10n('workbench.ui.entity-form', 'Entity form') },
                forms.length ? h('select', { className: input, value: form, onChange: e => setForm(e.target.value) }, forms.map(f => h('option', { key: f.id, value: f.id }, `${f.name} (${f.id})`)))
                    : h('input', { className: input, value: form, onChange: e => setForm(e.target.value) })) : null,
            code ? h(Field, { label: l10n('workbench.ui.formed-on', 'Formed on') }, h('input', { className: input, type: 'date', value: formed, onChange: e => setFormed(e.target.value) })) : null,
            !code ? h(Muted, null, l10n('workbench.ui.no-jurisdiction-yet-nothing-is-known', 'No jurisdiction yet: nothing is known to be due. You can add it later.')) : null),
        // 3. the standard
        () => h('div', { className: 'flex flex-col gap-3' },
            mode === 'create'
                ? h('label', { className: 'flex items-center gap-2 text-sm' }, h(Checkbox, { checked: standard, autoFocus: true, onChange: e => setStandard(e.target.checked) }), l10n('workbench.ui.keep-the-standard-files', 'Keep the standard files'))
                : h('fieldset', { className: 'flex flex-col gap-1 text-sm' },
                    h('legend', { className: 'text-text-soft mb-1 text-xs' }, l10n('workbench.ui.turn-on-the-standard-its-documents', 'Turn on the standard? Its documents stay as they are.')),
                    h('label', { className: 'flex items-center gap-2' }, h(Radio, { name: 'standard', checked: !standard, autoFocus: true, onChange: () => setStandard(false) }), l10n('workbench.ui.no-only-point-at-the-documents', 'No, only point at the documents')),
                    h('label', { className: 'flex items-center gap-2' }, h(Radio, { name: 'standard', checked: standard, onChange: () => setStandard(true) }), l10n('workbench.ui.yes-add-the-standard-files', 'Yes, add the standard files'))),
            standard && !(code && validDate(formed)) ? h(Muted, null, l10n('workbench.ui.set-the-formation-date', 'Set the formation date to create the cap table.')) : null,
            standard ? h('ul', { 'aria-label': l10n('workbench.ui.it-writes', 'It writes'), className: 'flex flex-col gap-0.5 text-xs' }, writes.map(([p, what]) => h('li', { key: p, className: 'flex justify-between gap-3' }, h('span', { className: 'truncate' }, p), h('span', { className: 'text-muted shrink-0' }, what))))
                : h(Muted, null, l10n('workbench.ui.only-the-company-file-is-written', 'Only the company file is written. It points at {base}.', { base }))),
        // 4. review
        () => h('dl', { 'aria-label': l10n('workbench.ui.review', 'Review'), className: 'grid gap-x-4 gap-y-1 text-sm', style: { gridTemplateColumns: 'auto 1fr' } },
            ...[[l10n('workbench.ui.company', 'Company'), stem], [l10n('workbench.ui.file', 'File'), filePath], [l10n('workbench.ui.entity', 'Entity'), entityLine],
                [l10n('workbench.ui.standard', 'Standard'), standard ? l10n('workbench.ui.on-count-files-and-folders', 'On: {count} files and folders', { count: writes.length }) : l10n('workbench.ui.off', 'Off')], ...(mode === 'import' ? [[l10n('workbench.ui.documents', 'Documents'), base]] : [])]
                .flatMap(([k, v]) => [h('dt', { key: `${k}:k`, className: 'text-muted text-xs leading-5' }, k), h('dd', { key: `${k}:v`, className: 'min-w-0 break-words' }, v)]))
    ][step];
    // Enter in a field goes to the next step (a select keeps Enter for its own list), so every step is done from the
    // keyboard. The search over the catalog takes Enter first when it has a place to pick.
    const onKeyDown = e => { if (e.key === 'Enter' && !e.defaultPrevented && e.target.tagName === 'INPUT' && !['button', 'submit'].includes(e.target.type)) next(e); };
    return h('form', { ref: root, onSubmit: next, onKeyDown, className: 'flex flex-col gap-4 p-5', style: { maxHeight: 'min(80vh, 640px)', overflow: 'auto' }, 'aria-label': mode === 'create' ? l10n('workbench.ui.new-company', 'New company') : l10n('workbench.ui.import-a-company', 'Import a company') },
        h('div', { className: 'flex flex-col gap-2' },
            h('h1', { className: 'text-text-strong text-base font-semibold' }, mode === 'create' ? l10n('workbench.ui.new-company', 'New company') : l10n('workbench.ui.import-a-company', 'Import a company')),
            h('ol', { className: 'text-muted flex flex-wrap gap-3 text-xs', 'aria-label': l10n('workbench.ui.steps', 'Steps') }, steps.map((s, i) => h('li', { key: s, 'aria-current': i === step ? 'step' : undefined, className: i === step ? 'text-text-strong font-medium' : i < step ? 'text-text-soft' : '' }, `${i + 1} ${s}`)))), // i18n-ignore: a step's number and name
        body(),
        error ? h('p', { role: 'alert', className: 'text-bad text-sm' }, error) : null,
        !files.writable ? h(Muted, null, l10n('workbench.ui.this-folder-is-read-only', 'This folder is read-only')) : null,
        h('div', { className: 'flex flex-wrap items-center justify-end gap-2' },
            h('button', { type: 'button', className: `${btn} mr-auto`, disabled: busy, onClick: () => props.onClose?.() }, l10n('workbench.ui.cancel', 'Cancel')),
            step > 0 ? h('button', { type: 'button', className: btn, disabled: busy, onClick: () => { setError(null); setStep(step - 1); } }, l10n('workbench.ui.back', 'Back')) : null,
            h('button', { type: 'submit', className: primary, disabled: busy || all === null || (step === 3 && !files.writable) }, step < 3 ? l10n('workbench.ui.next', 'Next') : mode === 'create' ? l10n('workbench.ui.create-company', 'Create company') : l10n('workbench.ui.import-company', 'Import company'))));
}

// ── the overview: who the company is, the figures that matter, what needs attention, and the commands ───────────────
/** The address of the opened file, for a directive to an agent (the editor's source id is `<drive>:<path>`). */
const addressOf = props => { const id = String(props.source?.id ?? ''), i = id.lastIndexOf(':'); return i > 0 ? `${id.slice(0, i)}/${id.slice(i + 1)}` : props.fileName; };
/** What needs a person: unknowns, renewals, overdue work, drafts and what the files could not say. */
function attentionOf(view, company) {
    const out = [], d = view.deadlines;
    if (!company.entity) out.push({ tone: 'warn', text: l10n('workbench.ui.no-entity-recorded-the-catalog-says', 'No entity recorded: the jurisdiction catalog says nothing is due.') });
    for (const f of view.openFacts ?? []) out.push({ tone: 'warn', text: l10n('workbench.ui.path-unknown-why', '{path}: unknown, {why}', { path: f.path, why: f.why }) });
    for (const x of d.unknown) out.push({ tone: 'warn', text: `${x.name} (${x.jurisdiction}): ${x.why}` });
    const seen = new Set();
    for (const x of d.due.filter(x => x.applies === 'unknown')) if (!seen.has(x.key)) { seen.add(x.key); out.push({ tone: 'warn', text: l10n('workbench.ui.name-jurisdiction-applies-unknown-why', '{name} ({jurisdiction}): applies unknown, {why}', { name: x.name, jurisdiction: x.jurisdiction, why: x.why }) }); }
    for (const r of view.registrations.filter(r => r.state === 'expired' || r.state === 'expiring'))
        out.push({ tone: r.state === 'expired' ? 'bad' : 'warn', text: r.state === 'expired' ? l10n('workbench.ui.kind-id-expired-on-date', '{kind} {id} expired on {date}', { kind: r.kind, id: r.id ?? '', date: r.expires }) : l10n('workbench.ui.kind-id-expires-on-date', '{kind} {id} expires on {date}', { kind: r.kind, id: r.id ?? '', date: r.expires }) });
    if (view.work.overdue) out.push({ tone: 'bad', text: l10n('workbench.ui.count-tasks-are-overdue', '{count, plural, one {# task is overdue} other {# tasks are overdue}}', { count: view.work.overdue }), section: 'initiatives' });
    for (const x of (view.pipeline?.deals ?? []).filter(x => x.late)) out.push({ tone: 'warn', text: l10n('workbench.ui.deal-is-past-its-expected-close', '{title} is past its expected close ({date})', { title: x.title, date: x.expected }), section: 'deals' });
    for (const m of (view.matters ?? []).filter(m => m.state !== 'filed')) out.push({ text: l10n('workbench.ui.name-is-a-draft-not-filed', '{name} is a draft, not filed', { name: m.path.split('/').pop() }), open: m.path });
    const unread = (view.books?.journal?.problems?.length ?? 0) + (view.cap?.problems?.length ?? 0) + (view.cap?.notApplied?.length ?? 0) + view.problems.length + (company.entity ? d.problems.length : 0);
    if (unread) out.push({ tone: 'warn', text: l10n('workbench.ui.count-problems-in-the-files', '{count, plural, one {# problem in the files} other {# problems in the files}}: see books, cap table and deadlines', { count: unread }) });
    if (view.books?.missing) out.push({ tone: 'warn', text: l10n('workbench.ui.no-journal-at-path-yet', 'No journal at {path} yet.', { path: view.books.missing }) });
    for (const x of view.papers ?? []) for (const q of x.problems) out.push({ tone: 'warn', text: `${x.title || x.file}: ${paperProblem(q)}`, open: x.file });
    // Where the company operates and has not qualified: the formation plan's qualification steps still to do.
    for (const s of formationPlan(company, view.catalog ?? {}).steps.filter(s => s.stage === 'qualification' && (s.state === 'todo' || s.state === 'unknown')))
        out.push({ tone: 'warn', text: l10n('workbench.ui.operates-in-place-no-qualification-recorded', 'Operates in {place}: no qualification there is recorded (see filings)', { place: s.jurisdictionName ?? s.jurisdiction }), section: 'filings' });
    if (!company.standard?.enabled) out.push({ text: l10n('workbench.ui.the-standard-is-off-books-cap', 'The standard is off: books, cap table and people are not read. The company is its documents.') });
    out.push(...governanceAttentionItems(view.governance));
    return out;
}
const PULSE_SEVERITY_ORDER = ['halt', 'escalate', 'warn', 'info'];
const PULSE_BADGE_CLASSES = {
    halt: 'bg-bad/20 text-bad font-semibold',
    escalate: 'bg-bad/10 text-bad',
    warn: 'bg-warn/15 text-warn',
    info: 'bg-accent/15 text-accent',
}; // i18n-ignore: Tailwind classes
const pulseSeverityWord = s => ({
    halt: l10n('workbench.ui.pulse-halt', 'halt'),
    escalate: l10n('workbench.ui.pulse-escalate', 'escalate'),
    warn: l10n('workbench.ui.pulse-warn', 'warn'),
    info: l10n('workbench.ui.pulse-info', 'info'),
}[s] ?? s);
const PulseBadge = ({ severity }) => h('span', {
    className: `rounded-pill shrink-0 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${PULSE_BADGE_CLASSES[severity] ?? 'bg-panel-2 text-text-soft'}`,
    'data-pulse-severity': severity,
}, pulseSeverityWord(severity));

/** Compact live governance health strip computed purely from already-loaded company data. */
function BusinessPulseStrip({ pulse }) {
    if (!pulse) return null;
    const actions = Array.isArray(pulse.actions) ? pulse.actions : [];
    const counts = pulseSeverityCounts(pulse);
    const top = topPulseActions(pulse, MAX_VISIBLE_PULSE_ACTIONS);
    const hiddenCount = actions.length - top.length;
    return h('section', {
        'aria-label': l10n('workbench.ui.business-pulse', 'Business pulse'),
        'data-business-pulse': '',
        className: 'border-line bg-panel/50 flex flex-col gap-2 rounded-lg border px-4 py-2.5 text-xs',
    },
        h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('span', { className: 'text-text-strong font-semibold' }, l10n('workbench.ui.business-pulse', 'Business pulse')),
            actions.length === 0
                ? h(Pill, { tone: 'ok' }, l10n('workbench.ui.all-clear', 'All clear'))
                : PULSE_SEVERITY_ORDER.filter(sev => counts[sev] > 0).map(sev =>
                    h('span', {
                        key: sev,
                        className: `rounded-pill inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium tabular-nums ${PULSE_BADGE_CLASSES[sev]}`,
                        'data-pulse-count': sev,
                    }, `${counts[sev]} ${pulseSeverityWord(sev)}`)),
            hiddenCount > 0 ? h('span', { className: 'text-muted ml-auto tabular-nums' },
                l10n('workbench.ui.showing-top-count-of-total', 'Showing top {shown} of {total}', { shown: top.length, total: actions.length })) : null),
        top.length > 0 ? h('ul', { className: 'divide-line-soft flex flex-col divide-y', 'data-pulse-actions': '' },
            top.map((action, i) => h('li', {
                key: action.key ?? `${action.kind}:${i}`,
                className: 'flex min-w-0 items-center gap-2 py-1.5',
                'data-pulse-action': action.kind,
            },
                h(PulseBadge, { severity: action.severity }),
                h('span', { className: 'text-muted shrink-0 font-mono text-[11px]' }, action.kind),
                h('span', { className: 'text-text-soft min-w-0 truncate', title: action.title }, action.title)))) : null);
}

/** Compact mandate rollup summary rendered purely from already-loaded company objectives/initiatives. */
function MandateRollupStrip({ rollup, attentionSummary }) {
    const groups = Array.isArray(rollup) ? rollup : [];
    const totalCount = attentionSummary?.totalCount ?? groups.reduce((sum, g) => sum + (g.totalCount ?? 0), 0);
    if (groups.length === 0 || (groups.length === 1 && totalCount <= 1)) return null;
    const attentionMandates = groups.filter(g => g.needsAttentionCount > 0).length;
    const foldedCount = attentionSummary?.foldedCount ?? 0;
    const visible = groups.slice(0, MAX_VISIBLE_MANDATES);
    const hiddenMandates = groups.length - visible.length;
    return h('section', {
        'aria-label': l10n('workbench.ui.mandate-rollup', 'Mandates'),
        'data-mandate-rollup': '',
        className: 'border-line bg-panel/50 flex flex-col gap-2 rounded-lg border px-4 py-2.5 text-xs',
    },
        h('div', { className: 'flex flex-wrap items-center gap-2' },
            h('span', { className: 'text-text-strong font-semibold' }, l10n('workbench.ui.mandate-rollup', 'Mandates')),
            h('span', { className: 'text-muted tabular-nums' },
                l10n('workbench.ui.mandates-summary-counts', '{mandates, plural, one {# mandate} other {# mandates}} · {objectives, plural, one {# objective} other {# objectives}}', { mandates: groups.length, objectives: totalCount })),
            attentionMandates > 0
                ? h('span', { className: 'rounded-pill bg-warn/15 text-warn inline-flex items-center px-2 py-0.5 text-[10px] font-medium tabular-nums', 'data-mandates-needing-attention': attentionMandates },
                    l10n('workbench.ui.mandates-need-attention', '{count} need attention', { count: attentionMandates }))
                : h(Pill, { tone: 'ok' }, l10n('workbench.ui.all-clear', 'All clear')),
            foldedCount > 0
                ? h('span', { className: 'text-muted ml-auto tabular-nums', 'data-mandates-folded': foldedCount },
                    l10n('workbench.ui.healthy-items-folded', '+{count} healthy folded', { count: foldedCount }))
                : null),
        h('ul', { className: 'divide-line-soft flex flex-col divide-y', 'data-mandate-rows': '' },
            visible.map(group => h('li', {
                key: group.mandateId ?? '__unassigned__',
                className: 'flex min-w-0 items-center gap-2 py-1.5',
                'data-mandate-id': group.mandateId ?? 'unassigned',
                'data-mandate-attention': group.needsAttentionCount,
            },
                h('span', { className: 'text-text-strong min-w-0 truncate font-medium', title: group.mandateTitle }, group.mandateTitle),
                group.needsAttentionCount > 0
                    ? h('span', { className: 'rounded-pill bg-warn/15 text-warn ml-auto shrink-0 px-2 py-0.5 text-[10px] font-medium tabular-nums' },
                        l10n('workbench.ui.mandate-attention-count', '{count} flagged', { count: group.needsAttentionCount }))
                    : h('span', { className: 'text-muted ml-auto shrink-0 tabular-nums' },
                        l10n('workbench.ui.mandate-clear', 'Clear')),
                h('span', { className: 'text-muted shrink-0 tabular-nums' },
                    `${group.totalCount}`)))),
        hiddenMandates > 0 ? h('p', { className: 'text-muted tabular-nums' },
            l10n('workbench.ui.more-mandates-count', '+{count} more mandates', { count: hiddenMandates })) : null);
}

const tone = { warn: 'text-warn', bad: 'text-bad' };
/** The figures an executive reads first, one tile a section; a figure the files do not give is unknown. */
function Figures({ view, company, go }) {
    const s = view.books?.summary, unknownWord = l10n('workbench.ui.unknown', 'Unknown');
    const active = view.people?.engagements?.length ?? null, open = view.chart.rows.reduce((a, r) => a + r.open, 0), roles = view.chart.rows.length;
    const pipe = view.pipeline, openTotals = pipe ? Object.entries(pipe.open.totals.by).map(([c, q]) => formatAmount(q, c)).join(' · ') : '';
    const next = view.deadlines.due[0] ?? null;
    return h(Tiles, { columns: 2 },
        h(Tile, { label: l10n('workbench.ui.people', 'People'), value: company.standard?.people ? String(active ?? 0) : unknownWord, tone: company.standard?.people ? null : 'unknown', note: roles ? l10n('workbench.ui.roles-count-open-count', '{roles, plural, one {# role} other {# roles}}, {open} open', { roles, open }) : l10n('workbench.ui.no-team-declared', 'No team declared'), onClick: () => go('people') }),
        h(Tile, { label: l10n('workbench.ui.cap-table', 'Cap table'), value: view.cap?.holders ? String(view.cap.holders.length) : unknownWord, tone: view.cap?.holders ? null : 'unknown', note: view.cap?.totals ? l10n('workbench.ui.holders-fd-fully-diluted', 'Holders · {fd} fully diluted', { fd: formatQuantity(view.cap.totals.fullyDiluted, 0) }) : l10n('workbench.ui.no-cap-table-read', 'No cap table read'), onClick: () => go('captable') }),
        h(Tile, { label: l10n('workbench.ui.deals', 'Deals'), value: String(pipe?.open.count ?? 0), note: openTotals ? l10n('workbench.ui.open-worth-total', 'Open, worth {total}', { total: openTotals }) : l10n('workbench.ui.open-no-value-stated', 'Open, no value stated'), tone: pipe?.deals.some(d => d.late) ? 'warn' : null, onClick: () => go('deals') }),
        h(Tile, { label: l10n('workbench.ui.cash', 'Cash'), value: s ? (Object.keys(s.cash).length ? Object.entries(s.cash).map(([c, q]) => formatAmount(q, c, 0)).join(' · ') : '0') : unknownWord, tone: s ? null : 'unknown', note: s ? l10n('workbench.ui.net-income-this-year-amount', 'Net income this year {amount}', { amount: Object.keys(s.netIncome).length ? Object.entries(s.netIncome).map(([c, q]) => formatAmount(q, c, 0)).join(' · ') : '0' }) : l10n('workbench.ui.no-journal-read', 'No journal read'), onClick: () => go('books') }),
        h(Tile, { label: l10n('workbench.ui.next-due', 'Next due'), value: next ? next.date : '—', note: next ? next.name : l10n('workbench.ui.nothing-known-in-the-next-year', 'Nothing known in the next year'), tone: next?.applies === 'unknown' ? 'warn' : null, onClick: () => go('deadlines') }),
        h(Tile, { label: l10n('workbench.ui.tasks', 'Tasks'), value: String(view.work.open), note: l10n('workbench.ui.open-overdue-projects', '{overdue} overdue · {projects} projects', { overdue: view.work.overdue, projects: view.work.projects }), tone: view.work.overdue ? 'bad' : null, onClick: () => go('initiatives') }),
        h(Tile, { label: l10n('workbench.ui.documents', 'Documents'), value: String((view.papers ?? []).length), note: l10n('workbench.ui.count-in-review-or-draft', '{count} in review or draft', { count: (view.papers ?? []).filter(x => ['draft', 'review'].includes(x.state)).length }), onClick: () => go('papers') }),
        h(Tile, { label: l10n('workbench.ui.brands', 'Brands'), value: String(view.brands?.brands.length ?? 0), note: view.brands?.brands.length ? l10n('workbench.ui.count-domains', '{count, plural, one {# domain} other {# domains}}', { count: view.brands.brands.reduce((a, b) => a + b.doc.domains.length, 0) }) : l10n('workbench.ui.none-named', 'None named'), onClick: () => go('brand') }));
}
/**
 * The company's banner, as a profile's: its lower edge passes through the middle of the mark. It is what the file names
 * (`<Company banner>`: a colour, or a ref to a picture read through the editor's door); a file that names none, or a
 * picture that cannot be read, has the colour the company's name gives. It is edited in the company's form.
 */
function Banner({ company, props }) {
    const colour = bannerColour(company.banner), ref = bannerPicture(company.banner), at = ref ? resolveRef(props.fileName, ref)?.path ?? null : null;
    const [url, setUrl] = useState(null);
    useEffect(() => {
        let live = true, made = null;
        const type = at ? bannerType(at) : null;
        setUrl(null);
        if (type && props.readSibling) void props.readSibling(at).then(b => { if (live && b) setUrl(made = URL.createObjectURL(new Blob([b], { type }))); }, () => { });
        return () => { live = false; if (made) URL.revokeObjectURL(made); };
    }, [at, props.readSibling]);
    const picture = 'center / cover no-repeat url(' + JSON.stringify(url) + ')'; // i18n-ignore: CSS
    const style = url ? { background: picture } : colour ? { background: colour } : { '--ds-hue': hueOf(company.name) };
    return h('div', { 'data-company-banner': url ? 'picture' : colour ? 'colour' : 'derived', 'aria-hidden': true }, h('div', { className: 'profile-banner', style }), h('div', { className: 'profile-mark' }, initialsOf(company.name)));
}
/** A name's first letters (at most two), for a mark with no logo. */
const initialsOf = name => String(name ?? '').split(/[\s-]+/).filter(Boolean).slice(0, 2).map(w => [...w][0]?.toUpperCase() ?? '').join('');
function Overview({ view, files, company, props, enable, enabling, setEditing, go }) {
    const e = company.entity, d = view.deadlines, f = view.files, attention = attentionOf(view, company);
    // The entity's facts start open; a person who closes them finds them closed after the next draw.
    const [factsOpen, setFactsOpen] = useState(true);
    const ask = directive => navigateTo(`/app/new?intent=${encodeURIComponent(directive)}`, { beside: true });
    const where = addressOf(props), folders = (company.files ?? []).join(', ');
    const inferDirective = l10n('workbench.ui.read-the-documents-of-the-company', 'Read the documents of the company {name} ({where}; its files: {folders}). Propose entries for its standard files, each with a citation (the file and the page or cell): journal transactions (hledger), cap table items (Open Cap Table Format), people and their engagements, registrations, and the entity\'s facts (formation date, fiscal year end, ids). Write nothing yet: list each proposal so I can confirm it.', { name: company.name, where, folders });
    const statusDirective = l10n('workbench.ui.review-the-company-name-where-its', 'Review the company {name} ({where}). Say what falls due next, what is overdue and what is unknown, from its files and the jurisdiction catalog, with sources. Do not claim it is compliant.', { name: company.name, where });
    const facts = e ? [[l10n('workbench.ui.legal-name', 'Legal name'), e.name], [l10n('workbench.ui.form', 'Form'), e.form], [l10n('workbench.ui.jurisdiction', 'Jurisdiction'), e.jurisdiction],
        [l10n('workbench.ui.formed', 'Formed'), e.formed ?? h('span', { className: 'text-muted italic' }, l10n('workbench.ui.unknown', 'Unknown'))],
        ...((e.operatesIn ?? []).length ? [[l10n('workbench.ui.operates-in', 'Operates in'), e.operatesIn.join(', ')]] : []),
        ...Object.entries(e.ids ?? {})].filter(([, v]) => v).map(([k, v]) => [k, typeof v === 'object' && !isValidElement(v) ? JSON.stringify(v) : v]) : [];
    // Two columns, as a record's page reads: who the company is and its figures at the left, what moves at the right.
    // Nothing is in a box: a title, a hairline, rows.
    return h(Section, { title: l10n('workbench.ui.overview', 'Overview') },
        // The company's banner, as a profile's: its lower edge passes through the middle of the mark. Its colour comes
        // from the company's name; the file names no picture for it yet.
        h(Banner, { company, props }),
        h('div', { className: 'grid grid-cols-1 gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]' },
            h('div', { className: 'flex min-w-0 flex-col gap-8' },
                h('header', { className: 'flex flex-col gap-2', 'data-company': company.name },
                    h('h1', { className: 'text-text-strong text-2xl font-semibold' }, company.name),
                    h('p', { className: 'text-text-soft text-sm' }, e ? [e.name, e.form, e.jurisdiction, e.formed ? l10n('workbench.ui.formed-date', 'Formed {date}', { date: e.formed }) : l10n('workbench.ui.formation-date-unknown', 'Formation date unknown')].filter(Boolean).join(' · ')
                        : h('span', { className: 'text-warn' }, l10n('workbench.ui.entity-unknown-no-entity-is-declared', 'Entity unknown: no <Entity> is declared, so no jurisdiction, form or formation date is known'))),
                    company.about ? h(MarkdownTree, { tree: parseMarkdown(company.about), className: 'text-text text-sm leading-relaxed' }) : null,
                    h('div', { className: '-ml-1.5 flex flex-wrap gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.company-commands', 'Company commands') },
                        h(GlyphButton, { glyph: Icons.Pencil, label: l10n('workbench.ui.edit', 'Edit'), disabled: !files.writable, onClick: () => setEditing(true) }),
                        company.dashboard ? h(GlyphButton, { glyph: Icons.Chart, label: l10n('workbench.ui.open-the-dashboard', 'Open the dashboard'), onClick: () => files.open(company.dashboard) }) : null,
                        h(GlyphButton, { glyph: Icons.Robot, label: l10n('workbench.ui.ask-an-agent-for-a-review', 'Ask an agent for a review'), onClick: () => ask(statusDirective) }),
                        company.files?.length ? h(GlyphButton, { glyph: Icons.Sparkles, label: l10n('workbench.ui.infer-from-documents', 'Infer from documents'), onClick: () => ask(inferDirective) }) : null,
                        !company.standard?.enabled ? h(GlyphButton, { glyph: Icons.Power, label: l10n('workbench.ui.turn-on-the-standard', 'Turn on the standard'), disabled: enabling || !files.writable, onClick: enable }) : null,
                        h(GlyphButton, { glyph: Icons.Code, label: l10n('workbench.ui.open-the-code', 'Open the code'), onClick: () => props.onOpenPart?.(props.fileName, 'code') }))),
                h(Figures, { view, company, go }),
                facts.length ? h('details', { className: 'group', open: factsOpen, onToggle: ev => setFactsOpen(ev.currentTarget.open), 'data-company-facts': '' },
                    h('summary', { className: 'border-line text-text-strong flex cursor-pointer list-none items-center gap-2 border-b pb-3 text-base font-semibold' },
                        h(Icons.ChevronRight, { className: 'h-3.5 w-3.5 transition-transform group-open:rotate-90' }), l10n('workbench.ui.details-tab', 'Details')),
                    h('dl', { className: 'flex flex-col gap-4 pt-4 text-sm' }, facts.map(([k, v]) => h('div', { key: k, className: 'flex flex-col gap-0.5' }, h('dt', { className: 'text-muted text-sm' }, k), h('dd', { className: 'text-text min-w-0 break-words' }, v))))) : null),
            h('div', { className: 'flex min-w-0 flex-col gap-10' },
                h(Block, { title: l10n('workbench.ui.needs-attention', 'Needs attention') },
                    attention.length ? h('ul', { className: 'flex flex-col text-sm', 'data-attention': '' }, attention.slice(0, 12).map((a, i) => h('li', { key: i, className: `border-line-soft border-b py-2.5 ${tone[a.tone] ?? 'text-text-soft'}` },
                        a.open ? h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => files.open(a.open) }, a.text) : a.section ? h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => go(a.section) }, a.text) : a.text))) : h(Muted, null, l10n('workbench.ui.nothing-needs-attention', 'Nothing needs attention.'))),
                h(Block, { title: l10n('workbench.ui.next-due', 'Next due'), action: d.due.length > 6 ? h(TextAction, { onClick: () => go('deadlines') }, l10n('workbench.ui.count-more-in-deadlines', '{count} more in deadlines', { count: d.due.length - 6 })) : null },
                    d.due.length ? h('ul', { className: 'text-sm' }, d.due.slice(0, 6).map(x => h('li', { key: `${x.key}:${x.date}`, className: 'border-line-soft flex gap-3 border-b py-2.5' },
                        h('span', { className: 'tabular-nums shrink-0' }, x.date),
                        x.url ? h('a', { href: x.url, target: '_blank', rel: 'noreferrer', className: 'text-accent min-w-0 truncate hover:underline', title: `${x.authority ?? ''} · ${x.jurisdiction ?? ''}` }, x.name) : h('span', { className: 'min-w-0 truncate' }, x.name),
                        h('span', { className: 'text-muted ml-auto shrink-0' }, x.jurisdiction || x.source || '')))) : h(Muted, null, l10n('workbench.ui.nothing-the-files-know-falls-due-by', 'Nothing the files and the catalog know of falls due by {date}.', { date: view.to }))),
                h(Block, { title: l10n('workbench.ui.files', 'Files') },
                    h(Muted, null, l10n('workbench.ui.count-files-of-them-documents-under', '{count, plural, one {# file} other {# files}}, {documents} of them documents, under the company\'s folders', { count: f.all.length, documents: f.documents.length })),
                    f.recent.length ? h('ul', { className: 'text-sm', 'data-company-files': '' }, f.recent.slice(0, 8).map(e => h('li', { key: e.path, className: 'border-line-soft flex gap-3 border-b py-2.5' },
                        ...(e.mtime === undefined ? [] : [h('span', { className: 'tabular-nums text-muted shrink-0' }, dayOf(e.mtime))]),
                        h('button', { type: 'button', className: 'min-w-0 truncate text-left hover:underline', onClick: () => files.open(e.path) }, e.path)))) : null))),
        h(Muted, null, l10n('workbench.ui.from-the-files-and-the-catalog', 'From the files and the jurisdiction catalog. Not legal advice.')));
}

// ── deadlines: what falls due, and the registrations ────────────────────────────────────────────────────────────────
/** A deadline's amount as a person reads it: fixed, a minimum, or the catalog's own note. */
function Deadlines({ view, files, company, refresh, setError, select, selected }) {
    const [busy, act] = useAct(setError, refresh);
    const [note, setNote] = useState(null);
    const d = view.deadlines, cal = company.standard?.enabled ? company.standard.calendar : null;
    const writeCalendar = act(async () => {
        const dir = folderOf(cal);
        let n = 0;
        // An event of the calendar folder is a file there already.
        for (const x of d.due.filter(x => x.source !== 'calendar')) {
            const { file, id } = deadlineEventName(x), [y, m, day] = x.date.split('-').map(Number);
            const amount = amountText(x.amount);
            const description = [`${x.authority} · ${x.jurisdictionName ?? x.jurisdiction}`, x.url, amount, x.note ?? '', x.movedFrom ? l10n('workbench.ui.moved-from-date', 'moved from {date}', { date: x.movedFrom }) : '', x.applies === 'unknown' ? l10n('workbench.ui.applies-unknown-why', 'Applies: unknown ({why})', { why: x.why }) : '', ...x.sources.map(s => `${s.title}: ${s.url} (${s.checked})`), l10n('workbench.ui.from-the-jurisdiction-catalog-not-legal', 'From the jurisdiction catalog: what falls due, not whether it was done. Not legal advice.')].filter(Boolean).join('\n');
            const text = eventFileText({ id, title: `${x.name} (${x.jurisdiction})`, start: new Date(y, m - 1, day).getTime(), allDay: true, description, url: x.url }, { stamp: Date.UTC(y, m - 1, day) });
            const at = `${dir}${file}`, had = await files.read(at);
            if (had === text) continue;
            await files.write(at, text);
            n++;
        }
        setNote(l10n('workbench.ui.wrote-count-events-in-dir', 'Wrote {count} events in {dir}', { count: n, dir }));
    });
    const word = { expired: l10n('workbench.ui.expired', 'Expired'), expiring: l10n('workbench.ui.expires-soon', 'Expires soon'), current: l10n('workbench.ui.current', 'Current'), 'no-expiry': l10n('workbench.ui.no-expiry', 'No expiry') };
    const regTone = { expired: 'text-bad', expiring: 'text-warn', current: 'text-text-soft', 'no-expiry': 'text-muted' };
    return h(Section, { title: l10n('workbench.ui.what-falls-due', 'What falls due'), action: cal ? h(GlyphButton, { glyph: Icons.Calendar, label: l10n('workbench.ui.write-deadlines-to-the-calendar', 'Write deadlines to the calendar'), disabled: busy || !files.writable || !d.due.length, onClick: writeCalendar }) : null },
        d.due.length ? h(Timeline, { due: d.due, from: view.on, to: view.to, select, selected }) : null,
        d.due.length ? h('table', { className: 'w-full text-sm', 'data-deadlines': '' }, h('tbody', null, d.due.map(x => h('tr', { key: `${x.key}:${x.date}`, 'data-deadline-row': x.key, className: `border-line-soft cursor-pointer border-t align-top ${selected?.kind === 'deadline' && selected.id === `${x.key}:${x.date}` ? 'bg-panel-2' : ''}`, onClick: () => select('deadline', `${x.key}:${x.date}`) },
            h('td', { className: 'py-2.5 pr-4 whitespace-nowrap tabular-nums' }, x.date,
                x.movedFrom ? h('div', { className: 'text-muted' }, l10n('workbench.ui.moved-from-date', 'moved from {date}', { date: x.movedFrom })) : null),
            h('td', { className: 'py-2.5 pr-4' }, (x.source === 'papers' || x.source === 'calendar') ? h('button', { type: 'button', className: 'text-accent text-left hover:underline', onClick: () => files.open(x.ref) }, x.name) : h('a', { href: x.url, target: '_blank', rel: 'noreferrer', className: 'text-accent hover:underline' }, x.name), h('div', { className: 'text-muted' }, [x.authority, x.jurisdiction].filter(Boolean).join(' · '))),
            h('td', { className: 'py-2.5 text-right' }, x.applies === 'unknown' ? h('span', { className: 'text-warn', title: x.why }, l10n('workbench.ui.applies-unknown', 'Applies: unknown')) : amountText(x.amount)))))) : h(Muted, null, l10n('workbench.ui.nothing-the-files-know-falls-due-by', 'Nothing the files and the catalog know of falls due by {date}.', { date: view.to })),
        d.unknown.length ? h(Block, { title: l10n('workbench.ui.unknown', 'Unknown') }, h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, d.unknown.map(x => h('li', { key: x.key }, `${x.name} (${x.jurisdiction}): ${x.why}`)))) : null,
        h(Problems, { list: d.problems }),
        view.registrations.length ? h(Block, { title: l10n('workbench.ui.registrations', 'Registrations') },
            h('ul', { className: 'text-xs' }, view.registrations.map((r, i) => h('li', { key: i, className: 'border-line-soft flex justify-between gap-2 border-t py-1' },
                h('span', null, `${r.kind} · ${r.jurisdiction ?? ''} · ${r.id ?? ''}`, r.file ? h('button', { type: 'button', className: 'text-accent ml-2 hover:underline', onClick: () => files.open(r.file) }, l10n('workbench.ui.open', 'Open')) : null),
                h('span', { className: regTone[r.state] }, r.expires ? `${word[r.state]} · ${r.expires}` : word[r.state]))))) : null,
        note ? h('p', { role: 'status', className: 'text-good text-xs' }, note) : null,
        h(Muted, null, l10n('workbench.ui.what-the-catalog-says-falls-due', 'What the catalog says falls due, with its sources. It does not say the company is compliant. Not legal advice.')));
}

// ── initiatives: the projects, their tasks, and the matters ────────────────────────────────────────────────────────
function Initiatives({ view, files, company, ops, select, selected }) {
    const w = view.work, own = resolveRef('x', company.files?.find(f => f.endsWith('/')) ?? '')?.path;
    const opened = result => files.open(result.path);
    const state = m => m.state === 'filed' ? l10n('workbench.ui.filed-as-id-open-it-for', 'Filed as {id}: open it for its status', { id: m.id }) : m.state === 'draft' ? l10n('workbench.ui.draft-not-filed', 'Draft, not filed') : l10n('workbench.ui.unreadable', 'Unreadable');
    const open = (w.all ?? []).filter(t => !CLOSED.includes(t.doc.status)).sort((a, b) => taskDueAt(a.doc) - taskDueAt(b.doc));
    const projects = view.files.all.filter(p => /\.project\.(tsx|jsx|py|rs)$/i.test(p));
    return h(Section, { title: l10n('workbench.ui.initiatives', 'Initiatives'), action: own ? h(OpGlyph, { op: newTaskOperation, ops, glyph: Icons.Plus, onDone: opened }) : null },
        h(Tiles, null,
            h(Tile, { label: l10n('workbench.ui.projects', 'Projects'), value: String(w.projects) }),
            h(Tile, { label: l10n('workbench.ui.open-tasks', 'Open tasks'), value: String(w.open), note: w.unreadable ? l10n('workbench.ui.count-unreadable', '{count} unreadable', { count: w.unreadable }) : null }),
            h(Tile, { label: l10n('workbench.ui.overdue', 'Overdue'), value: String(w.overdue), tone: w.overdue ? 'bad' : null }),
            h(Tile, { label: l10n('workbench.ui.matters', 'Matters'), value: view.matters ? String(view.matters.length) : l10n('workbench.ui.unknown', 'Unknown'), tone: view.matters ? null : 'unknown' })),
        projects.length ? h(ViewBlock, { title: l10n('workbench.ui.projects', 'Projects') }, h('ul', { className: 'grid grid-cols-1 gap-x-4 text-xs sm:grid-cols-2', 'data-projects': '' }, projects.map(p => {
            const dir = p.replace(/\.project\.[a-z]+$/i, '/'), tasks = (w.all ?? []).filter(t => t.path.startsWith(dir)), openHere = tasks.filter(t => !CLOSED.includes(t.doc.status)).length;
            return h('li', { key: p, className: 'border-line-soft flex items-baseline justify-between gap-2 border-t py-1' },
                h('button', { type: 'button', className: 'min-w-0 truncate text-left hover:underline', onClick: () => files.open(p) }, p.split('/').pop().replace(/\.project\.[a-z]+$/i, '')),
                h('span', { className: 'text-muted shrink-0 tabular-nums' }, l10n('workbench.ui.open-of-total-tasks', '{open} open of {total} tasks', { open: openHere, total: tasks.length })));
        }))) : null,
        h(ViewBlock, { title: l10n('workbench.ui.open-tasks', 'Open tasks') },
            open.length ? h('ul', { className: 'text-xs', 'data-tasks': '' }, open.map(t => h('li', { key: t.path, className: `border-line-soft flex justify-between gap-2 border-t py-1 ${selected?.kind === 'task' && selected.id === t.path ? 'bg-panel-2' : ''}` },
                h('button', { type: 'button', className: 'min-w-0 truncate text-left hover:underline', onClick: () => select('task', t.path) }, t.doc.title ?? t.path),
                h('span', { className: taskOverdue(t.doc, Date.now()) ? 'text-bad shrink-0 tabular-nums' : 'text-muted shrink-0 tabular-nums' }, t.doc.dueAt ? new Date(t.doc.dueAt).toISOString().slice(0, 10) : '')))) : h(Empty, null, l10n('workbench.ui.no-open-tasks', 'No open tasks.'))),
        view.matters ? h(ViewBlock, { title: l10n('workbench.ui.matters', 'Matters'), action: h(OpGlyph, { op: newMatterOperation, ops, glyph: Icons.Plus, onDone: opened }) },
            view.matters.length ? h('ul', { className: 'text-xs' }, view.matters.map(m => h('li', { key: m.path, className: 'border-line-soft flex justify-between gap-2 border-t py-1' },
                h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => files.open(m.path) }, `${m.kind === 'case' ? l10n('workbench.ui.case', 'Case') : l10n('workbench.ui.rfc', 'RFC')} · ${m.path.split('/').pop()}`),
                h('span', { className: 'text-muted' }, state(m))))) : h(Muted, null, l10n('workbench.ui.no-cases-or-rfcs', 'No cases or RFCs.'))) : null);
}

// ── deals: the pipeline, and the relationships it draws on ────────────────────────────────────────────────────────
function Deals({ view, files, company, ops, select, selected }) {
    const pipe = view.pipeline, groups = relationshipsByRole(view.relationships ?? []);
    const pick = {
        deal: { options: () => pipe.deals.map(d => ({ value: d.id, label: d.title })) },
        counterparty: { options: () => (view.relationships ?? []).map(r => ({ value: r.id, label: r.name ?? r.id })) },
        stage: { options: () => pipe.stages.map(s => ({ value: s.stage, label: stageWord(s.stage, s.label) })) },
    };
    return h(Section, { title: l10n('workbench.ui.deals', 'Deals'), action: [
        h(OpGlyph, { key: 'add', op: addDealOperation, ops, glyph: Icons.Plus, pick }),
        pipe.deals.length ? h(OpGlyph, { key: 'move', op: moveDealOperation, ops, glyph: Icons.ArrowRight, pick }) : null,
        pipe.deals.length ? h(OpGlyph, { key: 'chance', op: setDealProbabilityOperation, ops, glyph: Icons.Scale, pick }) : null] },
        h(PipelineBoard, { pipe, select, selected }),
        pipe.deals.length ? h(Forecast, { pipe, on: view.on }) : null,
        pipe.deals.length ? h(Conversion, { pipe }) : null,
        h(Problems, { list: pipe.problems }),
        h(ViewBlock, { title: l10n('workbench.ui.relationships', 'Relationships') },
            h(Relationships, { groups, select, selected }),
            view.relationshipsDir ? h(Muted, null, l10n('workbench.ui.from-relationships-csv', 'From {file}: one row an observation, each with its source. A card is a contact of the Contacts app.', { file: `${view.relationshipsDir}relationships.csv` })) : null));
}

// ── applications: each open one's status and its next deadline ─────────────────────────────────────────────────────
function Applications({ view, files }) {
    const rows = view.applications;
    if (!rows) return h(Section, { title: l10n('workbench.ui.applications', 'Applications') }, h(Muted, null, l10n('workbench.ui.the-company-has-no-applications-folder', 'The company has no applications/ folder.')));
    const late = d => d && d < view.on;
    return h(Section, { title: l10n('workbench.ui.applications', 'Applications') },
        rows.length ? h('table', { className: 'w-full text-sm' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.rank', 'Rank'), l10n('workbench.ui.application', 'Application'), l10n('workbench.ui.status', 'Status'), l10n('workbench.ui.stage', 'Stage'), l10n('workbench.ui.fit', 'Fit'), l10n('workbench.ui.closes', 'Closes'), l10n('workbench.ui.next-owner-step', 'Next owner step'), l10n('workbench.ui.due', 'Due'), l10n('workbench.ui.the-owners-decision', "The owner's decision")].map(c => h('th', { key: c, className: 'py-2.5 pr-4 font-medium' }, c)))),
            h('tbody', null, rows.map(r => h('tr', { key: r.folder, 'data-application': r.folder, className: 'border-line-soft border-t align-top' },
                h('td', { className: 'py-2.5 pr-4 tabular-nums', 'data-rank': r.rank }, r.rank),
                h('td', { className: 'py-2.5 pr-4' }, h('button', { type: 'button', className: 'text-left hover:underline', title: r.about ?? r.folder, onClick: () => files.open(`${r.folder}/README.md`) }, r.program ?? r.folder)),
                h('td', { className: 'py-2.5 pr-4' }, r.status),
                h('td', { className: 'py-2.5 pr-4', 'data-stage': r.stage }, r.stage),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, r.fit ?? ''),
                h('td', { className: `py-2.5 pr-4 tabular-nums ${late(r.closes) ? 'text-bad' : ''}` }, r.closes ?? ''),
                h('td', { className: 'py-2.5 pr-4' }, r.next ? h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => files.open(r.next.path) }, r.next.title) : l10n('workbench.ui.no-open-step', 'No open step'),
                    h('span', { className: 'text-muted' }, ` (${l10n('workbench.ui.open-of-total-steps', '{open} of {total} open', { open: r.steps.open, total: r.steps.total })})`)),
                h('td', { className: `py-2.5 pr-4 tabular-nums ${late(r.next?.due) ? 'text-bad' : ''}` }, r.next?.due ?? ''),
                h('td', { className: 'py-2.5', 'data-decision': '' }, r.decision))))) : h(Muted, null, l10n('workbench.ui.no-open-applications', 'No open applications.')),
        h(Muted, null, l10n('workbench.ui.from-each-folders-readme-outcome-and-steps', "From each folder's README.md, outcome.csv and owner-steps tasks, in the order the owner acts on them: a close within 14 days first, then fit times value. An awarded or declined application is closed and not listed.")));
}

// ── books, cap table ────────────────────────────────────────────────────────────────────────────────────────────────
function Books({ view, files, company, ops }) {
    const b = view.books;
    if (!b) return h(Section, { title: l10n('workbench.ui.books', 'Books') }, h(Empty, null, l10n('workbench.ui.the-company-names-no-journal', 'The company names no journal.')));
    if (b.missing) return h(Section, { title: l10n('workbench.ui.books', 'Books') }, h(Empty, null, l10n('workbench.ui.no-journal-at-path-yet', 'No journal at {path} yet.', { path: b.missing })));
    const s = b.summary, accounts = [...b.journal.accounts.keys()].sort().map(a => ({ value: a, label: a }));
    // One figure in the company's own currency, when the journal keeps more than one, from the journal's own prices.
    const commodities = new Set(['cash', 'assets', 'liabilities', 'equity', 'revenue', 'expenses', 'netIncome'].flatMap(k => Object.keys(s[k]).filter(c => c !== s.valued?.base)));
    const valued = s.valued && (s.valued.unpriced.length || commodities.size) ? s.valued : null;
    return h(Section, { title: l10n('workbench.ui.books', 'Books'), action: [
        h(OpGlyph, { key: 'add', op: addEntryOperation, ops, glyph: Icons.Plus, pick: { account: { options: () => accounts } } }),
        h(OpGlyph, { key: 'recur', op: addRecurringOperation, ops, glyph: Icons.Refresh, pick: { account: { options: () => accounts } } }),
        h(GlyphButton, { key: 'open', glyph: Icons.Doc, label: l10n('workbench.ui.open-the-journal', 'Open the journal'), onClick: () => files.open(company.standard.books) })] },
        h(Tiles, null, ...[[l10n('workbench.ui.cash', 'Cash'), s.cash], [l10n('workbench.ui.revenue-this-year', 'Revenue this year'), s.revenue], [l10n('workbench.ui.expenses-this-year', 'Expenses this year'), s.expenses], [l10n('workbench.ui.net-income-this-year', 'Net income this year'), s.netIncome]]
            .map(([k, v]) => h(Tile, { key: k, label: k, value: money(v), data: { 'data-figure': k } }))),
        valued ? h(Muted, null, l10n('workbench.ui.in-base-net-income-amount-valued', 'In {base}: net income {amount}, valued at the prices the journal states.', { base: valued.base, amount: formatAmount(valued.netIncome, valued.base) }),
            valued.unpriced.length ? ` ${l10n('workbench.ui.no-price-for-list-so-they', 'No price for {list}, so they are left out of it.', { list: valued.unpriced.join(', ') })}` : '') : null,
        h(Ledger, { books: b, on: view.on }),
        h(Muted, null, l10n('workbench.ui.from-the-journal-transactions-from-date', 'From {count} transactions; the year from {from}. Computed on view, never written.', { count: b.journal.transactions.length, from: b.from })),
        b.recurring?.length ? h('div', { 'data-recurring': '' },
            h('h3', { className: 'text-text-strong mt-2 text-sm font-medium' }, l10n('workbench.ui.recurring', 'Recurring')),
            h('ul', { className: 'text-xs' }, b.recurring.map((x, i) => h('li', { key: i, className: 'border-line-soft flex justify-between gap-2 border-t py-1 tabular-nums' },
                h('span', null, `${x.date} · ${x.description || '—'}`),
                h('span', null, (x.postings ?? []).flatMap(p => p.amounts ?? (p.amount ? [p.amount] : [])).map(a => formatAmount(a.q, a.commodity)).join(' · '))))),
            h(Muted, null, l10n('workbench.ui.recurring-entries-are-a-forecast-not-in-the-balances', 'Recurring entries for the year ahead. They are a forecast: they are not in the balances above.'))) : null,
        s.unclassified.length ? h(Muted, null, l10n('workbench.ui.accounts-with-no-type-list', 'Accounts with no type: {list}', { list: s.unclassified.join(', ') })) : null,
        h(Problems, { list: b.journal.problems }));
}
function CapTable({ view, files, company, refresh, setError, ops, select, selected, exit, setExit }) {
    const [busy, act] = useAct(setError, refresh);
    const c = view.cap;
    if (!c) return h(Section, { title: l10n('workbench.ui.cap-table', 'Cap table') }, h(Empty, null, l10n('workbench.ui.the-company-names-no-cap-table', 'The company names no cap table folder.')));
    if (c.missing) return h(Section, { title: l10n('workbench.ui.cap-table', 'Cap table') }, h(Empty, null, l10n('workbench.ui.no-ocf-manifest-in-dir-yet', 'No OCF manifest in {dir} yet.', { dir: c.missing })),
        !validDate(company.entity?.formed) ? h(Muted, null, l10n('workbench.ui.set-the-formation-date', 'Set the formation date to create the cap table.')) : null,
        h('div', null, h('button', { type: 'button', className: btn, disabled: busy || !files.writable || !validDate(company.entity?.formed), onClick: act(() => scaffoldStandard(files, company)) }, l10n('workbench.ui.add-the-standard-files', 'Add the standard files'))));
    const named = list => (list ?? []).map(x => ({ value: x.id, label: x.name }));
    const pick = { stakeholder: { options: () => named(c.stakeholders) }, stockClass: { options: () => named(c.stockClasses) }, plan: { options: () => named(c.plans) }, vesting: { options: () => named(c.vestingTerms) } };
    // The only stakeholder, class or plan is chosen when the panel opens; with more, the person picks.
    const only = (field, list) => list?.length === 1 ? { [field]: list[0].id } : {};
    const chosen = pairs => Object.assign({}, ...pairs.map(([field, list]) => only(field, list)));
    const presets = exitPresets(c), currency = c.stockClasses.map(x => x.pricePerShare?.currency).find(Boolean) ?? presets[0]?.currency ?? view.chain?.map(j => j.currency).find(Boolean) ?? null;
    return h(Section, { title: l10n('workbench.ui.cap-table', 'Cap table'), action: [
        h(OpGlyph, { key: 'holder', op: addStakeholderOperation, ops, glyph: Icons.User }),
        h(OpGlyph, { key: 'class', op: addStockClassOperation, ops, glyph: Icons.Layers }),
        c.stakeholders?.length && c.stockClasses?.length ? h(OpGlyph, { key: 'issue', op: issueSharesOperation, ops, glyph: Icons.Plus, pick, initial: chosen([['stakeholder', c.stakeholders], ['stockClass', c.stockClasses]]) }) : null,
        c.stockClasses?.length ? h(OpGlyph, { key: 'plan', op: addStockPlanOperation, ops, glyph: Icons.Folder, pick, initial: chosen([['stockClass', c.stockClasses]]) }) : null,
        c.plans?.length ? h(OpGlyph, { key: 'vesting', op: addVestingTermsOperation, ops, glyph: Icons.Clock }) : null,
        c.stakeholders?.length && c.stockClasses?.length && c.plans?.length ? h(OpGlyph, { key: 'grant', op: grantOptionsOperation, ops, glyph: Icons.Tag, pick, initial: chosen([['stakeholder', c.stakeholders], ['stockClass', c.stockClasses], ['plan', c.plans]]) }) : null,
        c.stakeholders?.length ? h(OpGlyph, { key: 'warrant', op: issueWarrantOperation, ops, glyph: Icons.Key, pick, initial: chosen([['stakeholder', c.stakeholders]]) }) : null,
        c.stakeholders?.length ? h(OpGlyph, { key: 'convertible', op: issueConvertibleOperation, ops, glyph: Icons.Link, pick, initial: chosen([['stakeholder', c.stakeholders]]) }) : null] },
        c.totals ? h(Tiles, null,
            h(Tile, { label: l10n('workbench.ui.outstanding', 'Outstanding'), value: units(c.totals.outstanding) }),
            h(Tile, { label: l10n('workbench.ui.fully-diluted', 'Fully diluted'), value: units(c.totals.fullyDiluted) }),
            h(Tile, { label: l10n('workbench.ui.holders', 'Holders'), value: String(c.holders.length) }),
            h(Tile, { label: l10n('workbench.ui.unissued-pool', 'Unissued pool'), value: units(c.totals.pool) })) : null,
        h(ViewBlock, { title: l10n('workbench.ui.ownership', 'Ownership'), data: { 'data-cap-ownership': '' } }, h(Ownership, { cap: c, select, selected })),
        h(ViewBlock, { title: l10n('workbench.ui.stock-classes', 'Stock classes') }, h(Classes, { cap: c, select, selected })),
        h(ViewBlock, { title: l10n('workbench.ui.exit-waterfall', 'Exit waterfall') }, c.holders?.length ? h(Waterfall, { result: view.waterfall, exit, setExit, presets, currency, select, selected }) : h(Empty, null, l10n('workbench.ui.nothing-issued-so-no-waterfall', 'Nothing issued yet, so there is no waterfall.'))),
        c.vestingTerms?.length ? h(Muted, null, l10n('workbench.ui.vesting-terms-list', 'Vesting terms: {list}', { list: c.vestingTerms.map(x => x.name).join(', ') })) : null,
        c.convertibles?.length ? h(Muted, null, l10n('workbench.ui.convertibles-not-counted-until-they-convert', 'Convertibles, not counted until they convert: {list}', { list: c.convertibles.map(x => x.stakeholder).join(', ') })) : null,
        h(Problems, { list: [...(c.problems ?? []), ...(c.notApplied ?? []).map(x => l10n('workbench.ui.not-applied-x', 'Not applied: {x}', { x }))] }));
}
// ── seats: the roles of the company and who holds each one ────────────────────────────────────────────────────────────
/**
 * Where the platform names a seat's account or agent: the account's Drive and the folder the file is in
 * (`GET /orgs/:id/seats`, `data/org-seats.ts`). null for a folder this computer holds: there is no account to ask.
 */
function seatScopeOf(props) {
    const m = /^cloud:\/\/home\/([^:/]+):(.*)$/.exec(String(props.source?.id ?? ''));
    if (!m) return null;
    const at = m[2].split('/');
    at.pop();
    return { account: m[1], folder: at.join('/') };
}
/**
 * The company's seats and what each names. A seat is a row of `roles/assignments.csv`: a role and the principal who
 * holds it, by a ref (`user:<id>`, or an agent's file address, docs/seed-people.md). The platform knows the accounts and
 * the agents' rows, and says which seat names nobody; a folder on this computer reads the file alone.
 */
function Seats({ files, company, props }) {
    const [state, setState] = useState(null), [error, setError] = useState(null);
    // The props are read through a ref: a pane's props are a new object on each render, and the read is keyed by the
    // file's address, which changes only when the pane opens another file.
    const latest = useRef(props);
    latest.current = props;
    const read = useCallback(async () => {
        const here = latest.current, base = folderOf((company.files ?? []).find(f => f.endsWith('/')) ?? companyStem(here.fileName));
        const text = await files.read(`${base}${SEATS_FILE}`);
        if (text === null) return setState({ found: false, seats: [] });
        const seats = seatsOf(text);
        let resolved = null;
        const at = seatScopeOf(here);
        if (at && seats.length && (await loadPlatform())?.state === 'linked') {
            const folder = [at.folder, base].filter(Boolean).join('/').replace(/\/$/, '');
            const r = await fetch(`/platform/v1/orgs/${encodeURIComponent(at.account)}/seats?folder=${encodeURIComponent(folder)}`).catch(() => null);
            if (r?.ok) resolved = (await r.json())?.seats ?? null;
        }
        setState({ found: true, seats, resolved });
    }, [files, company, props.source?.id]);
    useEffect(() => { void read().catch(e => setError(e.message)); }, [read]);
    useChanged(props.source?.id, () => read().catch(e => setError(e.message)));
    if (error) return h(Problems, { list: [error] });
    if (!state) return h(MarkLoading, { ariaLabel: l10n('workbench.ui.reading-the-company-s-seats', 'Reading the company\'s seats…') });
    if (!state.found) return h(Muted, null, l10n('workbench.ui.this-company-has-no-seats-file', 'This company names no seats: it has no roles/assignments.csv beside it.'));
    // The platform's answer is one row in the file's order; a row it does not match (an older file) keeps the file's words.
    const answer = (seat, i) => state.resolved?.[i]?.principalRef === seat.principalRef ? state.resolved[i] : null;
    return h(Block, { title: l10n('workbench.ui.seats', 'Seats') },
        h('ul', { className: 'text-sm' }, state.seats.map((seat, i) => {
            const a = answer(seat, i), ref = seatPrincipalOf(seat.principalRef);
            // Who the row names: the platform's answer, else the ref the file writes. An agent ref names an agent even
            // when nothing here can name its row, so it carries the disclosure.
            const who = a?.principal?.kind === 'user' ? [a.principal.name ?? a.principal.id, a.principal.accountKind === 'ai-agent']
                : a?.principal?.kind === 'agent' ? [a.principal.name, true]
                    : ref?.kind === 'agent' ? [`${ref.account}/agents/${ref.folder}`, true]
                        : [seat.principalRef, false];
            const problem = a ? a.problem : ref ? null : l10n('workbench.ui.seat-names-nobody', '{ref} names no account or agent', { ref: seat.principalRef });
            const due = seat.reviewDue && seat.reviewDue < today();
            return h('li', { key: i, className: 'border-line-soft flex flex-col gap-0.5 border-t py-1', 'data-seat': seat.role },
                h('div', { className: 'flex justify-between gap-2' },
                    h('span', { className: 'font-medium' }, seat.role),
                    seat.reviewDue ? h('span', { className: due ? 'text-warn text-xs' : 'text-muted text-xs' }, due ? l10n('workbench.ui.review-overdue-since-date', 'Review overdue since {date}', { date: seat.reviewDue }) : l10n('workbench.ui.review-due-date', 'Review due {date}', { date: seat.reviewDue })) : null),
                h('div', { className: 'flex flex-wrap items-center gap-1 text-xs' },
                    h('span', { className: problem ? 'text-warn' : 'text-text-soft' }, problem ?? who[0]),
                    who[1] ? h('span', { className: 'rounded-pill bg-panel-2 text-text-soft px-2 py-0.5 text-[10px] font-medium' }, l10n('workbench.ui.ai-agent', 'AI agent')) : null),
                seat.decisionScope ? h('div', { className: 'text-muted text-xs' }, seat.decisionScope) : null,
                seat.evidenceRef ? h('div', { className: 'text-muted text-xs' }, l10n('workbench.ui.evidence-ref', 'Evidence: {ref}', { ref: seat.evidenceRef })) : null);
        })));
}
function People({ view, files, company, ops, props, off, on, select, selected, go }) {
    const p = view.people, dir = company.standard?.people ? folderOf(company.standard.people) : '';
    const people = !on ? off(l10n('workbench.ui.people', 'People'))
        : !company.standard?.people ? h(Empty, null, l10n('workbench.ui.the-company-names-no-people', 'The company names no people folder.'))
            : p?.people.length ? h('ul', { className: 'text-sm', 'data-people': '' }, p.people.map(x => h('li', { key: x.path, className: `border-line-soft flex justify-between gap-2 border-t py-1 ${selected?.kind === 'person' && selected.id === x.path ? 'bg-panel-2' : ''}` },
                h('button', { type: 'button', className: 'flex items-center gap-2 text-left hover:underline', onClick: () => select('person', x.path) }, h(Icons.User, { className: 'text-muted h-3.5 w-3.5' }), x.name || x.path),
                h('span', { className: x.active ? 'text-text-soft text-xs' : 'text-muted text-xs' }, x.engagements.map(e => `${e.role || e.kind} · ${e.kind}${e.workJurisdiction ? ` · ${e.workJurisdiction}` : ''}${e.end ? ` · ${l10n('workbench.ui.ended-date', 'Ended {date}', { date: e.end })}` : ''}`).join('; ') || l10n('workbench.ui.no-engagement-recorded', 'No engagement recorded')),
                h(GlyphButton, { glyph: Icons.Mail, label: l10n('workbench.ui.open-the-contact-card', 'Open the contact card'), onClick: () => files.open(`${dir}${x.path}`) })))) : h(Empty, null, l10n('workbench.ui.no-people-recorded', 'No people recorded.'));
    return h(Section, { title: l10n('workbench.ui.people', 'People'), action: [
        on && company.standard?.people ? h(OpGlyph, { key: 'add', op: addPersonOperation, ops, glyph: Icons.Plus }) : null,
        h(GlyphButton, { key: 'team', glyph: Icons.Tools, label: l10n('workbench.ui.the-team-pay-benefits-hiring', 'The team: pay, benefits, hiring, forms'), onClick: () => go('team') })] },
        h(ViewBlock, { title: l10n('workbench.ui.org-chart', 'Org chart') },
            h(OrgChart, { chart: view.chart, nameOf: view.nameOf, select, selected }),
            !company.team ? h(Muted, null, l10n('workbench.ui.no-team-declared-roles', 'The company declares no team: its roles and reporting lines are unknown. Add them in the team section.')) : null),
        h(ViewBlock, { title: l10n('workbench.ui.people-recorded', 'People recorded') }, people),
        h(Seats, { files, company, props }),
        h(Problems, { list: p?.problems }));
}
// ── the company file's own form ─────────────────────────────────────────────────────────────────────────────────────
/** A field's value in the form: an unknown fact is empty (its why is the placeholder), an approximate one its value. */
const formValue = v => (isUnknown(v) ? '' : isAbout(v) ? String(v.about) : v ?? '');
const formHint = v => (isUnknown(v) ? l10n('workbench.ui.unknown-why', 'Unknown: {why}', { why: unknownWhy(v) }) : isAbout(v) ? l10n('workbench.ui.about', 'About') : undefined);
function Editor({ company, onSave, setError }) {
    const [draft, setDraft] = useState(() => JSON.parse(JSON.stringify(company)));
    const e = draft.entity ?? {};
    const setTop = k => ev => setDraft(d => ({ ...d, [k]: ev.target.value }));
    // A list the file writes only when it holds something (docs/formats.md § classification).
    const setList = k => ev => setDraft(d => {
        const list = ev.target.value.split(',').map(v => v.trim()).filter(Boolean), { [k]: _, ...rest } = d;
        return list.length ? { ...rest, [k]: list } : rest;
    });
    const setEntity = (k, f = v => v) => ev => setDraft(d => ({ ...d, entity: { ...(d.entity ?? { jurisdiction: '' }), [k]: f(ev.target.value) } }));
    const regs = draft.standard?.enabled ? draft.standard.registrations ?? [] : null;
    const setReg = (i, k) => ev => setDraft(d => ({ ...d, standard: { ...d.standard, registrations: d.standard.registrations.map((r, j) => j === i ? { ...r, [k]: ev.target.value } : r) } }));
    const save = () => {
        const { banner: _banner, ...kept } = draft;
        // A banner the form left empty is not written: the company keeps the colour its name gives.
        const out = governanceDraftOut({ ...kept, ...(String(draft.banner ?? '').trim() ? { banner: draft.banner.trim() } : {}), files: draft.files.filter(Boolean), dashboard: draft.dashboard || null });
        if (out.entity) {
            out.entity = { ...out.entity };
            for (const k of ['form', 'formed', 'fiscalYearEnd', 'taxClassification', 'name']) if (!out.entity[k]) out.entity[k] = null;
            if (!out.entity.taxClassification) delete out.entity.taxClassification;
            if (!out.entity.jurisdiction) out.entity = null;
        }
        if (regs) out.standard = { ...out.standard, registrations: regs.map(r => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && v !== null))) };
        const bad = validateCompany(out);
        if (bad.length) return setError(bad.join(' '));
        void onSave(out);
    };
    return h(Section, { title: l10n('workbench.ui.edit-the-company', 'Edit the company') },
        h('div', { className: 'grid grid-cols-1 gap-2 sm:grid-cols-2' },
            h(Field, { label: l10n('workbench.ui.name', 'Name') }, h('input', { className: input, value: draft.name, onChange: setTop('name') })),
            h(Field, { label: l10n('workbench.ui.dashboard', 'Dashboard') }, h('input', { className: input, value: draft.dashboard ?? '', onChange: setTop('dashboard') })),
            h(Field, { label: l10n('workbench.ui.company-banner', 'Banner (a picture\'s ref from this file, or a colour such as #1f6feb)') }, h('div', { className: 'flex items-center gap-2' },
                h('input', { className: `${input} min-w-0 flex-1`, 'data-company-banner-field': '', value: draft.banner ?? '', placeholder: 'brand/banner.png', onChange: setTop('banner') }),
                h('input', { type: 'color', className: 'h-8 w-10 shrink-0 cursor-pointer', 'aria-label': l10n('workbench.ui.banner-colour', 'Banner colour'), title: l10n('workbench.ui.banner-colour', 'Banner colour'), value: bannerColour(draft.banner)?.length === 7 ? bannerColour(draft.banner) : '#1f6feb', onChange: setTop('banner') }))),
            h(Field, { label: l10n('workbench.ui.about', 'About') }, h('textarea', { className: `${area} h-20`, value: draft.about ?? '', onChange: setTop('about') })),
            h(Field, { label: l10n('workbench.ui.classification-codes-comma-separated', 'Classification codes (naics:541370, comma separated)') }, h('input', { className: input, 'data-company-codes': '', value: (draft.codes ?? []).join(', '), onChange: setList('codes') })),
            h(Field, { label: l10n('workbench.ui.tags-comma-separated', 'Tags (comma separated)') }, h('input', { className: input, 'data-company-tags': '', value: (draft.tags ?? []).join(', '), onChange: setList('tags') })),
            h(Field, { label: l10n('workbench.ui.its-files-one-ref-a-line', 'Its files (one ref a line)') }, h('textarea', { className: `${area} h-20`, value: (draft.files ?? []).join('\n'), onChange: ev => setDraft(d => ({ ...d, files: ev.target.value.split('\n').map(s => s.trim()) })) })),
            h(Field, { label: l10n('workbench.ui.jurisdiction', 'Jurisdiction') }, h('input', { className: input, value: formValue(e.jurisdiction), placeholder: formHint(e.jurisdiction), onChange: setEntity('jurisdiction', v => v.trim()) })),
            h(Field, { label: l10n('workbench.ui.entity-form', 'Entity form') }, h('input', { className: input, value: formValue(e.form), placeholder: formHint(e.form), onChange: setEntity('form') })),
            h(Field, { label: l10n('workbench.ui.legal-name', 'Legal name') }, h('input', { className: input, value: formValue(e.name), placeholder: formHint(e.name), onChange: setEntity('name') })),
            h(Field, { label: l10n('workbench.ui.formed-on', 'Formed on') }, h('input', { className: input, type: 'date', value: formValue(e.formed), placeholder: formHint(e.formed), onChange: setEntity('formed') })),
            h(Field, { label: l10n('workbench.ui.fiscal-year-end-mm-dd', 'Fiscal year end (MM-DD)') }, h('input', { className: input, value: formValue(e.fiscalYearEnd), placeholder: formHint(e.fiscalYearEnd), onChange: setEntity('fiscalYearEnd') })),
            h(Field, { label: l10n('workbench.ui.tax-classification', 'Tax classification') }, h('input', { className: input, value: formValue(e.taxClassification), placeholder: formHint(e.taxClassification), onChange: setEntity('taxClassification') })),
            h(Field, { label: l10n('workbench.ui.operates-in-codes-comma-separated', 'Operates in (codes, comma separated)') }, h('input', { className: input, value: (e.operatesIn ?? []).join(', '), onChange: setEntity('operatesIn', v => v.split(',').map(s => s.trim()).filter(Boolean)) })),
            h(Field, { label: l10n('workbench.ui.ids-name-value-a-line', 'IDs (name=value, a line each)') }, h('textarea', { className: `${area} h-16`, value: Object.entries(e.ids ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'), onChange: setEntity('ids', v => Object.fromEntries(v.split('\n').map(l => l.split('=')).filter(p => p[0]?.trim() && p.length > 1).map(([k, ...r]) => [k.trim(), r.join('=').trim()]))) }))),
        regs ? h('div', { className: 'flex flex-col gap-2' }, h('h3', { className: 'text-text-soft text-xs font-medium' }, l10n('workbench.ui.registrations', 'Registrations')),
            regs.map((r, i) => h('div', { key: i, className: 'flex flex-wrap items-end gap-2' },
                h(Field, { label: l10n('workbench.ui.kind', 'Kind') }, h('select', { className: input, value: r.kind, onChange: setReg(i, 'kind') }, REGISTRATION_KINDS.map(k => h('option', { key: k, value: k }, k)))),
                h(Field, { label: l10n('workbench.ui.jurisdiction', 'Jurisdiction') }, h('input', { className: `${input} w-24`, value: r.jurisdiction ?? '', onChange: setReg(i, 'jurisdiction') })),
                h(Field, { label: l10n('workbench.ui.number', 'Number') }, h('input', { className: input, value: r.id ?? '', onChange: setReg(i, 'id') })),
                h(Field, { label: l10n('workbench.ui.issued', 'Issued') }, h('input', { className: input, type: 'date', value: r.issued ?? '', onChange: setReg(i, 'issued') })),
                h(Field, { label: l10n('workbench.ui.expires', 'Expires') }, h('input', { className: input, type: 'date', value: r.expires ?? '', onChange: setReg(i, 'expires') })),
                h(Field, { label: l10n('workbench.ui.document', 'Document') }, h('input', { className: input, value: r.file ?? '', onChange: setReg(i, 'file') })),
                h('button', { type: 'button', className: btn, onClick: () => setDraft(d => ({ ...d, standard: { ...d.standard, registrations: d.standard.registrations.filter((_, j) => j !== i) } })) }, l10n('workbench.ui.remove', 'Remove')))),
            h('div', null, h('button', { type: 'button', className: btn, onClick: () => setDraft(d => ({ ...d, standard: { ...d.standard, registrations: [...(d.standard.registrations ?? []), { kind: 'license', jurisdiction: d.entity?.jurisdiction ?? '' }] } })) }, l10n('workbench.ui.add-a-registration', 'Add a registration')))) : null,
        h(GovernanceEditor, { draft, setDraft, ui: UI }),
        h('div', null, h('button', { type: 'button', className: primary, onClick: save }, l10n('workbench.ui.save-the-company', 'Save the company'))));
}

// ── the group: the entities this company holds, their books consolidated ──────────────────────────────────────────
const pct = f => f === null || f === undefined ? '?' : `${formatQuantity(f * 100n, 2)}%`;
/** The group as this pane reads it: the tree, each entity's journal and next deadline, the cap tables' check, the figures. */
async function loadGroup(files, company, fileName) {
    const on = today(), self = String(fileName ?? '').split('/').pop();
    const group = await readGroup({ path: self, company, load: async path => { const t = await files.read(path); return t ? (await readCompanyFile(t, path)).company : null; } });
    const top = group.entities[0]?.company, cat = await catalogFor(files, group.entities.flatMap(e => e.company.entity ? [e.company.entity.jurisdiction, ...(e.company.entity.operatesIn ?? [])] : []));
    const base = chainSafe(top?.entity?.jurisdiction, cat).map(j => j.currency).find(Boolean) ?? null;
    const ref = (e, r) => r ? resolveRef(e.path, r)?.path ?? null : null;
    const rows = [];
    for (const e of group.entities) {
        const s = e.company.standard?.enabled ? e.company.standard : {}, books = ref(e, s.books), row = { ...e, journal: null, cap: null, next: null };
        const text = books ? await files.read(books) : null;
        if (text !== null) row.journal = (await readJournal({ read: p => files.read(p), ref: books, text })).journal;
        // The parent's share by the subsidiary's own cap table, when it lists the parent by its legal name.
        const capDir = ref(e, s.captable), manifest = capDir && e.parent !== null ? await files.read(`${folderOf(capDir)}Manifest.ocf.json`) : null;
        if (manifest) try {
            const m = JSON.parse(manifest), parsed = {};
            for (const list of Object.keys(OCF_LISTS)) for (const f of m[list] ?? []) { const t = await files.read(`${folderOf(capDir)}${String(f.filepath).replace(/^\.\//, '')}`); if (t) parsed[String(f.filepath).replace(/^\.\//, '')] = JSON.parse(t); }
            row.cap = capTableOwnership(readCapTable({ manifest: m, files: parsed, on }), group.entities[e.parent].name);
        } catch { row.cap = null; }
        row.next = deadlines(e.company, cat, { from: on, to: addDays(on, 365) }).due[0] ?? null;
        rows.push(row);
    }
    const fye = top?.entity?.fiscalYearEnd || '12-31', y = +on.slice(0, 4);
    let lastEnd = `${y}-${fye}`;
    if (lastEnd >= on) lastEnd = `${y - 1}-${fye}`;
    const consolidated = base ? consolidate(rows, { from: addDays(lastEnd, 1), to: on, base }) : null;
    return { on, rows, problems: group.problems, consolidated, base };
}
const icProblem = p => p.key === 'intercompanyIncome'
    ? l10n('workbench.ui.intercompany-income-between-a-and-b-is-off', 'Intercompany income between {a} and {b} does not cancel: {amount} is left.', { a: p.a, b: p.b, amount: formatQuantity(p.amount) })
    : l10n('workbench.ui.intercompany-balances-between-a-and-b-are-off', 'Intercompany balances between {a} and {b} do not cancel: {amount} is left.', { a: p.a, b: p.b, amount: formatQuantity(p.amount) });
const METHOD = { top: () => l10n('workbench.ui.this-company', 'This company'), full: () => l10n('workbench.ui.in-full', 'In full'), equity: () => l10n('workbench.ui.equity-method', 'Equity method'), cost: () => l10n('workbench.ui.at-cost', 'At cost') };
function Group({ files, company, props, ops }) {
    const [g, setG] = useState(null);
    useEffect(() => { let live = true; void loadGroup(files, company, props.fileName).then(x => live && setG(x), e => ops.setError(e.message)); return () => { live = false; }; }, [files, company, props.fileName]);
    const names = (g?.rows ?? []).slice(1).map(r => ({ value: r.name, label: r.name })), accounts = [...(g?.rows[0]?.journal?.accounts.keys() ?? [])].sort().map(a => ({ value: a, label: a }));
    const bar = h('div', { className: 'flex gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.group-commands', 'Group commands') },
        h(OpGlyph, { op: addSubsidiaryOperation, ops, glyph: Icons.Plus }),
        names.length ? h(OpGlyph, { op: intercompanyEntryOperation, ops, glyph: Icons.Link, pick: { entity: { options: () => names }, account: { options: () => accounts } } }) : null);
    if (!g) return h(Section, { title: l10n('workbench.ui.group', 'Group'), action: bar }, h(MarkLoading, { compact: true, ariaLabel: l10n('workbench.ui.reading-the-group', 'Reading the group…') }));
    const c = g.consolidated, amount = q => formatAmount(q, g.base ?? '');
    return h(Section, { title: l10n('workbench.ui.group', 'Group'), action: bar },
        h('table', { className: 'w-full text-sm', 'data-company-group': '' },
            h('thead', null, h('tr', { className: 'text-muted text-left text-[11px] uppercase tracking-wide' }, [l10n('workbench.ui.entity', 'Entity'), l10n('workbench.ui.place', 'Place'), l10n('workbench.ui.held', 'Held'), l10n('workbench.ui.consolidated', 'Consolidated'), l10n('workbench.ui.next-due', 'Next due')].map(x => h('th', { key: x, className: 'py-2.5 pr-4 font-medium' }, x)))),
            h('tbody', null, g.rows.map(r => h('tr', { key: r.path, 'data-entity': r.name, className: 'border-line-soft border-t align-top' },
                h('td', { className: 'py-2.5 pr-4', style: { paddingLeft: `${r.depth * 12}px` } }, h('button', { type: 'button', className: 'text-left hover:underline', onClick: () => files.open(r.path) }, r.name)),
                h('td', { className: 'py-2.5 pr-4' }, [r.company.entity?.jurisdiction, r.company.entity?.form].filter(Boolean).join(' · ')),
                h('td', { className: 'py-2.5 pr-4 tabular-nums' }, r.parent === null ? '' : pct(r.fraction),
                    r.parent !== null && r.effective !== r.fraction ? h('span', { className: 'text-muted' }, ` (${l10n('workbench.ui.effective-pct', '{pct} in all', { pct: pct(r.effective) })})`) : null,
                    r.cap !== null && r.cap !== undefined && r.cap !== r.fraction ? h('p', { className: 'text-warn' }, l10n('workbench.ui.cap-table-says-pct', 'Its cap table says {pct}', { pct: pct(r.cap) })) : null),
                h('td', { className: 'py-2.5 pr-4' }, METHOD[r.method]?.() ?? '?'),
                h('td', { className: 'py-2.5 tabular-nums' }, r.next ? `${r.next.date} · ${r.next.name}` : '—'))))),
        c ? h(Block, { title: l10n('workbench.ui.consolidated-in-base', 'Consolidated, in {base}', { base: g.base }) },
            h('dl', { className: 'grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4', 'data-consolidated': '' },
                ...[[l10n('workbench.ui.assets', 'Assets'), c.assets], [l10n('workbench.ui.liabilities', 'Liabilities'), c.liabilities], [l10n('workbench.ui.net-assets', 'Net assets'), c.netAssets], [l10n('workbench.ui.of-them-non-controlling', 'of them, non-controlling'), c.nci.netAssets],
                    [l10n('workbench.ui.revenue-this-year', 'Revenue this year'), c.revenue], [l10n('workbench.ui.expenses-this-year', 'Expenses this year'), c.expenses], [l10n('workbench.ui.net-income-this-year', 'Net income this year'), c.netIncome], [l10n('workbench.ui.of-it-non-controlling', 'of it, non-controlling'), c.nci.netIncome]]
                    .map(([k, v]) => h('div', { key: k }, h('dt', { className: 'text-muted text-xs' }, k), h('dd', { className: 'tabular-nums' }, amount(v))))),
            c.eliminated.length ? h(Muted, null, l10n('workbench.ui.eliminated-count', 'Eliminated: {count, plural, one {# balance} other {# balances}} between entities consolidated in full, and their investments in each other.', { count: c.eliminated.length })) : null,
            c.investments.length ? h('ul', { className: 'text-xs' }, c.investments.map(i => h('li', { key: `${i.holder}>${i.of}` }, l10n('workbench.ui.investment-carried-share-difference', '{holder} carries {of} at {carried}; its share of the net assets is {share}; the difference is {difference} (earnings since, goodwill or a gap: the books do not say which).', { holder: i.holder, of: i.of, carried: amount(i.carried), share: i.share === null ? '?' : amount(i.share), difference: i.difference === null ? '?' : amount(i.difference) })))) : null,
            c.equityMethod.length ? h(Muted, null, c.equityMethod.map(x => l10n('workbench.ui.equity-method-share', '{name}: the group\'s share of its net assets is {share}, shown, not added.', { name: x.name, share: amount(x.share) })).join(' ')) : null,
            c.cost.length ? h(Muted, null, l10n('workbench.ui.held-at-cost-list', 'Held at cost, not consolidated: {list}.', { list: c.cost.join(', ') })) : null,
            c.noBooks.length ? h(Muted, null, l10n('workbench.ui.keep-no-books-list', 'No books, so not in the figures: {list}.', { list: c.noBooks.join(', ') })) : null,
            c.unpriced.length ? h('p', { className: 'text-warn text-xs' }, l10n('workbench.ui.unpriced-in-group', 'No price in {base} for {list}, so those amounts are left out.', { base: g.base, list: c.unpriced.map(u => `${u.commodity} (${u.entity})`).join(', ') })) : null)
            : h(Muted, null, l10n('workbench.ui.no-group-currency', 'The top entity\'s place gives no currency, so the books are not consolidated.')),
        h(Problems, { list: [...g.problems, ...(c?.problems ?? []).map(icProblem)] }),
        h(Muted, null, l10n('workbench.ui.group-from-the-files', 'From each entity\'s own files. Computed on view, never written. Not accounting or legal advice.')));
}

// ── papers: the company's typed documents ─────────────────────────────────────────────────────────────────────────
function paperDeadlineName(x) {
    if (x.what === 'notice') return l10n('workbench.ui.last-day-to-give-notice-on-paper', 'Last day to give notice on {paper} (its term ends {date})', { paper: x.paper, date: x.ends });
    return x.what === 'renews' ? l10n('workbench.ui.paper-renews', '{paper} renews', { paper: x.paper }) : l10n('workbench.ui.paper-expires', '{paper} expires', { paper: x.paper });
}
function paperProblem(q) {
    if (q.key === 'unsignedParty') return l10n('workbench.ui.signed-but-no-signature-for-parties', 'It says signed, but {parties} has no signature', q.values);
    if (q.key === 'strangerSignature') return l10n('workbench.ui.a-signature-for-party-it-does-not-name', 'A signature for {party}, a party it does not name', q.values);
    return l10n('workbench.ui.signed-with-no-signature-recorded', 'It says signed, but no signature is recorded');
}
const PAPER_STATE = {
    draft: () => l10n('workbench.ui.draft', 'Draft'), review: () => l10n('workbench.ui.in-review', 'In review'), 'out-for-signature': () => l10n('workbench.ui.out-for-signature', 'Out for signature'),
    'not-yet-effective': () => l10n('workbench.ui.signed-not-yet-in-effect', 'Signed, not yet in effect'), 'in-effect': () => l10n('workbench.ui.in-effect', 'In effect'), expired: () => l10n('workbench.ui.expired', 'Expired'),
    terminated: () => l10n('workbench.ui.terminated', 'Terminated'), superseded: () => l10n('workbench.ui.superseded', 'Superseded')
};
const PAPER_TONE = { expired: 'text-bad', 'in-effect': 'text-good', draft: 'text-muted', terminated: 'text-muted', superseded: 'text-muted' };
function Papers({ view, files, company, ops, select, selected }) {
    const papers = view.papers ?? [], due = view.deadlines.due.filter(x => x.source === 'papers');
    const options = papers.map(x => ({ value: x.file, label: x.title || x.file }));
    const parties = v => (papers.find(x => x.file === v?.paper)?.parties ?? []).map(x => ({ value: x, label: x }));
    const bar = h('div', { className: 'flex gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.document-commands', 'Document commands') },
        h(OpGlyph, { op: newPaperOperation, ops, glyph: Icons.Plus }),
        papers.length ? h(OpGlyph, { op: signPaperOperation, ops, glyph: Icons.Pencil, pick: { paper: { options: () => options }, party: { options: parties } } }) : null,
        papers.length ? h(OpGlyph, { op: paperStatusOperation, ops, glyph: Icons.Tag, pick: { paper: { options: () => options } } }) : null);
    const byKind = [...new Set(papers.map(x => x.kind))].sort();
    return h(Section, { title: l10n('workbench.ui.documents', 'Documents'), action: bar },
        papers.length ? byKind.map(kind => h(Block, { key: kind, title: kind },
            h('ul', { className: 'text-xs' }, papers.filter(x => x.kind === kind).map(x => h('li', { key: x.index, 'data-paper': x.title || x.file, className: `border-line-soft flex flex-col gap-0.5 border-t py-1 ${selected?.kind === 'paper' && selected.id === x.file ? 'bg-panel-2' : ''}` },
                h('div', { className: 'flex justify-between gap-2' },
                    h('button', { type: 'button', className: 'min-w-0 truncate text-left hover:underline', onClick: () => (select ? select('paper', x.file) : files.open(x.file)) }, x.title || x.file.split('/').pop()),
                    h('span', { className: PAPER_TONE[x.state] ?? 'text-text-soft' }, PAPER_STATE[x.state]?.() ?? x.state)),
                (x.parties ?? []).length ? h('p', { className: 'text-muted' }, x.parties.join(' · ')) : null,
                h('p', { className: 'text-muted tabular-nums' }, [
                    x.effective ? l10n('workbench.ui.effective-date', 'Effective {date}', { date: x.effective }) : null,
                    x.ends ? (x.renews ? l10n('workbench.ui.renews-on-date', 'Renews on {date}', { date: x.ends }) : l10n('workbench.ui.ends-on-date', 'Ends on {date}', { date: x.ends })) : null,
                    (x.parties ?? []).length ? l10n('workbench.ui.signed-count-of-total', 'Signed by {count} of {total}', { count: (x.parties ?? []).length - x.unsigned.length, total: x.parties.length }) : null
                ].filter(Boolean).join(' · ')),
                (x.signatures ?? []).length ? h('ul', { className: 'pl-2' }, x.signatures.map((g, i) => h('li', { key: i, className: 'flex gap-2' },
                    h('span', null, [g.party, g.signer, g.date].filter(Boolean).join(' · ')),
                    g.evidence ? h('button', { type: 'button', className: 'text-accent hover:underline', onClick: () => files.open(g.evidence) }, l10n('workbench.ui.evidence', 'Evidence')) : h('span', { className: 'text-warn' }, l10n('workbench.ui.no-evidence', 'No evidence'))))) : null,
                (x.versions ?? []).length ? h('p', { className: 'text-muted' }, l10n('workbench.ui.earlier-versions', 'Earlier versions:'), ' ', ...x.versions.map((v, i) => h('button', { key: i, type: 'button', className: 'hover:underline mr-2', onClick: () => files.open(v.file) }, v.date || v.file.split('/').pop()))) : null,
                x.problems.length ? h('ul', { className: 'text-warn list-disc pl-4' }, x.problems.map((q, i) => h('li', { key: i }, paperProblem(q)))) : null))))) : h(Muted, null, l10n('workbench.ui.no-documents-described', 'The company describes no documents yet. Start one from a template, or describe a file it has.')),
        due.length ? h(Block, { title: l10n('workbench.ui.next-due', 'Next due') }, h('ul', { className: 'text-xs' }, due.slice(0, 6).map(x => h('li', { key: x.key, className: 'flex gap-2 py-0.5' }, h('span', { className: 'tabular-nums shrink-0' }, x.date), h('span', null, x.name))))) : null,
        h(Muted, null, l10n('workbench.ui.papers-from-the-company-file', 'What the company file says of each document, and the states and dates that follow from it. A template is a starting point, not legal advice.')));
}

// ── the company in its pane: one section at a time, its outline in the left dock, the selection in the right ──────────
/** The sections a pane's `view.part` may name; the outline shows them in this order under their groups. */
const PARTS = ['overview', 'people', 'team', 'captable', 'equity', 'group', 'deals', 'books', 'finance', 'money', 'deadlines', 'filings', 'papers', 'initiatives', 'applications', 'market', 'brand', 'governance', 'compliance', 'ip'];
/** The small parts a part in a file of its own draws with (./company-equity.jsx). */
const UI = { Section, Block, Field, Muted, Problems, GlyphButton, OpButton, btn, small, input, primary };
/** The words of each section, read when drawn (the locale is live). */
const SECTION_WORDS = () => ({
    overview: l10n('workbench.ui.overview', 'Overview'), people: l10n('workbench.ui.people', 'People'), team: l10n('workbench.ui.team', 'Team'), captable: l10n('workbench.ui.cap-table', 'Cap table'), equity: l10n('workbench.ui.equity', 'Equity'), group: l10n('workbench.ui.group', 'Group'),
    deals: l10n('workbench.ui.deals', 'Deals'), books: l10n('workbench.ui.books', 'Books'), finance: l10n('workbench.ui.finance', 'Finance'), money: l10n('workbench.ui.money', 'Money'), deadlines: l10n('workbench.ui.deadlines', 'Deadlines'), filings: l10n('workbench.ui.filings', 'Filings'), papers: l10n('workbench.ui.documents', 'Documents'),
    initiatives: l10n('workbench.ui.initiatives', 'Initiatives'), applications: l10n('workbench.ui.applications', 'Applications'), market: l10n('workbench.ui.market', 'Market'), brand: l10n('workbench.ui.brand', 'Brand'), governance: l10n('workbench.ui.governance', 'Governance'), compliance: l10n('workbench.ui.compliance', 'Compliance'), ip: l10n('workbench.ui.ip-and-insurance', 'IP and insurance'),
});
/** The outline's groups from the view: each section with one quiet token (a count, a state) and its sub-sections. */
function outlineOf(view, company) {
    const w = SECTION_WORDS(), n = x => (x ? String(x) : null);
    const open = view.chart.rows.reduce((a, r) => a + r.open, 0), late = view.pipeline?.deals.filter(d => d.late).length ?? 0;
    return [
        { id: 'overview', label: w.overview },
        { id: 'people', label: w.people, token: view.people ? n(view.people.engagements.length) : null, dot: open ? 'warn' : null, title: open ? l10n('workbench.ui.open-roles-n', '{n, plural, one {# open role} other {# open roles}}', { n: open }) : undefined, children: [{ id: 'team', label: w.team }] },
        { id: 'captable', label: w.captable, token: view.cap?.holders ? n(view.cap.holders.length) : null, children: [{ id: 'equity', label: w.equity }, ...(company.subsidiaries?.length ? [{ id: 'group', label: w.group, token: n(company.subsidiaries.length) }] : [])] },
        { id: 'deals', label: w.deals, token: n(view.pipeline?.open.count), dot: late ? 'warn' : null },
        { id: 'books', label: w.books, token: view.books?.journal ? n(view.books.journal.transactions.length) : null, children: [{ id: 'finance', label: w.finance }, { id: 'money', label: w.money, token: n(company.finance?.bankAccounts?.length) }] },
        { id: 'deadlines', label: w.deadlines, token: n(view.deadlines.due.length), dot: view.deadlines.due.some(x => x.applies === 'unknown') ? 'warn' : null, children: [{ id: 'filings', label: w.filings }] },
        { id: 'papers', label: w.papers, token: n((view.papers ?? []).length) },
        { id: 'initiatives', label: w.initiatives, token: n(view.work.open), dot: view.work.overdue ? 'bad' : null, children: view.applications ? [{ id: 'applications', label: w.applications, token: n(view.applications.length) }] : [] },
        { id: 'market', label: w.market, token: n(view.market?.board.counts.open), dot: view.market?.board.counts.late ? 'bad' : view.market?.board.counts.decisions ? 'warn' : null },
        { id: 'brand', label: w.brand, token: n(view.brands?.brands.length) },
        { id: 'governance', label: w.governance, children: [{ id: 'compliance', label: w.compliance }, { id: 'ip', label: w.ip }] },
    ];
}
function CompanyPart({ props, files, company: declared, save, part, changed }) {
    // What the panes show and compute is the known facts; the form and the operations edit the declared company, so an
    // unknown fact stays in the code until a person states it.
    const company = useMemo(() => known(declared), [declared]);
    const [view, setView] = useState(null);
    const [error, setError] = useState(null);
    const [editing, setEditing] = useState(false);
    // The section shown and the thing selected: URL query params when mounted with router support,
    // falling back cleanly to the pane's own state.
    const bridge = useWorkbenchBridge();
    const route = useContext(RouteContext);
    const hasRouter = !!route?.navigate;
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const parseSelected = raw => {
        if (!raw) return null;
        const cut = String(raw).indexOf(':');
        return cut > 0 ? { kind: raw.slice(0, cut), id: raw.slice(cut + 1) } : null;
    };
    const [section, setSection] = useState(() => {
        if (hasRouter) {
            const urlSec = searchParams?.get('section');
            if (PARTS.includes(urlSec)) return urlSec;
        }
        const s = bridge?.live().paneState?.()?.part;
        return PARTS.includes(s) ? s : part;
    });
    const [selected, setSelected] = useState(() => {
        if (hasRouter) {
            const parsed = parseSelected(searchParams?.get('selected'));
            if (parsed) return parsed;
        }
        const saved = bridge?.live().paneState?.()?.selected;
        return saved?.kind && saved?.id ? saved : null;
    });
    const [exit, setExit] = useState('');
    useEffect(() => {
        if (!hasRouter) return;
        const urlSec = searchParams?.get('section');
        if (PARTS.includes(urlSec)) setSection(urlSec);
        const parsed = parseSelected(searchParams?.get('selected'));
        setSelected(parsed);
    }, [hasRouter, searchParams]);
    const syncUrl = useCallback((nextSection, nextSelected) => {
        if (!hasRouter || !router?.replace) return;
        const params = new URLSearchParams(searchParams?.toString?.() ?? '');
        if (nextSection && nextSection !== 'overview') params.set('section', nextSection);
        else params.delete('section');
        if (nextSelected?.kind && nextSelected?.id) params.set('selected', `${nextSelected.kind}:${nextSelected.id}`);
        else params.delete('selected');
        const qs = params.toString();
        const base = pathname || '/';
        router.replace(qs ? `${base}?${qs}` : base, { scroll: false });
    }, [hasRouter, router, pathname, searchParams]);
    const go = useCallback(id => {
        setSection(id);
        setSelected(null);
        setEditing(false);
        const { selected: _dropped, ...rest } = bridge?.live().paneState?.() ?? {};
        bridge?.live().setPaneState?.({ ...rest, part: id });
        syncUrl(id, null);
    }, [bridge, syncUrl]);
    const select = useCallback((kind, id) => {
        const next = kind ? { kind, id } : null;
        setSelected(next);
        const prev = bridge?.live().paneState?.() ?? {};
        if (next) bridge?.live().setPaneState?.({ ...prev, selected: next });
        else { const { selected: _dropped, ...rest } = prev; bridge?.live().setPaneState?.(rest); }
        syncUrl(section, next);
    }, [bridge, section, syncUrl]);
    // Two reads in flight (an operation's, then a save's) settle in any order: only the latest one shows, so a slower
    // earlier read never puts a stale view over a newer one (a deal moved from the Details stayed in its old column).
    const reading = useRef(0);
    const refresh = useCallback(async () => { const n = ++reading.current; const next = await loadView(files, declared, props.fileName); if (n === reading.current) setView(next); }, [files, declared, props.fileName]);
    useEffect(() => { void refresh().catch(e => setError(e.message)); }, [refresh]);
    useChanged(props.source?.id, () => refresh().catch(e => setError(e.message)));
    useEffect(() => { if (view?.cap?.holders && !exit) setExit(exitPresets(view.cap)[0]?.value ?? ''); }, [view?.cap, exit]);
    const saveCompany = async next => {
        try { await save(next); setEditing(false); setError(null); }
        catch (e) { setError(e.message); }
    };
    const [enabling, act] = useAct(setError, changed);
    const enable = act(async () => {
        const base = folderOf(company.files?.find(f => f.endsWith('/')) ?? companyStem(props.fileName));
        const next = { ...company, standard: { ...newCompany({ name: company.name, folder: base }).standard, ...(company.standard?.enabled ? company.standard : {}) } };
        await scaffoldStandard(files, next);
        await saveCompany(next);
    });
    // What a declared operation's `run` gets here (domain/world/company-operations.js: the contract of `ctx`).
    const ctx = useMemo(() => ({
        company: declared, read: files.read, write: files.write, today, now: () => new Date().toISOString(), uuid,
        // Who acts: the page's principal, named in what an operation records (a deal's <DealMove>).
        by: bridge?.live().services?.me?.() ?? null,
        // The substrate's operations (domain/world/company-substrate-operations.js: the rest of the contract).
        companyFile: String(props.fileName ?? '').split('/').pop(),
        // The sales journal the account's paid orders post to (domain/world/company-finance-operations.js salesBooks).
        companyPath: props.fileName, salesSetting: workbenchSetting('books.sales', null),
        // A money account's document by its ref from the company file (a <BankAccount file> line; payroll's cash account).
        moneyAt: async ref => { const path = resolveRef(props.fileName, ref)?.path ?? ref, t = await files.read(ref); const d = t ? await runCodeDocument(path, t).catch(() => null) : null; return d?.format === 'money' ? d.doc : null; },
        companyAt: async path => { const t = await files.read(path); return t ? (await readCompanyFile(t, path)).company : null; },
        saveCompany: next => save(next),
        companyCode: (c, name) => { const w = writeBackCompany('', null, c, { name }); if (w.kind !== 'ok') throw Error(w.reason); return w.text; },
        scaffold: c => scaffoldStandard(files, c),
        template: async kind => (await catalogText(files, `document-templates/${kind}.md`))?.text ?? null,
        // The names of the files directly in a folder ref (company-finance-operations.js counts the people by it).
        async list(ref) {
            const dir = folderOf(resolveRef(props.fileName, ref)?.path ?? ref);
            return (await files.list()).filter(p => p.startsWith(dir) && !p.slice(dir.length).includes('/')).map(p => p.slice(dir.length));
        },
        // A brand's code run and written back, a site's records, the page's network (company-brand.jsx).
        ...brandContext(files),
        currency: view?.chain?.map(j => j.currency).find(Boolean) ?? null,
        say: (key, english, values) => l10n(`${COMPANY_ROOT}.errors.${key}`, english, values),
        async taskFile(dir, title) {
            const taken = new Set((await files.list()).filter(p => p.startsWith(dir)).map(p => p.slice(dir.length))), name = recordFileName(title, '.task.tsx', taken);
            const written = writeBackDocument('task', '', null, newTask({ title, now: Date.now(), code: true }).body, name.replace(/\.task\.tsx$/i, ''));
            if (written.kind !== 'ok') throw Error(written.reason);
            return { name, text: written.text };
        }
    }), [declared, files, view, save, props.fileName, bridge]);
    // The waterfall at the exit shown, for the cap table and the selected holder's details.
    const shown = useMemo(() => (view?.cap?.holders && exit ? { ...view, waterfall: waterfall(view.cap, { exit }) } : view), [view, exit]);
    const pulse = useMemo(() => (shown ? deriveCompanyPulse({ view: shown, company }) : null), [shown, company]);
    const mandateRollup = useMemo(() => (shown ? deriveCompanyMandateRollup({ view: shown, company }, { pulse }) : []), [shown, company, pulse]);
    const attentionSummary = useMemo(() => (shown ? deriveCompanyAttentionSummary({ view: shown, company }, { pulse }) : null), [shown, company, pulse]);
    const outline = useMemo(() => (shown ? outlineOf(shown, company) : []), [shown, company]);
    const words = SECTION_WORDS();
    const summary = shown ? h('div', { className: 'flex flex-col gap-1' }, h('h2', { className: 'text-text-strong text-sm font-medium' }, words[section] ?? section), h('p', { className: 'text-muted' }, l10n('workbench.ui.select-a-row-of-the-company', 'Select a row of the company to see its details here.'))) : null;
    const docks = useDockPanels([
        { id: 'company', region: 'left', label: l10n('workbench.ui.company-tab', 'Company'), icon: 'briefcase', order: 5, content: h(Outline, { groups: outline, section, onSection: go, name: company.name }) },
        { id: 'details', region: 'right', label: l10n('workbench.ui.details-tab', 'Details'), icon: 'form', order: 200, content: shown ? h(Details, { selected, view: shown, company: declared, files, save: saveCompany, summary, select, ops: { ctx, files, refresh: changed, setError }, setError, section }) : null },
    ]);
    if (editing) return h('div', { className: 'flex flex-col gap-3 p-3' }, docks,
        error ? h('p', { role: 'alert', className: 'text-bad text-sm' }, error) : null,
        h(Editor, { company: declared, onSave: saveCompany, setError }),
        h('div', null, h('button', { type: 'button', className: btn, onClick: () => setEditing(false) }, l10n('workbench.ui.cancel', 'Cancel'))));
    const off = title => h(StandardOff, { title, enable, enabling, files });
    const on = !!company.standard?.enabled;
    const parts = { view: shown, files, company, refresh: changed, setError, enable, enabling, props, setEditing, off, on, save: saveCompany, ui: UI, ops: { ctx, files, refresh: changed, setError }, catalog: path => catalogText(files, path), select, selected, go, exit, setExit };
    const body = !shown ? h(MarkLoading, { ariaLabel: l10n('workbench.ui.reading-the-company-s-files', 'Reading the company\'s files…') })
        : section === 'deadlines' ? h(Deadlines, parts)
            : section === 'books' ? (on ? h(Books, parts) : off(l10n('workbench.ui.books', 'Books')))
                : section === 'captable' ? (on ? h(CapTable, parts) : off(l10n('workbench.ui.cap-table', 'Cap table')))
                : section === 'equity' ? (on ? h(Equity, parts) : off(l10n('workbench.ui.equity', 'Equity')))
                    : section === 'people' ? h(People, parts)
                        : section === 'initiatives' ? h(Initiatives, parts)
                            : section === 'deals' ? h(Deals, parts)
                            : section === 'applications' ? h(Applications, parts)
                            : section === 'market' ? h(Market, parts)
                            : section === 'group' ? h(Group, parts)
                            : section === 'papers' ? h(Papers, parts)
                            : section === 'finance' ? h(Finance, parts)
                            : section === 'money' ? h(Money, parts)
                            : section === 'filings' ? h(Filings, { ...parts, save })
                            : section === 'team' ? h(Team, parts)
                            : section === 'brand' ? h(Brands, parts)
                            : section === 'governance' ? h(Governance, { ...parts, ui: UI })
                            : section === 'compliance' ? h(Compliance, { ...parts, ui: UI })
                            : section === 'ip' ? h(IpInsurance, { ...parts, ui: UI })
                            : h(Overview, parts);
    return h('div', { className: 'mx-auto flex w-full max-w-6xl flex-col gap-6 px-8 py-8 text-sm', 'data-company-part': section, 'data-company-view': section },
        docks,
        error ? h('p', { role: 'alert', className: 'text-bad text-sm' }, error) : null,
        section !== 'overview' ? h('h1', { className: 'text-text-strong flex items-baseline gap-2 text-base font-semibold' }, company.name, h('span', { className: 'text-muted text-sm font-normal' }, words[section] ?? section)) : null,
        shown ? h(BusinessPulseStrip, { pulse }) : null,
        shown ? h(MandateRollupStrip, { rollup: mandateRollup, attentionSummary }) : null,
        body);
}

/**
 * The opened file as a company: `{ text, company, problems, sources? }`. The code runs in the sandbox and declares the
 * company (`sources`: where each part of it is written). An empty file has none.
 */
// The panes of one company in code run the same text once: a run is a worker of its own, and six at once are slow.
const runs = new Map();
function readCompanyFile(text, fileName) {
    if (!text.trim()) return Promise.resolve({ text, company: null, problems: [] });
    const key = `${fileName}\n${text}`;
    if (!runs.has(key)) {
        if (runs.size > 16) runs.delete(runs.keys().next().value);
        const run = runCompanyCode(text, fileName);
        runs.set(key, run);
        // A run that declared no company (a timeout, a crash) is not kept: the next read runs it again.
        void run.then(r => { if (!r.company && runs.get(key) === run) runs.delete(key); });
    }
    return runs.get(key);
}
async function runCompanyCode(text, fileName) {
    try {
        const run = await runInWorker({ path: fileName, source: text, inputs: {} }), out = run.document;
        if (out?.format !== 'company') return { text, company: null, problems: [l10n('workbench.ui.the-code-declares-a-kind-not', 'The code declares a {kind}, not a company', { kind: out?.format ?? 'graph' /* i18n-ignore: what the file declared, by its format's name */ })] };
        // Python and Rust: where each element is written comes from the run (its map); TSX is read from the text.
        return { text, company: out.document, sources: out.sources, map: run.graph?.meta?.sourceMap, problems: validateCompany(out.document) };
    }
    catch (e) { return { text, company: null, problems: [e.message] }; }
}

export default function CompanyApp(props) {
    const files = useMemo(() => filesOf(props), [props]);
    const part = PARTS.includes(props.view?.part) ? props.view.part : 'overview';
    const key = props.untitled ? null : props.source?.id ?? null;
    const changed = useCallback(() => announce(key), [key]);
    const announced = useRef(key);
    announced.current = key;
    const [state, setState] = useState(null);
    const current = useRef(null);
    current.current = state;
    const [blocked, setBlocked] = useState(null);
    const [problem, setProblem] = useState(null);
    // The company runs in the one session loop (`domain/document/code/session.ts`): open, refuse, write, run again,
    // follow changes from elsewhere. Its declaration is what `readCompanyFile` reads: the text, the company, where each
    // part is written, and its problems.
    const failed = useRef(null);
    // The file's name now (a first save and a rename change it): the session reads and runs it there, and stays.
    const named = useRef(props.fileName);
    named.current = props.fileName;
    const session = useMemo(() => codeSession({
        read: async () => { const raw = await props.readSibling(named.current).catch(() => null); return raw ? dec.decode(raw) : null; },
        write: text => props.onSave(enc.encode(text), 'text/plain'),
        run: text => readCompanyFile(text, named.current),
        view: s => s.company,
        writeBack: (text, before, after) => writeBackCompany(text, before.company ? before : null, after, { name: companyStem(named.current), language: sourceLanguage(named.current ?? '') ?? 'tsx' }),
        same: (a, b) => companyMeaning(a) === companyMeaning(b),
        shown: () => current.current?.company ?? null,
        onDiffer: s => show(s),
        onOutside: s => { setBlocked(null); show(s); },
        onRefused: reason => { failed.current = reason; setBlocked(reason); },
        onProblem: message => { failed.current = message ?? failed.current; setProblem(message); },
        say: refusalWords,
        // The host's watch does not report this page's own saves, and a pane on this company is this page's too: a write
        // in one pane is announced (`changed`) and the others read the file again.
        watchFile: onChange => {
            const stop = props.watchFile?.(onChange) ?? (() => { });
            const on = e => { if (e.detail === announced.current) onChange(); };
            changes.addEventListener('company-changed', on);
            return () => { stop(); changes.removeEventListener('company-changed', on); };
        }
        // The session lives as long as the document is open here, whatever its file is named (the doors are the mount's).
    }), []);
    const show = useCallback(s => { current.current = s; setState(s); }, []);
    useEffect(() => {
        void session.open().then(() => show(session.current().declared), e => show({ text: '', company: null, problems: [e.message] }));
    }, [props.source, session]);
    // A change to the code from elsewhere (an agent, a text editor, another pane on this company) is read and shown;
    // this app's own writes are not.
    useEffect(() => session.watch(), [session, props.watchFile]);
    /** Write `next` into the code, each change as its smallest edit. */
    const save = useCallback(async next => {
        // An edit the code cannot say is refused before it is taken; the form shows why.
        const reason = session.refusal(next);
        if (reason) { setBlocked(reason); throw Error(reason); }
        failed.current = null;
        session.write(next);
        await session.settled();
        if (failed.current) throw Error(failed.current);
        setBlocked(null);
        show(session.current().declared);
        changed();
    }, [session, changed]);
    if (state === null) return h(Muted, null, l10n('workbench.ui.reading', 'Reading…'));
    const notice = h('div', { className: 'px-3 pt-3' }, h(CodeSourceBanners, {
        file: props.fileName, problem, blocked,
        onOpen: props.onOpenPart ? () => props.onOpenPart(props.fileName, 'code') : undefined,
        onDismissProblem: () => setProblem(null), onDismissBlocked: () => setBlocked(null)
    }));
    if (!state.text.trim()) return h('div', { className: 'h-full overflow-auto' }, notice, h(Wizard, { props, files, save }));
    if (!state.company) return h('div', { className: 'p-4' }, notice, h('p', { role: 'alert', className: 'text-bad text-sm' },
        l10n('workbench.ui.the-code-does-not-declare-a', 'The code does not declare a company: {why}', { why: state.problems.join(' ') })));
    return h('div', { className: 'h-full overflow-auto' }, notice,
        state.problems.length && part === 'overview' ? h('div', { className: 'px-3 pt-3' }, h(Problems, { list: state.problems })) : null,
        h(CompanyPart, { props, files, company: state.company, save, part, changed }));
}
