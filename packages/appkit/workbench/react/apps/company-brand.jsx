/**
 * THE COMPANY'S BRANDS, one part of the company app (`view.part: "brand"`; docs/company-substrate.md § the brand
 * surface, docs/formats.md § companies, "brands"). The company names each brand file with `<Brand file>`; each brand
 * is a `.brand.tsx` (or `.py`, `.rs`), code that refs its logos, its design system, its sites and its marks, and says
 * its domains and handles. This pane reads every brand file, shows what each declares, the renewals that fall due,
 * and on "check" what DNS, the registries (RDAP), each site's deploy records and the trademark office say now
 * (packages/domain/world/company-brand.js `checkBrand`).
 *
 * Its edits are the brand operations in the shell's op panel (add a brand, a domain, a handle, a mark) and a remove
 * beside each record; each is written into the brand's code as the smallest edit, in the file's language
 * (`writeBackDocument`, the `brand` vocabulary of the SDK's `brands.ts`). Adding a brand also writes its
 * `<Brand file>` into the company's code. A check reads and writes nothing; it never registers, renews, files, pays or
 * sends. What it cannot read it says is unknown.
 */
import { createElement as h, useCallback, useEffect, useState } from 'react';
import { horizonEnd } from '../../../../domain/world/company.js';
import { known, openFacts } from '../../../../domain/world/facts.js';
import { COMPANY_MESSAGES } from '../../../../domain/world/company-operations.js';
import {
    BRAND_FINDINGS, addBrandOperation, importBrandOperation, addBrandDomainOperation, addBrandHandleOperation, addBrandMarkOperation, checkBrand,
    brandDeadlines, brandFiles, brandRef, brandStem, designColours, mailboxesAt, markAsset, profileUrl, validateBrand
} from '../../../../domain/world/company-brand.js';
import { runCodeDocument, writeBackDocument } from '../../../../domain/document/code/documents.ts';
import { l10n } from '../../i18n.js';
import { Icons } from '../../../ui/src/components/icons.tsx';

// The company file's own folder is '' (a path from it), never '/'.
const folderOf = ref => (ref ? ref.replace(/\/?$/, '/') : '');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const EMPTY = () => ({ aliases: [], logos: [], domains: [], sites: [], mailboxes: [], handles: [], marks: [] });

// A brand file runs once per text: every pane on the company reads the same brands.
const runs = new Map();
function opened(path, text) {
    const key = `${path}\n${text}`;
    if (!runs.has(key)) {
        if (runs.size > 32) runs.delete(runs.keys().next().value);
        const run = runCodeDocument(path, text).then(d => {
            if (d.format !== 'brand') throw Error(l10n('workbench.ui.the-code-declares-a-kind-not-a-brand', 'The code declares a {kind}, not a brand', { kind: d.format ?? 'graph' /* i18n-ignore: what the file declared, by its format's name */ }));
            return d;
        });
        runs.set(key, run);
        void run.catch(() => { if (runs.get(key) === run) runs.delete(key); });
    }
    return runs.get(key);
}

/**
 * What the brand operations' `run` gets in this page, beside the company's context (domain/world/company-brand.js):
 * a site's deploy records listed, a brand's code run and written back, and this page's network for a check. A site's
 * records folder (`.commandagi/deploys/`) that the page lists empty is unknown here, never empty: the page's listing
 * may leave dot folders out.
 */
export function brandContext(files) {
    return {
        async records(ref) {
            const dir = folderOf(ref), found = (await files.list()).filter(p => p.startsWith(dir) && !p.slice(dir.length).includes('/')).map(p => p.slice(dir.length));
            return found.length ? found : null;
        },
        declare: async (ref, text) => (await opened(ref, text)).doc,
        async code(ref, doc, previous) {
            const before = previous.trim() ? await opened(ref, previous) : null;
            const w = writeBackDocument('brand', previous, before, doc, brandStem(ref));
            if (w.kind === 'refused') throw Error(w.reason);
            return w.kind === 'ok' ? w.text : previous;
        },
        fetch: (url, init) => globalThis.fetch(url, init),
    };
}

/**
 * The company's brands as its view reads them (`loadView` in ./company.jsx): each brand file it names, what it
 * declares, its problems and its design system's colours, and the domains' renewals of the next year in the shape of
 * the company's deadlines. Null when the company names no brand.
 */
export async function loadBrands(files, company, on) {
    const paths = brandFiles(company);
    if (!paths.length) return null;
    const out = { brands: [], problems: [] };
    for (const path of paths) {
        const text = await files.read(path);
        if (text === null) { out.problems.push(l10n('workbench.ui.path-the-company-names-it-and-it', '{path}: the company names it, and it is not there', { path })); continue; }
        try {
            const doc = text.trim() ? { ...EMPTY(), ...(await opened(path, text)).doc } : { name: brandStem(path), ...EMPTY() };
            const ds = doc.designSystem ? brandRef(path, doc.designSystem)?.path : null;
            let colours = [];
            if (ds && /\.json$/i.test(ds)) try { colours = designColours(JSON.parse((await files.read(ds)) ?? 'null')); } catch { /* not JSON: shown as a ref */ }
            // The pane shows the known facts; each unknown one is an open fact of the brand, with why.
            out.brands.push({ path, text, declared: doc, doc: known(doc), openFacts: openFacts(doc), colours, problems: validateBrand(doc), deadlines: brandDeadlines(known(doc), { from: on, to: horizonEnd(company, on), path }) });
        }
        catch (e) { out.problems.push(`${path}: ${e.message}`); }
    }
    out.deadlines = {
        due: out.brands.flatMap(b => b.deadlines.due).sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key)),
        unknown: out.brands.flatMap(b => b.deadlines.unknown),
        problems: out.brands.flatMap(b => b.deadlines.problems),
    };
    return out;
}

/** The company's deadlines with its brands' renewals among them, in date order. */
export function withBrandDeadlines(d, brands) {
    if (!brands?.deadlines) return d;
    return {
        due: [...d.due, ...brands.deadlines.due].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key)),
        unknown: [...d.unknown, ...brands.deadlines.unknown],
        problems: [...d.problems, ...brands.deadlines.problems],
    };
}

// ── small parts ────────────────────────────────────────────────────────────────────────────────────────────────────
const tone = { bad: 'text-bad', warn: 'text-warn', ok: 'text-good', unknown: 'text-muted' };
const findingText = f => l10n(`workbench.company.values.brandFindings.${f.code}`, BRAND_FINDINGS[f.code], f.values); // i18n-ignore: each finding's key, its English in BRAND_FINDINGS
const Muted = ({ children }) => h('p', { className: 'text-muted text-xs' }, children);
const glyphClass = 'text-text-soft hover:text-text-strong grid h-7 w-7 place-items-center rounded disabled:opacity-50'; // i18n-ignore: Tailwind classes
function Glyph({ glyph, label, disabled, onClick }) {
    return h('button', { type: 'button', className: glyphClass, 'aria-label': label, title: label, disabled, onClick }, h(glyph, { className: 'h-4 w-4' }));
}
/** A declared operation's button: its glyph, its label as the tooltip; it opens the operation in the shell's op panel. */
function OpGlyph({ op, ops, glyph, initial, pick }) {
    const label = l10n(op.label, COMPANY_MESSAGES.operations[op.id].label);
    const open = e => {
        const anchor = e.currentTarget, shell = globalThis.commandagiOpPanel;
        void shell.openOperation(shell.paneOf(anchor), op, ops.ctx, { messages: COMPANY_MESSAGES, pick, initial, anchor, onDone: () => ops.refresh() }).catch(err => ops.setError(err.message));
    };
    return h('button', { type: 'button', className: glyphClass, 'aria-label': label, title: label, disabled: !ops.files.writable, 'data-operation-open': op.id, onClick: open }, h(glyph, { className: 'h-4 w-4' }));
}
const Findings = ({ list }) => list?.length ? h('ul', { className: 'flex flex-col gap-0.5 text-xs' }, list.map((f, i) => h('li', { key: i, className: tone[f.level] }, findingText(f)))) : null;
function Row({ children, onRemove, removing }) {
    return h('li', { className: 'border-line-soft flex items-start justify-between gap-2 border-t py-1 text-xs' },
        h('div', { className: 'flex min-w-0 flex-col gap-0.5' }, children),
        onRemove ? h(Glyph, { glyph: Icons.X, label: l10n('workbench.ui.remove', 'Remove'), disabled: removing, onClick: onRemove }) : null);
}
function Block({ title, children }) {
    return h('section', { 'aria-label': title, className: 'flex flex-col gap-1' }, h('h4', { className: 'text-muted text-xs font-medium' }, title), children);
}

/** A logo's picture, read through the editor's door (a path from the company file's folder). */
function Logo({ props, path, alt }) {
    const [url, setUrl] = useState(null);
    useEffect(() => {
        let live = true, made = null;
        const type = /\.svg$/i.test(path) ? 'image/svg+xml' : /\.png$/i.test(path) ? 'image/png' : /\.jpe?g$/i.test(path) ? 'image/jpeg' : /\.webp$/i.test(path) ? 'image/webp' : null;
        if (type && props.readSibling) void props.readSibling(path).then(b => { if (live && b) setUrl(made = URL.createObjectURL(new Blob([b], { type }))); }, () => { });
        return () => { live = false; if (made) URL.revokeObjectURL(made); };
    }, [path, props]);
    return url ? h('img', { src: url, alt, className: 'border-line h-10 w-10 rounded border object-contain', onError: () => setUrl(null) }) : null;
}

// ── one brand ──────────────────────────────────────────────────────────────────────────────────────────────────────
function Brand({ b, props, files, company, ops, pick, checked, checking, check }) {
    const d = b.doc, [removing, setRemoving] = useState(false);
    const ref = r => brandRef(b.path, r)?.path ?? null;
    // Remove one record: the edited brand is written into its code as the smallest edit.
    const remove = (list, i) => async () => {
        setRemoving(true);
        ops.setError(null);
        try {
            // The declared brand, so its unknown facts stay in the code.
            const next = structuredClone(b.declared);
            next[list].splice(i, 1);
            await files.write(b.path, await ops.ctx.code(b.path, next, b.text));
            ops.refresh();
        }
        catch (e) { ops.setError(e.message); }
        finally { setRemoving(false); }
    };
    const removeOf = (list, i) => files.writable ? remove(list, i) : null;
    const at = (list, key, value) => checked?.[list]?.find(x => x[key] === value);
    const initial = { brand: d.name };
    return h('article', { 'aria-label': d.name, 'data-brand': b.path, className: 'border-line-soft flex flex-col gap-3 border-b pb-6' },
        h('header', { className: 'flex items-start justify-between gap-2' },
            h('div', { className: 'flex min-w-0 flex-col' },
                h('h3', { className: 'text-text-strong text-sm font-medium' }, d.name),
                d.tagline ? h(Muted, null, d.tagline) : null,
                d.voice?.length ? h(Muted, null, l10n('workbench.ui.voice-words', 'Voice: {words}', { words: d.voice.join(', ') })) : null,
                d.aliases?.length ? h(Muted, null, l10n('workbench.ui.also-names', 'Also: {names}', { names: d.aliases.map(a => a.kind ? `${a.name} (${a.kind})` : a.name).join(' · ') })) : null),
            h('div', { className: 'flex shrink-0 items-center gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.brand-tools', 'Brand tools') },
                h(OpGlyph, { op: addBrandDomainOperation, ops, pick, glyph: Icons.Globe, initial }),
                h(OpGlyph, { op: addBrandHandleOperation, ops, pick, glyph: Icons.User, initial }),
                h(OpGlyph, { op: addBrandMarkOperation, ops, pick, glyph: Icons.Tag, initial }),
                h(Glyph, { glyph: Icons.Refresh, label: l10n('workbench.ui.check-this-brand', 'Check this brand'), disabled: checking, onClick: check }),
                h(Glyph, { glyph: Icons.Code, label: l10n('workbench.ui.open-its-code', 'Open its code'), onClick: () => files.open(b.path) }))),
        b.problems.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, b.problems.map((p, i) => h('li', { key: i }, p))) : null,
        d.logos.length || d.designSystem ? h('div', { className: 'flex flex-wrap items-center gap-2' },
            ...d.logos.map((l, i) => { const p = ref(l.file); return h('span', { key: `logo${i}`, className: 'flex items-center gap-1', title: [l.file, l.kind].filter(Boolean).join(' · ') /* i18n-ignore: a ref and the file's kind, as the file says them */ }, p ? h(Logo, { props, path: p, alt: l.kind ?? d.name }) : h(Muted, null, l.file)); }),
            d.designSystem ? h('button', { type: 'button', className: 'text-accent text-xs hover:underline', title: l10n('workbench.ui.the-design-system', 'The design system'), onClick: () => ref(d.designSystem) && files.open(ref(d.designSystem)) }, d.designSystem) : null,
            ...b.colours.map(c => h('span', { key: c.name, title: `${c.name} ${c.value}`, 'aria-label': `${c.name} ${c.value}`, className: 'border-line h-5 w-5 rounded border', style: { background: c.value } }))) : null,
        checked ? h(Findings, { list: [...checked.logos.flatMap(l => l.findings), ...(checked.designSystem?.findings ?? [])].filter(f => f.level !== 'ok') }) : null,
        d.domains.length ? h(Block, { title: l10n('workbench.ui.domains', 'Domains') }, h('ul', null, d.domains.map((x, i) => h(Row, { key: x.name, onRemove: removeOf('domains', i), removing },
            h('span', { className: 'text-text-strong' }, x.name),
            h('span', { className: 'text-muted' }, [x.registrar, x.expires ? l10n('workbench.ui.until-date', 'Until {date}', { date: x.expires }) : null, x.autoRenew ? l10n('workbench.ui.renews-automatically', 'Renews automatically') : null, mailboxesAt(d, x.name).length ? l10n('workbench.ui.receives-mail', 'Receives mail') : null, x.transferLock ? l10n('workbench.ui.transfer-lock-until-date', 'Transfer lock until {date}', { date: x.transferLock }) : null, x.site ? l10n('workbench.ui.serves-site', 'Serves {site}', { site: x.site }) : null].filter(Boolean).join(' · ')),
            h(Findings, { list: at('domains', 'name', x.name)?.findings }))))) : null,
        d.sites.length ? h(Block, { title: l10n('workbench.ui.sites', 'Sites') }, h('ul', null, d.sites.map((s, i) => {
            const c = s.folder === undefined ? checked?.sites?.[i] : at('sites', 'folder', s.folder), url = c?.url ?? s.url;
            // A site hosted elsewhere (a Pages project, a URL) has no folder here: its host and project are said.
            return h(Row, { key: s.folder ?? s.url ?? `${s.host}:${s.project}`, onRemove: removeOf('sites', i), removing },
                s.folder !== undefined ? h('button', { type: 'button', className: 'text-accent text-left hover:underline', onClick: () => ref(s.folder) && files.open(`${folderOf(ref(s.folder))}site.json`) }, s.folder)
                    : h('span', { className: 'text-muted' }, [s.host, s.project].filter(Boolean).join(' · ')),
                url ? h('a', { href: url, target: '_blank', rel: 'noreferrer', className: 'text-accent hover:underline' }, url) : null,
                h(Findings, { list: c?.findings }));
        }))) : null,
        (d.mailboxes ?? []).length ? h(Block, { title: l10n('workbench.ui.mailboxes', 'Mailboxes') }, h('ul', null, d.mailboxes.map((m, i) => h(Row, { key: m.address, onRemove: removeOf('mailboxes', i), removing },
            h('span', { className: 'text-text-strong' }, m.address), m.kind ? h('span', { className: 'text-muted' }, m.kind) : null)))) : null,
        (b.openFacts ?? []).length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, b.openFacts.map(f => h('li', { key: f.path }, l10n('workbench.ui.path-unknown-why', '{path}: unknown, {why}', { path: f.path, why: f.why })))) : null,
        d.handles.length ? h(Block, { title: l10n('workbench.ui.social-handles', 'Social handles') }, h('ul', null, d.handles.map((x, i) => {
            const url = profileUrl(x);
            return h(Row, { key: `${x.platform}:${x.handle}`, onRemove: removeOf('handles', i), removing },
                h('span', null, h('span', { className: 'text-muted' }, `${x.platform} `), url ? h('a', { href: url, target: '_blank', rel: 'noreferrer', className: 'text-accent hover:underline' }, `@${x.handle}`) : `@${x.handle}`),
                x.connection ? h('span', { className: 'text-muted' }, l10n('workbench.ui.posts-through-connection', 'Posts through {connection}', { connection: x.connection })) : null);
        }))) : null,
        d.marks.length ? h(Block, { title: l10n('workbench.ui.marks', 'Marks') }, h('ul', null, d.marks.map((m, i) => {
            const asset = markAsset(company, m), c = checked?.marks?.[i];
            const stage = asset ? [asset.stage, asset.registered ? l10n('workbench.ui.registered-date', 'Registered {date}', { date: asset.registered }) : null].filter(Boolean).join(' · ') || '?' : null;
            return h(Row, { key: `${m.title}:${m.number ?? i}`, onRemove: removeOf('marks', i), removing },
                // i18n-ignore: the mark, its place's code and its number, as the file says them
                h('span', { className: 'text-text-strong' }, [m.title, [m.jurisdiction, m.number].filter(Boolean).join(' ')].filter(Boolean).join(' · ')),
                h('span', { className: asset ? 'text-text-soft' : 'text-warn' }, asset
                    ? l10n('workbench.ui.an-ip-asset-of-the-company-stage', 'An IP asset of the company: {stage}', { stage })
                    : l10n('workbench.ui.the-company-records-no-such-mark', 'The company records no such mark among its IP assets')),
                h(Findings, { list: c?.findings.filter(f => f.code !== 'markRecorded' && f.code !== 'markUnrecorded') }));
        }))) : null,
        b.deadlines.unknown.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, b.deadlines.unknown.map(x => h('li', { key: x.key }, `${x.name}: ${x.why}`))) : null);
}

// ── the part ───────────────────────────────────────────────────────────────────────────────────────────────────────
export function Brands({ view, files, company, props, ops, setError }) {
    const v = view.brands, [checks, setChecks] = useState({}), [checking, setChecking] = useState(false), [at, setAt] = useState(null);
    const check = useCallback(async only => {
        setChecking(true);
        setError(null);
        try {
            const next = {};
            for (const b of (v?.brands ?? []).filter(x => !only || x.path === only))
                next[b.path] = await checkBrand(b.declared, b.path, { ...ops.ctx, today });
            setChecks(c => ({ ...c, ...next }));
            setAt(new Date().toLocaleTimeString());
        }
        catch (e) { setError(e.message); }
        finally { setChecking(false); }
    }, [v, ops.ctx, setError]);
    const brands = v?.brands ?? [], pick = { brand: { options: () => brands.map(b => b.doc.name) } };
    return h('section', { 'aria-label': l10n('workbench.ui.brands', 'Brands'), className: 'flex flex-col gap-2' },
        h('div', { className: 'flex items-center justify-between gap-2' },
            h(Muted, null, at ? l10n('workbench.ui.checked-at-time', 'Checked at {time}', { time: at }) : l10n('workbench.ui.count-brands', '{count, plural, one {# brand} other {# brands}}', { count: brands.length })),
            h('div', { className: 'flex items-center gap-1', role: 'toolbar', 'aria-label': l10n('workbench.ui.brands-tools', 'Brands tools') },
                h(OpGlyph, { op: addBrandOperation, ops, glyph: Icons.Plus }),
                h(OpGlyph, { op: importBrandOperation, ops, glyph: Icons.Folder }),
                h(Glyph, { glyph: Icons.Refresh, label: l10n('workbench.ui.check-every-brand-2', 'Check every brand: DNS, registrations, sites, logos, marks'), disabled: checking || !brands.length, onClick: () => void check(null) }))),
        v?.problems.length ? h('ul', { className: 'text-warn list-disc pl-4 text-xs' }, v.problems.map((p, i) => h('li', { key: i }, p))) : null,
        brands.length ? brands.map(b => h(Brand, { key: b.path, b, props, files, company, ops, pick, checked: checks[b.path], checking, check: () => void check(b.path) }))
            : h(Muted, null, l10n('workbench.ui.the-company-names-no-brand-yet', 'The company names no brand yet. Each brand is a .brand.tsx of its own: its names, voice, logos, design system, domains, sites, handles and marks.')),
        h(Muted, null, l10n('workbench.ui.a-check-reads-dns-the-registries-2', 'A check reads DNS, the registries, the sites\' records and the trademark office; it registers, renews, files and pays nothing. Not legal advice.')));
}
